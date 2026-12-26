# Integration Operating Rules

This public file records boundaries, not private topology.

- Verify every required connector in the active session using a harmless read-only call.
- Access to GitHub does not grant access to hosts, databases, accounting, mail, or the hosted website.
- Use scoped, authenticated, audited integration tools.
- Keep credentials and private infrastructure details in approved secret/configuration systems.
- Keep customer-safe hosted behavior separate from private operational access.
- Use versioned contracts, idempotency, bounded retries, audit context, and reconciliation.
- For assigned repository build tasks, production application deployment, app-database migrations, restart, and health verification are standing-authorized. Source-system writes, external sends, credential/permission changes, destructive actions, and access expansion remain separately controlled unless the task expressly includes them.
- Record new non-sensitive connector names and contract ownership here; record private access details only in the approved secure system.
- Remote Desktop Commander can reach the approved controller for the existing SSH route in the remote operations runbook. A harmless host-identity check and an SSH inventory that returned only configuration presence verified the route. Keep SSH key material and protected configuration on the authorized hosts.

## RX Capture image extraction

- The server calls the configured OpenAI Responses-compatible endpoint with one or two image inputs and a strict normalized-order JSON Schema.
- Credentials resolve server-side from the existing assistant/OpenAI Credentials Vault entry, with `OPENAI_API_KEY` retained only as a legacy fallback. The browser never receives the key.
- Credentials → API Keys exposes a dedicated OpenAI API entry with provider, base URL, model, and masked API key fields; its harmless connectivity check uses bearer authentication against the provider model list.
- RX-specific non-secret configuration names are `OPENAI_RX_MODEL`, `OPENAI_RX_BASE_URL`, and `RX_CAPTURE_RETAIN_IMAGES`.
- Requests set provider storage off. Local temporary images are removed after successful extraction unless retention is deliberately enabled.
- A live extraction is billable and must not be used as a harmless connector check. Verify configuration without logging secret values; perform a real-image call only with explicit authorization and suitable patient-data approval.

## Clearance sale-data projection

- The internal preview uses the existing authenticated inventory API; the standalone export contains sale-facing fields only and is not a new public connector.
- Daily refresh currently means a 24-hour read-through cache. External hosting and outbound scheduled publication are not configured or authorized.
- Owner-confirmed source interpretation for clearance: numeric supplier USD cost per pair. BBD each selling price uses half that number multiplied by 2.66. The source displayed BBD-each label must not cause another currency conversion.

- Prepared clearance publication uses a dedicated website receiver with existing catalog:write API-key authority. Private link tokens stay host-local and are sent only as a hash during publication. Source reads remain read-only. The website applies authenticated admin family exclusions before returning sale JSON; its RLS tables are not anonymously readable. No live connector write or scheduled task was enabled in the build.

- Approved clearance activation is live. Public RPC wrappers are invokers; private implementations check the capability token, scoped key, or authenticated admin role. Two scoped website migrations are recorded. The publisher's protected configuration is restricted to administrators/SYSTEM; its daily task uses the unattended service identity and was verified with positive receiver acknowledgement. The app/source inventory read remains SELECT-only.

## Payments pipeline

Innovations is the only route to QuickBooks for a payment. OptiLens reads Innovations with SELECT only; approved walk-ins are keyed there by staff and verified by reading them back. The QuickBooks payment writer can only create a Payment or a Deposit, needs its own switch, and is never enabled by invoice posting. Contract, permissions and settings: `docs/PAYMENTS_RELEASE_PLAN.md`.

## Payment review

`GET /api/automation/qbo-payments/review` uses the existing Innovations read adapter, app-owned confirmed customer mappings and protected QuickBooks company connection. It requires `automation.read` and belongs to the QBO edition. Receipt/allocation source tables are `FinARPayments` and `FinARPaymentLinks`; destination evidence uses QuickBooks Invoice, Payment and Deposit reads. No new credential, transaction write, schedule or CV Web connector is enabled.

## Customer creation sync

Customer creation uses the existing InnovaAPI client and its documented customer POST operation. Source reconciliation uses the read-only customer master. `OPTILENS_CUSTOMER_SYNC_ENABLED` gates the apply worker. `OPTILENS_INNOVATIONS_CUSTOMER_CREATE_ENABLED` gates Innovations customer writes. QuickBooks production uses the existing apply gate and protected company configuration. Follow the QBO invoice sync runbook for activation and review.
