# Phase 26, slice 3: approval rules for money going out

The last of three slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §13 (Phase
26). Plan and decisions: `docs/plans/2026-12-02-phase-26-plan.md`. Slices 1 (authenticator) and 2
(step-up) are built.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - for each check in B, the method it goes in and where (after which checks, before which
     writes), with the error it throws;
   - how `GET /approvals` decides which items a person sees, and how the dashboard count reuses
     it;
   - who gets each push notification in E, and how you find them;
   - the existing tests you will edit and why (only those allowed in Rule 7).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - With no rule set, every flow behaves exactly as today.
   - API changes are additive, with one exception: the dashboard's `REMITTANCES_TO_APPROVE` and
     `DEPOSIT_SETTLEMENTS_TO_APPROVE` items are replaced by `APPROVALS_PENDING` (D).
   - `depositRefundSecondApprover` keeps working on `GET`/`PATCH /organizations/current` and in
     the deposit settlement view (A).
   - **Existing tests stay unedited**, except assertions on the two replaced dashboard items
     (`deposit-settlement-approval.e2e-spec.ts`, `report-math.spec.ts` and any web test of
     those kinds). Change only what those assertions expect, and list each one in Progress.
8. **Security.**
   - Changing a rule needs `settings:update` and a step-up code, and is audited.
   - Every check is made on the server at the moment of the action, against the item's
     current amount. Hiding a button is never the check.
   - The approvals list and notifications show only what the person may already see
     (permissions and property access).

## What already exists (read it first; extend it, don't rebuild it)

- **Remittances** (`agency/remittances.service.ts`, `agency/payouts.service.ts`): drafted by a
  person or by the nightly job (`draftDueAll`, `draftedById` null) → `approve` (always someone
  other than the drafter, `409 SAME_PERSON`) → released either by M-Pesa (`PayoutsService.send`,
  always someone other than the approver) or recorded paid by hand (`pay`, anyone with
  `remittances:pay`, including the approver).
- **Deposit settlements** (`payments/deposit-settlement/deposit-settlement.service.ts`):
  drafted (`createdById`) → sent to the tenant (`sentById`) → the tenant agrees or disputes →
  `approve` (`approvedById`, anyone with `payments:refund`, including whoever sent it) → the
  refund is recorded by hand (`recordRefund`) or sent by M-Pesa
  (`PayoutsService.sendDepositRefund`, `resolveDepositRefund`).
  - `Organization.depositRefundSecondApprover` (Settings → Organisation → Details) makes the
    approver unable to record or send the refund (`assertNotSameApprover`, `403 SAME_APPROVER`).
- **So one person can still move money alone:** an approver can record a nightly-drafted
  remittance paid by hand, and by default one person can prepare, approve and pay a deposit
  refund.
- **Dashboard** (`reports/report-math.ts` `buildActionItems`, `reports.service.ts`): "Needs
  attention" items, including `REMITTANCES_TO_APPROVE` (all drafts) and
  `DEPOSIT_SETTLEMENTS_TO_APPROVE` (agreed statements), whoever drafted them.
- **Notifications** (`notifications/notifications.service.ts`): `notifyUser` and
  `notifyOrgStaff` write an in-app notice and send a push. `notifyOrgStaff` reaches every active
  staff member; there is no "people with this permission" helper yet.
- **Permissions:** `remittances:approve`, `remittances:pay` and `payments:refund`. Owners have all
  of them. `Membership.propertyIds` limits a person to some properties (empty = all).

## What to build

### A. Approval rules (backend + data)

- **New table `ApprovalRule`:** `id`, `orgId`, `kind` (`REMITTANCE` | `DEPOSIT_REFUND`),
  `minAmount` (BigInt, minor units; `0` = every one), `updatedById`, `createdAt`, `updatedAt`.
  Unique on `(orgId, kind)`.
- **Migration:**
  - For each organisation with `depositRefundSecondApprover = true`, insert a `DEPOSIT_REFUND`
    rule with `minAmount 0`, then drop the column.
  - Name it with a timestamp after the latest folder in `prisma/migrations`.
- **Endpoints** (organisation staff):
  - `GET /approval-rules` (`settings:view`) returns, for each kind, the rule (or `null`) and how
    many active staff can approve and how many can release:
    ```
    { kind, rule: { minAmount, updatedAt } | null,
      peopleWhoCanApprove: number, peopleWhoCanRelease: number }
    ```
    The counts let the screen warn when fewer than two people could do the two steps.
  - `PUT /approval-rules/:kind` `{ minAmount }` (`settings:update` + step-up) sets the rule;
    `DELETE /approval-rules/:kind` (`settings:update` + step-up) removes it. Both are audited
    (`approval_rule.set` / `approval_rule.remove`, with before and after).
  - `minAmount` is a whole number of minor units, 0 to 100,000,000,000 (KES 1 billion).
- **Who can do each step:**

  | Kind | Approve | Release |
  |---|---|---|
  | `REMITTANCE` | `remittances:approve` | `remittances:pay` (M-Pesa send and recording a payment by hand) |
  | `DEPOSIT_REFUND` | `payments:refund` | `payments:refund` |

- **When a rule applies:**
  - Remittances: the direction is `TO_LANDLORD` and `net >= minAmount`.
  - Deposit refunds: `refundAmount >= minAmount`, with a refund of 0 or null counted as 0. So a
    rule with `minAmount 0` also covers statements that refund nothing.
  - Use one pure function, for example `approvalRuleApplies(rule, amount)`, with unit tests.
- **Compatibility for `depositRefundSecondApprover`:**
  - `GET /organizations/current` returns `true` when a `DEPOSIT_REFUND` rule exists.
  - `PATCH` with `true` creates the rule with `minAmount 0` if there isn't one; `false`
    removes it. As today, it needs step-up only when the value changes.
  - The deposit settlement view's `depositRefundSecondApprover` now means "the rule applies to
    this settlement", so the web screen keeps working unchanged.

### B. Checks when a rule applies (backend)

Put each check after the checks that decide whether the action is allowed at all (not found,
wrong state, validation) and before any write, as the existing `SAME_PERSON` checks are.

1. **Remittance recorded paid by hand** (`RemittancesService.pay`): the approver can't record
   it → `409 SAME_PERSON`, "Someone other than the person who approved it must record it paid."
   (The M-Pesa send already refuses the approver for every remittance; leave it.)
2. **Deposit settlement approve** (`DepositSettlementService.approve`): the person who sent the
   statement to the tenant (`sentById`) can't approve it → `409 SAME_PERSON`, "Someone other
   than the person who sent the statement must approve it."
3. **Deposit refund release** (`recordRefund`, `sendDepositRefund`, `resolveDepositRefund`): the
   approver can't release it. Keep `assertNotSameApprover` and `403 SAME_APPROVER`, now decided
   by the rule instead of the dropped column.

Approving a remittance already needs someone other than the drafter, for every amount; the rule
doesn't change that.

### C. The approvals list (backend)

**`GET /approvals`** (any signed-in organisation staff; paginated like other lists, oldest first)
returns what is waiting for this person:

| `kind` | Items | Shown to |
|---|---|---|
| `REMITTANCE_APPROVE` | remittances in `DRAFT` | people with `remittances:approve` who see all properties (as the dashboard does today), not the drafter |
| `REMITTANCE_RELEASE` | `APPROVED`, `TO_LANDLORD`, rule applies | people with `remittances:pay` who see all properties, not the approver |
| `DEPOSIT_APPROVE` | settlements `AGREED` on ended tenancies | people with `payments:refund` who can see the tenancy, not the sender when the rule applies |
| `DEPOSIT_RELEASE` | `APPROVED`, refund > 0, rule applies, no open M-Pesa payout | people with `payments:refund` who can see the tenancy, not the approver |

- Each item: `{ kind, id, title, amount, requestedBy: { id, name } | null, requestedAt, link }`.
  - `title`: the remittance number and landlord, or the unit and tenant.
  - `requestedBy`: the drafter, sender or approver, as fits the kind; `null` for the nightly
    job.
  - `link`: the web page where the action is taken.
- No new data: everything comes from the remittances and settlements themselves.

### D. Dashboard

- **`APPROVALS_PENDING`** `{ count, amount }` replaces `REMITTANCES_TO_APPROVE` and
  `DEPOSIT_SETTLEMENTS_TO_APPROVE` in "Needs attention", in the first of their two positions. It
  counts exactly what `GET /approvals` would list for the caller, from the same code (no second
  query that could disagree), within the dashboard's property filter.
- `DEPOSIT_DISPUTES` and the other items are unchanged.

### E. Push notifications

Add a helper that finds the active staff of an organisation who hold a permission and can see a
property (owners included), excluding some people. Then send a `notifyUser`-style in-app notice
and push (kind `APPROVALS_PENDING`, link `/app/approvals`) to:

1. **A person drafts a remittance:** people who can approve it, except the drafter.
   - The nightly job sends one notice per organisation per run: "N remittances to approve".
2. **A remittance or deposit settlement is approved and a rule applies:** people who can release
   it, except the approver ("Approved, waiting for someone else to pay: …").

The existing deposit statement notices (the tenant agreed or disputed) stay as they are. A
failed notification never fails the action (as today).

### F. Web

- **Settings → Organisation → Approvals.** It replaces the deposit refund toggle on the Details
  section.
  - One row per kind. The remittance row shows only where remittances are in the menu.
  - Each row: off, or on with "for amounts of KES ___ and above" (blank or 0 = every one).
  - A warning when fewer than two people can approve or release.
  - Saving asks for a step-up code through the existing client.
- **Approvals page** (`/app/approvals`), in the menu for people with `remittances:approve`,
  `remittances:pay` or `payments:refund`: the list from C, each row linking to where the action
  is taken, with an empty state.
- **Dashboard:** `APPROVALS_PENDING` reads "N approvals waiting for you (KES X)" and links to the
  page.
- **Remittance and deposit screens:** no new buttons. A refused action shows the server's
  message, as `SAME_PERSON` does today.
- Pure helpers with tests (for example, the rule form's amount ↔ minor units, and the dashboard
  wording).
- Don't run Prettier on frontend files.

### G. Mobile

- No changes. In Progress, say what the staff app does when someone taps a notification linking
  to `/app/approvals`. If it would fail rather than open the notifications list, report it and
  don't fix it.

## Not in this slice (say so in Progress)

- **A separate `ApprovalRequest` table.** The spec lists one. Remittances and deposit
  settlements already record who asked, who decided, when, the status and the amount; a second
  copy could disagree with them (see the plan's decisions).
- **Two or more approvers on the same item.** The rule adds a second person to release the
  money; it doesn't ask for two approvals.
- **Other money going out:** refunds to guests, expense payments, reversing payments. Each
  can get a rule kind later.
- **API keys** (phase 25) and approvals in the mobile app.

## Tests that must exist

**Backend e2e: new `backend/test/approvals.e2e-spec.ts`.**

1. **Rules:**
   - `GET` with none set returns both kinds with `rule: null` and the people counts.
   - `PUT` without step-up → 403; with it → set, and audited.
   - `DELETE` removes the rule.
   - A negative amount, a fraction, or an amount over the maximum → 422.
   - A person without `settings:update` → 403.
2. **Compatibility:**
   - `PATCH /organizations/current` `{ depositRefundSecondApprover: true }` creates a
     `DEPOSIT_REFUND` rule with `minAmount 0`, and `GET` returns `true`.
   - `false` removes the rule.
   - Test the migration with a SQL check or a unit-level check: an organisation that had the
     flag on gets the rule.
3. **No rule, same as today:**
   - The approver records a nightly-drafted remittance paid → 200.
   - One person sends, approves and records a deposit refund → 200.
4. **Remittance rule (KES 50,000):**
   - KES 60,000: the approver recording it paid → `409 SAME_PERSON`; someone else → 200.
   - KES 40,000: the approver → 200.
   - A `FROM_LANDLORD` remittance: the rule doesn't apply.
5. **Deposit rule:**
   - The sender approving → `409 SAME_PERSON`; someone else → 200.
   - The approver recording or sending the refund by M-Pesa → `403 SAME_APPROVER`; someone
     else → 200.
   - Below the minimum: one person can do all three.
   - Each refused step comes after the existing checks (for example, approving a draft
     statement still gives `DEPOSIT_SETTLEMENT_NOT_SENT`).
6. **Approvals list:**
   - Each of the four kinds appears for the right person, and not for the drafter, sender or
     approver.
   - Not for someone without the permission.
   - Remittance items are not shown to someone limited to some properties.
   - A deposit item for a property outside the person's access is not shown.
   - The oldest is first.
7. **Dashboard:** `APPROVALS_PENDING` count and amount equal the list for the same person; the
   two replaced kinds no longer appear.
8. **Notifications:**
   - Drafting a remittance notifies approvers but not the drafter, and not people without the
     permission.
   - Approving under a rule notifies releasers except the approver.
   - The nightly job sends one notice per organisation.
   - A notification failure doesn't fail the action.
9. **Rule changes take effect at the next step:** a rule added after approval still stops the
   approver from releasing; removing it lets them.
10. **Existing suites pass**, edited only as Rule 7 allows.

**Backend unit:** `approvalRuleApplies` (at, just below and above the minimum; `0`; refund
`null`), and `buildActionItems` with `APPROVALS_PENDING` in its position.

**Web:** the rule form's amount conversion and validation; the dashboard wording; the menu shows
Approvals only for the three permissions.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- **New: Settings → Organisation → Approvals.** An organisation can require a second person
  for remittances and deposit refunds, from an amount it chooses or for every one. With no rule,
  nothing changes.
- When a rule applies:
  - the person who approved a remittance can't record it paid;
  - the person who sent a deposit statement can't approve it;
  - the person who approved a deposit refund can't pay it.
- **Organisations that had "second approver for deposit refunds" turned on** keep it, as a rule
  for every refund. It now also stops the person who sent the statement from approving it.
- **The dashboard** shows one "approvals waiting for you" item instead of separate remittance
  and deposit items. It counts only what that person may approve or pay.
- Approvers get an in-app notice and a push notification when something is waiting for them.
- No Legal or Compliance review is expected. The settings change who can move money, so the
  owner should tell their staff before turning a rule on.

## Progress

### What was built
- **Data & migration (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270103090000_approval_rules/migration.sql`, `backend/src/prisma/org-scope.extension.ts`):**
  - Added `ApprovalRuleKind` (`REMITTANCE`, `DEPOSIT_REFUND`) and `ApprovalRule` (`id`, `orgId`, `kind`, `minAmount`, `updatedById`, `createdAt`, `updatedAt`, `@@unique([orgId, kind])`), registered `'ApprovalRule'` in `ORG_SCOPED_MODELS`.
  - Backfilled one `DEPOSIT_REFUND` rule (`minAmount = 0`) using `gen_random_uuid()` for every organisation that had `depositRefundSecondApprover = true`, then dropped `organizations.depositRefundSecondApprover`.
- **Approval rules & pending approvals endpoints (`backend/src/modules/approvals/`):**
  - `GET /api/v1/approval-rules` (`settings:view`): returns both kinds with `{ kind, rule: { minAmount, updatedAt } | null, peopleWhoCanApprove, peopleWhoCanRelease }`.
  - `PUT /api/v1/approval-rules/:kind` (`settings:update`, step-up when creating or changing `minAmount`, `403 AGENCY_ONLY` for `REMITTANCE` outside agencies, `minAmount` validated as integer `0..100_000_000_000` minor units) and `DELETE /api/v1/approval-rules/:kind` (`settings:update`, `204`, step-up when removing an existing rule), audited as `approval_rule.set` and `approval_rule.remove` with `before` and `after`.
  - `GET /api/v1/approvals` (`@RequireOrg()`, paginated oldest-first): returns `REMITTANCE_APPROVE`, `REMITTANCE_RELEASE`, `DEPOSIT_APPROVE`, and `DEPOSIT_RELEASE` items filtered by the caller's permissions, property access, open M-Pesa payouts, and maker/approver exclusions.
- **Compatibility (`backend/src/modules/organizations/organizations.service.ts`, `deposit-settlement.service.ts`):**
  - `GET /api/v1/organization` derives `depositRefundSecondApprover` (`true` when a `DEPOSIT_REFUND` rule exists); `PATCH /api/v1/organization` creates a `minAmount: 0` rule when set to `true` (if none exists) and removes it when set to `false`, requiring step-up only when the value changes.
  - `GET /api/v1/tenancies/:id/deposit-settlement` computes `depositRefundSecondApprover` from whether the `DEPOSIT_REFUND` rule applies to the settlement's refund due.
- **Maker-checker checks (`remittances.service.ts`, `deposit-settlement.service.ts`, `payouts.service.ts`):**
  - `RemittancesService.pay`: when `REMITTANCE` rule applies (`TO_LANDLORD` and `net >= minAmount`), refuses `approvedById === userId` with `409 SAME_PERSON` after state/date checks and before `requireStepUp()` and writes.
  - `DepositSettlementService.approve`: inside the transaction after `assertUnpaidLinesStillOpen` and before `issuer.issue`, compares the `DEPOSIT_REFUND` rule against `settlementAmounts(fresh, liveTenancy.depositHeld, fresh.deductions).refundDue` and refuses `sentById === userId` with `409 SAME_PERSON`.
  - `DepositSettlementService.assertNotSameApprover` (`recordRefund`, `PayoutsService.sendDepositRefund`, `PayoutsService.resolveDepositRefund`): checks the live `DEPOSIT_REFUND` rule against `settlement.refundAmount` and throws `403 SAME_APPROVER` across all outcomes.
- **Dashboard & notifications (`report-math.ts`, `reports.service.ts`, `notifications.service.ts`):**
  - Replaced `DEPOSIT_SETTLEMENTS_TO_APPROVE` and `REMITTANCES_TO_APPROVE` in `buildActionItems` with `APPROVALS_PENDING` `{ count, amount }` in the first slot, computed directly from `ApprovalsService.collectPendingForCaller({ propertyId })`.
  - Added `NotificationsService.findStaffWithPermission` and `notifyUsers` (`userNotification.createMany` + `dispatchPushToUsers`), firing `APPROVALS_PENDING` (`/app/approvals`) notices on manual remittance draft, one nightly summary per organisation (`"N remittances to approve"`), and remittance or deposit settlement approval when a rule applies. Failures are logged and never fail the action.
- **Web (`frontend/src/features/approvals/`, `ApprovalsSection.tsx`, `OrganizationPage.tsx`, `navigation.ts`, `guards.tsx`, `App.tsx`, `reports/`):**
  - Added `ApprovalsSection` on Settings → Organisation → Details (both kinds for agencies, deposit refunds for landlords, hidden for hosts; optional minimum amount in KES with blank/`0` = every amount; inline warning when `< 2` people can approve or pay; step-up handled via the API client), removing the legacy deposit-refund checkbox from Billing.
  - Added `/app/approvals` (`ApprovalsPage`) under Money for callers holding any of `remittances:approve`, `remittances:pay`, or `payments:refund`, and updated dashboard `APPROVALS_PENDING` wording to `"N approvals waiting for you (KES X)"`.
  - Added backend unit tests (`approval-rules.math.spec.ts`), backend E2E suite (`backend/test/approvals.e2e-spec.ts`), and web unit tests (`frontend/src/features/approvals/approvals.test.ts`).

### Not in this slice (as specified)
- No separate `ApprovalRequest` table (items are derived directly from `Remittance` and `DepositSettlement` rows so state and amounts can never drift).
- No multi-approver chains (two or more approvals on the same step).
- No approval rules yet for guest refunds, expense payments, or payment reversals.
- No API keys (Phase 25) and no approvals screens in the mobile app.

### Mobile behaviour for `/app/approvals` notifications
- `mobile/` was not modified. When staff tap an in-app or push notification whose `actionUrl` is `/app/approvals`, `routeFromNotificationData` in `mobile/lib/core/notifications/push_service.dart` (lines 130–132) matches `raw.startsWith('/app')` and routes cleanly to `(route: '/staff', mode: AppMode.staff)` (switching to Staff mode and opening the staff home screen without failing or crashing; in `notifications_sheet.dart` it also marks the notification read and closes the sheet first).

### Existing tests edited (as agreed)
1. `backend/src/modules/reports/report-math.spec.ts` — updated the two `buildActionItems` unit assertions from `draftRemittances` / `REMITTANCES_TO_APPROVE` and `depositSettlementsToApprove` / `DEPOSIT_SETTLEMENTS_TO_APPROVE` to `approvalsPending` / `APPROVALS_PENDING`.
2. `backend/test/deposit-settlement-approval.e2e-spec.ts` — in test `5 & 6`, moved `PATCH /organization { depositRefundSecondApprover: true }` to right after `approve` so `owner` can send and approve before testing `403 SAME_APPROVER` on `/refund`; in test `12`, updated the dashboard assertion from `DEPOSIT_SETTLEMENTS_TO_APPROVE` to `{ kind: 'APPROVALS_PENDING', count: 1, amount: KES(38000) }`.
3. `backend/test/deposit-refund-payout.e2e-spec.ts` — in test `3`, moved `PATCH /organization { depositRefundSecondApprover: true }` to right after `setUpTenancy()` so `setUpTenancy()`'s single-actor send+approve succeeds before testing `403 SAME_APPROVER` on `payout/resolve`.
4. `frontend/src/features/reports/reports.test.ts` — updated the two `actionLink('REMITTANCES_TO_APPROVE')` assertions to `actionLink('APPROVALS_PENDING', ...)`.
5. `frontend/src/app/navigation.test.ts` — allowed `/app/approvals` to use `anyPermission: ['remittances:approve', 'remittances:pay', 'payments:refund']` while keeping the single `*:view` `permission` invariant on every other page, and included `anyPermission` when building the all-permissions test set.

### Checks run
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — passed (`75/75` unit test files / `408` tests; `58/58` E2E suites / `469` tests).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — passed (`0` warnings/errors; `77/77` test files / `818` tests; Prettier not run on frontend files).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — passed (`203` files formatted with `0` changes, `0` analyzer issues, `333/333` tests).

### Fixed after review (Claude)

- **Missing test: the approver wasn't checked as excluded from "waiting for someone else to pay".**
  In test 8 the remittance approver couldn't pay, so they would never have been notified either
  way. Removing `excludeUserId` from the notice sent when a remittance is approved left every
  test passing. Added test 10 to `approvals.e2e-spec.ts`: the owner, who can both approve and
  pay, approves a remittance under a rule, and only the other payer is notified. It fails
  without the exclusion. No app code changed.
- **Mutation checks on the rest.** Each fails the test that should catch it:
  - recording a remittance paid ignores the rule → tests 4 and 9;
  - deposit approve ignores the sender → test 5;
  - the deposit release check never fires → tests 5 and 9;
  - the approvals list shows a person their own drafts, or remittances they approved → tests 6
    and 7;
  - the list shows deposit statements to the person who sent them → tests 6 and 7;
  - remittance notices reach people limited to some properties → test 8;
  - `PATCH depositRefundSecondApprover: true` doesn't create the rule → test 2.
- **Security follow-up after the commit: the remittance approver could settle an unconfirmed
  M-Pesa payout.** The brief listed recording a remittance paid by hand but missed
  `POST /remittances/:id/payout/resolve`. Answering "not paid" puts the remittance back to
  approved, so it can be sent again. Under a rule, the approver could therefore set up a second
  payment. The deposit-refund version was already covered.
  - The check is now one helper, `RemittancesService.assertNotApproverUnderRule`, used by both
    `pay` and `PayoutsService.resolve` (`409 SAME_PERSON`). In `resolve` it comes after the "no
    unconfirmed payout" check and before any write.
  - Test 11 in `approvals.e2e-spec.ts`: the sender loses contact, so the payout is unconfirmed;
    the approver answering → `409 SAME_PERSON`; the sender answering → 200, and the remittance is
    approved again. It fails without the check.
- **Checks after review:** backend Prettier, tsc, lint, unit (408) and e2e (58 files, 471 tests)
  pass; frontend tsc, lint and tests (818) pass.
