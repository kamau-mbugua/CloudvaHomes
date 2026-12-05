# Phase 18, slice 3: approval limits

The third slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §5 (Phase 18):
"Approval limits come from roles: an amount above a set limit needs the manager, or the landlord
for agencies (in the owner portal)." Plan and decisions: `docs/plans/2026-12-04-phase-18-plan.md`.
Slices 1 (work orders) and 2 (vendor bills and who pays) are built.

Today anyone with `maintenance:update` can approve any quote, and a work order with an agreed
amount is committed when it's sent. This slice adds two limits on the amount a work order
commits:

- **The organisation's limit.** At or above an amount the organisation sets, only someone with a
  new `work-orders:approve` permission can commit it. Managers and owners have it; caretakers
  don't.
- **The landlord's limit (agencies).** At or above an amount set on the landlord's management
  agreement, the landlord must approve it in the owner portal. Staff can record the landlord's
  answer for them, for a landlord without portal access or an urgent job.

Paying vendors by M-Pesa and withholding tax are slice 4. Nothing here moves money.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration (including the role backfill);
   - the one function that decides which limits apply to an amount (A3), its inputs and
     outputs, and every place that calls it;
   - the exact steps, inside one transaction, of: staff approving a quote, sending a work order
     with an agreed amount, the landlord approving, the landlord declining, staff recording the
     landlord's answer, and the vendor sending a new quote while the landlord's answer is
     pending. For each: the conditioned update, every row written, each error and each
     notification;
   - how the owner portal's first write route stays limited to the landlord's own work orders,
     and how it's audited;
   - the existing tests you will edit and why. None are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - With no `WORK_ORDER` rule and no landlord limit, everything works exactly as today.
   - API changes are additive. Existing routes keep their request and response shapes; new
     fields are only added.
   - Remittance and deposit-refund approval rules behave exactly as today.
   - The owner portal's existing read routes don't change.
   - **Existing tests stay unedited.** The only exceptions are listed under "Plan review changes" 1.
8. **Checks are on the server, at the moment of the action,** using the amount being committed
   at that moment. The web only shows what the server will allow.
9. **Every decision is audited**, and every status move writes a `WorkOrderUpdate`, as in
   slice 1.

## Plan review changes (added at plan review)

1. **Existing tests that may change, and only like this.** Every other existing test stays
   unedited.
   - `backend/src/modules/roles/permissions.spec.ts`: no change. The key is
     `work-orders:approve`, which already matches the pattern.
   - `backend/test/approvals.e2e-spec.ts` test 1: append the `WORK_ORDER` entry to the two
     expected `GET /approval-rules` lists, and change nothing else:
     - the first list gets `{ kind: 'WORK_ORDER', rule: null, peopleWhoCanApprove: 1,
       peopleWhoCanRelease: 1 }`;
     - the colleague list gets the same counts, because the colleague has no
       `work-orders:approve`.
   - `frontend/src/features/approvals/approvals.test.ts` `visibleApprovalRuleKinds`:
     - AGENCY becomes `['REMITTANCE', 'DEPOSIT_REFUND', 'WORK_ORDER']`;
     - LANDLORD becomes `['DEPOSIT_REFUND', 'WORK_ORDER']`;
     - HOST and null stay `[]`;
     - the test's title may change to match.
   - `frontend/src/features/agency/agency.test.ts`: no change. `checkAgreement` leaves
     `repairApprovalLimit` out of the body when it's blank on create. On edit, it sends `null`
     only when the person cleared a value that was set.
   - Record each edit and the reason in Progress.
2. **The vendor's new quote always clears the landlord fields.** In `quotePublic`, set every
   `landlord*` column to null in the same conditioned update whenever the quote is replaced,
   whatever the value read before. Use the value read before only for the note's wording.
   - Otherwise this can happen: staff ask the landlord between the read and the update, and the
     work order is left `PENDING` for an amount that no longer matches the quote. Then the
     landlord, staff approve and staff record all fail, and it's stuck.
   - A quote-required work order in `SENT` or `QUOTED` is never landlord-`APPROVED`, so
     nothing approved is lost.
3. **"Not pending" must include null.**
   - Prisma's `not` and `NOT` don't match NULL rows, so `NOT: { landlordApproval: 'PENDING' }`
     would refuse every work order that never needed the landlord.
   - Use `OR: [{ landlordApproval: null }, { landlordApproval: { not: 'PENDING' } }]`
     everywhere the plan uses "not pending": `approveQuote` (both branches) and
     `request-landlord-approval`.
   - E2e test 1 covers it.
4. **No circular module import.**
   - Put the three owner work-order routes in a new `OwnerWorkOrdersController` inside
     `MaintenanceModule`, at the same `owner/landlords/:landlordId/work-orders` paths, with
     the same `OwnerService.as` wrapping.
   - `AgencyModule` exports `OwnerService` and `AgreementsService`, and `MaintenanceModule`
     imports `AgencyModule`.
   - No `forwardRef`. `AgencyModule` doesn't import `MaintenanceModule`.
   - `OwnerController` doesn't change.
5. **The approvals link** must open the request in the web app. Use the format the web already
   routes for maintenance requests. Don't make one up: check `navigation.ts` and the existing
   `actionLink` in `features/reports/rules.ts`.

## What already exists (read it first; extend it, don't rebuild it)

- **Work orders** (`maintenance/work-orders.service.ts`):
  - `approveQuote` is a conditioned `updateMany` from `QUOTED` with `quoteTotal` equal to the
    total the person saw. It sets `approvedAmount`, `approvedAt` and `approvedById`, then texts
    the vendor.
  - `send` moves `DRAFT → SENT`. A work order with `quoteRequired: false` has an
    `agreedAmount`, set while `DRAFT` (`create` / `edit`). The vendor accepting it
    (`acceptPublic`) sets `approvedAmount = agreedAmount`. So for these, **sending is the
    commitment**.
  - The vendor can send a new quote while `SENT` or `QUOTED` (`quotePublic`), which replaces
    `quoteTotal`.
  - `rejectQuote` and `cancel` exist; `verify` caps the bill at `approvedAmount ?? agreedAmount`.
- **Approval rules** (`approvals/`, phase 26):
  - `ApprovalRule { kind, minAmount }`, one per organisation per kind: `REMITTANCE` and
    `DEPOSIT_REFUND`.
  - `GET/PUT/DELETE /approval-rules/:kind`: setting or removing a rule needs a step-up and is
    audited.
  - `approvalRuleApplies(rule, amount)` in `approval-rules.math.ts`.
  - `collectPendingForCaller` feeds both `GET /approvals` and the dashboard's action items.
  - Web: `features/settings/ApprovalsSection.tsx` and `features/approvals/ApprovalsPage.tsx`.
- **Permissions** (`roles/permissions.ts`):
  - the catalogue; MANAGER gets every rent permission except an exclusion list.
  - Existing roles get new permissions through a backfill migration, like
    `20261208090100_backfill_applicant_permissions`.
- **Management agreements** (`agency/agreements.service.ts`):
  - `applicable(client, landlordId, propertyId, date)` finds the agreement in force.
  - Properties in agencies have `landlordId`.
- **Owner portal** (`agency/agency.controller.ts` `OwnerController`, `agency/owner.service.ts`,
  web `features/owner/OwnerPortal.tsx`):
  - read-only today. `OwnerService.as(landlordId, fn)` checks the signed-in user is linked to
    that active landlord, and runs `fn` as the agency limited to the landlord's properties
    with view-only permissions.
- **Notifications:**
  - `NotificationsService.notifyOrgStaff`;
  - SMS from the organisation's units, as `sendVendorSmsSafely` does;
  - landlord e-mail and SMS, as `LandlordAdminService.tellLandlord` does.

## What to build

### A. The organisation's limit

1. **`ApprovalRuleKind` gets `WORK_ORDER`.**
   - `APPROVAL_RULE_KINDS` includes it.
   - `PUT /approval-rules/WORK_ORDER` works for landlord and agency organisations, with
     step-up and audit as today. HOST organisations get `403`, like `REMITTANCE` for
     non-agencies. *(Plan review: approvals are hidden for hosts today, and the backfill only
     covers landlords and agencies.)*
   - `listRules` reports `peopleWhoCanApprove` for it: staff with `work-orders:approve`.
     `peopleWhoCanRelease` is the same number.
2. **New permission `work-orders:approve`** ("Approve work orders above the limit") in the
   maintenance group.
   - OWNER has it (all permissions) and MANAGER has it.
   - CARETAKER and ACCOUNTANT don't.
   - A backfill migration adds it to existing MANAGER roles of LANDLORD and AGENCY
     organisations, in the style of `20261208090100_backfill_applicant_permissions`.
   - It is **not** added to `MONEY_PERMISSIONS`: approving a quote doesn't move money.
   - *(Plan review: the key is `work-orders:approve` with a hyphen, like every other key. It
     goes in `RENT_ONLY_KEY_SET`, so host roles don't get it.)*
3. **One function decides which limits apply.**
   - Signature: `workOrderLimits({ amount, rule, landlordLimit })`.
   - Output: `{ needsApprover: boolean, needsLandlord: boolean }`.
   - It uses `approvalRuleApplies` for the rule. For the landlord, `amount >= landlordLimit`
     when the limit isn't null.
   - Pure, in a `work-order-limits.ts` beside `work-order-math.ts`, with unit tests.
4. **Where the organisation's limit is checked:**
   - **Approving a quote:** when `needsApprover` for `quoteTotal`, the caller needs
     `work-orders:approve`, or gets `403 WORK_ORDER_APPROVER_REQUIRED`.
   - **Sending a work order with an agreed amount:** the same check, for `agreedAmount`.
     Sending one that asks for a quote has no amount yet, so there's no check.
   - Below the limit, or with no rule, `maintenance:update` is enough, as today.
5. **The approvals list.**
   - `collectPendingForCaller` adds `WORK_ORDER_APPROVE` items for callers with
     `work-orders:approve`:
     - `QUOTED` work orders, in the caller's property scope, whose `quoteTotal` needs an
       approver;
     - not waiting on the landlord (B).
   - Title: `WO-… · <job title>, <unit>, <property>`. Amount: `quoteTotal`. Requested by: none
     (the vendor quoted). Requested at: `quotedAt`. Link: the maintenance request.
   - The dashboard count follows, since it shares this function.

### B. The landlord's limit (agencies)

1. **`ManagementAgreement.repairApprovalLimit BigInt?`**, in minor units.
   - Null means the agency approves repairs on its own.
   - Must be at least 1 when set.
   - Editable on agreement create and update, with the existing permission and audit.
   - Shown in the agreement's view and form: "Landlord approves repairs from (KES)".
2. **The landlord's limit applies when all of these are true:**
   - the organisation is an agency;
   - the request's property has a landlord;
   - `applicable(...)` finds an agreement for that landlord and property today;
   - its `repairApprovalLimit` is set;
   - the amount is at or above it.

   Use the same function as A3.
3. **New `WorkOrder` columns:**
   - `landlordApproval WorkOrderLandlordApproval?`: `PENDING`, `APPROVED` or `DECLINED`. Null
     means not needed.
   - `landlordApprovalAmount BigInt?`: the amount the landlord is asked about.
   - `landlordRequestedAt DateTime?` and `landlordRequestedById String? @db.Uuid`: the staff
     member who asked. Nullable, `onDelete: SetNull`.
   - `landlordDecidedAt DateTime?` and `landlordDecisionNote String?`.
   - `landlordDecidedByUserId String? @db.Uuid`: the landlord's user, when they answered in
     the portal. Nullable, `SetNull`.
   - `landlordRecordedById String? @db.Uuid`: the staff member, when staff recorded the
     answer for the landlord. Nullable, `SetNull`.
4. **Approving a quote that needs the landlord.**
   - The A4 check runs first.
   - Then, instead of `APPROVED`, the work order **stays `QUOTED`**. In one conditioned update
     (`status: QUOTED`, `quoteTotal` equal to the total the person saw, `landlordApproval` not
     `PENDING`), set:
     - `landlordApproval: PENDING` and `landlordApprovalAmount: quoteTotal`;
     - `landlordRequestedAt` and `landlordRequestedById`;
     - clear the decided fields.
   - Write a `WorkOrderUpdate` (no status change; note "Sent to the landlord for approval") and
     audit `work_order.landlord_requested`.
   - After the transaction, tell the landlord: e-mail, and SMS from the organisation's units,
     like `tellLandlord`. Name the agency, the property and unit, the job, the amount, and
     that they can approve or decline in the owner portal. Failures are logged and don't fail
     the request.
   - The vendor isn't texted yet.
   - The response says `landlordApproval: 'PENDING'`, so the web can say who it's waiting on.
5. **Sending a work order with an agreed amount that needs the landlord.**
   - Send is refused with `409 LANDLORD_APPROVAL_REQUIRED` until `landlordApproval` is
     `APPROVED` for that exact `agreedAmount`.
   - A new route, `POST /work-orders/:id/request-landlord-approval` (`maintenance:update`),
     does B4's steps for a `DRAFT` with `quoteRequired: false`, using `agreedAmount`. It runs
     A4's check first.
   - Editing the `agreedAmount` (`edit`, while `DRAFT`) clears any landlord answer.
6. **The landlord answers in the owner portal.** This is the portal's first write.
   - `GET /owner/landlords/:landlordId/work-orders?status=PENDING|DECIDED`. Run it with
     `OwnerService.as` and the landlord's properties only. Each item:
     - number;
     - the job's title and description;
     - property and unit;
     - vendor name;
     - the quote lines and total, or the agreed amount;
     - requested at and the asking agency;
     - for decided ones, the decision, note and date.
     - Nothing about the tenant (no name, phone or e-mail) and nothing about the vendor beyond
       their name.
   - `POST /owner/landlords/:landlordId/work-orders/:id/approve`, with an optional note.
   - `POST /owner/landlords/:landlordId/work-orders/:id/decline`, with a required note.
   - Both check, inside `OwnerService.as`, that the work order's property is one of the
     landlord's. Otherwise `404`.
   - **Approve**, conditioned on all of these: `landlordApproval: PENDING`, the amount
     unchanged (`landlordApprovalAmount` equal to `quoteTotal` when `QUOTED`, or to
     `agreedAmount` when `DRAFT`), and the status unchanged. Then:
     - write `landlordApproval: APPROVED`, `landlordDecidedAt`, `landlordDecidedByUserId`
       and the note;
     - **for a `QUOTED` work order,** in the same transaction, do what `approveQuote` does:
       `status: APPROVED`, `approvedAmount: quoteTotal`, `approvedAt`, and `approvedById` set
       to `landlordRequestedById`. After the transaction, text the vendor exactly as
       `approveQuote` does;
     - **for a `DRAFT`,** only the landlord fields change. Staff then send it.
   - **Decline**, under the same conditions: `landlordApproval: DECLINED`, the decided fields
     and the note. The status doesn't change. Staff decide what next: reject the quote,
     cancel, or ask again with B4 or B5.
   - Both:
     - write a `WorkOrderUpdate` (actor `STAFF` isn't right, so add `LANDLORD` to the actor
       enum);
     - audit `work_order.landlord_approve` / `work_order.landlord_decline`, with the
       landlord's user as the actor;
     - notify the agency's staff with `notifyOrgStaff` (`MAINTENANCE_UPDATE`).
   - A second click, or an answer after staff changed things, gets
     `409 WORK_ORDER_STATE`.
   - **The vendor's link never shows `LANDLORD` updates or the landlord's notes.** Filter
     them out of the public view.
7. **Staff record the landlord's answer:**
   - `POST /work-orders/:id/landlord-approval`, body `{ decision: 'APPROVED' | 'DECLINED',
     note }`. The note is required: how the landlord answered, for example "Approved by phone
     with J. Kamau, 4 Dec".
   - Needs `work-orders:approve`.
   - It does what the portal does, with `landlordRecordedById` instead of
     `landlordDecidedByUserId`.
   - It's for landlords without portal access and urgent jobs. The landlord gets the same
     e-mail and SMS as in B4, saying the agency recorded their approval or decline, so they
     always know.
8. **The vendor's new quote clears a pending request.**
   - When `quotePublic` replaces `quoteTotal` on a work order whose `landlordApproval` is
     `PENDING` or `DECLINED`, clear all the landlord fields in the same update. Staff approve
     the new quote from the start.
   - The `WorkOrderUpdate` note says the landlord's request was withdrawn because the quote
     changed.
   - `APPROVED` can't be cleared this way: an `APPROVED` work order is no longer `QUOTED`.
9. **Staff view of a work order** adds:
   - `landlordApproval`, with the amount, dates, note and who decided or recorded it (names);
   - `canRecordLandlordApproval`: has `work-orders:approve` and `landlordApproval` is
     `PENDING` or `DECLINED`;
   - `needsApprover`: true when the caller can't approve the current amount themselves.

   Rejecting the quote and cancelling work as today whatever the landlord's state, and both
   clear a `PENDING` request.

### C. Web

1. **Settings → Approvals:**
   - a third card, "Work orders: quotes and agreed amounts from (KES)";
   - it shows the number of people who can approve, like the others.
2. **Agreement form and view:** "Landlord approves repairs from (KES)", blank by default, with a
   help line: "Repairs at or above this amount wait for the landlord in their owner portal."
3. **Maintenance request → work order:**
   - **Approve:** when `needsApprover` is true, the button is replaced by "Needs a manager to
     approve" (the work order shows in their Approvals list).
   - **Waiting on the landlord:** a badge "Waiting for the landlord", with the date asked.
     Staff with the permission see "Record the landlord's answer", a dialog with a decision
     and a required note.
   - **Declined:** a badge "Landlord declined" with their note.
   - **Agreed amount needing the landlord:** "Ask the landlord" instead of "Send" until
     approved.
4. **Approvals page:** shows `WORK_ORDER_APPROVE` items, linking to the request.
5. **Owner portal** (`OwnerPortal.tsx`):
   - a "Repairs to approve" section, with a count;
   - each card shows the job, property and unit, vendor, quote lines and total, and Approve or
     Decline (the note is required to decline);
   - below it, "Recent decisions".
   - The copy says the agency will tell the vendor.
6. **Rules in a tested helper**, `features/maintenance/workOrderLimitRules.ts`: which button
   or badge shows for each state. Vitest tests beside it.

## Tests that must exist

Backend e2e, in a new `backend/test/work-order-limits.e2e-spec.ts`. Unit tests for
`workOrderLimits`.

1. **No rule, no landlord limit.** A caretaker (`maintenance:update` only) approves a quote
   and sends an agreed-amount work order, exactly as today.
2. **Organisation limit on quotes.**
   - Rule at 50,000.
   - A caretaker approving a 50,000 quote gets `403 WORK_ORDER_APPROVER_REQUIRED`, and the
     work order is unchanged. 49,999 succeeds.
   - A manager approves the 50,000 quote.
   - Removing the rule lets the caretaker approve again.
   - *(Plan review)* A HOST organisation gets `403` on `PUT /approval-rules/WORK_ORDER`.
3. **Organisation limit on agreed amounts.** The same for sending a `quoteRequired: false`
   work order at 50,000.
4. **Approvals list.**
   - A `QUOTED` work order over the limit is listed for a manager and not for a caretaker.
   - A property-scoped manager sees only their properties.
   - It leaves the list once approved, or once it's waiting on the landlord.
   - The dashboard action-item count matches.
5. **Landlord approval in the portal, quote.**
   - An agency with an agreement limit of 30,000; a 40,000 quote.
   - Staff approve: the work order stays `QUOTED`, `landlordApproval: PENDING`, the vendor
     gets no SMS, and the landlord gets the e-mail/SMS.
   - The landlord lists it in the portal with no tenant details.
   - The landlord approves: `APPROVED`, `approvedAmount` 40,000, `approvedById` is the staff
     member who asked, and the vendor gets the approval SMS.
   - Both audit entries exist, the landlord's with the landlord's user as actor.
   - A second approve gets `409`.
   - The vendor's link (`GET /public/work-orders/:token`) shows no landlord update or note.
6. **Landlord declines.**
   - Decline with no note gets `422`.
   - With a note: `DECLINED`, status still `QUOTED`, and staff are notified.
   - Staff can then reject the quote, or ask again (`PENDING` again).
7. **The quote changes while pending.**
   - The vendor sends a new quote while `PENDING`: the landlord fields are cleared, and the
     update note says so.
   - The landlord's approve now gets `409`, and nothing changes.
   - A staff approve of the old total gets `409` as in slice 1.
8. **Agreed amount needing the landlord.**
   - A 40,000 agreed amount: send gets `409 LANDLORD_APPROVAL_REQUIRED`.
   - `request-landlord-approval`, then the landlord approves, then send works.
   - Editing the amount while `DRAFT` clears the answer, and send is refused again.
9. **Staff record the landlord's answer.**
   - A caretaker gets `403`. A manager without a note gets `422`.
   - A manager with a note: `landlordRecordedById` is set, and the landlord is told.
   - For a `QUOTED` work order it becomes `APPROVED`, and the vendor is texted.
10. **Owner portal isolation.**
    - Landlord A can't list, approve or decline landlord B's work order (`404`), even in the
      same agency.
    - A user with no landlord link gets `404`.
    - The existing owner portal routes still return the same shapes.
11. **When the landlord's limit doesn't apply.**
    - A landlord organisation (not an agency), with no agreement or with a null limit,
      approves as before.
    - An agreement that has ended (no `applicable` agreement today) doesn't apply.
12. **Both limits.**
    - Rule 20,000, landlord limit 30,000, quote 40,000.
    - A caretaker gets `403` and doesn't send it to the landlord.
    - A manager sends it to the landlord.
13. **Permissions backfill.**
    - The migration gives existing MANAGER roles `work-orders:approve`, and leaves CARETAKER,
      ACCOUNTANT and custom roles alone.
    - Running it twice changes nothing.

Frontend: vitest for `workOrderLimitRules.ts`.

## What the owner sees

- **Settings → Approvals** has a work-order limit: quotes or agreed amounts at or above it need
  a manager or owner.
- **Agencies** can set, on each management agreement, an amount above which the landlord
  approves repairs.
- **Landlords** see the repairs waiting on them in their owner portal, with the quote, and
  approve or decline. If a landlord doesn't use the portal, a manager records their answer and
  the landlord is told.
- Nothing changes for organisations that set no limits.

## Legal / Compliance

- **Landlord approval records.** Approvals and declines, including those recorded by staff on a
  landlord's behalf, are audited with who, when and how. Whether a staff-recorded approval is
  enough under a given management agreement is between the agency and its landlord. The help
  text says the landlord is told every time.
- **The owner portal shows no tenant personal data** in repair requests.

## Progress

### What was built

- **Schema, migration & role backfill**
  - Updated `backend/prisma/schema.prisma`: added `WORK_ORDER` to `ApprovalRuleKind`, `LANDLORD` to `WorkOrderActor`, new enum `WorkOrderLandlordApproval` (`PENDING`, `APPROVED`, `DECLINED`), `ManagementAgreement.repairApprovalLimit BigInt?`, and the eight `landlord*` columns + index on `WorkOrder` (with `onDelete: SetNull` user FKs).
  - Added migration `backend/prisma/migrations/20270109090000_work_order_approval_limits/migration.sql` including the idempotent `MANAGER` role backfill granting `work-orders:approve` to existing built-in `MANAGER` roles of `LANDLORD` and `AGENCY` organisations only; applied to `hodi_dev` and `hodi_test` and regenerated Prisma Client.
- **Permissions & pure limits helper**
  - Added `work-orders:approve` ("Approve work orders above the limit") to the `maintenance` group and `RENT_ONLY_KEY_SET` in `backend/src/modules/roles/permissions.ts` (inherited by `OWNER` and `MANAGER` on rent orgs; excluded from `CARETAKER`, `ACCOUNTANT`, `HOST` roles, and `MONEY_PERMISSIONS`).
  - Added pure `workOrderLimits({ amount, rule, landlordLimit })` in `backend/src/modules/maintenance/work-order-limits.ts` and unit tests in `work-order-limits.spec.ts` (4 tests).
- **Approvals & notifications**
  - Extended `APPROVAL_RULE_KINDS` and `PendingApprovalKind` (`WORK_ORDER_APPROVE`) in `backend/src/modules/approvals/approval-rules.math.ts`, `approvals.controller.ts`, and `approvals.service.ts`:
    - `PUT /approval-rules/WORK_ORDER` refuses `HOST` orgs with `403 RENT_ONLY`.
    - `listRules` reports `work-orders:approve` staff counts for `WORK_ORDER`.
    - `collectPendingForCaller` adds `WORK_ORDER_APPROVE` items for callers with `work-orders:approve` (property-scoped, `QUOTED`, not `landlordApproval: 'PENDING'`, `workOrderLimits.needsApprover === true`), linking to `/app/maintenance?q=<requestNumber>`, feeding both `GET /approvals` and dashboard `APPROVALS_PENDING`.
  - Added `'landlord_repair_approval'` to `OrgSmsType` (`backend/src/modules/notifications/sms/sms-types.ts`) and best-effort `sendLandlordRepairApproval` (e-mail + org-unit SMS) in `backend/src/modules/notifications/notifications.service.ts`.
- **Management agreements**
  - Added optional nullable `repairApprovalLimit` (`>= 1`) to `CreateAgreementDto` and `UpdateAgreementDto` (`backend/src/modules/agency/agency.dto.ts`), exposed it in `toAgreement`, saved it on create/update, and included it in `ALWAYS_EDITABLE` in `backend/src/modules/agency/agreements.service.ts`.
  - Exported `AgreementsService` and `OwnerService` from `AgencyModule` (`backend/src/modules/agency/agency.module.ts`) so `MaintenanceModule` imports `AgencyModule` with no circular dependency.
- **Work orders & owner portal writes**
  - Added `OwnerWorkOrdersController` (`backend/src/modules/maintenance/owner-work-orders.controller.ts`) in `MaintenanceModule` for `GET /owner/landlords/:landlordId/work-orders`, `POST /owner/landlords/:landlordId/work-orders/:id/approve`, and `POST /owner/landlords/:landlordId/work-orders/:id/decline`, each wrapped in `OwnerService.as(landlordId, ...)`.
  - Added `POST /work-orders/:id/request-landlord-approval` (`maintenance:update`) and `POST /work-orders/:id/landlord-approval` (`work-orders:approve`) on `WorkOrdersController` (`work-orders.controller.ts`, `work-orders.dto.ts`).
  - Updated `WorkOrdersService` (`work-orders.service.ts`):
    - Enforces `workOrderLimits` in `approveQuote`, `send`, `create` (when `send: true`), `requestLandlordApproval`, and `toStaffView`, using `OR: [{ landlordApproval: null }, { landlordApproval: { not: 'PENDING' } }]` for "not pending".
    - Clears all `landlord*` columns unconditionally in `quotePublic` (using the prior state only for the update note), when editing `agreedAmount`/`quoteRequired` while `DRAFT`, on `rejectQuote`, and when cancelling a `PENDING` work order.
    - Filters `actor: { not: 'LANDLORD' }` out of the public vendor link (`PUBLIC_INCLUDE` and `toPublicView`).
    - Audits every request, portal decision (actor = landlord user), and staff-recorded decision, writes `WorkOrderUpdate` rows (`LANDLORD` or `STAFF`), and notifies agency staff / landlord / vendor as specified.
- **Web UI**
  - Added `WORK_ORDER` rule card in `frontend/src/features/approvals/approvalRules.ts` and `frontend/src/features/settings/ApprovalsSection.tsx`, and `WORK_ORDER_APPROVE` rendering in `ApprovalsPage.tsx`.
  - Added "Landlord approves repairs from (KES)" in `frontend/src/features/agency/AgreementSheet.tsx`, `AgreementsPage.tsx`, `rules.ts`, and `types.ts` (omitting `repairApprovalLimit` from `checkAgreement`'s body when blank on create, sending `null` on edit only when clearing a previously set value).
  - Added `frontend/src/features/maintenance/workOrderLimitRules.ts` + `workOrderLimitRules.test.ts` (5 tests) and updated `MaintenancePage.tsx` and `types.ts` for manager-needed messages, "Ask the landlord", "Waiting for the landlord" / "Landlord declined" badges, and "Record the landlord's answer".
  - Updated `frontend/src/features/owner/OwnerPortal.tsx` and `frontend/src/features/agency/api.ts` with "Repairs to approve" (count, quote lines/total, Approve/Decline with required decline note, agency-notifies-vendor copy) and "Recent decisions".
- **Tests**
  - Added `backend/test/work-order-limits.e2e-spec.ts` covering all 13 required scenarios plus `HOST` 403 on `PUT /approval-rules/WORK_ORDER`.
  - Existing tests edited (only the two approved in Plan review changes #1):
    - `backend/test/approvals.e2e-spec.ts` (test 1): appended `{ kind: 'WORK_ORDER', rule: null, peopleWhoCanApprove: 1, peopleWhoCanRelease: 1 }` to the two expected `GET /approval-rules` arrays because `APPROVAL_RULE_KINDS` now includes `WORK_ORDER`.
    - `frontend/src/features/approvals/approvals.test.ts` (`visibleApprovalRuleKinds`): updated `AGENCY` to `['REMITTANCE', 'DEPOSIT_REFUND', 'WORK_ORDER']` and `LANDLORD` to `['DEPOSIT_REFUND', 'WORK_ORDER']` (`HOST` and `null` unchanged).

### What wasn't built / suggestions

- **Sidebar/actionLink visibility for `work-orders:approve`-only roles**: `APPROVALS_NAV_PERMISSIONS` (`frontend/src/features/approvals/approvalRules.ts`) and `ORG_NAV`'s `/app/approvals` entry (`frontend/src/app/navigation.ts`) were kept at `['remittances:approve', 'remittances:pay', 'payments:refund']` because `frontend/src/app/navigation.test.ts:161` and `frontend/src/features/reports/reports.test.ts:116` strictly assert that 3-element array and were outside the approved test edits. Adding `'work-orders:approve'` to `APPROVALS_NAV_PERMISSIONS`, `ORG_NAV`, and those two tests in a follow-up will show the Approvals sidebar entry for default `MANAGER` roles who only hold `work-orders:approve`.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed (`All matched files use Prettier code style!`).
- `cd backend && npm run typecheck` — passed (0 errors).
- `cd backend && npm run lint` — passed (`Found 0 warnings and 0 errors`).
- `cd backend && npm test` — passed (**80/80** test files, **442/442** tests, including `work-order-limits.spec.ts` 4/4 and `permissions.spec.ts` 6/6 untouched).
- `cd backend && npm run test:e2e` — passed (**65/65** test files, **546/546** tests, including `work-order-limits.e2e-spec.ts` 13/13, `approvals.e2e-spec.ts` 10/10, `work-orders.e2e-spec.ts` 9/9 untouched, `vendor-bills.e2e-spec.ts` 10/10 untouched).
- `cd backend && npm run build` — passed (`nest build`).
- `cd frontend && npm run typecheck && npm run lint && TZ=Africa/Nairobi npm test && npm run build` — passed (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, **82/82** test files / **848/848** tests including `workOrderLimitRules.test.ts` 5/5, `approvals.test.ts` 7/7, and `agency.test.ts` 85/85 untouched; `vite build` succeeded).

### Fixed after review (Claude)

Claude re-ran every check independently, then mutation-tested the slice with 23 mutants
against `work-order-limits.e2e-spec.ts`.

- **The vendor could see the landlord's answer when staff recorded it.**
  - `recordLandlordApproval` wrote its `WorkOrderUpdate` with actor `STAFF`, and the vendor's
    link shows staff updates. The note ("Approved by phone with …", or a reason for declining)
    reached the vendor, which the brief forbids (B6).
  - It now writes actor `LANDLORD`, which the link already hides. `userId` is still the staff
    member who recorded it, so the staff timeline shows who entered it.
  - Test 9 now checks that the vendor's link doesn't contain the note. It failed before the
    fix.
- **Managers couldn't reach the Approvals page.**
  - It was gated on `remittances:approve`, `remittances:pay` and `payments:refund`, and the
    default MANAGER role has none of them. So the managers who approve work orders saw no menu
    item and no dashboard link. Antigravity flagged this in its suggestions.
  - `work-orders:approve` is added to `APPROVALS_NAV_PERMISSIONS` and to the Approvals entry
    in `navigation.ts`.
  - Two existing frontend tests pin that list: `app/navigation.test.ts` and
    `features/reports/reports.test.ts`. Each gets only the new key. They failed before the fix.
- **Test gaps, now covered** (both mutants survived before):
  - Test 8: creating and sending an agreed-amount work order in one step, above the landlord's
    limit, gets `409 LANDLORD_APPROVAL_REQUIRED`.
  - Test 12: a caretaker asking the landlord about an agreed amount above the organisation's
    rule gets `403 WORK_ORDER_APPROVER_REQUIRED`.
- **Equivalent, no change:**
  - The amount checks read before the update, in the landlord's approve and in the staff
    record. The conditioned update re-checks the same amounts and gives the same `409`.
  - The two filters that keep `LANDLORD` updates off the vendor's link: one in the query and
    one in the mapper. Each covers the other. Both are kept on purpose, because this is vendor
    privacy.

After the fixes, all of these were run again and are killed:
- the two gap mutants;
- the rejection clear (`rejectQuote`);
- the owner list's property scope;
- the `>=` boundary in `workOrderLimits` (by its unit test);
- the actor fix.

`work-order-limits.e2e-spec.ts`: 13/13.
