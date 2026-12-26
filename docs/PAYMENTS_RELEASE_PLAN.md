# Payments: workflow, migration and release plan

Status: built and tested with synthetic data. Not deployed. No migration applied, no customer payment posted.

## How a payment moves

| Step | Status shown | What proves it |
|---|---|---|
| Staff record the money received | Needs a customer, or Awaiting match | Staff confirm the money was received |
| Staff match it to open invoices | Ready for review | Amounts checked against live Innovations balances, less amounts held by other queued payments |
| A manager approves it | Posting to Innovations | Balances checked again under a lock |
| It is keyed into Innovations | Posted in Innovations | OptiLens reads the receipt back: account, amount, currency, date, method and every invoice must agree |
| It is sent to QuickBooks | Synced to QuickBooks | Payment and Deposit are read back |

Anything that does not agree becomes an Exception with the reason in words. Payments typed directly into Innovations appear at "Posted in Innovations" and are never sent back there.

### Innovations has no way to add a receipt

InnovaAPI publishes no operation that creates a receivables receipt, and its tables have no procedures or constraints that would make a direct insert safe. So staff key the approved payment once in Innovations, with the `OL-000123` number in the reference field, and OptiLens finds and verifies it. If the vendor supplies an operation, add a gateway in `lib/payments-gateway.js`; the rest does not change.

### QuickBooks

The existing sync covered invoices and credit memos only. This adds the payment leg. It always starts from the Innovations receipt, checks QuickBooks first, and creates only what is missing. A person starts each one; there is no schedule.

Discounts follow Innovations' own ledger. The Payment clears the invoices in full, and the Deposit carries a negative line to the discounts account, so the bank receives the cash. VAT is not changed. A read-only check of two years of Innovations discounts found every one posted this way. The sandbox step below proved QuickBooks accepts the negative deposit line.

Held, never guessed: allowances, unapplied amounts, currencies other than BBD, reversed or pending receipts, unmapped customers, receipts before the cutover date, and receipts quoting an `OL-` number that has not been verified. Processor fees are recorded and shown separately, never deducted and never posted.

## Why a payment cannot appear twice

- The form carries one submission key, so repeated submits return the same payment.
- Every change states the version it was based on; a stale or second approval is refused.
- One Innovations receipt can belong to only one staged payment (unique index).
- A similar receipt already in Innovations stops the approval until someone decides.
- QuickBooks requests reuse one identity per receipt and step, so a repeat after a lost reply returns the first result. The Payment and the Deposit are tracked separately.

## Permissions

| Permission | Allows |
|---|---|
| `payments.read` | See the queue |
| `payments.capture` | Record, match, check and cancel |
| `automation.manage` | Approve, link, withdraw, send to QuickBooks |
| `automation.read` | Reconcile with QuickBooks |

Only administrators have the new `payments` permissions after the update. Counter staff open `/modules/payments`, which shows Payments without the other Automation tabs.

## Migration

`063-payments-pipeline.sql` only adds: schema `payments` (receipts, allocations, receipt events) and `qbo.payment_ledger`, `qbo.payment_proposal_versions`. It is safe to run twice and changes no existing table. Number 062 is reserved by the staff attendance work.

## Settings

All are off or empty by default.

| Setting | Purpose |
|---|---|
| `OPTILENS_PAYMENTS_POSTING_ENABLED` | Allows approval for Innovations |
| `OPTILENS_PAYMENTS_INNOVATIONS_MODE` | `assisted` (the only mode today) |
| `OPTILENS_QBO_PAYMENTS_APPLY_ENABLED` | Allows writing payments to QuickBooks. In production the existing production apply switch must also be on |
| `OPTILENS_QBO_PAYMENT_METHOD_IDS` | Innovations method to QuickBooks method, such as `1:5,2:6` |
| `OPTILENS_QBO_PAYMENT_UNDEPOSITED_ACCOUNT_ID` | Where the Payment is held |
| `OPTILENS_QBO_PAYMENT_BANK_ACCOUNT_ID` | Where the Deposit goes |
| `OPTILENS_QBO_PAYMENT_DISCOUNT_ACCOUNT_ID` | Where discounts go. Without it, only discounted receipts are held |
| `OPTILENS_QBO_PAYMENT_CUTOVER_DATE` | Earlier receipts are never posted |
| `OPTILENS_QBO_PAYMENT_MANUAL_ENTRY_STOPPED` | `true` once staff have stopped entering these payments in QuickBooks |

The dev preview forces both posting switches off.

## Release order

Each step needs its own approval.

1. Back up the app database. Deploy with both switches off. This applies migration 063. Check the queue lists direct Innovations payments and that a comparison completes.
2. Give counter staff `payments.read` and `payments.capture`. Record and match real walk-ins; nothing leaves OptiLens.
3. Turn on Innovations posting. Take one small payment through and confirm the balance in Innovations.
4. In a QuickBooks sandbox, set the QuickBooks settings and post one single-invoice, one multi-invoice and one discounted payment. Done 25 December 2026 with made-up records:
   - Five receipts posted, each with exactly one payment and one deposit, and every invoice cleared. Repeating them created nothing.
   - The discount showed as a negative deposit line to the discounts account; the bank received only the cash.
   - A lost payment reply and a deposit that was never sent both recovered on retry without duplicates.
   - Found and fixed: a second receipt of the same amount from one customer on one day was held because of the first receipt's payment.
   - Not covered: the sandbox is a single-currency USD company. It accepted requests marked BBD and recorded USD without an error. The owner confirmed on 25 December 2026 that the live company's home currency is BBD.
   - Not covered: the ledger was held in memory for this run (the SQL ledger is covered by the local database tests), and Innovations was not involved.
5. Go-live day: stop manual payment entry in QuickBooks, set the cutover date to that day, and turn on QuickBooks payments. Post one, check the invoice balance and deposit, then continue.

## Rollback

Turn off either switch: work stops at that step and nothing is lost. The previous release can be restored without undoing the migration, since it does not read the new tables. Do not drop them once payments are recorded. A payment that did post is corrected in Innovations and QuickBooks by the normal reversal, never by editing these tables.

## Owner decisions (24 December 2026)

- Every payment method goes to the same bank account, with one deposit per receipt.
- Discounts are recorded the same way as in Innovations.
- Manual payment entry in QuickBooks stops once this is ready, so the cutover date is the go-live day. Until then `OPTILENS_QBO_PAYMENT_MANUAL_ENTRY_STOPPED` stays unset and nothing can post.

## Try it

`node test/helpers/payments-demo.js` opens the real screen on synthetic ledgers and a throwaway LocalDB database. `node --test test/payments-pipeline.test.js` runs the end-to-end scenarios the same way, and is skipped where LocalDB is not installed.
