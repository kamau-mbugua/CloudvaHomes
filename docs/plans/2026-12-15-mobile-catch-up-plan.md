# Mobile catch-up plan: bring the Flutter app up to date

Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §17 (mobile catch-up), and "Rules that
apply to every phase".

**Started 2026-12-15.** Every roadmap phase is built, but the app (`mobile/`) has had no new
feature since 3 December. Phases 17 to 27 were each briefed "web only, don't touch `mobile/`".
The audit of 2026-12-14 found two breaks, which Phase 20 slice 4 fixed, and a list of features
the app never got. This plan works through that list, starting with what people do on their
phones. The slice 4 fixes also need a store release, so the release can carry the first slices
too.

## Already built

- **The app's modes** (`mobile/lib/core/auth/session_controller.dart`, `effectiveMode`): staff
  (landlord and agency organisations), host (short-stay organisations), tenant (tenants and
  estate owners), owner and platform. Each mode has its own routes
  (`features/*/..._routes.dart`). `session.can(permission)` checks a permission.
- **Push and notification taps** go through `mobileRouteForActionUrl`
  (`mobile/lib/core/notifications/push_service.dart`). A link the app doesn't know falls back
  to that mode's home.
- **CI** runs the mobile job only when `mobile/**` changes: `dart format`, `flutter analyze`
  with fatal infos and warnings, and `flutter test`, on Flutter 3.41.1.
- **Every feature below already works on the web**, with its API. Each slice is expected to
  use the existing API only. A slice that finds the API is missing something stops and says
  so; it doesn't change the backend unless its brief says to.

## Decisions (Claude, 2026-12-15)

1. **Each slice lifts "don't touch `mobile/`" for the files its brief names, and their tests.**
   `hodi_app/` stays off-limits.
2. **The app copies the web's wording and rules.** Where the web has a pure rule (form checks,
   labels, card wording), the app gets a Dart copy in one file with the same messages, and
   tests that pin them.
3. **No backend changes unless the brief says so.** Each slice says up front whether it has
   any.
4. **The app is released by the owner.** Slices don't change version numbers or store
   settings.
5. **New packages need the owner's yes.** Slice 2 is the only slice expected to ask for one
   (a QR scanner). *Owner said yes on 2026-12-15:* slice 2 adds `mobile_scanner`.

## Slices

1. **Visitor passes for residents.** Tenants and estate owners see, create, cancel and resend
   passes, including repeating ones, and answer "Visitor at the gate" in the app. Today that
   push opens the tenant home with nothing to answer, so the resident has to find the SMS link
   within the few minutes before the guard decides.
   `docs/plans/2026-12-15-mobile-catch-up-slice-1-resident-visitors.md`.
2. **The gate screen for guards and caretakers.** Check a pass by code or QR, let in with an
   optional plate, mark out, see "Inside now", and record walk-ins (with the photo when the
   organisation has photos on). A guard-only account opens straight on the gate screen.
   Today a guard who signs in to the app gets the staff tabs, none of which a guard's
   permissions cover, so the guard has to use the web gate screen instead.
   QR scanning uses `mobile_scanner` (owner's yes, 2026-12-15).
   `docs/plans/2026-12-15-mobile-catch-up-slice-2-gate-screen.md`.
3. **Work orders and repairs.** Staff: work orders on a maintenance request, quotes, and
   progress on site. This also fixes a break: in the app, "Assign vendor" fails with "This job
   has an open work order" once a work order exists. Tenants: repair progress and rating a
   finished repair. Owners: approving or declining repairs over the agency's limit.
   *Split on 2026-12-15:* the staff side alone is too big for one brief.
   - **3a, staff work orders** and the "Assign vendor" fix:
     `docs/plans/2026-12-15-mobile-catch-up-slice-3a-staff-work-orders.md`.
   - **3b, tenants and owners:** repair progress and ratings, and owner approvals:
     `docs/plans/2026-12-15-mobile-catch-up-slice-3b-tenant-repairs-owner-approvals.md`.
4. **Guest reviews for hosts.** Read reviews, reply, rate guests, and see the pre-arrival form
   and its ID photos.
   Brief: `docs/plans/2026-12-15-mobile-catch-up-slice-4-host-reviews-and-arrival.md`.
5. **Leases.** Lease signing and renewal links (`/l/…`, `/o/…`) open in the in-app browser
   from a notification tap and from new cards on the tenant home. Staff see each tenancy's
   signing requests and renewal offers on the tenant screen, and can resend a signing SMS.
   Signing itself stays on the web page.
   `docs/plans/2026-12-15-mobile-catch-up-slice-5-leases.md`.
6. **Host setup.** On a listing: the calendar link (copy), calendars from other sites (status,
   "Sync now", copy each site's link), special date prices and seasons. Promo codes get a
   read-only screen. Setting any of them up stays on the web.
   `docs/plans/2026-12-15-mobile-catch-up-slice-6-host-setup.md`.

Each slice gets its own brief, and Claude reviews each slice before the next is written.

**After the slices.** All six slices were done on 2026-12-15. Before the next iOS release, the
pods' minimum iOS version has to be raised to the app's 15.5, because Xcode 27.2 refuses older
ones. This was found in slice 2.
`docs/plans/2026-12-15-ios-plugin-deployment-target.md`.

## Out of scope

- **Office features:** accounting, API keys and webhooks, gate reports and CSV exports, gate
  and organisation settings, the approvals list for money.
- **Partner offers:** these stay out of the app until the Google Play declarations are done.
- **`hodi_app/`.**

## Owner tasks

- **Publish a new app build** once slice 1 is done (it also carries the Phase 20 slice 4
  fixes), and again after later slices as you see fit.
