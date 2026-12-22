# Innovations → QuickBooks invoice sync

The integration reads `FinARSalesJournal` through the existing read-only Innovations source adapter and writes only to QuickBooks plus the private `optilens_local` database. It does not write to Innovations.

## Credential setup

The server resolves QuickBooks credentials only from host-only Windows-protected
stores, never from the browser-accessible Credentials Vault. Sandbox and
production credentials use different files and cannot overwrite each other:

- `data/qbo-sandbox-secrets.json` for sandbox.
- `data/qbo-production-secrets.json` for production.

Both files are DPAPI-protected for the Windows host account. Required fields
are `clientId`, `clientSecret`, `refreshToken`, `accessToken`, `realmId`,
`createdAt`, and `environment`. Optional fields are `vatZeroTaxCodeId` and
`vatStandardTaxCodeId`.

The existing sandbox scaffold can be reauthorized at `http://localhost:8000/connect`, then the rotated token can be migrated with:

```powershell
npm run qbo:auth:migrate-vault
```

This imports into the protected **sandbox** store. It refuses production values.
After a successful dry run, remove the legacy sandbox `.env` and
`data/tokens.json` manually. Do not use either as a long-term server credential
store.

Select the environment explicitly with the machine-level setting
`OPTILENS_QBO_ENVIRONMENT`. It defaults to `sandbox` when unset. Do not set it
to `production` during the sandbox pilot.

## Modes

Preview only (default):

```powershell
npm run qbo:invoice-sync
```

Apply to the configured QBO environment:

```powershell
npm run qbo:invoice-sync:apply
```

The scheduled-task installer defaults to dry-run. Apply mode requires an explicit `-Apply`:

```powershell
npm run qbo:invoice-sync:task:install
powershell -File scripts/install-qbo-invoice-sync-task.ps1 -Apply
```

## Production cutover and approval policy

Production is reconciliation-first and fail-closed. A production run never creates
or updates a QBO transaction directly, including when `--apply` is used. For each
Innovations invoice it searches both QBO `Invoice` and `CreditMemo` records by
`DocNumber`, then accepts only one record whose private note is exactly
`OptiLens source Innovations invoice {InvoiceID}`.

- One exact existing match is linked to the private ledger without changing QBO.
- No match becomes a durable `pending_approval` create proposal.
- A changed source invoice linked to a QBO transaction becomes a durable
  `pending_approval` update proposal.
- Zero, multiple, wrong-type, or incorrectly marked matches are exceptions. The
  integration does not guess or create a duplicate.

An authenticated automation manager may apply one pending proposal through:

`POST /api/automation/qbo-invoices/{sourceInvoiceId}/approve`

That operation re-reads the Innovations invoice, QBO mappings, and QBO record.
For updates it also compares the live QBO transaction with the snapshot captured
during reconciliation. Any change since review blocks the write and requires a new
reconciliation. Production writes additionally require the host-only setting:

```text
OPTILENS_QBO_PRODUCTION_APPLY_ENABLED=true
```

Leave the setting absent or false during reconciliation and review. Do not add it
to committed `.env` files. The ledger and append-only audit log retain the proposal,
approver, QBO ID, snapshot hash, and final result.

## Cutover date and automatic apply (decided 2026-11-11)

Invoices dated before the cutover were imported into QBO from the CSV export
(`invoice-export-quickbooks-combined-mssql.sql`) and carry no OptiLens marker,
so the sync never looks at them. Set the host-only setting:

```text
OPTILENS_QBO_CUTOVER_DATE=YYYY-MM-DD
```

A production run refuses to start without it, and every discovery window is
clamped to start on or after it. Stop the CSV import for invoices dated on or
after the same date, or they will be duplicated.

Discovery uses the same scope as the CSV export: the export's order types, and
it excludes accounts 3628, 1000, 1001, 650044, IDS, OSVS, BOS, PSMT, any account
ending in `ED`, and inactive customers. PSMT invoices (taken from `Invoices` in
the CSV export) are not synced yet and stay on the CSV path.

Automatic production writes need both host-only settings:

```text
OPTILENS_QBO_PRODUCTION_APPLY_ENABLED=true
OPTILENS_QBO_PRODUCTION_AUTO_APPLY=true
```

With both set, an apply run (`--apply` or the task installed with `-Apply`)
applies each proposal immediately through the same re-checks as a manual
approval (fresh Innovations read, payload hash, QBO search, snapshot hash).
Anything those checks reject stays an exception or failure for review. The audit
event records `approvalPolicy: automatic-production-apply`.

## Records and audit

`qbo.invoice_sync_ledger` is the idempotency and reconciliation ledger. It stores one row per Innovations invoice and QBO realm, source totals and timestamps, QBO transaction IDs, payload hash, status, retry count, and errors.

`core.audit_events` is the append-only audit trail. It records discovery exceptions and successful QBO create/update actions with actor, source invoice, QBO realm, transaction type, and result. The ledger answers “what is the current sync state?”; the audit trail answers “what action occurred, when, and under which trigger or actor?”

The authenticated read endpoint is:

`GET /api/automation/qbo-invoices/ledger`

## Current scope

- Invoice source: `FinARSalesJournal`.
- One source invoice becomes one QBO `Invoice`.
- Credit source rows become QBO `CreditMemo` records.
- Customer and service-item matching is exact and exception-based.
- One item rule is not exact: an Innovations `Credit Memo` with no QuickBooks item of its own
  uses the `Rx Credit Orders - {group}` item for the same customer group. An exact
  `Credit Memo Orders - {group}` item takes priority if one is added. Credits still wait for
  a person to approve them.
- VAT code IDs must be configured in the vault; no tax code is guessed.
- Freight, discounts, payments, cancellations, and automatic credit application are not enabled.
- The default discovery window is the last 90 days; manual date filters are supported by the API.

## Automatic customer creation and linking

The QBO edition owns the OptiLens Local customer registry. An automation manager
can save a customer using a POST to
`/api/automation/qbo-invoices/customers` with JSON fields `account` and `name`.
The response includes the local customer ID. A GET on the same route shows
the configured company's customer jobs and destination errors.

Set `OPTILENS_CUSTOMER_SYNC_ENABLED` to enable customer processing on existing
invoice apply runs. Preview runs leave customer records and jobs untouched.
The apply worker reads Innovations customer identities, handles queued local
customers and stores QuickBooks links in the existing company-scoped mapping
table. QuickBooks is a destination in this workflow.

`OPTILENS_INNOVATIONS_CUSTOMER_CREATE_ENABLED` separately enables customer
creation through the authenticated InnovaAPI customer endpoint. QuickBooks
production customer creates require `OPTILENS_QBO_PRODUCTION_APPLY_ENABLED`.
Invoice proposals and transaction approval still follow the existing policy.

The customer registry and its company job are committed together. The worker
serializes customer processing with a SQL application lock. Each destination
reconciles before a create. QuickBooks uses a stable customer request ID.
If InnovaAPI may have accepted a create and the master lookup still finds
nothing, the job remains visible for review and checks again on later runs.
A confirmed mapping or a unique verified account match can resolve a job.

## Historical credit links (no QuickBooks writes)

From QuickBooks Sync > Exceptions, open the credit and choose **Review existing credit**.
OptiLens checks for one and only one same-number credit memo across QuickBooks invoices and credit
memos. It checks the active company's confirmed customer mapping, transaction date, exact gross
and tax in cents, and the source journal's independently verified currency. A positive amount
on a QuickBooks credit memo is compared as a credit. Missing evidence, another OptiLens record's
marker, or any difference keeps the exception open.

The credit review is available only to users with automation.manage. Confirmation re-reads the
source and target, rejects stale evidence, and commits the private ledger link and core audit record
in the same SQL transaction. It does not create, edit, post or apply a credit in QuickBooks. Future
sync skips a historically linked credit rather than treating it as a request to update QuickBooks.

Before enabling matching, confirm the currency of FinARSalesJournal totals from the accounting source.
Set the host-only OPTILENS_QBO_SOURCE_JOURNAL_CURRENCY only for a journal whose totals are verified
to be in one currency; leave it unset for mixed or unknown currency. Do not use the customer's
current price list or the QuickBooks company currency as a substitute for that verification.
There is no new database migration or Lovable dependency. First verify a real exception using the
read-only review; confirm only an exact match and confirm the audit entry and skip on the next recheck.