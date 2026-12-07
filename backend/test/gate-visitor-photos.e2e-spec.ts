import { vi } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { ObjectStorage } from '../src/common/storage/object-storage.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { photoVariantKey } from '../src/modules/files/photo-variants.js';
import { GateLogPurgeService } from '../src/modules/gate/gate-log-purge.service.js';
import { walkInTokenContext } from '../src/modules/gate/walk-in.rules.js';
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
  roleId,
  type Session,
  type TestApp,
} from './helpers.js';

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

type Res = { status: number; body: any; text: string; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

/**
 * Phase 27, slice 8 — Walk-in visitor photos (E2E tests 4–11).
 */
describe('Gate visitor photos (e2e, slice 8)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let storage: ObjectStorage;
  let purgeService: GateLogPurgeService;
  let seq = 750000;

  const nextPhone = () => `+2547${String(++seq).padStart(8, '0')}`;

  const get = async (path: string, expected = 200, session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(session)), expected);

  const post = async (path: string, body: object, expected = 201, session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(session)).send(body), expected);

  const patch = async (path: string, body: object, expected = 200, session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(session)).send(body), expected);

  const upload = (
    session: Session,
    data: Buffer,
    purpose = 'WALK_IN_PHOTO',
    filename = 'visitor.png',
  ) =>
    t
      .http()
      .post('/api/v1/uploads')
      .set(auth(session))
      .field('purpose', purpose)
      .attach('file', data, filename);

  async function saveGateSettings(
    overrides: Partial<{
      walkInGuardWaitMinutes: number;
      exportReasonRequired: boolean;
      privacyPolicyUrl: string | null;
      logRetentionMonths: number | null;
      arrearsPausesNewPasses: boolean;
      pausedPassesMessage: string | null;
      visitorPhotos: boolean;
      visitorPhotoDays: number;
    }>,
    session = owner,
  ) {
    return (
      await patch(
        '/organization',
        {
          gate: {
            walkInGuardWaitMinutes: 3,
            exportReasonRequired: false,
            privacyPolicyUrl: null,
            logRetentionMonths: 12,
            arrearsPausesNewPasses: false,
            pausedPassesMessage: null,
            visitorPhotos: false,
            visitorPhotoDays: 30,
            ...overrides,
          },
        },
        200,
        session,
      )
    ).data;
  }

  async function addUserWithRole(
    rId: string,
    propertyIds: string[] = [],
    orgOwner = owner,
    targetOrgId = orgId,
  ): Promise<Session> {
    const email = `staff.${++seq}@gatephotos.invalid`;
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

  async function seedPropertyFor(orgOwner: Session, name: string, code: string) {
    const prop = (
      await post('/properties', { name, code, visitorPassesEnabled: true }, 201, orgOwner)
    ).data;
    const unit1 = (
      await post(
        '/units',
        { propertyId: prop.id, number: 'A1', rentAmount: 3000000 },
        201,
        orgOwner,
      )
    ).data;
    const unit2 = (
      await post(
        '/units',
        { propertyId: prop.id, number: 'A2', rentAmount: 3000000 },
        201,
        orgOwner,
      )
    ).data;
    return { prop, unit1, unit2 };
  }

  async function createResidentFor(orgOwner: Session, unitId: string, firstName: string) {
    const phone = nextPhone();
    const email = `${firstName.toLowerCase()}.${seq}@example.invalid`;
    const tenant = (
      await post('/tenants', { firstName, lastName: 'Resident', phone, email }, 201, orgOwner)
    ).data;
    await post(
      '/tenancies',
      { unitId, tenantId: tenant.id, startDate: '2026-01-01', rentAmount: 3000000 },
      201,
      orgOwner,
    );
    await post(`/tenants/${tenant.id}/portal-access`, {}, 200, orgOwner);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const verify = check(
      await t
        .http()
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: lastCode(phone) }),
      200,
    );
    const session: Session = {
      token: verify.data.accessToken,
      refreshCookie: '',
      body: verify.data,
    };
    return { tenant, phone, session };
  }

  async function noticeTokenFor(walkInId: string, tenantId: string): Promise<string> {
    const notice = await t.prisma.walkInNotice.findUniqueOrThrow({
      where: { walkInId_tenantId: { walkInId, tenantId } },
    });
    return t.app.get(FieldCipher).decrypt(notice.tokenEnc, walkInTokenContext(orgId));
  }

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(ObjectStorage);
    purgeService = t.app.get(GateLogPurgeService);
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
      name: 'Photo Gate Estates',
      ownerEmail: 'owner@photogate.invalid',
      ownerPhone: '+254700009950',
    }));
  });

  // ── Tests 4 & 5: Off by default, On + upload/attach validation ──

  it('blocks photos when off, and validates upload/attach/permissions when on (tests 4–5)', async () => {
    const { prop, unit1 } = await seedPropertyFor(owner, 'Kilimani Photo Court', 'KPC');
    const guard = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop.id]);
    const accountant = await addUserWithRole(await roleId(t, owner, 'ACCOUNTANT'), [prop.id]);

    // GET /gate/walk-ins exposes meta { visitorPhotos: false, visitorPhotoDays: 30 }
    const gateListOff = await get(`/gate/walk-ins?propertyId=${prop.id}`, 200, guard);
    expect(gateListOff.data).toEqual([]);
    expect(gateListOff.meta).toEqual({ visitorPhotos: false, visitorPhotoDays: 30 });

    // Test 4a: Off by default -> 409 VISITOR_PHOTOS_OFF, no Upload row
    const offUp = check(await upload(guard, TINY_PNG, 'WALK_IN_PHOTO'), 409);
    expect(offUp.error.code).toBe('VISITOR_PHOTOS_OFF');
    expect(await t.prisma.upload.count({ where: { orgId } })).toBe(0);

    // Switch ON
    await saveGateSettings({ visitorPhotos: true, visitorPhotoDays: 14 });
    const gateListOn = await get(`/gate/walk-ins?propertyId=${prop.id}`, 200, guard);
    expect(gateListOn.meta).toEqual({ visitorPhotos: true, visitorPhotoDays: 14 });

    // Test 5c: user without gate:record gets 403 on WALK_IN_PHOTO upload
    check(await upload(accountant, TINY_PNG, 'WALK_IN_PHOTO'), 403);

    // Test 5b: PDF is 415
    check(await upload(guard, FAKE_PDF, 'WALK_IN_PHOTO', 'doc.pdf'), 415);

    // Upload a photo while ON, then switch OFF -> Test 4b: recording walk-in with it is 409 and no walk-in created
    const stalePhoto = check(await upload(guard, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    await saveGateSettings({ visitorPhotos: false, visitorPhotoDays: 14 });
    const blockedCreate = await post(
      '/gate/walk-ins',
      {
        propertyId: prop.id,
        unitId: unit1.id,
        visitorName: 'Should Fail',
        photoUploadId: stalePhoto.id,
      },
      409,
      guard,
    );
    expect(blockedCreate.error.code).toBe('VISITOR_PHOTOS_OFF');
    expect(await t.prisma.walkIn.count({ where: { orgId } })).toBe(0);

    // Switch back ON and record a walk-in with the uploaded photo (Test 5a)
    await saveGateSettings({ visitorPhotos: true, visitorPhotoDays: 14 });
    const created = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop.id,
          unitId: unit1.id,
          visitorName: 'Peter Visitor',
          photoUploadId: stalePhoto.id,
        },
        201,
        guard,
      )
    ).data;
    expect(created.hasPhoto).toBe(true);
    expect(created.photoUploadId).toBe(stalePhoto.id);

    const gateList = (await get(`/gate/walk-ins?propertyId=${prop.id}`, 200, guard)).data as any[];
    expect(gateList[0].hasPhoto).toBe(true);
    expect(gateList[0].photoUploadId).toBe(stalePhoto.id);

    const staffList = (await get(`/walk-ins?propertyId=${prop.id}`, 200, owner)).data as any[];
    expect(staffList[0].hasPhoto).toBe(true);
    expect(staffList[0].photoUploadId).toBe(stalePhoto.id);

    // Test 5d: reusing the same upload on a second walk-in is 422 UPLOAD_INVALID
    const reuse = await post(
      '/gate/walk-ins',
      {
        propertyId: prop.id,
        unitId: unit1.id,
        visitorName: 'Second Reuse',
        photoUploadId: stalePhoto.id,
      },
      422,
      guard,
    );
    expect(reuse.error.code).toBe('UPLOAD_INVALID');

    // Other-purpose upload is also 422 UPLOAD_INVALID
    const expenseUpload = check(await upload(owner, TINY_PNG, 'EXPENSE_RECEIPT'), 201).data;
    const wrongPurpose = await post(
      '/gate/walk-ins',
      {
        propertyId: prop.id,
        unitId: unit1.id,
        visitorName: 'Wrong Purpose',
        photoUploadId: expenseUpload.id,
      },
      422,
      guard,
    );
    expect(wrongPurpose.error.code).toBe('UPLOAD_INVALID');
  });

  // ── Tests 6, 7, 8, 9: Resident portal, Answer link, Staff + ?w= exclusion, Nowhere else ──

  it('serves photos only to authorized resident, open answer link, and scoped staff; keeps them out of notices/reports/audit (tests 6–9)', async () => {
    const { prop: prop1, unit1, unit2 } = await seedPropertyFor(owner, 'Westlands Court', 'WST');
    const { prop: prop2 } = await seedPropertyFor(owner, 'Karen Villa', 'KRN');
    const res1 = await createResidentFor(owner, unit1.id, 'Amina');
    const res2 = await createResidentFor(owner, unit2.id, 'Brian');
    const guard1 = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop1.id]);
    const guard2 = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop2.id]);
    const manager1 = await addUserWithRole(await roleId(t, owner, 'MANAGER'), [prop1.id]);
    const accountant = await addUserWithRole(await roleId(t, owner, 'ACCOUNTANT'), [prop1.id]);

    await saveGateSettings({ visitorPhotos: true, visitorPhotoDays: 30 });

    // Walk-in #1 (for resident portal + staff + nowhere else)
    const up1 = check(await upload(guard1, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const w1 = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop1.id,
          unitId: unit1.id,
          visitorName: 'Wanjiku Guest',
          photoUploadId: up1.id,
        },
        201,
        guard1,
      )
    ).data;
    const token1 = await noticeTokenFor(w1.id, res1.tenant.id);

    // Test 6a: resident sees hasPhoto: true and gets image bytes while open
    const resListOpen = (
      await get(`/tenant/accounts/${res1.tenant.id}/walk-ins`, 200, res1.session)
    ).data as any[];
    expect(resListOpen[0].hasPhoto).toBe(true);
    expect(resListOpen[0].photoUploadId).toBeUndefined();

    const resPhotoOpen = await t
      .http()
      .get(`/api/v1/tenant/accounts/${res1.tenant.id}/walk-ins/${w1.id}/photo`)
      .set(auth(res1.session))
      .expect(200);
    expect((resPhotoOpen.body as Buffer).equals(TINY_PNG)).toBe(true);
    expect(resPhotoOpen.headers['cache-control']).toBe('private, no-store');

    // Test 6c: resident of another unit gets 404
    await t
      .http()
      .get(`/api/v1/tenant/accounts/${res2.tenant.id}/walk-ins/${w1.id}/photo`)
      .set(auth(res2.session))
      .expect(404);

    // Test 7a: answer link sees hasPhoto: true and gets image bytes while open
    const pubOpen = (await t.http().get(`/api/v1/public/walk-ins/${token1}`).expect(200)).body.data;
    expect(pubOpen.hasPhoto).toBe(true);
    expect(pubOpen.photoUploadId).toBeUndefined();
    const pubPhotoOpen = await t.http().get(`/api/v1/public/walk-ins/${token1}/photo`).expect(200);
    expect((pubPhotoOpen.body as Buffer).equals(TINY_PNG)).toBe(true);
    expect(pubPhotoOpen.headers['cache-control']).toBe('private, no-store');

    // Test 6b & 7b: after resident approves, both resident route and answer link return 404 and hasPhoto: false
    await post(
      `/tenant/accounts/${res1.tenant.id}/walk-ins/${w1.id}/approve`,
      {},
      200,
      res1.session,
    );
    const resListAfter = (
      await get(`/tenant/accounts/${res1.tenant.id}/walk-ins`, 200, res1.session)
    ).data as any[];
    expect(resListAfter[0].hasPhoto).toBe(false);
    await t
      .http()
      .get(`/api/v1/tenant/accounts/${res1.tenant.id}/walk-ins/${w1.id}/photo`)
      .set(auth(res1.session))
      .expect(404);

    const pubAfter = (await t.http().get(`/api/v1/public/walk-ins/${token1}`).expect(200)).body
      .data;
    expect(pubAfter.hasPhoto).toBe(false);
    await t.http().get(`/api/v1/public/walk-ins/${token1}/photo`).expect(404);

    // Test 7c: after guard decides a walk-in, answer link photo is also 404
    const up2 = check(await upload(guard1, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const w2 = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop1.id,
          unitId: unit1.id,
          visitorName: 'Guard Decided Guest',
          photoUploadId: up2.id,
        },
        201,
        guard1,
      )
    ).data;
    const token2 = await noticeTokenFor(w2.id, res1.tenant.id);
    await t.prisma.walkIn.update({
      where: { id: w2.id },
      data: { askedAt: new Date(Date.now() - 5 * 60 * 1000) },
    });
    await post(`/gate/walk-ins/${w2.id}/decide`, { admit: true }, 200, guard1);
    await t.http().get(`/api/v1/public/walk-ins/${token2}/photo`).expect(404);

    // Test 8a: manager gets photo via /uploads/:id/content AND ?w=480 still returns private, no-store with no resized copy stored (Plan review #5)
    const mgrPhoto = await t
      .http()
      .get(`/api/v1/uploads/${up1.id}/content`)
      .set(auth(manager1))
      .expect(200);
    expect((mgrPhoto.body as Buffer).equals(TINY_PNG)).toBe(true);
    expect(mgrPhoto.headers['cache-control']).toBe('private, no-store');

    const uploadRow1 = await t.prisma.upload.findUniqueOrThrow({ where: { id: up1.id } });
    const mgrVariantReq = await t
      .http()
      .get(`/api/v1/uploads/${up1.id}/content?w=480`)
      .set(auth(manager1))
      .expect(200);
    expect(mgrVariantReq.headers['cache-control']).toBe('private, no-store');
    expect((mgrVariantReq.body as Buffer).equals(TINY_PNG)).toBe(true);
    await expect(storage.get(photoVariantKey(uploadRow1.key, 480))).rejects.toThrow();

    // Test 8b: guard limited to another property gets 404
    await t.http().get(`/api/v1/uploads/${up1.id}/content`).set(auth(guard2)).expect(404);

    // Test 8c: staff member without gate:view or gate:record gets 404
    await t.http().get(`/api/v1/uploads/${up1.id}/content`).set(auth(accountant)).expect(404);

    // Test 9: Nowhere else — SMS, in-app notice, CSV export, gate reports, audit row
    const smsText = outbox
      .filter((m) => m.channel === 'sms')
      .map((m) => m.text)
      .join('\n');
    expect(smsText).not.toContain(up1.id);
    expect(smsText).not.toContain('hasPhoto');

    const notices = await t.prisma.userNotification.findMany({ where: { orgId } });
    const noticeText = JSON.stringify(notices);
    expect(noticeText).not.toContain(up1.id);
    expect(noticeText).not.toContain('hasPhoto');

    const today = todayInNairobi();
    await post(`/gate/walk-ins/${w1.id}/entry`, {}, 200, guard1);
    const csvRes = await t
      .http()
      .get(`/api/v1/gate/reports/log?from=${today}&to=${today}`)
      .set(auth(owner))
      .expect(200);
    expect(csvRes.text).not.toContain(up1.id);
    expect(csvRes.text).not.toContain('hasPhoto');

    const dailyRes = await get(`/gate/reports/daily?from=${today}&to=${today}`, 200, owner);
    expect(JSON.stringify(dailyRes)).not.toContain(up1.id);
    expect(JSON.stringify(dailyRes)).not.toContain('hasPhoto');

    const auditRows = await t.prisma.auditLog.findMany({
      where: { orgId, entity: 'walk_in', entityId: w1.id },
    });
    expect(auditRows.length).toBeGreaterThan(0);
    const auditText = JSON.stringify(auditRows);
    expect(auditText).not.toContain(up1.id);
    expect(auditText).not.toContain('hasPhoto');
  });

  // ── Test 10: Nightly deletion (7 vs 90 days, logRetentionMonths: null, photos switched off, idempotency) ──

  it('deletes expired walk-in photos per org setting, even when log is kept forever or photos are off (test 10)', async () => {
    // Org 1: 7 days photo retention, logRetentionMonths: null (keep gate log forever)
    await saveGateSettings({
      visitorPhotos: true,
      visitorPhotoDays: 7,
      logRetentionMonths: null,
    });
    const { prop: prop1, unit1: u1 } = await seedPropertyFor(owner, 'Org1 Court', 'O1C');
    const guard1 = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop1.id]);

    const upOld1 = check(await upload(guard1, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const wOld1 = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop1.id,
          unitId: u1.id,
          visitorName: 'Old Photo 1',
          photoUploadId: upOld1.id,
        },
        201,
        guard1,
      )
    ).data;
    const upNew1 = check(await upload(guard1, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const wNew1 = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop1.id,
          unitId: u1.id,
          visitorName: 'New Photo 1',
          photoUploadId: upNew1.id,
        },
        201,
        guard1,
      )
    ).data;

    // Switch visitorPhotos OFF on Org 1 after taking photos -> old photo must still be deleted!
    await saveGateSettings({
      visitorPhotos: false,
      visitorPhotoDays: 7,
      logRetentionMonths: null,
    });

    const now = new Date();
    const tenDaysAgo = new Date(now.getTime() - 10 * 86_400_000);
    const threeDaysAgo = new Date(now.getTime() - 3 * 86_400_000);
    await t.prisma.walkIn.update({ where: { id: wOld1.id }, data: { createdAt: tenDaysAgo } });
    await t.prisma.walkIn.update({ where: { id: wNew1.id }, data: { createdAt: threeDaysAgo } });

    const oldUploadRow1 = await t.prisma.upload.findUniqueOrThrow({ where: { id: upOld1.id } });
    const newUploadRow1 = await t.prisma.upload.findUniqueOrThrow({ where: { id: upNew1.id } });

    // Org 2: 90 days photo retention
    const org2 = await onboardOrg(t, admin, {
      name: 'Ninety Day Estates',
      ownerEmail: 'owner2@ninetyday.invalid',
      ownerPhone: '+254700009952',
    });
    await saveGateSettings({ visitorPhotos: true, visitorPhotoDays: 90 }, org2.owner);
    const { prop: prop2, unit1: u2 } = await seedPropertyFor(org2.owner, 'Org2 Court', 'O2C');
    const guard2 = await addUserWithRole(
      await roleId(t, org2.owner, 'GUARD'),
      [prop2.id],
      org2.owner,
      org2.orgId,
    );

    const up20d = check(await upload(guard2, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const w20d = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop2.id, unitId: u2.id, visitorName: 'Org2 20d', photoUploadId: up20d.id },
        201,
        guard2,
      )
    ).data;
    const up95d = check(await upload(guard2, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const w95d = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop2.id, unitId: u2.id, visitorName: 'Org2 95d', photoUploadId: up95d.id },
        201,
        guard2,
      )
    ).data;

    await t.prisma.walkIn.update({
      where: { id: w20d.id },
      data: { createdAt: new Date(now.getTime() - 20 * 86_400_000) },
    });
    await t.prisma.walkIn.update({
      where: { id: w95d.id },
      data: { createdAt: new Date(now.getTime() - 95 * 86_400_000) },
    });
    const uploadRow95d = await t.prisma.upload.findUniqueOrThrow({ where: { id: up95d.id } });

    // Run nightly purge
    const run1 = await purgeService.purgeExpired(now);
    const rOrg1 = run1.organisations.find((o) => o.orgId === orgId);
    const rOrg2 = run1.organisations.find((o) => o.orgId === org2.orgId);

    expect(rOrg1).toMatchObject({ orgId, cutoffDay: null, photos: 1, walkIns: 0 });
    expect(rOrg2).toMatchObject({ orgId: org2.orgId, photos: 1, walkIns: 0 });

    // Org 1: old photo file + Upload row gone, walk-in stays with photoUploadId: null; newer photo stays
    await expect(storage.get(oldUploadRow1.key)).rejects.toThrow();
    expect(await t.prisma.upload.findUnique({ where: { id: upOld1.id } })).toBeNull();
    const wOld1After = await t.prisma.walkIn.findUniqueOrThrow({ where: { id: wOld1.id } });
    expect(wOld1After.photoUploadId).toBeNull();

    expect((await storage.get(newUploadRow1.key)).equals(TINY_PNG)).toBe(true);
    expect(await t.prisma.upload.findUnique({ where: { id: upNew1.id } })).not.toBeNull();

    // Org 2: 95d photo deleted, 20d photo kept
    await expect(storage.get(uploadRow95d.key)).rejects.toThrow();
    expect(await t.prisma.upload.findUnique({ where: { id: up95d.id } })).toBeNull();
    expect(
      (await t.prisma.walkIn.findUniqueOrThrow({ where: { id: w95d.id } })).photoUploadId,
    ).toBeNull();
    expect(await t.prisma.upload.findUnique({ where: { id: up20d.id } })).not.toBeNull();

    // Audit row has photos: 1 and no keys/ids/names
    const audit1 = await t.prisma.auditLog.findFirstOrThrow({
      where: { orgId, action: 'gate_log.purge' },
    });
    expect(audit1.after).toMatchObject({ cutoffDay: null, photos: 1 });
    expect(JSON.stringify(audit1.after)).not.toContain(oldUploadRow1.key);
    expect(JSON.stringify(audit1.after)).not.toContain(wOld1.id);

    // Second run straight away deletes nothing and writes no extra audit row
    const run2 = await purgeService.purgeExpired(now);
    expect(run2.organisations).toEqual([]);
    expect(await t.prisma.auditLog.count({ where: { orgId, action: 'gate_log.purge' } })).toBe(1);
  });

  // Fixed after review (Claude): a walk-in past the gate-log cutoff whose photo file could not be
  // deleted must stay, or its file and Upload row would be left with nothing pointing at them.
  it('keeps a walk-in whose photo could not be deleted, and deletes both on the next run', async () => {
    await saveGateSettings({ visitorPhotos: true, visitorPhotoDays: 30, logRetentionMonths: 6 });
    const { prop, unit1 } = await seedPropertyFor(owner, 'Stuck Photo Court', 'SPC');
    const guard = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop.id]);
    const photo = check(await upload(guard, TINY_PNG, 'WALK_IN_PHOTO'), 201).data;
    const walkIn = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop.id,
          unitId: unit1.id,
          visitorName: 'Stuck Photo',
          photoUploadId: photo.id,
        },
        201,
        guard,
      )
    ).data;
    const now = new Date();
    await t.prisma.walkIn.update({
      where: { id: walkIn.id },
      data: { createdAt: new Date(now.getTime() - 200 * 86_400_000) },
    });
    const uploadRow = await t.prisma.upload.findUniqueOrThrow({ where: { id: photo.id } });

    const failOnce = vi
      .spyOn(storage, 'delete')
      .mockRejectedValueOnce(new Error('storage unavailable'));
    try {
      await purgeService.purgeExpired(now);
    } finally {
      failOnce.mockRestore();
    }
    expect(await t.prisma.walkIn.findUnique({ where: { id: walkIn.id } })).not.toBeNull();
    expect(await t.prisma.upload.findUnique({ where: { id: photo.id } })).not.toBeNull();
    expect((await storage.get(uploadRow.key)).equals(TINY_PNG)).toBe(true);

    const retry = await purgeService.purgeExpired(now);
    expect(retry.organisations.find((o) => o.orgId === orgId)).toMatchObject({
      photos: 1,
      walkIns: 1,
    });
    await expect(storage.get(uploadRow.key)).rejects.toThrow();
    expect(await t.prisma.upload.findUnique({ where: { id: photo.id } })).toBeNull();
    expect(await t.prisma.walkIn.findUnique({ where: { id: walkIn.id } })).toBeNull();
  });

  // ── Test 11: Settings save, read back, audit, and 422 validation ──

  it('saves, reads back, audits and validates visitorPhotos and visitorPhotoDays (test 11)', async () => {
    const saved = await saveGateSettings({ visitorPhotos: true, visitorPhotoDays: 60 });
    expect(saved.gate.visitorPhotos).toBe(true);
    expect(saved.gate.visitorPhotoDays).toBe(60);

    const fetched = (await get('/organization')).data;
    expect(fetched.gate.visitorPhotos).toBe(true);
    expect(fetched.gate.visitorPhotoDays).toBe(60);

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'organization.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect((audit?.after as any)?.gate).toMatchObject({
      visitorPhotos: true,
      visitorPhotoDays: 60,
    });

    const base = {
      walkInGuardWaitMinutes: 3,
      exportReasonRequired: false,
      privacyPolicyUrl: null,
      logRetentionMonths: 12,
      arrearsPausesNewPasses: false,
      pausedPassesMessage: null,
    };
    const badPayloads = [
      { ...base, visitorPhotos: 'true', visitorPhotoDays: 30 },
      { ...base, visitorPhotos: true, visitorPhotoDays: '30' },
      { ...base, visitorPhotos: true, visitorPhotoDays: 45 },
      { ...base, visitorPhotoDays: 30 }, // missing visitorPhotos
      { ...base, visitorPhotos: true }, // missing visitorPhotoDays
    ];
    for (const gate of badPayloads) {
      await patch('/organization', { gate }, 422, owner);
    }
  });
});
