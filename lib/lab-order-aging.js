const BATCH_SIZE = 500;
const INTERVAL_MS = 15 * 60 * 1000;
const AGING_SQL = `
SET NOCOUNT ON;
DECLARE @cutoff datetimeoffset = DATEADD(hour, -360, SYSDATETIMEOFFSET());
SELECT o.OrderID AS order_id,
  CONVERT(varchar(23), CAST((o.ReceivedTime AT TIME ZONE 'SA Western Standard Time' AT TIME ZONE 'UTC') AS datetime2(3)), 126) + 'Z' AS received_at
FROM dbo.Orders o
WHERE o.ShippedTime IS NULL AND o.OrderType IN (1, 3)
  AND o.ReceivedTime AT TIME ZONE 'SA Western Standard Time' <= @cutoff
  AND NOT EXISTS (
    SELECT 1 FROM dbo.OrderStatuses os JOIN dbo.StatusItems s ON s.StatusItemID = os.StatusItemID
    WHERE os.OrderID = o.OrderID AND s.Cancellation = 1
  )
ORDER BY o.OrderID;`;

function connectionConfig(env) {
  const mode = env.OPTILENS_LAB_ORDER_AGING_MODE;
  if (!mode || mode === 'off') return null;
  if (mode !== 'preview' && mode !== 'apply') throw new Error('Invalid lab order aging mode.');
  const url = new URL(env.OPTILENS_LAB_ORDER_AGING_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !url.pathname.endsWith('/functions/v1/lab-order-aging')) {
    throw new Error('Invalid lab order aging receiver URL.');
  }
  const secret = env.LAB_ORDER_AGING_SECRET;
  if (!secret) throw new Error('Lab order aging receiver secret is missing.');
  return { url, secret, dry_run: mode === 'preview' };
}

async function runLabOrderAging({
  env = process.env, fetchImpl = fetch, getPool = () => require('./db').getLiveSourcePool(),
} = {}) {
  const config = connectionConfig(env);
  if (!config) return { skipped: true };
  const pool = await getPool();
  const result = await pool.request().query(AGING_SQL);
  const orders = result.recordset.map((row) => {
    const id = Number(row.order_id);
    if (!Number.isSafeInteger(id) || id <= 0 || typeof row.received_at !== 'string'
      || !Number.isFinite(Date.parse(row.received_at))) throw new Error('Invalid Innovations order reference or timestamp.');
    return { order_id: id, received_at: new Date(row.received_at).toISOString() };
  });
  const totals = { warning: 0, due_without_ticket: 0, created: 0 };
  let teamReady = true;
  for (let i = 0; i < Math.max(orders.length, 1); i += BATCH_SIZE) {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lab-aging-key': config.secret },
      body: JSON.stringify({ dry_run: config.dry_run, orders: orders.slice(i, i + BATCH_SIZE) }),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('Lab order aging receiver rejected the batch (HTTP ' + response.status + ').');
    const body = await response.json();
    if (body.ok !== true || body.dry_run !== config.dry_run || !body.counts || typeof body.counts.team_ready !== 'boolean'
        || Object.keys(totals).some((key) => !Number.isSafeInteger(body.counts[key]) || body.counts[key] < 0)) {
      throw new Error('Lab order aging receiver returned an invalid acknowledgement.');
    }
    teamReady = teamReady && body.counts.team_ready;
    for (const key of Object.keys(totals)) totals[key] += body.counts[key];
  }
  return { dryRun: config.dry_run, teamReady, examined: orders.length, ...totals };
}

module.exports = { AGING_SQL, INTERVAL_MS, runLabOrderAging };
