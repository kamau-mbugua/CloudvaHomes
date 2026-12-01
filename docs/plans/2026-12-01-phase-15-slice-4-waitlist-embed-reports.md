# Phase 15, slice 4 — Waitlist, the embeddable list, and vacancy reports

One slice only, and the last of Phase 15. Spec: `docs/specs/2026-11-24-roadmap-features-design.md`
§2 Phase 15 (Vacancy listings and applicants), the items "Widget for the agency's own site",
"Waitlist" and "Reports".

Slices 1–3 are done:
- `docs/plans/2026-11-30-phase-15-slice-1-vacancy-listings.md` (vacancies, `/rent`, sharing);
- `docs/plans/2026-12-01-phase-15-slice-2-enquiries-viewings.md` (enquiries, viewings);
- `docs/plans/2026-12-01-phase-15-slice-3-applications.md` (applications, "Make tenant",
  `applicant-purge`).

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - the waitlist: how someone joins and leaves, which vacancies match which entries, who gets
     an SMS and when, and how cost and repeats are capped;
   - the embed: which page is framed, which response headers change for it and for nothing
     else, and how the height resize works safely;
   - the report: how each number is worked out, including after `applicant-purge` has deleted
     the applicants behind it.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
   SMS text is plain GSM-7 (as in slices 2 and 3).
7. **Short-stay hosts must see no change**, including the security headers on their site pages.
   Their existing tests pass unedited.
8. **Personal data rules still hold:**
   - no waitlist name or phone in audit rows, logs or public responses;
   - the report is counts only.

## Why

Most people who ask about a unit don't get it, and staff lose them. A waitlist lets them be
told when a matching home frees up. Agencies with their own website want their homes listed
there without copying them by hand. Managers want to see how long units sit empty and which
channels bring tenants.

## What already exists (use it, don't rebuild)

- **Public site and `/rent`:**
  - `PublicSiteService` (`stays/public/public-site.service.ts`: `listRent`, `getRent`,
    `renderSiteHtml`);
  - `PublicSiteController.getSiteHtml`, which sets `Content-Security-Policy` from `siteCsp(html)`
    (`site-html.ts`, `frame-ancestors 'self'`). `helmet()` (`app.setup.ts`) also sets
    `X-Frame-Options: SAMEORIGIN` on every response;
  - the edge rewrites site hosts to `/api/v1/public/site-html` (`infra/vm/edge/hosts.caddy`);
  - the guest app is `frontend/src/site/` (`GuestSiteApp.tsx`, `RentListPage.tsx`,
    `rentFilters.ts`).
- **Phone codes and rate limits for the public:** `ApplicantsService.verifyPublicEnquiryPhone`
  / `submitPublicEnquiry` (slice 2): `OtpService` `RENTAL_ENQUIRY`, `RateLimitService`, and
  `sendEnquiryCode`.
- **Vacancies:** `VacanciesService.publish` (slice 1, with the unit lock), and the share links
  with `?src=` (slice 2).
- **Applicants:** `ApplicantSource` (`WEBSITE`, `WHATSAPP`, `FACEBOOK`, …), `PUBLIC_SOURCES`,
  and `ApplicantPurgeService` (slice 3, `APPLICANT_RETENTION_MONTHS`).
- **Link tokens:** the slice 3 apply token (`generateApplyToken`, `hashApplyToken`).
- **Reports:** `ReportsController` / `ReportsService` (`reports:view`, JSON or `format=csv`
  through `sendCsv`, e.g. `occupancy`). The web reports page is
  `frontend/src/features/reports/ReportsPage.tsx`.
- **Telling staff and SMS:** `NotificationsService.sendSms({ kind: 'org', … })`.

## What to build

### A. Data (one migration, `20261222090000_waitlist_embed`)

- `ApplicantSource` gets `WAITLIST` and `EMBED`. Both join `PUBLIC_SOURCES`, so the public
  enquiry form accepts them from `?src=waitlist` and `?src=embed`.
- New enum `WaitlistStatus`: `ACTIVE`, `REMOVED`.
- New **`WaitlistEntry`**, org-scoped:
  - `id`, `orgId`, `name` (2–80), `phone` (E.164);
  - criteria, each optional (empty = any): `propertyId?`, `minBedrooms Int?` (0–10),
    `maxRent BigInt?`;
  - `status`, `source` (`ApplicantSource`: `WEBSITE` from the public form, or what staff
    pick), `consentAt`;
  - `expiresAt` (90 days after joining or after the last change);
  - `removeTokenHash @unique` and `removeTokenEnc` (the "stop" link: a hash to find it, an
    encrypted copy to put it in later messages);
  - `lastNotifiedAt?`, `createdById?`, timestamps.
  - Partial unique index: **one `ACTIVE` entry per phone per organisation.**
- New **`WaitlistNotice`**: `id`, `orgId`, `entryId` (cascade), `vacancyId` (cascade),
  `sentAt`. Unique on (`entryId`, `vacancyId`), so an entry is texted at most once per vacancy.
- **`HostSite`** gets `embedOrigins String[]` (default empty, up to 5): the websites allowed to
  show the embedded list.
- **`Vacancy`** gets `purgedCounts Json @default("{}")`. It holds counts carried over from
  applicants that `applicant-purge` deleted (see D).

### B. Waitlist

**Joining from the public site:**

- `POST /public/sites/:slug/waitlist/verify` `{ phone }`: the same code SMS and rate limits as
  the enquiry `verify` (`RENTAL_ENQUIRY`, 5 per phone per 10 minutes, 20 per IP per hour).
- `POST /public/sites/:slug/waitlist`:
  - Body: `{ name, phone, code, propertyId?, minBedrooms?, maxRent?, consent }`.
  - Only for a published landlord or agency site.
  - `propertyId` must belong to the organisation and have at least one vacancy ever published.
    Otherwise it's ignored (= any).
  - Rate limits: 10 per IP per hour, and 3 per phone per organisation per day, checked before
    the code (as for enquiries).
  - `consent: true` is required.
  - If the phone already has an `ACTIVE` entry, update its criteria and push `expiresAt` out
    90 days; otherwise create one.
  - Response: `{ joined: true, expiresAt }`. No ids.
  - Confirmation SMS (type `waitlist_joined`): "{business}: you're on our list. We'll text you
    when a matching home is free, for the next 90 days. To stop: {stop short link}".
  - The stop link is `https://{slug}.{SITE_DOMAIN}/waitlist/stop/{token}`. The token is made
    and hashed like the slice 3 apply token.
  - **One token for the entry's whole life.** It is made when the entry is created and never
    replaced, so the stop link in every message it ever got keeps working.
  - Short-link kind `'waitlist'`, 90 days.
- **Guest site:**
  - on `/rent` and `/` (landlord and agency), a **Get notified** panel ("Can't find what you
    need? We'll text you when a home like this is free") with the current filters prefilled
    as criteria, name, phone, the code step, and a consent tick box ("I agree that {business}
    may text me about homes for rent for the next 90 days.");
  - new route `/waitlist/stop/:token` with one **Stop messages** button that calls
    `POST /public/waitlist/:token/stop`. That sets `REMOVED`, and an unknown or used token
    gets the same "You're off the list" reply.

**Staff** (read with `applicants:view`, change with `applicants:update`, landlord and agency
only, 409 `HOST_ORG_NO_APPLICANTS` for hosts):

- `GET /waitlist?status=&propertyId=`: name, phone, criteria, source, joined, expires and last
  texted, limited to the staff member's properties. Entries with no property are visible to
  everyone in the organisation.
- `POST /waitlist` adds someone who asked in person. Body: `{ name, phone, propertyId?,
  minBedrooms?, maxRent?, source, theyAsked: true }`. `theyAsked` must be `true`. The same
  "one active per phone" rule applies (409 `WAITLIST_EXISTS`). The joined SMS is sent as above.
- `DELETE /waitlist/:id` sets `REMOVED`. No SMS.
- **From an applicant** (drawer): **Add to waitlist** prefills name, phone, the vacancy's
  property, its bedrooms and its rent as `maxRent`.
- Audited `waitlist.join`, `.add`, `.remove`, `.stop` and `.notify`, with ids and counts only.

**Matching and texting:**

- When a vacancy is **published**, the waitlist entries that match it get one SMS each, sent
  after the publish commits.
  - This includes publishing again after an unpublish, but each entry still gets at most one
    SMS per vacancy (`WaitlistNotice`).
  - An entry matches when it is `ACTIVE`, unexpired, and every criterion it has is met:
    - `propertyId` is the vacancy's property;
    - the vacancy's `bedrooms` is at least `minBedrooms` (a vacancy with no bedrooms set only
      matches entries with no `minBedrooms`);
    - the vacancy's rent is at most `maxRent`.
- **Caps:**
  - an entry is texted at most once every 3 days (`lastNotifiedAt`), and a skipped entry isn't
    texted for that vacancy later;
  - at most 300 SMS per publish, oldest entries first.
- SMS (type `waitlist_match`): "{business}: a home you asked about is free. {title}, KES {rent}
  a month. {vacancy short link} To stop: {stop short link}".
  - The vacancy link is the slice 1 URL with `?src=waitlist`, as its own reused short link.
  - The stop link is the entry's own token (decrypted from `removeTokenEnc`), the same one
    as in its joined SMS.
- **Staff choose before publishing:**
  - `GET /vacancies/:id/waitlist-matches` returns `{ count }`;
  - `POST /vacancies/:id/publish` takes `{ notifyWaitlist?: boolean }` (default `true`);
  - the vacancy editor shows "Text the {count} people waiting for a home like this"
    (ticked by default) next to **Publish**.
  - `count` is 0 for a vacancy that has already texted everyone it matches.

**Retention:** `applicant-purge` (slice 3) also deletes waitlist entries that are `REMOVED`,
or past `expiresAt`. They go on the next run, with their notices. It returns `{ applicants,
notices, waitlist }`.

### C. The embeddable list

- **`/embed`** on a landlord or agency site is the `/rent` list without the site header and
  footer:
  - a compact filter row and the vacancy cards;
  - each card opens `https://{slug}.{SITE_DOMAIN}/rent/{id}?src=embed` in a **new tab**;
  - the site's theme;
  - a small "Listed with KodiHQ" line at the bottom.
- **Headers, for `/embed` only** (`getSiteHtml` with `path` `/embed`, landlord and agency sites):
  - `Content-Security-Policy` uses `frame-ancestors` with the site's `embedOrigins`, or
    `'none'` when the list is empty. Everything else in `siteCsp` stays the same;
  - `X-Frame-Options` is removed for this response only.
  - Every other path and every host site keeps `frame-ancestors 'self'` and `X-Frame-Options`
    exactly as today.
  - With no `embedOrigins`, `/embed` shows "This list isn't enabled for other websites yet."
- **Resizing:** the embed page posts `{ type: 'kodihq-embed-height', height }` to
  `window.parent` with `postMessage(…, '*')` whenever its height changes. It posts only that
  number, nothing else.
- **Settings → Public site** (landlord and agency): a **Show your homes on your website** card:
  - add or remove up to 5 website addresses. Each must be `https://` plus a host only (no
    path, no wildcard, no IP), 422 otherwise;
  - the snippet to copy: an `<iframe>` pointing at `/embed` (width 100%, no border, `loading=
    "lazy"`, a starting height), plus a short `<script>` that sets the iframe's height from
    the message. The script only accepts messages whose `event.origin` is the site's own
    origin and whose data has that exact shape.
  - `PATCH /host/site` accepts `embedOrigins` only for non-host sites (422 for hosts, like
    the other host-only fields in slice 1, but the other way round).

### D. Vacancy report

- `GET /reports/vacancies?from=&to=&propertyId=&format=` (`reports:view`, landlord and agency,
  property-scoped).
  - `from` and `to` are dates, defaulting to the last 90 days; at most 366 days apart (422).
- **Per unit** (every unit in scope):
  - `daysVacant` in the period: days with no `ACTIVE` or `NOTICE` tenancy covering the day
    (a tenancy covers from its `startDate` to its `endDate` inclusive, or onwards with no end
    date). Count only from the unit's creation date, and leave out days the unit was
    `INACTIVE` if that is recorded; otherwise count them and say so in Progress;
  - `vacantNow` (yes/no).
- **Per vacancy** (any vacancy open at any time in the period):
  - unit, property, title, status, opened, closed and close reason;
  - `daysOpen` (opened to closed, or to `to`);
  - `daysToLet` (opened to the start of the tenancy, when closed by `TENANCY_STARTED`);
  - the funnel: `enquiries` (applicants), `viewingsBooked` (applicants with at least one
    viewing), `viewingsAttended`, `applied`, `approved` and `converted`.
- **Sources:** applicant counts by `source` across those vacancies.
- **After the purge:** in slice 3's purge transaction, before an applicant is deleted, add its
  contribution to its vacancy's `purgedCounts`:
  - `enquiries` +1;
  - `viewingsBooked` if it had a viewing, `viewingsAttended` if one was `ATTENDED`;
  - `applied` if `appliedAt` is set, `approved` if `approvedAt` is set, `converted` if
    `CONVERTED`;
  - `sources.{source}` +1.

  The report adds `purgedCounts` to the live counts, so the numbers don't drop when people's
  data is deleted. Only counts are kept; nothing about the person.
- **Totals:** units, average `daysVacant`, vacancies, median `daysToLet`, and the funnel and
  sources summed.
- `format=csv` gives two CSVs, one for units and one for vacancies, with
  `?part=units|vacancies` (default `vacancies`), using `sendCsv`.
- Put the day counting, the funnel and the median in pure helpers with tests.
- **Web:** a **Vacancies** tab on the Reports page (landlord and agency, `reports:view`). It has
  the period and property filters, the totals, a sources bar list, the per-vacancy table
  (sortable by days open), the per-unit table (sortable by days vacant), and CSV downloads.

### Not in this slice

- An embeddable script widget or a JSON feed (the iframe page only).
- Waitlist matching on anything other than property, bedrooms and rent.
- Re-texting the waitlist on rent changes of a published vacancy.
- Mobile app changes.
- Any change for short-stay hosts.

## Tests that must exist

**Backend e2e (new `backend/test/waitlist-embed-reports.e2e-spec.ts`):**

1. **Joining:**
   - verify and join with criteria → `ACTIVE` with `expiresAt` 90 days ahead, and a
     `waitlist_joined` SMS containing a stop link;
   - joining again with the same phone updates the same entry;
   - without consent or with a wrong code → 422;
   - the 4th join from a phone to one organisation in a day → 429;
   - a host site → 404.
2. **Stop:**
   - the stop link sets `REMOVED`; using it again, or an unknown token, gives the same reply;
   - the stop link from the joined SMS still works after a match SMS and after the person
     joins again with new criteria.
3. **Matching on publish:**
   - entries for the same property with low enough `minBedrooms` and high enough `maxRent`, or
     with no criteria, get a `waitlist_match` SMS with a `?src=waitlist` link;
   - entries for another property, with too many bedrooms, too low a `maxRent`, `REMOVED` or
     expired get none;
   - unpublish and publish again → no second SMS;
   - `notifyWaitlist: false` → none;
   - `waitlist-matches` gives the right count before, and 0 after.
4. **Caps:** an entry texted yesterday for another vacancy isn't texted, nor later for that
   vacancy. With 301 matching entries (insert them directly) exactly 300 SMS go out.
5. **Staff:**
   - add with `theyAsked` (without it → 422; a second active entry for the phone → 409);
   - list is limited by property scope;
   - remove;
   - add from an applicant;
   - an accountant → 403; a host → 409;
   - no name or phone in audit rows.
6. **Embed headers:**
   - `GET /public/site-html?host={slug}.{domain}&path=/embed` with `embedOrigins
     ['https://agency.example']` has `frame-ancestors https://agency.example` and **no**
     `X-Frame-Options`;
   - with no origins → `frame-ancestors 'none'`;
   - `path=/rent` on the same site, and any path on a host site, still have
     `frame-ancestors 'self'` and `X-Frame-Options`;
   - `embedOrigins` with a path, `http://`, a wildcard or 6 entries → 422; on a host site →
     422.
7. **Report:**
   - a unit vacant for part of the period and let for the rest gives the right `daysVacant`;
   - a vacancy with 3 enquiries, 2 viewings booked (1 attended), 1 applied, 1 approved and
     converted gives that funnel, with `daysToLet` and sources;
   - a caretaker limited to another property doesn't see it;
   - `from`/`to` more than 366 days apart → 422;
   - CSV works for both parts.
8. **Report after the purge:** reject two applicants, run `applicant-purge` 6 months and a day
   later, and the vacancy's funnel and sources in the report are unchanged. `purgedCounts`
   holds counts only.
9. **Waitlist retention:** `applicant-purge` deletes `REMOVED` and expired entries and keeps
   active ones.
10. **Hosts unchanged:** the existing stays and site e2e suites pass without edits.

**Backend unit:**

11. The matching rule (each criterion, missing bedrooms), the 3-day cap, the `embedOrigins`
    check, `daysVacant` (tenancy edges inclusive, open-ended tenancy, unit created mid-period),
    the median, and the funnel with `purgedCounts`.

**Web:**

12. The helpers: the embed snippet (contains the site's `/embed` URL and checks
    `event.origin`), the waitlist form check (consent, phone, criteria), and the report
    formatting (sources share, days).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- People can join a waitlist on the public site, or be added by staff when they ask. They get
  an SMS when a matching home is published, at most once every 3 days and once per home,
  for 90 days, with a stop link in every message. Staff see the count and can untick it
  before publishing. Each message costs the organisation one SMS.
- Agencies can show their homes on their own website by adding its address in Settings →
  Public site and pasting the snippet.
- The vacancy report shows days vacant per unit, days to let, the enquiry → tenant funnel and
  where applicants came from, and stays correct after applicant data is deleted.
- **Legal / Compliance:**
  - The waitlist is marketing by SMS: consent is recorded, there's a stop link in every
    message, and entries are deleted after 90 days or on stop. Confirm the wording and the
    90 days.
  - Confirm that staff adding someone "who asked" is enough consent.

## Progress

### Built (2026-12-01)

- **A. Schema & migration (`20261222090000_waitlist_embed`):**
  - Extended `ApplicantSource` with `WAITLIST` and `EMBED` (added to `PUBLIC_SOURCES` and staff source options so `?src=waitlist` and `?src=embed` flow into applicant attribution).
  - Added `WaitlistStatus` (`ACTIVE`, `REMOVED`), `WaitlistEntry` (with partial unique index `waitlist_entries_one_active_per_phone_org` on `("orgId", "phone") WHERE "status" = 'ACTIVE'`, `removeTokenHash`, and field-encrypted `removeTokenEnc`), and `WaitlistNotice` (`@@unique([entryId, vacancyId])`), both registered in `ORG_SCOPED_MODELS`.
  - Added `HostSite.embedOrigins` (`String[] @default([])`) and `Vacancy.purgedCounts` (`Json @default("{}")`), plus `'waitlist'` short-link kind (`12–16` chars).
- **B. Waitlist (including owner go-ahead change #1 — main-app stop link):**
  - Public `POST /public/sites/:slug/waitlist/verify` (5/10m/phone, 20/1h/IP, `RENTAL_ENQUIRY` OTP, non-`HOST` published sites only) and `POST /public/sites/:slug/waitlist` (10/1h/IP and 3/day/phone+org checked before OTP, `consent: true`, `propertyId` kept only when owned by the org and previously published, upsert active entry pushing `expiresAt` out 90 days while keeping one permanent remove token for the entry's lifetime, GSM-7 `waitlist_joined` SMS, `{ joined: true, expiresAt }` with no IDs).
  - Per owner instruction #1, every stop link (`waitlist_joined` and `waitlist_match`, public or staff) points to `{APP_URL}/waitlist/stop/{token}` (shortened via `ShortLinksService` kind `'waitlist'`, 90 days), mounted only on the main web app (`frontend/src/App.tsx`, not `GuestSiteApp.tsx`). `POST /public/waitlist/:token/stop` checks only `removeTokenHash` (never site or organisation status) and returns the same `"You're off the list."` response for valid, reused, or unknown tokens — verified even after unpublishing the site or changing its slug.
  - Staff `GET /waitlist`, `POST /waitlist` (`theyAsked: true`, `409 WAITLIST_EXISTS`), and `DELETE /waitlist/:id` (property-scoped, `applicants:view` / `applicants:update`, `409 HOST_ORG_NO_APPLICANTS` on hosts, audited with IDs/criteria/counts only and zero waitlist names or phones).
  - Staff web UI: **Waitlist** tab on **Properties → Applicants** (`/app/applicants?status=WAITLIST`) + **Add to waitlist** sheet on the applicant detail drawer prefilling name, phone, property, bedrooms, and rent; **Get notified** panel on `/` and `/rent` with active filters prefilled.
  - Publish matching & caps: `GET /vacancies/:id/waitlist-matches` (`{ count }`) and `POST /vacancies/:id/publish` (`{ notifyWaitlist?: boolean }`, default `true`, with `"Text the {count} people waiting for a home like this"` next to **Publish**). Entries within the 3-day `lastNotifiedAt` cooldown are skipped for SMS and recorded in `WaitlistNotice` so they are never texted later for that vacancy; oldest up to 300 eligible entries receive GSM-7 `waitlist_match` SMS after commit.
  - Retention: `applicant-purge` deletes `REMOVED` and expired (`expiresAt <= now`) waitlist entries (cascading `WaitlistNotice` rows) and returns `{ applicants, notices, waitlist }` (updated the two return-shape assertions in slice 3's `applications.e2e-spec.ts` accordingly).
- **C. Embeddable list (`/embed`) & narrow Caddy edge change (owner instruction #2):**
  - Guest `/embed` route renders `EmbedRentPage` without the site header, footer, or WhatsApp FAB: applies site theme, shows `"This list isn't enabled for other websites yet."` when `embedOrigins` is empty, otherwise shows compact filters + vacancy cards opening `https://{slug}.{SITE_DOMAIN}/rent/{id}?src=embed` in `_blank` (`rel="noopener noreferrer"`), `"Listed with KodiHQ"`, and `ResizeObserver` posting `{ type: 'kodihq-embed-height', height }` only.
  - `PublicSiteController.getSiteHtml` sets `frame-ancestors <embedOrigins | 'none'>` and removes `X-Frame-Options` **only** when `path` is `/embed` on a published `LANDLORD` or `AGENCY` site; all other paths and all `HOST` sites keep `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`.
  - `PATCH /host/site` validates `embedOrigins` (rejected with `422` on `HOST` orgs; max 5; `https://` + DNS host only, no path, wildcard, port, or IP), with the **Show your homes on your website** card and origin-checking `<script>` snippet in **Settings → Public site**.
  - **Edge Caddy change (`infra/vm/edge/hosts.caddy` for review):** `infra/vm/edge/Caddyfile` (`{$APP_HOST}`, `{$API_HOST}`, `{$LANDING_HOST}`, `(security)`, `(api_guard)`) was left completely untouched. In `infra/vm/edge/hosts.caddy` on `*.{$SITE_DOMAIN}` only, `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `-Server`, and `encode zstd gzip` remain at the site-block level for all paths, `header X-Frame-Options "DENY"` remains on `handle /api/*`, `handle @page` (which now excludes `/embed`), and the static asset fallback `handle`, while a dedicated `handle /embed` block rewrites and proxies `/embed` to `/api/v1/public/site-html` without stamping edge `X-Frame-Options "DENY"` (so landlord/agency `/embed` uses `Content-Security-Policy: frame-ancestors`, while `HOST` sites on `/embed` still emit `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'` from Express `helmet()`).
- **D. Vacancy report (`GET /reports/vacancies`):**
  - Computes per-unit `daysVacant` and `vacantNow`, per-vacancy `daysOpen`, `daysToLet`, and live + `purgedCounts` funnel (`enquiries`, `viewingsBooked`, `viewingsAttended`, `applied`, `approved`, `converted`), `sources`, `totals` (including average `daysVacant` and median `daysToLet`), and CSV exports (`?format=csv&part=vacancies|units`).
  - **Note on `Unit` `INACTIVE` history (§D):** `Unit` only stores current `status` (`ACTIVE` | `INACTIVE`) with no historical status-transition log, so days a unit may have been `INACTIVE` in the past are not recorded and are counted in `daysVacant` from `unit.createdAt` onwards.
  - `ApplicantPurgeService` atomically folds each purged applicant's integer funnel and source counts into `Vacancy.purgedCounts` inside its delete transaction (counts only, zero PII), keeping report figures unchanged after retention cleanup.
  - Added the **Vacancies** tab on `/app/reports` (landlord and agency orgs) with date/property filters, totals, source share bars, sortable vacancy and unit tables, and both CSV downloads.

### Checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (`prettier` clean, `tsc` 0 errors, `oxlint` 0 warnings/0 errors across 429 files, **69 unit test suites / 362 tests passed**, **51 e2e suites / 395 tests passed**, including all `stays-*.e2e-spec.ts` suites unedited).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/0 errors across 434 files, **73 test files / 784 tests passed**).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (201 files formatted with 0 changes, `flutter analyze` 0 issues, **330 tests passed**).

### Fixed after review (Claude)

1. **Two texting runs for the same vacancy broke each other.** The match step inserted each
   `WaitlistNotice` and caught the duplicate error inside the transaction. Postgres aborts the
   whole transaction on that error, so the next statement failed ("current transaction is
   aborted") and the run threw. That happened when a vacancy was unpublished and published
   again quickly. The run now locks the vacancy row, re-reads that vacancy's notices under the
   lock, and claims each entry with one conditional update (still `ACTIVE`, unexpired, outside
   its 3 days). Two vacancies published at the same moment can therefore no longer both text
   the same person inside 3 days; the one that loses records a skipped notice. New e2e test 11
   runs both cases concurrently: one SMS each time, and neither run fails. With the old code
   the same test failed with `25P02`.
2. **Publish returned 500 when texting failed afterwards.** The vacancy was already published,
   so a retry found it published and texted no one. Texting after the commit is now logged
   and doesn't fail the publish. Test 11 makes the texting step throw: publish still returns
   200 and the vacancy is `PUBLISHED`. Without the guard it returned 500.
3. **Edge `X-Frame-Options` was no longer deferred.** The `(security)` snippet's header block
   is deferred (it deletes `Server`), so its `DENY` replaced the API's `SAMEORIGIN`. The new
   one-line `header X-Frame-Options "DENY"` in each `handle` was not deferred, so API-served
   pages would have sent both values. Each is now a `header { … defer }` block. Checked with
   `caddy adapt` (stock `caddy:2` image, with the Cloudflare `tls` block left out): `/embed`
   has no edge frame header; `/api/*`, pages and static files get a deferred `DENY`.
4. **Publish toggle wording.** It said "Text the 0 people…" when nobody matched, and "1
   people". It is now hidden when the count is 0, and says "1 person" for one.
5. **Stop page wording.** "Click below if you no longer want SMS messages…" now reads "Tap the
   button if you no longer want text messages when a matching home is free."

Also noted, not changed:

- Texting runs inside the publish request, one SMS at a time, and up to 300 per publish. At
  around 300 ms per send that is over a minute for a large waitlist. It's fine at today's
  sizes; move it to a job if waitlists grow.
- `/embed/` (with a trailing slash) shows the embed page but keeps `frame-ancestors 'self'` and
  the edge `DENY`, so it can't be framed. That is the safe direction; the snippet uses
  `/embed`.
- The slice 3 purge test's two return-shape assertions were updated for the new `waitlist`
  count. The brief asked for that change.

Checks after the fixes: backend (Prettier, `tsc`, lint, 69 unit files with 362 tests, 51 e2e
files with 396 tests), frontend (`tsc -b`, lint, 73 files with 784 tests) and mobile (format,
analyze, 330 tests) all pass.
