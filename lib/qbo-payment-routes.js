'use strict';

const PREFIX = '/api/automation/qbo-payments';
const VIEW = ['automation.read', 'payments.read'];
const CAPTURE = ['payments.capture'];
const APPROVE = ['automation.manage'];
const error = (message, statusCode) => Object.assign(new Error(message), { statusCode });

// action: [permission, handler]. Recording and matching is separate from posting.
const RECEIPT_ACTIONS = {
  customer: [CAPTURE, (service, id, body, actor) => service.assignCustomer(id, body, actor)],
  allocations: [CAPTURE, (service, id, body, actor) => service.allocate(id, body, actor)],
  cancel: [CAPTURE, (service, id, body, actor) => service.cancel(id, body, actor)],
  check: [CAPTURE, (service, id, body, actor) => service.check(id, actor)],
  post: [APPROVE, (service, id, body, actor) => service.post(id, body, actor)],
  retry: [APPROVE, (service, id, body, actor) => service.retry(id, body, actor)],
  link: [APPROVE, (service, id, body, actor) => service.link(id, body, actor)],
  withdraw: [APPROVE, (service, id, body, actor) => service.withdraw(id, body, actor)]
};

function createPaymentRoutes({ loadReview = (options) => require('./qbo-payment-service').loadPaymentReview(options), getService = () => require('./payments-service').paymentsService() } = {}) {
  return async function handleQboPaymentRoute({ req, res, url, handleApi, readJsonBody, requirePermission }) {
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    const allow = async (permissions) => {
      let refusal;
      for (const permission of permissions) {
        try { return await requirePermission(req, permission); }
        catch (failure) { if (failure.statusCode !== 403) throw failure; refusal = failure; }
      }
      throw refusal;
    };
    const may = (permissions) => allow(permissions).then(() => true, () => false);
    // Connection errors can contain private infrastructure identifiers.
    const guarded = async (work, message) => {
      try { return await work(); }
      catch (failure) {
        if ([400, 401, 403, 404, 409, 503].includes(failure.statusCode) && !failure.qbo && !failure.number) throw failure;
        console.error('Payments request failed:', failure.code || failure.number || failure.statusCode || failure.name);
        throw error(message, 503);
      }
    };
    const unavailable = 'Payments are unavailable. Check the app database and Innovations connection on the service host.';
    const path = url.pathname.slice(PREFIX.length);
    const search = (name) => url.searchParams.get(name);
    const dates = () => ({ from: search('from'), to: search('to'), limit: search('limit') });

    await handleApi(res, async () => {
      if (path === '/review' || path === '/reconciliation') {
        await requirePermission(req, 'automation.read');
        if (req.method !== 'GET') throw error('Comparing payments is read-only.', 405);
        return guarded(() => (path === '/review' ? loadReview(dates()) : getService().reconcile(dates())), 'Payment comparison is unavailable. Verify the source database, app database and protected QuickBooks connection on the service host.');
      }
      const receipt = /^\/receipts\/([0-9a-f-]{36})(?:\/([a-z]+))?$/i.exec(path);
      if (req.method === 'GET') {
        await allow(VIEW);
        const [capture, approve, compare] = await Promise.all([may(CAPTURE), may(APPROVE), may(['automation.read'])]);
        if (path === '/queue') return guarded(async () => ({ ...(await getService().queue()), can: { capture, approve, compare } }), unavailable);
        if (path === '/customers') { await allow(CAPTURE); return guarded(async () => ({ customers: await getService().searchCustomers(search('search')) }), unavailable); }
        if (receipt && !receipt[2]) return guarded(() => getService().detail(receipt[1]), unavailable);
        if (receipt && receipt[2] === 'matching') return guarded(() => getService().matching(receipt[1]), unavailable);
        throw error('Payment route not found.', 404);
      }
      if (req.method !== 'POST') throw error('Payment route not found.', 404);
      if (path === '/receipts') { const actor = await allow(CAPTURE); const body = await readJsonBody(req); return guarded(() => getService().capture(body || {}, actor.userId), unavailable); }
      if (path === '/check-posting') { const actor = await allow(CAPTURE); return guarded(() => getService().checkPosting(actor.userId), unavailable); }
      const action = receipt && Object.hasOwn(RECEIPT_ACTIONS, receipt[2] || '') && RECEIPT_ACTIONS[receipt[2]];
      if (action) { const actor = await allow(action[0]); const body = await readJsonBody(req); return guarded(() => action[1](getService(), receipt[1], body || {}, actor.userId), unavailable); }
      const quickbooks = /^\/innovations\/(\d{1,9})\/quickbooks$/.exec(path);
      if (quickbooks) { const actor = await allow(APPROVE); return guarded(() => getService().syncToQuickBooks(quickbooks[1], actor.userId), 'QuickBooks could not be reached. Nothing is assumed to have posted; check this payment again.'); }
      throw error('Payment route not found.', 404);
    });
    return true;
  };
}
module.exports = { createPaymentRoutes, handleQboPaymentRoute: createPaymentRoutes() };
