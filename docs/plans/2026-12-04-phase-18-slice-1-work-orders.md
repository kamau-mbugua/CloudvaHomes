# Phase 18, slice 1: work orders and the vendor's link

The first slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §5 (Phase 18). Plan
and decisions: `docs/plans/2026-12-04-phase-18-plan.md`.

A maintenance request can have work orders. Each one goes to a vendor with its own link. Through
the link the vendor accepts or declines, quotes, posts updates and marks the job done. Staff
approve the quote, verify the work, or send it back. No money moves in this slice.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration (tables, enums, indexes);
   - a table of every status move: who makes it (staff route or link route), from which
     statuses, to which status, what it sets, the conditioned update you use, the error when
     the status doesn't match, and who is told (SMS to the vendor or a staff notice);
   - how the link lookup works (hash, rate-limit keys, the 7-day rule) and which existing code
     you reuse for it;
   - how a work-order photo is uploaded, capped, served, and found by `UploadsService.canRead`;
   - what changes in `MaintenanceService` (quick assign, resolve, cancel) and why each change
     can't affect a request with no work orders;
   - the existing tests you will edit and why. None are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - A request with no work orders behaves exactly as today: quick assign, `/r/<token>`, the
     "done" report, resolve, cancel and convert to expense.
   - No existing route, response field or public API field changes. New response fields are
     additive.
   - **Existing tests stay unedited.**
8. **Security.**
   - Link routes need no sign-in, so every one goes through the rate-limited lookup. A wrong,
     rotated or expired token is a plain `404` with no hint of which.
   - The link never shows the tenant's name, phone or any tenant detail, and never shows
     another work order's quote or photos.
   - A photo ID in a quote, update or done report must be one uploaded through **that** work
     order's link. Anything else is `422 UPLOAD_INVALID`, as in `completePublicJob`.
   - Staff routes check `maintenance:view` / `maintenance:update` and the person's property
     access (`propertyScope()`), like the request routes.

## What already exists (read it first; extend it, don't rebuild it)

- `backend/src/modules/maintenance/maintenance.service.ts`:
  - `assign` (quick assign), `getVendorLink`, `rotateVendorLink`, `newVendorToken`,
    `openVendorToken`;
  - `findByVendorToken` (rate limits, length check, `withoutOrgScope`, the 7-day rule);
  - `uploadPublicJobPhoto` (the cap is checked in the same `UPDATE` that adds the photo) and
    `completePublicJob` (photo IDs must already be on the job).
- `maintenance.controller.ts`: `MaintenanceController` and `PublicVendorJobsController`.
- `UploadsService.createForVendor`, `vendorJobPhotoContent` and `canRead` (the
  `MAINTENANCE_PHOTO` branch).
- `NotificationsService.sendVendorJob` (SMS from the organisation's units) and
  `notifyOrgStaff` (kind `MAINTENANCE_UPDATE`).
- `nextCode(tx, orgId, key, prefix, width)` for numbers like `MNT-2026-000001`.
- Web: `frontend/src/features/maintenance/MaintenancePage.tsx` (the request drawer with quick
  assign and the link box), `VendorJobPage.tsx` (route `/r/:token` in `App.tsx`), `types.ts`.
- Tests to copy patterns from: `backend/test/vendors.e2e-spec.ts` (SMS via `outbox`, links,
  photo cap, rate limits).

## What to build

### A. Data (one migration, named with a timestamp after the latest folder in `prisma/migrations`)

```
enum WorkOrderStatus { DRAFT SENT QUOTED APPROVED IN_PROGRESS DONE VERIFIED PAID CANCELLED }
enum WorkOrderActor  { STAFF VENDOR }

WorkOrder
  id, orgId, maintenanceRequestId, vendorId, number ("WO-2026-000001", per org per year)
  status            WorkOrderStatus  default DRAFT
  instructions      String?          (staff → vendor, ≤ 2000)
  quoteRequired     Boolean          default true
  agreedAmount      BigInt?          (a fixed price when no quote is needed)
  quoteTotal        BigInt?          quoteNote String?   quotedAt DateTime?
  quotePhotoUploadIds String[] @db.Uuid
  approvedAmount    BigInt?          approvedAt DateTime?  approvedById uuid?
  tokenHash         String? @unique  tokenEnc Bytes?
  photoUploadIds    String[] @db.Uuid   (every photo uploaded through the link; cap 10)
  sentAt, acceptedAt, startedAt, doneAt, verifiedAt   DateTime?
  doneNote          String?
  verifiedById      uuid?
  cancelledAt DateTime?  cancelledById uuid?  cancelReason String?  declinedByVendor Boolean default false
  createdById uuid?, createdAt, updatedAt
  @@unique([orgId, number]); @@index([orgId, maintenanceRequestId]); @@index([orgId, vendorId, status])

WorkOrderQuoteLine
  id, orgId, workOrderId, position Int, description String (1–200),
  quantity Decimal(14,3) (> 0), unitAmount BigInt (≥ 0), amount BigInt
  @@index([workOrderId])

WorkOrderUpdate   (append-only history shown to staff and to the vendor)
  id, orgId, workOrderId, actor WorkOrderActor, userId uuid? (staff only),
  fromStatus WorkOrderStatus?, toStatus WorkOrderStatus?, note String?, photoUploadIds String[] @db.Uuid,
  createdAt
  @@index([workOrderId, createdAt])
```

- Add `WorkOrder`, `WorkOrderQuoteLine` and `WorkOrderUpdate` to the org-scoped models.
- Relations to `MaintenanceRequest` and `Vendor` use `onDelete: Restrict`.
- `PAID` exists for slice 2; nothing in this slice reaches it.
- Line `amount` = `round(quantity × unitAmount)` to whole minor units, half up, computed on the
  server. `quoteTotal` is the sum of the lines. Each line ≤ 1,000,000,000 minor units; 1–30
  lines.

### B. Status moves (`WorkOrdersService`, new file in `modules/maintenance/`)

Every move is one transaction:
1. `updateMany({ where: { id, status: { in: from } }, data })`; a count of 0 → `409
   WORK_ORDER_STATE` ("This work order has moved on. Refresh to see where it is.");
2. one `WorkOrderUpdate` row;
3. one audit entry (`work_order.<move>`, entity `work_order`). Vendor moves are audited with
   the `orgId` and no user, like `maintenance.vendor_report`.

Notices go out after the transaction commits, and a failed SMS never undoes a move (as `assign`
does today).

| Move | Who | From | To | Sets / notes | Tells |
|---|---|---|---|---|---|
| create | staff | – | `DRAFT`, or `SENT` when `send` is true | number, fields; with `send`, as "send" | as send |
| edit | staff | `DRAFT` | `DRAFT` | `instructions`, `quoteRequired`, `agreedAmount` | – |
| send | staff | `DRAFT` | `SENT` | `sentAt`, a new token; the request goes `OPEN → IN_PROGRESS` | SMS to the vendor (unless `notify: false`) |
| accept | vendor | `SENT`, only when `quoteRequired` is false | `IN_PROGRESS` | `acceptedAt`, `startedAt`; `approvedAmount = agreedAmount` | staff notice |
| decline | vendor | `SENT`, `QUOTED` | `CANCELLED` | `declinedByVendor`, `cancelReason` (the vendor's reason, required, ≤ 500) | staff notice |
| quote | vendor | `SENT`, `QUOTED`, only when `quoteRequired` | `QUOTED` | replaces the lines; `quoteTotal`, `quoteNote`, `quotePhotoUploadIds`, `quotedAt`, `acceptedAt` if empty | staff notice |
| approve quote | staff | `QUOTED` | `APPROVED` | `approvedAmount = quoteTotal`, `approvedAt`, `approvedById` | SMS |
| reject quote | staff | `QUOTED` | `SENT` | note required; the update row keeps the rejected total | SMS |
| start | vendor | `APPROVED` | `IN_PROGRESS` | `startedAt` | – |
| update | vendor | `APPROVED`, `IN_PROGRESS` | unchanged | note (1–2000) and/or photos; `APPROVED` becomes `IN_PROGRESS` | – |
| done | vendor | `IN_PROGRESS`, `APPROVED`, or `SENT` when `quoteRequired` is false | `DONE` | `doneAt`, `doneNote`, photos; fills `acceptedAt` / `startedAt` if empty | staff notice |
| verify | staff | `DONE` | `VERIFIED` | `verifiedAt`, `verifiedById`, optional note | – |
| send back | staff | `DONE` | `IN_PROGRESS` | note required | SMS |
| cancel | staff | `DRAFT` … `DONE` | `CANCELLED` | reason required; `cancelledAt`, `cancelledById` | SMS if it had been sent (unless `notify: false`) |

Rules:
- **Create** refuses:
  - an archived vendor (`422`, field `vendorId`);
  - a request that is `RESOLVED` or `CANCELLED` (`409 MAINTENANCE_CLOSED`);
  - a request with a quick-assigned vendor (`409 VENDOR_ASSIGNED`, "Take the job off <name>
    first");
  - a vendor who already has a non-final work order on this request (`409 WORK_ORDER_OPEN`).
- **Final** statuses are `VERIFIED`, `PAID` and `CANCELLED`.
- *(Added at plan review.)* **Approve quote** takes `{ quoteTotal }`, the total the approver
  saw. The conditioned update includes it. If the vendor quoted again in between, it is `409
  WORK_ORDER_STATE` and nothing is approved. The web sends the total it shows.
- *(Added at plan review.)* **The request row is locked** (`SELECT … FOR UPDATE`) first in
  every transaction that links a vendor to the request or closes it: work-order create and
  send, quick assign with a vendor, resolve and cancel. **Send** also refuses a `RESOLVED` or
  `CANCELLED` request with `409 MAINTENANCE_CLOSED`.
- *(Added at plan review.)* **`agreedAmount` with `quoteRequired: true`** (on create or edit)
  is `422` on `agreedAmount`, not silently dropped.
- **SMS text** follows `assign`:
  - the organisation's name, the work order number, the job title, the unit and property,
    the link, and "Access: call <org phone>";
  - never the tenant's details;
  - short texts for approve, reject, send back and cancel, each with the link (except
    cancel).
- **Staff notices** use `notifyOrgStaff`, kind `MAINTENANCE_UPDATE`, `actionUrl:
  '/maintenance'`.

### C. Changes to `MaintenanceService` (only these)

- **Quick assign** with a vendor refuses a request that has a non-final work order: `409
  WORK_ORDER_OPEN`. Taking a vendor off (`vendorId: null`) still works.
- **Resolving** a request refuses while any work order is `SENT` … `DONE`: `409
  WORK_ORDERS_OPEN`, "Verify or cancel its work orders first". `DRAFT` work orders are
  cancelled in the same transaction.
- **Cancelling** a request cancels its non-final work orders in the same transaction, with
  reason "The maintenance request was cancelled". No SMS.
- **The request view** gains `workOrders: { total, open }` counts. Don't add the full list.

### D. Staff routes (`WorkOrdersController`)

| Route | Permission |
|---|---|
| `GET /maintenance-requests/:id/work-orders` | `maintenance:view` |
| `POST /maintenance-requests/:id/work-orders` `{ vendorId, instructions?, quoteRequired?, agreedAmount?, send?, notify? }` | `maintenance:update` |
| `GET /work-orders/:id` | `maintenance:view` |
| `PATCH /work-orders/:id` | `maintenance:update` |
| `POST /work-orders/:id/send` `{ notify? }` | `maintenance:update` |
| `POST /work-orders/:id/approve-quote` | `maintenance:update` |
| `POST /work-orders/:id/reject-quote` `{ note }` | `maintenance:update` |
| `POST /work-orders/:id/verify` `{ note? }` | `maintenance:update` |
| `POST /work-orders/:id/send-back` `{ note }` | `maintenance:update` |
| `POST /work-orders/:id/cancel` `{ reason, notify? }` | `maintenance:update` |
| `GET /work-orders/:id/link`, `POST /work-orders/:id/link/rotate` | `maintenance:update` (not for `DRAFT`: `409 NOT_SENT`) |
| `GET /work-orders/:id/photos/:uploadId` | `maintenance:view` |

- Every lookup goes through the request's property scope. Another organisation's id, or a
  property the person can't see, is `404`.
- The staff view includes the vendor (id, name, phone), quote lines, all updates (with the
  staff member's name), `hasLink`, and `can*` flags for each staff move.

### E. Link routes (`PublicWorkOrdersController`, `@Public()`, prefix `public/work-orders/:token`)

| Route | Notes |
|---|---|
| `GET /` | the vendor's view |
| `GET /photos/:uploadId` | the request's photos and this work order's photos only |
| `POST /photos` | multipart `file`; cap 10 per work order, checked in the `UPDATE` (copy `uploadPublicJobPhoto`) |
| `POST /accept`, `/start` | |
| `POST /decline` `{ reason }` | |
| `POST /quote` `{ lines: [{ description, quantity, unitAmount }], note?, photoUploadIds? }` | |
| `POST /updates` `{ note?, photoUploadIds? }` | at least one of the two |
| `POST /done` `{ note?, photoUploadIds? }` | |

- **The lookup** copies `findByVendorToken`:
  - keys `work-order:ip:<ip>`, `work-order:photo:<hash>` and `work-order:write:<hash>`, with
    the same limits;
  - length 16–128;
  - `withoutOrgScope`;
  - `404` for `DRAFT`, and for a final work order more than 7 days after it became final.
- **Tokens** use the cipher context `<orgId>:work_order.token`.
- **Photos** are uploaded with `UploadsService.createForVendor`, so they have the same purpose
  and size and type checks as today. They are attached to the work order when uploaded. In
  `UploadsService.canRead`, the `MAINTENANCE_PHOTO` branch also finds a photo on a work order
  (`photoUploadIds`) whose request is in the person's unit scope.
- **The vendor's view** contains:
  - number, status, `quoteRequired`, `agreedAmount`, `approvedAmount`, `instructions`;
  - the request's title, description, category and priority, and the property name and
    location;
  - the unit number and floor, the organisation's name and phone, and the vendor's name;
  - the quote (lines, total, note, photo ids), the updates (actor, statuses, note, photo ids,
    time; no staff names) and the photo ids;
  - `can*` flags for each vendor move.

### F. Web

- **Maintenance request drawer** (`MaintenancePage.tsx`): a "Work orders" section.
  - It lists each work order: number, vendor, status, amount (approved, else quoted, else
    agreed).
  - "New work order" opens a form: vendor (active vendors; matching trades first),
    instructions, "Ask for a quote" (on by default) or a fixed price, "Send now" (on by
    default).
  - Opening one shows the quote lines and photos, the updates, the link box (copy and new
    link, like the quick-assign box), and the buttons its `can*` flags allow. Reject, send
    back and cancel ask for a note.
  - While a request has a non-final work order, the quick-assign control is replaced by the
    note "This job has work orders". While a vendor is quick-assigned, "New work order" is
    disabled with "Take the job off <name> first".
- **Vendor page** `/w/:token` (new `WorkOrderLinkPage.tsx`, route in `App.tsx` next to
  `/r/:token`):
  - mobile-first, in the style of `VendorJobPage`;
  - shows the job, the instructions and a status line;
  - the buttons follow the `can*` flags;
  - a quote form with lines (description, quantity, unit price), a running total, a note and
    photos;
  - an update form, and the "done" form;
  - a decline form with a reason;
  - amounts in `KES 1,234` format.
- **Rules** in a pure file (`workOrderRules.ts`), each with a vitest test:
  - the status label and tone;
  - the amount shown;
  - the line amount and total (the same rounding as the server);
  - whether the form is valid.

## Tests that must exist

Backend e2e, new file `backend/test/work-orders.e2e-spec.ts`:

1. **Quote path end to end.**
   - Staff create and send. The vendor gets one SMS with `/w/` and the org phone, and no
     tenant name or phone.
   - The vendor uploads a photo and quotes 2 lines (quantity 1.5 × 1,000 = 1,500; 2 × 250 =
     500; total 2,000).
   - Staff reject with a note, and the vendor gets an SMS. The vendor quotes again, staff
     approve, and `approvedAmount` is the new total.
   - The vendor starts, posts an update with a photo, and marks done.
   - Staff send back; the vendor marks done again; staff verify.
   - The updates list has one row per move, in order. Audit has one entry per move.
2. **Fixed-price path.**
   - With `quoteRequired: false` and `agreedAmount`, the vendor accepts (`approvedAmount =
     agreedAmount`) and marks done.
   - A second fixed-price work order goes straight from `SENT` to `DONE`.
   - Quoting a fixed-price work order is `409 WORK_ORDER_STATE`.
3. **Wrong moves.**
   - Each of these is `409 WORK_ORDER_STATE`, and the row is unchanged: approve on `SENT`,
     verify on `IN_PROGRESS`, start on `QUOTED`, done on `QUOTED`, any move on `CANCELLED`
     or `VERIFIED`.
   - Two approvals sent at once: exactly one succeeds.
   - *(Added at plan review.)* The vendor quotes again after staff loaded the first quote.
     Approving with the old total is `409 WORK_ORDER_STATE`, and the work order stays
     `QUOTED`. Approving with the new total works.
   - *(Added at plan review.)* Sending a `DRAFT` on a request that was resolved or cancelled in
     the meantime is `409 MAINTENANCE_CLOSED`. To set this up, write the request's status
     directly in the test.
   - *(Added at plan review.)* `agreedAmount` with `quoteRequired: true` is `422`.
4. **Decline and cancel.**
   - A vendor decline needs a reason, sets `declinedByVendor`, and sends staff a notice.
   - A staff cancel needs a reason and texts the vendor.
   - `notify: false` sends no SMS.
   - The link returns `404` 8 days after cancelling (move the clock or the stored time) and
     works on day 6.
5. **Link security.**
   - These are `404`: a wrong token, a rotated old token, a `DRAFT` work order's would-be
     link, and a token under 16 characters.
   - The rate limit gives `429` after the limit, per link for writes.
   - The link response contains no tenant name, phone or email, and no other work order's
     quote or photos (seed a second work order on the same request with a quote and photos;
     check the raw JSON).
   - A photo id from another work order, or from the request's own tenant photos, in
     `quote`, `updates` or `done` is `422 UPLOAD_INVALID`.
   - The 11th photo is refused, including 11 uploads sent at once.
6. **Rules with quick assign and the request.**
   - Create on a quick-assigned request is `409 VENDOR_ASSIGNED`.
   - Quick assign on a request with an open work order is `409 WORK_ORDER_OPEN`.
   - A second open work order for the same vendor on one request is `409 WORK_ORDER_OPEN`. A
     different vendor is fine.
   - Resolving with a `SENT` work order is `409 WORK_ORDERS_OPEN`.
   - Resolving with only a `DRAFT` cancels the draft.
   - Cancelling the request cancels its open work orders with no SMS.
   - Sending moves the request `OPEN → IN_PROGRESS`.
7. **Access.**
   - Someone without `maintenance:update` gets `403` on every staff move. Without
     `maintenance:view`, they get `403` on reads.
   - A staff member limited to another property gets `404`.
   - Another organisation's work order id is `404`.
   - A staff member with `maintenance:view` can open a work-order photo through `/uploads`.
     Someone limited to another property can't.
8. **Rounding.**
   - Quantity 0.333 × 100 gives 33, and 0.335 × 100 gives 34.
   - Zero or negative quantity, a negative unit price, 31 lines, or a line over the cap are each
     `422` with the field named.

Unit tests:
- The line amount and total helper (backend), matching the web rules.

Web (vitest):
- `workOrderRules.ts`: labels, the amount shown, line and total rounding (the same cases as
  test 8), and form validity.

## What the owner sees

- In a maintenance request, a **Work orders** section to send the job to a vendor, ask for a
  quote or set a fixed price, approve or reject the quote, follow the vendor's updates and
  photos, and verify the work or send it back.
- Vendors get an SMS link where they can quote, post updates and mark the job done, without an
  account.
- Quick assign still works for small jobs. A request uses either quick assign or work orders.
- No money moves yet. Bills, who pays and paying the vendor come in the next slices.

## Legal / Compliance

Nothing new. The vendor link shows the same details as the existing `/r/<token>` link (property,
unit, organisation phone; no tenant details).

## Progress

### What was built

- **Database & org-scoping (`backend/prisma/`, `org-scope.extension.ts`):**
  - Added enums `WorkOrderStatus` (`DRAFT`, `SENT`, `QUOTED`, `APPROVED`, `IN_PROGRESS`, `DONE`, `VERIFIED`, `PAID`, `CANCELLED`) and `WorkOrderActor` (`STAFF`, `VENDOR`), plus models `WorkOrder`, `WorkOrderQuoteLine`, and `WorkOrderUpdate` (`onDelete: Restrict` to `MaintenanceRequest` and `Vendor`) in `backend/prisma/schema.prisma` and migration `backend/prisma/migrations/20270107090000_work_orders/migration.sql`.
  - Registered `WorkOrder`, `WorkOrderQuoteLine`, and `WorkOrderUpdate` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **Work orders backend (`backend/src/modules/maintenance/`, `uploads.service.ts`):**
  - Added pure quote math in `work-order-math.ts` (positive `Decimal(14,3)` thousandth parsing, half-up minor-unit rounding `(milli * unitAmount + 500n) / 1000n`, 1–30 lines, `1,000,000,000` minor-unit per-line cap).
  - Added DTOs (`work-orders.dto.ts`), `WorkOrdersService` (`work-orders.service.ts`), and `WorkOrdersController` + `PublicWorkOrdersController` (`work-orders.controller.ts`), wired into `MaintenanceModule`:
    - All 14 status moves running in single transactions with conditioned `updateMany` (`count === 0` → `409 WORK_ORDER_STATE`), append-only `WorkOrderUpdate` rows, and `work_order.<move>` audit records (with `orgId` and `actorId: null` for vendor moves).
    - `SELECT … FOR UPDATE` on `maintenance_requests` first in `create`, `send`, `MaintenanceService.assign` (with a vendor), `MaintenanceService.update` on resolve, and `MaintenanceService.update` on cancel.
    - `POST /work-orders/:id/approve-quote` requires `{ quoteTotal }` and conditions the `QUOTED → APPROVED` update on that `quoteTotal` so concurrent vendor re-quotes fail safely with `409 WORK_ORDER_STATE`.
    - `reject-quote` clears active quote lines/fields on `WorkOrder` while preserving the rejected total inside `WorkOrderUpdate.note`.
    - `agreedAmount` alongside `quoteRequired: true` on `create` or `edit` returns `422` naming `agreedAmount`; `send` refuses `RESOLVED` or `CANCELLED` requests with `409 MAINTENANCE_CLOSED`.
    - Vendor link lookup (`public/work-orders/:token`) reuses `randomToken` / `sha256`, `FieldCipher` (`<orgId>:work_order.token`), `RateLimitService.hit` (`work-order:ip:<ip>`, `work-order:photo:<hash>`, `work-order:write:<hash>`), length 16–128 check, `withoutOrgScope`, plain `404` for `DRAFT` or >7 days after becoming final, atomic 10-photo cap in `UPDATE`, own-photo enforcement (`422 UPLOAD_INVALID`), and zero tenant/staff-name/sibling-work-order exposure.
  - Updated `MaintenanceService` (`assign` refuses open work orders with `409 WORK_ORDER_OPEN`; resolve refuses `SENT … DONE` with `409 WORK_ORDERS_OPEN` and cancels `DRAFT`s; cancel cancels non-final work orders with reason `"The maintenance request was cancelled"` and no SMS; `view` adds additive `workOrders: { total, open }`).
  - Updated `UploadsService.canRead` (`MAINTENANCE_PHOTO` branch) to match `workOrders: { some: { photoUploadIds: { has: u.id } } }` within `unitScope()`.
- **Web (`frontend/src/`):**
  - Added pure helpers in `frontend/src/features/maintenance/workOrderRules.ts` (status labels/tones, displayed amount, `KES 1,234` formatting, server-matching half-up line/total math, and form validation).
  - Updated `MaintenancePage.tsx` (`WorkOrdersSection` + `WorkOrderDetailPanel` in the request drawer, mutual-exclusion UI with `VendorCard`, trade-sorted vendor picker, quote/fixed-price & send-now toggles, `can*` buttons sending `quoteTotal` on approve, and note prompts for reject/send-back/cancel).
  - Added mobile-first `/w/:token` page in `WorkOrderLinkPage.tsx` and registered `/w/:token` in `App.tsx`.
- **Tests (no existing test files edited):**
  - Added `backend/src/modules/maintenance/work-order-math.spec.ts` (unit tests).
  - Added `backend/test/work-orders.e2e-spec.ts` (all 8 E2E test groups including all plan-review cases).
  - Added `frontend/src/features/maintenance/workOrderRules.test.ts` (Vitest suite).

### What wasn't built / suggestions

- Nothing from Slice 1 was omitted. Bills, who pays, approval limits, and vendor M-Pesa payouts follow in Slices 2–3 as planned.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed
- `cd backend && npm run typecheck` (`tsc --noEmit -p tsconfig.json`) — passed (0 errors)
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — passed (0 warnings, 0 errors)
- `cd backend && npm test` — passed (79 test files, 438 tests)
- `cd backend && npm run test:e2e` — passed (63 E2E suites, 522 tests, including all 8 groups in `test/work-orders.e2e-spec.ts` and untouched `test/vendors.e2e-spec.ts`)
- `cd backend && npm run build` (`nest build`) — passed
- `cd frontend && npm run typecheck` (`tsc -b`) — passed (0 errors)
- `cd frontend && npm run lint` (`oxlint --deny-warnings`) — passed (0 warnings, 0 errors)
- `cd frontend && TZ=Africa/Nairobi npm test` — passed (80 test files, 838 tests)
- `cd frontend && npm run build` (`vite build`) — passed

### Fixed after review (Claude)

1. **A link for a work order that was never sent.** Cancelling a `DRAFT` left it with no token.
   But `GET /work-orders/:id/link` and `POST …/link/rotate` only refused `DRAFT`, so after the
   cancel they made a fresh link to a job the vendor was never sent. `canManageLink` showed
   the link box for it too. All three now need `sentAt` (a sent work order), and they refuse
   with `409 NOT_SENT` otherwise (`work-orders.service.ts`).
2. **A test gap.** Nothing checked that cancelling a work order that was never sent texts no
   one. Code that texted on every cancel passed all 8 tests. New e2e test 9 covers it, and
   checks that the cancelled draft gets no link, no new link and no stored token. It failed
   before the fix.

**Mutation check:** 28 mutants across the work-order service, the quick-assign, resolve and
cancel changes, `canRead`, and the quote maths. All but one were killed:
- the first run killed 22 of 24;
- test 9 killed the cancel-SMS mutant;
- test 9 also killed the three mutants that undo fix 1.

The one survivor adds `userId` to the vendor link's update query. It can't leak, because
`toPublicView` builds each update field by field. No test can tell it apart.

**Checks after the fixes:**
- backend: prettier, `tsc`, lint, 438 unit tests and 523 e2e tests;
- frontend: `tsc`, lint and 838 tests.
