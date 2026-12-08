import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { UploadsService } from '../src/modules/files/uploads.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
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

function addDaysStr(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  return dt.toISOString().slice(0, 10);
}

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

describe('Phase 17, slice 6 — Paper lease addenda (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let propId: string;
  let uploads: UploadsService;
  let unitSeq = 0;
  let phoneSeq = 5000;

  const today = todayInNairobi();

  const nextPhone = () => `+254725${String(++phoneSeq).padStart(6, '0')}`;

  const post = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .post(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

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

  async function makeTenancy(opts?: { withPortal?: boolean }) {
    const unitNumber = `PA-${++unitSeq}`;
    const uRes = await post(
      '/units',
      { propertyId: propId, number: unitNumber, floor: 1, rentAmount: 32_000_00 },
      201,
    );
    const unitId = uRes.body.data.id as string;

    const phone = nextPhone();
    const tRes = await post(
      '/tenants',
      { firstName: `Paper${unitSeq}`, lastName: 'Tenant', phone },
      201,
    );
    const tenantId = tRes.body.data.id as string;
    const leaseEnd = addDaysStr(today, 200);

    const tenRes = await post(
      '/tenancies',
      {
        unitId,
        tenantId,
        startDate: addDaysStr(today, -60),
        leaseEndDate: leaseEnd,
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

    return { tenancyId, tenantId, unitId, phone, leaseEnd, portalSession };
  }

  async function uploadScan(bytes: Buffer, filename = 'scan.pdf', contentType = 'application/pdf') {
    const res = await t
      .http()
      .post('/api/v1/uploads')
      .set(auth(owner))
      .field('purpose', 'LEASE_DOCUMENT')
      .attach('file', bytes, { filename, contentType })
      .expect(201);
    return res.body.data.id as string;
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);
    uploads = t.app.get(UploadsService);

    const adminEmail = 'paper-add-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    const onboarded = await onboardOrg(t, admin, {
      name: 'Paper Addenda Estates',
      kind: 'LANDLORD',
      ownerEmail: 'paper-add-owner@hodi.invalid',
      ownerPhone: nextPhone(),
    });
    owner = onboarded.owner;

    const pRes = await post(
      '/properties',
      { code: 'PAD', name: 'Paper Court', county: 'Nairobi', location: 'Lavington' },
      201,
    );
    propId = pRes.body.data.id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 7: Full paper addendum lifecycle + refusals ──
  it('creates, prints, uploads/replaces signed copy, withdraws, and enforces all refusals (test 7)', async () => {
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);
    const ten = await makeTenancy({ withPortal: true });

    const smsBefore = outbox.filter((m) => m.channel === 'sms').length;
    const reqCountBefore = await t.prisma.signatureRequest.count({
      where: { tenancyId: ten.tenancyId },
    });

    // Create paper addendum 1
    const add1 = (
      await post(
        `/tenancies/${ten.tenancyId}/addenda`,
        {
          title: 'Pet Permission',
          clauses: ['Tenant {{tenant.name}} may keep one indoor cat in Unit {{unit.number}}.'],
          effectiveDate: addDaysStr(today, 3),
        },
        201,
      )
    ).body.data;
    expect(add1.mode).toBe('PAPER');
    expect(add1.hasDocument).toBe(true);
    expect(add1.hasSignedCopy).toBe(false);
    expect(add1.request).toBeNull();
    expect(outbox.filter((m) => m.channel === 'sms').length).toBe(smsBefore);
    expect(await t.prisma.signatureRequest.count({ where: { tenancyId: ten.tenancyId } })).toBe(
      reqCountBefore,
    );

    // Download its stored PDF -> contains both paper signature headings
    const pdfRes = await t
      .http()
      .get(`/api/v1/tenancies/${ten.tenancyId}/addenda/${add1.id}/pdf`)
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    const pdfText = extractPdfText(pdfRes.body as Buffer);
    expect(pdfText).toContain('Pet Permission');
    expect(pdfText).toContain('SIGNED FOR LANDLORD / MANAGING AGENT');
    expect(pdfText).toContain('SIGNED BY TENANT (LESSEE)');

    // Two at once: create paper addendum 2 while add1 still awaits its signed copy
    const add2 = (
      await post(
        `/tenancies/${ten.tenancyId}/addenda`,
        {
          title: 'Storage Locker',
          clauses: ['Storage locker S4 is allocated to Unit {{unit.number}}.'],
        },
        201,
      )
    ).body.data;
    expect(add2.mode).toBe('PAPER');

    // Upload signed copy for add1
    const scan1Bytes = Buffer.from('%PDF-1.4\n%scan-one\n%%EOF\n');
    const scan1Id = await uploadScan(scan1Bytes, 'signed-1.pdf');
    const attached1 = (
      await post(
        `/tenancies/${ten.tenancyId}/addenda/${add1.id}/signed-copy`,
        { uploadId: scan1Id },
        200,
      )
    ).body.data;
    expect(attached1.hasSignedCopy).toBe(true);
    expect(attached1.signedUploadedAt).toBeTruthy();
    expect(attached1.signedUploadedBy.id).toBeTruthy();

    // Portal lists add1 with mode: PAPER, signedUploadedAt, countersignedAt: null; download returns scan1Bytes
    const portalList = (
      await get(
        `/tenant/accounts/${ten.tenantId}/tenancies/${ten.tenancyId}/addenda`,
        200,
        ten.portalSession!,
      )
    ).body.data;
    expect(portalList).toHaveLength(1);
    expect(portalList[0].id).toBe(add1.id);
    expect(portalList[0].mode).toBe('PAPER');
    expect(portalList[0].countersignedAt).toBeNull();
    expect(portalList[0].signedUploadedAt).toBeTruthy();

    const portalScan1 = await t
      .http()
      .get(
        `/api/v1/tenant/accounts/${ten.tenantId}/tenancies/${ten.tenancyId}/addenda/${add1.id}/pdf`,
      )
      .set(auth(ten.portalSession!))
      .buffer(true)
      .expect(200);
    expect(Buffer.compare(portalScan1.body as Buffer, scan1Bytes)).toBe(0);

    // Replace signed copy on add1 -> unattaches scan1, scan2 survives cleanup(+2 days)
    const scan2Bytes = Buffer.from('%PDF-1.4\n%scan-two\n%%EOF\n');
    const scan2Id = await uploadScan(scan2Bytes, 'signed-2.pdf');
    await post(
      `/tenancies/${ten.tenancyId}/addenda/${add1.id}/signed-copy`,
      { uploadId: scan2Id },
      200,
    );

    const scan1Row = await t.prisma.upload.findUniqueOrThrow({ where: { id: scan1Id } });
    expect(scan1Row.attachedAt).toBeNull();

    await uploads.cleanup(Date.now() + 2 * 86_400_000);
    const staffScan2 = await t
      .http()
      .get(`/api/v1/tenancies/${ten.tenancyId}/addenda/${add1.id}/signed-copy`)
      .set(auth(owner))
      .buffer(true)
      .expect(200);
    expect(Buffer.compare(staffScan2.body as Buffer, scan2Bytes)).toBe(0);

    // Withdraw add2 (before a copy) -> works
    const withdrawn2 = (
      await post(`/tenancies/${ten.tenancyId}/addenda/${add2.id}/withdraw`, {}, 200)
    ).body.data;
    expect(withdrawn2.withdrawnAt).toBeTruthy();
    expect(withdrawn2.withdrawnBy.id).toBeTruthy();

    // Staff list includes signedUploadedAt/By and withdrawnAt/By
    const staffList = (await get(`/tenancies/${ten.tenancyId}/addenda`, 200)).body.data as Array<{
      id: string;
      signedUploadedAt: string | null;
      signedUploadedBy: { id: string; name: string } | null;
      withdrawnAt: string | null;
      withdrawnBy: { id: string; name: string } | null;
    }>;
    const item1 = staffList.find((x) => x.id === add1.id)!;
    const item2 = staffList.find((x) => x.id === add2.id)!;
    expect(item1.signedUploadedAt).toBeTruthy();
    expect(item1.signedUploadedBy?.id).toBeTruthy();
    expect(item2.withdrawnAt).toBeTruthy();
    expect(item2.withdrawnBy?.id).toBeTruthy();

    // Withdraw add1 (after a copy) -> 409 ADDENDUM_SIGNED_COPY_EXISTS
    const withdrawSigned = await post(
      `/tenancies/${ten.tenancyId}/addenda/${add1.id}/withdraw`,
      {},
      409,
    );
    expect(withdrawSigned.body.error.code).toBe('ADDENDUM_SIGNED_COPY_EXISTS');

    // Upload signed copy to withdrawn add2 -> 409 ADDENDUM_WITHDRAWN
    const scan3Id = await uploadScan(Buffer.from('%PDF-1.4\n%scan-three\n%%EOF\n'), 'signed-3.pdf');
    const uploadToWithdrawn = await post(
      `/tenancies/${ten.tenancyId}/addenda/${add2.id}/signed-copy`,
      { uploadId: scan3Id },
      409,
    );
    expect(uploadToWithdrawn.body.error.code).toBe('ADDENDUM_WITHDRAWN');

    // Refusal: Caretaker without tenancies:update -> 403
    const viewOnlyRoleId = (
      await post('/roles', { name: 'Caretaker View Only', permissions: ['tenancies:view'] }, 201)
    ).body.data.id as string;
    const ctEmail = 'paper-ct@hodi.invalid';
    await post(
      '/users/invitations',
      {
        email: ctEmail,
        firstName: 'Care',
        lastName: 'Taker',
        roleId: viewOnlyRoleId,
      },
      201,
    );
    const caretaker = await acceptInvite(t, ctEmail);
    await post(
      `/tenancies/${ten.tenancyId}/addenda`,
      { title: 'Blocked', clauses: ['Clause 1'] },
      403,
      caretaker,
    );
    await post(
      `/tenancies/${ten.tenancyId}/addenda/${add1.id}/signed-copy`,
      { uploadId: scan3Id },
      403,
      caretaker,
    );
    await post(`/tenancies/${ten.tenancyId}/addenda/${add1.id}/withdraw`, {}, 403, caretaker);

    // Refusal: Another organisation -> 404
    const otherOrg = await onboardOrg(t, admin, {
      name: 'Other Paper Org',
      kind: 'LANDLORD',
      ownerEmail: 'other-paper@hodi.invalid',
      ownerPhone: nextPhone(),
    });
    await post(
      `/tenancies/${ten.tenancyId}/addenda`,
      { title: 'Cross Org', clauses: ['Clause 1'] },
      404,
      otherOrg.owner,
    );
    await get(`/tenancies/${ten.tenancyId}/addenda/${add1.id}/pdf`, 404, otherOrg.owner);
    await post(
      `/tenancies/${ten.tenancyId}/addenda/${add1.id}/signed-copy`,
      { uploadId: scan3Id },
      404,
      otherOrg.owner,
    );
    await post(`/tenancies/${ten.tenancyId}/addenda/${add1.id}/withdraw`, {}, 404, otherOrg.owner);

    // Refusal: E-signed addendum's signed-copy route -> 409 ADDENDUM_NOT_PAPER, paper PDF -> 404
    await patch('/organization', { leases: { eSignEnabled: true } }, 200);
    const eAdd = (
      await post(
        `/tenancies/${ten.tenancyId}/addenda`,
        { title: 'E-Signed Addendum', clauses: ['Electronic clause.'] },
        201,
      )
    ).body.data;
    expect(eAdd.mode).toBe('E_SIGN');

    const notPaperCopy = await post(
      `/tenancies/${ten.tenancyId}/addenda/${eAdd.id}/signed-copy`,
      { uploadId: scan3Id },
      409,
    );
    expect(notPaperCopy.body.error.code).toBe('ADDENDUM_NOT_PAPER');

    const notPaperWithdraw = await post(
      `/tenancies/${ten.tenancyId}/addenda/${eAdd.id}/withdraw`,
      {},
      409,
    );
    expect(notPaperWithdraw.body.error.code).toBe('ADDENDUM_NOT_PAPER');

    await get(`/tenancies/${ten.tenancyId}/addenda/${eAdd.id}/pdf`, 404);
  });

  // ── Test 8: Paper addenda never in portal before a signed copy ──
  it('never shows unsigned or withdrawn paper addenda in the tenant portal (test 8)', async () => {
    await patch('/organization', { leases: { eSignEnabled: false } }, 200);
    const ten = await makeTenancy({ withPortal: true });

    const unsigned = (
      await post(
        `/tenancies/${ten.tenancyId}/addenda`,
        { title: 'Unsigned Paper Addendum', clauses: ['Not yet signed.'] },
        201,
      )
    ).body.data;

    const withdrawn = (
      await post(
        `/tenancies/${ten.tenancyId}/addenda`,
        { title: 'Withdrawn Paper Addendum', clauses: ['Will be withdrawn.'] },
        201,
      )
    ).body.data;
    await post(`/tenancies/${ten.tenancyId}/addenda/${withdrawn.id}/withdraw`, {}, 200);

    const portalList = (
      await get(
        `/tenant/accounts/${ten.tenantId}/tenancies/${ten.tenancyId}/addenda`,
        200,
        ten.portalSession!,
      )
    ).body.data;
    expect(portalList).toEqual([]);

    await get(
      `/tenant/accounts/${ten.tenantId}/tenancies/${ten.tenancyId}/addenda/${unsigned.id}/pdf`,
      404,
      ten.portalSession!,
    );
    await get(
      `/tenant/accounts/${ten.tenantId}/tenancies/${ten.tenancyId}/addenda/${withdrawn.id}/pdf`,
      404,
      ten.portalSession!,
    );
  });
});
