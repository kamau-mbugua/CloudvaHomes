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
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const TODAY = todayInNairobi();
const day = (offset: number) => formatDateOnly(addDays(parseDateOnly(TODAY), offset));
const KES = (n: number) => n * 100;

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status)
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};

describe('Deposit settlement approval & refund (phase 14, slice 2, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let other: Session;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const put = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner } = await onboardOrg(t, admin, {
      name: 'Approval Org',
      ownerEmail: 'approval@example.invalid',
      ownerPhone: '+254700000071',
    }));
    ({ owner: other } = await onboardOrg(t, admin, {
      name: 'Other Approval Org',
      ownerEmail: 'approval-other@example.invalid',
      ownerPhone: '+254700000072',
    }));
  });

  let seq = 0;
  async function setUp(
    opts: {
      depositHeld?: number;
      unpaidInvoice?: number;
      ended?: boolean;
      phone?: string;
    } = {},
  ) {
    seq += 1;
    const held = opts.depositHeld ?? KES(40000);
    const phone = opts.phone ?? `071100${String(seq).padStart(4, '0')}`;
    const e164 = `+254${phone.slice(1)}`;
    const p = (
      await post(owner, '/properties', { name: `Approval Court ${seq}`, code: `AP${seq}` }, 201)
    ).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'A1', rentAmount: KES(20000) }, 201)
    ).data;
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Dee', lastName: 'Tenant', phone },
          startDate: day(-60),
          depositHeld: held,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {});
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    const dee: Session = {
      token: res.body.data.accessToken,
      refreshCookie: null,
      body: res.body.data,
    };

    let invoice: { id: string; number: string } | null = null;
    if ((opts.unpaidInvoice ?? KES(3000)) > 0) {
      invoice = (
        await post(
          owner,
          '/invoices',
          {
            tenancyId: ty.id,
            lines: [{ description: 'Water arrears', amount: opts.unpaidInvoice ?? KES(3000) }],
          },
          201,
        )
      ).data;
    }

    if (opts.ended ?? true) {
      await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: TODAY });
    } else {
      await post(owner, `/tenancies/${ty.id}/notice`, { endDate: day(14) });
    }
    outbox.length = 0;

    return {
      p,
      u,
      ty,
      dee,
      e164,
      invoice,
      staff: `/tenancies/${ty.id}/deposit-settlement`,
      portal: `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement`,
    };
  }

  async function draftSendAndAgree(x: Awaited<ReturnType<typeof setUp>>, deductions: object[]) {
    await put(owner, x.staff, { deductions });
    const sent = (await post(owner, `${x.staff}/send`, {})).data.settlement;
    await post(x.dee, `${x.portal}/agree`, { sentAt: sent.sentAt });
    return (await get(owner, x.staff)).data.settlement;
  }

  it('2 & 4. agreed statement on ended tenancy: invoices charges, allocates unpaid first then charges, books APPLIED, then records REFUNDED', async () => {
    const x = await setUp();
    const agreed = await draftSendAndAgree(x, [
      { kind: 'DAMAGE', reason: 'Replace cracked tile', amount: KES(5000) },
      { kind: 'CLEANING', reason: 'End-of-tenancy cleaning', amount: KES(2000) },
      {
        kind: 'UNPAID_INVOICE',
        reason: 'Water arrears',
        amount: KES(3000),
        invoiceId: x.invoice!.id,
      },
    ]);
    outbox.length = 0;

    const approvedEnv = (await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt }))
      .data;
    const approved = approvedEnv.settlement;
    expect(approved).toMatchObject({
      status: 'APPROVED',
      held: KES(40000),
      deductionsTotal: KES(10000),
      refundDue: KES(30000),
      refundAmount: KES(30000),
      stillOwed: 0,
      approvedById: owner.body.user.id,
    });
    expect(approved.chargesInvoiceId).toBeTruthy();
    expect(approved.appliedPaymentId).toBeTruthy();
    expect(approvedEnv.depositHeld).toBe(KES(30000));

    // One ADHOC invoice of 7,000 with two CHARGE lines, now PAID.
    const chargesInv = await t.prisma.invoice.findUniqueOrThrow({
      where: { id: approved.chargesInvoiceId },
      include: { lines: { orderBy: { position: 'asc' } } },
    });
    expect(chargesInv.kind).toBe('ADHOC');
    expect(chargesInv.total).toBe(700_000n);
    expect(chargesInv.amountPaid).toBe(700_000n);
    expect(chargesInv.status).toBe('PAID');
    expect(chargesInv.lines.map((l) => [l.kind, l.description, l.amount])).toEqual([
      ['CHARGE', 'Replace cracked tile', 500_000n],
      ['CHARGE', 'End-of-tenancy cleaning', 200_000n],
    ]);

    // Named unpaid invoice is also PAID.
    const waterInv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: x.invoice!.id } });
    expect([waterInv.amountPaid, waterInv.status]).toEqual([300_000n, 'PAID']);

    // One DEPOSIT payment of 10,000, allocated 3,000 to unpaid invoice first, then 7,000 to charges.
    const payment = await t.prisma.payment.findUniqueOrThrow({
      where: { id: approved.appliedPaymentId },
      include: { allocations: { orderBy: { createdAt: 'asc' } } },
    });
    expect([payment.method, payment.amount, payment.unallocated]).toEqual([
      'DEPOSIT',
      1_000_000n,
      0n,
    ]);
    expect(payment.allocations.map((a) => [a.invoiceId, a.amount])).toEqual([
      [x.invoice!.id, 300_000n],
      [chargesInv.id, 700_000n],
    ]);

    // APPLIED deposit entry of -10,000 linked to the DEPOSIT payment.
    const appliedEntry = await t.prisma.depositTransaction.findFirstOrThrow({
      where: { tenancyId: x.ty.id, kind: 'APPLIED' },
    });
    expect([appliedEntry.amount, appliedEntry.paymentId]).toEqual([-1_000_000n, payment.id]);

    // Tenant gets one deposit_settlement SMS saying "Refund due: KES 30,000" (plus receipt SMS).
    const settlementSms = outbox.filter(
      (m) => m.to === x.e164 && m.text.includes('deposit settlement'),
    );
    expect(settlementSms).toHaveLength(1);
    expect(settlementSms[0]!.text).toBe(
      'Approval Org: your deposit settlement for unit A1 is approved. Refund due: KES 30,000.',
    );

    // Audited.
    const approveAudit = await t.prisma.auditLog.findFirstOrThrow({
      where: { action: 'deposit_settlement.approve', entityId: x.ty.id },
    });
    expect(approveAudit.after).toMatchObject({
      status: 'APPROVED',
      applied: '1000000',
      refundAmount: '3000000',
      chargesInvoiceId: chargesInv.id,
      appliedPaymentId: payment.id,
      withoutAgreement: false,
    });

    // 4. Record the refund.
    outbox.length = 0;
    const paidEnv = (
      await post(owner, `${x.staff}/refund`, {
        method: 'MPESA',
        reference: 'QWE998877',
        paidOn: TODAY,
      })
    ).data;
    expect(paidEnv.depositHeld).toBe(0);
    expect(paidEnv.settlement).toMatchObject({
      status: 'PAID',
      refundDue: KES(30000),
      refundMethod: 'MPESA',
      refundReference: 'QWE998877',
      refundPaidById: owner.body.user.id,
    });
    expect(paidEnv.settlement.refundPaidAt).toBeTruthy();

    const refundedEntry = await t.prisma.depositTransaction.findFirstOrThrow({
      where: { tenancyId: x.ty.id, kind: 'REFUNDED' },
    });
    expect([refundedEntry.amount, refundedEntry.reference]).toEqual([-3_000_000n, 'QWE998877']);

    const refundSms = outbox.filter((m) => m.to === x.e164);
    expect(refundSms).toHaveLength(1);
    expect(refundSms[0]!.text).toBe(
      'Approval Org: your deposit refund of KES 30,000 was paid (M-Pesa QWE998877). Your move-out statement is in your KodiHQ portal.',
    );

    // Tenant view includes refundPaidAt and refundReference, NOT refundPaidById.
    const tenantView = (await get(x.dee, x.portal)).data;
    expect(tenantView.status).toBe('PAID');
    expect(tenantView.refundReference).toBe('QWE998877');
    expect(tenantView.refundPaidAt).toBeTruthy();
    expect(tenantView.refundPaidById).toBeUndefined();

    // Recording the refund a second time -> 409 DEPOSIT_SETTLEMENT_NOT_APPROVED.
    const again = await post(
      owner,
      `${x.staff}/refund`,
      { method: 'MPESA', reference: 'QWE998878', paidOn: TODAY },
      409,
    );
    expect(again.error.code).toBe('DEPOSIT_SETTLEMENT_NOT_APPROVED');
  });

  it('3. deductions above the deposit: applies what is held, leaves charges PARTIALLY_PAID, goes straight to PAID', async () => {
    const x = await setUp({ depositHeld: KES(2000), unpaidInvoice: 0 });
    const agreed = await draftSendAndAgree(x, [
      { kind: 'DAMAGE', reason: 'Broken window', amount: KES(5000) },
    ]);
    outbox.length = 0;

    const res = (await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt })).data;
    expect(res.depositHeld).toBe(0);
    expect(res.settlement).toMatchObject({
      status: 'PAID',
      held: KES(2000),
      deductionsTotal: KES(5000),
      refundDue: 0,
      refundAmount: 0,
      stillOwed: KES(3000),
    });
    expect(res.settlement.refundPaidAt).toBeTruthy();

    const chargesInv = await t.prisma.invoice.findUniqueOrThrow({
      where: { id: res.settlement.chargesInvoiceId },
    });
    expect([chargesInv.total, chargesInv.amountPaid, chargesInv.status]).toEqual([
      500_000n,
      200_000n,
      'PARTIALLY_PAID',
    ]);

    const settlementSms = outbox.filter(
      (m) => m.to === x.e164 && m.text.includes('deposit settlement'),
    );
    expect(settlementSms).toHaveLength(1);
    expect(settlementSms[0]!.text).toBe(
      'Approval Org: your deposit settlement for unit A1 is approved. Amount still owed: KES 3,000.',
    );
  });

  it('credit and deductions above the deposit: the views show the same still-owed figure as the SMS', async () => {
    const x = await setUp({ depositHeld: KES(2000), unpaidInvoice: 0 });
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201)).data;
    await post(
      owner,
      '/payments',
      { tenantId: x.ty.tenant.id, channelId: cash.id, amount: KES(1000), receivedAt: TODAY },
      201,
    );
    const agreed = await draftSendAndAgree(x, [
      { kind: 'DAMAGE', reason: 'Broken window', amount: KES(5000) },
    ]);
    outbox.length = 0;

    // Credit pays 1,000 of the 5,000 charges, the deposit 2,000: KES 2,000 is still owed.
    const env = (await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt })).data;
    expect(env.settlement).toMatchObject({ status: 'PAID', refundAmount: 0, stillOwed: KES(2000) });
    expect((await get(owner, x.staff)).data.settlement.stillOwed).toBe(KES(2000));
    expect((await get(x.dee, x.portal)).data.stillOwed).toBe(KES(2000));
    const charges = await t.prisma.invoice.findUniqueOrThrow({
      where: { id: env.settlement.chargesInvoiceId },
    });
    expect(charges.total - charges.amountPaid - charges.creditedAmount).toBe(200_000n);
    const sms = outbox.filter((m) => m.to === x.e164 && m.text.includes('deposit settlement'));
    expect(sms[0]!.text).toContain('Amount still owed: KES 2,000.');
  });

  it('tenant credit of KES 1,000 on approval: credit is used, deposit applied is 1,000 less, refundAmount is 1,000 more, and /refund zeroes depositHeld', async () => {
    const x = await setUp({ depositHeld: KES(40000), unpaidInvoice: 0 });
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201)).data;
    // Record KES 1,000 unallocated credit on the tenant's account.
    await post(
      owner,
      '/payments',
      {
        tenantId: x.ty.tenant.id,
        channelId: cash.id,
        amount: KES(1000),
        receivedAt: TODAY,
      },
      201,
    );
    const agreed = await draftSendAndAgree(x, [
      { kind: 'DAMAGE', reason: 'Repaint bedroom wall', amount: KES(5000) },
    ]);
    outbox.length = 0;

    const approvedEnv = (await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt }))
      .data;
    // Credit paid 1,000 of the 5,000 charges invoice -> deposit applied is 4,000, refundAmount is 36,000.
    expect(approvedEnv.depositHeld).toBe(KES(36000));
    expect(approvedEnv.settlement).toMatchObject({
      status: 'APPROVED',
      held: KES(40000),
      deductionsTotal: KES(5000),
      refundAmount: KES(36000),
      refundDue: KES(36000),
      stillOwed: 0,
    });

    const depositPayment = await t.prisma.payment.findUniqueOrThrow({
      where: { id: approvedEnv.settlement.appliedPaymentId },
    });
    expect(depositPayment.amount).toBe(400_000n);
    const tenantAfterApprove = await t.prisma.tenant.findUniqueOrThrow({
      where: { id: x.ty.tenant.id },
    });
    expect(tenantAfterApprove.creditBalance).toBe(0n);

    const sms = outbox.filter((m) => m.to === x.e164 && m.text.includes('deposit settlement'));
    expect(sms[0]!.text).toContain('Refund due: KES 36,000.');
    expect((await get(x.dee, x.portal)).data.refundDue).toBe(KES(36000));

    // /refund books KES 36,000 and leaves depositHeld at 0.
    const paidEnv = (
      await post(owner, `${x.staff}/refund`, {
        method: 'BANK',
        reference: 'TRF-36000',
        paidOn: TODAY,
      })
    ).data;
    expect(paidEnv.depositHeld).toBe(0);
    const refunded = await t.prisma.depositTransaction.findFirstOrThrow({
      where: { tenancyId: x.ty.id, kind: 'REFUNDED' },
    });
    expect(refunded.amount).toBe(-3_600_000n);
  });

  it('5 & 6. organisation second-approver setting requires step-up, blocks same approver with 403 SAME_APPROVER, allows accountant', async () => {
    // 6. Changing depositRefundSecondApprover without step-up -> 403 STEP_UP_REQUIRED; with it -> saved.
    const denied = await patch(owner, '/organization', { depositRefundSecondApprover: true }, 403);
    expect(denied.error.code).toBe('STEP_UP_REQUIRED');

    const up = await stepUp(t, owner, '+254700000071');
    const saved = (
      await patch(owner, '/organization', { depositRefundSecondApprover: true }, 200, {
        'X-Step-Up': up,
      })
    ).data;
    expect(saved.depositRefundSecondApprover).toBe(true);

    // 5a. With setting on: owner approves, owner tries to refund -> 403 SAME_APPROVER; accountant succeeds.
    const x = await setUp();
    const agreed = await draftSendAndAgree(x, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(2000) },
    ]);
    await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt });

    const same = await post(
      owner,
      `${x.staff}/refund`,
      { method: 'CASH', reference: 'CSH-1', paidOn: TODAY },
      403,
    );
    expect(same.error.code).toBe('SAME_APPROVER');

    const accountant = await addMember(t, owner, {
      email: 'acc@example.invalid',
      role: 'ACCOUNTANT',
    });
    const paid = (
      await post(accountant, `${x.staff}/refund`, {
        method: 'CASH',
        reference: 'CSH-1',
        paidOn: TODAY,
      })
    ).data;
    expect(paid.settlement.status).toBe('PAID');
    expect(paid.settlement.refundPaidById).toBe(accountant.userId);

    // 5b. With setting off: approver can record the refund directly.
    const up2 = await stepUp(t, owner, '+254700000071');
    await patch(owner, '/organization', { depositRefundSecondApprover: false }, 200, {
      'X-Step-Up': up2,
    });
    const y = await setUp({ phone: '0711000972' });
    const agreedY = await draftSendAndAgree(y, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(1000) },
    ]);
    await post(owner, `${y.staff}/approve`, { updatedAt: agreedY.updatedAt });
    const paidByOwner = (
      await post(owner, `${y.staff}/refund`, {
        method: 'MPESA',
        reference: 'MP-77',
        paidOn: TODAY,
      })
    ).data;
    expect(paidByOwner.settlement.status).toBe('PAID');
  });

  it('7. preconditions: NOTICE -> TENANCY_NOT_ENDED, DRAFT -> DEPOSIT_SETTLEMENT_NOT_SENT, stale updatedAt -> DEPOSIT_SETTLEMENT_CHANGED, twice -> DEPOSIT_SETTLEMENT_LOCKED', async () => {
    const onNotice = await setUp({ ended: false });
    const agreedNotice = await draftSendAndAgree(onNotice, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(1000) },
    ]);
    expect(
      (await post(owner, `${onNotice.staff}/approve`, { updatedAt: agreedNotice.updatedAt }, 409))
        .error.code,
    ).toBe('TENANCY_NOT_ENDED');

    const x = await setUp({ phone: '0711000973' });
    const draft = (
      await put(owner, x.staff, {
        deductions: [{ kind: 'CLEANING', reason: 'Cleaning', amount: KES(1000) }],
      })
    ).data.settlement;
    expect(
      (await post(owner, `${x.staff}/approve`, { updatedAt: draft.updatedAt }, 409)).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_NOT_SENT');

    const sent = (await post(owner, `${x.staff}/send`, {})).data.settlement;
    await post(x.dee, `${x.portal}/agree`, { sentAt: sent.sentAt });
    // Old updatedAt (from draft before send/agree) -> DEPOSIT_SETTLEMENT_CHANGED.
    expect(
      (await post(owner, `${x.staff}/approve`, { updatedAt: draft.updatedAt }, 409)).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_CHANGED');

    const current = (await get(owner, x.staff)).data.settlement;
    await post(owner, `${x.staff}/approve`, { updatedAt: current.updatedAt });
    expect(
      (await post(owner, `${x.staff}/approve`, { updatedAt: current.updatedAt }, 409)).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_LOCKED');
  });

  it('8. approve without agreement: DISPUTED without note -> 422 resolutionNote; with note -> APPROVED, stored, staff notified, audited', async () => {
    const x = await setUp();
    await put(owner, x.staff, {
      deductions: [{ kind: 'DAMAGE', reason: 'Wall repair', amount: KES(4000) }],
    });
    const sent = (await post(owner, `${x.staff}/send`, {})).data.settlement;
    await post(x.dee, `${x.portal}/dispute`, {
      sentAt: sent.sentAt,
      reason: 'That mark was already there when I moved in.',
    });
    const disputed = (await get(owner, x.staff)).data.settlement;

    const missing = await post(owner, `${x.staff}/approve`, { updatedAt: disputed.updatedAt }, 422);
    expect(missing.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'resolutionNote' })]),
    );

    const note = 'Reviewed signed move-in photos with tenant; wall was clean at move-in.';
    const approved = (
      await post(owner, `${x.staff}/approve`, {
        updatedAt: disputed.updatedAt,
        resolutionNote: note,
      })
    ).data.settlement;
    expect(approved.status).toBe('APPROVED');
    expect(approved.resolutionNote).toBe(note);

    const staffNotices = await t.prisma.userNotification.findMany({
      where: { orgId: owner.body.activeOrganization!.id, kind: 'DEPOSIT_SETTLEMENT_APPROVED' },
    });
    expect(staffNotices.length).toBeGreaterThanOrEqual(1);
    expect(staffNotices[0]!.body).toContain(note);

    const audit = await t.prisma.auditLog.findFirstOrThrow({
      where: { action: 'deposit_settlement.approve', entityId: x.ty.id },
    });
    expect(audit.after).toMatchObject({ withoutAgreement: true, resolutionNote: note });
  });

  it('9. stale re-checks: paid unpaid invoice or changed depositHeld -> 409 DEPOSIT_SETTLEMENT_STALE with nothing booked', async () => {
    // 9a. Unpaid invoice paid after agreeing.
    const x = await setUp();
    const agreed = await draftSendAndAgree(x, [
      { kind: 'DAMAGE', reason: 'Tile', amount: KES(2000) },
      {
        kind: 'UNPAID_INVOICE',
        reason: 'Water',
        amount: KES(3000),
        invoiceId: x.invoice!.id,
      },
    ]);
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201)).data;
    await post(
      owner,
      '/payments',
      {
        tenantId: x.ty.tenant.id,
        channelId: cash.id,
        amount: KES(3000),
        receivedAt: TODAY,
      },
      201,
    );

    const invoicesBefore = await t.prisma.invoice.count({ where: { tenancyId: x.ty.id } });
    const paymentsBefore = await t.prisma.payment.count({ where: { tenantId: x.ty.tenant.id } });
    const entriesBefore = await t.prisma.depositTransaction.count({
      where: { tenancyId: x.ty.id },
    });

    const staleInv = await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt }, 409);
    expect(staleInv.error.code).toBe('DEPOSIT_SETTLEMENT_STALE');
    expect(await t.prisma.invoice.count({ where: { tenancyId: x.ty.id } })).toBe(invoicesBefore);
    expect(await t.prisma.payment.count({ where: { tenantId: x.ty.tenant.id } })).toBe(
      paymentsBefore,
    );
    expect(await t.prisma.depositTransaction.count({ where: { tenancyId: x.ty.id } })).toBe(
      entriesBefore,
    );

    // 9b. depositHeld changed since sending.
    const y = await setUp({ phone: '0711000974', unpaidInvoice: 0 });
    const agreedY = await draftSendAndAgree(y, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(1500) },
    ]);
    await t.prisma.tenancy.update({ where: { id: y.ty.id }, data: { depositHeld: 3_500_000n } });
    const staleHeld = await post(
      owner,
      `${y.staff}/approve`,
      { updatedAt: agreedY.updatedAt },
      409,
    );
    expect(staleHeld.error.code).toBe('DEPOSIT_SETTLEMENT_STALE');
  });

  it('10. agency: approval and refund write landlord-ledger entries through the existing hooks', async () => {
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Approval Agency',
      kind: 'AGENCY',
      ownerEmail: 'agency-approve@example.invalid',
      ownerPhone: '+254700000075',
    });
    const lucy = (
      await post(
        agency,
        '/landlords',
        {
          name: 'Lucy Landlord',
          kind: 'INDIVIDUAL',
          phone: '0700000575',
          email: 'lucy-approve@example.invalid',
        },
        201,
      )
    ).data;
    const prop = (
      await post(
        agency,
        '/properties',
        { name: 'Lucy Towers', code: 'LCT', landlordId: lucy.id },
        201,
      )
    ).data;
    await post(
      agency,
      '/agreements',
      {
        landlordId: lucy.id,
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        startDate: day(-90),
      },
      201,
    );
    const unit = (
      await post(
        agency,
        '/units',
        { propertyId: prop.id, number: 'L1', rentAmount: KES(20000) },
        201,
      )
    ).data;
    await post(
      agency,
      '/move-in-charges',
      { propertyId: prop.id, name: 'Deposit', kind: 'DEPOSIT', rentMonths: 1 },
      201,
    );
    const ty = (
      await post(
        agency,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'Tom', lastName: 'AgencyTenant', phone: '0711000975' },
          startDate: day(-60),
        },
        201,
      )
    ).data;
    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201))
      .data;
    // Pay the KES 20,000 move-in deposit -> landlord DEPOSIT_HELD = 20,000.
    await post(
      agency,
      '/payments',
      { tenantId: ty.tenant.id, channelId: cash.id, amount: KES(20000), receivedAt: TODAY },
      201,
    );
    await post(agency, `/tenancies/${ty.id}/move-out`, { endDate: TODAY });

    await post(agency, `/tenants/${ty.tenant.id}/portal-access`, {});
    await t.http().post('/api/v1/auth/otp/request').send({ phone: '0711000975' }).expect(202);
    const otpRes = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '0711000975', code: lastCode('+254711000975') })
      .expect(200);
    const tom: Session = {
      token: otpRes.body.data.accessToken,
      refreshCookie: null,
      body: otpRes.body.data,
    };

    const staffPath = `/tenancies/${ty.id}/deposit-settlement`;
    const portalPath = `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement`;
    await put(agency, staffPath, {
      deductions: [{ kind: 'DAMAGE', reason: 'Door lock replacement', amount: KES(5000) }],
    });
    const sent = (await post(agency, `${staffPath}/send`, {})).data.settlement;
    await post(tom, `${portalPath}/agree`, { sentAt: sent.sentAt });
    const agreed = (await get(agency, staffPath)).data.settlement;

    await post(agency, `${staffPath}/approve`, { updatedAt: agreed.updatedAt });

    const afterApproveEntries = await t.prisma.landlordLedgerEntry.findMany({
      where: { landlordId: lucy.id },
      orderBy: { createdAt: 'asc' },
    });
    //RECEIVED +20,000 DEPOSIT_HELD, COLLECTION +5,000 PAYABLE on charges invoice, APPLIED -5,000 DEPOSIT_HELD.
    expect(
      afterApproveEntries.some(
        (e) => e.bucket === 'PAYABLE' && e.kind === 'COLLECTION' && e.amount === 500_000n,
      ),
    ).toBe(true);
    expect(
      afterApproveEntries.some(
        (e) => e.bucket === 'DEPOSIT_HELD' && e.kind === 'DEPOSIT' && e.amount === -500_000n,
      ),
    ).toBe(true);

    // Refund the remaining KES 15,000 -> writes REFUNDED -15,000 on DEPOSIT_HELD; landlord depositHeld = 0.
    await post(agency, `${staffPath}/refund`, {
      method: 'BANK',
      reference: 'BNK-15K',
      paidOn: TODAY,
    });
    const account = (await get(agency, `/landlords/${lucy.id}/account`)).data;
    expect(account.balances.depositHeld).toBe(0);
    const refundEntry = await t.prisma.landlordLedgerEntry.findFirst({
      where: { landlordId: lucy.id, bucket: 'DEPOSIT_HELD', amount: -1_500_000n },
    });
    expect(refundEntry).toBeTruthy();
  });

  it('11. one-step deposit/settle returns 409 DEPOSIT_SETTLEMENT_OPEN while APPROVED, and works after PAID', async () => {
    const x = await setUp({ depositHeld: KES(10000), unpaidInvoice: 0 });
    const agreed = await draftSendAndAgree(x, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(4000) },
    ]);
    await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt });

    // Blocked while APPROVED so the refund cannot be paid twice.
    const blocked = await post(
      owner,
      `/tenancies/${x.ty.id}/deposit/settle`,
      { refundAmount: KES(6000), refundReference: 'DUP-1' },
      409,
    );
    expect(blocked.error.code).toBe('DEPOSIT_SETTLEMENT_OPEN');

    // Record the refund -> status is PAID.
    await post(owner, `${x.staff}/refund`, {
      method: 'CASH',
      reference: 'OK-1',
      paidOn: TODAY,
    });
    // After PAID (e.g. if a reversed payment restored some deposit), one-step settle is no longer blocked by DEPOSIT_SETTLEMENT_OPEN.
    await t.prisma.tenancy.update({ where: { id: x.ty.id }, data: { depositHeld: 100_000n } });
    await post(owner, `/tenancies/${x.ty.id}/deposit/settle`, {
      refundAmount: KES(1000),
      refundReference: 'REST-1',
    });
  });

  it('12. dashboard shows DEPOSIT_SETTLEMENTS_TO_APPROVE 1 for an agreed statement on an ended tenancy, and depositToApprove=true lists it', async () => {
    const x = await setUp();
    await draftSendAndAgree(x, [{ kind: 'CLEANING', reason: 'Cleaning', amount: KES(2000) }]);

    const dash = (await get(owner, '/reports/dashboard')).data;
    expect(dash.actions).toEqual(
      expect.arrayContaining([{ kind: 'DEPOSIT_SETTLEMENTS_TO_APPROVE', count: 1 }]),
    );

    const filtered = await get(owner, '/tenancies?depositToApprove=true');
    expect(filtered.data.map((r: { id: string }) => r.id)).toEqual([x.ty.id]);
  });

  it('13. permissions and cross-org isolation: payments:view only -> 403 on approve and refund; another org -> 404', async () => {
    const x = await setUp();
    const agreed = await draftSendAndAgree(x, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(2000) },
    ]);

    // Custom role with payments:view + tenancies:view, without payments:refund.
    const viewOnlyRole = (
      await post(
        owner,
        '/roles',
        {
          name: 'Viewer',
          permissions: ['tenancies:view', 'payments:view'],
        },
        201,
      )
    ).data;
    const invRes = await post(
      owner,
      '/users/invitations',
      {
        firstName: 'Vera',
        lastName: 'Viewer',
        email: 'viewer@example.invalid',
        roleId: viewOnlyRole.id,
      },
      201,
    );
    expect(invRes.data.userId).toBeTruthy();
    const { lastInviteToken } = await import('./helpers.js');
    const acceptRes = await t
      .http()
      .post('/api/v1/auth/invitations/accept')
      .send({ token: lastInviteToken('viewer@example.invalid'), password: 'Password123!' })
      .expect(200);
    const viewer: Session = {
      token: acceptRes.body.data.accessToken,
      refreshCookie: null,
      body: acceptRes.body.data,
    };

    await post(viewer, `${x.staff}/approve`, { updatedAt: agreed.updatedAt }, 403);
    await post(other, `${x.staff}/approve`, { updatedAt: agreed.updatedAt }, 404);

    await post(owner, `${x.staff}/approve`, { updatedAt: agreed.updatedAt });
    await post(viewer, `${x.staff}/refund`, { method: 'CASH', reference: 'X', paidOn: TODAY }, 403);
    await post(other, `${x.staff}/refund`, { method: 'CASH', reference: 'X', paidOn: TODAY }, 404);
  });
});
