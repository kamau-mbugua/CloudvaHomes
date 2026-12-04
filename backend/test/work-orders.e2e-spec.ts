import { randomUUID } from 'node:crypto';
import { sha256 } from '../src/modules/auth/crypto.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

type Res = { status: number; body: any };

const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);

describe('Work orders and the vendor link (phase 18, slice 1, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (path: string, body: object, status = 201, s: Session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (path: string, body: object, status = 200, s: Session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const pubGet = (token: string, sub = '') =>
    t.http().get(`/api/v1/public/work-orders/${encodeURIComponent(token)}${sub}`);
  const pubPost = (token: string, sub: string, body: object = {}) =>
    t
      .http()
      .post(`/api/v1/public/work-orders/${encodeURIComponent(token)}${sub}`)
      .send(body);
  const pubUpload = (token: string, buf = JPEG, filename = 'photo.jpg') =>
    t
      .http()
      .post(`/api/v1/public/work-orders/${encodeURIComponent(token)}/photos`)
      .attach('file', buf, filename);

  async function seedJobWithTenant(opts: { title?: string } = {}) {
    const prop = (await post('/properties', { name: 'Acacia Court', code: 'ACA' })).data;
    const unit = (
      await post('/units', { propertyId: prop.id, number: 'A4', rentAmount: 2_500_000 })
    ).data;
    const tenant = (
      await post('/tenants', {
        firstName: 'Amina',
        lastName: 'Wanjiku',
        phone: '0722987654',
        email: 'amina.secret@example.invalid',
      })
    ).data;
    const staffPhoto = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(owner))
        .field('purpose', 'MAINTENANCE_PHOTO')
        .attach('file', JPEG, 'leak.jpg'),
      201,
    ).data;
    const job = (
      await post('/maintenance-requests', {
        unitId: unit.id,
        tenantId: tenant.id,
        title: opts.title ?? 'Burst pipe under kitchen sink',
        description: 'Steady drip from the cold water valve',
        category: 'PLUMBING',
        priority: 'HIGH',
        photoUploadIds: [staffPhoto.id],
      })
    ).data;
    return { prop, unit, tenant, staffPhoto, job };
  }

  async function seedVendor(name = 'Kamau Plumbing', phone = '0733 200 100') {
    return (await post('/vendors', { name, phone, trades: ['PLUMBING'] })).data as {
      id: string;
      name: string;
      phone: string;
    };
  }

  async function tokenFor(woId: string, s: Session = owner): Promise<string> {
    const url: string = (await get(`/work-orders/${woId}/link`, 200, s)).data.url;
    expect(url).toMatch(/\/w\/[A-Za-z0-9_-]{16,}$/);
    return url.split('/w/')[1]!;
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t?.close());

  beforeEach(async () => {
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner, orgId } = await onboardOrg(t, admin, {
      name: 'KodiHQ Estates',
      ownerEmail: 'owner@kodihq-estates.invalid',
      ownerPhone: '+254700000091',
    }));
  });

  it('1. runs the full quote path end to end with SMS, updates, and audit entries in order', async () => {
    const { job, tenant } = await seedJobWithTenant();
    const vendor = await seedVendor();
    outbox.length = 0;

    // 1. Staff create and send.
    const created = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: vendor.id,
        instructions: 'Bring 15mm compression fittings',
        quoteRequired: true,
        send: true,
      })
    ).data;
    expect(created.status).toBe('SENT');
    expect(created.vendorNotified).toBe(true);
    expect(created.number).toMatch(/^WO-\d{4}-000001$/);

    const smsToVendor = () => outbox.filter((m) => m.to === vendor.phone);
    expect(smsToVendor()).toHaveLength(1);
    const sendSms = smsToVendor()[0]!.text;
    expect(sendSms).toContain('/w/');
    expect(sendSms).toContain('+254711000000');
    expect(sendSms).toContain('Access: call +254711000000');
    expect(sendSms).not.toContain('Amina');
    expect(sendSms).not.toContain('Wanjiku');
    expect(sendSms).not.toContain(tenant.phone);
    expect(sendSms).not.toContain('722987654');

    const token = await tokenFor(created.id);
    expect(sendSms).toContain(token);

    // 2. Vendor uploads a photo and quotes 2 lines: 1.5 × 1,000 = 1,500; 2 × 250 = 500; total 2,000.
    const quotePhoto = check(await pubUpload(token), 201).data;
    const quoted1 = check(
      await pubPost(token, '/quote', {
        lines: [
          { description: 'Copper pipe (m)', quantity: 1.5, unitAmount: 1_000 },
          { description: 'PTFE tape', quantity: 2, unitAmount: 250 },
        ],
        note: 'Includes labour',
        photoUploadIds: [quotePhoto.id],
      }),
      200,
    ).data;
    expect(quoted1.status).toBe('QUOTED');
    expect(quoted1.quote.total).toBe(2_000);
    expect(quoted1.quote.lines.map((l: { amount: number }) => l.amount)).toEqual([1_500, 500]);

    // 3. Staff reject with a note -> vendor gets an SMS; rejected total is kept in the update note.
    const smsCountBeforeReject = smsToVendor().length;
    const rejected = (
      await post(
        `/work-orders/${created.id}/reject-quote`,
        { note: 'Use standard brass fitting instead' },
        200,
      )
    ).data;
    expect(rejected.status).toBe('SENT');
    expect(rejected.quoteTotal).toBeNull();
    expect(rejected.quoteLines).toEqual([]);
    expect(smsToVendor()).toHaveLength(smsCountBeforeReject + 1);
    expect(smsToVendor().at(-1)!.text).toContain(`/w/${token}`);
    const rejectUpdate = rejected.updates.at(-1);
    expect(rejectUpdate.fromStatus).toBe('QUOTED');
    expect(rejectUpdate.toStatus).toBe('SENT');
    expect(rejectUpdate.note).toContain('KES 20');
    expect(rejectUpdate.note).toContain('Use standard brass fitting instead');

    // 4. Vendor quotes again (total 1,800); staff approve -> approvedAmount is the new total, SMS sent.
    const quoted2 = check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'Brass fitting + labour', quantity: 1, unitAmount: 1_800 }],
        note: 'Revised as requested',
      }),
      200,
    ).data;
    expect(quoted2.status).toBe('QUOTED');
    expect(quoted2.quote.total).toBe(1_800);

    const smsCountBeforeApprove = smsToVendor().length;
    const approved = (
      await post(`/work-orders/${created.id}/approve-quote`, { quoteTotal: 1_800 }, 200)
    ).data;
    expect(approved.status).toBe('APPROVED');
    expect(approved.approvedAmount).toBe(1_800);
    expect(smsToVendor()).toHaveLength(smsCountBeforeApprove + 1);
    expect(smsToVendor().at(-1)!.text).toContain(`/w/${token}`);

    // 5. Vendor starts, posts an update with a photo, and marks done.
    const started = check(await pubPost(token, '/start'), 200).data;
    expect(started.status).toBe('IN_PROGRESS');

    const progressPhoto = check(await pubUpload(token), 201).data;
    const progressed = check(
      await pubPost(token, '/updates', {
        note: 'Shut off main valve and fitted new union',
        photoUploadIds: [progressPhoto.id],
      }),
      200,
    ).data;
    expect(progressed.status).toBe('IN_PROGRESS');

    const done1 = check(
      await pubPost(token, '/done', {
        note: 'Tested for 15 minutes, no leaks',
        photoUploadIds: [progressPhoto.id],
      }),
      200,
    ).data;
    expect(done1.status).toBe('DONE');

    // 6. Staff send back; vendor gets SMS, marks done again; staff verify.
    const smsCountBeforeSendBack = smsToVendor().length;
    const sentBack = (
      await post(
        `/work-orders/${created.id}/send-back`,
        { note: 'Wipe sealant residue around cupboard base' },
        200,
      )
    ).data;
    expect(sentBack.status).toBe('IN_PROGRESS');
    expect(smsToVendor()).toHaveLength(smsCountBeforeSendBack + 1);
    expect(smsToVendor().at(-1)!.text).toContain(`/w/${token}`);

    const done2 = check(
      await pubPost(token, '/done', { note: 'Cleaned cupboard base and rechecked' }),
      200,
    ).data;
    expect(done2.status).toBe('DONE');

    const verified = (
      await post(`/work-orders/${created.id}/verify`, { note: 'Inspected in person' }, 200)
    ).data;
    expect(verified.status).toBe('VERIFIED');
    expect(verified.verifiedAt).toBeTruthy();

    // 7. Updates list has one row per move, in exact order; audit has one entry per move.
    const expectedTransitions = [
      ['STAFF', null, 'SENT'],
      ['VENDOR', 'SENT', 'QUOTED'],
      ['STAFF', 'QUOTED', 'SENT'],
      ['VENDOR', 'SENT', 'QUOTED'],
      ['STAFF', 'QUOTED', 'APPROVED'],
      ['VENDOR', 'APPROVED', 'IN_PROGRESS'],
      ['VENDOR', 'IN_PROGRESS', 'IN_PROGRESS'],
      ['VENDOR', 'IN_PROGRESS', 'DONE'],
      ['STAFF', 'DONE', 'IN_PROGRESS'],
      ['VENDOR', 'IN_PROGRESS', 'DONE'],
      ['STAFF', 'DONE', 'VERIFIED'],
    ];
    expect(
      verified.updates.map((u: { actor: string; fromStatus: string | null; toStatus: string }) => [
        u.actor,
        u.fromStatus,
        u.toStatus,
      ]),
    ).toEqual(expectedTransitions);

    const audits = await t.prisma.auditLog.findMany({
      where: { entity: 'work_order', entityId: created.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(audits.map((a) => [a.action, Boolean(a.actorId)])).toEqual([
      ['work_order.create', true],
      ['work_order.quote', false],
      ['work_order.reject_quote', true],
      ['work_order.quote', false],
      ['work_order.approve_quote', true],
      ['work_order.start', false],
      ['work_order.update', false],
      ['work_order.done', false],
      ['work_order.send_back', true],
      ['work_order.done', false],
      ['work_order.verify', true],
    ]);
  });

  it('2. supports fixed-price accept → done, direct SENT → DONE, and refuses quoting', async () => {
    const { job } = await seedJobWithTenant();
    const v1 = await seedVendor('FixPrice One', '0733 201 001');
    const v2 = await seedVendor('FixPrice Two', '0733 201 002');

    const wo1 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v1.id,
        quoteRequired: false,
        agreedAmount: 350_000,
        send: true,
      })
    ).data;
    const tok1 = await tokenFor(wo1.id);

    // Quoting a fixed-price work order is 409 WORK_ORDER_STATE.
    const badQuote = check(
      await pubPost(tok1, '/quote', {
        lines: [{ description: 'Unasked quote', quantity: 1, unitAmount: 400_000 }],
      }),
      409,
    );
    expect(badQuote.error.code).toBe('WORK_ORDER_STATE');

    // Vendor accepts -> approvedAmount = agreedAmount, then marks done.
    const accepted = check(await pubPost(tok1, '/accept'), 200).data;
    expect(accepted.status).toBe('IN_PROGRESS');
    expect(accepted.approvedAmount).toBe(350_000);

    const done1 = check(await pubPost(tok1, '/done', { note: 'Fixed' }), 200).data;
    expect(done1.status).toBe('DONE');
    expect(done1.approvedAmount).toBe(350_000);

    // Second fixed-price work order goes straight from SENT to DONE.
    const wo2 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v2.id,
        quoteRequired: false,
        agreedAmount: 150_000,
        send: true,
      })
    ).data;
    const tok2 = await tokenFor(wo2.id);
    const done2 = check(await pubPost(tok2, '/done', { note: 'Quick fix' }), 200).data;
    expect(done2.status).toBe('DONE');
    expect(done2.approvedAmount).toBe(150_000);

    const stored2 = await t.prisma.workOrder.findUniqueOrThrow({ where: { id: wo2.id } });
    expect(stored2.acceptedAt).toBeTruthy();
    expect(stored2.startedAt).toBeTruthy();
    expect(stored2.doneAt).toBeTruthy();
  });

  it('3. rejects wrong moves, concurrent duplicate approvals, stale quote totals, closed-request sends, and agreedAmount with quoteRequired: true', async () => {
    const { job } = await seedJobWithTenant();
    const v1 = await seedVendor('State One', '0733 203 001');
    const v2 = await seedVendor('State Two', '0733 203 002');
    const v3 = await seedVendor('State Three', '0733 203 003');

    // agreedAmount with quoteRequired: true (implicit and explicit) is 422 on agreedAmount.
    const badCreateImplicit = await post(
      `/maintenance-requests/${job.id}/work-orders`,
      { vendorId: v1.id, agreedAmount: 100_000 },
      422,
    );
    expect(badCreateImplicit.error.details[0].field).toBe('agreedAmount');

    const badCreateExplicit = await post(
      `/maintenance-requests/${job.id}/work-orders`,
      { vendorId: v1.id, quoteRequired: true, agreedAmount: 100_000 },
      422,
    );
    expect(badCreateExplicit.error.details[0].field).toBe('agreedAmount');

    const draftEditTest = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v3.id,
        quoteRequired: true,
      })
    ).data;
    const badEdit = await patch(`/work-orders/${draftEditTest.id}`, { agreedAmount: 50_000 }, 422);
    expect(badEdit.error.details[0].field).toBe('agreedAmount');

    // Sending a DRAFT on a request that became RESOLVED or CANCELLED in the meantime -> 409 MAINTENANCE_CLOSED.
    await t.prisma.maintenanceRequest.update({
      where: { id: job.id },
      data: { status: 'RESOLVED' },
    });
    const sendOnResolved = await post(`/work-orders/${draftEditTest.id}/send`, {}, 409);
    expect(sendOnResolved.error.code).toBe('MAINTENANCE_CLOSED');
    expect((await get(`/work-orders/${draftEditTest.id}`)).data.status).toBe('DRAFT');

    await t.prisma.maintenanceRequest.update({
      where: { id: job.id },
      data: { status: 'CANCELLED' },
    });
    const sendOnCancelled = await post(`/work-orders/${draftEditTest.id}/send`, {}, 409);
    expect(sendOnCancelled.error.code).toBe('MAINTENANCE_CLOSED');

    await t.prisma.maintenanceRequest.update({
      where: { id: job.id },
      data: { status: 'OPEN' },
    });
    await post(
      `/work-orders/${draftEditTest.id}/cancel`,
      { reason: 'Clear draft', notify: false },
      200,
    );

    // Wrong moves on SENT -> 409 WORK_ORDER_STATE and row unchanged.
    const wo = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v1.id,
        quoteRequired: true,
        send: true,
      })
    ).data;
    const token = await tokenFor(wo.id);

    const approveOnSent = await post(
      `/work-orders/${wo.id}/approve-quote`,
      { quoteTotal: 1_000 },
      409,
    );
    expect(approveOnSent.error.code).toBe('WORK_ORDER_STATE');
    expect((await get(`/work-orders/${wo.id}`)).data.status).toBe('SENT');

    // Quote -> start on QUOTED and done on QUOTED are 409 WORK_ORDER_STATE.
    check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'First quote', quantity: 1, unitAmount: 10_000 }],
      }),
      200,
    );
    expect(check(await pubPost(token, '/start'), 409).error.code).toBe('WORK_ORDER_STATE');
    expect(check(await pubPost(token, '/done', {}), 409).error.code).toBe('WORK_ORDER_STATE');
    expect((await get(`/work-orders/${wo.id}`)).data.status).toBe('QUOTED');

    // Vendor re-quotes after staff loaded first quote (10,000 -> 15,000):
    // approving with old total 10,000 is 409 WORK_ORDER_STATE and stays QUOTED; approving 15,000 works.
    check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'Updated quote', quantity: 1, unitAmount: 15_000 }],
      }),
      200,
    );
    const staleApprove = await post(
      `/work-orders/${wo.id}/approve-quote`,
      { quoteTotal: 10_000 },
      409,
    );
    expect(staleApprove.error.code).toBe('WORK_ORDER_STATE');
    expect((await get(`/work-orders/${wo.id}`)).data.status).toBe('QUOTED');

    // Two approvals sent at once with the right total: exactly one succeeds.
    const [a1, a2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/approve-quote`)
        .set(auth(owner))
        .send({ quoteTotal: 15_000 }),
      t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/approve-quote`)
        .set(auth(owner))
        .send({ quoteTotal: 15_000 }),
    ]);
    expect([a1.status, a2.status].sort((x, y) => x - y)).toEqual([200, 409]);

    // Move to IN_PROGRESS; verify on IN_PROGRESS is 409 WORK_ORDER_STATE.
    check(await pubPost(token, '/start'), 200);
    expect((await post(`/work-orders/${wo.id}/verify`, {}, 409)).error.code).toBe(
      'WORK_ORDER_STATE',
    );
    expect((await get(`/work-orders/${wo.id}`)).data.status).toBe('IN_PROGRESS');

    // Finish to VERIFIED; any move on VERIFIED is 409 WORK_ORDER_STATE.
    check(await pubPost(token, '/done', {}), 200);
    await post(`/work-orders/${wo.id}/verify`, {}, 200);

    for (const res of [
      await t
        .http()
        .patch(`/api/v1/work-orders/${wo.id}`)
        .set(auth(owner))
        .send({ instructions: 'x' }),
      await t.http().post(`/api/v1/work-orders/${wo.id}/send`).set(auth(owner)).send({}),
      await t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/approve-quote`)
        .set(auth(owner))
        .send({ quoteTotal: 15_000 }),
      await t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/reject-quote`)
        .set(auth(owner))
        .send({ note: 'no' }),
      await t.http().post(`/api/v1/work-orders/${wo.id}/verify`).set(auth(owner)).send({}),
      await t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/send-back`)
        .set(auth(owner))
        .send({ note: 'back' }),
      await t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/cancel`)
        .set(auth(owner))
        .send({ reason: 'late' }),
      await pubPost(token, '/accept'),
      await pubPost(token, '/decline', { reason: 'no' }),
      await pubPost(token, '/quote', {
        lines: [{ description: 'x', quantity: 1, unitAmount: 100 }],
      }),
      await pubPost(token, '/start'),
      await pubPost(token, '/updates', { note: 'hi' }),
      await pubPost(token, '/done', {}),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('WORK_ORDER_STATE');
    }

    // Same check on CANCELLED: any move is 409 WORK_ORDER_STATE.
    const woCancelled = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v2.id,
        send: true,
      })
    ).data;
    const tokCancelled = await tokenFor(woCancelled.id);
    await post(`/work-orders/${woCancelled.id}/cancel`, { reason: 'No longer needed' }, 200);
    for (const res of [
      await t
        .http()
        .post(`/api/v1/work-orders/${woCancelled.id}/cancel`)
        .set(auth(owner))
        .send({ reason: 'again' }),
      await pubPost(tokCancelled, '/decline', { reason: 'too late' }),
      await pubPost(tokCancelled, '/quote', {
        lines: [{ description: 'x', quantity: 1, unitAmount: 100 }],
      }),
      await pubPost(tokCancelled, '/done', {}),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('WORK_ORDER_STATE');
    }
  });

  it('4. handles vendor decline, staff cancel with/without SMS, and the 7-day post-final link window', async () => {
    const { job } = await seedJobWithTenant();
    const v1 = await seedVendor('Decliner', '0733 204 001');
    const v2 = await seedVendor('Canceller', '0733 204 002');
    const v3 = await seedVendor('SilentCancel', '0733 204 003');

    // Vendor decline requires a reason, sets declinedByVendor, and notifies staff.
    const wo1 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v1.id,
        send: true,
      })
    ).data;
    const tok1 = await tokenFor(wo1.id);

    check(await pubPost(tok1, '/decline', { reason: '   ' }), 422);
    const noticesBefore = await t.prisma.userNotification.count({
      where: { orgId, kind: 'MAINTENANCE_UPDATE' },
    });
    const declined = check(
      await pubPost(tok1, '/decline', { reason: 'Booked all week' }),
      200,
    ).data;
    expect(declined.status).toBe('CANCELLED');
    expect(declined.declinedByVendor).toBe(true);
    expect(declined.cancelReason).toBe('Booked all week');
    const noticesAfter = await t.prisma.userNotification.count({
      where: { orgId, kind: 'MAINTENANCE_UPDATE' },
    });
    expect(noticesAfter).toBeGreaterThan(noticesBefore);

    // Staff cancel requires a reason and texts the vendor (without the link).
    const wo2 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v2.id,
        send: true,
      })
    ).data;
    const tok2 = await tokenFor(wo2.id);
    await post(`/work-orders/${wo2.id}/cancel`, { reason: '  ' }, 422);

    outbox.length = 0;
    const cancelled2 = (
      await post(`/work-orders/${wo2.id}/cancel`, { reason: 'Tenant fixed the washer' }, 200)
    ).data;
    expect(cancelled2.status).toBe('CANCELLED');
    expect(cancelled2.vendorNotified).toBe(true);
    const cancelSms = outbox.filter((m) => m.to === v2.phone);
    expect(cancelSms).toHaveLength(1);
    expect(cancelSms[0]!.text).toContain(wo2.number);
    expect(cancelSms[0]!.text).not.toContain('/w/');

    // notify: false sends no SMS.
    const wo3 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: v3.id,
        send: true,
        notify: false,
      })
    ).data;
    outbox.length = 0;
    const cancelled3 = (
      await post(
        `/work-orders/${wo3.id}/cancel`,
        { reason: 'Silent cancellation', notify: false },
        200,
      )
    ).data;
    expect(cancelled3.vendorNotified).toBe(false);
    expect(outbox.filter((m) => m.to === v3.phone)).toHaveLength(0);

    // Link works on day 6 after cancelling and returns 404 on day 8.
    await t.prisma.workOrder.update({
      where: { id: wo2.id },
      data: { cancelledAt: new Date(Date.now() - 6 * 24 * 3_600_000) },
    });
    check(await pubGet(tok2), 200);

    await t.prisma.workOrder.update({
      where: { id: wo2.id },
      data: { cancelledAt: new Date(Date.now() - 8 * 24 * 3_600_000) },
    });
    check(await pubGet(tok2), 404);
  });

  it('5. enforces link security: 404s, write rate limits, zero PII/sibling leakage, own-photo check, and atomic 10-photo cap', async () => {
    const { job, staffPhoto } = await seedJobWithTenant();
    const v1 = await seedVendor('Sec One', '0733 205 001');
    const v2 = await seedVendor('Sec Two', '0733 205 002');
    const v3 = await seedVendor('Sec Draft', '0733 205 003');

    // DRAFT work order: link endpoints are 409 NOT_SENT, and even a seeded tokenHash on DRAFT is 404.
    const draftWo = (await post(`/maintenance-requests/${job.id}/work-orders`, { vendorId: v3.id }))
      .data;
    expect((await get(`/work-orders/${draftWo.id}/link`, 409)).error.code).toBe('NOT_SENT');
    expect((await post(`/work-orders/${draftWo.id}/link/rotate`, {}, 409)).error.code).toBe(
      'NOT_SENT',
    );
    const wouldBeDraftToken = 'draft_token_at_least_16_chars';
    await t.prisma.workOrder.update({
      where: { id: draftWo.id },
      data: { tokenHash: sha256(wouldBeDraftToken) },
    });
    check(await pubGet(wouldBeDraftToken), 404);

    // Wrong token and short token (<16 chars) -> 404.
    check(await pubGet('wrong_token_that_does_not_exist_123'), 404);
    check(await pubGet('short12345'), 404);

    // Create two sent work orders on the same request.
    const wo1 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, { vendorId: v1.id, send: true })
    ).data;
    const wo2 = (
      await post(`/maintenance-requests/${job.id}/work-orders`, { vendorId: v2.id, send: true })
    ).data;
    const oldTok1 = await tokenFor(wo1.id);
    const tok2 = await tokenFor(wo2.id);

    // Rotate wo1's link -> old token is 404, new token works.
    const rotated = (await post(`/work-orders/${wo1.id}/link/rotate`, {}, 200)).data;
    const tok1 = rotated.url.split('/w/')[1]!;
    expect(tok1).not.toBe(oldTok1);
    check(await pubGet(oldTok1), 404);
    check(await pubGet(tok1), 200);

    // Seed quote + photo on wo2, and staff note on wo1 -> check raw JSON of wo1's link.
    const wo2Photo = check(await pubUpload(tok2), 201).data;
    check(
      await pubPost(tok2, '/quote', {
        lines: [{ description: 'SECRET_SIBLING_QUOTE_ITEM', quantity: 1, unitAmount: 987_654 }],
        note: 'SECRET_SIBLING_NOTE',
        photoUploadIds: [wo2Photo.id],
      }),
      200,
    );

    const view1Res = await pubGet(tok1);
    check(view1Res, 200);
    const rawJson = JSON.stringify(view1Res.body);
    expect(rawJson).not.toContain('Amina');
    expect(rawJson).not.toContain('Wanjiku');
    expect(rawJson).not.toContain('722987654');
    expect(rawJson).not.toContain('amina.secret');
    expect(rawJson).not.toContain('Olive');
    expect(rawJson).not.toContain('SECRET_SIBLING_QUOTE_ITEM');
    expect(rawJson).not.toContain('SECRET_SIBLING_NOTE');
    expect(rawJson).not.toContain('987654');
    expect(rawJson).not.toContain(wo2Photo.id);

    // Sibling work order photo is 404 through wo1's link, while request's problem photo is 200.
    check(await pubGet(tok1, `/photos/${wo2Photo.id}`), 404);
    check(await pubGet(tok1, `/photos/${staffPhoto.id}`), 200);

    // Foreign photo IDs (another work order's photo or the request's own tenant/problem photo)
    // in quote, updates, or done -> 422 UPLOAD_INVALID.
    for (const badId of [wo2Photo.id, staffPhoto.id]) {
      const qBad = check(
        await pubPost(tok1, '/quote', {
          lines: [{ description: 'Pipe', quantity: 1, unitAmount: 1_000 }],
          photoUploadIds: [badId],
        }),
        422,
      );
      expect(qBad.error.code).toBe('UPLOAD_INVALID');
    }

    // Move wo1 to IN_PROGRESS to test updates and done with foreign photos too.
    check(
      await pubPost(tok1, '/quote', {
        lines: [{ description: 'Pipe', quantity: 1, unitAmount: 1_000 }],
      }),
      200,
    );
    await post(`/work-orders/${wo1.id}/approve-quote`, { quoteTotal: 1_000 }, 200);
    check(await pubPost(tok1, '/start'), 200);

    for (const badId of [wo2Photo.id, staffPhoto.id]) {
      const uBad = check(await pubPost(tok1, '/updates', { photoUploadIds: [badId] }), 422);
      expect(uBad.error.code).toBe('UPLOAD_INVALID');
      const dBad = check(await pubPost(tok1, '/done', { photoUploadIds: [badId] }), 422);
      expect(dBad.error.code).toBe('UPLOAD_INVALID');
    }

    // Atomic 10-photo cap: 11 uploads sent at once -> ten 201s and one 422; 11th sequential also 422.
    const eleven = await Promise.all(
      Array.from({ length: 11 }, (_, i) => pubUpload(tok1, JPEG, `p${i}.jpg`)),
    );
    expect(eleven.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 201, 201, 201, 201, 201, 201, 201, 201, 201, 422,
    ]);
    expect(
      (await t.prisma.workOrder.findUniqueOrThrow({ where: { id: wo1.id } })).photoUploadIds,
    ).toHaveLength(10);
    check(await pubUpload(tok1, JPEG, 'p12.jpg'), 422);

    // Rate limit gives 429 after 20 writes per link per hour (counting padded tokens as same link).
    await clearRateLimits(t.prisma);
    for (let i = 0; i < 20; i++) {
      check(await pubPost(tok1, '/updates', { note: `Update ${i}` }), 200);
    }
    expect((await pubPost(tok1, '/updates', { note: '21st' })).status).toBe(429);
    expect((await pubPost(` ${tok1} `, '/updates', { note: 'padded' })).status).toBe(429);
    // Sibling link still has its own write allowance.
    check(
      await pubPost(tok2, '/quote', {
        lines: [{ description: 'Still works', quantity: 1, unitAmount: 500 }],
      }),
      200,
    );
  });

  it('6. enforces rules between quick assign, work orders, resolve, cancel, and OPEN → IN_PROGRESS', async () => {
    const { job, unit } = await seedJobWithTenant();
    const v1 = await seedVendor('Rule One', '0733 206 001');
    const v2 = await seedVendor('Rule Two', '0733 206 002');

    // Quick-assigned request refuses creating a work order: 409 VENDOR_ASSIGNED.
    await post(`/maintenance-requests/${job.id}/assign`, { vendorId: v1.id, notify: false }, 200);
    const refusedOnAssigned = await post(
      `/maintenance-requests/${job.id}/work-orders`,
      { vendorId: v2.id },
      409,
    );
    expect(refusedOnAssigned.error.code).toBe('VENDOR_ASSIGNED');
    expect(refusedOnAssigned.error.message).toContain('Rule One');

    // Unassigning allows creating a DRAFT work order; reset request status to OPEN to test send -> IN_PROGRESS.
    await post(`/maintenance-requests/${job.id}/assign`, { vendorId: null }, 200);
    await patch(`/maintenance-requests/${job.id}`, { status: 'OPEN' });

    const wo1 = (await post(`/maintenance-requests/${job.id}/work-orders`, { vendorId: v1.id }))
      .data;
    expect(wo1.status).toBe('DRAFT');
    expect((await get(`/maintenance-requests/${job.id}`)).data.status).toBe('OPEN');
    expect((await get(`/maintenance-requests/${job.id}`)).data.workOrders).toEqual({
      total: 1,
      open: 1,
    });

    // Quick assign on a request with an open work order is 409 WORK_ORDER_OPEN.
    const refusedAssign = await post(
      `/maintenance-requests/${job.id}/assign`,
      { vendorId: v2.id },
      409,
    );
    expect(refusedAssign.error.code).toBe('WORK_ORDER_OPEN');

    // Second open work order for the same vendor is 409 WORK_ORDER_OPEN; a different vendor is fine.
    const dupVendor = await post(
      `/maintenance-requests/${job.id}/work-orders`,
      { vendorId: v1.id },
      409,
    );
    expect(dupVendor.error.code).toBe('WORK_ORDER_OPEN');

    const wo2 = (await post(`/maintenance-requests/${job.id}/work-orders`, { vendorId: v2.id }))
      .data;
    expect(wo2.status).toBe('DRAFT');

    // Sending wo1 moves the request OPEN -> IN_PROGRESS.
    await post(`/work-orders/${wo1.id}/send`, { notify: false }, 200);
    expect((await get(`/maintenance-requests/${job.id}`)).data.status).toBe('IN_PROGRESS');

    // Resolving with a SENT work order is 409 WORK_ORDERS_OPEN.
    const resolveBlocked = await patch(
      `/maintenance-requests/${job.id}`,
      { status: 'RESOLVED' },
      409,
    );
    expect(resolveBlocked.error.code).toBe('WORK_ORDERS_OPEN');

    // Cancel wo1 so only DRAFT wo2 remains -> resolving cancels the DRAFT.
    await post(`/work-orders/${wo1.id}/cancel`, { reason: 'Done elsewhere', notify: false }, 200);
    const resolvedReq = (
      await patch(`/maintenance-requests/${job.id}`, { status: 'RESOLVED' }, 200)
    ).data;
    expect(resolvedReq.status).toBe('RESOLVED');
    expect(resolvedReq.workOrders).toEqual({ total: 2, open: 0 });
    expect((await get(`/work-orders/${wo2.id}`)).data.status).toBe('CANCELLED');

    // Cancelling a request cancels its open work orders with no SMS.
    const job2 = (
      await post('/maintenance-requests', {
        unitId: unit.id,
        title: 'Broken window latch',
        description: 'Bedroom latch loose',
        category: 'PLUMBING',
        priority: 'LOW',
      })
    ).data;
    const woSent = (
      await post(`/maintenance-requests/${job2.id}/work-orders`, {
        vendorId: v1.id,
        send: true,
        notify: false,
      })
    ).data;
    outbox.length = 0;
    const cancelledReq = (
      await patch(`/maintenance-requests/${job2.id}`, { status: 'CANCELLED' }, 200)
    ).data;
    expect(cancelledReq.status).toBe('CANCELLED');
    expect(cancelledReq.workOrders).toEqual({ total: 1, open: 0 });
    const afterWo = (await get(`/work-orders/${woSent.id}`)).data;
    expect(afterWo.status).toBe('CANCELLED');
    expect(afterWo.cancelReason).toBe('The maintenance request was cancelled');
    expect(outbox.filter((m) => m.to === v1.phone)).toHaveLength(0);
  });

  it('7. enforces permissions, property scoping, cross-org 404s, and /uploads/:id/content access', async () => {
    const { prop, job } = await seedJobWithTenant();
    const otherProp = (await post('/properties', { name: 'Other Towers', code: 'OTH' })).data;
    const vendor = await seedVendor('Access Plumbing', '0733 207 001');

    const wo = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: vendor.id,
        send: true,
        notify: false,
      })
    ).data;
    const token = await tokenFor(wo.id);
    const uploaded = check(await pubUpload(token), 201).data;

    // Helper to create custom-role staff members.
    const inviteWithRole = async (
      email: string,
      permissions: string[],
      propertyIds: string[] = [],
    ) => {
      const role = (await post('/roles', { name: `Role-${randomUUID().slice(0, 8)}`, permissions }))
        .data;
      await post('/users/invitations', {
        firstName: 'Staff',
        lastName: 'Tester',
        email,
        roleId: role.id,
        propertyIds,
      });
      return acceptInvite(t, email);
    };

    const viewOnly = await inviteWithRole('viewonly@kodihq-estates.invalid', ['maintenance:view']);
    const noMaint = await inviteWithRole('nomaint@kodihq-estates.invalid', ['properties:view']);
    const otherPropStaff = await inviteWithRole(
      'otherprop@kodihq-estates.invalid',
      ['maintenance:view', 'maintenance:update'],
      [otherProp.id],
    );
    const samePropViewer = await inviteWithRole(
      'sameprop@kodihq-estates.invalid',
      ['maintenance:view'],
      [prop.id],
    );

    // View-only gets 200 on reads, 403 on every staff move + link endpoints.
    await get(`/maintenance-requests/${job.id}/work-orders`, 200, viewOnly);
    await get(`/work-orders/${wo.id}`, 200, viewOnly);
    check(
      await t.http().get(`/api/v1/work-orders/${wo.id}/photos/${uploaded.id}`).set(auth(viewOnly)),
      200,
    );

    await post(
      `/maintenance-requests/${job.id}/work-orders`,
      { vendorId: vendor.id },
      403,
      viewOnly,
    );
    await patch(`/work-orders/${wo.id}`, { instructions: 'x' }, 403, viewOnly);
    await post(`/work-orders/${wo.id}/send`, {}, 403, viewOnly);
    await post(`/work-orders/${wo.id}/approve-quote`, { quoteTotal: 100 }, 403, viewOnly);
    await post(`/work-orders/${wo.id}/reject-quote`, { note: 'no' }, 403, viewOnly);
    await post(`/work-orders/${wo.id}/verify`, {}, 403, viewOnly);
    await post(`/work-orders/${wo.id}/send-back`, { note: 'back' }, 403, viewOnly);
    await post(`/work-orders/${wo.id}/cancel`, { reason: 'no' }, 403, viewOnly);
    await get(`/work-orders/${wo.id}/link`, 403, viewOnly);
    await post(`/work-orders/${wo.id}/link/rotate`, {}, 403, viewOnly);

    // Without maintenance:view -> 403 on reads.
    await get(`/maintenance-requests/${job.id}/work-orders`, 403, noMaint);
    await get(`/work-orders/${wo.id}`, 403, noMaint);
    check(
      await t.http().get(`/api/v1/work-orders/${wo.id}/photos/${uploaded.id}`).set(auth(noMaint)),
      403,
    );

    // Staff limited to another property -> 404 everywhere, including /uploads/:id/content.
    await get(`/maintenance-requests/${job.id}/work-orders`, 404, otherPropStaff);
    await post(
      `/maintenance-requests/${job.id}/work-orders`,
      { vendorId: vendor.id },
      404,
      otherPropStaff,
    );
    await get(`/work-orders/${wo.id}`, 404, otherPropStaff);
    await post(`/work-orders/${wo.id}/cancel`, { reason: 'x' }, 404, otherPropStaff);
    check(
      await t
        .http()
        .get(`/api/v1/work-orders/${wo.id}/photos/${uploaded.id}`)
        .set(auth(otherPropStaff)),
      404,
    );
    check(
      await t.http().get(`/api/v1/uploads/${uploaded.id}/content`).set(auth(otherPropStaff)),
      404,
    );

    // Staff with maintenance:view scoped to the right property CAN open through /uploads/:id/content.
    check(
      await t.http().get(`/api/v1/uploads/${uploaded.id}/content`).set(auth(samePropViewer)),
      200,
    );

    // Another organisation's work order id is 404.
    const { owner: org2Owner } = await onboardOrg(t, admin, {
      name: 'Other Org',
      ownerEmail: 'owner2@other.invalid',
      ownerPhone: '+254700000092',
    });
    await get(`/work-orders/${wo.id}`, 404, org2Owner);
    await post(`/work-orders/${wo.id}/cancel`, { reason: 'foreign' }, 404, org2Owner);
    check(await t.http().get(`/api/v1/uploads/${uploaded.id}/content`).set(auth(org2Owner)), 404);
  });

  it('8. rounds 0.333 × 100 → 33 and 0.335 × 100 → 34, and rejects bad quantities, negative prices, 31 lines, and >1B lines with field names', async () => {
    const { job } = await seedJobWithTenant();
    const vendor = await seedVendor('Math Plumbing', '0733 208 001');
    const wo = (
      await post(`/maintenance-requests/${job.id}/work-orders`, {
        vendorId: vendor.id,
        send: true,
        notify: false,
      })
    ).data;
    const token = await tokenFor(wo.id);

    const rounded = check(
      await pubPost(token, '/quote', {
        lines: [
          { description: 'Third down', quantity: 0.333, unitAmount: 100 },
          { description: 'Third up', quantity: 0.335, unitAmount: 100 },
        ],
      }),
      200,
    ).data;
    expect(rounded.quote.lines.map((l: { amount: number }) => l.amount)).toEqual([33, 34]);
    expect(rounded.quote.total).toBe(67);

    // Zero quantity -> 422 naming lines[0].quantity
    const zeroQty = check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'Zero', quantity: 0, unitAmount: 100 }],
      }),
      422,
    );
    expect(zeroQty.error.details.map((d: { field: string }) => d.field)).toContain(
      'lines[0].quantity',
    );

    // Negative quantity -> 422 naming lines[0].quantity
    const negQty = check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'Neg', quantity: -1.5, unitAmount: 100 }],
      }),
      422,
    );
    expect(negQty.error.details.map((d: { field: string }) => d.field)).toContain(
      'lines[0].quantity',
    );

    // Negative unit price -> 422 naming lines[0].unitAmount
    const negUnit = check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'Neg price', quantity: 1, unitAmount: -100 }],
      }),
      422,
    );
    expect(negUnit.error.details.map((d: { field: string }) => d.field)).toContain(
      'lines[0].unitAmount',
    );

    // 31 lines -> 422 naming lines
    const thirtyOne = check(
      await pubPost(token, '/quote', {
        lines: Array.from({ length: 31 }, (_, i) => ({
          description: `Item ${i + 1}`,
          quantity: 1,
          unitAmount: 100,
        })),
      }),
      422,
    );
    expect(thirtyOne.error.details.map((d: { field: string }) => d.field)).toContain('lines');

    // Line over 1,000,000,000 minor units -> 422 naming lines[0].amount
    const overCap = check(
      await pubPost(token, '/quote', {
        lines: [{ description: 'Over cap', quantity: 2, unitAmount: 600_000_000 }],
      }),
      422,
    );
    expect(overCap.error.details.map((d: { field: string }) => d.field)).toContain(
      'lines[0].amount',
    );
  });

  it('9. (review) a draft cancelled before it was sent texts no one and never gets a link', async () => {
    const { job } = await seedJobWithTenant();
    const vendor = await seedVendor('Never Sent', '0733 209 001');
    const draft = (
      await post(`/maintenance-requests/${job.id}/work-orders`, { vendorId: vendor.id })
    ).data;
    expect(draft.status).toBe('DRAFT');

    outbox.length = 0;
    const cancelled = (
      await post(`/work-orders/${draft.id}/cancel`, { reason: 'Changed our minds' }, 200)
    ).data;
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.vendorNotified).toBe(false);
    expect(cancelled.canManageLink).toBe(false);
    expect(outbox.filter((m) => m.to.endsWith('733209001'))).toHaveLength(0);

    // It was never sent, so it can't be given a link now.
    const link = await get(`/work-orders/${draft.id}/link`, 409);
    expect(link.error.code).toBe('NOT_SENT');
    const rotate = await post(`/work-orders/${draft.id}/link/rotate`, {}, 409);
    expect(rotate.error.code).toBe('NOT_SENT');
    const row = await t.prisma.workOrder.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.tokenHash).toBeNull();
  });
});
