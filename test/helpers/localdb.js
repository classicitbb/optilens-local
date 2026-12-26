'use strict';

// A throwaway SQL Server LocalDB database that looks enough like an mssql pool for the stores under test.
// Nothing here can reach a configured server: the connection string is fixed to (localdb)\MSSQLLocalDB.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

function available() {
  if (process.platform !== 'win32') return false;
  const result = spawnSync('sqllocaldb', ['start', 'MSSQLLocalDB'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return result.status === 0;
}
const TYPES = { nvarchar: 'NVarChar', varchar: 'VarChar', char: 'Char', int: 'Int', tinyint: 'TinyInt', bit: 'Bit', decimal: 'Decimal', uniqueidentifier: 'UniqueIdentifier', datetime2: 'DateTime2' };
function parameter(name, type, value) {
  const resolved = typeof type === 'function' ? type() : type;
  const declaration = resolved.type.declaration;
  if (!TYPES[declaration]) throw new Error(`Unsupported test type ${declaration}`);
  return { name, type: TYPES[declaration], size: declaration.includes('char') ? (Number.isFinite(resolved.length) && resolved.length < 65535 ? resolved.length : -1) : 0, scale: declaration === 'decimal' ? resolved.scale : 0,
    value: value === undefined || value === null ? null : value instanceof Date ? value.toISOString() : declaration === 'decimal' ? String(value) : value };
}
function connect(database) {
  const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'localdb-bridge.ps1'), '-Database', database], { windowsHide: true });
  const waiting = new Map();
  let next = 0, stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('exit', () => { for (const { reject } of waiting.values()) reject(new Error(`LocalDB bridge stopped. ${stderr.slice(0, 400)}`)); waiting.clear(); });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line, (_, value) => (value && value.$date ? new Date(value.$date) : value));
    const { resolve, reject } = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error) reject(Object.assign(new Error(reply.error), { number: reply.number })); else resolve(reply.sets || []);
  });
  return {
    send(op, extra = {}) { return new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); child.stdin.write(`${JSON.stringify({ id, op, ...extra })}\n`); }); },
    close() { return new Promise((resolve) => { child.on('exit', resolve); child.stdin.end(); }); }
  };
}
function requestOn(send) {
  const params = [];
  const request = {
    input(name, type, value) { params.push(parameter(name, type, value)); return request; },
    async query(text) { const recordsets = await send(text, params); return { recordsets, recordset: recordsets.at(-1) || [] }; }
  };
  return request;
}
const running = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function createTestDatabase(connections = 4) {
  const name = `optilens_payments_test_${process.pid}_${Date.now()}`;
  const admin = connect('master');
  const drop = (database) => admin.send('query', { text: `ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]`, params: [] });
  // A run that was killed cannot tidy up. Remove its database once its process is gone.
  const [existing] = await admin.send('query', { text: 'SELECT name FROM sys.databases', params: [] });
  for (const row of existing) { const pid = /^optilens_payments_test_(\d+)_\d+$/.exec(row.name)?.[1]; if (pid && !running(Number(pid))) await drop(row.name).catch(() => {}); }
  await admin.send('query', { text: `CREATE DATABASE [${name}]`, params: [] });
  const idle = Array.from({ length: connections }, () => connect(name)), queue = [], all = [...idle];
  const take = () => (idle.length ? Promise.resolve(idle.pop()) : new Promise((resolve) => queue.push(resolve)));
  const give = (connection) => { const waiter = queue.shift(); if (waiter) waiter(connection); else idle.push(connection); };
  const run = async (text, params) => { const connection = await take(); try { return await connection.send('query', { text, params }); } finally { give(connection); } };
  const pool = {
    request: () => requestOn(run),
    transaction() {
      let connection;
      const end = async (op) => { try { await connection.send(op); } finally { give(connection); connection = null; } };
      return { async begin() { connection = await take(); await connection.send('begin'); }, commit: () => end('commit'), rollback: () => (connection ? end('rollback') : Promise.resolve()), request: () => requestOn((text, params) => connection.send('query', { text, params })) };
    }
  };
  return {
    pool,
    async migrate(file) { for (const batch of fs.readFileSync(path.join(__dirname, '..', '..', 'database', file), 'utf8').split(/^\s*GO\s*$/gim)) if (batch.trim()) await run(batch, []); },
    exec: (text) => run(text, []),
    async drop() {
      await Promise.all(all.map((connection) => connection.close()));
      await drop(name);
      await admin.close();
    }
  };
}
module.exports = { available, createTestDatabase };
