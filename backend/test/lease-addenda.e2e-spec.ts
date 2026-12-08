import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { addDays, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { UploadsService } from '../src/modules/files/uploads.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  LEASE_ADDENDUM_SIGN_CONSENT_TEXT,
  leaseSigningTokenContext,
} from '../src/modules/portfolio/tenancies/lease-signing.rules.js';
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

function addDaysStr(ymd: string, days: number): string {
  return formatDateOnly(addDays(parseDateOnly(ymd), days));
}

function lastSmsTo(phone: string): string {
  const hit = [...outbox].reverse().find((m) => m.channel === 'sms' && m.to === phone);
  if (!hit) throw new Error(`No SMS sent to ${phone}`);
  return hit.text;
}

describe('Phase 17 slice 5: lease addenda (e2e)', () => {
  let t: TestApp;
  let cipher: FieldCipher;
  let uploads: UploadsService;
  let admin: Session;
  let owner: Session;
  let ownerPhone: string;
  let orgId: string;
  let propId: string;
  let seq = 940000;

  const today = todayInNairobi();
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
    withPortal?: boolean;
    leaseEndDate?: string | null;
    existingTenantId?: string;
    existingPhone?: string;
  }) {
    const n = ++seq;
    const phone = opts?.existingPhone ?? nextPhone();
    const uRes = await post(
      '/units',
      { propertyId: propId, number: `AD-${n % 10000}`, floor: 1, rentAmount: 36_000_00 },
      201,
    );
    const unitId = uRes.body.data.id as string;

    let tenantId = opts?.existingTenantId;
    const firstName = `AddTenant${n % 10000}`;
    if (!tenantId) {
      const tenantRes = await post(
        '/tenants',
        {
          firstName,
          lastName: 'Ochieng',
          phone,
          email: `add.${n}@addenda.invalid`,
        },
        201,
      );
      tenantId = tenantRes.body.data.id as string;
    }

    const leaseEnd = opts?.leaseEndDate === undefined ? addDaysStr(today, 300) : opts.leaseEndDate;
    const tenRes = await post(
      '/tenancies',
      {
        unitId,
        tenantId,
        startDate: addDaysStr(today, -60),
        ...(leaseEnd ? { leaseEndDate: leaseEnd } : {}),
        rentAmount: 36_000_00,
        depositHeld: 36_000_00,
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

    return { tenancyId, tenantId, unitId, phone, firstName, leaseEnd, portalSession };
  }

  async function requestToken(requestId: string): Promise<string> {
    const row = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
    return cipher.decrypt(row.tokenEnc, leaseSigningTokenContext(row.orgId));
  }

  async function uploadPaperLease(): Promise<string> {
    const res = await t
      .http()
      .post('/api/v1/uploads')
      .set(auth(owner))
      .field('purpose', 'LEASE_DOCUMENT')
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF\n'), {
        filename: 'paper.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    return res.body.data.id as string;
  }

  async function signAndCountersignRequest(
    tenancyId: string,
    requestId: string,
    phone: string,
    stepUpToken: string,
    tenantTypedName = 'Tenant Signer',
  ) {
    const tok = await requestToken(requestId);
    const pub = (await t.http().get(`/api/v1/public/lease-signing/${tok}`).expect(200)).body.data;
    await t.http().post(`/api/v1/public/lease-signing/${tok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok}/sign`)
      .send({
        documentSha256: pub.documentSha256,
        consent: true,
        typedName: tenantTypedName,
        code: lastCode(phone),
      })
      .expect(200);
    const cs = (
      await post(
        `/tenancies/${tenancyId}/signature-requests/${requestId}/countersign`,
        { consent: true, typedName: 'Owner CounterSigner' },
        200,
        owner,
        { 'X-Step-Up': stepUpToken },
      )
    ).body.data;
    return { tok, pub, cs };
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);
    cipher = t.app.get(FieldCipher);
    uploads = t.app.get(UploadsService);

    const adminEmail = 'add-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    ownerPhone = nextPhone();
    const onboarded = await onboardOrg(t, admin, {
      name: 'Addenda Estates',
      kind: 'LANDLORD',
      ownerEmail: 'add-owner@hodi.invalid',
      ownerPhone,
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    const pRes = await post(
      '/properties',
      { code: 'ADE', name: 'Addenda Court', county: 'Nairobi', location: 'Kileleshwa' },
      201,
    );
    propId = pRes.body.data.id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 5: Send, preview, resend wording, and refusals ──
  it('sends addendum, previews without storing, resends with addendum wording, and enforces all refusals (test 5)', async () => {
    const ten = await makeTenancy();
    const validBody = {
      title: 'Parking Bay Assignment',
      clauses: ['Parking bay P12 is assigned to {{tenant.name}} for Unit {{unit.number}}.'],
      effectiveDate: addDaysStr(today, 5),
    };

    // With e-signing off (slice 6 Decision 3): create makes a paper addendum and preview renders the paper version
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);
    const offRes = await post(`/tenancies/${ten.tenancyId}/addenda`, validBody, 201);
    expect(offRes.body.data.mode).toBe('PAPER');
    expect(offRes.body.data.request).toBeNull();
    const offPreview = await t
      .http()
      .post(`/api/v1/tenancies/${ten.tenancyId}/addenda/preview`)
      .set(auth(owner))
      .send(validBody)
      .buffer(true)
      .expect(200);
    expect(extractPdfText(offPreview.body as Buffer)).toContain(
      'SIGNED FOR LANDLORD / MANAGING AGENT',
    );

    // Switch e-signing ON
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);

    // Preview returns PDF and stores NO Upload or LeaseAddendum/SignatureRequest rows
    const uploadsBefore = await t.prisma.upload.count({ where: { orgId } });
    const addendaBefore = await t.prisma.leaseAddendum.count({ where: { orgId } });
    const reqsBefore = await t.prisma.signatureRequest.count({ where: { orgId } });

    const previewRes = await t
      .http()
      .post(`/api/v1/tenancies/${ten.tenancyId}/addenda/preview`)
      .set(auth(owner))
      .send(validBody)
      .buffer(true)
      .expect(200);
    expect(previewRes.headers['content-type']).toContain('application/pdf');
    const previewText = extractPdfText(previewRes.body as Buffer);
    expect(previewText).toContain('Parking Bay Assignment');
    expect(previewText).toContain(ten.firstName);

    expect(await t.prisma.upload.count({ where: { orgId } })).toBe(uploadsBefore);
    expect(await t.prisma.leaseAddendum.count({ where: { orgId } })).toBe(addendaBefore);
    expect(await t.prisma.signatureRequest.count({ where: { orgId } })).toBe(reqsBefore);

    // Refusal: Caretaker without tenancies:update -> 403
    const viewOnlyRoleId = (
      await post('/roles', { name: 'Caretaker View Only', permissions: ['tenancies:view'] }, 201)
    ).body.data.id as string;
    const cEmail = `add-caretaker.${++seq}@hodi.invalid`;
    await post(
      '/users/invitations',
      { firstName: 'Care', lastName: 'Taker', email: cEmail, roleId: viewOnlyRoleId },
      201,
    );
    const caretaker = await acceptInvite(t, cEmail);
    await post(`/tenancies/${ten.tenancyId}/addenda`, validBody, 403, caretaker);

    // Refusal: another organisation (with e-signing enabled) -> 404
    const otherOrg = await onboardOrg(t, admin, {
      name: 'Other Addenda Org',
      kind: 'LANDLORD',
      ownerEmail: `add-other.${++seq}@hodi.invalid`,
      ownerPhone: nextPhone(),
    });
    await patch('/organization', { leases: { eSignEnabled: true } }, 200, otherOrg.owner);
    await post(`/tenancies/${ten.tenancyId}/addenda`, validBody, 404, otherOrg.owner);

    // Refusal: bad clause -> 422 on clauses[0]
    const badClause = await post(
      `/tenancies/${ten.tenancyId}/addenda`,
      { title: 'Bad Clause', clauses: ['Hello {{not_a_field}}'] },
      422,
    );
    expect(badClause.body.error.details?.[0]?.field).toBe('clauses[0]');
    expect(badClause.body.error.code).toBe('VALIDATION_FAILED');

    // Refusal: past effectiveDate -> 422
    const pastDate = await post(
      `/tenancies/${ten.tenancyId}/addenda`,
      { title: 'Past Date', clauses: ['Clause 1.'], effectiveDate: addDaysStr(today, -1) },
      422,
    );
    expect(pastDate.body.error.details?.[0]?.field).toBe('effectiveDate');
    expect(pastDate.body.error.code).toBe('VALIDATION_FAILED');

    // Refusal: effectiveDate after leaseEndDate -> 422
    const afterEnd = await post(
      `/tenancies/${ten.tenancyId}/addenda`,
      {
        title: 'After End',
        clauses: ['Clause 1.'],
        effectiveDate: addDaysStr(ten.leaseEnd!, 1),
      },
      422,
    );
    expect(afterEnd.body.error.details?.[0]?.field).toBe('effectiveDate');

    // Refusal: ended tenancy -> 409 TENANCY_NOT_CURRENT
    const endedTen = await makeTenancy();
    await t.prisma.tenancy.update({
      where: { id: endedTen.tenancyId },
      data: { status: 'ENDED', endDate: new Date() },
    });
    const endedRes = await post(`/tenancies/${endedTen.tenancyId}/addenda`, validBody, 409);
    expect(endedRes.body.error.code).toBe('TENANCY_NOT_CURRENT');

    // Happy send
    outbox.length = 0;
    const sent = (await post(`/tenancies/${ten.tenancyId}/addenda`, validBody, 201)).body.data;
    expect(sent.title).toBe('Parking Bay Assignment');
    expect(sent.request.status).toBe('SENT');
    expect(sent.smsSent).toBe(true);

    const sms = lastSmsTo(ten.phone);
    expect(sms).toContain('sent an addendum to your lease');
    expect(sms).toContain('Parking Bay Assignment');

    // Frozen PDF holds title and merged tenant name
    const frozenPdf = await t
      .http()
      .get(`/api/v1/tenancies/${ten.tenancyId}/signature-requests/${sent.request.id}/pdf`)
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    const frozenText = extractPdfText(frozenPdf.body as Buffer);
    expect(frozenText).toContain('Parking Bay Assignment');
    expect(frozenText).toContain(ten.firstName);

    // Plan review change 6: resending an addendum texts the addendum wording
    outbox.length = 0;
    await post(`/tenancies/${ten.tenancyId}/signature-requests/${sent.request.id}/resend`, {}, 200);
    const resendSms = lastSmsTo(ten.phone);
    expect(resendSms).toContain('sent an addendum to your lease');
    expect(resendSms).toContain('Parking Bay Assignment');

    // Refusal: second while open -> 409 SIGNATURE_REQUEST_OPEN
    const secondOpen = await post(`/tenancies/${ten.tenancyId}/addenda`, validBody, 409);
    expect(secondOpen.body.error.code).toBe('SIGNATURE_REQUEST_OPEN');

    // Sign as tenant -> SIGNED; second addendum while awaiting counter-sign -> 409 SIGNATURE_REQUEST_AWAITING_COUNTERSIGN
    const tok = await requestToken(sent.request.id);
    const pub = (await t.http().get(`/api/v1/public/lease-signing/${tok}`).expect(200)).body.data;
    await t.http().post(`/api/v1/public/lease-signing/${tok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok}/sign`)
      .send({
        documentSha256: pub.documentSha256,
        consent: true,
        typedName: 'Parking Tenant',
        code: lastCode(ten.phone),
      })
      .expect(200);

    const secondSigned = await post(`/tenancies/${ten.tenancyId}/addenda`, validBody, 409);
    expect(secondSigned.body.error.code).toBe('SIGNATURE_REQUEST_AWAITING_COUNTERSIGN');
  });

  // ── Tests 6, 7, 8: Whole flow, lease document untouched (paper & e-signed), many addenda, getPublic ──
  it('completes addendum without touching paper or e-signed lease, allows multiple addenda, and hides addenda from /signature-requests (tests 6, 7, 8)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // Case A: Tenancy with an uploaded PAPER lease first
    const paperTen = await makeTenancy();
    const paperUploadId = await uploadPaperLease();
    await post(`/tenancies/${paperTen.tenancyId}/lease-document`, { uploadId: paperUploadId }, 200);

    const add1 = (
      await post(
        `/tenancies/${paperTen.tenancyId}/addenda`,
        { title: 'Pet Policy', clauses: ['One indoor cat is allowed for {{tenant.name}}.'] },
        201,
      )
    ).body.data;

    // Test 8: getPublic returns kind: 'ADDENDUM', title, and addendum consent text
    const tok1 = await requestToken(add1.request.id);
    const pub1 = (await t.http().get(`/api/v1/public/lease-signing/${tok1}`).expect(200)).body.data;
    expect(pub1.kind).toBe('ADDENDUM');
    expect(pub1.title).toBe('Pet Policy');
    expect(pub1.consentText).toBe(LEASE_ADDENDUM_SIGN_CONSENT_TEXT);

    const { cs: cs1 } = await signAndCountersignRequest(
      paperTen.tenancyId,
      add1.request.id,
      paperTen.phone,
      stepUpToken,
      'Pet Tenant',
    );
    expect(cs1.status).toBe('COMPLETED');

    // The sender's "tenant signed" notice names the addendum
    const signedNotice = await t.prisma.userNotification.findFirst({
      where: { userId: owner.body.user.id, orgId, kind: 'LEASE_SIGNED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(signedNotice?.title).toBe('Lease addendum signed by tenant');
    expect(signedNotice?.body).toContain('Pet Policy');

    // Audit for ADDENDUM omits leaseUploadId and records kind & addendumId (Plan review change 5)
    const csAudit = await t.prisma.auditLog.findFirstOrThrow({
      where: { orgId, entityId: add1.request.id, action: 'lease_signing.countersigned' },
    });
    expect(csAudit.before).toBeNull();
    const afterObj = csAudit.after as Record<string, unknown>;
    expect(afterObj.kind).toBe('ADDENDUM');
    expect(afterObj.addendumId).toBe(add1.id);
    expect(afterObj.finalUploadId).toBe(cs1.finalUploadId);
    expect('leaseUploadId' in afterObj).toBe(false);

    // Paper lease is completely untouched: leaseUploadId stays paperUploadId, stays attached, leaseESigned: false
    const paperTenRow = await t.prisma.tenancy.findUniqueOrThrow({
      where: { id: paperTen.tenancyId },
    });
    expect(paperTenRow.leaseUploadId).toBe(paperUploadId);
    const paperUploadRow = await t.prisma.upload.findUnique({ where: { id: paperUploadId } });
    expect(paperUploadRow?.attachedAt).not.toBeNull();
    const paperTenApi = (await get(`/tenancies/${paperTen.tenancyId}`, 200)).body.data;
    expect(paperTenApi.leaseESigned).toBe(false);

    // Addendum final PDF has addendum title & addendum consent text, survives cleanup(+2 days), downloads from staff & public
    await uploads.cleanup(Date.now() + 2 * 86_400_000);
    const staffFinal = await t
      .http()
      .get(
        `/api/v1/tenancies/${paperTen.tenancyId}/signature-requests/${add1.request.id}/final-pdf`,
      )
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    const pubFinal = await t
      .http()
      .get(`/api/v1/public/lease-signing/${tok1}/final-pdf`)
      .buffer(true)
      .expect(200);
    expect((staffFinal.body as Buffer).equals(pubFinal.body as Buffer)).toBe(true);
    const finalText = extractPdfText(staffFinal.body as Buffer);
    expect(finalText).toContain('Lease Addendum Signatures');
    expect(finalText).toContain('Addendum: Pet Policy');
    expect(finalText).toContain(LEASE_ADDENDUM_SIGN_CONSENT_TEXT);

    // Test 7: a second addendum can be sent & completed, listed newest first
    const add2 = (
      await post(
        `/tenancies/${paperTen.tenancyId}/addenda`,
        { title: 'Storage Locker', clauses: ['Locker S4 is assigned to {{tenant.name}}.'] },
        201,
      )
    ).body.data;
    await signAndCountersignRequest(
      paperTen.tenancyId,
      add2.request.id,
      paperTen.phone,
      stepUpToken,
      'Pet Tenant',
    );
    const listedAddenda = (await get(`/tenancies/${paperTen.tenancyId}/addenda`, 200)).body.data;
    expect(listedAddenda).toHaveLength(2);
    expect(listedAddenda[0].title).toBe('Storage Locker');
    expect(listedAddenda[1].title).toBe('Pet Policy');

    // Test 7: GET /signature-requests excludes addenda
    const sigList = (await get(`/tenancies/${paperTen.tenancyId}/signature-requests`, 200)).body
      .data;
    expect(sigList).toEqual([]);

    // Test 7: LEASE send on a tenancy with only a paper lease is still allowed after addenda complete
    const leaseSend = await post(
      `/tenancies/${paperTen.tenancyId}/signature-requests`,
      { kind: 'LEASE' },
      201,
    );
    expect(leaseSend.body.data.status).toBe('SENT');

    // Case B: Tenancy with an E-SIGNED lease first -> addendum completes -> leaseUploadId stays lease's final & leaseESigned: true
    const eSignTen = await makeTenancy();
    const leaseReq = (
      await post(`/tenancies/${eSignTen.tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;
    const { cs: leaseCs } = await signAndCountersignRequest(
      eSignTen.tenancyId,
      leaseReq.id,
      eSignTen.phone,
      stepUpToken,
      'ESign Tenant',
    );
    const leaseFinalId = leaseCs.finalUploadId as string;

    const addOnESigned = (
      await post(
        `/tenancies/${eSignTen.tenancyId}/addenda`,
        { title: 'Garden Access', clauses: ['Tenant may use the courtyard garden.'] },
        201,
      )
    ).body.data;
    await signAndCountersignRequest(
      eSignTen.tenancyId,
      addOnESigned.request.id,
      eSignTen.phone,
      stepUpToken,
      'ESign Tenant',
    );

    const eSignTenRow = await t.prisma.tenancy.findUniqueOrThrow({
      where: { id: eSignTen.tenancyId },
    });
    expect(eSignTenRow.leaseUploadId).toBe(leaseFinalId);
    const eSignTenApi = (await get(`/tenancies/${eSignTen.tenancyId}`, 200)).body.data;
    expect(eSignTenApi.leaseESigned).toBe(true);
  });

  // ── Test 9: Decline and Cancel after tenant signed ──
  it('uses addendum wording on decline notice and cancel-after-signed SMS (test 9)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);

    // Decline
    const decTen = await makeTenancy();
    const decAdd = (
      await post(
        `/tenancies/${decTen.tenancyId}/addenda`,
        { title: 'Balcony Rule', clauses: ['No laundry on balconies.'] },
        201,
      )
    ).body.data;
    const decTok = await requestToken(decAdd.request.id);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${decTok}/decline`)
      .send({ reason: 'Need to clarify' })
      .expect(200);

    const declNotice = await t.prisma.userNotification.findFirst({
      where: { userId: owner.body.user.id, orgId, kind: 'LEASE_DECLINED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(declNotice?.body).toContain('addendum');
    expect(declNotice?.body).toContain('Balcony Rule');

    // Cancel after tenant signed
    const cancTen = await makeTenancy({ withPortal: true });
    const cancAdd = (
      await post(
        `/tenancies/${cancTen.tenancyId}/addenda`,
        { title: 'Generator Fee', clauses: ['Shared generator levy applies.'] },
        201,
      )
    ).body.data;
    const cancTok = await requestToken(cancAdd.request.id);
    const cancPub = (await t.http().get(`/api/v1/public/lease-signing/${cancTok}`).expect(200)).body
      .data;
    await t.http().post(`/api/v1/public/lease-signing/${cancTok}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${cancTok}/sign`)
      .send({
        documentSha256: cancPub.documentSha256,
        consent: true,
        typedName: 'Cancel Tenant',
        code: lastCode(cancTen.phone),
      })
      .expect(200);

    outbox.length = 0;
    await post(
      `/tenancies/${cancTen.tenancyId}/signature-requests/${cancAdd.request.id}/cancel`,
      {},
      200,
    );
    const cancSms = lastSmsTo(cancTen.phone);
    expect(cancSms).toContain('cancelled the addendum');
    expect(cancSms).toContain('Generator Fee');
  });

  // ── Test 10 + Plan review change 6: Tenant portal open list, completed list & PDF isolation ──
  it('surfaces open and completed addenda in tenant portal and enforces 404 isolation (test 10)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // Tenant with TWO tenancies on the same account, plus another tenant account
    const t1 = await makeTenancy({ withPortal: true });
    const t2 = await makeTenancy({
      existingTenantId: t1.tenantId,
      existingPhone: t1.phone,
    });
    const otherTenant = await makeTenancy({ withPortal: true });

    const add = (
      await post(
        `/tenancies/${t1.tenancyId}/addenda`,
        {
          title: 'Roof Terrace Access',
          clauses: ['Tenant may access the roof terrace until 10pm.'],
          effectiveDate: addDaysStr(today, 2),
        },
        201,
      )
    ).body.data;

    // Open addendum appears in portal open signature-requests with kind & title
    const openReqs = (
      await get(`/tenant/accounts/${t1.tenantId}/signature-requests`, 200, t1.portalSession!)
    ).body.data;
    expect(openReqs).toHaveLength(1);
    expect(openReqs[0].kind).toBe('ADDENDUM');
    expect(openReqs[0].title).toBe('Roof Terrace Access');

    // Plan review change 6: portal PDF route gives 404 before COMPLETED
    await get(
      `/tenant/accounts/${t1.tenantId}/tenancies/${t1.tenancyId}/addenda/${add.id}/pdf`,
      404,
      t1.portalSession!,
    );

    // Complete signing + counter-signing
    await signAndCountersignRequest(
      t1.tenancyId,
      add.request.id,
      t1.phone,
      stepUpToken,
      'Portal Tenant',
    );

    // Completed addenda list shows it and PDF downloads
    const portalList = (
      await get(
        `/tenant/accounts/${t1.tenantId}/tenancies/${t1.tenancyId}/addenda`,
        200,
        t1.portalSession!,
      )
    ).body.data;
    expect(portalList).toHaveLength(1);
    expect(portalList[0].id).toBe(add.id);
    expect(portalList[0].title).toBe('Roof Terrace Access');
    expect(portalList[0].countersignedAt).toBeTruthy();

    const portalPdf = await t
      .http()
      .get(`/api/v1/tenant/accounts/${t1.tenantId}/tenancies/${t1.tenancyId}/addenda/${add.id}/pdf`)
      .set(auth(t1.portalSession!))
      .buffer(true)
      .expect(200);
    expect(extractPdfText(portalPdf.body as Buffer)).toContain('Roof Terrace Access');

    // Plan review change 6: addendum id from another tenancy on the SAME account -> 404
    await get(
      `/tenant/accounts/${t1.tenantId}/tenancies/${t2.tenancyId}/addenda/${add.id}/pdf`,
      404,
      t1.portalSession!,
    );

    // Another tenant's account -> 404
    await get(
      `/tenant/accounts/${t1.tenantId}/tenancies/${t1.tenancyId}/addenda`,
      404,
      otherTenant.portalSession!,
    );
    await get(
      `/tenant/accounts/${t1.tenantId}/tenancies/${t1.tenancyId}/addenda/${add.id}/pdf`,
      404,
      otherTenant.portalSession!,
    );
  });
});
