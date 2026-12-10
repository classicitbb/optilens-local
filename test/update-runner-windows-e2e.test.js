const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { test } = require("node:test");
const project = path.join(__dirname, "..");
const run = promisify(execFile);
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const ps = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "";
function git(root, ...args) { return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim(); }
async function live(port) { const response = await fetch("http://127.0.0.1:" + port + "/api/health/live", { signal: AbortSignal.timeout(1000) }); return response.json(); }
async function waitUntil(fn) { for (let i = 0; i < 300; i++) { try { const value = await fn(); if (value) return value; } catch {} await delay(100); } throw Error("Fixture timed out"); }

const server = `
const fs = require("node:fs"), http = require("node:http");
const {execFileSync} = require("node:child_process");
const gate = require("./lib/update-drain").createUpdateDrain("data/update-drain.requested");
const revision = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
const startedAt = new Date().toISOString();
const mode = fs.readFileSync("mode", "utf8").trim();
const address = Number(process.argv[2]);
function busy(){ return fs.existsSync("data/busy"); }
const app = http.createServer((req,res) => {
 const health = {service:"optilens-local", ok: req.url === "/api/health/live" || mode !== "bad", application:{gitRevision:revision,startedAt}, liveGateway:{running:true,stale:false,lastSeenAt:startedAt},workers:{qbo:true,innovations:true}};
 if (req.url === "/api/monitor/update-drain") res.end(JSON.stringify({pid:process.pid,requested:gate.requested(),activeRequests:0,workersBusy:busy(),externalSyncBusy:false}));
 else if(req.url === "/api/health/live" || req.url === "/api/health") res.end(JSON.stringify(health));
 else res.end(fs.readFileSync("public/app.html"));
});
const tick = setInterval(() => { if (gate.stopRequested() && !busy()) { clearInterval(tick); app.close(() => process.exit(0)); app.closeIdleConnections?.(); } }, 75);
app.listen(address, "127.0.0.1", () => { if (!address) console.log(app.address().port); fs.writeFileSync("data/fixture-pid", String(process.pid)); });
`;

test("Windows guarded updater keeps a static PID, drains busy work, and restores the previous revision on failed readiness", { skip: !ps || process.env.OPTILENS_RUN_WINDOWS_UPDATE_E2E !== "1", timeout: 180000 }, async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"optilens-updater-fixture-"));
  const author=path.join(root,"author"), app=path.join(root,"app");
  let old, port;
  const running=new Set();
  try {
    fs.mkdirSync(author); git(author,"init","-b","master"); git(author,"config","user.name","Fixture"); git(author,"config","user.email","fixture@example.invalid");
    for (const dir of ["lib","public","scripts"]) fs.mkdirSync(path.join(author,dir));
    for (const name of ["scripts/apply-local-update.ps1","scripts/update-git-helpers.ps1","scripts/plan-update-scope.js","lib/update-manager.js","lib/update-drain.js"]) fs.copyFileSync(path.join(project,name),path.join(author,name));
    // Suppress actual host supervisor refresh in this fixture only; everything else is the real updater.
    const policy=path.join(author,"scripts","apply-local-update.ps1");
    const updater=fs.readFileSync(policy,"utf8");
    fs.writeFileSync(policy,updater.replace(/if \(Get-ScheduledTask -TaskName "OptiLens Local Watchdog"[^\n]+/g,"if ($false) {").replace("try { $monitorRelaunched = [bool](Update-HostMonitor) }","try { $monitorRelaunched = $false }"));
    fs.writeFileSync(path.join(author,"scripts","start-app.ps1"),String.raw`param([string]$ProjectRoot,[int]$Port)
if($ProjectRoot -notlike "*optilens-updater-fixture-*"){throw "Unexpected test checkout"}
$node=(Get-Command node -ErrorAction Stop).Source
Start-Process -FilePath $node -ArgumentList @("fixture-server.js",$Port) -WorkingDirectory $ProjectRoot -WindowStyle Hidden`);
    fs.writeFileSync(path.join(author,"scripts","smoke-check.js"),'console.log(JSON.stringify({ok:true}));');
    fs.writeFileSync(path.join(author,"fixture-server.js"),server);
    fs.writeFileSync(path.join(author,"package.json"),JSON.stringify({name:"update-fixture",version:"1.0.0",scripts:{test:"node -e \"process.exit(0)\""}}));
    fs.writeFileSync(path.join(author,".gitignore"),"data/\n");
    fs.writeFileSync(path.join(author,"mode"),"ok");
    fs.writeFileSync(path.join(author,"server.js"),"// fixture runtime marker 0\n");
    fs.writeFileSync(path.join(author,"public","app.html"),"before");
    git(author,"add","."); git(author,"commit","-m","fixture baseline");
    git(root,"clone",author,app);
    fs.mkdirSync(path.join(app,"data"));
    old=spawn(process.execPath,["fixture-server.js","0"],{cwd:app,windowsHide:true,stdio:["ignore","pipe","pipe"]}); running.add(old.pid);
    port=Number(await new Promise((resolve,reject)=>{old.stdout.once("data",resolve);old.on("error",reject);old.on("exit",()=>reject(Error("Fixture server exited")));}));
    assert.ok(port>1024); const before=await live(port);
    const commit=(name,data)=>{fs.writeFileSync(path.join(author,name),data);git(author,"add","--",name);git(author,"commit","-m","candidate");return git(author,"rev-parse","HEAD");};
    const runUpdate=(pid)=>run(ps,["-NoProfile","-ExecutionPolicy","Bypass","-File",path.join(app,"scripts","apply-local-update.ps1"),"-ProjectRoot",app,"-Port",String(port),"-PullGit","-GitRemote","origin","-GitBranch","master","-OwnRunner","-ExpectedProcessId",String(pid),"-DrainTimeoutSeconds","12"],{cwd:app,windowsHide:true,timeout:90000});
    const state=()=>JSON.parse(fs.readFileSync(path.join(app,"data","update-status.json"),"utf8").replace(/^\uFEFF/,""));
    const newStatic=commit("public/app.html","after"); await runUpdate(old.pid);
    assert.equal(git(app,"rev-parse","HEAD"),newStatic); assert.equal((await live(port)).application.startedAt,before.application.startedAt);
    assert.equal(await (await fetch("http://127.0.0.1:"+port+"/")).text(),"after"); assert.equal(state().staticOnly,true);
    const newRuntime=commit("server.js","// fixture runtime marker 1\n");
    const busy=path.join(app,"data","busy");fs.writeFileSync(busy,"busy");
    const apply=runUpdate(old.pid);
    await waitUntil(()=>fs.existsSync(path.join(app,"data","update-drain.requested")));
    assert.equal((await live(port)).application.startedAt,before.application.startedAt);fs.unlinkSync(busy);await apply;
    const healthy = await live(port); assert.equal(healthy.application.gitRevision,newRuntime); assert.notEqual(healthy.application.startedAt,before.application.startedAt);
    const pid=Number(fs.readFileSync(path.join(app,"data","fixture-pid")));running.add(pid);
    fs.writeFileSync(path.join(author,"mode"),"bad");git(author,"add","mode");commit("server.js","// fixture runtime marker 2\n");
    await assert.rejects(runUpdate(pid));
    assert.equal(git(app,"rev-parse","HEAD"),newRuntime); assert.equal((await live(port)).application.gitRevision,newRuntime); assert.equal(state().state,"rolled_back");
  } catch (error) {
    const detail = path.join(app, "data", "local-update.log");
    if (fs.existsSync(detail)) error.message += "\n" + fs.readFileSync(detail, "utf8").split(/\r?\n/).slice(-35).join("\n");
    throw error;
  } finally {
    const pf=path.join(app,"data","fixture-pid");
    if (fs.existsSync(pf)) running.add(Number(fs.readFileSync(pf)));
    for (const pid of running) { try { const p=await run(ps,["-NoProfile","-Command","Get-CimInstance Win32_Process -Filter "+JSON.stringify("ProcessId="+pid)+" | Select-Object -ExpandProperty CommandLine"],{windowsHide:true}); if(p.stdout.includes("fixture-server.js")) process.kill(pid); } catch {} }
    await delay(150);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
});
