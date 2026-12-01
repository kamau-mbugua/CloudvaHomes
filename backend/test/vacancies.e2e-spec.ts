import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import {
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  followShortLink,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

const BACKFILL_SQL = readFileSync(
  resolve(
    import.meta.dirname,
    '../prisma/migrations/20261204090100_backfill_vacancy_permissions/migration.sql',
  ),
  'utf8',
);

describe('Phase 15 Slice 1 — Vacancy listings on the public site, and sharing (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let realJpeg: Buffer;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);
  const del = async (s: Session, path: string, status = 200) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  beforeAll(async () => {
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    realJpeg = await sharp({
      create: { width: 1400, height: 900, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();
    t = await createTestApp();
  });

  afterAll(async () => {
    delete process.env.SITE_DOMAIN;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner } = await onboardOrg(t, admin, {
      name: 'Amani Homes',
      kind: 'LANDLORD',
      ownerEmail: 'amani-owner@example.invalid',
      ownerPhone: '+254700000501',
    }));
  });

  async function uploadVacancyPhoto(s: Session, filename = 'photo.jpg'): Promise<string> {
    const res = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(s))
        .field('purpose', 'VACANCY_PHOTO')
        .attach('file', realJpeg, { filename, contentType: 'image/jpeg' }),
      201,
    );
    return res.data.id as string;
  }

  async function createPropertyAndUnit(
    s: Session,
    opts?: {
      name?: string;
      code?: string;
      location?: string;
      unitNumber?: string;
      rentKes?: number;
    },
  ) {
    const prop = (
      await post(
        s,
        '/properties',
        {
          name: opts?.name ?? 'Sunrise Courts',
          code: opts?.code ?? 'SC',
          location: opts?.location ?? 'Kilimani, Nairobi',
        },
        201,
      )
    ).data;
    const unit = (
      await post(
        s,
        '/units',
        {
          propertyId: prop.id,
          number: opts?.unitNumber ?? 'A1',
          rentAmount: KES(opts?.rentKes ?? 35000),
          floor: 2,
          sizeSqft: 1100,
        },
        201,
      )
    ).data;
    return { prop, unit };
  }

  it('1. lets a landlord set up and publish its public site while refusing host-only fields and booking terms', async () => {
    const initial = (await get(owner, '/host/site')).data;
    expect(initial.kind).toBe('LANDLORD');
    expect(initial.legal.terms).toBeUndefined();
    expect(initial.legal.termsOfUse.isDefault).toBe(true);
    expect(initial.legal.privacy.isDefault).toBe(true);

    // Host-only fields are refused with 422 on non-host sites.
    await patch(owner, '/host/site', { checkInTime: '15:00' }, 422);
    await patch(owner, '/host/site', { checkOutTime: '10:00' }, 422);
    await patch(owner, '/host/site', { houseRules: 'No parties' }, 422);
    await patch(owner, '/host/site', { termsText: 'No refunds' }, 422);
    await patch(
      owner,
      '/host/site',
      { rules: { bookingMode: 'INSTANT', payWhen: 'FULL', cancellation: 'FLEXIBLE' } },
      422,
    );

    const checkAvail = (await get(owner, '/host/site/slug-check?slug=amani-homes')).data;
    expect(checkAvail.available).toBe(true);

    const saved = (
      await patch(owner, '/host/site', {
        slug: 'amani-homes',
        businessName: 'Amani Homes',
        about: 'Modern family apartments in Kilimani.',
        contactPhone: '0712345678',
        whatsappPhone: '0712345678',
        themePreset: 'forest',
        published: true,
      })
    ).data;
    expect(saved).toMatchObject({
      kind: 'LANDLORD',
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
      contactPhone: '+254712345678',
      whatsappPhone: '+254712345678',
      theme: { preset: 'forest', brandColor: null },
    });

    const pubSite = check(await t.http().get('/api/v1/public/sites/amani-homes'), 200).data;
    expect(pubSite.kind).toBe('LANDLORD');
    expect(pubSite.listings).toEqual([]);
    expect(pubSite.legalPages).toEqual([
      { key: 'terms-of-use', title: 'Terms of Use' },
      { key: 'privacy', title: 'Privacy Policy' },
    ]);

    // Booking terms legal page and stays-only public routes 404 on a landlord site.
    await t.http().get('/api/v1/public/sites/amani-homes/legal/terms').expect(404);
    await t
      .http()
      .get(
        '/api/v1/public/sites/amani-homes/available?checkIn=2027-02-01&checkOut=2027-02-03&guests=1',
      )
      .expect(404);
    const tou = check(
      await t.http().get('/api/v1/public/sites/amani-homes/legal/terms-of-use'),
      200,
    ).data;
    expect(tou.text).toContain('Amani Homes');
  });

  it('2. creates vacancies for VACANT and NOTICE units with defaults, and refuses occupied, inactive, or duplicate open vacancies', async () => {
    const { prop, unit: vacantUnit } = await createPropertyAndUnit(owner, {
      unitNumber: 'A1',
      rentKes: 35000,
    });
    const unitNotice = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'A2', rentAmount: KES(42000) },
        201,
      )
    ).data;
    const unitOccupied = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'A3', rentAmount: KES(28000) },
        201,
      )
    ).data;
    const unitInactive = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'A4', rentAmount: KES(25000) },
        201,
      )
    ).data;
    await patch(owner, `/units/${unitInactive.id}`, { status: 'INACTIVE' });

    // Move in tenants on A2 (then give notice) and A3 (stays ACTIVE).
    const tenancyNotice = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: unitNotice.id,
          startDate: '2026-06-01',
          tenant: { firstName: 'Grace', lastName: 'Wanjiku', phone: '0722000101' },
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${tenancyNotice.id}/notice`, { endDate: '2026-12-31' });

    await post(
      owner,
      '/tenancies',
      {
        unitId: unitOccupied.id,
        startDate: '2026-06-01',
        tenant: { firstName: 'Peter', lastName: 'Kamau', phone: '0722000102' },
      },
      201,
    );

    // Vacant unit defaults rentAmount to unit.rentAmount.
    const vVacant = (
      await post(
        owner,
        '/vacancies',
        { unitId: vacantUnit.id, title: 'Sunny 2BR in Kilimani', bedrooms: 2, bathrooms: 2 },
        201,
      )
    ).data;
    expect(vVacant.status).toBe('DRAFT');
    expect(vVacant.rentAmount).toBe(KES(35000));

    // Notice unit defaults availableFrom to endDate + 1 day (2027-01-01).
    const vNotice = (
      await post(
        owner,
        '/vacancies',
        { unitId: unitNotice.id, title: 'Spacious 3BR (Available Jan)' },
        201,
      )
    ).data;
    expect(vNotice.availableFrom).toBe('2027-01-01');
    expect(vNotice.rentAmount).toBe(KES(42000));

    // Occupied unit → 409 UNIT_OCCUPIED; inactive unit → 409 UNIT_INACTIVE.
    const occErr = await post(
      owner,
      '/vacancies',
      { unitId: unitOccupied.id, title: 'Occupied flat' },
      409,
    );
    expect(occErr.error.code).toBe('UNIT_OCCUPIED');

    const inactErr = await post(
      owner,
      '/vacancies',
      { unitId: unitInactive.id, title: 'Inactive flat' },
      409,
    );
    expect(inactErr.error.code).toBe('UNIT_INACTIVE');

    // Second open vacancy on the same unit → 409 VACANCY_OPEN.
    const dupErr = await post(
      owner,
      '/vacancies',
      { unitId: vacantUnit.id, title: 'Duplicate vacancy' },
      409,
    );
    expect(dupErr.error.code).toBe('VACANCY_OPEN');
  });

  it('3. enforces photo and published-site checks before publishing a vacancy, and audits publish', async () => {
    const { unit } = await createPropertyAndUnit(owner);
    const vacancy = (
      await post(
        owner,
        '/vacancies',
        { unitId: unit.id, title: 'Bright 2BR Apartment', bedrooms: 2 },
        201,
      )
    ).data;

    // Publish without photos → 422.
    await post(owner, `/vacancies/${vacancy.id}/publish`, {}, 422);

    // Attach a photo, try to publish before the org's public site is published → 409 SITE_NOT_PUBLISHED.
    const photoId = await uploadVacancyPhoto(owner);
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [photoId] });

    const noSite = await post(owner, `/vacancies/${vacancy.id}/publish`, {}, 409);
    expect(noSite.error.code).toBe('SITE_NOT_PUBLISHED');
    expect(noSite.error.message).toBe('Publish your public site first, in Settings → Public site');

    // Publish the site, then publish the vacancy → 200 PUBLISHED.
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
    });

    const published = (await post(owner, `/vacancies/${vacancy.id}/publish`, {})).data;
    expect(published.status).toBe('PUBLISHED');
    expect(published.publishedAt).toBeTruthy();

    // Publishing again is a 200 no-op.
    const again = (await post(owner, `/vacancies/${vacancy.id}/publish`, {})).data;
    expect(again.status).toBe('PUBLISHED');
    expect(again.publishedAt).toBe(published.publishedAt);

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'vacancy.publish', entityId: vacancy.id },
    });
    expect(audits).toHaveLength(1);
  });

  it('4. serves public /rent and /rent/:id with moveInCosts, minor-unit maxRent filter, and zero leaked internal or tenant fields', async () => {
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      contactPhone: '+254712000111',
      whatsappPhone: '+254712000111',
      published: true,
    });

    const { prop, unit: u1 } = await createPropertyAndUnit(owner, {
      name: 'Sunrise Courts',
      code: 'SC',
      location: 'Kilimani',
      unitNumber: 'B1',
      rentKes: 30000,
    });
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'B2', rentAmount: KES(50000) },
        201,
      )
    ).data;
    const uDraft = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'B3', rentAmount: KES(25000) },
        201,
      )
    ).data;

    // Configure property move-in charges: 2x rent refundable deposit + KES 1,500 lease fee.
    await post(
      owner,
      '/move-in-charges',
      {
        propertyId: prop.id,
        name: 'Security deposit',
        kind: 'DEPOSIT',
        rentMonths: 2,
        refundable: true,
      },
      201,
    );
    await post(
      owner,
      '/move-in-charges',
      { propertyId: prop.id, name: 'Lease fee', kind: 'FEE', amount: KES(1500), refundable: false },
      201,
    );

    // Put u1 on notice so a current tenant exists on the unit — verify no tenant data leaks!
    const activeTenancy = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u1.id,
          startDate: '2026-05-01',
          tenant: { firstName: 'SecretTenant', lastName: 'Confidential', phone: '0799888777' },
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${activeTenancy.id}/notice`, { endDate: '2026-12-31' });

    const v1 = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: u1.id,
          title: '1BR Garden Flat',
          description: 'Quiet ground-floor flat.',
          bedrooms: 1,
          bathrooms: 1,
          furnished: false,
          features: ['Borehole water', 'Parking'],
        },
        201,
      )
    ).data;
    await put(owner, `/vacancies/${v1.id}/photos`, {
      uploadIds: [await uploadVacancyPhoto(owner, 'v1.jpg')],
    });
    await post(owner, `/vacancies/${v1.id}/publish`, {});

    const v2 = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: u2.id,
          title: '3BR Executive Apartment',
          bedrooms: 3,
          bathrooms: 3,
          furnished: true,
        },
        201,
      )
    ).data;
    await put(owner, `/vacancies/${v2.id}/photos`, {
      uploadIds: [await uploadVacancyPhoto(owner, 'v2.jpg')],
    });
    await post(owner, `/vacancies/${v2.id}/publish`, {});

    const draft = (
      await post(
        owner,
        '/vacancies',
        { unitId: uDraft.id, title: 'Draft Studio', bedrooms: 0 },
        201,
      )
    ).data;

    // Another organisation's published vacancy must never show on amani-homes.
    const { owner: otherOwner } = await onboardOrg(t, admin, {
      name: 'Other Landlord',
      kind: 'LANDLORD',
      ownerEmail: 'other-landlord@example.invalid',
      ownerPhone: '+254700000599',
    });
    await patch(otherOwner, '/host/site', {
      slug: 'other-landlord',
      businessName: 'Other Landlord',
      published: true,
    });
    const { unit: otherUnit } = await createPropertyAndUnit(otherOwner, {
      code: 'OL',
      unitNumber: 'Z1',
    });
    const otherVacancy = (
      await post(otherOwner, '/vacancies', { unitId: otherUnit.id, title: 'Other Org Flat' }, 201)
    ).data;
    await put(otherOwner, `/vacancies/${otherVacancy.id}/photos`, {
      uploadIds: [await uploadVacancyPhoto(otherOwner, 'other.jpg')],
    });
    await post(otherOwner, `/vacancies/${otherVacancy.id}/publish`, {});

    // List all published on amani-homes (newest published first: v2 then v1).
    const allRes = check(await t.http().get('/api/v1/public/sites/amani-homes/rent'), 200).data;
    expect(allRes.vacancies.map((v: { id: string }) => v.id)).toEqual([v2.id, v1.id]);

    // maxRent is in integer minor units (cents): KES(30000) = 3000000 returns v1 only.
    const under30k = check(
      await t.http().get(`/api/v1/public/sites/amani-homes/rent?maxRent=${KES(30000)}`),
      200,
    ).data;
    expect(under30k.vacancies.map((v: { id: string }) => v.id)).toEqual([v1.id]);

    const threeBed = check(
      await t.http().get('/api/v1/public/sites/amani-homes/rent?bedrooms=3'),
      200,
    ).data;
    expect(threeBed.vacancies.map((v: { id: string }) => v.id)).toEqual([v2.id]);

    // Detail view for v1 includes moveInCosts = 60k refundable deposit (2 × 30k) + 1.5k fee = 61.5k.
    const detail = check(
      await t.http().get(`/api/v1/public/sites/amani-homes/rent/${v1.id}`),
      200,
    ).data;
    expect(detail.rentAmount).toBe(KES(30000));
    expect(detail.moveInCosts.total).toBe(KES(61500));
    expect(detail.moveInCosts.lines).toEqual([
      { description: 'Security deposit (2 × monthly rent)', amount: KES(60000), refundable: true },
      { description: 'Lease fee', amount: KES(1500), refundable: false },
    ]);

    // Draft and other-org vacancies 404 on /rent/:id.
    await t.http().get(`/api/v1/public/sites/amani-homes/rent/${draft.id}`).expect(404);
    await t.http().get(`/api/v1/public/sites/amani-homes/rent/${otherVacancy.id}`).expect(404);

    // Verify no tenant data, staff names, or internal IDs leak anywhere in the payload.
    const serialized = JSON.stringify({ allRes, detail });
    expect(serialized).not.toContain('SecretTenant');
    expect(serialized).not.toContain('Confidential');
    expect(serialized).not.toContain('799888777');
    expect(serialized).not.toContain('Olive');
    expect(serialized).not.toContain(orgId);
    expect(serialized).not.toContain(u1.id);
    expect(serialized).not.toContain(prop.id);
    expect(detail.orgId).toBeUndefined();
    expect(detail.unitId).toBeUndefined();
    expect(detail.propertyId).toBeUndefined();
    expect(detail.createdById).toBeUndefined();
  });

  it('5. serves vacancy photos publicly only while published, blocks cross-org uploads, and cleanly deletes a never-tenanted unit with a published vacancy', async () => {
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
    });
    const { prop, unit } = await createPropertyAndUnit(owner, { unitNumber: 'C1' });
    const vacancy = (
      await post(owner, '/vacancies', { unitId: unit.id, title: 'C1 Apartment' }, 201)
    ).data;

    // Unattached VACANCY_PHOTO is 404 publicly.
    const unattachedId = await uploadVacancyPhoto(owner, 'loose.jpg');
    await t.http().get(`/api/v1/public/photos/${unattachedId}`).expect(404);

    // Another org's upload cannot be attached (422) and is 404 publicly.
    const { owner: otherOwner } = await onboardOrg(t, admin, {
      name: 'Rival Org',
      kind: 'LANDLORD',
      ownerEmail: 'rival@example.invalid',
      ownerPhone: '+254700000588',
    });
    const foreignUploadId = await uploadVacancyPhoto(otherOwner, 'rival.jpg');
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [foreignUploadId] }, 422);
    await t.http().get(`/api/v1/public/photos/${foreignUploadId}`).expect(404);

    // Attach two photos to our draft vacancy — still 404 publicly while DRAFT.
    const photo1 = await uploadVacancyPhoto(owner, 'p1.jpg');
    const photo2 = await uploadVacancyPhoto(owner, 'p2.jpg');
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [photo1, photo2] });
    await t.http().get(`/api/v1/public/photos/${photo1}`).expect(404);

    // Publish vacancy → 200 publicly (both original and WebP variant).
    await post(owner, `/vacancies/${vacancy.id}/publish`, {});
    const fullRes = await t.http().get(`/api/v1/public/photos/${photo1}`).buffer(true);
    expect(fullRes.status).toBe(200);
    const webpRes = await t.http().get(`/api/v1/public/photos/${photo1}?w=480`).buffer(true);
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers['content-type']).toBe('image/webp');

    // Dropping all photos while PUBLISHED is refused (422); dropping photo2 releases photo2 (404).
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [] }, 422);
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [photo1] });
    await t.http().get(`/api/v1/public/photos/${photo2}`).expect(404);

    // Unpublish → photo1 immediately becomes 404 publicly.
    await post(owner, `/vacancies/${vacancy.id}/unpublish`, {});
    await t.http().get(`/api/v1/public/photos/${photo1}`).expect(404);
    await t.http().get(`/api/v1/public/photos/${photo1}?w=480`).expect(404);

    // Owner adjustment #1: re-publish on a never-tenanted unit, delete the unit → 200, and photo is 404 publicly.
    const brandNewUnit = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'C2-NEW', rentAmount: KES(32000) },
        201,
      )
    ).data;
    const vNew = (
      await post(owner, '/vacancies', { unitId: brandNewUnit.id, title: 'Brand-new C2' }, 201)
    ).data;
    const unitPhoto = await uploadVacancyPhoto(owner, 'c2.jpg');
    await put(owner, `/vacancies/${vNew.id}/photos`, { uploadIds: [unitPhoto] });
    await post(owner, `/vacancies/${vNew.id}/publish`, {});
    await t.http().get(`/api/v1/public/photos/${unitPhoto}`).expect(200);

    await del(owner, `/units/${brandNewUnit.id}`, 204);
    await t.http().get(`/api/v1/public/photos/${unitPhoto}`).expect(404);
    await t.http().get(`/api/v1/public/sites/amani-homes/rent/${vNew.id}`).expect(404);
    const released = await t.prisma.upload.findUniqueOrThrow({ where: { id: unitPhoto } });
    expect(released.attachedAt).toBeNull();
  });

  it('6. auto-closes an open vacancy when a tenancy starts on the unit, and supports manual withdraw', async () => {
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
    });
    const { prop, unit: u1 } = await createPropertyAndUnit(owner, { unitNumber: 'D1' });
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'D2', rentAmount: KES(29000) },
        201,
      )
    ).data;

    const v1 = (await post(owner, '/vacancies', { unitId: u1.id, title: 'Unit D1 Home' }, 201))
      .data;
    const p1 = await uploadVacancyPhoto(owner, 'd1.jpg');
    await put(owner, `/vacancies/${v1.id}/photos`, { uploadIds: [p1] });
    await post(owner, `/vacancies/${v1.id}/publish`, {});

    // Move in a tenant on u1 → closes v1 in the same transaction with TENANCY_STARTED.
    const tenancy = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u1.id,
          startDate: '2026-12-01',
          tenant: { firstName: 'Amina', lastName: 'Hassan', phone: '0733111222' },
        },
        201,
      )
    ).data;

    const closed1 = (await get(owner, `/vacancies/${v1.id}`)).data;
    expect(closed1.status).toBe('CLOSED');
    expect(closed1.closeReason).toBe('TENANCY_STARTED');
    expect(closed1.closedAt).toBeTruthy();

    await t.http().get(`/api/v1/public/sites/amani-homes/rent/${v1.id}`).expect(404);
    await t.http().get(`/api/v1/public/photos/${p1}`).expect(404);

    const closeAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'vacancy.close', entityId: v1.id },
    });
    expect(closeAudit).not.toBeNull();
    expect(closeAudit?.after).toMatchObject({
      status: 'CLOSED',
      closeReason: 'TENANCY_STARTED',
      tenancyId: tenancy.id,
    });

    // Withdraw an open vacancy on u2 → CLOSED with WITHDRAWN, then a new vacancy can open on u2.
    const v2 = (await post(owner, '/vacancies', { unitId: u2.id, title: 'Unit D2 Home' }, 201))
      .data;
    const withdrawn = (await post(owner, `/vacancies/${v2.id}/withdraw`, {})).data;
    expect(withdrawn.status).toBe('CLOSED');
    expect(withdrawn.closeReason).toBe('WITHDRAWN');

    const editClosed = await patch(owner, `/vacancies/${v2.id}`, { title: 'Changed' }, 409);
    expect(editClosed.error.code).toBe('VACANCY_CLOSED');

    const v2Reopened = (
      await post(owner, '/vacancies', { unitId: u2.id, title: 'Unit D2 Relisted' }, 201)
    ).data;
    expect(v2Reopened.status).toBe('DRAFT');
  });

  it('6b. a publish racing a move-in cannot reopen the vacancy the move-in closed', async () => {
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
    });
    const { unit } = await createPropertyAndUnit(owner, { unitNumber: 'R1' });
    const v = (await post(owner, '/vacancies', { unitId: unit.id, title: 'Unit R1 Home' }, 201))
      .data;
    const photo = await uploadVacancyPhoto(owner, 'r1.jpg');
    await put(owner, `/vacancies/${v.id}/photos`, { uploadIds: [photo] });

    // Hold the unit lock the way a move-in does, start a publish, then close the vacancy
    // (what the move-in hook does) before letting go.
    let publish!: Promise<Res>;
    await t.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "units" WHERE "id" = ${unit.id}::uuid FOR UPDATE`;
        publish = t
          .http()
          .post(`/api/v1/vacancies/${v.id}/publish`)
          .set(auth(owner))
          .send({})
          .then((r) => r as unknown as Res);
        await new Promise((r) => setTimeout(r, 400));
        await tx.$executeRaw`UPDATE "vacancies" SET "status" = 'CLOSED', "closedAt" = now(), "closeReason" = 'TENANCY_STARTED' WHERE "id" = ${v.id}::uuid`;
      },
      { timeout: 10_000 },
    );

    const res = await publish;
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VACANCY_CLOSED');
    const after = (await get(owner, `/vacancies/${v.id}`)).data;
    expect(after.status).toBe('CLOSED');
    expect(after.closeReason).toBe('TENANCY_STARTED');
  });

  it('7. creates a reusable 90-day short link and formatted share payload for published vacancies only', async () => {
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
    });
    const { unit } = await createPropertyAndUnit(owner, {
      location: 'Kilimani, Nairobi',
      unitNumber: 'E1',
      rentKes: 35000,
    });
    const vacancy = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: unit.id,
          title: 'Bright 2BR Apartment',
          bedrooms: 2,
          availableFrom: '2026-12-15',
        },
        201,
      )
    ).data;

    // Draft vacancy cannot be shared → 409.
    const draftErr = await get(owner, `/vacancies/${vacancy.id}/share`, 409);
    expect(draftErr.error.code).toBe('VACANCY_NOT_PUBLISHED');

    await put(owner, `/vacancies/${vacancy.id}/photos`, {
      uploadIds: [await uploadVacancyPhoto(owner, 'share.jpg')],
    });
    await post(owner, `/vacancies/${vacancy.id}/publish`, {});

    const first = (await get(owner, `/vacancies/${vacancy.id}/share`)).data;
    const second = (await get(owner, `/vacancies/${vacancy.id}/share`)).data;
    expect(second.shortUrl).toBe(first.shortUrl);
    expect(first.url).toBe(`https://amani-homes.kodihq.co.ke/rent/${vacancy.id}`);
    expect(first.text).toBe(
      `Bright 2BR Apartment. KES 35,000 a month, 2 bedrooms in Kilimani, Nairobi. Available 15 Dec 2026. ${first.shortUrl}`,
    );
    expect(first.whatsappUrl).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(second.whatsappUrl).toBe(first.whatsappUrl);
    expect(second.facebookUrl).toBe(first.facebookUrl);

    const waDecoded = decodeURIComponent(first.whatsappUrl.split('text=')[1]!);
    expect(await followShortLink(t, waDecoded)).toBe(`${first.url}?src=whatsapp`);

    const fbDecoded = decodeURIComponent(first.facebookUrl.split('u=')[1]!);
    expect(await followShortLink(t, fbDecoded)).toBe(`${first.url}?src=facebook`);

    const destination = await followShortLink(t, first.text);
    expect(destination).toBe(first.url);

    // Closed vacancy cannot be shared → 409.
    await post(owner, `/vacancies/${vacancy.id}/withdraw`, {});
    await get(owner, `/vacancies/${vacancy.id}/share`, 409);
  });

  it('8. enforces caretaker/manager permissions, backfills existing landlord & agency roles idempotently, and refuses HOST orgs with 409 HOST_ORG_NO_VACANCIES', async () => {
    const { prop, unit } = await createPropertyAndUnit(owner, { unitNumber: 'F1' });
    const { unit: unit2 } = await createPropertyAndUnit(owner, {
      name: 'Westgate Towers',
      code: 'WT',
      unitNumber: 'W1',
    });

    const vacancy = (await post(owner, '/vacancies', { unitId: unit.id, title: 'F1 Flat' }, 201))
      .data;
    const vacancy2 = (await post(owner, '/vacancies', { unitId: unit2.id, title: 'W1 Flat' }, 201))
      .data;

    // Caretaker has vacancies:view only: can GET, gets 403 on POST/PATCH.
    const caretaker = await addMember(t, owner, {
      email: 'caretaker@example.invalid',
      role: 'CARETAKER',
    });
    expect(caretaker.body.permissions).toContain('vacancies:view');
    expect(caretaker.body.permissions).not.toContain('vacancies:update');
    expect(caretaker.body.permissions).not.toContain('site:view');

    const ctList = (await get(caretaker, '/vacancies')).data;
    expect(ctList).toHaveLength(2);
    await get(caretaker, `/vacancies/${vacancy.id}`);
    await post(caretaker, '/vacancies', { unitId: unit.id, title: 'Nope' }, 403);
    await patch(caretaker, `/vacancies/${vacancy.id}`, { title: 'Nope' }, 403);

    // Property-scoped manager only sees vacancies on assigned properties; unassigned → 404.
    const manager = await addMember(t, owner, {
      email: 'manager@example.invalid',
      role: 'MANAGER',
    });
    await patch(owner, `/users/${manager.userId}`, { propertyIds: [prop.id] });

    const mgrList = (await get(manager, '/vacancies')).data;
    expect(mgrList.map((v: { id: string }) => v.id)).toEqual([vacancy.id]);
    await get(manager, `/vacancies/${vacancy2.id}`, 404);
    await post(manager, '/vacancies', { unitId: unit2.id, title: 'Out of scope' }, 404);

    // Another org's vacancy id → 404.
    const { owner: agencyOwner, orgId: agencyOrgId } = await onboardOrg(t, admin, {
      name: 'Peak Agency',
      kind: 'AGENCY',
      ownerEmail: 'peak-agency@example.invalid',
      ownerPhone: '+254700000577',
    });
    await get(agencyOwner, `/vacancies/${vacancy.id}`, 404);

    // Owner adjustment #2: HOST org roles have no vacancies:* permissions, and even HOST owner gets 409 HOST_ORG_NO_VACANCIES.
    const { owner: hostOwner, orgId: hostOrgId } = await onboardOrg(t, admin, {
      name: 'Cozy Stays Host',
      kind: 'HOST',
      ownerEmail: 'cozy-host@example.invalid',
      ownerPhone: '+254700000566',
    });
    const hostManager = await addMember(t, hostOwner, {
      email: 'host-mgr@example.invalid',
      role: 'MANAGER',
    });
    expect(hostManager.body.permissions.some((p) => p.startsWith('vacancies:'))).toBe(false);
    await get(hostManager, '/vacancies', 403);

    const hostListErr = await get(hostOwner, '/vacancies', 409);
    expect(hostListErr.error.code).toBe('HOST_ORG_NO_VACANCIES');
    expect(hostListErr.error.message).toBe("Short-stay hosts don't have vacancies");
    const hostCreateErr = await post(
      hostOwner,
      '/vacancies',
      { unitId: unit.id, title: 'Host try' },
      409,
    );
    expect(hostCreateErr.error.code).toBe('HOST_ORG_NO_VACANCIES');

    // Simulate pre-existing LANDLORD, AGENCY, and HOST orgs before migration, plus a custom role.
    const customRole = (
      await post(owner, '/roles', { name: 'Leasing Clerk', permissions: ['units:view'] }, 201)
    ).data;

    for (const targetOrgId of [orgId, agencyOrgId]) {
      const roles = await t.prisma.role.findMany({
        where: { orgId: targetOrgId, systemKey: { in: ['MANAGER', 'CARETAKER', 'ACCOUNTANT'] } },
      });
      for (const r of roles) {
        await t.prisma.role.update({
          where: { id: r.id },
          data: {
            permissions: r.permissions.filter(
              (p) => !p.startsWith('site:') && !p.startsWith('vacancies:'),
            ),
          },
        });
      }
    }

    // Run the backfill SQL twice to prove idempotency (no duplicate permission strings).
    for (const stmt of BACKFILL_SQL.split(/;\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      await t.prisma.$executeRawUnsafe(stmt);
    }
    for (const stmt of BACKFILL_SQL.split(/;\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      await t.prisma.$executeRawUnsafe(stmt);
    }

    const landlordMgrRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, systemKey: 'MANAGER' },
    });
    expect(landlordMgrRole.permissions).toEqual(
      expect.arrayContaining(['site:view', 'site:update', 'vacancies:view', 'vacancies:update']),
    );
    expect(new Set(landlordMgrRole.permissions).size).toBe(landlordMgrRole.permissions.length);

    const landlordCtRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, systemKey: 'CARETAKER' },
    });
    const landlordAccRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, systemKey: 'ACCOUNTANT' },
    });
    expect(landlordCtRole.permissions).toContain('vacancies:view');
    expect(landlordCtRole.permissions).not.toContain('site:view');
    expect(landlordAccRole.permissions).toContain('vacancies:view');
    expect(landlordAccRole.permissions).not.toContain('site:view');

    const hostRoles = await t.prisma.role.findMany({ where: { orgId: hostOrgId } });
    for (const hr of hostRoles) {
      expect(hr.permissions.some((p) => p.startsWith('vacancies:'))).toBe(false);
    }

    const customAfter = await t.prisma.role.findUniqueOrThrow({ where: { id: customRole.id } });
    expect(customAfter.permissions).toEqual(['units:view']);

    // Unrestrict manager's property scope and confirm manager can call PATCH /host/site and POST /vacancies.
    await patch(owner, `/users/${manager.userId}`, { propertyIds: [] });
    const mgrFresh = await login(t, 'manager@example.invalid');
    await patch(mgrFresh, '/host/site', {
      slug: 'amani-mgr',
      businessName: 'Amani Managed',
      published: true,
    });
    const unit3 = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'F2', rentAmount: KES(31000) },
        201,
      )
    ).data;
    await post(mgrFresh, '/vacancies', { unitId: unit3.id, title: 'Manager Listed Flat' }, 201);
  });

  it('9. injects OpenGraph title, description, url, and cover photo into /public/site-html for /rent/:id', async () => {
    await patch(owner, '/host/site', {
      slug: 'amani-homes',
      businessName: 'Amani Homes',
      published: true,
    });
    const { unit } = await createPropertyAndUnit(owner, { unitNumber: 'G1' });
    const vacancy = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: unit.id,
          title: 'Penthouse G1',
          description: 'Panoramic views over Nairobi.',
        },
        201,
      )
    ).data;
    const coverId = await uploadVacancyPhoto(owner, 'penthouse.jpg');
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [coverId] });
    await post(owner, `/vacancies/${vacancy.id}/publish`, {});

    const res = await t
      .http()
      .get(
        `/api/v1/public/site-html?host=amani-homes.kodihq.co.ke&path=${encodeURIComponent(`/rent/${vacancy.id}`)}`,
      )
      .expect(200);

    const html = res.text;
    expect(html).toContain('<title>Penthouse G1 · Amani Homes</title>');
    expect(html).toContain('property="og:title" content="Penthouse G1 · Amani Homes"');
    expect(html).toContain('property="og:description" content="Panoramic views over Nairobi."');
    expect(html).toContain(
      `property="og:image" content="https://amani-homes.kodihq.co.ke/api/v1/public/photos/${coverId}?w=1024"`,
    );
    expect(html).toContain(
      `property="og:url" content="https://amani-homes.kodihq.co.ke/rent/${vacancy.id}"`,
    );
  });
});
