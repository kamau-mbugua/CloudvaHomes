import { inflateSync } from 'node:zlib';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { AppError } from '../src/common/errors/app-error.js';
import { addDays, periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import {
  DarajaClient,
  type B2cAccepted,
  type B2cRequest,
  type StkQueryResult,
} from '../src/modules/mpesa/daraja.client.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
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
const PERIOD = periodOf(TODAY);
const day = (offset: number) => formatDateOnly(addDays(parseDateOnly(TODAY), offset));
const KES = (major: number) => major * 100;

class FakeDaraja extends DarajaClient {
  b2cCalls: B2cRequest[] = [];
  b2cError: Error | null = null;
  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'C' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: '' });
  }
  registerC2b() {
    return Promise.resolve();
  }
  override b2c(_t: unknown, r: B2cRequest): Promise<B2cAccepted> {
    if (this.b2cError) return Promise.reject(this.b2cError);
    this.b2cCalls.push(r);
    const n = this.b2cCalls.length;
    return Promise.resolve({ conversationId: `AG_${n}`, originatorConversationId: `OC_${n}` });
  }
}

/** Decompresses PDFKit FlateDecode content streams to inspect rendered text. */
function extractPdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const texts: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw)) !== null) {
    try {
      const inflated = inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1');
      // PDFKit emits either literal strings `(Hello)` or hex strings `<48656c6c6f>` in TJ/Tj.
      for (const tok of inflated.matchAll(/\(([^)\\]*(?:\\.[^)\\]*)*)\)|<([0-9a-fA-F]+)>/g)) {
        if (tok[1] !== undefined) {
          texts.push(tok[1].replace(/\\([()\\])/g, '$1'));
        } else if (tok[2] && tok[2].length % 2 === 0) {
          texts.push(Buffer.from(tok[2], 'hex').toString('latin1'));
        }
      }
    } catch {
      // Non-flate stream (if any) — ignore.
    }
  }
  return texts.join('');
}

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status)
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};

describe('Deposit refund by M-Pesa B2C & move-out statement PDF (phase 14, slice 3, e2e)', () => {
  let t: TestApp;
  let fake: FakeDaraja;
  let admin: Session;
  let owner: Session;
  let ownerUp: string;
  let other: Session;
  let seq = 0;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const put = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().put(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const patch = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const getPdf = async (s: Session, path: string, status = 200) => {
    const res = await t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(s))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    if (res.status !== status) {
      throw new Error(`expected PDF ${status}, got ${res.status}`);
    }
    return { buffer: res.body as Buffer, contentType: res.headers['content-type'] };
  };

  beforeAll(async () => {
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    fake = new FakeDaraja();
    t = await createTestApp([], (b) => b.overrideProvider(DarajaClient).useValue(fake));
  });
  afterAll(async () => {
    delete process.env.MPESA_CALLBACK_IPS;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    fake.b2cCalls = [];
    fake.b2cError = null;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner } = await onboardOrg(t, admin, {
      name: 'Refund Payout Org',
      ownerEmail: 'refund-owner@example.invalid',
      ownerPhone: '+254700000081',
    }));
    ownerUp = await stepUp(t, owner, '+254700000081');
    ({ owner: other } = await onboardOrg(t, admin, {
      name: 'Other Refund Org',
      ownerEmail: 'refund-other@example.invalid',
      ownerPhone: '+254700000082',
    }));
  });

  async function setUpB2c(s: Session = owner, step = ownerUp) {
    const a = (
      await put(
        s,
        '/payout-accounts/b2c',
        {
          name: 'Refund B2C',
          shortcode: '600911',
          environment: 'SANDBOX',
          initiatorName: 'apiop',
          consumerKey: 'b2c-consumer-key',
          consumerSecret: 'b2c-consumer-secret',
          securityCredential: 'c2VjdXJpdHktY3JlZGVudGlhbC1zYW1wbGU=',
        },
        200,
        { 'X-Step-Up': step },
      )
    ).data;
    return a as { id: string; callbackUrls: { result: string; timeout: string } };
  }

  const postB2cResult = (
    url: string,
    opts: {
      n: number;
      code?: number;
      amountKes?: number;
      receipt?: string;
      desc?: string;
    },
  ) => {
    const code = opts.code ?? 0;
    const receipt = opts.receipt ?? `SJR${opts.n}XK2L9P`;
    return t
      .http()
      .post(new URL(url).pathname)
      .send({
        Result: {
          ResultType: 0,
          ResultCode: code,
          ResultDesc:
            opts.desc ??
            (code === 0
              ? 'The service request is processed successfully.'
              : 'The balance is insufficient for the transaction.'),
          OriginatorConversationID: `OC_${opts.n}`,
          ConversationID: `AG_${opts.n}`,
          TransactionID: code === 0 ? receipt : '',
          ...(code === 0
            ? {
                ResultParameters: {
                  ResultParameter: [
                    ...(opts.amountKes !== undefined
                      ? [{ Key: 'TransactionAmount', Value: opts.amountKes }]
                      : []),
                    { Key: 'TransactionReceipt', Value: receipt },
                  ],
                },
              }
            : {}),
        },
      });
  };

  async function setUpTenancy(
    opts: {
      orgOwner?: Session;
      landlordId?: string;
      depositHeld?: number;
      deductionAmount?: number;
      phone?: string;
      noticeBy?: 'NONE' | 'STAFF' | 'TENANT';
      forwardingPhone?: string;
      approve?: boolean;
    } = {},
  ) {
    seq += 1;
    const s = opts.orgOwner ?? owner;
    const held = opts.depositHeld ?? KES(40000);
    const deductionAmount = opts.deductionAmount ?? KES(10000);
    const phone = opts.phone ?? `071200${String(seq).padStart(4, '0')}`;
    const e164 = `+254${phone.slice(1)}`;

    const p = (
      await post(
        s,
        '/properties',
        {
          name: `Payout Court ${seq}`,
          code: `PC${seq}`,
          ...(opts.landlordId ? { landlordId: opts.landlordId } : {}),
        },
        201,
      )
    ).data;
    const u = (
      await post(s, '/units', { propertyId: p.id, number: `U${seq}`, rentAmount: KES(20000) }, 201)
    ).data;
    const ty = (
      await post(
        s,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Nia', lastName: 'Tenant', phone },
          startDate: day(-60),
          depositHeld: held,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(s, `/tenants/${ty.tenant.id}/portal-access`, {});
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const otp = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    const nia: Session = {
      token: otp.body.data.accessToken,
      refreshCookie: null,
      body: otp.body.data,
    };

    if (opts.noticeBy === 'TENANT') {
      await post(nia, `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice`, {
        moveOutDate: day(10),
        ...(opts.forwardingPhone ? { forwardingPhone: opts.forwardingPhone } : {}),
      });
    } else if (opts.noticeBy === 'STAFF') {
      await post(s, `/tenancies/${ty.id}/notice`, { endDate: day(10) });
      if (opts.forwardingPhone) {
        const normalized = `+254${opts.forwardingPhone.replace(/^0/, '')}`;
        await t.prisma.tenancy.update({
          where: { id: ty.id },
          data: { forwardingPhone: normalized, noticeSource: 'STAFF' },
        });
      }
    }
    await post(s, `/tenancies/${ty.id}/move-out`, { endDate: TODAY });

    const staff = `/tenancies/${ty.id}/deposit-settlement`;
    const portal = `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement`;

    await put(s, staff, {
      note: 'Thank you for keeping the unit tidy.',
      deductions:
        deductionAmount > 0
          ? [{ kind: 'DAMAGE', reason: 'Kitchen repaint', amount: deductionAmount }]
          : [],
    });
    const sent = (await post(s, `${staff}/send`, {})).data.settlement;
    await post(nia, `${portal}/agree`, { sentAt: sent.sentAt });
    let current = (await get(s, staff)).data.settlement;
    if (opts.approve ?? true) {
      current = (await post(s, `${staff}/approve`, { updatedAt: current.updatedAt })).data
        .settlement;
    }
    outbox.length = 0;

    return { p, u, ty, nia, e164, staff, portal, settlement: current };
  }

  it('1 & 4. happy path via real B2C callback route + retried callback idempotency', async () => {
    const account = await setUpB2c();
    const x = await setUpTenancy(); // held 40,000, damage 10,000 -> refundAmount 30,000
    const accountant = await addMember(t, owner, {
      email: 'acc-refund@example.invalid',
      phone: '+254700000083',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, accountant, '+254700000083');

    const sentEnv = (
      await post(accountant, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
        'X-Step-Up': accUp,
        'Idempotency-Key': 'ref-happy-1',
      })
    ).data;
    expect(sentEnv.payoutAccount).toBe(true);
    expect(sentEnv.refundPayout).toMatchObject({
      state: 'PENDING',
      amount: KES(30000),
      phoneMasked: `07•••${x.e164.slice(-3)}`,
      receipt: null,
    });

    const payoutRow = await t.prisma.payout.findFirstOrThrow({
      where: { depositSettlementId: x.settlement.id },
    });
    expect([payoutRow.remittanceId, payoutRow.amount, payoutRow.phone, payoutRow.state]).toEqual([
      null,
      3_000_000n,
      x.e164,
      'PENDING',
    ]);
    expect(fake.b2cCalls[0]).toMatchObject({
      shortcode: '600911',
      phone: x.e164.slice(1),
      amountKes: 30000,
      remarks: `Deposit refund ${x.u.number}`,
      occasion: x.settlement.id.slice(0, 8),
    });

    // Tenant gets the "being sent" SMS.
    const sendingSms = outbox.filter((m) => m.to === x.e164);
    expect(sendingSms).toHaveLength(1);
    expect(sendingSms[0]!.text).toBe(
      `Refund Payout Org: your deposit refund of KES 30,000 is being sent by M-Pesa to 07•••${x.e164.slice(-3)}.`,
    );

    // Real HTTP B2C result callback (no signed-in user in context!).
    outbox.length = 0;
    const cbRes = await postB2cResult(account.callbackUrls.result, {
      n: 1,
      code: 0,
      amountKes: 30000,
      receipt: 'SJR4XK2L9P',
    });
    expect(cbRes.status).toBe(200);

    const afterEnv = (await get(owner, x.staff)).data;
    expect(afterEnv.depositHeld).toBe(0);
    expect(afterEnv.refundPayout).toMatchObject({
      state: 'SUCCESS',
      receipt: 'SJR4XK2L9P',
    });
    expect(afterEnv.settlement).toMatchObject({
      status: 'PAID',
      refundMethod: 'MPESA',
      refundReference: 'SJR4XK2L9P',
      refundPaidById: accountant.userId,
    });

    const refundedEntries = await t.prisma.depositTransaction.findMany({
      where: { tenancyId: x.ty.id, kind: 'REFUNDED' },
    });
    expect(refundedEntries).toHaveLength(1);
    expect([refundedEntries[0]!.amount, refundedEntries[0]!.reference]).toEqual([
      -3_000_000n,
      'SJR4XK2L9P',
    ]);

    const paidSms = outbox.filter((m) => m.to === x.e164);
    expect(paidSms).toHaveLength(1);
    expect(paidSms[0]!.text).toBe(
      'Refund Payout Org: your deposit refund of KES 30,000 was paid (M-Pesa SJR4XK2L9P). Your move-out statement is in your KodiHQ portal.',
    );

    // 4. Retried callback after success books nothing twice.
    outbox.length = 0;
    expect(
      (
        await postB2cResult(account.callbackUrls.result, {
          n: 1,
          code: 0,
          amountKes: 30000,
          receipt: 'SJR4XK2L9P',
        })
      ).status,
    ).toBe(200);
    expect(
      await t.prisma.depositTransaction.count({ where: { tenancyId: x.ty.id, kind: 'REFUNDED' } }),
    ).toBe(1);
    expect(outbox).toHaveLength(0);
  });

  it('a refund confirmed by M-Pesa is booked even if the deposit changed while it was in flight, and staff are told', async () => {
    const account = await setUpB2c();
    const x = await setUpTenancy(); // refundAmount 30,000
    const accountant = await addMember(t, owner, {
      email: 'acc-mismatch@example.invalid',
      phone: '+254700000084',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, accountant, '+254700000084');
    await post(accountant, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
      'X-Step-Up': accUp,
      'Idempotency-Key': 'ref-mismatch-1',
    });

    // Something moved the deposit while the payout was in flight (e.g. a reversed payment).
    await t.prisma.tenancy.update({ where: { id: x.ty.id }, data: { depositHeld: 3_100_000n } });

    const cb = await postB2cResult(account.callbackUrls.result, {
      n: 1,
      code: 0,
      amountKes: 30000,
      receipt: 'SJR4MISMAT',
    });
    expect(cb.status).toBe(200);

    // The money left, so it is booked: payout SUCCESS, settlement PAID, REFUNDED of the amount sent.
    const env = (await get(owner, x.staff)).data;
    expect(env.refundPayout).toMatchObject({ state: 'SUCCESS', receipt: 'SJR4MISMAT' });
    expect(env.settlement).toMatchObject({ status: 'PAID', refundReference: 'SJR4MISMAT' });
    expect(env.depositHeld).toBe(KES(1000));
    const refunded = await t.prisma.depositTransaction.findMany({
      where: { tenancyId: x.ty.id, kind: 'REFUNDED' },
    });
    expect(refunded.map((r) => r.amount)).toEqual([-3_000_000n]);

    // Staff are told to check the deposit, and the audit marks it.
    const told = await t.prisma.userNotification.findFirstOrThrow({
      where: { kind: 'DEPOSIT_REFUND_MISMATCH' },
    });
    expect(told.body).toContain('KES 31,000');
    const audit = await t.prisma.auditLog.findFirstOrThrow({
      where: { action: 'deposit_settlement.refund' },
    });
    expect((audit.after as Record<string, unknown>).depositHeldMismatch).toBe(true);

    // A hand-recorded refund still refuses a mismatch.
    const y = await setUpTenancy({ phone: '0711000879' });
    await t.prisma.tenancy.update({ where: { id: y.ty.id }, data: { depositHeld: 3_100_000n } });
    const hand = await post(
      owner,
      `${y.staff}/refund`,
      { method: 'CASH', reference: 'RCPT-1', paidOn: TODAY },
      409,
    );
    expect(hand.error.code).toBe('DEPOSIT_SETTLEMENT_STALE');
  });

  it('2. refused Daraja request marks payout FAILED, keeps settlement APPROVED, and allows a retry', async () => {
    const account = await setUpB2c();
    const x = await setUpTenancy();
    fake.b2cError = new AppError(502, 'DARAJA_ERROR', 'M-Pesa said: invalid initiator');

    const refused = await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 502, {
      'X-Step-Up': ownerUp,
    });
    expect(refused.error.code).toBe('DARAJA_ERROR');

    const afterFail = (await get(owner, x.staff)).data;
    expect(afterFail.settlement.status).toBe('APPROVED');
    expect(afterFail.refundPayout).toMatchObject({
      state: 'FAILED',
      resultDesc: 'M-Pesa said: invalid initiator',
    });
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'deposit_refund.payout_failed', entityId: x.ty.id },
      }),
    ).toBe(1);

    // Retry succeeds now that Daraja accepts it.
    fake.b2cError = null;
    const retried = (
      await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, { 'X-Step-Up': ownerUp })
    ).data;
    expect(retried.refundPayout.state).toBe('PENDING');
    await postB2cResult(account.callbackUrls.result, { n: 1, amountKes: 30000 });
    expect((await get(owner, x.staff)).data.settlement.status).toBe('PAID');
  });

  it('3. unclear answer -> UNCERTAIN, blocks second send & hand /refund, enforces second-approver on resolve, resolves NOT_PAID and PAID', async () => {
    await setUpB2c();
    // Turn on second-approver to verify resolve also enforces SAME_APPROVER (owner go-ahead #1).
    await patch(owner, '/organization', { depositRefundSecondApprover: true }, 200, {
      'X-Step-Up': ownerUp,
    });
    const x = await setUpTenancy();
    const accountant = await addMember(t, owner, {
      email: 'acc-uncertain@example.invalid',
      phone: '+254700000084',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, accountant, '+254700000084');

    fake.b2cError = new Error('ECONNRESET');
    const uncertain = (
      await post(accountant, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
        'X-Step-Up': accUp,
      })
    ).data;
    expect(uncertain.refundPayout.state).toBe('UNCERTAIN');
    expect(uncertain.settlement.status).toBe('APPROVED');

    // Second send -> 409 DEPOSIT_REFUND_PAYOUT_OPEN.
    fake.b2cError = null;
    expect(
      (
        await post(accountant, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': accUp,
        })
      ).error.code,
    ).toBe('DEPOSIT_REFUND_PAYOUT_OPEN');

    // Hand /refund -> 409 DEPOSIT_REFUND_PAYOUT_OPEN.
    expect(
      (
        await post(
          accountant,
          `${x.staff}/refund`,
          { method: 'CASH', reference: 'CSH-1', paidOn: TODAY },
          409,
        )
      ).error.code,
    ).toBe('DEPOSIT_REFUND_PAYOUT_OPEN');

    // Approver (`owner`) trying to resolve the UNCERTAIN payout -> 403 SAME_APPROVER.
    expect(
      (
        await post(
          owner,
          `${x.staff}/payout/resolve`,
          { outcome: 'PAID', receipt: 'SJR777666A', note: 'Checked statement' },
          403,
          { 'X-Step-Up': ownerUp },
        )
      ).error.code,
    ).toBe('SAME_APPROVER');

    // Accountant resolves NOT_PAID -> payout FAILED, settlement stays APPROVED.
    const resolvedNotPaid = (
      await post(
        accountant,
        `${x.staff}/payout/resolve`,
        { outcome: 'NOT_PAID', note: 'Statement shows no debit' },
        200,
        { 'X-Step-Up': accUp },
      )
    ).data;
    expect(resolvedNotPaid.refundPayout.state).toBe('FAILED');
    expect(resolvedNotPaid.settlement.status).toBe('APPROVED');

    // Send again with lost contact -> UNCERTAIN; accountant resolves PAID with receipt -> PAID.
    fake.b2cError = new Error('ETIMEDOUT');
    await post(accountant, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
      'X-Step-Up': accUp,
    });
    const resolvedPaid = (
      await post(
        accountant,
        `${x.staff}/payout/resolve`,
        { outcome: 'PAID', receipt: 'sjr888999b', note: 'Confirmed on M-Pesa B2C statement' },
        200,
        { 'X-Step-Up': accUp },
      )
    ).data;
    expect(resolvedPaid.refundPayout).toMatchObject({ state: 'SUCCESS', receipt: 'SJR888999B' });
    expect(resolvedPaid.settlement).toMatchObject({
      status: 'PAID',
      refundMethod: 'MPESA',
      refundReference: 'SJR888999B',
      refundPaidById: accountant.userId,
    });
    expect(resolvedPaid.depositHeld).toBe(0);
  });

  it('5. callback with a different amount becomes UNCERTAIN and books nothing', async () => {
    const account = await setUpB2c();
    const x = await setUpTenancy();
    await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, { 'X-Step-Up': ownerUp });

    // Callback reports 29,000 instead of 30,000.
    const cb = await postB2cResult(account.callbackUrls.result, {
      n: 1,
      code: 0,
      amountKes: 29000,
      receipt: 'SJRMISMATCH',
    });
    expect(cb.status).toBe(200);

    const env = (await get(owner, x.staff)).data;
    expect(env.refundPayout).toMatchObject({
      state: 'UNCERTAIN',
      resultDesc: 'M-Pesa reported a different amount. Check the B2C statement.',
    });
    expect(env.settlement.status).toBe('APPROVED');
    expect(env.depositHeld).toBe(KES(30000));
    expect(
      await t.prisma.depositTransaction.count({ where: { tenancyId: x.ty.id, kind: 'REFUNDED' } }),
    ).toBe(0);
  });

  it('6. guards: no step-up, SAME_APPROVER, cents (WHOLE_SHILLINGS), no B2C account, and non-APPROVED statuses', async () => {
    // No B2C account yet -> 409 NO_PAYOUT_ACCOUNT.
    const x = await setUpTenancy();
    expect((await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 403)).error.code).toBe(
      'STEP_UP_REQUIRED',
    );
    expect(
      (
        await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('NO_PAYOUT_ACCOUNT');

    await setUpB2c();

    // Non-whole shillings (KES 30,000.50 refund -> held 40,000, damage 9,999.50) -> 422 WHOLE_SHILLINGS.
    const centsCase = await setUpTenancy({
      depositHeld: KES(40000),
      deductionAmount: 999_950,
    });
    expect(centsCase.settlement.refundAmount).toBe(3_000_050);
    expect(
      (
        await post(owner, `${centsCase.staff}/payout`, { to: 'TENANT_PHONE' }, 422, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('WHOLE_SHILLINGS');

    // Second-approver on and sender is approver -> 403 SAME_APPROVER.
    await patch(owner, '/organization', { depositRefundSecondApprover: true }, 200, {
      'X-Step-Up': ownerUp,
    });
    expect(
      (
        await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 403, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('SAME_APPROVER');
    await patch(owner, '/organization', { depositRefundSecondApprover: false }, 200, {
      'X-Step-Up': ownerUp,
    });

    // DRAFT / AGREED / PAID -> 409 DEPOSIT_SETTLEMENT_NOT_APPROVED.
    const unapproved = await setUpTenancy({ approve: false }); // AGREED
    expect(
      (
        await post(owner, `${unapproved.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_NOT_APPROVED');

    // Reopen back to DRAFT -> 409 DEPOSIT_SETTLEMENT_NOT_APPROVED.
    await put(owner, unapproved.staff, {
      deductions: [{ kind: 'CLEANING', reason: 'Clean', amount: KES(1000) }],
    });
    expect(
      (
        await post(owner, `${unapproved.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_NOT_APPROVED');

    // Record x's refund by hand -> PAID -> 409 DEPOSIT_SETTLEMENT_NOT_APPROVED.
    await post(owner, `${x.staff}/refund`, {
      method: 'CASH',
      reference: 'CSH-DONE',
      paidOn: TODAY,
    });
    expect(
      (
        await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_NOT_APPROVED');
  });

  it('7. destinations: recent staff phone change, staff forwarding phone, missing forwarding phone, and tenant forwarding phone dual-SMS', async () => {
    await setUpB2c();

    // 7a. Tenant phone changed by staff 2 days ago -> 409 TENANT_PHONE_RECENTLY_CHANGED,
    // and no forwarding phone -> 409 NO_FORWARDING_PHONE.
    const a = await setUpTenancy();
    await t.prisma.tenant.update({
      where: { id: a.ty.tenant.id },
      data: { phoneChangedAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    const envA = (await get(owner, a.staff)).data;
    expect(envA.refundDestinations).toEqual([
      expect.objectContaining({
        to: 'TENANT_PHONE',
        allowed: false,
        reason: expect.stringMatching(/^Changed by staff on .* available from /),
      }),
      expect.objectContaining({
        to: 'FORWARDING_PHONE',
        allowed: false,
        reason: 'No forwarding phone on file',
      }),
    ]);
    expect(
      (
        await post(owner, `${a.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('TENANT_PHONE_RECENTLY_CHANGED');
    expect(
      (
        await post(owner, `${a.staff}/payout`, { to: 'FORWARDING_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('NO_FORWARDING_PHONE');

    // 7b. Forwarding phone entered on a staff-recorded notice -> 409 FORWARDING_PHONE_NOT_FROM_TENANT.
    const b = await setUpTenancy({
      noticeBy: 'STAFF',
      forwardingPhone: '0722111222',
    });
    expect(
      (
        await post(owner, `${b.staff}/payout`, { to: 'FORWARDING_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
        })
      ).error.code,
    ).toBe('FORWARDING_PHONE_NOT_FROM_TENANT');

    // 7c. Forwarding phone entered by the tenant in their portal -> works, and BOTH numbers get the "being sent" SMS.
    const c = await setUpTenancy({
      noticeBy: 'TENANT',
      forwardingPhone: '0722333444',
    });
    outbox.length = 0;
    const sent = (
      await post(owner, `${c.staff}/payout`, { to: 'FORWARDING_PHONE' }, 200, {
        'X-Step-Up': ownerUp,
      })
    ).data;
    expect(sent.refundPayout).toMatchObject({
      state: 'PENDING',
      phoneMasked: '07•••444',
    });
    expect(fake.b2cCalls.at(-1)?.phone).toBe('254722333444');
    const recipients = outbox.map((m) => m.to).sort();
    expect(recipients).toEqual([c.e164, '+254722333444'].sort());
    for (const msg of outbox) {
      expect(msg.text).toContain('is being sent by M-Pesa to 07•••444');
    }
  });

  it('8. idempotency: same Idempotency-Key twice creates one payout and sends once', async () => {
    await setUpB2c();
    const x = await setUpTenancy();
    await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': 'idem-refund-1',
    });
    await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': 'idem-refund-1',
    });
    expect(fake.b2cCalls).toHaveLength(1);
    expect(await t.prisma.payout.count({ where: { depositSettlementId: x.settlement.id } })).toBe(
      1,
    );

    const y = await setUpTenancy();
    expect(
      (
        await post(owner, `${y.staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
          'X-Step-Up': ownerUp,
          'Idempotency-Key': 'idem-refund-1',
        })
      ).error.code,
    ).toBe('IDEMPOTENCY_MISMATCH');
  });

  it('9. a remittance payout and a deposit refund payout in flight simultaneously resolve to their own records', async () => {
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Dual Payout Agency',
      kind: 'AGENCY',
      ownerEmail: 'dual-agency@example.invalid',
      ownerPhone: '+254700000085',
    });
    const agencyUp = await stepUp(t, agency, '+254700000085');
    const account = await setUpB2c(agency, agencyUp);

    // Set up landlord, property, agreement, rent payment -> approved remittance of KES 18,000.
    const lucy = (
      await post(
        agency,
        '/landlords',
        { name: 'Lucy Dual', kind: 'INDIVIDUAL', phone: '0700000785' },
        201,
      )
    ).data;
    await put(
      agency,
      `/landlords/${lucy.id}/payout`,
      { method: 'MPESA', phone: '0700000785' },
      200,
      { 'X-Step-Up': agencyUp },
    );
    const prop = (
      await post(
        agency,
        '/properties',
        { name: 'Dual Court', code: 'DLC', landlordId: lucy.id },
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
        { propertyId: prop.id, number: 'DL1', rentAmount: KES(20000) },
        201,
      )
    ).data;
    const rentTenancy = (
      await post(
        agency,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'Ray', lastName: 'Renter', phone: '0711000885' },
          startDate: `${PERIOD}-01`,
          billingDay: 1,
        },
        201,
      )
    ).data;
    await post(agency, '/invoices/run', { date: `${PERIOD}-01` });
    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201))
      .data;
    await post(
      agency,
      '/payments',
      {
        tenantId: rentTenancy.tenant.id,
        channelId: cash.id,
        amount: KES(20000),
        receivedAt: TODAY,
        notifyTenant: false,
      },
      201,
    );
    const rem = (await post(agency, '/remittances', { landlordId: lucy.id, period: PERIOD }, 201))
      .data;

    const role = (
      await post(
        agency,
        '/roles',
        {
          name: 'Approver',
          permissions: ['remittances:view', 'remittances:approve', 'remittances:pay'],
        },
        201,
        { 'X-Step-Up': agencyUp },
      )
    ).data;
    await post(
      agency,
      '/users/invitations',
      { firstName: 'Abe', lastName: 'Dual', email: 'abe-dual@example.invalid', roleId: role.id },
      201,
    );
    const abe = await acceptInvite(t, 'abe-dual@example.invalid');
    const abeUp = await stepUp(t, abe, 'abe-dual@example.invalid');
    await post(abe, `/remittances/${rem.id}/approve`, {}, 200, { 'X-Step-Up': abeUp });

    // Also set up an approved deposit refund of KES 30,000 in the same agency.
    const dep = await setUpTenancy({ orgOwner: agency, landlordId: lucy.id, phone: '0711000886' });

    // Send BOTH payouts so both are PENDING simultaneously (OC_1 = remittance, OC_2 = deposit refund).
    fake.b2cCalls = [];
    await post(agency, `/remittances/${rem.id}/send`, {}, 200, { 'X-Step-Up': agencyUp });
    await post(agency, `${dep.staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
      'X-Step-Up': agencyUp,
    });
    expect(fake.b2cCalls).toHaveLength(2);

    // Complete deposit refund (OC_2) first: remittance must stay SENDING!
    await postB2cResult(account.callbackUrls.result, {
      n: 2,
      code: 0,
      amountKes: 30000,
      receipt: 'SJRDEP0002',
    });
    expect((await get(agency, dep.staff)).data.settlement).toMatchObject({
      status: 'PAID',
      refundReference: 'SJRDEP0002',
    });
    expect((await get(agency, `/remittances/${rem.id}`)).data.status).toBe('SENDING');

    // Now complete remittance (OC_1): remittance becomes PAID with its own receipt!
    await postB2cResult(account.callbackUrls.result, {
      n: 1,
      code: 0,
      amountKes: 18000,
      receipt: 'SJRREM0001',
    });
    expect((await get(agency, `/remittances/${rem.id}`)).data).toMatchObject({
      status: 'PAID',
      reference: 'SJRREM0001',
    });
  });

  it('10. check constraint rejects direct insert with both ids set or neither id set', async () => {
    const account = await setUpB2c();
    const x = await setUpTenancy();
    const orgId = owner.body.activeOrganization!.id;
    const userId = owner.body.user.id;

    // Neither remittanceId nor depositSettlementId -> fails check constraint.
    await expect(
      t.prisma.$executeRaw`
        INSERT INTO "payouts" (
          "id", "orgId", "remittanceId", "depositSettlementId", "accountId",
          "amount", "phone", "state", "originatorConversationId", "requestedById"
        ) VALUES (
          gen_random_uuid(), ${orgId}::uuid, NULL, NULL, ${account.id}::uuid,
          100000, '+254700000001', 'PENDING', 'CHK-NEITHER', ${userId}::uuid
        )`,
    ).rejects.toThrow();

    // Both remittanceId and depositSettlementId -> fails check constraint.
    await expect(
      t.prisma.$executeRaw`
        INSERT INTO "payouts" (
          "id", "orgId", "remittanceId", "depositSettlementId", "accountId",
          "amount", "phone", "state", "originatorConversationId", "requestedById"
        ) VALUES (
          gen_random_uuid(), ${orgId}::uuid, ${x.settlement.id}::uuid, ${x.settlement.id}::uuid, ${account.id}::uuid,
          100000, '+254700000001', 'PENDING', 'CHK-BOTH', ${userId}::uuid
        )`,
    ).rejects.toThrow();
  });

  it('11. move-out statement PDF: AGREED -> 409; APPROVED and PAID -> 200 application/pdf with unit & reference; tenant isolation -> 404', async () => {
    const account = await setUpB2c();
    const unapproved = await setUpTenancy({ approve: false }); // AGREED
    expect((await get(owner, `${unapproved.staff}/pdf`, 409)).error.code).toBe(
      'DEPOSIT_SETTLEMENT_NOT_APPROVED',
    );
    expect((await get(unapproved.nia, `${unapproved.portal}/pdf`, 409)).error.code).toBe(
      'DEPOSIT_SETTLEMENT_NOT_APPROVED',
    );

    const x = await setUpTenancy(); // APPROVED, unit U{seq}
    const approvedPdf = await getPdf(owner, `${x.staff}/pdf`);
    expect(approvedPdf.contentType).toContain('application/pdf');
    expect(approvedPdf.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const approvedText = extractPdfText(approvedPdf.buffer);
    expect(approvedText).toContain(`unit ${x.u.number}`);
    expect(approvedText).toContain('Kitchen repaint');
    expect(approvedText).toContain('Refund due, not yet paid: KES 30,000.00');

    // Pay by M-Pesa B2C -> PAID with receipt SJRPDF1234.
    await post(owner, `${x.staff}/payout`, { to: 'TENANT_PHONE' }, 200, { 'X-Step-Up': ownerUp });
    await postB2cResult(account.callbackUrls.result, {
      n: 1,
      code: 0,
      amountKes: 30000,
      receipt: 'SJRPDF1234',
    });

    const staffPaidPdf = await getPdf(owner, `${x.staff}/pdf`);
    const staffPaidText = extractPdfText(staffPaidPdf.buffer);
    expect(staffPaidText).toContain(`unit ${x.u.number}`);
    expect(staffPaidText).toContain('SJRPDF1234');

    // Tenant gets their own PDF, and gets 404 on another tenant's tenancy.
    const tenantPaidPdf = await getPdf(x.nia, `${x.portal}/pdf`);
    expect(tenantPaidPdf.contentType).toContain('application/pdf');
    expect(extractPdfText(tenantPaidPdf.buffer)).toContain('SJRPDF1234');

    await get(
      unapproved.nia,
      `/tenant/accounts/${unapproved.ty.tenant.id}/tenancies/${x.ty.id}/deposit-settlement/pdf`,
      404,
    );
    await get(other, `${x.staff}/pdf`, 404);
  });
});
