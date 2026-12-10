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
    }
  }
}
```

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

Returns the referral's current status, reference, link, message, and timestamps. Tenant personal data is not returned again.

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
- Allowed transitions: `PENDING` or `SENT` → `APPROVED` | `DECLINED` | `EXPIRED`; `APPROVED` → `EXPIRED`.
- Repeating the current status returns `200` with no change.
- If the tenant withdrew consent before a decision, returns `409 REFERRAL_WITHDRAWN`.
