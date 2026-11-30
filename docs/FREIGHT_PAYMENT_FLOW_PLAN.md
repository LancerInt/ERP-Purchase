# Freight Payment → Payments Made + Tally voucher + UTR + Bank reconcile — Plan

**Goal.** When you click **Payment** on an Inward Freight row, the payment should be
recorded in **Payments Made** (the hub), get an auto-generated **Tally voucher
number**, carry a **UTR / reference + proof attachment**, mark the freight
**Paid**, and later **reconcile** against the imported **bank statement**.

Chosen entry mode: **Record + auto-voucher** — the voucher number is minted
automatically; you enter the UTR/proof and bank details.

---

## Current reality (from code audit)

- The freight **Pay** page (`frontend/src/pages/freight/payments/new.jsx`) POSTs to
  `POST /api/purchase/freight/{id}/add-payment/`, which creates a
  **`FreightPaymentInbound`** row (`models.py` L3050) and calls
  `FreightAdviceInbound.update_payment_status()`. **It never creates a
  `PaymentMade`.**
- `PaymentMade` (the Payments Made hub, `models.py` L3676) has **no `freight`
  FK**. The only FA↔PaymentMade link is the reverse side of
  `FreightAdviceInbound.settled_from_payment` (used for Day-Book settlement, not
  for creating payments).
- `payment_no` is auto-minted `PAY-{year}-{n:05d}` in `PaymentMade.save()`.
  There is **no separate "Tally voucher number" field** anywhere — Tally identity
  is stored as the opaque `tally_guid`.
- Bank statements already import: `BankStatementUpload` + `BankStatementLine`
  (`apps/bank/models.py`) with `reference_no` (the UTR), `debit/credit`,
  `txn_date`, and `matched_vendor_payment` FK → `PaymentMade`. The
  `create-split-entry` endpoint supports `allocations=[{bill_id, amount}]` but is
  **bill-only — there is no `{freight_id, amount}` branch yet.**
- Attachments are generic `PurchaseAttachment(module, record_id)` — `module`
  already has both `'FREIGHT'` and `'PAYMENT'`, so a UTR proof needs **no schema
  change**.

### Pre-existing bugs to fix along the way (found during audit)
1. `apps/bank/views.py _record_line` sets `status='CONFIRMED'` on a PaymentMade,
   but valid statuses are DRAFT/APPROVED/SENT/CANCELLED. Should be `'APPROVED'`.
2. `PaymentMadeViewSet.perform_destroy` (`views.py` L6768) imports
   `from finance.models import BankStatementLine` and uses fields
   (`match_status`, `entry_created`, `match_notes`) that don't exist on the real
   `bank.BankStatementLine`. This path is broken/dead — reconcile it to the real
   `bank` model so undo works.

---

## Decision points (explained, for you to pick)

### A. Where the freight payment lives — **recommend Option A1**

- **A1 — One `PaymentMade` with a `freight` FK (single source of truth).**
  Add `freight = FK(FreightAdviceInbound, null=True)` to `PaymentMade`. The Pay
  action creates **one** `PaymentMade` (shows in Payments Made automatically) and
  updates the freight's `total_paid/balance/status`. Drop the parallel
  `FreightPaymentInbound` write for new payments (keep the model/table for
  historical rows; a tiny read-shim keeps the Freight Payments list working).
  - *Pro:* one record, one number, appears in the hub with no mirroring; bank
    reconcile already targets `PaymentMade`.
  - *Con:* one migration + a data path that recomputes freight status from
    `PaymentMade` instead of `FreightPaymentInbound`.

- **A2 — Keep `FreightPaymentInbound`, also mirror a `PaymentMade`.**
  Two records kept in sync (create both, delete both).
  - *Pro:* no change to existing freight-payment reads.
  - *Con:* two rows to keep consistent forever; double-counting risk; the exact
    class of bug this ERP has fought before (per memory: debit-note / dedup).

> **Recommendation: A1.** It's the "single source of truth" the request implies
> ("done in Payments Made"), and bank reconciliation already links to
> `PaymentMade`. A2's mirroring is the known double-count trap.

### B. Tally voucher number format — **recommend B1**

- **B1 — Reuse the `PAY-{year}-{n:05d}` series** that Payments Made already mints.
  The freight payment *is* a PaymentMade, so it naturally gets `PAY-2026-000NN`.
  Store the "this is the Tally voucher no" as a **new explicit field**
  `tally_voucher_no` on `PaymentMade` (minted = same as `payment_no`, or a
  separate counter) so it reads as a voucher number in both the ERP and any Tally
  export, distinct from the opaque `tally_guid`.
- **B2 — Separate freight series** `FPAY-{year}-{n:05d}` so freight payments are
  identifiable at a glance.
- **B3 — Manual entry** — you type the real Tally voucher number.

> You chose **auto-voucher**, so B1 or B2. **Recommendation: B1** (one series, one
> field `tally_voucher_no`), with B2 available if you want freight visually
> separated. Manual (B3) is ruled out by your "auto-voucher" choice.

---

## Build plan (phased, test-first per house rule)

### Phase 0 — Fix the two pre-existing bugs (small, isolated)
- `_record_line`: `status='CONFIRMED'` → `'APPROVED'`. Test: create-entry from a
  statement line yields a valid-status PaymentMade.
- `perform_destroy`: point at `bank.models.BankStatementLine` and its real fields
  (`matched_vendor_payment`); clear the link on undo. Test: delete a
  bank-created payment → statement line returns to unrecorded.

### Phase 1 — Data model (migration)
- Add `PaymentMade.freight = FK('purchase.FreightAdviceInbound', null=True,
  blank=True, SET_NULL, related_name='hub_payments')`.
- Add `PaymentMade.tally_voucher_no = CharField(blank, default='')`, minted in
  `save()` (B1: same value as `payment_no`, or its own `FVCH-`/`PAY-` counter).
- Migration `0140_paymentmade_freight_and_voucher`.
- Tests: migration applies; a freight-linked PaymentMade saves with a voucher no.

### Phase 2 — Pay action creates a hub PaymentMade (the core change)
- New/changed endpoint for the freight Pay button. Two options:
  - extend `add_payment` on `FreightAdviceInboundViewSet` to create a
    `PaymentMade` (freight set, vendor = transporter's vendor/party, amount,
    date, mode, bank_account, reference_no=UTR, notes), then call
    `freight.update_payment_status()`; **or**
  - a dedicated `POST /api/purchase/freight/{id}/pay/` that does the same and
    returns the new `payment_no` + `tally_voucher_no`.
- `update_payment_status()` must count hub `PaymentMade`s (not
  `FreightPaymentInbound`) when A1 is chosen — update
  `get_total_paid()`/`update_payment_status()` to sum
  `freight.hub_payments`.
- Enforce existing rules: not INVOICE_INCLUDED, not freight_terms=PAID,
  amount ≤ balance, LINEHAUL full-pay.
- Tests: pay full → freight status PAID, total_paid=payable, a PaymentMade exists
  with freight FK + voucher no; partial on non-linehaul → PARTIALLY_PAID; linehaul
  partial rejected; invoice-included rejected.

### Phase 3 — Frontend Pay dialog (Record + auto-voucher)
- Clicking **Payment** on an Inward Freight row opens a dialog:
  amount (default = balance), **bank account** (from `bank/accounts`), **mode**
  (NEFT/RTGS/…), **value date**, **UTR / reference**, optional **proof file**.
  Voucher number is shown as "auto" (minted on save), not entered.
- On submit → Phase-2 endpoint; on success → attach proof as
  `PurchaseAttachment(module='PAYMENT', record_id=<payment.id>)`; toast the new
  `tally_voucher_no`; refresh the row to **Paid**.
- The freight row's existing Freight Payments list + the Payments Made list both
  now show the payment (hub FK). Freight Payments list reads hub payments when A1.
- Tests: dialog validation (amount ≤ balance), proof upload path.

### Phase 4 — Bank-statement reconciliation for freight
- Add a `{freight_id, amount}` branch to `create-split-entry` (or a sibling
  `create-freight-entry`) in `apps/bank/views.py`, mirroring the bill path:
  create the PaymentMade with `freight` set, `reference_no = line.reference_no`
  (the UTR), `bank_account`, `txn_date`; set `line.matched_vendor_payment`; call
  `update_payment_status()`.
- Auto-match helper: when a statement line's `reference_no` (UTR) equals a freight
  payment's `reference_no`, suggest/confirm the match and stamp the **actual value
  date** from the statement.
- Inbox: unrecorded freight-debit lines surface for one-click recording.
- Tests: split-entry with `allocations=[{freight_id, amount}]` records + links;
  UTR auto-match links the right freight; undo clears both sides.

### Phase 5 — Verify end-to-end + deploy notes
- Manual run on localhost: pay a waiting freight → see it in Payments Made with
  `PAY-…` voucher → import a bank statement line with that UTR → it reconciles →
  freight shows Paid, line shows recorded.
- Restart Django after each backend change (`--noreload`).

---

## Open questions for you
1. **A1 vs A2** (single PaymentMade vs mirror) — I recommend **A1**.
2. **B1 vs B2** voucher series — same `PAY-` series, or a separate `FPAY-`?
3. Should the freight **Pay** button go through the **same dialog** everywhere
   (Inward Freight list + Freight Payments "Pay"), or only the Inward list for now?
4. Is the **transporter → vendor** link reliable for setting `PaymentMade.vendor`,
   or should freight payments allow a transporter-only payee?

Nothing here is built yet — this is the plan for your sign-off.
