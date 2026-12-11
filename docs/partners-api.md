# KodiHQ Partner API (`/api/partners/v1`)

Server-to-server API for licensed financial partners integrated with KodiHQ (Phase 23).

## Authentication & rate limits

- Send your partner API key in `Authorization: Bearer kpp_<token>`.
- Keys are issued by a KodiHQ superadmin and shown once. Only enabled `API` partners can authenticate.
- Rate limit: **60 requests per minute** per partner.
- A partner can only access its own referrals; any other referral ID returns `404`.
- Errors use KodiHQ's standard `{ "error": { "code", "message", "details?" }, "requestId" }` envelope.

## Outgoing webhooks (KodiHQ → Partner)

KodiHQ posts JSON over HTTPS to your configured endpoint with:

- `X-KodiHQ-Signature: t=<unixSeconds>,v1=<hmacSha256Hex>` computed over `<unixSeconds>.<rawBody>` using your signing secret.
- `X-KodiHQ-Event`: `referral.created` or `referral.consent_withdrawn`.
- `X-KodiHQ-Delivery`: delivery identifier.

### `referral.created`

```json
{
  "type": "referral.created",
  "id": "019...",
  "product": "RENT_ADVANCE",
  "data": {
    "fullName": "Amina Ochieng",
    "phone": "+254712345678",
    "email": "amina@example.com",
    "organizationName": "Kilimani Homes",
    "county": "Nairobi",
    "amountDueMinor": 3500000,
    "dueDate": "2026-12-05",
    "monthlyRentMinor": 3500000,
    "paymentHistory12m": {
      "invoices": 12,
      "paidOnTime": 10,
      "paidLate": 1,
      "unpaid": 1
    },
    "payTo": [
      { "kind": "MPESA_PAYBILL", "paybill": "522522", "account": "T00001" },
      {
        "kind": "BANK_ACCOUNT",
        "bankName": "KCB",
        "accountNumber": "1234567890",
        "accountName": "Kilimani Homes Ltd",
        "reference": "T00001"
      }
    ]
  }
}
```

To disburse an approved rent advance, pay into the paybill or bank account in `payTo`, with the account number given, then report the M-Pesa code or bank reference using `POST /api/partners/v1/referrals/:id/payment`.

#### `DEPOSIT_FINANCING`

For `product: "DEPOSIT_FINANCING"` (move-in security deposit financing), `data` carries the deposit and lease details instead of 12-month payment history:

```json
{
  "type": "referral.created",
  "id": "019...",
  "product": "DEPOSIT_FINANCING",
  "data": {
    "fullName": "Amina Ochieng",
    "phone": "+254712000001",
    "email": "amina@example.com",
    "organizationName": "Kilimani Estates",
    "county": "Nairobi",
    "amountDueMinor": 5000000,
    "depositMinor": 5000000,
    "dueDate": "2027-01-01",
    "moveInDate": "2027-01-01",
    "monthlyRentMinor": 2500000,
    "leaseEndDate": "2027-12-31",
    "payTo": [{ "kind": "MPESA_PAYBILL", "paybill": "522522", "account": "T00042" }]
  }
}
```

Disbursement, status updates, and payment reporting (`POST /api/partners/v1/referrals/:id/payment`) work identically to `RENT_ADVANCE`: pay into the paybill or bank account in `payTo` with the tenant's account number, then report the M-Pesa code or bank reference. `amountDueMinor` is the deposit still owed and caps the reportable payment amount.

#### `CONTENTS_INSURANCE`

For `product: "CONTENTS_INSURANCE"` (tenant home contents insurance), referrals are tied to an active tenancy rather than an invoice. `data` carries the tenant's contact details and home details (never an ID number or payment history):

```json
{
  "type": "referral.created",
  "id": "019...",
  "product": "CONTENTS_INSURANCE",
  "data": {
    "fullName": "Amina Ochieng",
    "phone": "+254712000001",
    "email": "amina@example.com",
    "organizationName": "Kilimani Estates",
    "propertyName": "Kilimani Heights",
    "location": "Argwings Kodhek Rd",
    "county": "Nairobi",
    "unitNumber": "A1",
    "monthlyRentMinor": 2500000,
    "tenancyStartDate": "2027-01-01"
  }
}
```

After approving the referral via `POST /api/partners/v1/referrals/:id/status`, report the issued policy using `POST /api/partners/v1/referrals/:id/policy`. Payment reporting (`/payment`) does not apply to insurance referrals and returns `409 PAYMENT_NOT_APPLICABLE`.

#### `RENT_GUARANTEE_INSURANCE`

For `product: "RENT_GUARANTEE_INSURANCE"` (landlord rent-guarantee insurance), **the organisation is the insurer's customer and policyholder** (`organizationPhone` and `organizationEmail` are the organisation's business contact details — never a staff member's details, and never the tenant's ID number). Referrals are created once the tenant agrees to the organisation's request:

```json
{
  "type": "referral.created",
  "id": "019...",
  "product": "RENT_GUARANTEE_INSURANCE",
  "data": {
    "fullName": "Amina Ochieng",
    "phone": "+254712000001",
    "email": "amina@example.com",
    "organizationName": "Kilimani Estates",
    "organizationPhone": "+254700000000",
    "organizationEmail": "office@kilimani.example",
    "propertyName": "Kilimani Heights",
    "location": "Argwings Kodhek Rd",
    "county": "Nairobi",
    "unitNumber": "A1",
    "monthlyRentMinor": 2500000,
    "tenancyStartDate": "2026-01-01",
    "leaseEndDate": "2027-12-31",
    "paymentHistory12m": {
      "invoices": 12,
      "paidOnTime": 11,
      "paidLate": 1,
      "unpaid": 0
    }
  }
}
```

Status updates (`/status`), policy reporting (`/policy`), and policy cancellation (`/policy/cancel`) work identically to `CONTENTS_INSURANCE`. The approval `link` is shown to the organisation on the tenancy. `/payment` returns `409 PAYMENT_NOT_APPLICABLE`.

#### `LANDLORD_FINANCING`

For `product: "LANDLORD_FINANCING"` (landlord rent advance for agencies), **the borrower is the landlord** (not a tenant). There is no `payTo`: the lender deals with the landlord directly and pays the landlord directly. ID numbers, KRA PINs, payout details, tenant details, and staff details are never sent.

`data.repayment` is `"DIRECT"` (landlord repays the lender directly) or `"FROM_REMITTANCES"` (the agency deducts instalments from the landlord's `TO_LANDLORD` remittances and pays the lender):

```json
{
  "type": "referral.created",
  "id": "019...",
  "product": "LANDLORD_FINANCING",
  "data": {
    "fullName": "Wanjiru Holdings Ltd",
    "landlordKind": "COMPANY",
    "phone": "+254712000002",
    "email": "accounts@wanjiru.example",
    "agencyName": "Kilimani Estates",
    "agencyPhone": "+254700000000",
    "agencyEmail": "office@kilimani.example",
    "requestedAmountMinor": 50000000,
    "managedSince": "2025-03-01",
    "properties": 2,
    "units": 18,
    "occupiedUnits": 16,
    "remittances12m": [
      { "period": "2026-11", "netMinor": 41000000 },
      { "period": "2026-10", "netMinor": 39500000 }
    ],
    "repayment": "FROM_REMITTANCES"
  }
}
```

Report your decision via `/status` and disbursement via `/payment` (amount capped at `requestedAmountMinor`, no payment matching in KodiHQ). When `repayment` is `"FROM_REMITTANCES"`, report the monthly repayment plan via `POST /api/partners/v1/referrals/:id/repayment-plan`. `/policy` returns `409 POLICY_NOT_APPLICABLE`.

### Repayment webhooks (`FROM_REMITTANCES` only)

Each event includes `id` (the referral id) and `eventId` (the unique delivery id for deduplication), signed with `X-KodiHQ-Signature`:

- **`referral.repayment_deducted`**: sent when a remittance with a deduction is paid:
  `{ "type": "referral.repayment_deducted", "id": "019...", "eventId": "019...", "amountMinor": 10000000, "period": "2027-01", "remittanceNumber": "REM-2027-000001", "collectedMinor": 10000000, "remainingMinor": 40000000 }`
- **`referral.repayment_paid`**: sent when the agency records payment of a deducted instalment to the lender:
  `{ "type": "referral.repayment_paid", "id": "019...", "eventId": "019...", "amountMinor": 10000000, "reference": "SJR4XK2L9P", "paidAt": "2027-01-06" }`
- **`referral.repayment_stopped`**: sent when the landlord withdraws consent and the lender's `withdrawalStopsDeductions` setting is `true`. Deductions stop from the next remittance drafted and the landlord repays the lender directly. When `withdrawalStopsDeductions` is `false`, deductions continue until repaid and only `referral.consent_withdrawn` is sent.

### `referral.consent_withdrawn`

Sent whenever a tenant withdraws consent for a referral that was already delivered to you:

```json
{
  "type": "referral.consent_withdrawn",
  "id": "019..."
}
```

## Endpoints (Partner → KodiHQ)

### `GET /api/partners/v1/referrals/:id`

Returns the referral's current status, reference, link, message, timestamps, reported `payment` (`amount`, `reference`, `paidAt`, `reportedAt`), `policy` (`policyNumber`, `coverStart`, `coverEnd`, `premium`, `sumInsured`, `cancelledOn`, `status`), `commission` (`amount`, `source`), and `received` (`true` once KodiHQ links the incoming tenant payment, `false` otherwise). Tenant personal data, receipt numbers, and invoice allocations are never returned.

### `POST /api/partners/v1/referrals/:id/status`

Report your decision on a referral.

```json
{
  "status": "APPROVED",
  "reference": "LEND-2026-0042",
  "link": "https://partner.example/accept/LEND-2026-0042",
  "message": "Approved for KES 35,000. Complete KYC on our site."
}
```

- `status`: `"APPROVED" | "DECLINED" | "EXPIRED"`.
- `link`: optional, must be an `https://` URL (max 2,048 characters).
- `message`: optional plain text shown to the tenant (max 280 characters).
- Allowed transitions: `PENDING` or `SENT` → `APPROVED` | `DECLINED` | `EXPIRED`; `APPROVED` → `EXPIRED`. Once `PAID` or `ISSUED`, the status cannot be changed.
- Repeating the current status returns `200` with no change.
- If the tenant withdrew consent before a decision, returns `409 REFERRAL_WITHDRAWN`.

### `POST /api/partners/v1/referrals/:id/payment`

Report a disbursement after paying into the paybill or bank account in `payTo` with the tenant's account number given.

```json
{
  "amount": 2500000,
  "reference": "SJR4XK2L9P",
  "paidAt": "2026-12-10",
  "commission": 37500
}
```

- `amount`: minor units (cents), `> 0` and `<= amountDueMinor` (for `RENT_ADVANCE` / `DEPOSIT_FINANCING`) or `<= requestedAmountMinor` (for `LANDLORD_FINANCING`) from the referral.
- `reference`: 6 to 40 characters (`A-Z`, `0-9`, `-`), stored upper-cased.
- `paidAt`: `YYYY-MM-DD` (Africa/Nairobi), not in the future and not before the referral's creation date.
- `commission`: optional minor units (`0` to `amount`). When omitted, computed from the configured revenue share (`amount * revenueShareBps / 10000`, rounded half up).
- Allowed only from `APPROVED` (any other status returns `409 REFERRAL_NOT_APPROVED`).
- Repeating the exact same `amount` and `reference` returns `200` with no change; a different `amount` or `reference` returns `409 PAYMENT_ALREADY_REPORTED`.
- Not applicable to insurance referrals (`409 PAYMENT_NOT_APPLICABLE`).

### `POST /api/partners/v1/referrals/:id/policy`

Report an issued insurance policy for an approved `CONTENTS_INSURANCE` referral. Moves the referral to `ISSUED` (final).

```json
{
  "policyNumber": "POL-2026/001",
  "coverStart": "2026-12-10",
  "coverEnd": "2027-12-09",
  "premium": 120000,
  "sumInsured": 50000000,
  "commission": 18000
}
```

- `policyNumber`: 1 to 60 characters (`A-Z`, `0-9`, `-`, `/`), stored upper-cased.
- `coverStart`, `coverEnd`: `YYYY-MM-DD`; `coverEnd` must be after `coverStart` and at most 2 years later.
- `premium`: minor units (cents), `> 0`.
- `sumInsured`: optional minor units, `> 0`.
- `commission`: optional minor units (`0` to `premium`). When omitted, computed from the configured revenue share (`premium * revenueShareBps / 10000`, rounded half up).
- Only applicable to insurance referrals; calling on a loan referral returns `409 POLICY_NOT_APPLICABLE`.
- Allowed only from `APPROVED` (any other status returns `409 REFERRAL_NOT_APPROVED`).
- Repeating the exact same policy report returns `200` with no change; a different report returns `409 POLICY_ALREADY_REPORTED`.

### `POST /api/partners/v1/referrals/:id/policy/cancel`

Record cancellation of an issued insurance policy.

```json
{
  "cancelledOn": "2027-03-15"
}
```

- `cancelledOn`: `YYYY-MM-DD`, must fall within `[coverStart, coverEnd]` (otherwise `422`).
- Only applicable to insurance referrals with an issued policy (`409 POLICY_NOT_APPLICABLE` / `409 POLICY_NOT_ISSUED`).
- Repeating the exact same `cancelledOn` returns `200` with no change; a second cancellation with a different date returns `409 POLICY_ALREADY_CANCELLED`.
- Commission recorded on issue is not modified on cancellation.

### `POST /api/partners/v1/referrals/:id/repayment-plan`

Report or update the monthly repayment plan for a `PAID` `LANDLORD_FINANCING` referral with `repayment: "FROM_REMITTANCES"`.

```json
{
  "installment": 10000000,
  "total": 55000000,
  "startPeriod": "2027-01"
}
```

- `installment`, `total`: minor units (whole shillings, multiples of 100), `0 < installment <= total <= 3 × paidAmount`.
- `startPeriod`: `YYYY-MM`, between 1 and 3 months after the payment month.
- Not applicable to `DIRECT` or unpaid referrals (`409 REPAYMENT_PLAN_NOT_APPLICABLE`).
- Repeating the exact same plan returns `200` with no change. Replacing an `ACTIVE` plan applies from the next remittance drafted; `total` cannot be lower than `collectedMinor + pendingMinor` (deductions on open `DRAFT`/`APPROVED`/`SENDING` remittances), otherwise `422`.

### `POST /api/partners/v1/referrals/:id/repayment-plan/end`

End an `ACTIVE` repayment plan from the next remittance drafted.

```json
{
  "reason": "REPAID"
}
```

- `reason`: `"REPAID"` or `"OTHER"`.
- Moves `ACTIVE` → `ENDED`; repeating on an already `ENDED` plan returns `200` with no change.

#### Automatic M-Pesa lender payments

Agencies with automatic M-Pesa lender payments turned on send each deducted repayment directly from their M-Pesa shortcode to the lender's configured paybill and account reference after the landlord's remittance is paid. When Safaricom confirms the B2B payment, KodiHQ marks the repayment paid and delivers the standard `referral.repayment_paid` webhook with the M-Pesa receipt as `reference`.
