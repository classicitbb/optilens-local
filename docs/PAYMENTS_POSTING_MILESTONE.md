# Controlled payment posting: validation and build boundary

## Read-only validation, 19 November 2026

Five recent source receipts were compared with production QuickBooks. Only aggregate findings and field semantics are recorded here; customer, invoice, receipt and accounting record identities remain in the authorized systems.

- One receipt has matching customer/date/net amount, complete invoice allocations and one linked deposit. Follow-up confirmed the Cash method, BBD currency and the expected bank destination; all five source customer currency records use the two-decimal local currency. It remains a historical candidate; no source marker or persistent link was added.
- Two receipts have customer/date/amount candidates with genuinely different invoice allocations. One splits part of a source allocation onto a different invoice. The other uses an entirely different invoice set. These are accounting exceptions, not missing transactions to recreate.
- One receipt lacks a confirmed app-owned customer mapping. Its uniquely numbered invoice points to one QBO customer whose company name matches the source customer name, while its display name differs. This is supporting evidence for human confirmation, not an automatic mapping. A payment linked to that invoice has a different date and amount; it does not establish a receipt match.
- One discounted receipt has an existing same-date QBO payment for the gross allocated invoice amount rather than the net receipt. Its invoice set is already linked to that payment. Discount treatment and actual cash/deposit evidence must be reviewed before any correction. Never create another receipt payment merely because exact net-amount matching fails.
- Sample cash and cheque candidates use the corresponding QBO Cash and Cheque methods. Do not apply the original design's historical swap observation as a blanket correction of existing transactions.
- Active QBO Cash, Cheque, Credit Card, Direct Debit and Wire Transfer methods exist. The company reports multicurrency enabled and BBD as home currency. Source customer currency metadata must be validated before a posting proposal can be approved.
- Separate customer-discount and cost-of-sales discount accounts exist, as do bank and petty-cash destinations. The business owner must select the intended treatment; account names alone do not authorize it.
- Recent source status codes vary. Frequency does not prove their semantics: do not infer a posting-status allowlist from the dominant code.

## Next implementation milestone

Build an app-owned proposal/approval ledger before adding a QuickBooks transaction-write route. The initial pilot should hold discounts, allowances, reversals, unapplied amounts, unknown currency/status/methods and historical conflicts unless each is separately resolved.

### Durable identity and evidence

- Scope every ledger identity by source system, source receipt ID, QBO environment and company.
- Keep an immutable proposal version with source receipt/allocation hash, confirmed customer/method/currency/destination configuration, observed QBO evidence hash and validation-policy version.
- Preserve discovered candidates separately from confirmed destination links. An unmarked historical candidate never becomes a posting target merely by having one close match.
- Capture approver, approval time and approved proposal version. Audit every app-owned state change using the existing append-only audit mechanism.
- Re-read source and destination evidence immediately before apply. A changed hash invalidates approval and requires review.

### Payment and Deposit are separate steps

Maintain independent step status, stable request identity, destination ID, attempt count and outcome. Serialize apply per receipt/company with a database lock and unique constraints.

1. `review_required`: unresolved decisions or exception evidence.
2. `ready_for_approval`: all deterministic rules pass; no financial write authorized yet.
3. `approved`: a specific proposal version has an explicit approver.
4. `payment_pending`: reconcile again, then create only if no existing or ambiguous evidence remains.
5. `deposit_pending`: Payment is independently verified; reconcile/create only its Deposit.
6. `posted`: both destination records are independently re-read and verified against the approved proposal.
7. `exception`: ambiguity, external edit, contradictory financial evidence or uncertain write outcome; never retry a create blindly.

An interrupted Payment response must reconcile before retry. A failed Deposit cannot cause another Payment create. Rate-limited or transient reads receive bounded retries; uncertain writes remain visible for reconciliation. Cancelling approval does not void an existing accounting entry.

### Gates and acceptance

- Separate payment review, approval/apply and future automatic-post gates. Existing invoice auto-post must never enable payments implicitly.
- No source writeback, bill posting or scheduled payment processing in this milestone.
- Validate fresh/read-only modes, cross-company/environment separation, concurrent approvals, changed evidence, duplicate markers, manual unmarked entries, timeout-after-create, Deposit-only retry and partial/duplicate deposits.
- Complete an explicitly approved small pilot and verify invoice balances, net receipt, method, currency and bank deposit directly in QuickBooks before considering batches.

## Owner decisions and remaining validation

The owner has named the bank account for cash deposits (recorded in QuickBooks, not here) and Discounts given for payment discounts, subject to validated accounting treatment. These are business routing decisions; no account configuration or accounting transaction was changed. The owner has since settled discounts, the bank account and the cutover: see the release plan.

## Status

The ledger, approval rules and writer described above are built and switched off. They ship in migration 063 (the earlier draft called it 061). See [PAYMENTS_RELEASE_PLAN.md](PAYMENTS_RELEASE_PLAN.md) for how they are tested, switched on and rolled back.

A discount is not placed on the QuickBooks Payment itself, since the API does not document that. It is a line on the Deposit.
