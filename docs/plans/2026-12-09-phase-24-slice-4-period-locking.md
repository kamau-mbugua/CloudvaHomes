# Phase 24, slice 4: period locking

The fourth slice of Phase 24. Plan: `docs/plans/2026-12-09-phase-24-plan.md`. Slices 1–3
are built:
- `…-slice-1-chart-and-journal.md`;
- `…-slice-2-agencies-stays-funds.md`;
- `…-slice-3-monthly-export.md`.

Read their decisions and review notes first.

**The feature:** an organisation can lock its books through a month that has ended, for
example after its accountant has imported March. Once locked:

- **That month's journal no longer changes when records are added.** A record added later
  with a date in a locked month is booked on the first day of the first open month. The
  record itself keeps the date staff gave it; only its place in the journal moves.
- **Editing a record that is booked in a locked month is refused.** The fix is a void (which
  is booked today) and a new record, as plan decision 3 already does for corrections.
- **Changes the lock can't stop** (the chart, charge names, agreements) are flagged: the
  locked month shows "changed since locked".
- **Unlocking needs a step-up code.** When the organisation turns on the new approval rule,
  it also needs a second person.

Locking is optional. An organisation that never locks sees no change at all.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

### 1. A lock is a boundary, with a history

**Books are locked through a month.** Every month up to and including it is locked. There
are no gaps, the same as a "lock date" in Xero or QuickBooks.

**Every change to the boundary is an event.** The current boundary, and the boundary at any
past moment, are read from the events.

```prisma
enum PeriodLockEventKind {
  LOCK
  UNLOCK
}

enum PeriodLockEventStatus {
  APPLIED
  PENDING // an unlock waiting for a second person
  REJECTED
}

/// Phase 24, slice 4: each change to "books locked through". Never edited, apart from a
/// pending unlock being decided.
model PeriodLockEvent {
  id            String                @id @default(uuid(7)) @db.Uuid
  orgId         String                @db.Uuid
  kind          PeriodLockEventKind
  throughPeriod String? // YYYY-MM after the event; null = nothing locked
  status        PeriodLockEventStatus
  reason        String? // required on an unlock
  requestedById String                @db.Uuid
  decidedById   String?               @db.Uuid // the second person on an approved or rejected unlock
  decidedAt     DateTime?
  appliedAt     DateTime? // set when status becomes APPLIED; the boundary history uses it
  createdAt     DateTime              @default(now())

  months PeriodLockMonth[]

  @@index([orgId, appliedAt])
  @@index([orgId, status])
  @@map("period_lock_events")
}

/// The journal of a month as it was when a LOCK event locked it.
model PeriodLockMonth {
  id          String          @id @default(uuid(7)) @db.Uuid
  orgId       String          @db.Uuid
  eventId     String          @db.Uuid
  period      String
  journalHash String
  entryCount  Int
  totalDebit  BigInt

  event PeriodLockEvent @relation(fields: [eventId], references: [id], onDelete: Restrict)

  @@unique([eventId, period])
  @@index([orgId, period])
  @@map("period_lock_months")
}
```

- Add both models to `ORG_SCOPED_MODELS`.
- The spec's §11 names this data `PeriodLock`. Use these two models instead.

**The boundary at a moment `t`** is the `throughPeriod` of the latest `APPLIED` event with
`appliedAt ≤ t`, or null when there is none. Put it in a pure function,
`boundaryAt(events, t)`, in a new `accounting/period-lock.ts`.

**Locking** (`accounting:manage`):
- the new boundary must be a month that has ended (before the current Nairobi month);
- it must be later than the current boundary;
- it's applied at once, and needs no step-up;
- the event records one `PeriodLockMonth` for each month it newly locks, with that month's
  `journalHash` (slice 3), entry count and debit total.
  - That is every month after the old boundary, up to the new one, but at most the **24
    latest**.
  - Earlier months are locked too, but have no recorded journal, so they never show
    "changed since locked".

**Unlocking** (`accounting:manage`, with a reason of 3–500 characters):
- the new boundary must be earlier than the current one, or null (nothing locked);
- **without the approval rule** (§5), it needs a step-up code (`requireStepUp()`) and is
  applied at once;
- **with the rule**, it's a `PENDING` event:
  - another person with `accounting:manage` approves it, with a step-up code, and it's
    applied then;
  - anyone with `accounting:manage` can reject it, including the person who asked;
  - only one unlock can be pending at a time (409);
  - **when it's approved,** the boundary must still be later than the request's target.
    Otherwise the approval is refused (409), because someone has moved the boundary since.

### 2. Booking a record that comes in late

**Each record that goes into the journal has a natural date** (the date it's booked under
today) and a `createdAt`.

**The rule** is a pure function in `period-lock.ts`:

```
postingDate(naturalDate, createdAt, events):
  b = boundaryAt(events, createdAt)
  if b !== null and periodOf(naturalDate) <= b:
    return first day of the month after b
  return naturalDate
```

**What this means:**
- A record made while its month was locked is booked on the first day of the month that
  was open when it was made.
- A record made before the lock stays in its month.
- Because the rule reads the boundary at `createdAt`, a later lock or unlock never moves a
  record that is already booked.

**The sources and their dates:**

| Source | Natural date | `createdAt` |
|---|---|---|
| Invoice | `issueDate` | `Invoice.createdAt` |
| Payment | `receivedAt` | `Payment.createdAt` |
| Allocation | the later of the payment's and the invoice's **posting** dates | `PaymentAllocation.createdAt` |
| Expense | `incurredOn` | `Expense.createdAt` |
| Paid vendor bill | `paidOn` | `paidAt` |
| Stay payment or refund | `receivedAt` (Nairobi) | `StayPayment.createdAt` |
| Fund adjustment | `occurredAt` | `FundLedgerEntry.createdAt` |
| Landlord ledger entry **with an `allocationId`** | **the posting date of that allocation**, so the collection, the commission and the "paid directly" entry always move with the rent they belong to | — |
| Any other landlord ledger entry | `occurredAt` (and for a `COLLECTION` with an invoice, the later of that and the invoice's posting date, as today) | `LandlordLedgerEntry.createdAt` |

**Sources dated at the moment they happen are unchanged:**
- invoice and expense voids;
- credit notes;
- deposit transactions;
- stay voids.

Only months that have ended can be locked, so these always fall in an open month.

**A late entry says so.** When the posting date differs from the natural date, the entry
carries `lateFrom: <natural date>` in the JSON. Its memo ends with
` (dated DD/MM/YYYY, booked late)`, so every export shows it with no change to the export
code.

**Loading a month.** The journal for month M loads:
- the records whose natural date is in M, and drops those whose posting date isn't in M;
- **plus, only when the organisation has an `APPLIED` event,** the records created after the
  first `APPLIED` `LOCK` whose natural date is before M. It keeps those whose posting date is
  in M. For allocations and their landlord entries, this means allocations created after
  that time.

**With no `APPLIED` events, the queries and results are exactly as today.** Every existing
accounting test must pass unchanged.

### 3. Edits are refused in a locked month

- **The one edit route found** on a dated money record is `PATCH /expenses/:id`. It is
  refused with 422 when either:
  - the expense's current posting date is in a locked month; or
  - the edit would give it a natural date in a locked month.

  The refusal is `fieldInvalid('incurredOn', 'March 2025 is locked. Void this expense and
  record it again.')`, naming the locked month in full.
- **Voids stay allowed.** They are booked today.
- **Check every other route that changes the amount, date, account or property of a record
  in the table in §2, and list each in your plan.** I found none besides expenses: invoices,
  payments, allocations and stay payments are only created or voided. Prove that or correct
  it.

### 4. Changes the lock can't stop

The journal is recomputed each time (plan decision 1). So these changes reach locked months:
- the chart;
- a charge type's name or fund;
- a management agreement;
- a property's landlord;
- a payment channel's mapping.

This slice doesn't block them. Instead:
- **`GET /accounting/journal` and `GET /accounting/trial-balance` gain a `lock` field:**

```json
"lock": {
  "locked": true,
  "lockedAt": "<appliedAt of the event that most recently locked this month>",
  "lockedBy": { "id": "…", "name": "…" },
  "changedSinceLocked": false
}
```

  - It's `null` when the month isn't locked.
  - `changedSinceLocked` compares the journal's `journalHash` with that event's
    `PeriodLockMonth`. It's `null` when no month record exists, as for months beyond the 24.
- **The Chart tab** shows, when anything is locked: "Locked months are rebuilt with the
  current chart. Changing a code or a mapping changes their journals, and they will show as
  changed since locked."

### 5. The approval rule and the Approvals page

- **Add `BOOKS_UNLOCK` to `ApprovalRuleKind`.** Its rule has no amount: an unlock always
  needs it once it's on. Store `minAmount = 0`, and refuse any other amount for this kind.
- **The rules settings page** lists it as "Unlocking the books (any)".
- **`collectPendingForCaller`** includes a pending unlock for callers who:
  - have `accounting:manage`;
  - see every property;
  - aren't the person who asked.

  It counts in `APPROVALS_PENDING` with no amount. Follow how the existing kinds build their
  item and link; the link is the Accounting page's Locks tab.
- **Push notices** go to the people who can approve, as for the existing kinds.

### 6. Routes

Every route needs `requireAllProperties()`, the same as the other accounting routes.

| Route | Permission | Does |
|---|---|---|
| `GET /accounting/locks` | `accounting:view` | `{ throughPeriod, pending: <event or null>, events: [...] }`: the latest 50 events, newest first, with names |
| `POST /accounting/locks` `{ throughPeriod }` | `accounting:manage` | Lock (§1) |
| `POST /accounting/unlock` `{ throughPeriod: string \| null, reason }` | `accounting:manage` | Unlock, or ask to (§1) |
| `POST /accounting/unlock/:id/approve` | `accounting:manage` + step-up | Not by the person who asked |
| `POST /accounting/unlock/:id/reject` | `accounting:manage` | |

Locking, applying an unlock and approving one each run in one transaction. Lock the
organisation's events first (`SELECT … FOR UPDATE` on the organisation row, or an advisory
lock). Two lock or unlock actions at once must not both apply.

### 7. The page

**A new tab, Locks:**
- The status: "Books are locked through March 2025", or "No months are locked".
- **Lock:** a month select listing the ended months after the boundary, newest first, and a
  Lock button with a confirmation: "Records added later for these months will be booked in
  the first open month. Edits to them will be refused."
- **Unlock:** a select of earlier months plus "Unlock everything", a reason field, and a
  button.
  - It asks for the step-up code through the existing flow, `stepUp: true`.
  - When the rule is on, the button says "Ask to unlock", and the pending request shows with
    who asked, when and why. Other approvers get Approve (with step-up) and Reject; the
    person who asked gets Withdraw (reject).
- **History:** a table of the events, with when, who, what (`Locked through April 2025`,
  `Unlocked to January 2025`), the reason, and the status.

**The Journal and Trial balance tabs**, for a locked month:
- "Locked on 3 Apr 2025 by Jane Wanjiru."
- When `changedSinceLocked`: "This month's journal has changed since it was locked: the
  chart, a charge, an agreement or a channel was edited. Export it again if your accounting
  system needs to match."

**A late entry** shows "dated 14 Mar 2025, booked late" under its memo.

**Pure helpers in `rules.ts`:**
- the months that can be locked and unlocked to;
- the reason check;
- the status sentence.

## Out of scope

- **Locking a month automatically** after an export or a sync.
- **Locks per property or per landlord.**
- **Blocking chart, charge or agreement changes.** §4 flags them instead.
- **Showing a lock warning on other pages** before someone saves a backdated record. The
  record is accepted, and the journal books it late.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - every write route that changes a record in the §2 table, besides creates and voids,
     with file and line;
   - the new queries for late records, per source;
   - how `postingDate` reaches `buildJournal`: on the records, or by passing the events;
   - the row lock you'll use;
   - how the step-up and the approval follow the existing remittance and deposit code, with
     file names;
   - the migration;
   - the files you will add or change;
   - the tests you will add, and any existing test you will edit and why.

   Stop if anything in the code doesn't match this brief. In particular, check:
   - `paidAt` is set whenever a vendor bill becomes `PAID`;
   - every allocation-written landlord entry carries its `allocationId`;
   - `createdAt` exists on every source in the table.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The journal:** `accounting/journal-math.ts`, `accounting.service.ts`
  (`loadMonthRecords`) and `journal-export.ts` (`journalHash`).
- **Allocations:** `payments/ledger.service.ts` (`allocate`, and the hooks that write
  landlord entries).
- **Approvals:** `approvals/approvals.service.ts` (`collectPendingForCaller`, rules), and
  the rule kinds in `schema.prisma`.
- **Step-up:** `requireStepUp()` in `auth/decorators.ts`, as used by
  `organizations.service.ts` and `channels.service.ts`. The web flow is `stepUp: true` on
  `api` calls.
- **Expenses:** `expenses/expenses.service.ts` (the `PATCH`).

## Tests that must exist

**Unit** (`period-lock.spec.ts`, and `journal-math.spec.ts` if records change shape)

1. **`boundaryAt`:**
   - no events;
   - one lock;
   - a lock, then a later lock;
   - a lock, then an unlock to an earlier month;
   - an unlock to null;
   - a `PENDING` or `REJECTED` event is ignored;
   - an event exactly at `t` counts.
2. **`postingDate`:**
   - a record made before the lock keeps its date;
   - one made after keeps its date when its month is open;
   - one made after, dated in a locked month, moves to the first day after the boundary;
   - one made after an unlock is back in its own month;
   - one made while locked stays late after a later unlock.
3. **Allocations:**
   - an allocation's natural date is the later of its payment's and invoice's posting dates;
   - landlord entries with that `allocationId` get the same date.
4. **A late entry** has `lateFrom` and the memo suffix. An on-time entry has neither.

**E2E** (new `test/accounting-4.e2e-spec.ts`)

5. **Lock refusals:**
   - the current month or a future month (422);
   - a month not after the boundary (422);
   - without `accounting:manage` (403);
   - property-limited staff (`403 PROPERTY_SCOPE`).
6. **Records added late.** Lock through last month, then add:
   - a payment dated last month;
   - its allocation to last month's invoice;
   - an expense dated last month.

   Last month's journal and `journalHash` are unchanged. This month's journal holds the
   three entries, dated the 1st, with `lateFrom` and the memo. The records themselves keep
   their dates.
7. **An agency:** a late allocation on a landlord's property. The collection and the
   commission are booked with the allocation, on the 1st, and last month's `2310` doesn't
   move.
8. **Edits:**
   - `PATCH` an expense booked last month: 422;
   - `PATCH` an expense from this month to a date last month: 422;
   - voiding last month's expense is accepted and booked today.
9. **Unlock without the rule:**
   - without a step-up code: refused, the same as the other step-up routes;
   - with one: applied;
   - a payment then added, dated last month, is booked last month.
10. **Unlock with the rule:**
    - a request is pending, and the boundary is unchanged;
    - the person who asked can't approve (403 or 422, as remittances do);
    - a second request is refused (409);
    - another person approves with step-up, and the boundary moves;
    - it appeared in `GET /approvals` and in the dashboard's `APPROVALS_PENDING` for the
      second person, and not for the one who asked;
    - a rejected request leaves the boundary unchanged;
    - an approval after the boundary has moved past the target is refused (409).
11. **Changed since locked:** lock, then remap a key on the chart. The locked month's
    journal shows `changedSinceLocked: true`. A month that has no change shows `false`.
12. **No locks:** an organisation with no events gets the same journal for a month as
    before. Compare `journalHash` across the routes. The existing `accounting*.e2e-spec.ts`
    files pass unedited.

**Frontend** (`rules.test.ts`, and a page test if one exists)

13. The lockable and unlockable months; the reason check; the status sentence.
14. "Ask to unlock" when the rule is on; Approve hidden from the person who asked; the late
    marker on an entry.

## Legal / Compliance

- **A lock is a control the organisation chooses.** KodiHQ keeps every record, and the full
  lock and unlock history with who did it and why.
- **Unlocking can need a second person**, under the organisation's own approval rules.

## Plan review changes (added at plan review)

Antigravity's plan is approved, with three changes. The first corrects this brief.

**1. Commission on an early payment moves, even with no locks (a correction to §2).**
- §2 books every landlord entry that has an `allocationId` on its allocation's posting
  date.
- But `onAllocated` writes all of them with `occurredAt` = the payment's received date.
  Today the journal dates them like this:
  - a `COLLECTION` with an invoice: the later of that date and the invoice's issue date
    (the allocation's date);
  - a `COMMISSION`: just `occurredAt`.
- So, for a payment received before its invoice was issued, today's commission sits in the
  payment's month, while the collection it belongs to sits in the invoice's month. `2310`
  is briefly negative in the payment's month.
- **Keep the §2 rule:** commission moves with its collection. This is the one deliberate
  change for organisations with no locks. "The same as today" in §2 and test 12 holds
  apart from it.
- **Add an e2e case,** with no locks: a payment dated in month M, allocated to an invoice
  issued in M+1, under a percent-of-collected agreement. The collection and the commission
  are both in M+1, dated the issue date, and M's `2310` doesn't move.
- **If an existing test asserts the old commission date, stop and tell me.** Don't edit it.

**2. Expense edits: compare posting dates, and only fields the journal reads.**
- `ExpenseSheet.tsx` sends every field on save, `incurredOn` included. The plan's second
  condition (`periodOf(dto.incurredOn) ≤ boundary`) would refuse any edit to an expense
  that was **booked late** into an open month, because its own date is still in the locked
  month.
- **Refuse only when a field the journal reads actually changes.** These are the amount,
  `incurredOn`, the category, the property, the fund, and anything in the expense's memo.
  List them from `journal-math.ts` in Progress. A value sent unchanged doesn't count.
- **And only when either of these posting dates is in a locked month (≤ the current
  boundary):**
  - **the current one,** `postingDate(before.incurredOn, before.createdAt, events)`;
  - **the new one,** `postingDate(dto.incurredOn ?? before.incurredOn, before.createdAt,
    events)`.

  For an expense created before the lock, the new date is its own date. For one booked
  late, it stays late.
- **Add to e2e test 8:**
  - saving a late-booked expense with its date unchanged and a new amount is accepted, and
    stays booked on the 1st;
  - saving a locked-month expense with only a field the journal doesn't read changed is
    accepted. If no such field exists, say so.

**3. The Approvals page needs the new item.**
- `ApprovalsPage.tsx` reads `PENDING_APPROVAL_STEP[item.kind]`. Add `BOOKS_UNLOCK_APPROVE`
  with its label and "Asked by" prefix.
- Its Amount cell shows "—" when the item has no amount, not "KES 0.00".
- Cover both in `approvals.test.ts`, or in a page test.

**Confirmed against the code:**
- `markPaid` always sets `paidAt`.
- `onAllocated` spreads `allocationId` into every entry it writes.
- Every §2 source has `createdAt`.
- `PATCH /expenses/:id` is the only edit route on those records.
- The organisation table is `organizations`.
- The step-up and `SAME_PERSON` patterns are in `remittances.service.ts`.
- The plan's two edits to existing tests (`approvals.e2e-spec.ts`, `approvals.test.ts`)
  are expected from the new rule kind.

## Progress

### What was built
- **Schema, org scope & migration:**
  - Added `BOOKS_UNLOCK` to `ApprovalRuleKind` and added `PeriodLockEventKind`, `PeriodLockEventStatus`, `PeriodLockEvent`, and `PeriodLockMonth` to `backend/prisma/schema.prisma`.
  - Added `'PeriodLockEvent'` and `'PeriodLockMonth'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.
  - Created and applied `backend/prisma/migrations/20270130090000_period_locking/migration.sql` to both `hodi_dev` and `hodi_test` (101 migrations total).
- **Pure period-lock rules & journal math:**
  - Created `backend/src/modules/accounting/period-lock.ts` (`boundaryAt`, `postingDate`, `postingDateWithLate`, `monthsToRecordForLock` capped at 24 latest, `nextMonthPeriod`, `prevMonthPeriod`, `nextMonthFirstDay`, `formatMonthFull`, `formatDateDmy`, `formatLateMemo`).
  - Updated `backend/src/modules/accounting/journal-math.ts`: optional `lateFrom` on §2 record types and `JournalEntry` (omitted when not late), appending ` (dated DD/MM/YYYY, booked late)` to late entry memos so all export formats inherit it automatically.
- **Late-record queries, lock/unlock routes & expense edit guard:**
  - Updated `backend/src/modules/accounting/accounting.service.ts`, `accounting.dto.ts`, `accounting.controller.ts`, and `accounting.module.ts`:
    - Extended `loadMonthRecords()` with late-record queries when the org has an `APPLIED` lock; allocation-linked landlord entries (`allocationId !== null`) always use the allocation's posting date (including commission on early payments per plan review change #1).
    - Added `lock` status (`locked`, `lockedAt`, `lockedBy`, `changedSinceLocked`) to `GET /accounting/journal` and `GET /accounting/trial-balance`.
    - Added `GET /accounting/locks`, `POST /accounting/locks`, `POST /accounting/unlock`, `POST /accounting/unlock/:id/approve`, and `POST /accounting/unlock/:id/reject` with `SELECT 1 FROM "organizations" WHERE "id" = ... FOR UPDATE`, 24-month `PeriodLockMonth` snapshots, `requireStepUp()`, `BOOKS_UNLOCK` rule integration, `409 SAME_PERSON` / `409 UNLOCK_PENDING` / `409 LOCK_BOUNDARY_MOVED`, audit logs, and `APPROVALS_PENDING` push notifications.
  - Updated `backend/src/modules/expenses/expenses.service.ts` (`PATCH /expenses/:id`): refuses with 422 `fieldInvalid('incurredOn', ...)` only when a field the journal reads actually changes AND either `postingDate(before.incurredOn, before.createdAt, events)` or `postingDate(dto.incurredOn ?? before.incurredOn, before.createdAt, events)` is `<=` the current boundary.
    - **Expense fields read by `journal-math.ts`:** `amount`, `incurredOn`, `category`, `fundId`, `name`, `payee` (plus `propertyId`, which is not editable on `UpdateExpenseDto`).
    - **Editable fields NOT read by `journal-math.ts`:** `unitId`, `reference`, `receiptUploadId`.
- **Approvals integration (backend & frontend):**
  - Updated `backend/src/modules/approvals/approval-rules.math.ts`, `approvals.controller.ts`, and `approvals.service.ts` to support `BOOKS_UNLOCK` (refusing `minAmount !== 0` with 422) and `BOOKS_UNLOCK_APPROVE` in `collectPendingForCaller` (for `accounting:manage` callers with all-properties access who aren't the requester, `amount: 0n`, link `/app/accounting?tab=locks`).
  - Updated `frontend/src/features/approvals/approvalRules.ts`, `ApprovalsPage.tsx`, `frontend/src/features/settings/ApprovalsSection.tsx`, and `frontend/src/app/navigation.ts`: added `"Unlocking the books (any)"` (no amount input), `PENDING_APPROVAL_STEP.BOOKS_UNLOCK_APPROVE` (`Asked by`), `"—"` in the Approvals Amount cell when there is no amount, and `'accounting:manage'` on `/app/approvals`.
- **Accounting web UI (`frontend/src/features/accounting/`):**
  - Updated `types.ts`, `rules.ts` (`lockableMonths`, `unlockTargets`, `isValidUnlockReason`, `lockStatusSentence`), `api.ts`, and `AccountingPage.tsx`: added the `Locks` tab (`LocksPanel`), lock & `changedSinceLocked` banners on Journal and Trial balance tabs, late marker (`dated DD Mon YYYY, booked late`) under late entry memos, and locked-books warning on the Chart tab.
- **Tests:**
  - Backend unit (`backend/src/modules/accounting/period-lock.spec.ts`): tests 1–4.
  - Backend E2E (`backend/test/accounting-4.e2e-spec.ts`): tests 5–12, including early-payment commission with no locks (review change #1) and late-booked / non-journal-field expense edits (review change #2). Existing `accounting.e2e-spec.ts`, `accounting-2.e2e-spec.ts`, and `accounting-3.e2e-spec.ts` were NOT edited and all pass.
  - Frontend (`frontend/src/features/accounting/rules.test.ts`, `frontend/src/features/approvals/approvals.test.ts`): tests 13–14 plus `BOOKS_UNLOCK_APPROVE` step metadata and `"—"` amount formatting (review change #3).
  - Existing tests updated for the new `BOOKS_UNLOCK` rule / `'accounting:manage'` nav permission: `backend/test/approvals.e2e-spec.ts`, `frontend/src/features/approvals/approvals.test.ts`, `frontend/src/app/navigation.test.ts`, and `frontend/src/features/reports/reports.test.ts`.

### What wasn't built / deviations
- Nothing omitted; no deviations from the approved plan + review changes. No changes to `hodi_app/` or `mobile/`, and nothing committed or pushed.

### Checks run
- **Database migrations:** `npx prisma generate` + `npx prisma migrate deploy` on `hodi_dev` and `hodi_test` — 101 migrations applied cleanly.
- **Backend format, lint & typecheck:** `npm run format && npm run lint && npm run typecheck` — 0 errors, 0 warnings.
- **Backend unit tests & build:** `npm test && npm run build` — **109/109 files, 641/641 tests passed**; build succeeded.
- **Backend full E2E suite (`npm run test:e2e`, all 91 files, single run):**
  - 89/91 files (680/682 tests) passed in the full run, including **all 4 accounting e2e files** (`accounting.e2e-spec.ts`, `accounting-2.e2e-spec.ts`, `accounting-3.e2e-spec.ts`, `accounting-4.e2e-spec.ts`).
  - `test/approvals.e2e-spec.ts` had one missed second assertion for `BOOKS_UNLOCK` on line 390; updated and re-run (`test/approvals.e2e-spec.ts` — **10/10 passed**).
  - `test/stays-public.e2e-spec.ts` (line 336, untouched by this slice) failed because the local system clock crossed midnight from `2026-12-09 23:59:59` to `2026-12-10 00:00:xx` during the run, matching its hardcoded `2026-12-10` check-in date (0 days before check-in → 0 refund). Left untouched as out of scope.
- **Frontend lint, typecheck, unit tests & build:** `npm run lint && npm run typecheck && npm test && npm run build` — 0 errors, 0 warnings; **100/100 test files (921/921 tests) passed**; build succeeded.

### Fixed after review (Claude)
- **Late records were loaded from the first lock onwards, forever.** Each month's late-record queries took every record created since the first lock that was dated before the month, so every journal, trial balance, export and lock snapshot read more rows as time went on (the in-memory posting-date filter kept the results right). A record is booked late into month M only if it was made while the books were locked through the month before M, so `lateWindows(events, period)` in `period-lock.ts` now gives those spans, and the late branches only ask for records created inside them (vendor bills use `paidAt`, the time the payment was recorded). With no such span there are no late branches at all. An allocation's late branch also matches when its payment or invoice was made in a window, because an allocation is dated by the later of the two.
- **Locking built up to 24 month journals inside the transaction that holds the organisation row.** Prisma's interactive transactions time out after 5 seconds, so a large organisation's first lock could fail, and the row lock blocked every other lock change meanwhile. The boundary check and the month snapshots now run before the transaction. Inside it, the transaction counts the applied lock events (they are never removed) and refuses with `409 LOCK_BOUNDARY_MOVED` if the books were locked or unlocked in between.
- **`test/stays-public.e2e-spec.ts` stopped passing on 2026-12-10** because it hard-coded December 2026 stay dates, which are now in the past. The dates are moved to December 2099, which has the same weekdays, so the weekday prices are unchanged.
- Tests added (each fails on a mutant that survived the build's own tests):
  - unit `lateWindows`: spans per month, pending and rejected events ignored, an open span while the boundary stands;
  - e2e 13: a payment booked late while locked, then an unlock, then last month's invoice: the allocation follows its payment to the 1st of this month;
  - e2e 14: an invoice booked late while locked, then an unlock, then a payment dated last month: the allocation follows the invoice;
  - e2e 15: a first lock records exactly 24 months; moving a locked-month expense into an open month is refused; an unlock reason under 3 characters and an unlock "to" the current boundary are refused; after unlocking to the month before, last month's journal shows no lock and the month before still does;
  - e2e 16: a pending request to unlock to month N is refused with `LOCK_BOUNDARY_MOVED` once the books were unlocked further back, and the boundary stays where it is;
  - e2e 17: two lock requests at once: one applies, the other is refused, and one lock event is stored.
- Mutation testing: 36 mutants over `period-lock.ts`, the accounting service, the expense guard and approvals. 35 are killed. The one left re-dates an allocation by its own creation time, which no current flow reaches: an allocation is always made in the same transaction as its payment, or as the invoice that uses the credit. It is kept as a guard.
- Not changed, noted: the Locks tab reads `GET /approval-rules` (needs `settings:view`) to know whether an unlock needs a second person. All built-in roles with `accounting:manage` have `settings:view`. A custom role without it is asked for a step-up code it doesn't need, and the server still decides correctly.
