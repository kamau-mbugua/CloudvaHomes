# Mobile catch-up, slice 5: lease signing and renewal links in the app

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. Read the "Plan review changes" and
"Fixed after review" sections of slices 1 to 4 first (`docs/plans/2026-12-15-mobile-catch-up-slice-*.md`).

**What's missing today.** Phase 17 lets an organisation send a lease, a renewal or an
addendum for e-signing, and send a renewal offer. The tenant signs or answers on a public web
page reached by a token link: `/l/{token}` for signing and `/o/{token}` for an offer. The app
has three gaps:
- **Notification taps go nowhere.** The server's lease notifications carry
  `actionUrl: '/l/{token}'` or `'/o/{token}'` (`lease-signing.service.ts`,
  `renewal-offers.service.ts`). `mobileRouteForActionUrl` doesn't know them, so a tap does
  nothing, from a push or from the notifications sheet.
- **The tenant home doesn't show them.** On the web, the tenant dashboard shows "You have a
  lease to sign" and "Your lease renewal offer" cards (`frontend/src/features/tenant/TenantDashboard.tsx`).
  The app shows neither, so a tenant who lost the SMS has no way back to the page.
- **Staff can't see where a lease is.** On the web, staff see each signing request and
  renewal offer for a tenancy (`frontend/src/features/tenants/TenancyActions.tsx`,
  `LeaseSigningDialog` and `RenewalOffersDialog`). The app's tenant screen shows nothing.

This slice fills all three. Signing itself stays on the web page: the app opens it in the
in-app browser. It doesn't change the backend. Claude reviews the result against this file.

## Decisions (Claude, 2026-12-15)

### 1. Opening a web page

Add `mobile/lib/core/web_pages.dart`:
- `Future<bool> launchInAppBrowser(Uri uri)`: the launch part of today's `openLink`
  (`core/legal.dart`). Try `LaunchMode.inAppBrowserView`, then
  `LaunchMode.externalApplication`. Return false on failure or an exception; never throw.
- `openWebPageProvider`: a `Provider<Future<bool> Function(Uri)>` that returns
  `launchInAppBrowser`. Everything in this slice opens pages through this provider, so tests
  can override it and record the URL.
- `String webPageUrl(String path)`: `AppConfig.webUrl` with `path` appended.

Change `openLink` in `core/legal.dart` to call `launchInAppBrowser` and keep its "Couldn’t
open {url}" message. Its behaviour must not change.

When `openWebPageProvider` returns false, show "Couldn’t open the page. Try again." where
there's a screen to show it on.

### 2. Notification taps

In `core/notifications/push_service.dart`, add `String? webPathForActionUrl(String? actionUrl)`.
- It returns the trimmed path when it is `/l/{token}` or `/o/{token}`. The token is one or
  more characters with no `/`, `?` or `#`.
- Anything else returns null: `/l/`, `/l`, `/lx/abc`, `/l/abc/def`, `/o/abc?x=1`, null, empty.
- `mobileRouteForActionUrl` stays as it is, and still returns null for these links.

Both tap handlers check `webPathForActionUrl` first:
- **Push** (`lib/app.dart`, `onOpen`): open `webPageUrl(path)` with `openWebPageProvider`
  and return. Don't change the mode or the route. There's no screen to show a failure on,
  so ignore it.
- **Notifications sheet** (`core/widgets/notifications_sheet.dart`): after marking the
  notification read, as today, take the provider's function, close the sheet, then open
  the page. If it fails, show the failure message with the messenger taken before closing.

### 3. The tenant home

Add `mobile/lib/features/tenant/lease_links.dart`, with:
- **Models.**
  - `TenantSigningItem`: `id`, `tenancyId`, `kind` (`LEASE`, `RENEWAL` or `ADDENDUM`),
    `title` (nullable), `unitNumber`, `propertyName`, `expiresAt` (ISO string) and
    `signUrl`.
  - `TenantRenewalOffer`: `id`, `tenancyId`, `status`, `unitNumber`, `propertyName`,
    `currentLeaseEndDate`, `newLeaseEndDate` (both `YYYY-MM-DD`) and `offerUrl`.
  - An item with no `id` or no URL is dropped.
- **API**, on `TenantApi` (`tenant_api.dart`):
  - `signatureRequests(String tenantId)`: `GET /tenant/accounts/:id/signature-requests`;
  - `renewalOffers(String tenantId)`: `GET /tenant/accounts/:id/renewal-offers`.

  The server returns only what's open (`listOpenForTenant` in both services), newest first.
- **The provider** (`leaseLinksProvider`, autoDispose):
  - It takes the homes in scope the way `_extrasProvider` in `tenant_dashboard_screen.dart`
    does: `ACTIVE` or `NOTICE`, and only the chosen home under `OneHome`.
  - It loads both lists for each distinct `tenantId`, in parallel.
  - Under `OneHome`, it keeps only items whose `tenancyId` is that home's.
  - **A failed request counts as an empty list for that account.** The web shows nothing
    when these fail, and the cards aren't worth an error on the home screen.
- **The cards**, at the top of the dashboard's list, before `_Hero`, offers first (as the
  web does). One card per item:
  - **Offer:**
    - title "Your lease renewal offer";
    - "Unit {unitNumber} · {propertyName} · Renew to {formatDay(newLeaseEndDate)} · Reply by {formatDay(currentLeaseEndDate)}";
    - button "Review offer", which opens `offerUrl`.
  - **Signing:**
    - title "You have a lease addendum to sign: {title ?? 'Lease Addendum'}" for an
      `ADDENDUM`, otherwise "You have a lease to sign";
    - "Unit {unitNumber} · {propertyName} · Sign by {formatNairobiDay(expiresAt)}". The web
      cuts the UTC date; the app uses the Nairobi day, which is the correct one;
    - button "Review & sign", which opens `signUrl`.
  - While loading, or with nothing open, show nothing.
- **Reloading.** Pull-to-refresh on the dashboard also invalidates `leaseLinksProvider`.
  Don't reload when the page opens: the in-app browser doesn't say when it closes.

### 4. The staff tenant screen

Add `mobile/lib/features/staff/tenants/lease_status.dart`, with:
- **Models.**
  - `StaffSigningRequest`: `id`, `kind`, `status`, `sentAt`, `viewedAt`, `signedAt`,
    `countersignedAt`, `declinedAt`, `declineReason`, `cancelledAt`, `expiresAt`,
    `sentByName`, `countersignedByName`, `sentTo`, and `signedName` (from
    `signature.typedName`). The dates are ISO strings; all but `id`, `kind`, `status`,
    `sentAt` and `expiresAt` may be null.
  - `StaffRenewalOffer`: `id`, `status`, `sentAt`, `newLeaseEndDate`, `newRent` (cents,
    nullable), `effectivePeriod` (`YYYY-MM`, nullable), `talkRequestedAt`, `talkNote`,
    `declinedAt`, `declineReason`, and `signingStatus` (from `signatureRequest.status`,
    nullable).
- **API**, on `StaffApi` (`staff_api.dart`):
  - `signingRequests(tenancyId)`: `GET /tenancies/:id/signature-requests`;
  - `renewalOffers(tenancyId)`: `GET /tenancies/:id/renewal-offers`;
  - `resendSigning(tenancyId, requestId)`:
    `POST /tenancies/:id/signature-requests/:rid/resend` with `{}`, returning `smsSent`.

  Both lists are newest first. The signing list leaves out addenda.
- **The rules**, in `lease_status.dart`, pure and tested:
  - `signingStatusLabel(status)`: `SENT` "Sent", `VIEWED` "Opened", `SIGNED` "Waiting for
    counter-signature", `COMPLETED` "Signed", `DECLINED` "Declined", `EXPIRED` "Expired",
    `CANCELLED` "Cancelled". Anything else is shown as sent.
  - `signingStatusTone(status)`: `COMPLETED` good, `SIGNED` warn, `SENT` and `VIEWED` info,
    `DECLINED` bad, and the rest neutral.
  - `offerStatusLabel(status)`: `SENT` "Sent", `VIEWED` "Opened", `SIGNING` "Accepted,
    signing", `ACCEPTED` "Accepted", `DECLINED` "Declined", `WITHDRAWN` "Withdrawn",
    `EXPIRED` "Expired". Tones as above: `ACCEPTED` good, `SIGNING` warn, `SENT` and
    `VIEWED` info, `DECLINED` bad, the rest neutral.
  - `signingKindLabel(kind)`: `RENEWAL` "Renewal", anything else "Lease".
  - `offerRentLine(newRent, effectivePeriod)`: "Rent {formatKes(newRent)} from
    {formatPeriod(effectivePeriod)}" when both are set, otherwise "Rent unchanged".
  - `isOpenSigning(status)`: `SENT` or `VIEWED`.

  The web shows the raw status. The app uses words, because a phone has no room to explain
  `VIEWED`.
- **The card** (`LeaseStatusCard(tenancyId:, unitLabel:)`), titled "Lease, {unitLabel}",
  where `unitLabel` is "Unit {unitNumber}, {propertyName}". It loads both lists together.
  - **Signing requests:** one row per request.
    - Top line: "{kind label} · Sent {formatTimestamp(sentAt)}", with the status chip.
    - Then, each only when set:
      - "Sent by {sentByName or 'Staff'} to {sentTo}";
      - "Expires {formatTimestamp(expiresAt)}", only while open;
      - "Opened {formatTimestamp(viewedAt)}";
      - "Signed by {signedName} on {formatTimestamp(signedAt)}";
      - "Counter-signed by {countersignedByName or 'Staff'} on {formatTimestamp(countersignedAt)}";
      - "Declined {formatTimestamp(declinedAt)}", with ` — "{declineReason}"` when there is
        one.
    - Status `SIGNED` with `tenancies:update`: "Counter-sign this lease on the web."
    - With none: "No signing requests sent for this tenancy yet."
  - **Renewal offers:** one row per offer.
    - Top line: "Renewal offer · Sent {formatTimestamp(sentAt)}", with the status chip.
    - Then "New end {formatDay(newLeaseEndDate)} · {offerRentLine}".
    - Then, when set:
      - "Talk requested {formatTimestamp(talkRequestedAt)}", with ` — "{talkNote}"`;
      - "Signing: {signingStatusLabel(signingStatus)}", only while the offer is `SIGNING`;
      - "Declined {formatTimestamp(declinedAt)}", with ` — "{declineReason}"`.
    - With none: "No renewal offers sent for this tenancy yet."
  - **Loading:** a spinner in the card. **An error:** `messageOf(error)` with "Retry".
- **Resend SMS**, on an open signing request with `tenancies:update`.
  - It is disabled while it runs, and shows "Resending…".
  - Success: "Signing link resent by SMS." when `smsSent`, otherwise "Could not send SMS. Try
    again later." Then reload the card.
  - An error: show `messageOf(error)`, then reload the card. The server refuses when the
    request has expired or closed (409), when e-signing is paused, and after three resends in
    an hour (429). The app doesn't check these itself.
- **Where it goes.** On `TenantDetailScreen` (`tenants_screens.dart`), when the user has
  `tenancies:view`, add one `LeaseStatusCard` per entry in `t.units` (the current
  tenancies), below `_Contacts`. That is the "Lease" tab, and the single view for users
  without `payments:view`. A tenant with no current units gets no card.

### 5. What stays on the web

Sending a lease, renewal or addendum; cancelling; counter-signing; withdrawing an offer; the
PDFs; addenda in the staff card.

## Out of scope

- Everything in decision 5.
- SMS short links (`go.{domain}`) opening in the app.
- Opening the signing page inside the app's own screens, or the app signing anything itself.
- Owner mode. Estate owners hold ownership tenancies, which have no leases to sign.
- New routes.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for:
   - the files these decisions name, and only the parts they name;
   - their tests.

   Don't change other mobile code, the backend or the frontend. No new packages. Don't
   restyle existing widgets.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the new models and how each field is parsed when missing;
   - the rules' signatures;
   - each request's method, path and body;
   - how each tap handler checks for a web link, and what it does when opening fails;
   - how the tenant cards and the staff card load, fail and reload;
   - the tests you will add, and the existing tests you will edit and why.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **In `mobile/`, run what CI runs:**
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version. Don't upgrade Flutter or any package.
6. `dart format` on the mobile files you change is fine. Don't run Prettier on frontend files.
7. This slice changes no backend code, so the backend e2e suite isn't needed. Say so in
   Progress.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **API:**
  - `backend/src/modules/portfolio/tenancies/lease-signing.controller.ts`:
    - `GET /tenancies/:id/signature-requests` (`tenancies:view`), served by
      `listForTenancy` in `lease-signing.service.ts`;
    - `POST /tenancies/:id/signature-requests/:rid/resend` (`tenancies:update`), served by
      `resend`.
  - `renewal-offers.controller.ts`: `GET /tenancies/:id/renewal-offers` (`tenancies:view`),
    served by `listForTenancy` in `renewal-offers.service.ts`.
  - `tenant-portal/tenant-portal.controller.ts`: `GET /tenant/accounts/:id/signature-requests`
    and `/renewal-offers`, served by `listOpenForTenant` in each service. Each item carries
    the path (`signPath`, `offerPath`) and the full URL (`signUrl`, `offerUrl`).
  - The notifications that carry `/l/` and `/o/` links: `lease-signing.service.ts` and
    `renewal-offers.service.ts`, search for `actionUrl`.
- **Web:**
  - `frontend/src/features/tenant/TenantDashboard.tsx` (the two tenant cards);
  - `frontend/src/features/tenants/TenancyActions.tsx` (`LeaseSigningDialog`,
    `RenewalOffersDialog`, `StaffRenewalOfferItem`);
  - `frontend/src/App.tsx` (the `/l/:token` and `/o/:token` routes).
- **App:**
  - `core/legal.dart` (`openLink`), `core/config.dart` (`AppConfig.webUrl`);
  - `core/notifications/push_service.dart` (`mobileRouteForActionUrl`), `lib/app.dart`
    (`onOpen`), `core/widgets/notifications_sheet.dart` (the tap);
  - `features/tenant/tenant_dashboard_screen.dart` (`_extrasProvider`, the list, the
    refresh), `tenant_api.dart` (`TenantApi`, `allHomesProvider`, `homeScopeProvider`),
    `home_scope.dart`;
  - `features/staff/tenants/tenants_screens.dart` (`TenantDetailScreen`, `_Contacts`),
    `staff_api.dart` (`StaffApi`), `staff_models.dart` (`Tenant.units`);
  - `core/dates.dart` (`formatDay`, `formatTimestamp`, `formatNairobiDay`, `formatPeriod`),
    `core/money.dart` (`formatKes`), `core/api/api_error.dart` (`messageOf`),
    `core/widgets/common.dart` (`SectionCard`, `StatusChip`, `Tone`, `showMessage`).
- **App tests:**
  - `mobile/test/core/push_routes_test.dart`;
  - `mobile/test/tenant/tenant_dashboard_test.dart` and `tenant_home_test.dart`. Their fakes
    answer unknown paths with 404, which is why a failed lease request must show nothing;
  - `mobile/test/staff/permissions_test.dart` (pumps `TenantDetailScreen`) and
    `mobile/test/staff/helpers.dart` (`FakeAdapter`, `Reply`).

## Tests that must exist

Rules (`mobile/test/core/push_routes_test.dart`, and a new
`mobile/test/staff/lease_status_test.dart`):
1. `webPathForActionUrl` returns the path for `/l/abc` and `/o/abc`, and for ` /l/abc `
   trimmed. It returns null for every rejected example in decision 2.
   `mobileRouteForActionUrl('/l/abc')` is still null.
2. Each status label and tone, each kind label, both rent lines, and the
   unknown-status fallbacks.

Notification taps (a new `mobile/test/core/web_links_test.dart`):

3. Tapping a notification whose `actionUrl` is `/o/abc` in the sheet marks it read, closes
   the sheet, and opens `webPageUrl('/o/abc')` through the overridden provider. The route
   doesn't change.
4. When the provider returns false, the sheet's tap shows "Couldn’t open the page. Try
   again."

Tenant home (a new `mobile/test/tenant/lease_links_test.dart`):

5. With one open signing request and one open offer, both cards show with their exact
   wording, offer first, above the hero.
6. "Review & sign" opens `signUrl`, and "Review offer" opens `offerUrl`, exactly as sent.
7. An `ADDENDUM` with a title shows "You have a lease addendum to sign: {title}", and one
   without a title shows "Lease Addendum".
8. "Sign by" shows the Nairobi day. Use an `expiresAt` of `2026-12-20T22:30:00.000Z`, which
   is 21 Dec in Nairobi.
9. With two homes and `OneHome` on the second, only the second home's items show, and both
   accounts are asked once each.
10. When one account's requests fail (500), the other account's cards still show and no
    error shows.
11. Pull-to-refresh asks for both lists again.

Staff (in `lease_status_test.dart`):

12. A tenant with one current unit and `tenancies:view` shows "Lease, Unit {n}, {property}"
    with a request row and an offer row, each with every line from decision 4, on the Lease
    tab.
13. Without `tenancies:view`, there is no card, and neither list is requested.
14. "Resend SMS" shows only on `SENT` or `VIEWED` with `tenancies:update`. Not on `SIGNED`,
    and not without `tenancies:update`.
15. Resend sends `POST …/resend`, shows "Resending…" while held, then "Signing link resent by
    SMS." and reloads the card. With `smsSent: false` it shows "Could not send SMS. Try again
    later."
16. A resend refused with 429 shows the server's message and reloads the card.
17. A `SIGNED` request with `tenancies:update` shows "Counter-sign this lease on the web.",
    and without it doesn't.
18. Empty lists show both "No … yet." lines. A failed load shows the message, and "Retry"
    loads again.

## Plan review changes (added at plan review)

The plan matches the brief. Build it with these changes:

1. **Test 9 was wrong; replace it.** The provider asks only the accounts in scope, as
   decision 3 says (Antigravity's option a). Test 9 becomes two tests:
   - **9a.** Two homes on the same account, with `OneHome` on the second. Only the second
     home's items show, because the provider filters by `tenancyId`. That account is asked
     once for each list.
   - **9b.** Two homes on two accounts, with `AllHomes`. Both accounts' items show, and each
     account is asked once for each list.
2. **Pull-to-refresh on the staff tenant screen also reloads each lease card.** The plan
   adds this, and it's right: without it, pulling down leaves the card stale. Test it: in
   test 12, pull down and check both lists are asked for again.
3. **Test 11 counts exactly.** After pull-to-refresh, each list is asked for exactly once
   more, not at least once. The provider depends on `allHomesProvider` and is also
   invalidated, so it must not load twice.

## Progress

### What was built

- **`mobile/lib/core/web_pages.dart`** (new) & **`mobile/lib/core/legal.dart`**:
  - Added `launchInAppBrowser(Uri)` (tries `LaunchMode.inAppBrowserView`, falls back to `LaunchMode.externalApplication`, returns `false` on failure/exception), `openWebPageProvider`, and `webPageUrl(String)`.
  - Updated `openLink` in `legal.dart` to call `launchInAppBrowser` while keeping its `'Couldn’t open $url'` message unchanged.
- **Notification tap handlers:**
  - `mobile/lib/core/notifications/push_service.dart`: added `webPathForActionUrl(String?)` matching `/l/{token}` and `/o/{token}` (trimmed, no `/`, `?`, or `#`); left `mobileRouteForActionUrl` unchanged.
  - `mobile/lib/app.dart`: `onOpen` checks `webPathForActionUrl` first, opens `webPageUrl(path)` through `openWebPageProvider`, and returns without changing mode or route.
  - `mobile/lib/core/widgets/notifications_sheet.dart`: `_handleTap` checks `webPathForActionUrl` after marking read, captures `openWebPageProvider` and `ScaffoldMessenger` before popping, closes the sheet, opens the page, and shows `'Couldn’t open the page. Try again.'` on failure.
- **Tenant home (`mobile/lib/features/tenant/lease_links.dart`, `tenant_api.dart`, `tenant_dashboard_screen.dart`):**
  - Added `TenantSigningItem` and `TenantRenewalOffer` (dropping items missing `id` or URL), `TenantApi.signatureRequests` and `TenantApi.renewalOffers`, and autoDispose `leaseLinksProvider` querying only in-scope `ACTIVE`/`NOTICE` accounts (treating per-account failures as empty lists and filtering by `tenancyId` under `OneHome`).
  - Added `TenantRenewalOfferCard` and `TenantSigningCard` at the top of `TenantDashboardScreen` before `_Hero` (offers first, Nairobi day for `Sign by`, addendum title fallback to `'Lease Addendum'`), and wired pull-to-refresh to invalidate `leaseLinksProvider` (verified to query each list exactly once more).
- **Staff tenant screen (`mobile/lib/features/staff/tenants/lease_status.dart`, `staff_api.dart`, `tenants_screens.dart`):**
  - Added `StaffSigningRequest`, `StaffRenewalOffer`, pure status/kind/rent rules (`signingStatusLabel`, `signingStatusTone`, `offerStatusLabel`, `offerStatusTone`, `signingKindLabel`, `offerRentLine`, `isOpenSigning`), `StaffApi.signingRequests`/`renewalOffers`/`resendSigning`, `leaseStatusProvider`, and `LeaseStatusCard` with Resend SMS (`Resending…`, success/failure/error SnackBars, reload).
  - Placed one `LeaseStatusCard` per entry in `t.units` below `_Contacts` on `TenantDetailScreen` when `tenancies:view` is granted (both on the Lease tab and the no-payments view), and invalidated each unit's `leaseStatusProvider` on pull-to-refresh.
- **Tests (1–18, including plan review changes 9a, 9b, exact pull-to-refresh counts in 11, and staff pull-to-refresh in 12):**
  - `mobile/test/core/push_routes_test.dart` (test 1), `mobile/test/core/web_links_test.dart` (tests 3–4), `mobile/test/tenant/lease_links_test.dart` (tests 5–11), `mobile/test/staff/lease_status_test.dart` (tests 2, 12–18). No other existing tests needed edits.

### Done differently

- In `_LeaseStatusCardState._resend`, called `messenger?..hideCurrentSnackBar()..showSnackBar(...)` so rapid consecutive Resend taps replace any prior SnackBar immediately.

### Checks run

- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (240 files, 0 changed).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (No issues found).
- `flutter test` in `mobile/` (via Dart/Flutter tooling) — passed (`+487: All tests passed!`).
- Backend e2e suite not run: this slice changes no backend code.

### Fixed after review (Claude)

Reviewed against the brief and the three plan review changes, which are all in. Each request
matches the server's paths and permissions. Lease links open through `openWebPageProvider`,
and the resend button takes the container and the messenger before sending. No code changes
were needed.

- **Mutation testing.** 74 mutants across the link check, both tap handlers, the web-page
  helper, the tenant cards and their provider, the staff card, its rules and models, and both
  APIs. 59 were caught at first, and 11 of the 15 survivors are now caught. Four are accepted:
  - **A1:** the push tap's web-link branch in `app.dart`. Push handling only runs with
    Firebase configured, so no test reaches it. Its logic is the same as the notifications
    sheet's, which is tested.
  - **W2:** `launchInAppBrowser` itself, which calls the platform. It behaves as `openLink`
    did before.
  - **T1:** invalidating `leaseLinksProvider` on refresh. The provider already depends on
    `allHomesProvider`, which is invalidated too, so this changes nothing.
  - **M1:** `null ?? x`, which is the same code.
- **`web_links_test.dart`:** test 3 compared the opened URL with `webPageUrl('/o/abc')`, so
  it couldn't catch a broken `webPageUrl`. It now compares with the actual URL.
- **`lease_links_test.dart`:** a new test checks four things:
  - an ended home's account isn't asked;
  - two homes on one account ask that account once;
  - under `OneHome`, other accounts aren't asked;
  - items with no ID or link are dropped, and a card whose page fails to open says so.
- **`lease_status_test.dart`:**
  - a blank rent period gives "Rent unchanged";
  - a new test: a closed request has no "Expires" line, a sender with no name shows as
    "Staff", and a finished offer has no "Signing:" line.
- **The mutation harness was wrong in slices 3a, 3b and 4.** A replacement containing a line
  break was inserted as a literal `\n`, so the mutant didn't compile and was counted as
  caught. With the harness fixed, 16 such mutants were rerun:
  - 11 are caught;
  - A11 (3a) is equivalent, because the note sheet trims before the API sees the text;
  - 4 had survived, and now have tests:
    - `work_order_rules_test.dart`: a quote waiting for the landlord offers no action, even
      to an approver;
    - `work_order_screens_test.dart`: cancelling "Approve quote?" sends nothing, and
      verifying reloads the order;
    - `review_rules_test.dart`: an unknown report reason is shown as sent.

  The harness now also reports a mutant that doesn't compile as BROKEN, not caught.
- **Checks:** `dart format`, `flutter analyze --fatal-infos --fatal-warnings` and
  `flutter test` (492) pass. `offline_inspection_test.dart` failed once in a full run and
  passed alone and in the next full run. It waits on real time, so it can fail under load;
  slice 5 doesn't touch it.
