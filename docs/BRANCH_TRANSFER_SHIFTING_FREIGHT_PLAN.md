# Branch Transfer → Inter-shifting → Local Freight — build plan

**Goal.** Warehouse-to-warehouse goods movement, end to end:
a **Branch Transfer** or **Inter-shifting** document (from/to warehouse + goods)
generates a **Local Freight** movement that is **In Transit** until the
destination confirms arrival (auto on a matching receipt, or a manual button),
matched on **freight ref + lorry no**, with **attachments** (dispatch slip +
arrival proof) throughout.

Decisions locked with Swetha:
- Movements **come from** Branch Transfer / Inter-shifting (not created manually
  on Local Freight).
- Arrival: **either** — auto-flip when a matching destination receipt exists,
  **and** a manual "Confirm arrival" button as fallback.
- Local Freight: **From** and **To** as separate columns + an **Attachments**
  column + a **Source** column (Branch Transfer / Inter-shift + its doc no).

---

## Reality check (from the code audit)

- `StockTransferDC` and `WarehouseShifting` in `apps/inventory/models.py` are
  **stubs** — only `dc_no`/`transfer_date` and `reference_no`/`shift_date`. No
  from/to warehouse, no goods lines, no status, **no API** (only Stock
  Declarations is routed in the standalone).
- `LocalFreight` has **one** `factory` warehouse FK + free-text `dc_from`/`dc_to`;
  `freight_no` is unique (so one row per movement, two states — chosen design).
- `ReceiptAdvice` (GRN) records the **destination** warehouse + `vehicle_number`
  + `freight_bill_no` — the natural arrival-side match, but no link to
  LocalFreight today.
- `Warehouse` (core) has company + name + type; two warehouses under one company
  is a valid internal move.

So this is a **multi-module build**, not a Local Freight tweak.

---

## Phases (demo-first per piece, test-first backend)

### Phase A — Branch Transfer document (Inventory)
Flesh out `StockTransferDC` (or a new model) into a real document:
- fields: `transfer_no` (auto BT-YYYY-NNNN), `from_warehouse`, `to_warehouse`
  (both core.Warehouse FKs), `transfer_date`, `status`
  (DRAFT/DISPATCHED/IN_TRANSIT/RECEIVED), goods lines (product + qty), `remarks`.
- API: list/create/detail + a `dispatch` action.
- Frontend: Inventory → Transfers list + create form (band header, standard
  template). Attachments (module='TRANSFER').

### Phase B — Inter-shifting document (Inventory)
Same shape for `WarehouseShifting` (SH-YYYY-NNNN). from/to warehouse + goods +
status. (Difference from Branch Transfer is business meaning — shifting = same
company godown move; transfer = branch/sister. Both feed freight the same way.)

### Phase C — Generate Local Freight from the source
When a Branch Transfer / Inter-shift is **dispatched**, create (or link) a
LocalFreight row:
- add to LocalFreight: `source_type` (BRANCH_TRANSFER/INTER_SHIFT),
  `source_id`, `from_warehouse`, `to_warehouse`, `movement_status`
  (IN_TRANSIT/RECEIVED), `arrival_date`, `received_by`, and a match key
  (`match_ref` + `lorry_no`).
- the freight row starts **In Transit**.

### Phase D — Arrival: auto-match + manual confirm
- **Auto:** when a destination `ReceiptAdvice` (or the transfer's own
  receive step) with the same `match_ref` + `lorry_no` lands, flip the freight
  (and the source doc) to **RECEIVED**, stamp arrival date.
- **Manual:** a "Confirm arrival" endpoint + button (arrival date + received-by)
  as fallback.
- Both paths converge on the same RECEIVED state.

### Phase E — Local Freight page
- From / To as **separate columns**, **Source** column (BT/SH + doc no),
  **Attachments** column (viewer), **Status** pill (In Transit / Received),
  Confirm-arrival action on in-transit rows. Band header.

### Phase F — Verify
End-to-end on localhost: create a Branch Transfer → dispatch → Local Freight
appears In Transit → book destination receipt (or click Confirm) → flips to
Received. Tests green per phase, esbuild clean, Django restarted.

---

## Decisions locked (round 2)
1. **Two separate documents** — Branch Transfer (BT-YYYY-NNNN) and Inter-shifting
   (SH-YYYY-NNNN), separate pages + nav, identical freight behaviour.
2. **Goods lines + movement** — each doc carries from/to warehouse + product
   lines (product + qty) + the freight movement.
3. **Freight always on dispatch** — every dispatched transfer/shift creates a
   Local Freight row (In Transit). (No own-vehicle exception for now.)

## Build order
A. Branch Transfer document (model + goods lines + API + page, test-first)
B. Inter-shifting document (same shape)
C. On dispatch → create Local Freight (In Transit), carrying source + from/to +
   match key (ref + lorry)
D. Arrival: auto-match on destination receipt + manual Confirm button → Received
E. Local Freight page: From/To cols, Source col, Attachments, Status pill
F. Verify end-to-end

Nothing built yet — this is the plan for sign-off. The interactive demo
(artifact RcSt6dM3P5XqCPnj5K8ZiG) shows the Local Freight end (Phase E) with
From/To split, Source, attachments, and In-Transit → Received.
