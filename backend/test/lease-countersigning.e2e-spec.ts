import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { RateLimitService } from '../src/common/rate-limit/rate-limit.service.js';
import { UploadsService } from '../src/modules/files/uploads.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { signatureDrawingContext } from '../src/modules/portfolio/inspections/inspections.service.js';
import { leaseSigningTokenContext } from '../src/modules/portfolio/tenancies/lease-signing.rules.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  roleId,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

function countPdfPages(pdf: Buffer): number {
  const raw = pdf.toString('latin1');
  const matches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

function lastSmsTo(phone: string): string {
  const hit = [...outbox].reverse().find((m) => m.channel === 'sms' && m.to === phone);
  if (!hit) throw new Error(`No SMS sent to ${phone}`);
  return hit.text;
}

describe('Phase 17 slice 3: lease counter-signing & final signed lease (e2e)', () => {
  let t: TestApp;
  let cipher: FieldCipher;
  let uploads: UploadsService;
  let admin: Session;
  let owner: Session;
  let ownerPhone: string;
  let orgId: string;
  let propId: string;
  let validPngBase64: string;
  let samplePdfBuffer: Buffer;
  let seq = 880000;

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

  async function makeTenancy(opts?: { withPortal?: boolean; startDate?: string }) {
    const n = ++seq;
    const phone = nextPhone();
    const uRes = await post(
      '/units',
      { propertyId: propId, number: `CS-${n % 10000}`, floor: 1, rentAmount: 32_000_00 },
      201,
    );
    const unitId = uRes.body.data.id as string;

    const tenantRes = await post(
      '/tenants',
      {
        firstName: `Tenant${n % 10000}`,
        lastName: 'Signer',
        phone,
        email: `tenant.${n}@countersign.invalid`,
      },
      201,
    );
    const tenantId = tenantRes.body.data.id as string;

    const tenRes = await post(
      '/tenancies',
      {
        unitId,
        tenantId,
        startDate: opts?.startDate ?? '2026-09-01',
        leaseEndDate: '2027-08-31',
        rentAmount: 32_000_00,
        depositHeld: 32_000_00,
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

    return { tenancyId, tenantId, unitId, phone, portalSession };
  }

  async function sendAndSignAsTenant(
    tenancyId: string,
    phone: string,
    opts?: { withDrawing?: boolean },
  ) {
    const created = (
      await post(`/tenancies/${tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;
    const dbRow = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    const token = cipher.decrypt(dbRow.tokenEnc, leaseSigningTokenContext(orgId));

    await t.http().get(`/api/v1/public/lease-signing/${token}`).expect(200);
    await t.http().post(`/api/v1/public/lease-signing/${token}/code`).send({}).expect(200);
    const code = lastCode(phone);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${token}/sign`)
      .send({
        documentSha256: created.documentSha256,
        consent: true,
        typedName: 'Amina Signer',
        code,
        ...(opts?.withDrawing ? { drawnSignature: validPngBase64 } : {}),
      })
      .expect(200);

    return {
      requestId: created.id as string,
      token,
      documentSha256: created.documentSha256 as string,
    };
  }

  async function uploadLeasePdf(s: Session = owner): Promise<string> {
    const res = await t
      .http()
      .post('/api/v1/uploads')
      .set(auth(s))
      .field('purpose', 'LEASE_DOCUMENT')
      .attach('file', samplePdfBuffer, { filename: 'scan.pdf', contentType: 'application/pdf' })
      .expect(201);
    return res.body.data.id as string;
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);
    cipher = t.app.get(FieldCipher);
    uploads = t.app.get(UploadsService);

    const pngBuf = await sharp({
      create: {
        width: 40,
        height: 16,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    validPngBase64 = pngBuf.toString('base64');
    samplePdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');

    const adminEmail = 'cs-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    ownerPhone = nextPhone();
    const onboarded = await onboardOrg(t, admin, {
      name: 'CounterSign Estates',
      kind: 'LANDLORD',
      ownerEmail: 'cs-owner@hodi.invalid',
      ownerPhone,
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    await patch('/organization', { leases: { eSignEnabled: true } }, 200);

    const pRes = await post(
      '/properties',
      { code: 'CSE', name: 'CounterSign Plaza', county: 'Nairobi', location: 'Westlands' },
      201,
    );
    propId = pRes.body.data.id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 3: Happy path + Test 7 (locks) + Test 10 (public final PDF) + leaseESigned ──
  it('counter-signs after step-up, builds final PDF (+2 pages), locks upload/send, and serves same bytes everywhere (tests 3, 7, 10)', async () => {
    const { tenancyId, tenantId, phone, portalSession } = await makeTenancy({ withPortal: true });
    const { requestId, token } = await sendAndSignAsTenant(tenancyId, phone, { withDrawing: true });

    // Test 10: public final PDF is 404 before COMPLETED
    await t.http().get(`/api/v1/public/lease-signing/${token}/final-pdf`).expect(404);

    // Test 7 (while SIGNED): sending another request -> 409 SIGNATURE_REQUEST_AWAITING_COUNTERSIGN
    const sendWhileSigned = await post(
      `/tenancies/${tenancyId}/signature-requests`,
      { kind: 'LEASE' },
      409,
    );
    expect(sendWhileSigned.body.error.code).toBe('SIGNATURE_REQUEST_AWAITING_COUNTERSIGN');

    // Fetch frozen PDF to compare page count
    const frozenRes = await t
      .http()
      .get(`/api/v1/tenancies/${tenancyId}/signature-requests/${requestId}/pdf`)
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    const frozenPages = countPdfPages(frozenRes.body as Buffer);

    // Step-up and counter-sign
    const stepUpToken = await stepUp(t, owner, ownerPhone);
    const csRes = await post(
      `/tenancies/${tenancyId}/signature-requests/${requestId}/countersign`,
      {
        consent: true,
        typedName: 'Owner CounterSigner',
        drawnSignature: validPngBase64,
      },
      200,
      owner,
      { 'X-Step-Up': stepUpToken },
    );
    const csData = csRes.body.data;
    expect(csData.status).toBe('COMPLETED');
    expect(csData.hasFinal).toBe(true);
    expect(csData.smsSent).toBe(true);
    expect(csData.finalUploadId).toBeTruthy();
    expect(csData.finalSha256).toHaveLength(64);

    // Tenancy leaseUploadId equals finalUploadId & GET /tenancies/:id gives leaseESigned: true
    const dbTenancy = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: tenancyId } });
    expect(dbTenancy.leaseUploadId).toBe(csData.finalUploadId);

    const tenancyApi = (await get(`/tenancies/${tenancyId}`, 200)).body.data;
    expect(tenancyApi.hasSignedLease).toBe(true);
    expect(tenancyApi.leaseESigned).toBe(true);

    // Staff final-pdf, public final-pdf, and tenant portal lease-document all return identical bytes
    const staffFinal = await t
      .http()
      .get(`/api/v1/tenancies/${tenancyId}/signature-requests/${requestId}/final-pdf`)
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    const publicFinal = await t
      .http()
      .get(`/api/v1/public/lease-signing/${token}/final-pdf`)
      .buffer(true)
      .expect(200);
    const portalFinal = await t
      .http()
      .get(`/api/v1/tenant/accounts/${tenantId}/tenancies/${tenancyId}/lease-document`)
      .set(auth(portalSession!))
      .buffer(true)
      .expect(200);

    const staffBytes = staffFinal.body as Buffer;
    expect(staffBytes.equals(publicFinal.body as Buffer)).toBe(true);
    expect(staffBytes.equals(portalFinal.body as Buffer)).toBe(true);
    expect(createHash('sha256').update(staffBytes).digest('hex')).toBe(csData.finalSha256);
    expect(countPdfPages(staffBytes)).toBe(frozenPages + 2);

    // Tenant got SMS with a link
    const sms = lastSmsTo(phone);
    expect(sms).toContain('CounterSign Estates has signed your lease');
    expect(sms).toContain('Download the signed copy:');

    // Audit entry exists
    const auditRow = await t.prisma.auditLog.findFirst({
      where: { orgId, entityId: requestId, action: 'lease_signing.countersigned' },
    });
    expect(auditRow).toBeTruthy();

    // Test 10: public final PDF still works after expiresAt has passed
    await t.prisma.signatureRequest.update({
      where: { id: requestId },
      data: { expiresAt: new Date(Date.now() - 86_400_000) },
    });
    const expiredFinal = await t
      .http()
      .get(`/api/v1/public/lease-signing/${token}/final-pdf`)
      .buffer(true)
      .expect(200);
    expect((expiredFinal.body as Buffer).equals(staffBytes)).toBe(true);

    // Public view shows COMPLETED with hasFinal: true
    const pubView = (await t.http().get(`/api/v1/public/lease-signing/${token}`).expect(200)).body
      .data;
    expect(pubView.status).toBe('COMPLETED');
    expect(pubView.hasFinal).toBe(true);

    // Test 7 (after COMPLETED): uploading a lease document -> 409 LEASE_E_SIGNED
    const newUploadId = await uploadLeasePdf();
    const attachBlocked = await post(
      `/tenancies/${tenancyId}/lease-document`,
      { uploadId: newUploadId },
      409,
    );
    expect(attachBlocked.body.error.code).toBe('LEASE_E_SIGNED');

    // Test 7 (after COMPLETED): sending another lease -> 409 LEASE_ALREADY_E_SIGNED
    const sendBlocked = await post(
      `/tenancies/${tenancyId}/signature-requests`,
      { kind: 'LEASE' },
      409,
    );
    expect(sendBlocked.body.error.code).toBe('LEASE_ALREADY_E_SIGNED');

    // Counter-signing twice -> 409
    const csTwice = await post(
      `/tenancies/${tenancyId}/signature-requests/${requestId}/countersign`,
      { consent: true, typedName: 'Owner CounterSigner' },
      409,
      owner,
      { 'X-Step-Up': stepUpToken },
    );
    expect(csTwice.body.error.code).toBe('SIGNATURE_REQUEST_NOT_SIGNED');

    // Cancelling COMPLETED -> 409
    await post(`/tenancies/${tenancyId}/signature-requests/${requestId}/cancel`, {}, 409);
  });

  // ── Test 4: Refusals ──
  it('enforces all counter-sign refusals (test 4)', async () => {
    const { tenancyId, phone } = await makeTenancy();
    // Create an unsigned (SENT) request first
    const sentReq = (
      await post(`/tenancies/${tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;

    // 1. No step-up -> 403 STEP_UP_REQUIRED
    const noStepUp = await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Owner Name' },
      403,
    );
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');

    // 2. Caretaker without tenancies:update -> 403
    const caretakerRoleId = await roleId(t, owner, 'CARETAKER');
    const caretakerEmail = `cs-caretaker.${++seq}@hodi.invalid`;
    await post(
      '/users/invitations',
      { firstName: 'Care', lastName: 'Taker', email: caretakerEmail, roleId: caretakerRoleId },
      201,
    );
    const caretaker = await acceptInvite(t, caretakerEmail);
    await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Caretaker Name' },
      403,
      caretaker,
    );

    // 3. Another organisation -> 404
    const otherOnboarded = await onboardOrg(t, admin, {
      name: 'Other Org Ltd',
      kind: 'LANDLORD',
      ownerEmail: `cs-other.${++seq}@hodi.invalid`,
      ownerPhone: nextPhone(),
    });
    await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Other Owner' },
      404,
      otherOnboarded.owner,
    );

    // 4. Status SENT -> 409 SIGNATURE_REQUEST_NOT_SIGNED (after step-up)
    const stepUpToken = await stepUp(t, owner, ownerPhone);
    const onSent = await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Owner Name' },
      409,
      owner,
      { 'X-Step-Up': stepUpToken },
    );
    expect(onSent.body.error.code).toBe('SIGNATURE_REQUEST_NOT_SIGNED');

    // Move to VIEWED -> still 409
    const dbRow = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: sentReq.id } });
    const token = cipher.decrypt(dbRow.tokenEnc, leaseSigningTokenContext(orgId));
    await t.http().get(`/api/v1/public/lease-signing/${token}`).expect(200);
    await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Owner Name' },
      409,
      owner,
      { 'X-Step-Up': stepUpToken },
    );

    // Sign as tenant so status is SIGNED
    await t.http().post(`/api/v1/public/lease-signing/${token}/code`).send({}).expect(200);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${token}/sign`)
      .send({
        documentSha256: sentReq.documentSha256,
        consent: true,
        typedName: 'Tenant Signed',
        code: lastCode(phone),
      })
      .expect(200);

    // 5. Consent false -> 422
    await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: false, typedName: 'Owner Name' },
      422,
      owner,
      { 'X-Step-Up': stepUpToken },
    );

    // 6. 1-char typedName -> 422
    await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'A' },
      422,
      owner,
      { 'X-Step-Up': stepUpToken },
    );

    // 7. Bad drawing -> 422
    await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Owner Name', drawnSignature: 'not-a-valid-png' },
      422,
      owner,
      { 'X-Step-Up': stepUpToken },
    );

    // 8. ENDED tenancy -> 409
    await t.prisma.tenancy.update({
      where: { id: tenancyId },
      data: { status: 'ENDED', endDate: new Date('2026-10-01') },
    });
    const onEnded = await post(
      `/tenancies/${tenancyId}/signature-requests/${sentReq.id}/countersign`,
      { consent: true, typedName: 'Owner Name' },
      409,
      owner,
      { 'X-Step-Up': stepUpToken },
    );
    expect(onEnded.body.error.code).toBe('TENANCY_NOT_CURRENT');
  });

  // ── Tests 5, 6 & Plan review change 1: concurrency races ──
  it('handles two counter-signs at once, cancel racing counter-sign, and upload racing counter-sign (tests 5, 6, race 1)', async () => {
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // Test 5: two counter-signs at once -> one 200 and one 409, one final file attached
    const { tenancyId: t5, phone: p5 } = await makeTenancy();
    const { requestId: r5 } = await sendAndSignAsTenant(t5, p5);

    const [c1, c2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/tenancies/${t5}/signature-requests/${r5}/countersign`)
        .set(auth(owner))
        .set('X-Step-Up', stepUpToken)
        .send({ consent: true, typedName: 'Staff One' }),
      t
        .http()
        .post(`/api/v1/tenancies/${t5}/signature-requests/${r5}/countersign`)
        .set(auth(owner))
        .set('X-Step-Up', stepUpToken)
        .send({ consent: true, typedName: 'Staff Two' }),
    ]);
    expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const winner = c1.status === 200 ? c1.body.data : c2.body.data;
    const dbT5 = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: t5 } });
    expect(dbT5.leaseUploadId).toBe(winner.finalUploadId);

    const attachedFinals = await t.prisma.upload.count({
      where: {
        orgId,
        purpose: 'LEASE_DOCUMENT',
        attachedAt: { not: null },
        id: winner.finalUploadId,
      },
    });
    expect(attachedFinals).toBe(1);

    // Test 6: cancel races counter-sign -> exactly one 200, one 409; if cancel wins, leaseUploadId unchanged
    const { tenancyId: t6, phone: p6 } = await makeTenancy();
    const { requestId: r6 } = await sendAndSignAsTenant(t6, p6);

    const [csRace, cancelRace] = await Promise.all([
      t
        .http()
        .post(`/api/v1/tenancies/${t6}/signature-requests/${r6}/countersign`)
        .set(auth(owner))
        .set('X-Step-Up', stepUpToken)
        .send({ consent: true, typedName: 'Race Staff' }),
      t
        .http()
        .post(`/api/v1/tenancies/${t6}/signature-requests/${r6}/cancel`)
        .set(auth(owner))
        .send({}),
    ]);
    expect([csRace.status, cancelRace.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const dbT6 = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: t6 } });
    if (cancelRace.status === 200) {
      expect(dbT6.leaseUploadId).toBeNull();
    } else {
      expect(dbT6.leaseUploadId).toBe(csRace.body.data.finalUploadId);
    }

    // Plan review change 1: upload races counter-sign
    const { tenancyId: tRace, phone: pRace } = await makeTenancy();
    const { requestId: rRace } = await sendAndSignAsTenant(tRace, pRace);
    const raceUploadId = await uploadLeasePdf();

    const [uploadRes, csUploadRace] = await Promise.all([
      t
        .http()
        .post(`/api/v1/tenancies/${tRace}/lease-document`)
        .set(auth(owner))
        .send({ uploadId: raceUploadId }),
      t
        .http()
        .post(`/api/v1/tenancies/${tRace}/signature-requests/${rRace}/countersign`)
        .set(auth(owner))
        .set('X-Step-Up', stepUpToken)
        .send({ consent: true, typedName: 'Upload Race Staff' }),
    ]);
    const dbTRace = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: tRace } });
    const dbRRace = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: rRace } });
    if (dbRRace.finalUploadId && dbTRace.leaseUploadId === dbRRace.finalUploadId) {
      // Upload either ran strictly before countersign (200/201) and was cleanly replaced, or lost CAS (409).
      // Critically, upload never overwrote the final.
      expect(dbTRace.leaseUploadId).toBe(dbRRace.finalUploadId);
      expect([200, 201, 409]).toContain(uploadRes.status);
    } else {
      expect(csUploadRace.status).toBe(409);
    }
  });

  // ── Tests 8 & 9: Replacing an upload (and leaseESigned false -> true) + Cancelling SIGNED ──
  it('replaces earlier upload (cleanup deletes old, keeps final) and allows cancelling SIGNED (tests 8, 9)', async () => {
    const stepUpToken = await stepUp(t, owner, ownerPhone);

    // Test 8: tenancy with an uploaded lease document
    const { tenancyId: t8, phone: p8 } = await makeTenancy();
    const oldUploadId = await uploadLeasePdf();
    await post(`/tenancies/${t8}/lease-document`, { uploadId: oldUploadId }, 200);

    // Plan review change 4: GET /tenancies/:id gives leaseESigned: false with only an uploaded lease
    const beforeESign = (await get(`/tenancies/${t8}`, 200)).body.data;
    expect(beforeESign.hasSignedLease).toBe(true);
    expect(beforeESign.leaseESigned).toBe(false);

    const { requestId: r8 } = await sendAndSignAsTenant(t8, p8);
    const cs8 = (
      await post(
        `/tenancies/${t8}/signature-requests/${r8}/countersign`,
        { consent: true, typedName: 'Owner Replace' },
        200,
        owner,
        { 'X-Step-Up': stepUpToken },
      )
    ).body.data;

    // Old upload is unattached; cleanup 2 days ahead deletes old but keeps final
    const oldRowBefore = await t.prisma.upload.findUnique({ where: { id: oldUploadId } });
    expect(oldRowBefore?.attachedAt).toBeNull();

    await uploads.cleanup(Date.now() + 2 * 86_400_000);
    const oldRowAfter = await t.prisma.upload.findUnique({ where: { id: oldUploadId } });
    const finalRowAfter = await t.prisma.upload.findUnique({ where: { id: cs8.finalUploadId } });
    expect(oldRowAfter).toBeNull();
    expect(finalRowAfter).not.toBeNull();

    const afterESign = (await get(`/tenancies/${t8}`, 200)).body.data;
    expect(afterESign.leaseESigned).toBe(true);

    // Test 9: cancelling a SIGNED request texts & notifies tenant, keeps Signature row, allows new send
    const {
      tenancyId: t9,
      tenantId: tenant9Id,
      phone: p9,
    } = await makeTenancy({
      withPortal: true,
    });
    const tenant9 = await t.prisma.tenant.findUniqueOrThrow({ where: { id: tenant9Id } });
    const { requestId: r9 } = await sendAndSignAsTenant(t9, p9);

    await post(`/tenancies/${t9}/signature-requests/${r9}/cancel`, {}, 200);

    // Tenant got lease_signing_cancelled SMS
    expect(lastSmsTo(p9)).toContain('cancelled the lease you signed');
    const cancelSmsRow = await t.prisma.smsLog.findFirst({
      where: { orgId, type: 'lease_signing_cancelled' },
      orderBy: { createdAt: 'desc' },
    });
    expect(cancelSmsRow).toBeTruthy();

    // Tenant got in-app notice
    const cancelNotice = await t.prisma.userNotification.findFirst({
      where: { userId: tenant9.userId!, orgId, kind: 'LEASE_SIGNING_CANCELLED' },
    });
    expect(cancelNotice).toBeTruthy();

    // Tenant's Signature row still exists as evidence
    const keptSig = await t.prisma.signature.findFirst({
      where: { subjectType: 'LEASE', subjectId: r9, supersededAt: null },
    });
    expect(keptSig).toBeTruthy();

    // A new send is allowed afterwards
    const resendNew = await post(`/tenancies/${t9}/signature-requests`, { kind: 'LEASE' }, 201);
    expect(resendNew.body.data.status).toBe('SENT');
  });

  // ── Test 11: Gaps left from slice 2 review ──
  it('covers slice 2 review gaps: ended tenancy on sign, decline/resend on closed, per-IP code limit, notices, phoneHash & drawing decryption (test 11)', async () => {
    // 1. Sending gives tenant an in-app notice, signing gives sender one, and phoneHash + drawing decrypt
    const {
      tenancyId: t11,
      tenantId: tenant11Id,
      phone: p11,
    } = await makeTenancy({
      withPortal: true,
    });
    const tenant11 = await t.prisma.tenant.findUniqueOrThrow({ where: { id: tenant11Id } });

    const { requestId: r11, token: tok11 } = await sendAndSignAsTenant(t11, p11, {
      withDrawing: true,
    });

    const tenantNotice = await t.prisma.userNotification.findFirst({
      where: { userId: tenant11.userId!, orgId, kind: 'LEASE_SIGNING_REQUEST' },
    });
    expect(tenantNotice).toBeTruthy();

    const senderNotice = await t.prisma.userNotification.findFirst({
      where: { userId: owner.body.user.id, orgId, kind: 'LEASE_SIGNED' },
    });
    expect(senderNotice).toBeTruthy();

    // Signature.phoneHash and drawnSignatureEnc verification
    const sig11 = await t.prisma.signature.findFirstOrThrow({
      where: { subjectType: 'LEASE', subjectId: r11, supersededAt: null },
    });
    expect(sig11.phoneHash).toBe(cipher.blindIndex(p11, `signature:phone:${orgId}`));
    expect(sig11.drawnSignatureEnc).toBeTruthy();
    const decryptedB64 = cipher.decrypt(sig11.drawnSignatureEnc!, signatureDrawingContext(orgId));
    const decryptedPng = Buffer.from(decryptedB64, 'base64');
    // PNG magic bytes: 89 50 4E 47
    expect(decryptedPng.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);

    // 2. Declining a SIGNED request and resending a SIGNED request -> 409, status stays SIGNED
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok11}/decline`)
      .send({ reason: 'Changed mind' })
      .expect(409);
    await post(`/tenancies/${t11}/signature-requests/${r11}/resend`, {}, 409);
    const stillSigned = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: r11 } });
    expect(stillSigned.status).toBe('SIGNED');

    // Resending a CANCELLED request -> 409, status stays CANCELLED
    const { tenancyId: tCanc } = await makeTenancy();
    const rCanc = (await post(`/tenancies/${tCanc}/signature-requests`, { kind: 'LEASE' }, 201))
      .body.data;
    await post(`/tenancies/${tCanc}/signature-requests/${rCanc.id}/cancel`, {}, 200);
    await post(`/tenancies/${tCanc}/signature-requests/${rCanc.id}/resend`, {}, 409);
    const stillCanc = await t.prisma.signatureRequest.findUniqueOrThrow({
      where: { id: rCanc.id },
    });
    expect(stillCanc.status).toBe('CANCELLED');

    // 3. Signing after tenancy ends -> 409 on sign (even with a previously issued valid code)
    const { tenancyId: tEnd, phone: pEnd } = await makeTenancy();
    const rEnd = (await post(`/tenancies/${tEnd}/signature-requests`, { kind: 'LEASE' }, 201)).body
      .data;
    const dbEnd = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: rEnd.id } });
    const tokEnd = cipher.decrypt(dbEnd.tokenEnc, leaseSigningTokenContext(orgId));
    await t.http().post(`/api/v1/public/lease-signing/${tokEnd}/code`).send({}).expect(200);
    const endCode = lastCode(pEnd);

    await t.prisma.tenancy.update({
      where: { id: tEnd },
      data: { status: 'ENDED', endDate: new Date('2026-10-01') },
    });
    const signAfterEnd = await t
      .http()
      .post(`/api/v1/public/lease-signing/${tokEnd}/sign`)
      .send({
        documentSha256: rEnd.documentSha256,
        consent: true,
        typedName: 'Late Signer',
        code: endCode,
      })
      .expect(409);
    expect(signAfterEnd.body.error.code).toBe('TENANCY_NOT_CURRENT');

    // 4. 11th code from one IP within an hour is 429, across two requests
    await t.app.get(RateLimitService).reset('lease-sign:code:ip:');
    const { tenancyId: tIp1 } = await makeTenancy();
    const { tenancyId: tIp2 } = await makeTenancy();
    const { tenancyId: tIp3 } = await makeTenancy();
    const tokens: string[] = [];
    for (const tid of [tIp1, tIp2, tIp3]) {
      const r = (await post(`/tenancies/${tid}/signature-requests`, { kind: 'LEASE' }, 201)).body
        .data;
      const row = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: r.id } });
      tokens.push(cipher.decrypt(row.tokenEnc, leaseSigningTokenContext(orgId)));
    }
    for (let i = 0; i < 5; i++) {
      await t.http().post(`/api/v1/public/lease-signing/${tokens[0]}/code`).send({}).expect(200);
    }
    for (let i = 0; i < 5; i++) {
      await t.http().post(`/api/v1/public/lease-signing/${tokens[1]}/code`).send({}).expect(200);
    }
    await t.http().post(`/api/v1/public/lease-signing/${tokens[2]}/code`).send({}).expect(429);
  });
});
