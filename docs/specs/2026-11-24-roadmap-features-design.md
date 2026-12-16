# Roadmap features — design

Date: 2026-11-24 · Status: draft, for the owner's review · Revised 2026-11-24 after a check
against the code (corrections marked *Revised*).

## 0. What this covers

The owner picked these items from the competitor comparison (2026-11-24). Each one becomes a
phase with its own plan in `docs/plans/` before it is built. Numbers in brackets are the
numbers in the comparison list.

| Phase | Feature | Priority |
|---|---|---|
| 14 | Notice to vacate and move-out, with the deposit refund [3] | 1 |
| 15 | Vacancy listings and applicants [4] | 1 |
| 16 | Service charges for apartments and estates [5] | 1 |
| 17 | E-signed leases and renewals [6] | 2 |
| 18 | Vendors and work orders [8] | 2 |
| 19 | Caretaker mobile app, with meter OCR [9] | 2 |
| 20 | iCal sync with Airbnb and Booking.com [11] | 3 |
| 21 | Pricing rules for stays [12] | 3 |
| 22 | Guest self check-in and reviews [13] | 3 |
| 23 | Partner financial products [15] | 4 |
| 24 | Accounting export (QuickBooks, Xero, general ledger) [16] | 4 |
| 25 | Public API and webhooks [17] | 4 |
| 26 | Two-factor sign-in and approvals for money [18] | 4 |
| 27 | Visitors and gate passes [19] | 4 |

Items not picked are listed in §15, to be planned in due time.

### Quick wins (first slices, built before the full phases)

Ten small pieces that reuse what exists. Each is ticked when built and tested.

- [x] 1. Tenant gives notice in the portal, with the organisation's notice period and rent in
  lieu of short notice (phase 14). *Done 2026-11-24.*
- [x] 2. Dashboard: move-outs this week, deposit refunds due (phase 14). *Done 2026-11-24:*
  `MOVE_OUTS_THIS_WEEK` (0–7 days, `NOTICE_ENDING` now 8–14) and `DEPOSIT_REFUNDS_PENDING`
  (ended, deposit still held, with the amount), each linking to a tenancy-list filter.
- [x] 3. Calendar export (iCal) per listing for Airbnb and Booking.com (phase 20, export half).
  *Done 2026-11-24:* `Listing.icalToken`, `GET /public/ical/<id>/<token>.ics` (held, requested,
  confirmed and checked-in stays and blocks; dates only), and a copy / new-link box on the
  listing page (web).
- [x] 4. Monthly (28+ night) discount and extra-guest fee (phase 21). *Done 2026-11-24:*
  `Listing.monthlyDiscountBps` (replaces the weekly discount from 28 nights),
  `extraGuestFee` per extra guest per night above `guestsIncluded`; used by every quote (host,
  public site) and kept in each booking's frozen `lines`; fields on the web listing editor.
- [x] 5. Guest register export (phase 22). *Done 2026-11-24:* `GET /host/reports/guest-register`
  (CSV, stays checking in within the dates; ID numbers masked, or full for people who can edit
  guests; every export audited) and a "Guest register" button on the web host reports page.
- [x] 6. Payment history certificate for tenants (phase 23, the part with no partner).
  *Done 2026-11-24:* `PaymentCertificate` (figures frozen at issue, one per tenant, period and
  day), `GET /tenant/accounts/:id/payment-certificate/pdf`, public check at
  `GET /public/certificates/:code` and the web page `/verify/<code>`; on the tenant's
  Documents page (web) and as a document tile (app). No partner, so no Play changes.
- [x] 7. "My devices" page and new-device sign-in alerts (phase 26). *Done 2026-11-24:*
  `GET /me/sessions`, `DELETE /me/sessions/:id`; a Devices tab on the web account page (and on
  the tenant profile), "Your devices" in the app's account menu; a sign-in from a device the
  account hasn't used in 180 days sends an email (SMS if no email) and an in-app notice, never
  on the first sign-in. `/account` now opens the person's own account page.
- [x] 8. Two-factor for organisations' staff (phase 26). *Done 2026-11-24:*
  `Organization.staffTwoFactor` (off / staff who handle money / all staff; changing it needs a
  step-up code), set under Settings → Organisation → Details. After a password sign-in the
  existing second-code challenge (`ADMIN_2FA`, SMS first) applies to those staff; code-only
  sign-in is already a second factor. Authenticator apps (TOTP) remain for the full phase.
- [x] 9. House manual and door code on the guest page (phase 22). *Done 2026-11-24:*
  `Listing.houseManual` and `Listing.accessCodeEnc` (encrypted; the host sees it on request,
  audited). The guest page shows the manual once confirmed and the code only from check-in
  day to check-out day with nothing owed, else a note saying when. Edited on the web listing
  editor.
- [x] 10. Vendor list and assigning maintenance jobs (phase 18, first step). *Done 2026-11-24:*
  `Vendor` (name, phone, trades, archive), `/vendors`, `POST /maintenance-requests/:id/assign`
  (texts the vendor from the organisation's SMS units, with the organisation's number, not the
  tenant's), response times by priority (urgent 1 day, high 3, medium 7, low 14) with a "Late
  only" filter and `WORK_ORDERS_OVERDUE` on the dashboard; Properties → Vendors on the web.

### Rules that apply to every phase

These come from the platform design (`2026-10-27-hodi-platform-design.md`) and apply to every phase:

- Money is in integer minor units (`BigInt`). Dates without a time are `@db.Date`, Africa/Nairobi.
- Every row has an `orgId` and is org-scoped. Every route has a permission check. Every create,
  update or delete that touches money, people or access is written to `AuditLog`.
- Personal data (ID numbers, bank details, signatures, guest IDs) is field-encrypted like
  `Tenant.idNumberEnc`. Files go through `Upload` with a new `UploadPurpose`, are stored
  privately and are served with signed URLs.
- Notifications go through `NotificationsService` (SMS, email, push, in-app) using the
  existing templates and the organisation's SMS route.
- Anything that moves money reuses the ledger (`Payment`, `DepositTransaction`,
  `LandlordLedgerEntry`, `Payout`) and never writes balances directly.
- Each phase adds `ActionKind`s to the dashboard's "Needs attention" list where it makes
  sense (`backend/src/modules/reports/report-math.ts`).
- *Revised.* Anything customers or partners see is named **KodiHQ**, not Hodi or KodiHub:
  headers, event names, docs and messages. This matters most for the public API (phase 25),
  where names can't change once partners build on them.
- *Revised.* When the server fetches or calls a URL a customer typed in (iCal feeds in
  phase 20, webhooks and bank callbacks in phase 25), it guards against server-side request
  forgery: HTTPS only; no private, loopback, link-local or metadata addresses, checked after
  DNS resolution and again on every redirect; a short timeout and a size limit; and no
  credentials or internal headers sent.

---

## 1. Phase 14 — Notice to vacate and move-out [3]

### Why
Today staff can put a tenancy into `NOTICE` (`endDate`, `noticeGivenAt`), record a `MOVE_OUT`
inspection and record a `REFUNDED` deposit transaction, but these are separate screens and
nothing connects them. Competitors run move-out as one guided flow, and the "notice ending"
item on the dashboard should lead somewhere.

### Flow
1. **Notice.** The tenant gives notice in the portal (`/me` → "I'm moving out": move-out
   date, reason, forwarding phone or M-Pesa number), or staff record it. Rules:
   - The minimum notice comes from a new `Organization.noticeDays` setting (default 30), which
     each tenancy can override with `noticeDays`.
   - *Revised.* **Short notice is allowed but paid for:** if the move-out date is sooner than
     the notice period allows, the tenant is billed rent up to the end of the notice period
     ("rent in lieu of notice") unless staff waive it, with a reason that is audited. The
     tenant sees the amount before confirming.
   - The tenancy moves to `NOTICE`. The landlord, the agency staff and the caretaker are told.
   - Staff can withdraw the notice; the tenancy goes back to `ACTIVE`.
2. **Final billing.** The next invoice run pro-rates rent up to `endDate` (the existing
   pro-rating rule) and bills a final meter reading. The caretaker is asked for that reading
   on move-out day.
3. **Exit inspection.** The existing `MOVE_OUT` inspection gets each item compared with the
   `MOVE_IN` one ("was good, now damaged"), with photos. The tenant acknowledges it in the
   portal (`tenantAcknowledgedAt` already exists).
4. **Deposit settlement.** A new `DepositSettlement` per tenancy:
   - Starts from `depositHeld`, minus deductions (damage lines from the inspection, unpaid
     invoices, cleaning and similar fees, each with a reason and an optional photo), giving
     `refundDue`. When the deductions exceed the deposit, the remainder stays as the
     tenant's balance.
   - Status: `DRAFT → SENT_TO_TENANT → AGREED | DISPUTED → APPROVED → PAID`. The tenant can
     agree or dispute in the portal; a dispute stays open until staff resolve it.
   - On approval: unpaid invoices are paid with `APPLIED` deposit transactions, deductions
     are booked as income (and posted to the landlord ledger for agencies), and the refund
     goes out as a `REFUNDED` transaction.
   - The refund is paid through the existing payout rails (M-Pesa B2C or bank) or marked as
     paid manually. The person who approves cannot also release the payout when the
     approval rules in §13 are on.
5. **Close.** The tenancy moves to `ENDED`, the unit becomes vacant (and, with phase 15,
   can be listed straight away), and the tenant gets a final statement PDF. Their portal
   access stays read-only for 12 months *(my call)*.

### Progress (2026-11-25)
- [x] `Organization.noticeDays` (default 30), set in Settings → Organisation → Billing.
- [x] A tenancy can have its own notice period (`Tenancy.noticeDays`), through the API.
- [x] A screen to set a tenancy's own notice period (web tenancy actions).
- [x] Tenants give notice in the portal (web dashboard, app profile), with a preview of the
  notice period and any rent in lieu; reason and forwarding phone kept.
- [x] Staff can still record notice (`noticeSource` STAFF) and withdraw it (back to `ACTIVE`).
- [x] Staff get an in-app and push notice when a tenant gives notice.
- [x] The landlord is told (agencies): in-app/push on the owner portal and by email, not SMS.
- [x] Short notice: rent in lieu billed up to `noticeEndsOn`, even after move-out (rent only).
- [x] Staff can waive short-notice rent (audited).
- [x] Tenancy list shows who gave notice, the short-notice end and the forwarding number, with
  a "Moving out" filter.
- [x] Dashboard: `MOVE_OUTS_THIS_WEEK` and `DEPOSIT_REFUNDS_PENDING`.
- [x] Final billing: a final bill for the move-out meter reading (taken up to 7 days after
  move-out, or until the next tenant moves in); a new tenancy never bills readings taken on or
  before its start day. The caretaker is asked on move-out day.
- [x] Exit inspection compared with the move-in one (app, web and PDF), with photos; the tenant
  acknowledges it in the portal or signs it on the caretaker's phone.
- [x] Deposit settlement statement (`DepositSettlement`, `DepositDeduction`): deductions with
  reasons and inspection photos, the tenant agrees or disputes in the portal (slice 1).
- [x] Approval and booking: move-out charges invoiced, the deposit applied to the named invoices
  (landlord ledger for agencies), the refund recorded by hand. Optional second approver per
  organisation (slice 2).
- [x] Refund payout through M-Pesa B2C, with the landlord-payout protections; refunds only to a
  number the tenant gave. Bank refunds stay recorded by hand (slice 3).
- [x] Move-out statement PDF for staff and the tenant (slice 3).
- [x] Portal read-only for 12 months after move-out, then archived unless money is owed.

*Decision (owner, 2026-11-30):* whether a deposit refund needs a second approver is an
**organisation setting**, not a fixed rule. It comes before phase 26's general approval rules, and
should fold into them later. Built in slice 2 (`2026-11-30-phase-14-slice-2-deposit-approval.md`).
Slice 1 (the statement, and the tenant agrees or disputes):
`2026-11-29-phase-14-slice-1-deposit-settlement.md`.

### Data
- `Tenancy`: add `noticeSource` (TENANT/STAFF), `forwardingPhone`, `noticeDays?`.
- New `DepositSettlement` (tenancyId unique, status, refundDue, approvedById/At, payoutId?)
  and `DepositDeduction` (settlementId, reason, amount, inspectionItemKey?, photoUploadId?).
- New `ActionKind`s: `MOVE_OUTS_THIS_WEEK`, `DEPOSIT_REFUNDS_PENDING`.

### Out of scope
Small-claims or Rent Restriction Tribunal paperwork, and interest on deposits.

---

## 2. Phase 15 — Vacancy listings and applicants [4]

### Why
Vacant units are lost money. The short-stays engine already publishes listings on a public
site per organisation (`HostSite`, `Listing`, `ListingPhoto`). Long-term vacancies can reuse
it.

### Scope
- **Vacancy listing.** A vacant unit, or one in `NOTICE` with an available-from date, gets a
  `Vacancy` with its title, description, photos (reusing `ListingPhoto` uploads), rent,
  deposit, move-in charges (read from `MoveInCharge`), features and location. Publishing puts
  it on the organisation's public site under `/rent`, sharing the same subdomain, theme and
  legal pages as the stays site. It closes on its own when a tenancy starts.
- **Sharing.** A short link (`ShortLink`) and a WhatsApp/Facebook share text. A list of all
  open vacancies is available as a widget or page for the agency's own website.
- **Enquiries and viewings.** A public form asks for name, phone, move-in date and a message.
  Viewings are booked into slots the organisation sets per property, and the caretaker gets
  an SMS or push. Phones are confirmed by OTP to cut spam, with rate limits from
  `RateLimitBucket`.
- **Applicants.** An `Applicant` pipeline: `ENQUIRY → VIEWING → APPLIED → APPROVED → CONVERTED
  | REJECTED | WITHDRAWN`. The application asks for ID number, employer or business, income
  range, current landlord, and attachments (ID and payslip as uploads). Screening checks
  such as IPRS and CRB are deferred (§15); the record keeps space for them.
- **Waitlist.** An applicant can ask to be told when a unit of a given type, property or
  price range frees up. When one does, the waitlist gets an SMS.
- **Convert.** "Make tenant" creates the `Tenant` and `Tenancy` with the details filled in.
  The move-in invoice goes out, and with phase 17 so does the lease for signing.

### Data
`Vacancy`, `ViewingSlot`, `Viewing`, `Applicant`, `ApplicantNote`, `WaitlistEntry`, plus new
`UploadPurpose` values `APPLICANT_DOCUMENT` and `VACANCY_PHOTO`. Applicant personal data is
deleted 6 months after rejection or withdrawal *(my call; Legal to confirm)*.

### Reports
Days vacant per unit, enquiries → viewings → tenants per vacancy, and where applicants came
from.

### Progress (2026-11-25)
- [x] Vacancy listings on the public site (`/rent`), for landlord and agency organisations
      (slice 1: `docs/plans/2026-11-30-phase-15-slice-1-vacancy-listings.md`).
- [x] Sharing: short link and share text (slice 1).
- [x] Widget for the agency's own site (slice 4: `/embed` with an allowed-sites list and a copy-paste snippet).
- [x] Enquiries and viewings, with OTP and rate limits (slice 2:
      `docs/plans/2026-12-01-phase-15-slice-2-enquiries-viewings.md`).
- [x] Applicant pipeline: enquiry and viewing stages, notes, reject and withdraw (slice 2).
- [x] Application form, documents and approval (slice 3:
      `docs/plans/2026-12-01-phase-15-slice-3-applications.md`).
- [x] Waitlist (slice 4: phone-verified sign-up, texts on publish at most once every 3 days, stop link, 90 days; Legal to confirm consent wording and period).
- [x] "Make tenant" conversion (slice 3).
- [x] Applicant data deleted 6 months after a decision, or after the tenancy ends (slice 3;
      Legal to confirm the period).
- [x] Reports (slice 4: vacancy report with days vacant, days to let, funnel and sources, kept after the purge).

---

## 3. Phase 16 — Service charges for apartments and estates [5]

### Why
Management companies, residents' associations and developers bill **owners** (not tenants)
for service charges, a sinking fund and shared utilities, and spend from these pools.
Nyumba Zetu and Pango sell this. KodiHQ has the billing engine but only the landlord–tenant
model.

### Model
- **Estate mode** on a property. *Revised:* a new field `Property.mode` (`RENTAL` default,
  `ESTATE`, `SECTIONAL`), not `Property.use`, which already means residential or commercial
  (an estate can be either). It's a mode per property, not a new organisation kind, because
  agencies often manage rentals and estates side by side. Its
  units have **unit owners** (`UnitOwner`: a person or company with a phone, email and share
  or participation quota, using the `Landlord` shape) and may have a tenant too.
- **Who pays.** Each charge type on an estate is billed to the owner, the occupant, or
  "occupant, falling back to the owner" (`ChargeType.billTo`).
- **Funds.** Each `Fund` is a pool per property: operating, sinking or reserve, or a special
  levy. Every service-charge invoice line goes to a fund. Expenses are paid from a fund, and
  fund balances come from the ledger.
- **Budgets and apportionment.** There is a yearly budget per fund. The service charge is
  apportioned by quota, floor area, equal share or a fixed amount per unit type. Changing the
  budget recalculates the monthly or quarterly charge from the next period.
- **Special levies.** A one-off charge on all units (for example "Lift repair 2027"), with
  optional instalments.
- **Owner portal.** The existing owner portal gains a statement per unit, a fund statement
  (income, expenses and balance per fund) and the documents shared with all owners (AGM
  minutes, audited accounts).
- **Arrears.** Arrears use the same reminders and late fees. A new "restrict amenities" flag
  is for phase 27's gate (for example, no visitor passes for units over N days in arrears),
  and it is off by default.

### Data
`UnitOwner`, `Fund`, `FundBudget`, `FundLedgerEntry`, `ChargeType.billTo`, `ChargeType.fundId`,
`Expense.fundId` and `Property.mode`.

*Revised — billing owners is the hard part of this phase.* `Invoice.tenancyId`,
`Invoice.tenantId` and `Payment.tenantId` are required today, and about 19 backend modules rely
on that: statements, reminders, late fees, payment allocation, M-Pesa matching by account code
and the tenant portal. Two ways to bill an owner:

1. **A billing account per unit owner (preferred).** Each `UnitOwner` gets a tenant-like billing
   record and a standing "ownership" tenancy on the unit, flagged so it isn't counted as an
   occupancy, a let unit or a tenant. Statements, reminders, late fees, M-Pesa account codes and
   allocation work unchanged.
2. **A general payer.** Make those columns optional and add `billToOwnerId` everywhere they're
   read. This is cleaner in the long run but touches every module above.

The phase 16 plan decides between them, starting with a spike on option 1.

### Out of scope
Voting and AGM tools, and the legal registration of the management company.

### Progress (2026-11-25)
- [x] Spike on billing owners, then the plan (2026-12-01: option 1 with `Tenancy.kind`; see `docs/plans/2026-12-01-phase-16-spike-billing-owners.md` and `2026-12-01-phase-16-plan.md`).
- [x] `Property.mode` and unit owners (slice 1: ownership tenancies, one owner per unit, owner-occupiers, never counted as occupancy).
- [x] Who pays per charge type (`ChargeType.billTo`) (slice 1: owner, occupant, or occupant falling back to the owner; M-Pesa unit references go to the occupant, else the owner).
- [x] Funds, budgets and apportionment (slice 2: operating, sinking and reserve funds per estate; yearly budgets split by share, floor area, equally or by unit type, billed monthly or quarterly; fund ledger from payments, expenses and adjustments, with statements and CSV; closing bill for the seller on a sale).
- [x] Special levies (slice 3: a total split by share, floor area, equally or by unit type, billed to owners as one-off invoices at once or in up to 24 monthly instalments; payments go into the levy's fund; later instalments follow a sale, unowned units are billed once they have an owner; cancelling drops unbilled instalments).
- [x] Owner portal: unit and fund statements, shared documents (slice 4: a statement per unit for staff and owners; fund statements with contributions as monthly totals and spending itemised; documents staff share with all current owners; owners or everyone as a notice audience; company names on tenants and owners). *Revised:* owners use the tenant portal (slice 1 labels their units "Owner"); the landlord portal is unchanged.
- [x] Arrears flag for phase 27 (slice 4: off by default; set per estate in days; shown only to staff who can view invoices; nothing is restricted until phase 27; the wording goes to Legal first).

---

## 4. Phase 17 — E-signed leases and renewals [6]

### Why
Leases are created as PDFs today (`leaseUploadId`) but are signed on paper. Renewals are
just a new `leaseEndDate`.

### Scope
- **Templates.** Each organisation has lease templates with merge fields (tenant, unit, rent,
  deposit, dates, charges, clauses). The same engine renders the PDF as today.
- **Signing.** Staff send the lease. The tenant opens a link, reads the PDF, ticks consent
  and signs with an SMS OTP to their verified phone, plus a typed name (and an optional
  drawn signature). The landlord or agent counter-signs the same way.
  - Each signature records time, IP, user agent, OTP id and the PDF's SHA-256. The final PDF
    gets a signature page and an audit trail page. It is stored as `LEASE_DOCUMENT` and
    can't be changed afterwards.
  - Under the Kenya Information and Communications Act, an OTP-confirmed electronic signature
    is generally accepted for leases. **Legal is to confirm** before launch, and to say
    whether leases over 2 years need a different process.
- **Renewals.** 60 days before `leaseEndDate` (today's `LEASES_EXPIRING` item), staff
  send a renewal offer: new end date, new rent (scheduled as a `RentChange`) and changed
  clauses. The tenant accepts (and signs), declines (which can start phase 14 notice), or
  asks to talk. Offers that are not answered remind the tenant at 30 and 14 days.
- **Addenda.** Signed changes during a lease (a pet clause, a parking bay) are added to the
  tenancy's documents.

### Data
`LeaseTemplate`, `SignatureRequest` (document hash, status `SENT/VIEWED/SIGNED/DECLINED/EXPIRED`),
`Signature` (signer, method, evidence), and `RenewalOffer`.

### Progress (2026-11-25)
- [x] Lease templates with merge fields. *Done 2026-12-07 (slice 1):* owners write the
  organisation's own lease clauses as templates, with 12 merge fields:
  - the tenant, their account reference, the unit, the property, the landlord and the
    organisation;
  - the rent, the deposit and the billing day;
  - the start and lease end dates, and the notice period.

  One template can be the default, and staff can choose another for a tenancy and preview it.
  Staff and the tenant always get the same clauses: the tenancy's template, then the default,
  then the built-in clauses, which are unchanged. Templates are archived, never deleted.
- [x] Signing by SMS OTP, with evidence and a locked final PDF (Legal to confirm first).
  *Sending and the tenant's signature done 2026-12-07 (slice 2):*
  - E-signing is off until an owner switches it on. Leases longer than two years can't be
    e-signed.
  - Staff send a tenancy's lease. The PDF is frozen and hashed, and the tenant gets a text
    with a link that needs no sign-in.
  - The tenant reads the PDF, ticks consent, types their name, can draw a signature, and signs
    with a code sent to their phone on file. They can decline instead. Requests expire after
    14 days, and staff can resend or cancel them.
  - Each signature keeps the same evidence as an inspection signature, without a witness.

  *Counter-signing and the final lease done 2026-12-07 (slice 3):*
  - After the tenant signs, a staff member who can edit tenancies counter-signs for the
    landlord or agency, with a typed name, consent, an optional drawing and a step-up code.
  - The final lease keeps the exact pages the tenant signed and adds a signature page and an
    audit-trail page. It becomes the tenancy's lease document, locked against uploads and
    new sends. The tenant is texted a link to download it, and the portal serves it.
  - A signed lease waiting for counter-signature can be cancelled, and the tenant is told.
- [x] Renewal offers and reminders. *Done 2026-12-07 (slice 4):*
  - From 60 days before a lease ends, staff offer a new end date and, optionally, a new rent
    from a chosen month, another template and a message. The tenant gets a text with a link
    that needs no sign-in, and the portal shows the offer.
  - The tenant can:
    - **accept:** by signing the renewal through slices 2 and 3 where e-signing is on, or with
      a code to their phone where it's off;
    - **decline:** with a way into giving notice;
    - **ask to talk:** staff are told, and the offer stays open.
  - The new end date, rent change and template apply only once the renewal is final, and are
    checked again at that moment. Renewals over two years can't be offered.
  - Unanswered offers are reminded 30 and 14 days before the lease ends, and expire on the
    lease end date. A direct renewal is blocked while an offer is open.
- [x] Addenda. *Done 2026-12-07 (slice 5):*
  - Where e-signing is on, staff write an addendum to a running lease: a title, numbered
    clauses that can use the lease merge fields, and optionally the date it takes effect.
    They preview the PDF, then send it.
  - It is signed exactly as a lease is: the tenant signs from a link with a code, and staff
    counter-sign with a step-up code.
  - **Where signed addenda are kept:** on the tenancy and in the tenant's portal, each
    downloadable. The lease document itself is never replaced.
  - **Limits:** one addendum can be in progress at a time, but there's no limit on how many
    are signed over a lease.
  - Addenda don't change billing, and there is no two-year check on them (Legal to confirm).
- [x] Follow-ups: pausing e-signing, and paper addenda. *Done 2026-12-08 (slice 6):*
  - **Switching e-signing off pauses what was sent; nothing is cancelled.**
    - While it's off, the tenant can't sign, and staff can't counter-sign or resend. This
      covers leases, renewals and addenda.
    - Declining, cancelling and downloading still work, and so do signed leases.
    - The signing link and the staff dialogs say it's paused, and the portal hides open links.
      Switching it back on resumes anything that hasn't expired.
  - **Where e-signing is off, addenda are signed on paper.**
    - Staff write the addendum as before and print its stored PDF, which has paper signature
      boxes.
    - They upload the signed copy (or replace it), which then appears in the tenant's portal.
    - An addendum can be withdrawn until a copy is uploaded. There's no one-at-a-time limit
      and no text to the tenant.

---

## 5. Phase 18 — Vendors and work orders [8]

### Why
`MaintenanceRequest` goes from `OPEN` to `RESOLVED` with an optional expense, but there is no
one to assign the job to, no quotes, no costs and no SLA.

### Scope
- **Vendors.** A vendor (artisan or company) has trades (the `MaintenanceCategory` values),
  phone, M-Pesa or bank payout details (encrypted), KRA PIN, service area (properties) and a
  rating. Vendors can optionally sign in to a "vendor" place in the workspace switcher with a
  limited view: only their jobs.
- **Work orders.** A maintenance request can have one or more `WorkOrder`s:
  - Status: `DRAFT → SENT → QUOTED → APPROVED → IN_PROGRESS → DONE → VERIFIED → PAID`, or
    `CANCELLED`.
  - The vendor gets an SMS with a link (no app needed) to accept, quote with line items and
    photos, give updates, and mark the job done with photos.
  - Approval limits come from roles: an amount above a set limit needs the manager, or the
    landlord for agencies (in the owner portal).
  - **Who pays:** the landlord (an expense, posted to the landlord ledger), the tenant (a
    charge added to their next invoice), or the estate fund (phase 16).
  - When the job is verified, it becomes an `Expense` (with the existing `expenseId` link)
    and a vendor bill. Paying it reuses payouts.
- **SLA.** The organisation sets a target per priority (for example URGENT 24 h, HIGH 72 h).
  Late jobs go on the dashboard (`WORK_ORDERS_OVERDUE`), and the tenant sees progress in the
  portal and can rate the job.
- **Planned maintenance.** Recurring jobs (tank cleaning, fumigation, lift service) create
  work orders on a schedule, like `RecurringExpense`.

### Data
`Vendor`, `VendorTrade`, `WorkOrder`, `WorkOrderQuoteLine`, `WorkOrderUpdate`, `VendorBill`,
`PlannedJob`, plus new `UploadPurpose` values `WORK_ORDER_PHOTO` and `VENDOR_DOCUMENT`.

### Progress (2026-11-25)
- [x] Vendor list: name, phone, email, trades, notes, archive (Properties → Vendors).
- [x] Vendor payout details, KRA PIN, service area and rating. *Payout details and KRA PIN
  done 2026-12-04 (slice 2); service area and rating done 2026-12-05 (slice 5):*
  - Staff rate the vendor when verifying a work order, or later. The vendor shows the staff
    average and the tenants' average separately, and never sees either.
  - A vendor can be limited to some properties; the vendor picker lists those first.
  - Whoever last changed a vendor's payout details can't send or resolve that vendor's
    payout (the owner is exempt), and the vendor gets a text when they change.
- [ ] Vendor sign-in with a view of their own jobs.
- [x] Assign a maintenance request to a vendor; the vendor gets an SMS with the job and the
  organisation's number (one vendor per request, no link yet).
- [x] The vendor's job link (`/r/<token>`, no sign-in): job details, photos, "done" report.
- [x] Work orders: statuses, accepting, quotes and updates through the link. *Done 2026-12-04
  (slice 1):* `WorkOrder` beside quick assign (a request uses one or the other), its own `/w/<token>`
  link to accept or decline, quote with lines and photos, post updates and mark done; staff
  approve or reject the quote, verify or send back, and cancel. No money moves yet.
- [x] Who pays, and the expense and vendor bill when verified. *Done 2026-12-04 (slice 2):*
  - When verifying, staff choose who pays: the landlord or organisation, the tenant (an
    `ADHOC` invoice) or an estate fund.
  - Verifying creates the expense, the invoice when the tenant pays, and the `VendorBill`
    together, or none of them.
  - Staff record a bill paid by hand. Voiding an unpaid bill reverses the expense and returns
    the work order to Done.
  - Vendors get a KRA PIN and encrypted payout details.
- [x] Approval limits. *Done 2026-12-05 (slice 3):*
  - A `WORK_ORDER` approval rule: quotes and agreed amounts at or above it need
    `work-orders:approve` (managers and owners).
  - For agencies, a limit on the management agreement. Amounts at or above it wait for the
    landlord, who approves or declines in the owner portal. A manager can record the
    landlord's answer, and the landlord is always told.
- [x] Paying vendors by M-Pesa, with withholding tax as a setting for each organisation.
  *Done 2026-12-05 (slice 4):*
  - Withholding tax is off by default. When it's on, the organisation sets the rate. A bill
    can be marked exempt with a reason. The bill records gross, withheld and net, and the
    expense stays at gross.
  - A monthly withholding tax report, with KRA PINs and CSV export, for the accountant.
    KodiHQ doesn't file or remit to KRA.
  - Staff with `vendor-bills:pay` (owners and accountants) send the net amount by M-Pesa B2C,
    with a one-time code. Under the work-order approval rule, the sender can't be the person
    who verified the job or who last changed the vendor's payout details.
  - Manual pay and void wait while a payout is open. An unconfirmed payout is resolved by
    a person.
- [x] Response targets per priority (urgent 1 day, high 3, medium 7, low 14), a Late badge and
  filter, and `WORK_ORDERS_OVERDUE` on the dashboard.
- [x] The organisation sets its own targets. *Done 2026-12-05 (slice 5):* response hours per
  priority in Settings → Organisation, used by the list, the dashboard and the daily late-job
  push, with a switch to show the target date to tenants (off by default).
- [x] Tenant sees progress in the portal and rates the job. *Done 2026-12-05 (slice 5):* a
  tenant-only view with a progress stage and the repairer's name, no costs or staff details.
  The tenant rates a resolved job once, within 30 days; a low rating notifies staff.
- [x] Planned maintenance. *Done 2026-12-05 (slice 6):* plans repeat every 1 to 12 months on
  a property or a unit, with an optional vendor and end date. The nightly run creates only
  the latest due job, skips while the last one is still open, and sends the work order only
  when auto-send is on and nothing needs approval (otherwise a draft for staff). Planned jobs
  on a unit don't attach the tenant. Maintenance requests can now be for the whole property,
  with no unit.

---

## 6. Phase 19 — Caretaker mobile app [9]

### Why
Caretakers do the field work (readings, inspections, move-in and move-out, viewings and jobs),
often with poor network. The Flutter app (`mobile/`) has staff and tenant modes but is not
built for this.

### Scope
- **A caretaker home** in `mobile/` for the Caretaker role (the menu already depends on
  permissions): today's tasks for their properties (readings due, move-outs, viewings,
  work orders, gate approvals from phase 27).
- **Offline first.** Units, meters and the last readings for assigned properties are cached
  locally (SQLite/drift). Readings, inspections and photos are queued and sent when online.
  Each queued item has a client-generated id, so a retry never makes a duplicate (the
  server upserts on it).
- **Meter reading with OCR.** The caretaker takes a photo of the meter. On-device OCR (Google
  ML Kit text recognition, no cost per call) suggests the number, and the caretaker confirms
  or corrects it. Checks: below the last reading, or more than 3× the average use, asks for
  confirmation. The photo is kept as today (`METER_PHOTO`). Whether the OCR was used and
  whether the caretaker edited it is recorded, to measure accuracy.
- **Inspections** use a checklist from the unit's last inspection, with photos per item and
  the tenant signing on the device (phase 17 evidence).
- **Unit status.** Mark a unit as vacant/ready, under repair or needs cleaning, and share
  vacancy photos straight into phase 15.
- **Push** through the existing FCM sender (`DeviceToken`) for new tasks.

### Out of scope
Smart meters and prepaid tokens (deferred, §15).

### Progress (2026-11-25)
- [x] Caretaker home with today's tasks (`GET /reports/today`: meters to read, move-in and
  move-out inspections, open and late repairs).
- [x] Offline queue for readings (phase 13) and inspections, which can't overwrite newer work.
  Queued items belong to the person who saved them; another user on the same phone never
  sends them.
- [x] Offline cache of the meters screens: property list, meter list and this month's reading
  sheet, shown with an "Offline — showing data from …" banner (JSON file, per user and
  organisation, cleared on sign-out).
- [x] Offline cache of units and Today, and starting the app with no signal (staff, from a
  saved session under 30 days old; only a refused refresh signs out).
- [x] Reading checks: below the last reading, or more than 3× the usual use, asks before
  saving (app, including offline, and web). Readings record `ocrUsed` / `ocrEdited`.
- [x] OCR suggestion from the meter photo (on-device ML Kit; the caretaker confirms it).
- [x] Inspections with photos and the tenant's signature: signed on the caretaker's phone with
  an SMS code for that inspection, typed name and optional drawing; signed PDF kept unchanged.
- [x] Unit status: ready, needs cleaning or under repair (app sets it, web shows it). Vacancy photos wait for phase 15.
- [x] Push for tasks: meter readings due, final reading on move-out day, repair late.

---

## 7. Phase 20 — iCal sync with Airbnb and Booking.com [11]

### Why
Hosts who also list on Airbnb or Booking.com get double bookings because KodiHQ's calendar
doesn't know about those bookings. Every channel manager starts with iCal.

### Scope
- **Export.** Each `Listing` has a secret feed URL `/public/ical/<listingId>/<token>.ics` with
  confirmed and held bookings and blocks (dates only, no guest data). The token can be
  rotated.
- **Import.** For each listing, the host adds one or more feed URLs (Airbnb, Booking.com, VRBO
  or other). A job fetches each every 15 minutes, plus a "sync now" button. Fetching follows
  the URL safeguards in "Rules that apply to every phase" (feeds are at most 2 MB):
  - Each imported event becomes an external block (`BookingKind` gets `EXTERNAL`, `source` gets
    the channel name), so the existing `bookings_no_overlap` constraint stops new direct
    bookings on those dates.
  - When an event disappears from the feed, its block is removed. When it changes, the block
    is updated. Each event is keyed by its `UID`.
  - **Conflicts.** If an imported event overlaps a direct booking, the import keeps both,
    flags a conflict, and alerts the host by SMS and push. KodiHQ never cancels a paid guest
    on its own.
- **Health.** Each feed shows its last sync, its last error and how many events it has. After
  6 hours of failures the host gets an alert.

### Data
`CalendarFeed` (listingId, direction, url (encrypted), channel, lastSyncAt, lastError, etag) and
`ExternalEvent` (feedId, uid, from, to, summary, bookingId).

### Out of scope
Two-way API channel managers (Airbnb API, Booking.com Connectivity). These need partner
status; iCal covers most hosts.

### Progress (2026-11-25)
- [x] Export: a secret `.ics` link per listing (stays and blocks, dates only), with copy and
  new-link on the web listing page.
- [x] Import feeds every 15 minutes and "sync now", with the URL safeguards. *Done 2026-12-13
  (slice 1):*
  - **Feeds:** up to 5 per listing on the listing's page (Airbnb, Booking.com, Vrbo or other,
    with an optional label; `listings:update`, audited). The link is encrypted and only its
    domain is shown after saving.
  - **Fetching:** HTTPS to a public address checked after DNS and pinned, up to 3 redirects
    each checked again, 15 seconds and 2 MB in all, and `If-None-Match` (a 304 is a sync with
    no changes).
  - **Timing:** a job every 5 minutes syncs feeds waiting 15 minutes, 50 a run, each claimed
    once. "Sync now" works once a minute per feed, and a new or changed feed syncs at once.
- [x] External blocks, updates and removals by `UID`. *Done 2026-12-13 (slice 1):*
  - **Each event** becomes a `CONFIRMED` block (`kind: EXTERNAL`, `source: CHANNEL`), so
    direct bookings can't take those dates. Changed dates move it; a `UID` gone from the feed
    cancels it, unless its nights are over. Removing a feed cancels its blocks still to come.
  - **An event that overlaps** a stay or another block is kept without a block and retried on
    every sync (conflict alerts are slice 2).
  - **External blocks** show on the calendar with the channel's name, can't be changed in the
    app, are in the export as "Not available", and count as blocked nights.
- [x] Conflict flags and host alerts. *Done 2026-12-14 (slice 2):*
  - **A conflict:** an imported event that overlaps a requested, confirmed or checked-in stay
    is kept without a block and flagged with that stay. KodiHQ never cancels the stay.
  - **Alerts, once per conflict:** staff with `bookings:update` on the property get an in-app
    notice and push, and an SMS unless the event is inside the stay's dates (most likely
    KodiHQ's own booking echoed back).
  - **"Not a double booking"** (audited) closes it until the event's dates change. Once the
    stay is cancelled, the next sync blocks the dates and the conflict closes.
  - **Open conflicts** show first under "Needs you" and on the booking's page.
  - **A link per channel:** the export takes `?skip=<feedId>`, so each channel can be given a
    link without its own bookings.
- [x] Feed health and failure alerts. *Done 2026-12-14 (slice 3):*
  - **Each feed** shows its last sync, its last error, "Failing since …", and how many events
    it has.
  - **After 6 hours of failures**, staff with `listings:update` on the property get one in-app
    notice and push, and the feed shows under "Needs you" until it syncs again.
  - **After 7 days** the job stops checking it (paused). "Sync now" unpauses it if it works,
    and saving the feed starts it over.
- [x] Mobile fixes for imported blocks and double bookings. *Done 2026-12-14 (slice 4):*
  - **Blocks aren't stays:** check-in, check-out, no-show, cancel, accept, decline, write-off,
    payments, refunds and M-Pesa prompts on a block (imported or the host's own) get 409
    `NOT_A_STAY`. This also protects app builds already installed.
  - **The app:** a double booking shows as "Possible double booking" with "Open booking", and
    any unknown "Needs you" kind opens the booking rather than offering a no-show. Imported
    blocks show as "Booked on {Channel}" with no actions. The booking screen shows the
    conflict banner with "Not a double booking", and a no-show asks for confirmation first.
    These reach hosts with the next app release.

---

## 8. Phase 21 — Pricing rules for stays [12]

### Why
`Listing` has `nightlyPrice`, `weekendPrice`, `minNights` and per-date `SpecialPrice` rows.
Hosts also want seasons, length-of-stay discounts and promo codes without editing each date.

### Scope
- **Price rules per listing**, applied in a fixed order. The quote shows each step to the
  guest and the host:
  1. Base nightly price → weekend price (as today) → **seasons** (date ranges, repeating
     every year, as a price or ± %) → existing `SpecialPrice` (always wins).
  2. **Length-of-stay discounts**: for example 7+ nights −10%, 28+ nights −25%.
  3. **Last-minute and early-bird** adjustments (days before check-in), off by default.
  4. **Promo codes**: % or fixed amount, valid dates, minimum nights, maximum uses, per
     listing or for all listings.
- **Stay rules per season**: minimum and maximum nights, check-in only on certain weekdays,
  and gap nights (an orphan night between bookings can be booked below the minimum).
- **Extra guest fee** above N guests, and a cleaning fee per stay.
- The quote stays in `quote()` in `bookings.service.ts`, as a pure function tested with
  table tests. The booking keeps a frozen copy of the price breakdown.
- **Dynamic pricing based on demand** (from occupancy, events or competitors) is a later
  step. The rules engine leaves room for it.

### Data
`SeasonRule`, `StayDiscountRule`, `PromoCode`, `PromoRedemption`, and `Booking.priceBreakdown`
(Json).

### Progress (2026-11-25)
- [x] Length-of-stay discounts: weekly (existed) and 28+ nights (`monthlyDiscountBps`).
- [x] Extra-guest fee above `guestsIncluded`; cleaning fee per stay (existed).
- [x] Every quote (host and public site) uses them; the booking keeps a frozen copy of the
  price lines.
- [x] Seasons. *Done 2026-12-08 (slice 1):*
  - **Each listing can have up to 20 seasons that repeat every year** (`SeasonRule`), set in
    the web listing editor. A season can run past the new year.
  - **A season sets the night's price one of two ways:**
    - a fixed nightly price;
    - or the weekday or weekend rate up or down by a percentage, from −90% to +300%, rounded
      down to whole shillings.
  - **Rules for seasons:** seasons can't overlap, and 29 February can't be a first or last
    night.
  - **Special prices still win.** The night's line on the quote names the season or the
    special price's label.
  - **Every quote uses seasons:** host and public quotes, host bookings and site bookings,
    all through one shared input builder. Each booking keeps its lines as they were when
    made.
  - **Fixed:** the web's special prices sheet couldn't save. Its "to" date is now the last
    night, as in the API.
- [x] Last-minute and early-bird adjustments. *Done 2026-12-09 (slice 3):*
  - **Each listing can change its price by how far ahead the guest books,** both off by
    default:
    - **last-minute:** check-in is 0 to 30 days away or fewer;
    - **early-bird:** check-in is 1 to 365 days away or more, always after the last-minute
      days.
  - **Each is a percentage up or down,** from −90% to +300%. "Today" is the Nairobi day of the
    quote, and a check-in before today gets neither.
  - **It comes after the length-of-stay discount,** before extra guests and cleaning. It is
    rounded toward zero to whole shillings, and shown as its own line, such as
    "Last-minute discount (15%)".
  - **Every quote uses it:** host and public quotes, host bookings and site bookings. Each
    booking keeps its lines as they were when made.
- [x] Promo codes. *Done 2026-12-09 (slice 4):*
  - **Hosts make promo codes** from the listings page: a percentage (1% to 90%) or a fixed
    amount off, for one listing or all of them. A code can have dates it can be used on, a
    minimum stay and a maximum number of uses, and can be paused.
  - **Guests enter a code on the site's booking page.** The quote shows it as the last line,
    or says in plain words why it doesn't apply. A booking with a code that doesn't apply is
    refused, so guests never pay a price they weren't shown.
  - **Only the room price is discounted,** never cleaning. Host bookings don't take codes.
  - **Each use is a `PromoRedemption`.** The maximum holds when two guests book at once (the
    code is locked inside the booking's transaction). Cancelled, declined and expired
    bookings give their use back.
  - **Guessing codes is slowed down** (follow-up, 2026-12-09): 20 failed tries an hour per IP
    per site. After that the quote still works, priced without a code.
    Each attempt is counted before the lookup, and codes that apply give their count back, so a
    burst of simultaneous guesses can't get past the 20 either.
- [x] Stay rules per season (min/max nights, check-in days, gap nights). *Done 2026-12-08
  (slice 2):*
  - **A season can set stay rules:** minimum and maximum nights, and the weekdays guests can
    check in on. These are set with or without a price change.
  - **The season covering the check-in night decides.** Each rule it sets replaces the
    listing's own, one at a time.
  - **Gap nights** (`Listing.fillGapNights`, off by default):
    - a stay that exactly fills the gap between two bookings skips the minimum and the
      check-in days;
    - the maximum still applies.
  - **On the public site:**
    - the quote, the booking and the date search apply the rules;
    - the search's minimum moved from the database query into code;
    - the calendar greys out days where check-in isn't allowed, and shows a season's
      minimum;
    - problems name the season the rule came from.
  - **Host bookings aren't blocked.** The host's booking sheet now shows the quote's problems
    as a note.

---

## 9. Phase 22 — Guest self check-in and reviews [13]

### Why
Hosts spend time on WhatsApp sending directions and codes, and checking IDs at the door.
`Guest` already has an encrypted ID field, and the check-in details message already goes out
the day before (`sendCheckInInfoIfSoon`).

### Scope
- **Pre-arrival form** (a link in the confirmation message): all guests' names, ID or passport
  number and photo (`GUEST_ID` upload, encrypted, deleted 90 days after checkout *(my call;
  Legal to confirm)*), arrival time, car plate, and agreement to the house rules.
  *Revised:* Kenyan rules for registering guests may require keeping some of this longer
  than 90 days; Legal sets the period, and the guest register export (below) follows it.
- **Guest page** `/b/<code>` (exists): it shows the house manual (Wi-Fi, appliances, rules,
  local tips, per listing) once the form is done. It shows the door or lockbox code only
  from check-in day, after the balance is paid and the form is complete.
- **Self check-in and check-out.** The guest taps "I've arrived" or "I've left". The booking
  moves to checked in or completed (existing statuses), and cleaning is triggered on
  checkout (existing `CleaningTask`).
- **Reviews.** The day after checkout the guest gets a review link: 1–5 stars on cleanliness,
  accuracy, location and value, plus a comment. The host can reply. Published reviews show
  on the public listing page, with an average.
- **The host reviews the guest** (private): a rating and a note. A low rating can suggest
  `doNotAccept`.
- The guest register for the government (if required) can be exported as CSV per stay.

### Data
`GuestRegistration` (bookingId, guests Json, idUploadIds, completedAt), `ListingManual`,
`Listing.accessCodeEnc`, `Review` (bookingId unique, ratings, comment, hostReply, publishedAt),
and `GuestRating`.

### Out of scope
Smart lock integrations (Nuki, TTLock). The code is typed in by the host for now.

### Progress (2026-11-25)
- [x] House manual per listing (`Listing.houseManual`), shown on the guest page once confirmed.
- [x] Door code (`Listing.accessCodeEnc`, encrypted; host views it on request, audited), shown
  from check-in day to check-out day with nothing owed.
- [x] Pre-arrival form (guests, IDs, arrival time, house rules); the door code also waits for it.
  *Done 2026-12-11 (slice 1):*
  - **Off by default:** the host turns on "Guests register before arrival" and, separately,
    "Ask for a photo of each ID" in Site settings.
  - **On the guest page,** while the booking is confirmed and up to check-in day: each guest's
    name, document, nationality and number (encrypted), an ID photo when asked for, arrival
    time, car plate and the house rules tick. A saved number is shown masked and kept on later
    saves unless the guest changes it.
  - **Host-made bookings get a guest page link** too, once the site is published. The
    check-in details text adds "Arrival details: {link}" while the form isn't complete.
  - **The door code waits** for a complete form; the house manual doesn't.
  - **Staff** see the details on the booking (masked); full numbers and photos need
    `guests:update` and are audited. The guest register lists one row per registered guest.
  - **ID numbers, photos and car plates are deleted** 90 days after check-out by the daily job
    (names and arrival time kept; Legal to confirm the period).
- [x] Self check-in and check-out. *Done 2026-12-13 (slice 2):*
  - **Off by default:** the host turns on "Guests can check themselves in and out" in Site
    settings.
  - **"I've arrived"** on the guest page from the check-in day while the stay isn't over,
    once the pre-arrival form is done when the host asks for it; a balance doesn't stop it
    (the door code still waits for payment).
  - **"I've left"** once checked in with nothing owed, after a confirmation on the page. It
    completes the stay and opens the cleaning task, as the host's check-out does.
  - **Audited as the guest,** staff get an in-app notice, and a second tap changes nothing.
    The host can still check guests in and out.
  - **The day-before text** adds "Check in here: {link}" unless it already asks for the
    arrival details.
- [x] Reviews and host replies on the public listing. *Done 2026-12-13 (slice 3):*
  - **Off by default:** the host turns on "Ask guests for reviews and show them on the site".
  - **The request:** the 07:00 job texts each completed stay 1 to 14 days after check-out,
    once, linking to the guest page (text only; no text without a published site).
  - **The review:** completed stays only, until 14 days after check-out, one per booking:
    1–5 stars for cleanliness, accuracy, location and value, an optional comment, and no
    changes after sending. Nothing starts rated.
  - **On the site:** published at once with the guest's first name and the month; the listing
    page shows the count, the 20 newest, and the averages from 3 reviews.
  - **The host** replies once and can edit the reply (`listings:update`, audited), from the
    listing's page in the app. Staff get a notice for each review. Nobody can hide one yet.
- [x] The host rates the guest. *Done 2026-12-13 (slice 4):*
  - **Rating:** after a completed stay or a no-show, 1–5 stars and a note on the booking
    page (`guests:update`; shown with `guests:view`), changeable and audited. Private to the
    organisation and never shown to the guest. The guest's profile shows the average and each
    stay's rating, counting only properties the user can open.
  - **A rating of 1 or 2** offers to mark the guest "Do not accept"; it never does it alone.
  - **Reporting a review:** the host reports a review to KodiHQ once, with a reason
    (`listings:update`). It stays up while it waits.
  - **KodiHQ decides** on a superadmin-only "Reported reviews" admin page: remove (with a
    reason the host and guest see) or keep. Final, audited under the host's organisation, and
    the host's staff get a notice. The admin overview shows "Reviews to check".
  - **A removed review** leaves the listing page and its averages; the guest still sees it
    with KodiHQ's note, and the host can't reply to it.
- [x] Guest register CSV (IDs masked unless asked for in full; audited).

---

## 10. Phase 23 — Partner financial products [15]

### Why
This is new revenue for KodiHQ and a reason for tenants and landlords to stay. KodiHQ holds
payment history that lenders and insurers value. KodiHQ doesn't lend money itself: partners
do, under their own licences.

### Scope
- **A partner framework.** `FinancialPartner` (name, product, API or manual hand-off, revenue
  share) and `Referral` (who, product, consent record, status, partner reference, and
  commission earned). Each partner is switched on per environment by the superadmin, and
  each organisation can opt out.
- **Products, in order:**
  1. **Rent advance or pay-later for tenants.** In the portal, "Need more time?" shows an
     offer from a partner (for example a licensed digital lender). The partner pays the rent
     to the organisation as a normal `Payment` (channel: partner) and collects from the
     tenant themselves.
  2. **Deposit financing.** At move-in (phase 15 conversion), the deposit is paid by the
     partner and the tenant repays the partner.
  3. **Tenant contents insurance and landlord rent-guarantee insurance**, through a licensed
     insurer or agent. The policy reference is shown on the tenancy.
  4. **Landlord financing** (advances against future rent) from owner statements, for
     agencies.
- **Consent.** Data is sent to a partner only after the person explicitly agrees to that
  product, with what will be shared listed (Kenya Data Protection Act). Each consent is
  stored and can be withdrawn.
- **Rent-payment record.** With consent, a tenant can download a "payment history
  certificate" (PDF with a verification code). Reporting to credit bureaus is later and needs
  a CRB data-provider agreement.

### Google Play
*Revised.* The Android app was declared with no financial features and no data shared with
third parties. Rent advance, pay-later and deposit financing are loan features in Google
Play's terms. Before any of them appear in the app:
- Update the Financial features declaration (personal loans: facilitator).
- Meet Play's personal loan policy for Kenya: the partner must hold a Central Bank of Kenya
  digital credit provider licence (Play asks for a copy), and the app must show the lender,
  the loan's cost and its repayment terms as Play requires.
- Update Data safety: data sent to a partner, with the person's consent, is **shared**.
- Insurance referrals may also need declaring.

Alternatively, the offers stay on the web and only appear in the app once these are done.

### Open points for the owner
Which partners, what revenue share, and Legal and CBK review of each product and its
wording.

### Progress (2026-11-25)
- [x] Payment history certificate: a PDF the tenant downloads (web and app), with a public
  check at `/verify/<code>`.
- [x] Partner framework (`FinancialPartner`, `Referral`, per-organisation opt-out). *Done
  2026-12-10 (slice 1):* the superadmin adds licensed partners (at most one enabled per
  product), connected by API, by hand or, outside production, simulated. Organisations opt in
  per product, off by default (changed from opt-out, see the Phase 23 plan), with an owner's
  step-up code. Referrals go to API partners as signed webhooks with retries for 24 hours, and
  partners answer through `/api/partners/v1` with a `kpp_` key. The organisation never sees
  who asks. Commission comes with slice 2.
- [x] Consent records. *Done 2026-12-10 (slice 1):* each consent stores the text version and
  its hash, the IP and the device. The tenant sees exactly what will be sent before agreeing,
  and can withdraw from their profile; a partner that already has the details is told.
- [x] Rent advance or pay-later. *Slice 1 (2026-12-10):* "Need more time?" on the web
  portal, consent and referral, and the partner's answer on the tenant's card. *Done
  2026-12-10 (slice 2):* the partner pays into the organisation's own paybill or bank account
  with the tenant's account number (no partner payment channel, see the Phase 23 plan), then
  reports the amount and reference. KodiHQ links the report to the tenant's payment by tenant,
  reference and amount, and the tenant sees the receipt; a report with no payment after 3
  days shows as "Not received". The superadmin records payments for manual partners and gets
  a monthly commission report with a CSV.
- [x] Deposit financing. *Done 2026-12-10 (slice 3):* the move-in invoice offers "Pay your
  deposit over time?" in the web portal, for the deposit still owed, while it's the tenant's
  oldest unpaid invoice and until 30 days after move-in. Consent, the referral, the partner's
  payment report and its link to the tenant's payment work as for rent advance. Organisations
  turn it on separately, and the partner never gets the ID number.
- [x] Insurance. *Done 2026-12-10 (slices 4 and 5):*
  - **Tenant contents insurance on the web portal.** A tenant with an active tenancy asks a
    licensed insurer (IRA licence). The insurer reports the policy it issued, and any
    cancellation. The organisation sees the insurer, the policy number and the cover dates on
    the tenancy (owner's choice), and nothing else. The offer comes back 30 days before cover
    ends.
  - **Landlord rent-guarantee insurance.** Staff request cover on a tenancy (step-up code,
    audited), and the tenant agrees or declines in their portal within 14 days. On agreement,
    the insurer gets the tenant's details, 12-month payment summary and the organisation's
    business contact. The organisation sees its request, the insurer's decision and link, and
    the policy, but never the data sent or the commission.
- [x] Landlord financing. *Done 2026-12-10 (slices 6, 7 and 8):*
  - **Asking.** An agency's landlord asks a licensed lender (CBK licence) for an advance against
    their future rent from the owner portal, or answers a request the agency sends. The lender
    gets the landlord's details, the amount asked for, their portfolio counts and 12 months of
    remittances.
  - **Repaying directly.** The lender pays and collects directly, and the agency sees only its
    own requests and the landlord's answer.
  - **Repaying from remittances.** This is the lender's setting, and the agency must opt in.
    The lender reports a monthly instalment and a total. Each remittance is reduced by the
    instalment, shown on the statement, and booked to "Due to lenders". The agency pays the
    lender, records it, and the lender is told. Whether withdrawing consent stops the
    deductions is set per lender.
  - **Paying lenders by M-Pesa.** The agency's owner can choose to have each deduction sent
    to the lender's paybill from the agency's own M-Pesa account once the remittance is paid
    (business-to-business; Safaricom must approve the shortcode). Failed or unconfirmed
    payments are never resent automatically: staff retry, confirm or record them by hand.
- [ ] Google Play declarations, before any loan feature reaches the app.

---

## 11. Phase 24 — Accounting export [16]

### Why
Agencies and larger landlords have external accountants on QuickBooks Online, Xero, Sage or
Excel.

### Scope
1. **A general-ledger view first.** It maps KodiHQ's records to double-entry journals:
   - invoices raise receivables and income per charge type;
   - payments go to cash or bank per channel;
   - deposits are a liability;
   - commission and remittances use the landlord ledger;
   - expenses and MRI tax go to their own accounts.
   Each organisation has a chart-of-accounts mapping with sensible defaults. The journal is
   exported per month as CSV/XLSX (generic, Sage Pastel and QuickBooks Desktop formats). The
   export is read-only and can be run again.
2. **QuickBooks Online and Xero sync** (OAuth per organisation). It pushes customers
   (tenants and landlords), invoices, payments and expenses, or one daily summary journal,
   which the organisation chooses. Each pushed record keeps its external id, so syncing again
   updates it instead of duplicating it. Errors show up in a sync log.
3. **Locking a period.** Once a month is exported or synced, changes to its records need a
   reversal in the next period. This is optional per organisation and pairs with §13.

### Data
`AccountMapping`, `AccountingConnection` (provider, tokens encrypted), `SyncRecord`
(entity, externalId, hash), and `PeriodLock`.

### Progress (2026-11-25)
- [x] General-ledger view and chart-of-accounts mapping. *Done 2026-12-09 (slices 1–2):* a
  chart of accounts per organisation (defaults in code, the organisation's changes stored), and
  a month's journal and trial balance on the Accounting page. It covers invoices, credit notes,
  payments, deposits, expenses and vendor bills; agencies' landlord ledger (collections,
  commission, landlord expenses, deposits, remittances and adjustments); stays, on a cash
  basis; and estate funds, with sinking, reserve and levy funds held on their own accounts.
  Hosts get the page too. Staff limited to some properties are refused.
- [x] Monthly journal export (CSV/XLSX). *Done 2026-12-09 (slice 3):* a month's journal
  downloads from the Journal tab:
  - as a generic CSV;
  - as an Excel workbook, with the journal and the trial balance;
  - as a Sage Pastel batch import file;
  - as a QuickBooks Desktop IIF file.

  Each export is recorded with who ran it, when, and a hash of the month's journal and of the
  file. The page shows which exports the books have changed since. Pastel and IIF exports
  refuse account codes or names those programs can't take.
- [x] QuickBooks Online sync. *Done 2026-12-10 (slice 5):* an organisation connects its
  QuickBooks Online company from the Accounting page's Sync tab (step-up, KES companies only),
  and KodiHQ sends one journal entry per day every night: the day's debits and credits per
  account, with no tenant, landlord or guest names. A changed day updates its entry instead of
  adding another, and an emptied day is deleted. Accounts are matched by number or name, mapped
  by hand, or created in QuickBooks. A sync log shows each run's changes and errors. Live use
  needs Intuit's production keys. Records one by one is deferred (§15).
- [x] Xero sync. *Done 2026-12-10 (slice 6):* an organisation connects its Xero organisation
  instead of QuickBooks (one at a time, KES only), and KodiHQ sends one posted manual journal
  per day every night, with no tax added and the same account totals as QuickBooks. Xero
  journals can't post to bank accounts, so KodiHQ's cash, M-Pesa and bank accounts go to
  clearing accounts. A changed day updates its journal, or voids it and posts a new one when
  Xero refuses the change; an emptied day is voided. Repeated sends never make a duplicate
  entry in QuickBooks or Xero, and KodiHQ waits when either says to. Live use needs a Xero app
  and plan.
- [x] Period locking. *Done 2026-12-10 (slice 4):* the Locks tab locks the books through an
  ended month. Records added later for a locked month keep their own dates but are booked on
  the 1st of the first open month, marked as booked late, so a locked month's journal never
  changes. Expenses in a locked month can't have their amounts, dates or accounts edited. Each
  locked month's journal is fingerprinted, and the page flags a month whose journal has changed
  since (after a chart remap, say). Unlocking needs a step-up code and a reason, or, with the
  "Unlocking the books" approval rule on, a second person's approval.

---

## 12. Phase 25 — Public API and webhooks [17]

### Why
Large agencies want to connect KodiHQ to their CRM, website or BI tools, and banks or partners
want events.

### Scope
- **API keys per organisation**, created by the owner, with scopes that match existing
  permissions (read-only by default). They are shown once, stored hashed, can be rotated,
  and have a last-used time. Requests are rate-limited per key with `RateLimitBucket`.
- **The public API is `/api/public/v1`**, a stable subset of the existing OpenAPI: properties,
  units, tenants, tenancies, invoices, payments, vacancies, bookings and maintenance. It has
  cursor pagination, an `Idempotency-Key` header on POST, and its own versioned OpenAPI
  document and docs page.
- **Webhooks.** The organisation registers HTTPS endpoints and picks events, for example
  `payment.received`, `invoice.issued`, `tenancy.started`, `tenancy.notice`, `booking.confirmed`,
  `maintenance.created`, `applicant.created` and `remittance.paid`.
  - Each delivery is signed (HMAC-SHA256, `X-KodiHQ-Signature` with a timestamp). Failed
    deliveries are retried with backoff for 24 h, and there's a delivery log with replay. An
    endpoint is switched off after 3 days of failures, and the owner is told.
  - Events are written in the same transaction as the change (an outbox table) and sent by a
    worker, so no event is lost or sent before the change is committed.
  - Deliveries follow the URL safeguards in "Rules that apply to every phase". Redirects are
    not followed.
- **Banks.** Equity (Jenga), KCB Buni and Co-op Connect adapters go behind the existing
  `BankAdapter`, one at a time as banks sign agreements. This is listed here because it uses
  the same outbox and worker pattern.

### Data
`ApiKey`, `WebhookEndpoint`, `OutboxEvent`, and `WebhookDelivery`.

### Progress (2026-11-25)
- [x] API keys with scopes. (Slice 1: owners create, edit, rotate and revoke keys in Settings →
  Organisation, each with a step-up code and audited; `khq_` keys shown once and stored as a
  SHA-256 hash; read scopes per organisation kind; 120 requests a minute per key; last-used
  time; a key stops working when its creator is no longer an owner.)
- [x] Public API `/api/public/v1` and its docs.
  - Slice 1: list and detail `GET` routes for the nine resources, with cursor pagination, and the
    public OpenAPI document and docs page.
  - Slice 2:
    - `POST /payments` and `POST /maintenance-requests`, each behind a write scope an owner must
      tick;
    - a required `Idempotency-Key`, stored on the created row per API key, so a retry returns the
      first result;
    - `GET /payment-channels`;
    - audit entries that name the key.
  - Other resources stay read-only for now.
- [x] Webhooks with signing, retries, delivery log and the outbox. (Slice 3:
  - owners manage up to 10 HTTPS endpoints in Settings → Organisation, with a step-up code to
    create, change the URL, rotate or delete;
  - six events (`payment.received`, `invoice.issued`, `tenancy.started`, `tenancy.notice`,
    `booking.confirmed`, `maintenance.created`), written to an outbox in the same transaction;
  - an every-minute sweep signs each delivery with `X-KodiHQ-Signature` and retries for 24
    hours;
  - an endpoint failing for 3 days is switched off and its owners are told;
  - a delivery log with resend, and a test event;
  - outgoing requests reach public addresses only.
  - slice 4 added `applicant.created` and `remittance.paid`, with read routes for applicants
    and remittances (agencies only). Applicants have a short field list, and both scopes are
    opt-in, so no key gets them unless an owner ticks them.)
- [ ] Bank adapters.

---

## 13. Phase 26 — Two-factor sign-in and approvals for money [18]

### Why
*Revised.* What exists today:
- Sign-in is a password or a one-time code (`OtpCode`).
- KodiHQ staff can be made to enter a second code at sign-in (`PlatformSettings.requireAdminTwoFactor`,
  OTP purpose `ADMIN_2FA`).
- Sensitive actions already ask for a fresh code (`requireStepUp()`, OTP purpose `STEP_UP`):
  deleting an account, role changes, payment-channel keys, and support's user actions
  (password resets, changing someone's sign-in details, closing accounts, removing team
  members).

What's missing: authenticator apps, two-factor for organisations' staff, a time window on the
re-check, and approvals. One person can still create and release a payout alone.

This phase **extends the existing step-up and admin code**. It does not build a second
system: an authenticator code becomes one more way to pass the same checks.

### Scope
- **Two-factor sign-in** with an authenticator app (TOTP, RFC 6238) as the default and SMS OTP
  (the existing `ADMIN_2FA` code, opened to organisations' staff) as a fallback. There are 10 one-time recovery codes. Remembering the device for 30 days is
  optional.
  - The organisation owner can **require** two-factor for all staff, or for roles with money
    permissions. The superadmin can require it for platform staff, and it is on by default
    there *(my call)*.
  - Tenants and guests are not asked for two-factor.
- **Step-up check.** The existing `requireStepUp()` gets the authenticator as a method, and a
  10-minute window: sensitive actions ask again if the last check was more than 10 minutes
  ago. Added to the list it already covers:
  - releasing a payout or remittance;
  - changing payout accounts or payment channels;
  - creating API keys;
  - changing roles.
- **Maker–checker approvals.** Rules per organisation, for example "payouts above KES 50,000
  need a second approver" and "deposit refunds always need approval". The person who
  creates an item cannot approve it. Approvals are listed on the dashboard
  (`APPROVALS_PENDING`) and sent as push notifications.
- **Sessions.** The user sees their active sessions and devices (from `RefreshToken`) and can
  sign out of each. They are told about sign-ins from new devices. *Revised:* KodiHQ support
  can already see a person's signed-in device count and sign them out everywhere (Admin →
  People); this adds the person's own view.

### Data
`User.totpSecretEnc`, `User.twoFactorEnabledAt`, `RecoveryCode`, `TrustedDevice`, `ApprovalRule`,
and `ApprovalRequest` (entity, amount, requestedBy, decidedBy, status).

### Progress (2026-11-25)
- [x] Organisations can require a second code for staff: off, staff who handle money, or all
  staff (Settings → Organisation → Details; changing it needs a step-up code). Uses the SMS
  `ADMIN_2FA` code after a password sign-in.
- [x] Authenticator apps (TOTP) and recovery codes (slice 1: staff and KodiHQ staff set one up
  on the web account page; asked at every password sign-in, with the SMS or email code as a
  fallback; 10 one-time recovery codes; the app keeps using the sent code).
- [x] Remember the device for 30 days (slice 1: web only, not for KodiHQ staff; forgotten on
  request, when the authenticator is turned off, or after a password change).
- [x] Two-factor on by default for platform staff (slice 1: switched on by the migration).
- [x] Step-up: authenticator as a method, a 10-minute window (5 minutes today), and the added
  actions (payouts, remittances, payout accounts, API keys). (Slice 2: the authenticator code
  works without an SMS; one confirmation lasts 10 minutes; adding or changing paybills, tills and
  bank accounts, and approving or paying a remittance, now ask. Payouts and payout accounts
  already asked. API keys wait for phase 25.)
- [x] Maker–checker approvals and `APPROVALS_PENDING`. (Slice 3: per-organisation rules for
  remittances and deposit refunds, from an amount or for every one. When a rule applies, whoever
  approved a remittance can't record it paid, whoever sent a deposit statement can't approve it,
  and whoever approved a refund can't pay it. Approvals page, one "approvals waiting for you"
  dashboard item, and push notices to the people who can act. No separate `ApprovalRequest`
  table: remittances and settlements already record who asked and who decided.)
- [x] People see their own devices and sign each out (web account page, tenant profile, app).
- [x] Alerts for sign-ins from a new device (email, or SMS; plus an in-app notice).

---

## 14. Phase 27 — Visitors and gate passes [19]

### Why
Gated estates and apartments (often the same customers as phase 16) log visitors on paper
at the gate. A digital pass is a visible, daily-use feature that keeps residents in the app.

### Scope
- **Pre-registered visitors.** A resident (tenant or owner) creates a pass in the portal or
  app: the visitor's name and phone, the date or date range, and how many entries are
  allowed. The visitor gets an SMS with a QR code and a 6-digit code.
- **Gate app.** A new role, Guard, has a minimal web or mobile screen. The guard scans the QR
  code or types the code, checks the visitor's ID, and records entry and exit, with an
  optional car plate and photo.
- **Walk-in visitors.** The guard records the visitor, and the resident gets a push or SMS to
  approve or reject. If there's no answer in 3 minutes, the guard decides *(my call)*.
- **Deliveries and staff.** These are passes that repeat, for example a house help on weekdays
  or a regular delivery rider.
- **Logs and reports** per property: who was inside at a given time, visitor counts, and a
  CSV export. The log is kept 12 months *(my call; Legal to confirm)*.
- **Linked to phase 16:** an optional rule limits passes for units in arrears. It is off by
  default and needs a sensitive-wording review.

### Data
`VisitorPass` (code hash, QR token, validity, uses), `GateEvent`, and `Guard` (a membership with
the Guard role and assigned gates or properties).

### Progress (2026-11-25)
- [x] Pre-registered visitor passes (SMS with QR and code). *Done 2026-12-05 (slice 1):*
  switched on per property, off by default. Tenants and estate owners create passes in the
  web portal (one day to a week, 1–10 entries). The visitor gets a 6-digit code and a link to
  a QR pass, and the resident is told when they arrive. No ID numbers are stored.
- [x] Guard role and gate screen. *Done 2026-12-05 (slice 1):* a built-in Guard role
  (landlord and agency organisations) limited to its properties, and a phone-sized gate
  screen in the web app: type the code or scan the QR code, let in with an optional plate,
  and mark out. Wrong guesses are limited. Staff see passes and the gate log per property.
- [x] Walk-in approvals. *Done 2026-12-06 (slice 2):* the guard records a visitor with no
  pass, and every resident of the unit gets an in-app notification and an SMS link to let
  them in or turn them away. The first answer counts, for 30 minutes. With no answer in 3
  minutes, or straight away for an empty unit, the guard decides, and the log records who
  decided. Walk-ins enter once, on the day, and show in "Inside now" and the gate log. Also
  fixed in slice 2: a pass stops working once the resident who made it no longer lives there.
- [x] Repeating passes for deliveries and staff. *Done 2026-12-06 (slice 3):* a resident
  sets the days of the week, an hours window and an end date up to 90 days ahead; managers
  and owners can set one up for one of a unit's residents (a new "set up repeating passes"
  permission). The guard sees "not today" or "outside hours" with the schedule, and entries
  are counted per day, so two guards can't let in one too many.
- [x] Logs, reports and CSV export. *Done 2026-12-06 (slice 4):* owners and managers see who
  was inside a property at any moment (visitors who came in within the 24 hours before and
  hadn't left, plus a count of older entries never marked out), daily visitor counts per
  property, and download either report or the gate log (up to 92 days and 50,000 rows) as
  CSV. Every download is recorded. Nothing is deleted yet: deleting logs after 12 months
  waits for Legal.
- [x] Gate privacy and settings. *Done 2026-12-06 (slice 5):* guards and caretakers see
  visitors' phones masked to the last three digits (owners, managers and anyone who can see
  reports see them whole), and the gate screen drops walk-ins already turned away. The
  visitor's pass page says who uses their details and why, with an optional link to the
  estate's own privacy policy, and a resident is told when the office sets up a pass for them.
  A Gate section in the organisation's settings holds how long the guard waits before deciding
  a walk-in (3 minutes by default, 1–15) and whether CSV downloads need a reason, which is
  then recorded with the download. Built with defaults Legal can change later (owner's
  decision, 2026-12-06).
- [x] Keeping and deleting the gate log. *Done 2026-12-06 (slice 6):* every night at 01:50
  Nairobi time, gate events, walk-ins, passes and the gate notifications that name visitors
  are deleted once they are older than the organisation's setting:
  - 12 months by default; 6, 18, 24 or 36 months; or keep everything;
  - a visit still open at the cutoff, or a pass used since, is kept whole;
  - each organisation that loses records gets one audit row with counts only.

  The settings page warns before the period is shortened, and the gate reports say how long
  records are kept. Nothing is deleted before December 2027 at the default. Audit rows that
  keep walk-ins' car plates, and SMS logs that keep visitors' phones, need a platform-wide
  answer from Legal.
- [x] Arrears rule (phase 16). *Done 2026-12-07 (slice 7):* a resident who is behind on their
  own invoices for a unit, by more than the property's arrears threshold, can't create new
  visitor passes for that unit:
  - off unless the organisation switches it on in its Gate settings, and never on a property
    with no threshold;
  - only the resident's own invoices on that unit count, not the owner's or another
    occupant's;
  - passes already made, resend and cancel, walk-ins and the office's passes still work.

  The resident sees a neutral message the organisation can change; the guard and the visitor
  see nothing. Legal to review the rule and the default wording.
- [x] Visitor photos (off by default). *Done 2026-12-07 (slice 8):* when an organisation
  switches them on in its Gate settings, the guard can take one photo of a walk-in, or skip
  it, after showing the visitor a short notice:
  - the resident sees it only while they can still answer; staff who can see the gate log
    for that property see it until it's deleted;
  - it never goes out by SMS, push, export, report or audit row;
  - it is deleted every night once older than the setting (30 days by default; 7, 14, 60
    or 90), even if the organisation keeps the gate log for ever or has switched photos off.

  Legal to confirm the legal basis, the 30-day default and the notice wording.

---

## 15. Left behind — to be planned in due time

These items from the 2026-11-24 comparison are **not in this round**. They are **to be planned
in due time**: each gets its own spec when the owner schedules it. Where a phase above
depends on one of them, it leaves room for it but does not build it.

### Priority 1
- **[1] KRA eTIMS invoices and one-click iTax MRI filing.** Today the MRI report calculates
  the tax (7.5%, due on the 20th). What's left: eTIMS-compliant invoices (OSCU/VSCU
  integrator), the iTax upload file and PRN. Needs a KRA integrator account first.
  *To be planned in due time.*
- **[2] WhatsApp messaging** (invoices, receipts, reminders, payment links over the WhatsApp
  Business API). Needs a Meta Business Solution Provider. It would sit behind
  `NotificationsService` next to SMS. *To be planned in due time.*

### Priority 2
- **[7] Tenant screening and KYC:** IPRS ID check, CRB/credit check (Metropol, TransUnion),
  references and previous-landlord history. Phase 15 keeps space for it on the applicant.
  *To be planned in due time.*
- **[10] Smart and prepaid meters:** prepaid water and electricity tokens and smart-meter
  readings. Phase 19 keeps manual and OCR readings. *To be planned in due time.*

### Priority 3
- **[14] Card payments for guests** (Pesapal, Flutterwave or Paystack) for foreign guests
  without M-Pesa. *To be planned in due time.*

### Priority 4
- Nothing left behind; all of [15]–[19] are in this round.

### Also deferred inside chosen phases
- Two-way channel managers using the Airbnb and Booking.com APIs (phase 20 does iCal only).
- Demand-based dynamic pricing (phase 21 does rules only).
- Smart locks (phase 22).
- Reporting rent history to credit bureaus (phase 23).
- Voting and AGM tools for estates (phase 16).
- Sending records one by one (customers, invoices, payments, expenses) to QuickBooks and Xero.
  Phase 24 sends one daily summary journal instead. *Decided 2026-12-10 (owner):* it would send
  tenant and landlord names to outside ledgers, and can't run beside the daily summary.

---

## 16. Suggested order and open questions

**Order:**
1. 14 → 15 → 16 (priority 1).
2. 26 early, because the money flows in 14 and 18 rely on its approvals. It can be done in
   parallel.
3. 18 → 17 → 19.
4. 20 → 21 → 22.
5. 25 → 24 → 27 → 23. Phase 23 is last because it depends on partner agreements.

**Open questions for the owner**, each with a suggested answer *(revised)*:

| # | Question | Suggested answer |
|---|---|---|
| 1 | Default notice period and the rule for short notice (phase 14) | 30 days, set per organisation. Shorter notice is allowed, with rent billed to the end of the notice period unless staff waive it. |
| 2 | Should vacancies share the stays subdomain, or have their own (phase 15)? | Share it (`/rent`): one public site per organisation. |
| 3 | Service charges: quota or floor area by default; estates as their own organisation kind (phase 16)? | Quota (participation share) by default, floor area as an option. Estates are a mode per property (`Property.mode`), not an organisation kind. |
| 4 | Legal sign-off on OTP e-signatures (17), guest IDs and visitor logs (22, 27), partner products (23), applicant data (15) | Treat Legal's sign-off as a gate before launch for each of these phases. |
| 5 | Partners for phase 23; first accounting target (phase 24) | Partners: the owner's call. Accounting: QuickBooks Online first (more common among Kenyan SMEs); confirm with a few agencies. |
| 6 | Should two-factor be required for money roles from day one (phase 26)? | Yes for staff who release payouts and remittances. Most of the code checks exist already, so it costs little. |

**Phase 26 is smaller than it looks**, because the step-up and admin codes exist (see §13).

---

## 17. Mobile catch-up (added 2026-12-15)

### Why
Phases 17 to 27 were built for the web only, and the Flutter app has had no new feature since
3 December. The audit of 2026-12-14 listed what the app is missing. Plan:
`docs/plans/2026-12-15-mobile-catch-up-plan.md`.

### Progress (2026-12-15)
- [x] Visitor passes for residents: passes, repeating passes and walk-in answers in the app.
  *Done 2026-12-15 (slice 1):*
  - **Visitors screen** in tenant mode, from More when a home has passes switched on. It
    follows the home switcher, one section per account.
  - **Passes:** create, including repeating passes, with the web's checks; copy the code or
    link; resend; cancel after a confirmation.
  - **"At the gate now":** "Let in" or "Turn away", with the visitor's photo held in memory
    only. It reloads every 10 seconds while the screen is open.
  - **Notification taps:** the four visitor notifications open the screen.
  - **What changes:** the app only, with no backend change. It reaches residents with the
    next app release.
- [x] The gate screen for guards and caretakers in the app.
  *Done 2026-12-15 (slice 2):*
  - **Who lands where:** a guard-only account opens straight on the gate screen, with the
    account menu. Caretakers and managers open it from "Gate" under More.
  - **Passes:** type the 6-digit code or scan the QR code (`mobile_scanner`), see the web's
    result card with the phone masked, and "Let in" with an optional plate.
  - **Walk-ins:** the form with an optional camera-only photo, uploaded only on save; cards
    with the countdown, the guard's decision and "Let in". They reload every 5 seconds while
    one is waiting.
  - **Inside now,** with "Left" for each visitor.
  - **What changes:** the app only, with no backend change. It reaches guards with the next
    app release.
- [x] Work orders and repairs: staff work orders, tenant repair progress and ratings, owner
  approvals. *Done 2026-12-15 (slices 3a and 3b).*
  **Staff (3a):**
  - **The "Assign vendor" fix:** on a job with unfinished work orders, the vendor picker is
    replaced by "This job has work orders", so "Send job" no longer fails.
  - **Work orders on a job:** the list and a "New work order" form (vendor, instructions,
    quote or fixed price, send now or save a draft).
  - **A work order:**
    - the quote, updates and photos;
    - send it, ask the landlord, or approve the quote;
    - record the landlord's answer;
    - reject the quote, send it back, or cancel;
    - copy the vendor link or make a new one;
    - rate the vendor.

    Each button follows the server's permissions and approval limits.
  - **Verify in the app** bills the owner for the full approved amount; other billing stays
    on the web.

  **Tenants and owners (3b):**
  - **Tenants:**
    - each repair shows its stage (Reported → Arranged → Under way → Being checked →
      Resolved), "Late", the repairer and the target date;
    - a resolved repair can be rated once, within 30 days.
  - **Owners:** "Repairs to approve" on the overview, across every landlord account they
    own. They can approve with an optional note or decline with a reason, and see the 5
    latest decisions.
- [x] Guest reviews, guest ratings and the pre-arrival form for hosts.
  *Done 2026-12-15 (slice 4):*
  - **Arrival details on a booking:** arrival time, car and each guest's masked ID. Staff
    with `guests:update` can show full ID numbers and view ID photos, kept in memory only.
  - **Rate this guest** after a completed stay or a no-show. A rating of 1 or 2 stars offers
    "Review before booking".
  - **Reviews on a listing:** stars, categories, comment, KodiHQ's moderation status, and
    replying and reporting.
- [x] Lease signing and renewal links in the app.
  *Done 2026-12-15 (slice 5):*
  - **Notification taps:** `/l/…` and `/o/…` links open the signing or offer page in the
    in-app browser.
  - **Tenant home:** "Your lease renewal offer" and "You have a lease to sign" cards.
  - **Staff tenant screen:** a Lease card per current unit with each signing request and
    renewal offer, and "Resend SMS" for open requests. Sending, counter-signing and the
    PDFs stay on the web.
- [x] Host setup: calendar feeds, seasons and promo codes.
  *Done 2026-12-15 (slice 6):*
  - **On a listing:** the calendar link to copy, calendars from other sites with their sync
    status, errors and "Sync now", a link to copy for each site, special date prices and
    seasons.
  - **Promo codes:** a read-only screen from More.
  - **Setting any of them up stays on the web.** The app only, with no backend change.
- [x] The iOS app builds with Xcode 27.2.
  *Done 2026-12-16:* the Podfile raises every pod's minimum iOS version to the app's 15.5,
  because Xcode 27.2 refuses pods below iOS 15. No app code changes. The release and debug
  builds both succeed. CI doesn't build iOS.
