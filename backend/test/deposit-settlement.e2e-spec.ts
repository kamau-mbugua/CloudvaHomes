import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { addDays, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  addMember,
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

const TODAY = todayInNairobi();
const day = (offset: number) => formatDateOnly(addDays(parseDateOnly(TODAY), offset));
const KES = (n: number) => n * 100;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status)
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};

describe('Deposit settlement (phase 14, slice 1, e2e)', () => {
  let t: TestApp;
  let owner: Session;
  let other: Session;
  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (s: Session, path: string, body: object = {}, status = 201) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);
  const upload = async (s: Session) =>
    check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(s))
        .field('purpose', 'INSPECTION_PHOTO')
        .attach('file', PNG, 'damage.png'),
      201,
    ).data;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    const admin = await login(t, 'admin@example.invalid');
    ({ owner } = await onboardOrg(t, admin, {
      name: 'Deposit Org',
      ownerEmail: 'deposit@example.invalid',
      ownerPhone: '+254700000061',
    }));
    ({ owner: other } = await onboardOrg(t, admin, {
      name: 'Other Deposit Org',
      ownerEmail: 'deposit-other@example.invalid',
      ownerPhone: '+254700000062',
    }));
  });

  /**
   * A tenancy holding KES 40,000, under notice, with an unpaid KES 3,000 invoice, and move-in /
   * move-out inspections where the kitchen got worse (with a photo).
   */
  async function setUp(opts: { inspections?: boolean } = { inspections: true }) {
    const p = (await post(owner, '/properties', { name: 'Deposit Court', code: 'DPC' })).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'D1', rentAmount: KES(20000) })
    ).data;
    const ty = (
      await post(owner, '/tenancies', {
        unitId: u.id,
        tenant: { firstName: 'Dee', lastName: 'Tenant', phone: '0711000871' },
        startDate: TODAY,
        depositHeld: KES(40000),
        issueMoveInInvoice: false,
      })
    ).data;
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone: '0711000871' }).expect(202);
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '0711000871', code: lastCode('+254711000871') })
      .expect(200);
    const dee: Session = {
      token: res.body.data.accessToken,
      refreshCookie: null,
      body: res.body.data,
    };
    const invoice = (
      await post(owner, '/invoices', {
        tenancyId: ty.id,
        lines: [{ description: 'Water arrears', amount: KES(3000) }],
      })
    ).data;
    await post(owner, `/tenancies/${ty.id}/notice`, { endDate: day(20) }, 200);
    let photo: { id: string } | null = null;
    if (opts.inspections) {
      await put(owner, `/tenancies/${ty.id}/inspections/MOVE_IN`, {
        inspectedOn: TODAY,
        items: [
          { area: 'Kitchen', condition: 'GOOD', photoUploadIds: [] },
          { area: 'Floors', condition: 'GOOD', photoUploadIds: [] },
        ],
      });
      photo = await upload(owner);
      await put(owner, `/tenancies/${ty.id}/inspections/MOVE_OUT`, {
        inspectedOn: TODAY,
        items: [
          {
            area: 'Kitchen',
            condition: 'DAMAGED',
            note: 'Cracked tile',
            photoUploadIds: [photo!.id],
          },
          { area: 'Floors', condition: 'GOOD', photoUploadIds: [] },
        ],
      });
    }
    outbox.length = 0;
    return {
      ty,
      dee,
      invoice,
      photo,
      staff: `/tenancies/${ty.id}/deposit-settlement`,
      portal: `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement`,
    };
  }

  const lines = (x: Awaited<ReturnType<typeof setUp>>) => [
    {
      kind: 'DAMAGE',
      reason: 'Replace cracked kitchen tile',
      amount: KES(5000),
      inspectionArea: 'Kitchen',
      photoUploadId: x.photo!.id,
    },
    { kind: 'CLEANING', reason: 'End-of-tenancy cleaning', amount: KES(2000) },
    {
      kind: 'UNPAID_INVOICE',
      reason: 'Unpaid water',
      amount: KES(3000),
      invoiceId: x.invoice.id,
    },
  ];

  it('2. suggests the worse inspection areas with photos and the open invoices', async () => {
    const x = await setUp();
    const data = (await get(owner, x.staff)).data;
    expect(data.settlement).toBeNull();
    expect(data.depositHeld).toBe(KES(40000));
    expect(data.suggestions.damage).toEqual([
      {
        area: 'Kitchen',
        moveInCondition: 'GOOD',
        moveOutCondition: 'DAMAGED',
        note: 'Cracked tile',
        photoUploadIds: [x.photo!.id],
      },
    ]);
    expect(data.suggestions.unpaidInvoices).toEqual([
      expect.objectContaining({ id: x.invoice.id, number: x.invoice.number, balance: KES(3000) }),
    ]);

    // No move-out inspection: no damage suggestions.
    await t.prisma.inspection.deleteMany({ where: { tenancyId: x.ty.id, kind: 'MOVE_OUT' } });
    expect((await get(owner, x.staff)).data.suggestions.damage).toEqual([]);
  });

  it('3. drafts and sends: amounts, frozen deposit, one SMS to the tenant, audited', async () => {
    const x = await setUp();
    const draft = (await put(owner, x.staff, { note: 'Thanks for staying', deductions: lines(x) }))
      .data.settlement;
    expect(draft).toMatchObject({
      status: 'DRAFT',
      held: KES(40000),
      deductionsTotal: KES(10000),
      refundDue: KES(30000),
      stillOwed: 0,
      sentAt: null,
    });
    expect(draft.deductions.map((d: any) => d.kind)).toEqual([
      'DAMAGE',
      'CLEANING',
      'UNPAID_INVOICE',
    ]);
    expect(draft.deductions[2].invoiceNumber).toBe(x.invoice.number);

    const sent = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    expect(sent.status).toBe('SENT_TO_TENANT');
    expect(sent.sentAt).toBeTruthy();
    const row = await t.prisma.depositSettlement.findFirstOrThrow();
    expect(row.depositHeldAtSend).toBe(4_000_000n);

    // The live deposit changing afterwards doesn't change what the tenant was shown.
    await t.prisma.tenancy.update({ where: { id: x.ty.id }, data: { depositHeld: 9_999_900n } });
    expect((await get(owner, x.staff)).data.settlement.refundDue).toBe(KES(30000));

    const sms = outbox.filter((m) => m.to === '+254711000871');
    expect(sms).toHaveLength(1);
    expect(sms[0]!.text).toBe(
      'Deposit Org: your deposit statement for unit D1 is ready. Refund due: KES 30,000. ' +
        'Open your KodiHQ portal to agree or raise a concern.',
    );
    expect(await t.prisma.auditLog.count({ where: { action: 'deposit_settlement.send' } })).toBe(1);
  });

  it('4. validates the lines (422 on the field)', async () => {
    const x = await setUp();
    const bad = async (deductions: object[], field: string) => {
      const res = await put(owner, x.staff, { deductions }, 422);
      expect(res.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field })]),
      );
    };
    // Another tenant's invoice in another organisation, and a paid (closed) one here.
    const elsewhere = await setUpOtherOrgInvoice();
    await bad(
      [{ kind: 'UNPAID_INVOICE', reason: 'x', amount: KES(10), invoiceId: elsewhere }],
      'deductions.0.invoiceId',
    );
    await bad(
      [{ kind: 'UNPAID_INVOICE', reason: 'x', amount: KES(3001), invoiceId: x.invoice.id }],
      'deductions.0.amount',
    );
    await bad(
      [
        { kind: 'UNPAID_INVOICE', reason: 'a', amount: KES(1000), invoiceId: x.invoice.id },
        { kind: 'UNPAID_INVOICE', reason: 'b', amount: KES(1000), invoiceId: x.invoice.id },
      ],
      'deductions.1.invoiceId',
    );
    const stray = await upload(owner); // uploaded, but not on the move-out inspection
    await bad(
      [{ kind: 'DAMAGE', reason: 'x', amount: KES(10), photoUploadId: stray.id }],
      'deductions.0.photoUploadId',
    );
    await bad([{ kind: 'CLEANING', reason: 'x', amount: 0 }], 'deductions.0.amount');
    await bad(
      Array.from({ length: 51 }, () => ({ kind: 'OTHER', reason: 'x', amount: KES(1) })),
      'deductions',
    );
    expect(await t.prisma.depositSettlement.count()).toBe(0);
  });

  async function setUpOtherOrgInvoice(): Promise<string> {
    const p = (await post(other, '/properties', { name: 'Elsewhere', code: 'ELS' })).data;
    const u = (await post(other, '/units', { propertyId: p.id, number: 'E1', rentAmount: KES(1) }))
      .data;
    const ty = (
      await post(other, '/tenancies', {
        unitId: u.id,
        tenant: { firstName: 'Eli', lastName: 'Else', phone: '0711000872' },
        startDate: TODAY,
        issueMoveInInvoice: false,
      })
    ).data;
    return (
      await post(other, '/invoices', {
        tenancyId: ty.id,
        lines: [{ description: 'Other', amount: KES(10) }],
      })
    ).data.id;
  }

  it('5. refuses to send a draft whose unpaid invoice was paid since', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash' })).data;
    await post(owner, '/payments', {
      tenantId: x.ty.tenant.id,
      channelId: cash.id,
      amount: KES(3000),
      receivedAt: TODAY,
      notifyTenant: false,
    });
    const res = await post(owner, `${x.staff}/send`, {}, 409);
    expect(res.error.code).toBe('DEPOSIT_SETTLEMENT_STALE');
    expect(res.error.message).toContain(x.invoice.number);
    expect((await get(owner, x.staff)).data.settlement.status).toBe('DRAFT');
  });

  it('6. the tenant never sees a draft; once sent they agree and staff are told', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    expect((await get(x.dee, x.portal)).data).toBeNull();

    const sent = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    const seen = (await get(x.dee, x.portal)).data;
    expect(seen).toMatchObject({ status: 'SENT_TO_TENANT', refundDue: KES(30000) });
    expect(seen.deductions[0]).toMatchObject({ kind: 'DAMAGE', photoUploadId: x.photo!.id });
    // The photo opens through the portal's inspection photo route.
    check(
      await t
        .http()
        .get(
          `/api/v1/tenant/accounts/${x.ty.tenant.id}/tenancies/${x.ty.id}/inspections/MOVE_OUT/photos/${x.photo!.id}`,
        )
        .set(auth(x.dee)),
      200,
    );

    const agreed = (await post(x.dee, `${x.portal}/agree`, { sentAt: sent.sentAt }, 200)).data;
    expect(agreed.status).toBe('AGREED');
    expect(agreed.respondedAt).toBeTruthy();
    expect(
      await t.prisma.userNotification.count({ where: { kind: 'DEPOSIT_SETTLEMENT_RESPONSE' } }),
    ).toBeGreaterThan(0);
    expect(await t.prisma.auditLog.count({ where: { action: 'deposit_settlement.agree' } })).toBe(
      1,
    );
  });

  it('7. the tenant disputes with a reason; a too-short reason is refused', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    const sent = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    const short = await post(
      x.dee,
      `${x.portal}/dispute`,
      { sentAt: sent.sentAt, reason: 'No' },
      422,
    );
    expect(short.error.details[0].field).toBe('reason');

    const reason = 'The tile was already cracked when I moved in.';
    const disputed = (
      await post(x.dee, `${x.portal}/dispute`, { sentAt: sent.sentAt, reason }, 200)
    ).data;
    expect(disputed).toMatchObject({ status: 'DISPUTED', disputeReason: reason });
    const told = await t.prisma.userNotification.findFirstOrThrow({
      where: { kind: 'DEPOSIT_SETTLEMENT_RESPONSE' },
    });
    expect(told.title).toContain('disputed');
    expect(told.body).toContain(reason);
  });

  it('8. an answer to an older version, or a second answer, is refused', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    const first = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    // Staff edit and resend: the tenant's open page now shows an old version.
    await put(owner, x.staff, { deductions: lines(x).slice(0, 2) });
    await new Promise((r) => setTimeout(r, 5));
    const second = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    expect(second.sentAt).not.toBe(first.sentAt);

    const stale = await post(x.dee, `${x.portal}/agree`, { sentAt: first.sentAt }, 409);
    expect(stale.error.code).toBe('DEPOSIT_SETTLEMENT_CHANGED');
    await post(x.dee, `${x.portal}/agree`, { sentAt: second.sentAt }, 200);
    const twice = await post(x.dee, `${x.portal}/agree`, { sentAt: second.sentAt }, 409);
    expect(twice.error.code).toBe('DEPOSIT_SETTLEMENT_NOT_OPEN');
  });

  it('9. editing an agreed statement takes it back to draft, hidden from the tenant', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    const sent = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    await post(x.dee, `${x.portal}/agree`, { sentAt: sent.sentAt }, 200);

    const edited = (await put(owner, x.staff, { deductions: lines(x).slice(1) })).data.settlement;
    expect(edited).toMatchObject({
      status: 'DRAFT',
      sentAt: null,
      respondedAt: null,
      disputeReason: null,
    });
    expect(await t.prisma.auditLog.count({ where: { action: 'deposit_settlement.reopen' } })).toBe(
      1,
    );
    expect((await get(x.dee, x.portal)).data).toBeNull();
  });

  it('10. an approved statement can no longer be edited', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    await t.prisma.depositSettlement.updateMany({ data: { status: 'APPROVED' } });
    const res = await put(owner, x.staff, { deductions: [] }, 409);
    expect(res.error.code).toBe('DEPOSIT_SETTLEMENT_LOCKED');
  });

  it('11. the one-step deposit settle waits while a statement is with the tenant', async () => {
    const x = await setUp();
    const settle = (status: number) =>
      post(owner, `/tenancies/${x.ty.id}/deposit/settle`, { refundAmount: KES(100) }, status);
    await put(owner, x.staff, { deductions: lines(x) });
    await settle(200); // a draft doesn't block it
    const sent = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    expect((await settle(409)).error.code).toBe('DEPOSIT_SETTLEMENT_OPEN');
    await post(
      x.dee,
      `${x.portal}/dispute`,
      {
        sentAt: sent.sentAt,
        reason: 'I do not agree with the cleaning fee.',
      },
      200,
    );
    expect((await settle(409)).error.code).toBe('DEPOSIT_SETTLEMENT_OPEN');
  });

  it('12. permissions, organisation and tenant scope, and active tenancies', async () => {
    const x = await setUp();
    const manager = await addMember(t, owner, {
      email: 'deposit-manager@example.invalid',
      role: 'MANAGER',
    });
    await get(manager, x.staff); // payments:view reads it
    await put(manager, x.staff, { deductions: [] }, 403);
    await put(owner, x.staff, { deductions: lines(x) });
    await post(manager, `${x.staff}/send`, {}, 403);

    await get(other, x.staff, 404);
    await put(other, x.staff, { deductions: [] }, 404);

    // Another tenant (with their own portal account) can't open Dee's statement.
    const p2 = (await post(owner, '/properties', { name: 'Second', code: 'SEC' })).data;
    const u2 = (
      await post(owner, '/units', { propertyId: p2.id, number: 'S1', rentAmount: KES(1) })
    ).data;
    const ty2 = (
      await post(owner, '/tenancies', {
        unitId: u2.id,
        tenant: { firstName: 'Sam', lastName: 'Second', phone: '0711000873' },
        startDate: TODAY,
        issueMoveInInvoice: false,
      })
    ).data;
    await post(owner, `/tenants/${ty2.tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone: '0711000873' }).expect(202);
    const r2 = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '0711000873', code: lastCode('+254711000873') })
      .expect(200);
    const sam: Session = {
      token: r2.body.data.accessToken,
      refreshCookie: null,
      body: r2.body.data,
    };
    await get(
      sam,
      `/tenant/accounts/${ty2.tenant.id}/tenancies/${x.ty.id}/deposit-settlement`,
      404,
    );

    // An active tenancy can't have a settlement.
    const active = await put(
      owner,
      `/tenancies/${ty2.id}/deposit-settlement`,
      { deductions: [] },
      409,
    );
    expect(active.error.code).toBe('TENANCY_ACTIVE');
  });

  it('13. a disputed statement shows on the dashboard and the tenancy filter', async () => {
    const x = await setUp();
    await put(owner, x.staff, { deductions: lines(x) });
    const sent = (await post(owner, `${x.staff}/send`, {}, 200)).data.settlement;
    await post(
      x.dee,
      `${x.portal}/dispute`,
      {
        sentAt: sent.sentAt,
        reason: 'The tile was already cracked when I moved in.',
      },
      200,
    );
    const actions = (await get(owner, '/reports/dashboard')).data.actions;
    expect(actions).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'DEPOSIT_DISPUTES', count: 1 })]),
    );
    const listed = (await get(owner, '/tenancies?depositDispute=true')).data;
    expect(listed.map((r: { id: string }) => r.id)).toEqual([x.ty.id]);
  });
});
