import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { addDays, periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { UploadsService } from '../src/modules/files/uploads.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { leaseSigningTokenContext } from '../src/modules/portfolio/tenancies/lease-signing.rules.js';
import { renewalOfferTokenContext } from '../src/modules/portfolio/tenancies/renewal-offers.rules.js';
import { applyRenewal } from '../src/modules/portfolio/tenancies/renewal-apply.js';
import { DB, type Db } from '../src/prisma/prisma.module.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

function extractPdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  let idx = 0;
  while (true) {
    const start = raw.indexOf('stream', idx);
    if (start === -1) break;
    let bodyStart = start + 6;
    if (raw[bodyStart] === '\r' && raw[bodyStart + 1] === '\n') bodyStart += 2;
    else if (raw[bodyStart] === '\n') bodyStart += 1;
    const end = raw.indexOf('endstream', bodyStart);
    if (end === -1) break;
    const chunk = pdf.subarray(bodyStart, end);
    let streamText = chunk.toString('latin1');
    try {
      streamText = inflateSync(chunk).toString('latin1');
    } catch {
      // keep raw
    }
    let decoded = '';
    for (const m of streamText.matchAll(/\(([^()]*)\)|<([0-9A-Fa-f]{2,})>/g)) {
      if (m[1] !== undefined) decoded += m[1].replace(/\\([()\\])/g, '$1');
      else if (m[2] !== undefined) decoded += Buffer.from(m[2], 'hex').toString('latin1');
    }
    parts.push(decoded);
    idx = end + 9;
  }
  return parts.join('\n');
}

function addMonthsPeriod(period: string, months: number): string {
  const [y, m] = period.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1 + months, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function addDaysStr(ymd: string, days: number): string {
  return formatDateOnly(addDays(parseDateOnly(ymd), days));
}

describe('Phase 17 slice 4: renewal offers and reminders (e2e)', () => {
  let t: TestApp;
  let cipher: FieldCipher;
  let uploads: UploadsService;
  let admin: Session;
  let owner: Session;
  let ownerPhone: string;
  let orgId: string;
  let propId: string;
  let activeTemplateId: string;
  let archivedTemplateId: string;
  let seq = 910000;

  const jobsSecret = 'renewal-reminders-test-secret-0123456789abcdef';
  const today = todayInNairobi();
  const futurePeriod = addMonthsPeriod(periodOf(today), 3);

  const nextPhone = () => `+2547${String(++seq).padStart(8, '0')}`;

  const post = (
    path: string,
    body: object,
    status = 200,
    s: Session = owner,
    extraHeaders: Record<string, string> = {},
  ) => {
    const req = t.http().post(`/api/v1${path}`).set(auth(s));
    for (const [k, v] of Object.entries(extraHeaders)) req.set(k, v);
    return req.send(body).expect(status);
  };

  const get = (path: string, status = 200, s: Session = owner) =>
    t.http().get(`/api/v1${path}`).set(auth(s)).expect(status);

  const patch = (path: string, body: object, status = 200, s: Session = owner) =>
    t.http().patch(`/api/v1${path}`).set(auth(s)).send(body).expect(status);

  async function makeTenancy(opts?: {
    startDate?: string;
    leaseEndDate?: string | null;
    withPortal?: boolean;
  }) {
    const n = ++seq;
    const phone = nextPhone();
    const uRes = await post(
      '/units',
      { propertyId: propId, number: `RO-${n % 10000}`, floor: 1, rentAmount: 35_000_00 },
      201,
    );
    const unitId = uRes.body.data.id as string;

    const tenantRes = await post(
      '/tenants',
      {
        firstName: `Renew${n % 10000}`,
        lastName: 'Tenant',
        phone,
        email: `renew.${n}@offers.invalid`,
      },
      201,
    );
    const tenantId = tenantRes.body.data.id as string;

    const leaseEnd = opts?.leaseEndDate === undefined ? addDaysStr(today, 30) : opts.leaseEndDate;
    const startDate = opts?.startDate ?? addDaysStr(today, -300);

    const tenRes = await post(
      '/tenancies',
      {
        unitId,
        tenantId,
        startDate,
        ...(leaseEnd ? { leaseEndDate: leaseEnd } : {}),
        rentAmount: 35_000_00,
        depositHeld: 35_000_00,
      },
      201,
    );
    const tenancyId = tenRes.body.data.id as string;

    let portalSession: Session | null = null;
    if (opts?.withPortal) {
      await post(`/tenants/${tenantId}/portal-access`, {}, 200);
      await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
      const verify = await t
        .http()
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: lastCode(phone) })
        .expect(200);
      portalSession = {
        token: verify.body.data.accessToken as string,
        refreshCookie: null,
        body: verify.body.data,
      };
    }

    return { tenancyId, tenantId, unitId, phone, leaseEnd, portalSession };
  }

  async function offerToken(offerId: string): Promise<string> {
    const row = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: offerId } });
    return cipher.decrypt(row.tokenEnc, renewalOfferTokenContext(row.orgId));
  }

  beforeAll(async () => {
    process.env.JOBS_SHARED_SECRET = jobsSecret;
    t = await createTestApp();
    await resetDb(t.prisma);
    cipher = t.app.get(FieldCipher);
    uploads = t.app.get(UploadsService);

    const adminEmail = 'ro-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    ownerPhone = nextPhone();
    const onboarded = await onboardOrg(t, admin, {
      name: 'Renewal Estates',
      kind: 'LANDLORD',
      ownerEmail: 'ro-owner@hodi.invalid',
      ownerPhone,
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    const pRes = await post(
      '/properties',
      { code: 'RNE', name: 'Renewal Court', county: 'Nairobi', location: 'Lavington' },
      201,
    );
    propId = pRes.body.data.id;

    // Create an active and an archived lease template
    activeTemplateId = (
      await post(
        '/lease-templates',
        { name: 'Renewal Standard', clauses: ['Rent is {{rent}} for unit {{unit.number}}.'] },
        201,
      )
    ).body.data.id;

    archivedTemplateId = (
      await post('/lease-templates', { name: 'Old Template', clauses: ['Old clause.'] }, 201)
    ).body.data.id;
    await post(`/lease-templates/${archivedTemplateId}/archive`, {}, 200);
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 4: Offer creation, SMS, refusals, and /renew blocked ──
  it('creates an offer in window, texts tenant, enforces refusals, and blocks /renew (test 4)', async () => {
    outbox.length = 0;
    const { tenancyId, phone, leaseEnd } = await makeTenancy({
      leaseEndDate: addDaysStr(today, 30),
    });
    const newEnd = addDaysStr(leaseEnd!, 365);

    const created = (
      await post(
        `/tenancies/${tenancyId}/renewal-offers`,
        {
          newLeaseEndDate: newEnd,
          newRent: 40_000_00,
          effectivePeriod: futurePeriod,
          leaseTemplateId: activeTemplateId,
          message: 'Happy to keep you another year.',
        },
        201,
      )
    ).body.data;
    expect(created.status).toBe('SENT');
    expect(created.smsSent).toBe(true);

    // Tenant got SMS with link
    const sms = [...outbox].reverse().find((m) => m.channel === 'sms' && m.to === phone);
    expect(sms?.text).toContain('Renewal Estates offers to renew your lease');
    expect(sms?.text).toContain('KES 40,000');

    // Second offer -> 409 RENEWAL_OFFER_OPEN
    const dup = await post(
      `/tenancies/${tenancyId}/renewal-offers`,
      { newLeaseEndDate: newEnd },
      409,
    );
    expect(dup.body.error.code).toBe('RENEWAL_OFFER_OPEN');

    // Direct /renew while offer is open -> 409 RENEWAL_OFFER_OPEN
    const directRenew = await post(`/tenancies/${tenancyId}/renew`, { leaseEndDate: newEnd }, 409);
    expect(directRenew.body.error.code).toBe('RENEWAL_OFFER_OPEN');

    // Caretaker without tenancies:update -> 403
    const viewOnlyRoleId = (
      await post('/roles', { name: 'Caretaker View Only', permissions: ['tenancies:view'] }, 201)
    ).body.data.id as string;
    const cEmail = `ro-caretaker.${++seq}@hodi.invalid`;
    await post(
      '/users/invitations',
      { firstName: 'Care', lastName: 'Taker', email: cEmail, roleId: viewOnlyRoleId },
      201,
    );
    const caretaker = await acceptInvite(t, cEmail);
    await post(
      `/tenancies/${tenancyId}/renewal-offers`,
      { newLeaseEndDate: newEnd },
      403,
      caretaker,
    );

    // Another org -> 404
    const otherOrg = await onboardOrg(t, admin, {
      name: 'Other Renewal Org',
      kind: 'LANDLORD',
      ownerEmail: `ro-other.${++seq}@hodi.invalid`,
      ownerPhone: nextPhone(),
    });
    await post(
      `/tenancies/${tenancyId}/renewal-offers`,
      { newLeaseEndDate: newEnd },
      404,
      otherOrg.owner,
    );

    // Outside 60-day window -> 409 RENEWAL_WINDOW
    const far = await makeTenancy({ leaseEndDate: addDaysStr(today, 90) });
    const tooEarly = await post(
      `/tenancies/${far.tenancyId}/renewal-offers`,
      { newLeaseEndDate: addDaysStr(far.leaseEnd!, 365) },
      409,
    );
    expect(tooEarly.body.error.code).toBe('RENEWAL_WINDOW');

    // No lease end -> 409 NO_LEASE_END
    const noEnd = await makeTenancy({ leaseEndDate: null });
    const noEndRes = await post(
      `/tenancies/${noEnd.tenancyId}/renewal-offers`,
      { newLeaseEndDate: addDaysStr(today, 365) },
      409,
    );
    expect(noEndRes.body.error.code).toBe('NO_LEASE_END');

    // Under notice -> 409 UNDER_NOTICE
    const underNotice = await makeTenancy({ leaseEndDate: addDaysStr(today, 30) });
    await t.prisma.tenancy.update({
      where: { id: underNotice.tenancyId },
      data: { status: 'NOTICE', noticeGivenAt: new Date() },
    });
    const noticeRes = await post(
      `/tenancies/${underNotice.tenancyId}/renewal-offers`,
      { newLeaseEndDate: addDaysStr(underNotice.leaseEnd!, 365) },
      409,
    );
    expect(noticeRes.body.error.code).toBe('UNDER_NOTICE');

    // Field/validation refusals on an eligible tenancy
    const elig = await makeTenancy({ leaseEndDate: addDaysStr(today, 25) });
    // New end not after current -> 422
    await post(
      `/tenancies/${elig.tenancyId}/renewal-offers`,
      { newLeaseEndDate: elig.leaseEnd! },
      422,
    );
    // Over 2 years -> 422 RENEWAL_TOO_LONG
    const tooLong = await post(
      `/tenancies/${elig.tenancyId}/renewal-offers`,
      { newLeaseEndDate: addDaysStr(elig.leaseEnd!, 800) },
      422,
    );
    expect(tooLong.body.error.code).toBe('RENEWAL_TOO_LONG');
    // Rent without month -> 422
    await post(
      `/tenancies/${elig.tenancyId}/renewal-offers`,
      { newLeaseEndDate: addDaysStr(elig.leaseEnd!, 365), newRent: 40_000_00 },
      422,
    );
    // Archived template -> 422
    await post(
      `/tenancies/${elig.tenancyId}/renewal-offers`,
      { newLeaseEndDate: addDaysStr(elig.leaseEnd!, 365), leaseTemplateId: archivedTemplateId },
      422,
    );
    // Already-billed month -> 409 ALREADY_BILLED
    const pastPeriod = addMonthsPeriod(periodOf(today), -1);
    const billedRes = await post(
      `/tenancies/${elig.tenancyId}/renewal-offers`,
      {
        newLeaseEndDate: addDaysStr(elig.leaseEnd!, 365),
        newRent: 40_000_00,
        effectivePeriod: pastPeriod,
      },
      409,
    );
    expect(billedRes.body.error.code).toBe('ALREADY_BILLED');
  });

  // ── Test 5 & Test 11: Accept with e-signing OFF + tenant portal visibility ──
  it('accepts with e-signing off (code, wrong code, double accept, concurrent accepts) and updates tenant portal (tests 5, 11)', async () => {
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);

    const { tenancyId, tenantId, phone, leaseEnd, portalSession } = await makeTenancy({
      leaseEndDate: addDaysStr(today, 20),
      withPortal: true,
    });
    const newEnd = addDaysStr(leaseEnd!, 365);

    const offer = (
      await post(
        `/tenancies/${tenancyId}/renewal-offers`,
        {
          newLeaseEndDate: newEnd,
          newRent: 42_000_00,
          effectivePeriod: futurePeriod,
          leaseTemplateId: activeTemplateId,
        },
        201,
      )
    ).body.data;
    const tok = await offerToken(offer.id);

    // Test 11: tenant portal lists the open offer
    const portalOpen = (
      await get(`/tenant/accounts/${tenantId}/renewal-offers`, 200, portalSession!)
    ).body.data;
    expect(portalOpen).toHaveLength(1);
    expect(portalOpen[0].offerPath).toBe(`/o/${tok}`);

    // Request code
    await t.http().post(`/api/v1/public/renewal-offers/${tok}/code`).send({}).expect(200);
    const code = lastCode(phone);

    // Wrong code -> 422, nothing changes
    await t
      .http()
      .post(`/api/v1/public/renewal-offers/${tok}/accept`)
      .send({ consent: true, code: '000000' })
      .expect(422);
    const unchanged = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } });
    expect(formatDateOnly(unchanged.leaseEndDate!)).toBe(leaseEnd);

    // Valid accept -> ACCEPTED, terms applied
    const acc = (
      await t
        .http()
        .post(`/api/v1/public/renewal-offers/${tok}/accept`)
        .send({ consent: true, code })
        .expect(200)
    ).body.data;
    expect(acc.status).toBe('ACCEPTED');

    const updated = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } });
    expect(formatDateOnly(updated.leaseEndDate!)).toBe(newEnd);
    expect(updated.leaseTemplateId).toBe(activeTemplateId);

    const rentChange = await t.prisma.rentChange.findFirst({
      where: { tenancyId, effectivePeriod: futurePeriod },
    });
    expect(rentChange?.newRent).toBe(42_000_00n);

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId, entityId: offer.id, action: 'renewal.applied' },
    });
    expect(audit).toBeTruthy();

    // Test 11: portal stops listing once accepted
    const portalAfter = (
      await get(`/tenant/accounts/${tenantId}/renewal-offers`, 200, portalSession!)
    ).body.data;
    expect(portalAfter).toEqual([]);

    // Accepting twice -> 409
    await t
      .http()
      .post(`/api/v1/public/renewal-offers/${tok}/accept`)
      .send({ consent: true, code })
      .expect(409);

    // Two concurrent accepts -> one 200, one 409/422, exactly one RentChange
    const conc = await makeTenancy({ leaseEndDate: addDaysStr(today, 20) });
    const concEnd = addDaysStr(conc.leaseEnd!, 365);
    const concOffer = (
      await post(
        `/tenancies/${conc.tenancyId}/renewal-offers`,
        { newLeaseEndDate: concEnd, newRent: 43_000_00, effectivePeriod: futurePeriod },
        201,
      )
    ).body.data;
    const concTok = await offerToken(concOffer.id);
    await t.http().post(`/api/v1/public/renewal-offers/${concTok}/code`).send({}).expect(200);
    const concCode = lastCode(conc.phone);

    const [a1, a2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/public/renewal-offers/${concTok}/accept`)
        .send({ consent: true, code: concCode }),
      t
        .http()
        .post(`/api/v1/public/renewal-offers/${concTok}/accept`)
        .send({ consent: true, code: concCode }),
    ]);
    expect([a1.status, a2.status].includes(200)).toBe(true);
    expect(a1.status === 200 && a2.status === 200).toBe(false);
    const rcCount = await t.prisma.rentChange.count({
      where: { tenancyId: conc.tenancyId, effectivePeriod: futurePeriod },
    });
    expect(rcCount).toBe(1);
  });

  // ── Test 6 + Plan review changes 1 & 2: Accept with e-signing ON, long-standing tenant, Decision 6, LEASE lock ──
  it('accepts with e-signing on (3-year-old tenancy, renewal PDF, keeps earlier e-signed final, blocks LEASE after renewal) (test 6)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // 1. Tenancy with an earlier e-signed LEASE, then renewed
    const first = await makeTenancy({
      startDate: addDaysStr(today, -330),
      leaseEndDate: addDaysStr(today, 30),
    });
    const origReq = (
      await post(`/tenancies/${first.tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;
    const origDb = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: origReq.id } });
    const origTok = cipher.decrypt(origDb.tokenEnc, leaseSigningTokenContext(orgId));
    await t.http().post(`/api/v1/public/lease-signing/${origTok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${origTok}/sign`)
      .send({
        documentSha256: origReq.documentSha256,
        consent: true,
        typedName: 'First Tenant',
        code: lastCode(first.phone),
      })
      .expect(200);
    const origCs = (
      await post(
        `/tenancies/${first.tenancyId}/signature-requests/${origReq.id}/countersign`,
        { consent: true, typedName: 'Owner First' },
        200,
        owner,
        { 'X-Step-Up': stepUpToken },
      )
    ).body.data;
    const earlierFinalUploadId = origCs.finalUploadId as string;

    // Now send renewal offer and accept with e-signing ON
    const renEnd = addDaysStr(first.leaseEnd!, 365);
    const renOffer = (
      await post(
        `/tenancies/${first.tenancyId}/renewal-offers`,
        {
          newLeaseEndDate: renEnd,
          newRent: 46_000_00,
          effectivePeriod: futurePeriod,
          leaseTemplateId: activeTemplateId,
        },
        201,
      )
    ).body.data;
    const renOfferTok = await offerToken(renOffer.id);

    const accRes = (
      await t
        .http()
        .post(`/api/v1/public/renewal-offers/${renOfferTok}/accept`)
        .send({})
        .expect(200)
    ).body.data;
    expect(accRes.status).toBe('SIGNING');
    expect(accRes.signPath).toMatch(/^\/l\//);

    const renSignTok = (accRes.signPath as string).slice(3);
    const renSigRow = await t.prisma.signatureRequest.findFirstOrThrow({
      where: { renewalOfferId: renOffer.id },
    });
    expect(renSigRow.kind).toBe('RENEWAL');

    // Frozen renewal PDF holds the renewal paragraph and new rent
    const frozenPdf = await t
      .http()
      .get(`/api/v1/tenancies/${first.tenancyId}/signature-requests/${renSigRow.id}/pdf`)
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    const pdfText = extractPdfText(frozenPdf.body as Buffer);
    expect(pdfText).toContain(`This renews the lease that ends ${first.leaseEnd}`);
    expect(pdfText).toContain(`The lease now ends ${renEnd}`);
    expect(pdfText).toContain('KES 46,000.00');

    // Tenancy unchanged before both sides sign
    const beforeCs = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: first.tenancyId } });
    expect(formatDateOnly(beforeCs.leaseEndDate!)).toBe(first.leaseEnd);

    // Tenant signs renewal
    await t.http().post(`/api/v1/public/lease-signing/${renSignTok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${renSignTok}/sign`)
      .send({
        documentSha256: renSigRow.documentSha256,
        consent: true,
        typedName: 'First Tenant',
        code: lastCode(first.phone),
      })
      .expect(200);

    // Still unchanged until counter-sign
    const afterTenantSign = await t.prisma.tenancy.findUniqueOrThrow({
      where: { id: first.tenancyId },
    });
    expect(formatDateOnly(afterTenantSign.leaseEndDate!)).toBe(first.leaseEnd);

    // Counter-sign renewal
    const renCs = (
      await post(
        `/tenancies/${first.tenancyId}/signature-requests/${renSigRow.id}/countersign`,
        { consent: true, typedName: 'Owner Renewal' },
        200,
        owner,
        { 'X-Step-Up': stepUpToken },
      )
    ).body.data;
    expect(renCs.status).toBe('COMPLETED');

    // Offer is ACCEPTED, tenancy updated, leaseUploadId is renewal's final
    const finalOffer = await t.prisma.renewalOffer.findUniqueOrThrow({
      where: { id: renOffer.id },
    });
    expect(finalOffer.status).toBe('ACCEPTED');
    expect(finalOffer.appliedAt).not.toBeNull();

    const afterCs = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: first.tenancyId } });
    expect(formatDateOnly(afterCs.leaseEndDate!)).toBe(renEnd);
    expect(afterCs.leaseUploadId).toBe(renCs.finalUploadId);

    const rc = await t.prisma.rentChange.findFirst({
      where: { tenancyId: first.tenancyId, effectivePeriod: futurePeriod },
    });
    expect(rc?.newRent).toBe(46_000_00n);

    // Decision 6: earlier e-signed final is still attached and survives uploads.cleanup(+2 days)
    const earlierUpload = await t.prisma.upload.findUnique({ where: { id: earlierFinalUploadId } });
    expect(earlierUpload?.attachedAt).not.toBeNull();
    await uploads.cleanup(Date.now() + 2 * 86_400_000);
    await t
      .http()
      .get(`/api/v1/tenancies/${first.tenancyId}/signature-requests/${origReq.id}/final-pdf`)
      .set(auth(owner))
      .expect(200);

    // 2. Plan review change 1: tenancy started 3 years ago renewed for 12 months with e-signing ON reaches SIGNING
    const oldTen = await makeTenancy({
      startDate: addDaysStr(today, -1100), // ~3 years ago
      leaseEndDate: addDaysStr(today, 25),
    });
    const oldOffer = (
      await post(
        `/tenancies/${oldTen.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(oldTen.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const oldTok = await offerToken(oldOffer.id);
    const oldAcc = (
      await t.http().post(`/api/v1/public/renewal-offers/${oldTok}/accept`).send({}).expect(200)
    ).body.data;
    expect(oldAcc.status).toBe('SIGNING');

    // 3. Plan review change 2: uploaded paper lease -> e-signed renewal -> sending a LEASE gives 409 LEASE_ALREADY_E_SIGNED
    const paperTen = await makeTenancy({
      startDate: addDaysStr(today, -180), // 6 months ago (total with 12-month renewal <= 2 years)
      leaseEndDate: addDaysStr(today, 25),
    });
    const paperUpload = await t
      .http()
      .post('/api/v1/uploads')
      .set(auth(owner))
      .field('purpose', 'LEASE_DOCUMENT')
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF\n'), {
        filename: 'paper.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    await post(
      `/tenancies/${paperTen.tenancyId}/lease-document`,
      { uploadId: paperUpload.body.data.id },
      200,
    );

    const paperOffer = (
      await post(
        `/tenancies/${paperTen.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(paperTen.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const paperTok = await offerToken(paperOffer.id);
    const paperAcc = (
      await t.http().post(`/api/v1/public/renewal-offers/${paperTok}/accept`).send({}).expect(200)
    ).body.data;
    const paperSigRow = await t.prisma.signatureRequest.findFirstOrThrow({
      where: { renewalOfferId: paperOffer.id },
    });
    const paperSignTok = (paperAcc.signPath as string).slice(3);
    await t.http().post(`/api/v1/public/lease-signing/${paperSignTok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${paperSignTok}/sign`)
      .send({
        documentSha256: paperSigRow.documentSha256,
        consent: true,
        typedName: 'Paper Tenant',
        code: lastCode(paperTen.phone),
      })
      .expect(200);
    await post(
      `/tenancies/${paperTen.tenancyId}/signature-requests/${paperSigRow.id}/countersign`,
      { consent: true, typedName: 'Owner Paper' },
      200,
      owner,
      { 'X-Step-Up': stepUpToken },
    );

    const leaseAfterRenewal = await post(
      `/tenancies/${paperTen.tenancyId}/signature-requests`,
      { kind: 'LEASE' },
      409,
    );
    expect(leaseAfterRenewal.body.error.code).toBe('LEASE_ALREADY_E_SIGNED');
  });

  // ── Test 7: Re-check when applying (both modes) ──
  it('rolls back with 409 if terms become stale before applying in both modes (test 7)', async () => {
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // Mode A: e-signing OFF
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);
    const mOff = await makeTenancy({ leaseEndDate: addDaysStr(today, 20) });
    const offOffer = (
      await post(
        `/tenancies/${mOff.tenancyId}/renewal-offers`,
        {
          newLeaseEndDate: addDaysStr(mOff.leaseEnd!, 365),
          newRent: 44_000_00,
          effectivePeriod: futurePeriod,
        },
        201,
      )
    ).body.data;
    const offTok = await offerToken(offOffer.id);
    await t.http().post(`/api/v1/public/renewal-offers/${offTok}/code`).send({}).expect(200);
    const offCode = lastCode(mOff.phone);

    // Create a clashing RentChange before accept
    await t.prisma.rentChange.create({
      data: {
        orgId,
        tenancyId: mOff.tenancyId,
        effectivePeriod: futurePeriod,
        newRent: 41_000_00n,
      },
    });
    await t
      .http()
      .post(`/api/v1/public/renewal-offers/${offTok}/accept`)
      .send({ consent: true, code: offCode })
      .expect(409);

    const offRow = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: offOffer.id } });
    expect(offRow.status).toBe('SENT');
    expect(offRow.appliedAt).toBeNull();

    // Mode B: e-signing ON -> clashing RentChange added between tenant sign and counter-sign
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const mOn = await makeTenancy({ leaseEndDate: addDaysStr(today, 20) });
    const onOffer = (
      await post(
        `/tenancies/${mOn.tenancyId}/renewal-offers`,
        {
          newLeaseEndDate: addDaysStr(mOn.leaseEnd!, 365),
          newRent: 44_000_00,
          effectivePeriod: futurePeriod,
        },
        201,
      )
    ).body.data;
    const onTok = await offerToken(onOffer.id);
    const onAcc = (
      await t.http().post(`/api/v1/public/renewal-offers/${onTok}/accept`).send({}).expect(200)
    ).body.data;
    const onSig = await t.prisma.signatureRequest.findFirstOrThrow({
      where: { renewalOfferId: onOffer.id },
    });
    const onSignTok = (onAcc.signPath as string).slice(3);
    await t.http().post(`/api/v1/public/lease-signing/${onSignTok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${onSignTok}/sign`)
      .send({
        documentSha256: onSig.documentSha256,
        consent: true,
        typedName: 'Stale Tenant',
        code: lastCode(mOn.phone),
      })
      .expect(200);

    await t.prisma.rentChange.create({
      data: {
        orgId,
        tenancyId: mOn.tenancyId,
        effectivePeriod: futurePeriod,
        newRent: 41_000_00n,
      },
    });

    await post(
      `/tenancies/${mOn.tenancyId}/signature-requests/${onSig.id}/countersign`,
      { consent: true, typedName: 'Owner Stale' },
      409,
      owner,
      { 'X-Step-Up': stepUpToken },
    );

    const onOfferAfter = await t.prisma.renewalOffer.findUniqueOrThrow({
      where: { id: onOffer.id },
    });
    expect(onOfferAfter.status).toBe('SIGNING');
    expect(onOfferAfter.appliedAt).toBeNull();
    const onTenAfter = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: mOn.tenancyId } });
    expect(onTenAfter.leaseUploadId).toBeNull();
    expect(formatDateOnly(onTenAfter.leaseEndDate!)).toBe(mOn.leaseEnd);
  });

  // ── Tests 8 & 9: Decline, Talk (24h dedup), and Withdraw ──
  it('handles decline, talk (with 24h cooldown), and withdraw in SENT/SIGNING/COMPLETED (tests 8, 9)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // Talk + Decline
    const td = await makeTenancy({ leaseEndDate: addDaysStr(today, 20), withPortal: true });
    const tdOffer = (
      await post(
        `/tenancies/${td.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(td.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const tdTok = await offerToken(tdOffer.id);

    outbox.length = 0;
    const talk1 = (
      await t
        .http()
        .post(`/api/v1/public/renewal-offers/${tdTok}/talk`)
        .send({ note: 'Can we discuss the rent?' })
        .expect(200)
    ).body.data;
    expect(talk1.alreadyRequested).toBe(false);
    expect(talk1.talkRequestedAt).toBeTruthy();

    const smsAfterTalk1 = outbox.filter((m) => m.channel === 'sms').length;
    const talk2 = (
      await t
        .http()
        .post(`/api/v1/public/renewal-offers/${tdTok}/talk`)
        .send({ note: 'Ping again' })
        .expect(200)
    ).body.data;
    expect(talk2.alreadyRequested).toBe(true);
    expect(outbox.filter((m) => m.channel === 'sms').length).toBe(smsAfterTalk1);

    const dec = (
      await t
        .http()
        .post(`/api/v1/public/renewal-offers/${tdTok}/decline`)
        .send({ reason: 'Relocating' })
        .expect(200)
    ).body.data;
    expect(dec.status).toBe('DECLINED');
    expect(dec.hasPortal).toBe(true);

    // Withdraw in SENT
    const wSent = await makeTenancy({ leaseEndDate: addDaysStr(today, 20), withPortal: true });
    const wSentOffer = (
      await post(
        `/tenancies/${wSent.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(wSent.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const wSentTok = await offerToken(wSentOffer.id);
    await post(`/tenancies/${wSent.tenancyId}/renewal-offers/${wSentOffer.id}/withdraw`, {}, 200);
    const pubWithdrawn = (
      await t.http().get(`/api/v1/public/renewal-offers/${wSentTok}`).expect(200)
    ).body.data;
    expect(pubWithdrawn.status).toBe('WITHDRAWN');

    // Withdraw in SIGNING cancels linked signature request
    const wSign = await makeTenancy({ leaseEndDate: addDaysStr(today, 20) });
    const wSignOffer = (
      await post(
        `/tenancies/${wSign.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(wSign.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const wSignTok = await offerToken(wSignOffer.id);
    await t.http().post(`/api/v1/public/renewal-offers/${wSignTok}/accept`).send({}).expect(200);
    await post(`/tenancies/${wSign.tenancyId}/renewal-offers/${wSignOffer.id}/withdraw`, {}, 200);
    const linkedSig = await t.prisma.signatureRequest.findFirstOrThrow({
      where: { renewalOfferId: wSignOffer.id },
    });
    expect(linkedSig.status).toBe('CANCELLED');

    // Withdraw after COMPLETED -> 409
    const wComp = await makeTenancy({ leaseEndDate: addDaysStr(today, 20) });
    const wCompOffer = (
      await post(
        `/tenancies/${wComp.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(wComp.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const wCompTok = await offerToken(wCompOffer.id);
    const wCompAcc = (
      await t.http().post(`/api/v1/public/renewal-offers/${wCompTok}/accept`).send({}).expect(200)
    ).body.data;
    const wCompSig = await t.prisma.signatureRequest.findFirstOrThrow({
      where: { renewalOfferId: wCompOffer.id },
    });
    const wCompSignTok = (wCompAcc.signPath as string).slice(3);
    await t.http().post(`/api/v1/public/lease-signing/${wCompSignTok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${wCompSignTok}/sign`)
      .send({
        documentSha256: wCompSig.documentSha256,
        consent: true,
        typedName: 'Comp Tenant',
        code: lastCode(wComp.phone),
      })
      .expect(200);
    await post(
      `/tenancies/${wComp.tenancyId}/signature-requests/${wCompSig.id}/countersign`,
      { consent: true, typedName: 'Owner Comp' },
      200,
      owner,
      { 'X-Step-Up': stepUpToken },
    );
    await post(`/tenancies/${wComp.tenancyId}/renewal-offers/${wCompOffer.id}/withdraw`, {}, 409);
  });

  // ── Test 10: Expiry and 30-/14-day reminders via job route ──
  it('runs expiry and 30-/14-day reminders idempotently via POST /internal/jobs/renewal-reminders (test 10)', async () => {
    const runJob = (nowIso: string) =>
      t
        .http()
        .post('/api/v1/internal/jobs/renewal-reminders')
        .set('Authorization', `Bearer ${jobsSecret}`)
        .send({ now: nowIso })
        .expect(200);

    // Offer 1: lease ends in 45 days; run job at 30 days before, again at 30 days, then at 14 days, then after end
    const j1 = await makeTenancy({ leaseEndDate: addDaysStr(today, 45) });
    const o1 = (
      await post(
        `/tenancies/${j1.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(j1.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    const o1Tok = await offerToken(o1.id);

    // Offer 2: made when 10 days remain (we'll run job at 10 days before j2's end)
    const j2 = await makeTenancy({ leaseEndDate: addDaysStr(today, 10) });
    const o2 = (
      await post(
        `/tenancies/${j2.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(j2.leaseEnd!, 365) },
        201,
      )
    ).body.data;

    // Offer 3: NOTICE tenancy gets no reminder
    const j3 = await makeTenancy({ leaseEndDate: addDaysStr(today, 25) });
    const o3 = (
      await post(
        `/tenancies/${j3.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(j3.leaseEnd!, 365) },
        201,
      )
    ).body.data;
    await t.prisma.tenancy.update({
      where: { id: j3.tenancyId },
      data: { status: 'NOTICE', noticeGivenAt: new Date() },
    });

    // Run today: j2 is 10 days before end -> 14-day text only, both fields set; j3 is NOTICE -> none
    outbox.length = 0;
    await runJob(`${today}T09:05:00+03:00`);
    const o2Row = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: o2.id } });
    expect(o2Row.reminded14At).not.toBeNull();
    expect(o2Row.reminded30At).not.toBeNull();
    expect(outbox.filter((m) => m.channel === 'sms' && m.to === j2.phone)).toHaveLength(1);
    expect(outbox.filter((m) => m.channel === 'sms' && m.to === j3.phone)).toHaveLength(0);
    const o3Row = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: o3.id } });
    expect(o3Row.reminded30At).toBeNull();

    // Run at 30 days before j1's end -> 1 text, reminded30At set; second run sends nothing
    const day30 = addDaysStr(j1.leaseEnd!, -30);
    outbox.length = 0;
    await runJob(`${day30}T09:05:00+03:00`);
    expect(outbox.filter((m) => m.channel === 'sms' && m.to === j1.phone)).toHaveLength(1);
    const o1At30 = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: o1.id } });
    expect(o1At30.reminded30At).not.toBeNull();
    expect(o1At30.reminded14At).toBeNull();

    outbox.length = 0;
    await runJob(`${day30}T10:00:00+03:00`);
    expect(outbox.filter((m) => m.channel === 'sms' && m.to === j1.phone)).toHaveLength(0);

    // Run at 14 days before j1's end -> 1 text, reminded14At set
    const day14 = addDaysStr(j1.leaseEnd!, -14);
    outbox.length = 0;
    await runJob(`${day14}T09:05:00+03:00`);
    expect(outbox.filter((m) => m.channel === 'sms' && m.to === j1.phone)).toHaveLength(1);
    const o1At14 = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: o1.id } });
    expect(o1At14.reminded14At).not.toBeNull();

    // Run day after j1's end -> EXPIRED, and link actions are 409
    const afterEnd = addDaysStr(j1.leaseEnd!, 1);
    await runJob(`${afterEnd}T09:05:00+03:00`);
    const o1Expired = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: o1.id } });
    expect(o1Expired.status).toBe('EXPIRED');
    await t.http().post(`/api/v1/public/renewal-offers/${o1Tok}/accept`).send({}).expect(409);
    await t.http().post(`/api/v1/public/renewal-offers/${o1Tok}/decline`).send({}).expect(409);
    await t.http().post(`/api/v1/public/renewal-offers/${o1Tok}/talk`).send({}).expect(409);
  });

  // Review (Claude): a withdraw that commits after countersign read the offer as SIGNING must win.
  it('applyRenewal refuses an offer that is no longer in the status it was read with', async () => {
    const { tenancyId, leaseEnd } = await makeTenancy({ leaseEndDate: addDaysStr(today, 30) });
    const created = (
      await post(
        `/tenancies/${tenancyId}/renewal-offers`,
        {
          newLeaseEndDate: addDaysStr(leaseEnd!, 365),
          newRent: 41_000_00,
          effectivePeriod: futurePeriod,
        },
        201,
      )
    ).body.data;
    // The stale copy countersign holds (SIGNING); meanwhile withdraw has committed WITHDRAWN.
    const stale = {
      ...(await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: created.id } })),
      status: 'SIGNING' as const,
    };
    await t.prisma.renewalOffer.update({
      where: { id: created.id },
      data: { status: 'WITHDRAWN', withdrawnAt: new Date() },
    });

    const db = t.app.get<Db>(DB);
    await expect(
      db.$transaction((tx) => applyRenewal(tx, stale, t.app.get(AuditService))),
    ).rejects.toMatchObject({ code: 'RENEWAL_OFFER_CLOSED' });

    const offer = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: created.id } });
    expect(offer.status).toBe('WITHDRAWN');
    expect(offer.appliedAt).toBeNull();
    const tenancy = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } });
    expect(formatDateOnly(tenancy.leaseEndDate!)).toBe(leaseEnd);
    expect(await t.prisma.rentChange.count({ where: { tenancyId } })).toBe(0);
  });
});
