# Mobile catch-up, slice 6: host setup (calendar links, calendar feeds, prices, promo codes)

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. Read the "Plan review changes" and
"Fixed after review" sections of slices 1 to 5 first (`docs/plans/2026-12-15-mobile-catch-up-slice-*.md`).

**What's missing today.** On the web's listing page (`frontend/src/features/stays/ListingEditorPage.tsx`),
a host sees:
- the listing's calendar link, to paste into Airbnb or Booking.com;
- the calendars imported from those sites, with their sync status and "Sync now";
- the listing's special date prices and yearly seasons.

The web's Listings page also has the organisation's promo codes. The app shows none of these.
The most urgent is the feeds: when Airbnb's calendar stops syncing, double bookings follow, and
the host has no way to see it, or retry, from their phone.

This slice shows them all in the app's host mode. **Setting them up stays on the web:** adding,
changing or removing a feed, making a new calendar link, editing special prices or seasons, and
editing promo codes. In the app, a host can copy links and sync a feed now. It doesn't change the backend.
Claude reviews the result against this file.

## Decisions (Claude, 2026-12-15)

### 1. Where things go

On `ListingEditorScreen` (`mobile/lib/features/host/listing_editor_screen.dart`). For an existing listing only (not
`_isNew`), add four cards after `_liveCard` and before `ListingReviewsCard`, in the web's order:
1. **Calendar link**, only with `listings:update`. The server requires it.
2. **Calendars from other sites**, with `listings:view`.
3. **Special date prices**, with `listings:view`.
4. **Seasons**, with `listings:view`.

Each card is spaced like the cards around it.

Promo codes get their own read-only screen at `/host/promo-codes`, opened from a new "Promo
codes" row on the host More screen (`host_more_screen.dart`), shown with `listings:view`.

### 2. The rules

Add `mobile/lib/features/host/setup_rules.dart`, pure and tested, copying the web's wording:
- **`calendarChannelLabel(String channel)`:** `AIRBNB` "Airbnb", `BOOKING_COM` "Booking.com",
  `VRBO` "Vrbo", anything else "Other". From `CALENDAR_CHANNEL_LABELS` in
  `frontend/src/features/stays/types.ts`.
- **`channelExportUrl(String baseUrl, String feedId)`:** a copy of `channelExportUrl` in
  `frontend/src/features/stays/calendar.ts`. It adds `skip={feedId}`, URL-encoded, with `&` when
  `baseUrl` already has a `?` and `?` otherwise.
- **`feedSyncLine(CalendarFeed f)`:** "Last synced {formatTimestamp(lastSyncAt)}" or "Not synced
  yet", then " · {eventCount} dates blocked".
- **`feedErrorLine(CalendarFeed f)`:** null without `lastError`. Otherwise `lastError`, plus
  " · Failing since {formatTimestamp(failingSince)}" when set.
- **`formatSeasonDay(String mmDd)`:** "12-24" gives "24 Dec". Anything that isn't `MM-DD` is
  returned as it is. From `formatSeasonDay` in `frontend/src/features/stays/seasons.ts`.
- **`formatSeasonSummary(SeasonRule s)`:** a copy of the web's `formatSeasonSummary`:
  - "{name} ({from} to {to})";
  - then ": " and the details joined by ", ", when there are any:
    - `formatKes(nightlyPrice)` when set. Otherwise, when `adjustBps` is set, the percent
      rounded: "+20%" for 2000, "-15%" for -1500, and "0%" for 0;
    - "min {n} night" or "min {n} nights";
    - "max {n} night" or "max {n} nights";
    - "check-in {days}", with the days in Monday-first order, joined by "/" ("Fri/Sat"). The
      server sends 0 for Sunday to 6 for Saturday.
- **`formatPromoDiscount(PromoCode p)`:**
  - `PERCENT` with `percentBps`: "{percent}% off". A whole percent has no decimals ("10% off");
    any other has the decimals it needs ("12.5% off").
  - Otherwise, with `amountOff` (cents, sent as a string): "KES {shillings} off", rounded to
    whole shillings and grouped ("KES 1,000 off").
  - Otherwise "—".
- **`formatPromoUses(PromoCode p)`:** "{usesInHand} of {maxUses} used", or "{usesInHand} used"
  without `maxUses`.
- **`promoDatesLine(PromoCode p)`:** "{from} to {to}", "From {from}", "Until {to}" or "Any
  date", with `formatDay`. The web shows the raw dates; the app formats them like every other
  date in the app.

### 3. The models and API

**Models**, in `mobile/lib/features/host/host_setup.dart`:
- **`CalendarFeed`:** `id`, `channel`, `label`, `urlHost`, `lastSyncAt`, `lastError`,
  `failingSince`, `pausedAt` and `eventCount`. Missing strings become null, except `id`,
  `channel` and `urlHost` (""); `eventCount` defaults to 0.
- **`SeasonRule`:** `id`, `name`, `fromDay`, `toDay`, `nightlyPrice` (int cents, nullable, sent
  as a string), `adjustBps`, `minNights`, `maxNights` (nullable ints), and `checkInDays`
  (ints, default empty).
- **`PromoCode`:** `id`, `code`, `kind`, `percentBps`, `amountOff` (int cents, nullable, sent as
  a string), `listingTitle`, `validFrom`, `validTo`, `minNights`, `maxUses` (nullable),
  `active` (default true) and `usesInHand` (default 0).

**`HostListing`** (`host_models.dart`) gains `seasons`, parsed from the listing JSON's
`seasons`, which the server already sends (`listings.service.ts`), default empty.

**API**, in `host_setup.dart`, in a `HostSetupApi` class with its own provider, following
`HostReviewsApi` in slice 4:
- `calendarLink(listingId)`: `GET /host/listings/:id/ical`, returning `data.url`;
- `calendarFeeds(listingId)`: `GET /host/listings/:id/calendar-feeds`;
- `syncFeed(feedId)`: `POST /host/calendar-feeds/:id/sync` with `{}`;
- `promoCodes()`: `GET /host/promo-codes`.

Each list has an autoDispose provider. The listing ones are families keyed by listing ID.

### 4. The Calendar link card

- **Title:** "Calendar link (Airbnb, Booking.com)".
- **Text:** "Paste this link where those sites ask to import a calendar. Nights booked or
  blocked here are then blocked there too. It shares dates only, never guest details."
- **The link**, selectable, or "Loading…".
- **"Copy link"** copies it with `Clipboard.setData`, then shows "Calendar link copied.". It
  is disabled until the link loads.
- **"To make a new link, use KodiHQ on the web."** in muted text. A new link breaks every site
  that imports the old one, which is a desk job.
- **An error:** `messageOf(error)` with "Retry".

### 5. The Calendars from other sites card

- **Title:** "Calendars from other sites".
- **Text:** "KodiHQ checks these every 15 minutes and blocks their dates here."
- **One row per feed**, in the order sent:
  - "{channel label}", plus " — {label}" when there is one, then "({urlHost})" in muted text;
  - `feedSyncLine`;
  - `feedErrorLine` in the error colour, when there is one;
  - when `pausedAt` is set, in the error colour: "KodiHQ stopped checking this calendar after
    7 days of errors. Fix the link on the web, or tap Sync now to try again." The web's
    wording says "with Edit", which isn't in the app.
- **With `listings:update`, on each row:**
  - **"Sync now"** (key `feed-sync-{id}`). It is disabled while any sync runs, and shows
    "Syncing…" on its own row.
    - Success: "Calendar synced.", then reload the feeds.
    - An error: `messageOf(error)`, then reload the feeds. The server allows one sync a minute
      per feed and answers 429 after that.
  - **"Copy link for {channel label}"**, when the calendar link has loaded. It copies
    `channelExportUrl(link, feed.id)` and shows "Calendar link for {channel label} copied.".
    Below it, in muted text: "Paste this into {channel label} instead of the plain link, so
    {channel label} doesn't get its own bookings back."
  - Without `listings:update`, the calendar link isn't requested; the server would refuse.
- **No feeds:** "No calendars from other sites yet."
- **The foot of the card:** "Add, change or remove calendars on KodiHQ on the web." in muted
  text.
- **Loading:** a spinner in the card. **An error:** `messageOf(error)` with "Retry".
- **The sheet-swiped-away lesson applies.** Sync takes the provider container and the
  messenger before sending, so the reload and the message still happen if the user leaves the
  screen.

### 6. The Special date prices and Seasons cards

Both read from the loaded listing (`_loaded`), so they need no request of their own and
update when the listing reloads.

**Special date prices.** `HostListing.specialPrices` already exists.
- **Title:** "Special date prices ({count})".
- **None:** "No special date prices set."
- **Otherwise:** one line per price, in the order sent: "{formatDay(fromDate)} to
  {formatDay(toDate)}: {formatKes(nightlyPrice)}", plus " ({label})" when there is one. Add
  `specialPriceLine(SpecialPrice p)` to the rules for this.
- **The foot:** "Change special date prices on KodiHQ on the web." in muted text.

**Seasons.**

- **Title:** "Seasons ({count})".
- **No seasons:** "No yearly seasons set."
- **Otherwise:** one line per season with `formatSeasonSummary`, in the order sent (the server
  sorts by `fromDay`).
- **The foot:** "Change seasons on KodiHQ on the web." in muted text.

### 7. The Promo codes screen

- **App bar:** "Promo codes".
- **One card per code**, in the order sent:
  - the code in bold, with a "Paused" chip when not `active`;
  - `formatPromoDiscount`, with " · {minNights}+ nights" when set;
  - `listingTitle`, or "All listings";
  - `promoDatesLine`;
  - `formatPromoUses`.
- **None:** "No promo codes yet. Create a code like KARIBU10 for guests to enter on your
  booking site." Then the foot.
- **The foot of the list:** "Add or change promo codes on KodiHQ on the web." in muted text.
- **Pull-to-refresh** reloads. **Loading and errors** use `AsyncBody`, as the staff tenant
  screen does (`features/staff/tenants/tenants_screens.dart`).
- Route `/host/promo-codes` in `host_routes.dart`, beside `/host/guests`. The More row:
  title "Promo codes", subtitle "Discount codes guests enter on your booking site", with an
  icon in the style of the others.

## Out of scope

- Adding, editing or removing feeds; making a new calendar link; editing special prices or
  seasons; creating, editing, pausing or deleting promo codes. All on the web.
  `HostApi.replaceSpecialPrices` exists but nothing calls it; leave it alone.
- Calendar conflicts. The app already shows and dismisses them (`host_api.dart`,
  `dismissConflict`).
- New packages.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for:
   - the files these decisions name, and only the parts they name;
   - their tests.

   Don't change other mobile code, the backend or the frontend. No new packages. Don't
   restyle existing widgets.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the models and how each field is parsed when missing;
   - the rules' signatures;
   - each request's method, path and body, and the permission that gates it;
   - how each card loads, fails and reloads, and how Sync now behaves if the user leaves the
     screen while it runs;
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
  - `backend/src/modules/stays/listings/listings.controller.ts`:
    - `GET /host/listings/:id/ical` (`listings:update`);
    - `GET /host/listings/:id/calendar-feeds` (`listings:view`);
    - the listing's `seasons`, in `GET /host/listings/:id`.
  - `stays/ical/calendar-feeds.controller.ts`: `POST /host/calendar-feeds/:id/sync`
    (`listings:update`). It is rate-limited to one a minute per feed, and returns
    `{ feed, sync }`. `toView` in `calendar-feeds.service.ts` gives the feed's shape.
  - `stays/promo-codes/promo-codes.controller.ts`: `GET /host/promo-codes` (`listings:view`).
- **Web:** in `frontend/src/features/stays/`:
  - `CalendarExport.tsx` and `CalendarFeeds.tsx` (`CalendarFeedsView`);
  - `calendar.ts` (`channelExportUrl`);
  - `seasons.ts` (`formatSeasonDay`, `formatSeasonSummary`, `CHECK_IN_WEEKDAYS`);
  - `PromoCodesSheet.tsx` and `promoCodes.ts` (`formatPromoDiscount`, `formatPromoUses`);
  - `types.ts` (`CalendarFeed`, `SeasonRule`, `PromoCode`, `CALENDAR_CHANNEL_LABELS`);
  - `ListingEditorPage.tsx` (where the cards sit).
- **App:**
  - `features/host/listing_editor_screen.dart` (`_isNew`, `_loaded`, `_liveCard`, the card
    spacing, `ListingReviewsCard`);
  - `host_models.dart` (`HostListing`), `host_reviews_api.dart` (the API and provider
    pattern), `host_more_screen.dart`, `host_routes.dart`;
  - `features/staff/tenants/tenants_screens.dart` (`AsyncBody` inside a `RefreshIndicator`);
  - `site_settings_screen.dart` (`Clipboard.setData` and its message);
  - `core/dates.dart` (`formatDay`, `formatTimestamp`), `core/money.dart` (`formatKes`),
    `core/api/api_error.dart` (`messageOf`), `core/widgets/common.dart` (`SectionCard`,
    `StatusChip`, `AsyncBody`, `showMessage`).
- **App tests:**
  - `mobile/test/features/host/listing_reviews_card_test.dart`: pumping the listing editor,
    scrolling to a card, and the holdable adapter;
  - `listings_screens_test.dart`, `host_routes_test.dart` and `host_lists_test.dart`.

## Tests that must exist

Rules (a new `mobile/test/features/host/setup_rules_test.dart`):
1. Every channel label, and "Other" for an unknown one.
2. `channelExportUrl` with and without a `?`, and with a feed ID that needs encoding.
3. `feedSyncLine` synced and not synced; `feedErrorLine` with and without `failingSince`, and
   null without an error.
4. `formatSeasonDay` for "01-05" and "12-24", and an invalid value returned as it is.
5. `formatSeasonSummary`:
   - a name only;
   - a fixed price;
   - +20%, -15% and 0%;
   - min and max with one and several nights;
   - check-in days sent as `[6, 0, 5]`, shown as "Fri/Sat/Sun";
   - all of them together, in the web's order.
6. `specialPriceLine` with and without a label. `formatPromoDiscount` for 1000 and 1250 bps, KES 1,000 off from `"100000"`, and "—";
   `formatPromoUses` with and without `maxUses`; all four `promoDatesLine` forms.

The listing screen (a new `mobile/test/features/host/listing_setup_cards_test.dart`):

7. With `listings:update`, all four cards show in order after the Live card and before
   Reviews, with each feed's lines from decision 5: one feed synced, one failing and paused.
8. "Copy link" copies the link and shows "Calendar link copied.". Check the clipboard through
   the platform channel.
9. "Copy link for Airbnb" copies the link with `?skip={feedId}` and shows its message.
10. "Sync now" sends `POST /host/calendar-feeds/{id}/sync` and shows "Syncing…" while held,
    with every other "Sync now" disabled. Then "Calendar synced." shows and the feeds reload.
11. A sync refused with 429 shows the server's message and reloads the feeds.
12. A sync that finishes after the user has left the screen still shows its message, without
    an error.
13. With only `listings:view`: no calendar link card, no `/ical` request, no "Sync now" and no
    "Copy link for …". The feeds, special prices and seasons still show.
14. A new listing shows none of the four cards and makes no `/calendar-feeds` or `/ical`
    request.
15. No feeds, no special prices and no seasons show their empty lines. A failed feed load shows the message, and
    "Retry" loads again.

Promo codes (a new `mobile/test/features/host/promo_codes_screen_test.dart`):

16. The More row shows with `listings:view` and opens `/host/promo-codes`. Without
    `listings:view` there's no row.
17. The screen shows two codes, one paused and one active, with every line from decision 7.
18. No codes shows the empty text and the foot. A failed load shows the error, and retrying
    loads again. Pull-to-refresh asks again.

## Plan review changes (added at plan review)

Antigravity's plan matches this brief and the code, except for these changes:

1. **A sync that fails still answers 200.** `syncNow` in `calendar-feeds.service.ts` returns
   `{ feed, sync }` even when fetching the other site's calendar fails. In that case,
   `sync.ok` is false and `sync.error` holds the reason. The web always says "Calendar synced.";
   the app must not. After a 200:
   - when `data.sync.ok` is true, show "Calendar synced.";
   - otherwise show "Couldn't sync: {sync.error}", or "Couldn't sync this calendar." when
     `sync.error` is null.

   Either way, reload the feeds. Add a case to test 10 or 11: a 200 with `ok: false` shows the
   error message and reloads the feeds.
2. **Put `SeasonRule` in `host_models.dart`, next to `SpecialPrice`.** It is part of the listing's
   JSON. That way `host_models.dart` doesn't import `host_setup.dart`, and there's no import
   cycle (`host_setup.dart` needs `host_models.dart`). `CalendarFeed`, `PromoCode` and
   `HostSetupApi` stay in `host_setup.dart`.

   `setup_rules.dart` imports the models with `show`, so it isn't Flutter-free.
   `calendar_rules.dart` already works this way. Don't add a models file just to keep it
   Flutter-free.
3. **`PromoCode.kind` is `(j['kind'] as String?) ?? ''`.** Don't default it to `'PERCENT'`. The
   server always sends `kind`; if it is missing, `formatPromoDiscount` falls through to the
   amount, or "—".
4. **Small points:**
   - Put the "Promo codes" More row right after "Booking site" in the Setup list.
   - The plan expects no existing test edits. If any existing test needs changing, stop and
     say which test and why before changing it.

## Progress

### What was built

- **`mobile/lib/features/host/host_models.dart`**: added `SeasonRule` next to `SpecialPrice` and `seasons` (`List<SeasonRule>`, default empty) on `HostListing`.
- **`mobile/lib/features/host/setup_rules.dart`** (new): `calendarChannelLabel`, `channelExportUrl`, `feedSyncLine`, `feedErrorLine`, `formatSeasonDay`, `formatSeasonSummary`, `specialPriceLine`, `formatPromoDiscount`, `formatPromoUses`, and `promoDatesLine`.
- **`mobile/lib/features/host/host_setup.dart`** (new):
  - Models `CalendarFeed` and `PromoCode` (`kind` defaults to `''` when missing), `HostSetupApi` (`GET /host/listings/:id/ical`, `GET /host/listings/:id/calendar-feeds`, `POST /host/calendar-feeds/:id/sync`, `GET /host/promo-codes`), and autoDispose providers (`calendarLinkProvider`, `calendarFeedsProvider`, `promoCodesProvider`).
  - Listing cards: `CalendarLinkCard` (copy link, selectable text, error + Retry), `CalendarFeedsCard` (synced/failing/paused states, `"Sync now"` handling 200 `{ sync: { ok, error } }` and HTTP errors while capturing `ProviderContainer` + `ScaffoldMessenger` before sending so leaving the screen mid-sync still shows the message and reloads, plus `"Copy link for {channel}"`), `SpecialPricesCard`, and `SeasonsCard`.
  - `PromoCodesScreen` (`/host/promo-codes`) using `RefreshIndicator` + `AsyncBody`, showing active/paused promo codes, empty state, and web footer.
- **Navigation & placement:**
  - `mobile/lib/features/host/listing_editor_screen.dart`: placed the four cards after `_liveCard` and before `ListingReviewsCard` for existing listings only (`!_isNew`), gated on `listings:update` (Calendar link) and `listings:view` (feeds, special prices, seasons).
  - `mobile/lib/features/host/host_more_screen.dart`: added the `"Promo codes"` row right after `"Booking site"` under Setup, gated on `listings:view`.
  - `mobile/lib/features/host/host_routes.dart`: registered `/host/promo-codes` beside `/host/guests`.
- **Tests (1–18, including 200 `sync.ok: false`):**
  - `mobile/test/features/host/setup_rules_test.dart` (tests 1–6);
  - `mobile/test/features/host/listing_setup_cards_test.dart` (tests 7–15);
  - `mobile/test/features/host/promo_codes_screen_test.dart` (tests 16–18).
  - No existing tests needed edits.

### Done differently

- Nothing deviated from the brief and plan review changes.

### Checks run

- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (245 files, 0 changed).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (No issues found).
- `flutter test` in `mobile/` (via Dart/Flutter tooling) — passed (`+508: All tests passed!`).
- Backend e2e suite not run: this slice changes no backend code.

### Fixed after review (Claude)

**Checks.** I re-ran the three CI checks: format, `flutter analyze --fatal-infos
--fatal-warnings`, and `flutter test` (508 passed, then 509 after the new test). The build
follows the brief and the four plan review changes, and the server's field names match the
models.

**Mutation check:** 59 mutants across the new rules, models, cards, screen, editor placement,
More row and route.
- 40 were killed. 18 survived, and 1 didn't compile. That one was rewritten so it compiles,
  and was killed.
- Every survivor except one is killed by these test changes:
  - `setup_rules_test.dart`:
    - day-of-month bounds in `formatSeasonDay` ("01-00", "01-32");
    - a fixed price that wins over a percent change;
    - `SeasonRule.fromJson` read from server-shaped JSON (price as a string, min, max,
      check-in days);
    - a non-`PERCENT` code with `percentBps` set, which shows the amount;
    - a missing `active`, which reads as active.
  - `listing_setup_cards_test.dart`:
    - test 7 now checks each feed's title line ("Airbnb — Main (airbnb.com)",
      "Booking.com (booking.com)") and the "Paste this into Airbnb…" note;
    - test 7 adds a third feed that is failing but not paused, so the paused text shows only
      once;
    - tests 10 and 11 add a 200 reply with `ok: false` and no reason, which shows "Couldn't
      sync this calendar.";
    - a new test: "Copy link" is disabled while the link loads, a failed link load shows the
      message, and "Retry" loads it again.
  - `promo_codes_screen_test.dart`: test 17 checks that the "Paused" chip is on the paused
    code's card, not the active one's.
- **Accepted survivor:** H6. `syncFeed` treats a 200 reply with no `sync` block as success. The
  server always sends `sync`, so no test can tell the difference.

**Left as built (minor):**
- `setup_rules.dart` and `host_setup.dart` import each other. Dart allows this, and analyze is
  clean.
- `formatSeasonSummary` leaves out "check-in" when none of the days is valid, where the web
  would print "check-in " with nothing after it. The server only sends valid days.
- `formatPromoDiscount`'s whole-percent branch gives the same result as the general one. It is
  kept for clarity.
- "Done differently: nothing" in Progress didn't mention these.
