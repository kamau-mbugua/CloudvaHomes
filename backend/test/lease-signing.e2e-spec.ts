import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { UploadsService } from '../src/modules/files/uploads.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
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
  type Session,
  type TestApp,
} from './helpers.js';

async function makeValidSignatureDataUrl(): Promise<string> {
  const png = await sharp({
    create: { width: 80, height: 40, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

type Res = { status: number; body: any; text: string; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

/**
 * Phase 17, slice 2 — Sending a lease for signing & tenant signing by SMS code (E2E tests 4–13).
 */
describe('Lease signing (e2e, phase 17 slice 2)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let uploads: UploadsService;
  let seq = 770000;

  const nextPhone = () => `+2547${String(++seq).padStart(8, '0')}`;

  const get = async (path: string, expected = 200, session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(session)), expected);

  const post = async (path: string, body: object, expected = 201, session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(session)).send(body), expected);

  const patch = async (path: string, body: object, expected = 200, session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(session)).send(body), expected);

  async function addUserWithRole(
    rId: string,
    propertyIds: string[] = [],
    orgOwner = owner,
    targetOrgId = orgId,
  ): Promise<Session> {
    const email = `staff.${++seq}@leasesign.invalid`;
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(orgOwner))
      .send({ firstName: 'Staff', lastName: `User${seq}`, email, roleId: rId })
      .expect(201);
    const session = await acceptInvite(t, email);
    if (propertyIds.length > 0) {
      await t.prisma.membership.updateMany({
        where: { orgId: targetOrgId, userId: res.body.data.userId },
        data: { propertyIds },
      });
    }
    return session;
  }

  async function seedTenancy(
    opts: { startDate?: string; leaseEndDate?: string | null; mode?: 'RENTAL' | 'ESTATE' } = {},
  ) {
    const prop = (
      await post('/properties', {
        name: 'Kilimani Sign Court',
        code: `KS${++seq % 900}`,
        mode: opts.mode ?? 'RENTAL',
      })
    ).data;
    const unit = (
      await post('/units', { propertyId: prop.id, number: `U${seq % 99}`, rentAmount: 3_000_000 })
    ).data;
    const phone = nextPhone();
    const tenant = (
      await post('/tenants', {
        firstName: 'Amina',
        lastName: 'Ochieng',
        phone,
        email: `amina.${seq}@example.invalid`,
      })
    ).data;
    const tenancy = (
      await post('/tenancies', {
        unitId: unit.id,
        tenantId: tenant.id,
        startDate: opts.startDate ?? '2026-01-01',
        ...(opts.leaseEndDate ? { leaseEndDate: opts.leaseEndDate } : {}),
        rentAmount: 3_000_000,
      })
    ).data;
    await post(`/tenants/${tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const verify = check(
      await t
        .http()
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: lastCode(phone) }),
      200,
    );
    const tenantSession: Session = {
      token: verify.data.accessToken,
      refreshCookie: '',
      body: verify.data,
    };
    return { prop, unit, tenant, phone, tenancy, tenantSession };
  }

  async function decryptRequestToken(requestId: string): Promise<string> {
    const row = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
    return t.app.get(FieldCipher).decrypt(row.tokenEnc, leaseSigningTokenContext(row.orgId));
  }

  async function fetchBuffer(path: string, session?: Session): Promise<Buffer> {
    let req = t.http().get(`/api/v1${path}`);
    if (session) req = req.set(auth(session));
    const res = await req
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return res.body as Buffer;
  }

  beforeAll(async () => {
    t = await createTestApp();
    uploads = t.app.get(UploadsService);
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    outbox.length = 0;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner, orgId } = await onboardOrg(t, admin, {
      name: 'Kilimani Homes Ltd',
      ownerEmail: 'owner@leasesign.invalid',
      ownerPhone: '+254700009980',
    }));
  });

  // ── Test 4: Off by default, switch on -> 201, SMS, stored PDF + cleanup survival ──

  it('blocks sending when off, sends when on, stores attached PDF matching hash, and survives upload cleanup (test 4)', async () => {
    const { tenancy, phone } = await seedTenancy();
    outbox.length = 0;

    // Default off -> 409 E_SIGNING_OFF
    const offRes = await post(
      `/tenancies/${tenancy.id}/signature-requests`,
      { kind: 'LEASE' },
      409,
    );
    expect(offRes.error.code).toBe('E_SIGNING_OFF');

    // Switch on
    const orgUpdated = (await patch('/organization', { leases: { eSignEnabled: true } })).data;
    expect(orgUpdated.leases).toEqual({ eSignEnabled: true });

    // Send -> 201 SENT
    const sent = (await post(`/tenancies/${tenancy.id}/signature-requests`, { kind: 'LEASE' }, 201))
      .data;
    expect(sent.status).toBe('SENT');
    expect(sent.smsSent).toBe(true);
    expect(sent.documentSha256).toHaveLength(64);

    // SMS went to tenant with signing link
    const sms = outbox.find((m) => m.channel === 'sms' && m.to === phone);
    expect(sms).toBeDefined();

    // Plan review #1: upload cleanup 2 days ahead must NOT delete the attached PDF
    await uploads.cleanup(Date.now() + 2 * 86_400_000);

    const token = await decryptRequestToken(sent.id);
    const staffBytes = await fetchBuffer(
      `/tenancies/${tenancy.id}/signature-requests/${sent.id}/pdf`,
      owner,
    );
    const pubBytes = await fetchBuffer(`/public/lease-signing/${token}/pdf`);
    expect(staffBytes.equals(pubBytes)).toBe(true);
    expect(createHash('sha256').update(staffBytes).digest('hex')).toBe(sent.documentSha256);
  });

  // ── Test 5: Refusals when sending + two concurrent sends ──

  it('enforces all send refusals and turns concurrent sends into one 201 and one 409 (test 5)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } });

    // 1. OWNERSHIP tenancy -> 409
    const estateProp = (
      await post('/properties', { name: 'Estate One', code: 'EST', mode: 'ESTATE' })
    ).data;
    const estUnit = (
      await post('/units', { propertyId: estateProp.id, number: 'E1', rentAmount: 3_000_000 })
    ).data;
    const ownership = (
      await post(`/units/${estUnit.id}/owners`, {
        tenant: {
          firstName: 'Owner',
          lastName: 'One',
          phone: nextPhone(),
          email: `own.${seq}@example.invalid`,
        },
        startDate: '2026-01-01',
        billingDay: 1,
      })
    ).data;
    await post(`/tenancies/${ownership.id}/signature-requests`, { kind: 'LEASE' }, 409);

    // 2. ENDED tenancy -> 409
    const { tenancy: endedTenancy } = await seedTenancy();
    await t.prisma.tenancy.update({
      where: { id: endedTenancy.id },
      data: { status: 'ENDED', endDate: new Date('2026-02-01') },
    });
    await post(`/tenancies/${endedTenancy.id}/signature-requests`, { kind: 'LEASE' }, 409);

    // 3. Lease of 24 months + 1 day -> 422 LEASE_TOO_LONG_FOR_E_SIGN; 24 months exact -> 201
    const { tenancy: tooLong } = await seedTenancy({
      startDate: '2026-08-31',
      leaseEndDate: '2028-09-01',
    });
    const tooLongRes = await post(
      `/tenancies/${tooLong.id}/signature-requests`,
      { kind: 'LEASE' },
      422,
    );
    expect(tooLongRes.error.code).toBe('LEASE_TOO_LONG_FOR_E_SIGN');

    const { tenancy: exact24 } = await seedTenancy({
      startDate: '2026-08-31',
      leaseEndDate: '2028-08-31',
    });
    await post(`/tenancies/${exact24.id}/signature-requests`, { kind: 'LEASE' }, 201);

    // 4. Phone changed 2 days ago -> 409 TENANT_PHONE_RECENTLY_CHANGED
    const { tenant: recentPhoneTenant, tenancy: recentPhoneTenancy } = await seedTenancy();
    await t.prisma.tenant.update({
      where: { id: recentPhoneTenant.id },
      data: { phoneChangedAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    const phoneErr = await post(
      `/tenancies/${recentPhoneTenancy.id}/signature-requests`,
      { kind: 'LEASE' },
      409,
    );
    expect(phoneErr.error.code).toBe('TENANT_PHONE_RECENTLY_CHANGED');

    // 5. Second send while open -> 409 SIGNATURE_REQUEST_OPEN
    const dupErr = await post(
      `/tenancies/${exact24.id}/signature-requests`,
      { kind: 'LEASE' },
      409,
    );
    expect(dupErr.error.code).toBe('SIGNATURE_REQUEST_OPEN');

    // 6. Plan review #2: two concurrent sends -> one 201, one 409
    const { prop, tenancy: raceTenancy } = await seedTenancy();
    const [r1, r2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/tenancies/${raceTenancy.id}/signature-requests`)
        .set(auth(owner))
        .send({ kind: 'LEASE' }),
      t
        .http()
        .post(`/api/v1/tenancies/${raceTenancy.id}/signature-requests`)
        .set(auth(owner))
        .send({ kind: 'LEASE' }),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([201, 409]);

    // 7. Caretaker without tenancies:update -> 403
    const viewOnlyRole = (
      await post('/roles', {
        name: 'Caretaker (view only)',
        permissions: ['properties:view', 'units:view', 'tenancies:view'],
      })
    ).data;
    const caretaker = await addUserWithRole(viewOnlyRole.id, [prop.id]);
    await post(
      `/tenancies/${raceTenancy.id}/signature-requests`,
      { kind: 'LEASE' },
      403,
      caretaker,
    );

    // 8. Another organisation's tenancy -> 404
    const org2 = await onboardOrg(t, admin, {
      name: 'Other Org',
      ownerEmail: 'other@leasesign.invalid',
      ownerPhone: '+254700009982',
    });
    await patch('/organization', { leases: { eSignEnabled: true } }, 200, org2.owner);
    await post(
      `/tenancies/${raceTenancy.id}/signature-requests`,
      { kind: 'LEASE' },
      404,
      org2.owner,
    );
  });

  // ── Tests 6, 7, 13: Public link, signing, concurrency, evidence, and tenant portal ──

  it('handles public link, signing with evidence, concurrent signs, and tenant portal visibility (tests 6, 7, 13)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } });
    const { tenant, phone, tenancy, tenantSession } = await seedTenancy();
    const { tenant: otherTenant, tenantSession: otherSession } = await seedTenancy();

    const sent = (await post(`/tenancies/${tenancy.id}/signature-requests`, { kind: 'LEASE' }, 201))
      .data;
    const token = await decryptRequestToken(sent.id);

    // Test 13: tenant portal lists the open request with its /l/ link; another tenant doesn't see it
    const portalOpen = (
      await get(`/tenant/accounts/${tenant.id}/signature-requests`, 200, tenantSession)
    ).data as any[];
    expect(portalOpen).toHaveLength(1);
    expect(portalOpen[0].signPath).toBe(`/l/${token}`);

    const otherPortal = (
      await get(`/tenant/accounts/${otherTenant.id}/signature-requests`, 200, otherSession)
    ).data as any[];
    expect(otherPortal).toEqual([]);

    // Test 6: Unknown token -> 404; first GET sets VIEWED; PDF returns stored bytes
    await t.http().get('/api/v1/public/lease-signing/nonexistent-token-1234567890').expect(404);
    const pubView = check(await t.http().get(`/api/v1/public/lease-signing/${token}`), 200).data;
    expect(pubView.status).toBe('VIEWED');
    expect(pubView.documentSha256).toBe(sent.documentSha256);

    // Send code
    outbox.length = 0;
    check(await t.http().post(`/api/v1/public/lease-signing/${token}/code`).send({}), 200);
    const signCode = lastCode(phone);

    // Test 7: Validation failures don't burn the code:
    // - wrong hash -> 409 LEASE_CHANGED
    const badHash = check(
      await t
        .http()
        .post(`/api/v1/public/lease-signing/${token}/sign`)
        .send({
          documentSha256: '0'.repeat(64),
          consent: true,
          typedName: 'Amina Ochieng',
          code: signCode,
        }),
      409,
    );
    expect(badHash.error.code).toBe('LEASE_CHANGED');

    // - consent false / 1-char name -> 422
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${token}/sign`)
      .send({
        documentSha256: sent.documentSha256,
        consent: false,
        typedName: 'Amina Ochieng',
        code: signCode,
      })
      .expect(422);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${token}/sign`)
      .send({
        documentSha256: sent.documentSha256,
        consent: true,
        typedName: 'A',
        code: signCode,
      })
      .expect(422);

    // - wrong code -> 422 (never 401) and nothing written
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${token}/sign`)
      .send({
        documentSha256: sent.documentSha256,
        consent: true,
        typedName: 'Amina Ochieng',
        code: '000000',
      })
      .expect(422);
    expect(await t.prisma.signature.count({ where: { subjectId: sent.id } })).toBe(0);

    // - two signs at once -> one 200, one 409/422, exactly one Signature row
    const signPayload = {
      documentSha256: sent.documentSha256,
      consent: true,
      typedName: 'Amina Ochieng',
      code: signCode,
      drawnSignature: await makeValidSignatureDataUrl(),
    };
    const [s1, s2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/public/lease-signing/${token}/sign`)
        .set('User-Agent', 'LeaseSignTest/1.0')
        .send(signPayload),
      t
        .http()
        .post(`/api/v1/public/lease-signing/${token}/sign`)
        .set('User-Agent', 'LeaseSignTest/1.0')
        .send(signPayload),
    ]);
    expect([s1.status, s2.status]).toContain(200);
    expect(s1.status === 200 && s2.status === 200).toBe(false);

    // Signing again after SIGNED -> 409
    await t.http().post(`/api/v1/public/lease-signing/${token}/sign`).send(signPayload).expect(409);

    // Verify Signature evidence
    const sigs = await t.prisma.signature.findMany({
      where: { subjectType: 'LEASE', subjectId: sent.id },
    });
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.witnessedById).toBeNull();
    expect(sigs[0]!.typedName).toBe('Amina Ochieng');
    expect(sigs[0]!.sentTo).toContain('•••');
    expect(sigs[0]!.phoneHash).toBeTruthy();
    expect(sigs[0]!.contentSha256).toBe(sent.documentSha256);
    expect(sigs[0]!.documentSha256).toBe(sent.documentSha256);
    expect(sigs[0]!.drawnSignatureEnc).not.toBeNull();
    expect(sigs[0]!.userAgent).toBe('LeaseSignTest/1.0');
    expect(sigs[0]!.ip).toBeTruthy();

    // Test 13: Portal no longer lists the signed request
    const portalAfter = (
      await get(`/tenant/accounts/${tenant.id}/signature-requests`, 200, tenantSession)
    ).data as any[];
    expect(portalAfter).toEqual([]);
  });

  // ── Tests 8, 9, 10, 11, 12: Changes after sending, expiry, decline, resend/cancel, code rate limits ──

  it('freezes PDF across edits, enforces post-send checks, expiry, decline, resend/cancel, and code rate limits (tests 8–12)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } });

    // Test 8a: Template & rent edits after sending don't change stored PDF or hash
    const tpl = (
      await post('/lease-templates', { name: 'Freeze Tpl', clauses: ['ORIGINAL CLAUSE {{rent}}'] })
    ).data;
    await post(`/lease-templates/${tpl.id}/default`, {}, 200);

    const { tenancy: tFreeze, tenant: tenantFreeze } = await seedTenancy();
    const sentFreeze = (
      await post(`/tenancies/${tFreeze.id}/signature-requests`, { kind: 'LEASE' }, 201)
    ).data;
    const tokenFreeze = await decryptRequestToken(sentFreeze.id);
    const originalBytes = await fetchBuffer(`/public/lease-signing/${tokenFreeze}/pdf`);

    await patch(`/lease-templates/${tpl.id}`, {
      name: 'Freeze Tpl',
      clauses: ['CHANGED CLAUSE {{rent}}'],
    });
    await t.prisma.tenancy.update({ where: { id: tFreeze.id }, data: { rentAmount: 9_900_000n } });
    const afterEditBytes = await fetchBuffer(`/public/lease-signing/${tokenFreeze}/pdf`);
    expect(afterEditBytes.equals(originalBytes)).toBe(true);

    // Test 8c: Phone changed after sending -> 409 on code and sign
    await t.prisma.tenant.update({
      where: { id: tenantFreeze.id },
      data: { phoneChangedAt: new Date() },
    });
    await t.http().post(`/api/v1/public/lease-signing/${tokenFreeze}/code`).send({}).expect(409);
    await t
      .http()
      .post(`/api/v1/public/lease-signing/${tokenFreeze}/sign`)
      .send({
        documentSha256: sentFreeze.documentSha256,
        consent: true,
        typedName: 'Amina Ochieng',
        code: '123456',
      })
      .expect(409);

    // Test 8b: Tenancy ended before signing -> 409 on code and sign
    await t.prisma.tenant.update({
      where: { id: tenantFreeze.id },
      data: { phoneChangedAt: null },
    });
    await t.prisma.tenancy.update({
      where: { id: tFreeze.id },
      data: { status: 'ENDED', endDate: new Date('2026-02-01') },
    });
    await t.http().post(`/api/v1/public/lease-signing/${tokenFreeze}/code`).send({}).expect(409);

    // Test 9: Expiry -> link shows EXPIRED, actions 409, new send succeeds leaving old EXPIRED
    const { tenancy: tExp } = await seedTenancy();
    const oldReq = (await post(`/tenancies/${tExp.id}/signature-requests`, { kind: 'LEASE' }, 201))
      .data;
    const oldToken = await decryptRequestToken(oldReq.id);
    await t.prisma.signatureRequest.update({
      where: { id: oldReq.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(
      check(await t.http().get(`/api/v1/public/lease-signing/${oldToken}`), 200).data.status,
    ).toBe('EXPIRED');
    await t.http().post(`/api/v1/public/lease-signing/${oldToken}/code`).send({}).expect(409);
    const newReq = (await post(`/tenancies/${tExp.id}/signature-requests`, { kind: 'LEASE' }, 201))
      .data;
    expect(newReq.status).toBe('SENT');
    expect(
      (await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: oldReq.id } })).status,
    ).toBe('EXPIRED');

    // Test 10: Decline -> DECLINED with reason, sender notified, further actions 409
    const newToken = await decryptRequestToken(newReq.id);
    const dec = check(
      await t
        .http()
        .post(`/api/v1/public/lease-signing/${newToken}/decline`)
        .send({ reason: 'Wrong rent figure' }),
      200,
    ).data;
    expect(dec.status).toBe('DECLINED');
    expect(dec.declineReason).toBe('Wrong rent figure');
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'LEASE_DECLINED' } }),
    ).toBe(1);
    await t.http().post(`/api/v1/public/lease-signing/${newToken}/code`).send({}).expect(409);

    // Test 11: Resend (3/hour -> 4th is 429) & Cancel (actions 409, PDF 404) & audited
    const { tenancy: tRC } = await seedTenancy();
    const rcReq = (await post(`/tenancies/${tRC.id}/signature-requests`, { kind: 'LEASE' }, 201))
      .data;
    const rcToken = await decryptRequestToken(rcReq.id);

    for (let i = 0; i < 3; i++) {
      await post(`/tenancies/${tRC.id}/signature-requests/${rcReq.id}/resend`, {}, 200);
    }
    await post(`/tenancies/${tRC.id}/signature-requests/${rcReq.id}/resend`, {}, 429);

    await post(`/tenancies/${tRC.id}/signature-requests/${rcReq.id}/cancel`, {}, 200);
    await post(`/tenancies/${tRC.id}/signature-requests/${rcReq.id}/cancel`, {}, 409);
    await t.http().get(`/api/v1/public/lease-signing/${rcToken}/pdf`).expect(404);
    await t.http().post(`/api/v1/public/lease-signing/${rcToken}/code`).send({}).expect(409);

    expect(
      await t.prisma.auditLog.count({
        where: { orgId, entityId: rcReq.id, action: 'lease_signing.resent' },
      }),
    ).toBe(3);
    expect(
      await t.prisma.auditLog.count({
        where: { orgId, entityId: rcReq.id, action: 'lease_signing.cancelled' },
      }),
    ).toBe(1);

    // Test 12: Code rate limit — 6th code within 10 minutes is 429
    const { tenancy: tRL } = await seedTenancy();
    const rlReq = (await post(`/tenancies/${tRL.id}/signature-requests`, { kind: 'LEASE' }, 201))
      .data;
    const rlToken = await decryptRequestToken(rlReq.id);
    for (let i = 0; i < 5; i++) {
      await t.http().post(`/api/v1/public/lease-signing/${rlToken}/code`).send({}).expect(200);
    }
    await t.http().post(`/api/v1/public/lease-signing/${rlToken}/code`).send({}).expect(429);
  });
});
