# Phase 16 spike: how to bill unit owners

Date: 2026-12-01. Author: Claude (code reading only, nothing built).

The roadmap (§3, phase 16) gives two ways to bill an owner for service charges:

1. **A billing account per unit owner:** a tenant-like billing record plus a standing
   "ownership" tenancy on the unit, flagged so it never counts as occupancy.
2. **A general payer:** make `Invoice.tenancyId`, `Invoice.tenantId` and `Payment.tenantId`
   optional and add an owner payer everywhere they are read.

## Recommendation

**Option 1, with an explicit `Tenancy.kind` column (`OCCUPANCY` default, `OWNERSHIP`), and
"who pays" shipped in the same slice as ownership tenancies.**

Option 1 keeps everything that hangs off a tenant working for owners unchanged:
- the paybill account code (`Tenant.code`) and M-Pesa matching by code or phone;
- credit balance (`Tenant.creditBalance`) and payment allocation;
- statements, receipts, reminders, late fees and the "reminders off" switch;
- the portal, including STK pay.

What it risks is code that reads "a current tenancy" as "someone lives here". Those reads
are listed below, and they are a known, finite set (about 30 places in 15 files). Option 2
instead changes the shape of the two most-used records in the system. Every place that
assumes an invoice or payment has a tenant would need a second path:
- the backend modules below;
- about 140 frontend references in invoice, payment, receipt and statement code;
- the tenant portal, which is keyed by tenant throughout.

## What the code says

### Billing is tenant-shaped end to end
- `Invoice.tenancyId`, `Invoice.tenantId` and `Payment.tenantId` are required
  (`prisma/schema.prisma`).
- One live MONTHLY invoice per tenancy per period (`invoices_one_live_per_tenancy_period`).
  An ownership tenancy simply gets its own.
- Payments carry the credit balance on `Tenant`, and the portal's pay flow is keyed by tenant.
- Things that already work by **property**, not tenant, so they behave the same under both
  options:
  - the agency landlord ledger (`landlord-ledger.service.ts` `onAllocated`, which credits the
    property's landlord);
  - commission;
  - expenses.
- The rental income tax (MRI) report only counts `RENT` lines on residential properties
  (`reports.service.ts:810`). Owner invoices with no rent line can't leak into it.

### Leaks under option 1 (each needs `kind: 'OCCUPANCY'` or an explicit decision)

**Hard blockers. These must change in the first slice:**

1. **One current tenancy per unit** is a database rule (`tenancies_one_current_per_unit`,
   migration `20261027162943_portfolio`) and is checked again in `moveIn`
   (`tenancies.service.ts:271`, plus the "no overlap with the last tenancy" check after it).
   An ownership tenancy would stop anyone moving in. The index and both checks must apply to
   `OCCUPANCY` only.
2. **Charges are billed to every current tenancy on the unit.** `InvoiceBuilder.monthly`
   (`invoice-builder.ts:96`) adds every active charge of the property, plus the unit's
   meter readings. With an owner and a tenant on the same unit, water and service charge
   would be billed twice. `ChargeType.billTo` (owner / occupant / occupant, falling back to
   the owner) has to route each line, so it can't be a later slice.
3. **Rent line.** The same builder always adds a `RENT` line (`invoice-builder.ts:111`). An
   ownership tenancy must have no rent line, not a zero one.
4. **M-Pesa by unit reference** (`inbound.service.ts:280–297`). A payment with account
   `SC-A4` goes to `unit.tenancies[0]`, the first current tenancy. With two tenancies it
   could land on either person. Rule needed: the occupant, or the owner when there is no
   occupant. Codes (`T…`) and phone matching stay as they are.

**Counts and lists that would treat an owner as an occupant:**

| Where | What goes wrong |
|---|---|
| `units.service.ts:33, 135, 154, 264` | unit shows occupied; "vacant" filter, unit delete guard |
| `properties.service.ts:216` (raw SQL) | property occupancy figures |
| `reports.service.ts` `today` 154–194, `actionItems` 415–522, `arrears` 646–705, `occupancy` 718–760, `vacancies` 1035–1145 | dashboard items (unbilled, move-outs, notices, leases expiring, deposits, final bills), occupancy and vacancy reports |
| `vacancies.service.ts` publish check, move-in hook | an owned unit couldn't be listed for rent |
| `tenants.service.ts:46–48, 164` | owners listed as current tenants |
| `tenancies.service.ts:191–200, 377, 391, 524, 812` | tenancy lists and counts, notice, move-out |
| `maintenance.service.ts:357, 452`, `task-pushes.service.ts:118` | who reported a job and who is told about it |
| `broadcasts.service.ts:53` | owners included in "message all tenants" |
| `tenant-portal.service.ts:609`, `tenant-accounts.service.ts:63, 142`, `tenancy-visibility.ts` | portal shows notice, inspections, lease, deposit and payment certificate for an ownership tenancy |
| `sessions.service.ts:399, 545, 754` | portal session scope (fine to include owners; check wording) |
| `deposit-settlement`, `final-bills.service.ts`, `rent-changes.service.ts`, `inspections` | deposit, final bill, rent change and inspections make no sense for ownership |
| `invoice-run.service.ts:71`, `invoice-issuer.ts:183` | which tenancies are billed (must include ownership; rent-free) |
| `platform-billing.service.ts:57` (raw SQL) | **KodiHQ's own price per occupied unit:** see the questions below |
| `platform-reports.service.ts` | platform occupancy figures |
| `payment-certificates.service.ts` | rent-payment certificate would count service charges |

How to keep this safe:
- one shared `OCCUPYING` filter (`kind: 'OCCUPANCY'`, status ACTIVE or NOTICE) used
  everywhere above, instead of a new inline condition at each site;
- one "estate fixture" e2e suite with an owner-only unit, an owner plus tenant, and an
  owner-occupier. It runs every report, dashboard item, list, the invoice run, M-Pesa
  matching and the portal, and checks that the owner-only unit stays vacant and nothing is
  billed twice.

A Prisma extension that hides ownership tenancies by default looks tempting, but it doesn't
cover nested filters and includes (`units.tenancies`, `reports` includes), so it's not used.

### Gaps either option has
- **Company owners.** `Tenant` has `firstName`/`lastName` only. A company owning units (common
  with developers) needs a name field for companies, like `Landlord.kind`.
- **Quota per unit.** It belongs on the ownership (one owner can own two units with different
  quotas): `Tenancy.quotaBps` (or a small `UnitOwnership` table), not on the person.
- **Apportionment.** Today a FIXED charge has one amount for every unit. Budgets split by
  quota, area or equal shares need a per-unit amount (for example a `ChargeUnitAmount` row per
  unit, recalculated when the budget changes). The builder reads that instead of
  `ChargeType.amount`.
- **Owner portal.** The roadmap says "the existing owner portal gains a statement per unit".
  That portal (`agency/owner.service.ts`) is the **landlord's**. Under option 1 a unit owner
  is billed as a tenant and pays through the **tenant portal**. That portal needs an
  ownership view: unit and fund statements and shared documents, with notice, deposit,
  inspections and payment certificate hidden. The landlord portal stays for the estate's
  client (residents' association or developer).

## Questions for the owner before the plan

1. **KodiHQ pricing.** Organisations pay per occupied unit (`occupiedUnits`, distinct units
   with a tenancy). Should an estate unit that is billed service charge count as a billable
   unit even when no one lives in it? (Simplest: yes, a unit billed for anything counts once.)
2. **Owner-occupiers.** If the owner lives in the unit, there's just the ownership tenancy,
   and "occupant, falling back to the owner" bills them for utilities too. OK?
3. **Owners in the portal.** Unit owners use the tenant portal, which shows them as
   "Owner" with their units, statements and fund statements. The landlord portal stays as
   it is. OK?

### Owner's answers (2026-12-01)

1. **Pricing: an estate unit counts once.** A unit counts as one billable unit when anyone is
   billed for it: an owner, a tenant or both. `occupiedUnits` already counts distinct units
   with any current tenancy, so its raw SQL counts ownership tenancies with no change. Keep it
   that way on purpose, add a comment, and cover it with a test.
2. **Owner-occupiers get two tenancies.** The owner has an `OWNERSHIP` tenancy and an
   `OCCUPANCY` tenancy on the same unit, under the same `Tenant` record. So:
   - every occupancy report treats the unit as let;
   - "occupant" charges go on the occupancy invoice;
   - M-Pesa by unit reference goes to the occupant, who is the same person.

   This needs an occupancy tenancy with **no rent**: the move-in form must allow rent 0 when
   the tenant owns the unit, and the builder skips a zero `RENT` line. Check how the move-in
   invoice, deposit and late fees handle rent 0.
3. **Owners use the tenant portal, in an owner view.** It shows "Owner", their units, unit
   and fund statements, and shared documents. Notice, deposit, inspections and the rent
   payment certificate are hidden for ownership tenancies. The landlord portal is unchanged.

## Suggested slices (for the phase 16 plan)

1. Estate mode and owners:
   - `Property.mode`;
   - `Tenancy.kind` and quota;
   - company name on `Tenant`;
   - the `OCCUPYING` filter applied at every site above;
   - `ChargeType.billTo` routing and no rent line for ownership;
   - the M-Pesa unit-reference rule;
   - the estate fixture suite;
   - web screens for owners on a unit.
2. Funds, ledger, budgets and apportionment:
   - `Fund`, `FundBudget`, `FundLedgerEntry`;
   - `ChargeType.fundId` and `Expense.fundId`;
   - per-unit amounts.
3. Special levies with instalments.
4. The owner view in the tenant portal: unit and fund statements, shared documents; plus the
   arrears flag for phase 27.
