import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { leaseSigningTokenContext } from '../src/modules/portfolio/tenancies/lease-signing.rules.js';
import { renewalOfferTokenContext } from '../src/modules/portfolio/tenancies/renewal-offers.rules.js';
import {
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

function addDaysStr(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  return dt.toISOString().slice(0, 10);
}

describe('Phase 17, slice 6 — Pausing e-signing (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let ownerPhone: string;
  let propId: string;
  let cipher: FieldCipher;
  let unitSeq = 0;
  let phoneSeq = 4000;

  const today = todayInNairobi();

  const nextPhone = () => `+254724${String(++phoneSeq).padStart(6, '0')}`;

  const post = (
    path: string,
    body: object,
    expectStatus: number,
    session?: Session,
    extraHeaders?: Record<string, string>,
  ) => {
    let req = t
      .http()
      .post(`/api/v1${path}`)
      .set(auth(session ?? owner));
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) req = req.set(k, v);
    }
    return req.send(body).expect(expectStatus);
  };

  const patch = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .patch(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

  const get = (path: string, expectStatus: number, session?: Session) =>
    t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .expect(expectStatus);

  async function makeTenancy(opts?: { leaseEndDaysFromToday?: number; withPortal?: boolean }) {
    const unitNumber = `PS-${++unitSeq}`;
    const uRes = await post(
      '/units',
      { propertyId: propId, number: unitNumber, floor: 1, rentAmount: 30_000_00 },
      201,
    );
    const unitId = uRes.body.data.id as string;

    const phone = nextPhone();
    const tRes = await post(
      '/tenants',
      { firstName: `Pause${unitSeq}`, lastName: 'Tenant', phone },
      201,
    );
    const tenantId = tRes.body.data.id as string;
    const leaseEnd = addDaysStr(today, opts?.leaseEndDaysFromToday ?? 200);

    const tenRes = await post(
      '/tenancies',
      {
        unitId,
        tenantId,
        startDate: addDaysStr(today, -60),
        leaseEndDate: leaseEnd,
        rentAmount: 30_000_00,
        depositHeld: 30_000_00,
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

  async function requestToken(requestId: string): Promise<string> {
    const row = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
    return cipher.decrypt(row.tokenEnc, leaseSigningTokenContext(row.orgId));
  }

  async function offerToken(offerId: string): Promise<string> {
    const row = await t.prisma.renewalOffer.findUniqueOrThrow({ where: { id: offerId } });
    return cipher.decrypt(row.tokenEnc, renewalOfferTokenContext(row.orgId));
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);
    cipher = t.app.get(FieldCipher);

    const adminEmail = 'pause-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    ownerPhone = nextPhone();
    const onboarded = await onboardOrg(t, admin, {
      name: 'Pause Estates',
      kind: 'LANDLORD',
      ownerEmail: 'pause-owner@hodi.invalid',
      ownerPhone,
    });
    owner = onboarded.owner;

    const pRes = await post(
      '/properties',
      { code: 'PSE', name: 'Pause Court', county: 'Nairobi', location: 'Westlands' },
      201,
    );
    propId = pRes.body.data.id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 3: Pause while SENT/VIEWED ──
  it('pauses open requests when e-signing is switched off and resumes when switched back on (test 3)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const ten1 = await makeTenancy({ withPortal: true });
    const ten2 = await makeTenancy();

    const req1 = (
      await post(`/tenancies/${ten1.tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;
    const req2 = (
      await post(`/tenancies/${ten2.tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;
    const tok1 = await requestToken(req1.id);
    const tok2 = await requestToken(req2.id);

    // Switch e-signing off
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);

    // getPublic gives paused: true
    const pubPaused = (await t.http().get(`/api/v1/public/lease-signing/${tok1}`).expect(200)).body
      .data;
    expect(pubPaused.paused).toBe(true);

    // code, sign, and resend all return 409 E_SIGNING_PAUSED
    const codeRes = await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok1}/code`)
      .send({})
      .expect(409);
    expect(codeRes.body.error.code).toBe('E_SIGNING_PAUSED');

    const signRes = await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok1}/sign`)
      .send({
        documentSha256: pubPaused.documentSha256,
        consent: true,
        typedName: 'Pause Tenant',
        code: '123456',
      })
      .expect(409);
    expect(signRes.body.error.code).toBe('E_SIGNING_PAUSED');

    const resendRes = await post(
      `/tenancies/${ten1.tenancyId}/signature-requests/${req1.id}/resend`,
      {},
      409,
    );
    expect(resendRes.body.error.code).toBe('E_SIGNING_PAUSED');

    // Portal open list is empty while paused
    const openPortal = (
      await get(`/tenant/accounts/${ten1.tenantId}/signature-requests`, 200, ten1.portalSession!)
    ).body.data;
    expect(openPortal).toEqual([]);

    // The staff list still shows the paused request (staff lists aren't affected by the pause)
    const staffList = (await get(`/tenancies/${ten1.tenancyId}/signature-requests`, 200)).body
      .data as { id: string }[];
    expect(staffList.map((r) => r.id)).toEqual([req1.id]);

    // Decline still works on the second tenancy's request
    const decRes = await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok2}/decline`)
      .send({ reason: 'Need to review rent' })
      .expect(200);
    expect(decRes.body.data.status).toBe('DECLINED');

    // Switch e-signing back on: paused: false, code and sign succeed
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const pubResumed = (await t.http().get(`/api/v1/public/lease-signing/${tok1}`).expect(200)).body
      .data;
    expect(pubResumed.paused).toBe(false);

    await t.http().post(`/api/v1/public/lease-signing/${tok1}/code`).send({}).expect(200);
    const signed = await t
      .http()
      .post(`/api/v1/public/lease-signing/${tok1}/sign`)
      .send({
        documentSha256: pubResumed.documentSha256,
        consent: true,
        typedName: 'Pause Tenant',
        code: lastCode(ten1.phone),
      })
      .expect(200);
    expect(signed.body.data.status).toBe('SIGNED');
  });

  // ── Tests 4 & 5: Counter-sign while paused & completed stays valid ──
  it('blocks counter-sign while paused, allows cancel, resumes counter-sign, and keeps completed downloads valid (tests 4 & 5)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const tenA = await makeTenancy();
    const tenB = await makeTenancy();

    // Tenant signs on both tenancies while e-signing is on
    const reqA = (
      await post(`/tenancies/${tenA.tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;
    const reqB = (
      await post(`/tenancies/${tenB.tenancyId}/signature-requests`, { kind: 'LEASE' }, 201)
    ).body.data;

    for (const [req, phone] of [
      [reqA, tenA.phone],
      [reqB, tenB.phone],
    ] as const) {
      const tok = await requestToken(req.id);
      const pub = (await t.http().get(`/api/v1/public/lease-signing/${tok}`).expect(200)).body.data;
      await t.http().post(`/api/v1/public/lease-signing/${tok}/code`).send({}).expect(200);
      await t
        .http()
        .post(`/api/v1/public/lease-signing/${tok}/sign`)
        .send({
          documentSha256: pub.documentSha256,
          consent: true,
          typedName: 'Signed Tenant',
          code: lastCode(phone),
        })
        .expect(200);
    }

    // Switch e-signing off
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);

    // A SIGNED request reads as paused on the public page too
    const tokA = await requestToken(reqA.id);
    const pubSigned = (await t.http().get(`/api/v1/public/lease-signing/${tokA}`).expect(200)).body
      .data;
    expect(pubSigned.status).toBe('SIGNED');
    expect(pubSigned.paused).toBe(true);

    // Counter-sign on A returns 409 E_SIGNING_PAUSED
    const stepUpTok = await stepUp(t, owner, ownerPhone);
    const csPaused = await post(
      `/tenancies/${tenA.tenancyId}/signature-requests/${reqA.id}/countersign`,
      { consent: true, typedName: 'Owner Signer' },
      409,
      owner,
      { 'X-Step-Up': stepUpTok },
    );
    expect(csPaused.body.error.code).toBe('E_SIGNING_PAUSED');

    // Cancel still works on B's SIGNED request
    const cancelRes = await post(
      `/tenancies/${tenB.tenancyId}/signature-requests/${reqB.id}/cancel`,
      {},
      200,
    );
    expect(cancelRes.body.data.status).toBe('CANCELLED');

    // Switch e-signing back on: counter-sign on A succeeds
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const csOk = await post(
      `/tenancies/${tenA.tenancyId}/signature-requests/${reqA.id}/countersign`,
      { consent: true, typedName: 'Owner Signer' },
      200,
      owner,
      { 'X-Step-Up': stepUpTok },
    );
    expect(csOk.body.data.status).toBe('COMPLETED');

    // Test 5: Completed stays valid & downloadable after switching e-signing off
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);
    const pubCompleted = (await t.http().get(`/api/v1/public/lease-signing/${tokA}`).expect(200))
      .body.data;
    expect(pubCompleted.paused).toBe(false);

    await get(`/tenancies/${tenA.tenancyId}/signature-requests/${reqA.id}/final-pdf`, 200);
    await t.http().get(`/api/v1/public/lease-signing/${tokA}/final-pdf`).expect(200);
  });

  // ── Test 6: Renewal while paused ──
  it('pauses a renewal offer in SIGNING and still allows withdrawing it (test 6)', async () => {
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const ten = await makeTenancy({ leaseEndDaysFromToday: 40 });

    // Send renewal offer (ending 1 year later)
    const offer = (
      await post(
        `/tenancies/${ten.tenancyId}/renewal-offers`,
        { newLeaseEndDate: addDaysStr(ten.leaseEnd, 365) },
        201,
      )
    ).body.data;
    const oTok = await offerToken(offer.id);

    // Tenant accepts -> moves offer to SIGNING and creates a RENEWAL SignatureRequest
    const accepted = (
      await t.http().post(`/api/v1/public/renewal-offers/${oTok}/accept`).send({}).expect(200)
    ).body.data;
    expect(accepted.status).toBe('SIGNING');
    const reqTok = (accepted.signPath as string).replace(/^\/l\//, '');
    const sigRow = await t.prisma.signatureRequest.findFirstOrThrow({
      where: { renewalOfferId: offer.id },
    });
    const reqId = sigRow.id;

    // Switch e-signing off -> renewal's signature request is paused
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);
    const pubPaused = (await t.http().get(`/api/v1/public/lease-signing/${reqTok}`).expect(200))
      .body.data;
    expect(pubPaused.paused).toBe(true);

    const codePaused = await t
      .http()
      .post(`/api/v1/public/lease-signing/${reqTok}/code`)
      .send({})
      .expect(409);
    expect(codePaused.body.error.code).toBe('E_SIGNING_PAUSED');

    // Withdrawing the offer still works and cancels the linked signature request
    const withdrawn = (
      await post(`/tenancies/${ten.tenancyId}/renewal-offers/${offer.id}/withdraw`, {}, 200)
    ).body.data;
    expect(withdrawn.status).toBe('WITHDRAWN');

    const reqRow = await t.prisma.signatureRequest.findUniqueOrThrow({ where: { id: reqId } });
    expect(reqRow.status).toBe('CANCELLED');
  });
});
