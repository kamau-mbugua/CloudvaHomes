import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { RemittancesService } from '../src/modules/agency/remittances.service.js';
import { addDays, periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import {
  DarajaClient,
  type B2cAccepted,
  type B2cRequest,
  type StkQueryResult,
} from '../src/modules/mpesa/daraja.client.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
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
  type Session,
  stepUp,
  type TestApp,
} from './helpers.js';

const MIGRATION_URL = new URL(
  '../prisma/migrations/20270103090000_approval_rules/migration.sql',
  import.meta.url,
);

const TODAY = todayInNairobi();
const PERIOD = periodOf(TODAY);
const START = formatDateOnly(addDays(parseDateOnly(TODAY), -60));
const day = (offset: number) => formatDateOnly(addDays(parseDateOnly(TODAY), offset));
const KES = (major: number) => major * 100;

const AGENCY_OWNER = { email: 'approvals-agency@example.invalid', phone: '+254700000201' };
const LANDLORD_OWNER = { email: 'approvals-landlord@example.invalid', phone: '+254700000202' };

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

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Phase 26 slice 3 — approval rules for money going out (e2e)', () => {
  let t: TestApp;
  let fake: FakeDaraja;
  let agencyOrgId: string;
  let owner: Session;
  let ownerHeader: string;
  let landlordOrgId: string;
  let landlordOwner: Session;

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
  const del = async (
    s: Session,
    path: string,
    status = 204,
    headers: Record<string, string> = {},
  ) => check(await t.http().delete(`/api/v1${path}`).set(auth(s)).set(headers), status);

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
    vi.restoreAllMocks();
    await resetDb(t.prisma);
    fake.b2cCalls = [];
    fake.b2cError = null;
    await createPlatformAdmin(t.prisma);
    const admin = await login(t, 'admin@example.invalid');
    ({ orgId: agencyOrgId, owner } = await onboardOrg(t, admin, {
      name: 'Shield Letting Agency',
      kind: 'AGENCY',
      ownerEmail: AGENCY_OWNER.email,
      ownerPhone: AGENCY_OWNER.phone,
    }));
    ({ orgId: landlordOrgId, owner: landlordOwner } = await onboardOrg(t, admin, {
      name: 'Oak Estates',
      kind: 'LANDLORD',
      ownerEmail: LANDLORD_OWNER.email,
      ownerPhone: LANDLORD_OWNER.phone,
    }));
    ownerHeader = await stepUp(t, owner, AGENCY_OWNER.phone);
  });

  let seq = 0;

  async function inviteCustomMember(
    orgOwner: Session,
    stepUpToken: string,
    opts: {
      email: string;
      phone?: string;
      permissions: string[];
      propertyIds?: string[];
    },
  ): Promise<Session & { userId: string }> {
    seq += 1;
    const role = (
      await post(
        orgOwner,
        '/roles',
        { name: `CustomRole-${seq}`, permissions: opts.permissions },
        201,
        { 'X-Step-Up': stepUpToken },
      )
    ).data;
    const inv = (
      await post(
        orgOwner,
        '/users/invitations',
        {
          firstName: 'Staff',
          lastName: `Member${seq}`,
          email: opts.email,
          phone: opts.phone,
          roleId: role.id,
          propertyIds: opts.propertyIds ?? [],
        },
        201,
      )
    ).data;
    const session = await acceptInvite(t, opts.email);
    return { ...session, userId: inv.userId };
  }

  /** Creates a landlord + property + agreement + ledger adjustment so a remittance has exact `payableMinor`. */
  async function createLandlordPayable(payableMinor: number, remittanceDay = 1) {
    seq += 1;
    const landlord = (
      await post(
        owner,
        '/landlords',
        {
          name: `Landlord ${seq}`,
          kind: 'INDIVIDUAL',
          phone: `070011${String(seq).padStart(4, '0')}`,
          email: `ll-${seq}@example.invalid`,
        },
        201,
      )
    ).data;
    const prop = (
      await post(
        owner,
        '/properties',
        { name: `Prop ${seq}`, code: `PR${seq}`, landlordId: landlord.id },
        201,
      )
    ).data;
    await post(
      owner,
      '/agreements',
      {
        landlordId: landlord.id,
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay,
        startDate: START,
      },
      201,
    );
    if (payableMinor !== 0) {
      await post(
        owner,
        `/landlords/${landlord.id}/ledger/adjustments`,
        {
          bucket: 'PAYABLE',
          amount: payableMinor,
          memo: `Seed balance ${seq}`,
        },
        201,
        { 'X-Step-Up': ownerHeader },
      );
    }
    return { landlord, prop };
  }

  /** Creates an ended occupancy tenancy holding `depositHeld` with tenant portal session. */
  async function createEndedTenancy(opts: {
    depositHeld: number;
    propertyId?: string;
    ended?: boolean;
  }) {
    seq += 1;
    let propertyId = opts.propertyId;
    if (!propertyId) {
      const ll = (
        await post(
          owner,
          '/landlords',
          {
            name: `Dep Landlord ${seq}`,
            kind: 'INDIVIDUAL',
            phone: `070022${String(seq).padStart(4, '0')}`,
          },
          201,
        )
      ).data;
      const p = (
        await post(
          owner,
          '/properties',
          { name: `Dep Court ${seq}`, code: `DC${seq}`, landlordId: ll.id },
          201,
        )
      ).data;
      propertyId = p.id;
    }
    const unit = (
      await post(owner, '/units', { propertyId, number: `U${seq}`, rentAmount: KES(20_000) }, 201)
    ).data;
    const phone = `071233${String(seq).padStart(4, '0')}`;
    const e164 = `+254${phone.slice(1)}`;
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'Tina', lastName: `Tenant${seq}`, phone },
          startDate: day(-90),
          depositHeld: opts.depositHeld,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    // Age phoneChangedAt past the 7-day cooling-off window so M-Pesa refunds to TENANT_PHONE work.
    await t.prisma.tenant.update({
      where: { id: ty.tenant.id },
      data: { phoneChangedAt: new Date(Date.now() - 10 * 86_400_000) },
    });
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const otpRes = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    const tenantSession: Session = {
      token: otpRes.body.data.accessToken,
      refreshCookie: null,
      body: otpRes.body.data,
    };

    if (opts.ended ?? true) {
      await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: day(-2) }, 200);
    } else {
      await post(owner, `/tenancies/${ty.id}/notice`, { endDate: day(45) }, 200);
    }

    return {
      ty,
      propertyId: propertyId!,
      staffPath: `/tenancies/${ty.id}/deposit-settlement`,
      tenantSession,
    };
  }

  async function draftSendAndAgree(
    sender: Session,
    x: Awaited<ReturnType<typeof createEndedTenancy>>,
    deductions: object[] = [],
  ) {
    await put(sender, x.staffPath, { deductions });
    const sent = (await post(sender, `${x.staffPath}/send`, {})).data.settlement;
    await post(
      x.tenantSession,
      `/tenant/accounts/${x.ty.tenant.id}/tenancies/${x.ty.id}/deposit-settlement/agree`,
      { sentAt: sent.sentAt },
    );
    return (await get(owner, x.staffPath)).data.settlement;
  }

  async function setUpB2c(orgOwner: Session, ownerPhone: string) {
    const up = await stepUp(t, orgOwner, ownerPhone);
    return (
      await put(
        orgOwner,
        '/payout-accounts/b2c',
        {
          name: 'Shield B2C',
          shortcode: '600999',
          environment: 'SANDBOX',
          initiatorName: 'apiop',
          consumerKey: 'ck-approvals-12345',
          consumerSecret: 'cs-approvals-12345',
          securityCredential: 'sec-credential-approvals-1234567890',
        },
        200,
        { 'X-Step-Up': up },
      )
    ).data;
  }

  it('1. rules CRUD: GET defaults + counts, step-up, audit before/after, DELETE, validation (422), and permission/org-kind checks (403)', async () => {
    // Initially only the owner is in the agency: 1 person can approve and 1 can release.
    const initial = (await get(owner, '/approval-rules')).data;
    expect(initial).toEqual([
      {
        kind: 'REMITTANCE',
        rule: null,
        peopleWhoCanApprove: 1,
        peopleWhoCanRelease: 1,
      },
      {
        kind: 'DEPOSIT_REFUND',
        rule: null,
        peopleWhoCanApprove: 1,
        peopleWhoCanRelease: 1,
      },
      {
        kind: 'WORK_ORDER',
        rule: null,
        peopleWhoCanApprove: 1,
        peopleWhoCanRelease: 1,
      },
      {
        kind: 'BOOKS_UNLOCK',
        rule: null,
        peopleWhoCanApprove: 1,
        peopleWhoCanRelease: 1,
      },
    ]);

    // Invite an accountant (has payments:refund and remittances:pay by default, or custom role) to verify people counts update.
    await inviteCustomMember(owner, ownerHeader, {
      email: 'finance@example.invalid',
      permissions: ['remittances:approve', 'payments:refund'],
    });
    const withColleague = (await get(owner, '/approval-rules')).data;
    expect(withColleague).toMatchObject([
      { kind: 'REMITTANCE', rule: null, peopleWhoCanApprove: 2, peopleWhoCanRelease: 1 },
      { kind: 'DEPOSIT_REFUND', rule: null, peopleWhoCanApprove: 2, peopleWhoCanRelease: 2 },
      { kind: 'WORK_ORDER', rule: null, peopleWhoCanApprove: 1, peopleWhoCanRelease: 1 },
      { kind: 'BOOKS_UNLOCK', rule: null, peopleWhoCanApprove: 1, peopleWhoCanRelease: 1 },
    ]);

    // PUT without step-up -> 403 STEP_UP_REQUIRED.
    const noStepUp = await put(
      owner,
      '/approval-rules/REMITTANCE',
      { minAmount: KES(50_000) },
      403,
    );
    expect(noStepUp.error.code).toBe('STEP_UP_REQUIRED');

    // PUT with step-up -> sets rule and audits approval_rule.set with before=null.
    const up = ownerHeader;
    const setRes = (
      await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(50_000) }, 200, {
        'X-Step-Up': up,
      })
    ).data;
    expect(setRes).toMatchObject({
      kind: 'REMITTANCE',
      rule: { minAmount: KES(50_000) },
      peopleWhoCanApprove: 2,
      peopleWhoCanRelease: 1,
    });

    // Update threshold -> audits before + after.
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(75_000) }, 200, {
      'X-Step-Up': up,
    });

    // Validation errors -> 422.
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: -1 }, 422, { 'X-Step-Up': up });
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: 100.5 }, 422, { 'X-Step-Up': up });
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: 100_000_000_001 }, 422, {
      'X-Step-Up': up,
    });
    await put(owner, '/approval-rules/UNKNOWN', { minAmount: 0 }, 422, { 'X-Step-Up': up });

    // Staff without settings:update -> 403; without settings:view -> 403.
    const viewerOnly = await inviteCustomMember(owner, ownerHeader, {
      email: 'viewer@example.invalid',
      permissions: ['settings:view'],
    });
    await get(viewerOnly, '/approval-rules', 200);
    await put(viewerOnly, '/approval-rules/DEPOSIT_REFUND', { minAmount: 0 }, 403);
    await del(viewerOnly, '/approval-rules/REMITTANCE', 403);

    const caretaker = await addMember(t, owner, {
      email: 'caretaker@example.invalid',
      role: 'CARETAKER',
    });
    await get(caretaker, '/approval-rules', 403);

    // Landlord org cannot set REMITTANCE rule -> 403 AGENCY_ONLY.
    const llUp = await stepUp(t, landlordOwner, LANDLORD_OWNER.phone);
    const agencyOnly = await put(
      landlordOwner,
      '/approval-rules/REMITTANCE',
      { minAmount: 0 },
      403,
      { 'X-Step-Up': llUp },
    );
    expect(agencyOnly.error.code).toBe('AGENCY_ONLY');

    // DELETE removes the rule and audits approval_rule.remove.
    await del(owner, '/approval-rules/REMITTANCE', 403); // requires step-up header
    await del(owner, '/approval-rules/REMITTANCE', 204, { 'X-Step-Up': ownerHeader });
    const afterDel = (await get(owner, '/approval-rules')).data;
    expect(afterDel.find((r: any) => r.kind === 'REMITTANCE').rule).toBeNull();

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId: agencyOrgId, entity: 'approval_rule' },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => ({ action: a.action, before: a.before, after: a.after }))).toEqual([
      {
        action: 'approval_rule.set',
        before: null,
        after: { kind: 'REMITTANCE', minAmount: String(KES(50_000)) },
      },
      {
        action: 'approval_rule.set',
        before: { kind: 'REMITTANCE', minAmount: String(KES(50_000)) },
        after: { kind: 'REMITTANCE', minAmount: String(KES(75_000)) },
      },
      {
        action: 'approval_rule.remove',
        before: { kind: 'REMITTANCE', minAmount: String(KES(75_000)) },
        after: null,
      },
    ]);
  });

  it('2. compatibility: GET/PATCH /organization depositRefundSecondApprover and SQL migration backfill', async () => {
    expect((await get(owner, '/organization')).data.depositRefundSecondApprover).toBe(false);

    const up = await stepUp(t, owner, AGENCY_OWNER.phone);
    const enabled = (
      await patch(owner, '/organization', { depositRefundSecondApprover: true }, 200, {
        'X-Step-Up': up,
      })
    ).data;
    expect(enabled.depositRefundSecondApprover).toBe(true);
    expect((await get(owner, '/organization')).data.depositRefundSecondApprover).toBe(true);

    const rulesOn = (await get(owner, '/approval-rules')).data;
    expect(rulesOn.find((r: any) => r.kind === 'DEPOSIT_REFUND').rule).toMatchObject({
      minAmount: 0,
    });

    // Re-sending the same boolean does not require a fresh step-up.
    const ownerNoStep = await login(t, AGENCY_OWNER.email);
    await patch(ownerNoStep, '/organization', { depositRefundSecondApprover: true }, 200);

    // Setting false removes the rule.
    const up2 = await stepUp(t, ownerNoStep, AGENCY_OWNER.phone);
    const disabled = (
      await patch(ownerNoStep, '/organization', { depositRefundSecondApprover: false }, 200, {
        'X-Step-Up': up2,
      })
    ).data;
    expect(disabled.depositRefundSecondApprover).toBe(false);
    expect(
      (await get(ownerNoStep, '/approval-rules')).data.find((r: any) => r.kind === 'DEPOSIT_REFUND')
        .rule,
    ).toBeNull();

    // SQL check of migration backfill + column drop against real Postgres inside a rolled-back tx.
    const migrationSql = readFileSync(MIGRATION_URL, 'utf8');
    const insertMatch =
      /INSERT INTO "approval_rules"[\s\S]*?WHERE "depositRefundSecondApprover" = true;/.exec(
        migrationSql,
      );
    const dropMatch =
      /ALTER TABLE "organizations"\s+DROP COLUMN "depositRefundSecondApprover";/.exec(migrationSql);
    expect(insertMatch).toBeTruthy();
    expect(dropMatch).toBeTruthy();

    await expect(
      t.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          'ALTER TABLE "organizations" ADD COLUMN "depositRefundSecondApprover" BOOLEAN NOT NULL DEFAULT false;',
        );
        await tx.$executeRaw`UPDATE "organizations" SET "depositRefundSecondApprover" = true WHERE "id" = ${agencyOrgId}::uuid`;
        await tx.$executeRawUnsafe(insertMatch![0]);
        await tx.$executeRawUnsafe(dropMatch![0]);

        const backfilled = await tx.approvalRule.findMany({ orderBy: { orgId: 'asc' } });
        expect(backfilled).toHaveLength(1);
        expect(backfilled[0]).toMatchObject({
          orgId: agencyOrgId,
          kind: 'DEPOSIT_REFUND',
          minAmount: 0n,
        });
        expect(backfilled.find((r) => r.orgId === landlordOrgId)).toBeUndefined();

        const cols = await tx.$queryRaw<{ column_name: string }[]>`
          SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'organizations'
             AND column_name = 'depositRefundSecondApprover'`;
        expect(cols).toHaveLength(0);

        throw new Error('ROLLBACK_SQL_MIGRATION_CHECK');
      }),
    ).rejects.toThrow('ROLLBACK_SQL_MIGRATION_CHECK');
  });

  it('3. no rule set: approver can record nightly-drafted remittance paid, and one person can send, approve and record a deposit refund', async () => {
    await createLandlordPayable(KES(60_000), 1);
    const remittances = t.app.get(RemittancesService);
    const nightly = await remittances.draftDueAll(TODAY);
    expect(nightly.drafted).toBe(1);

    const list = (await get(owner, '/remittances')).data;
    const rem = list[0];
    expect(rem.draftedBy).toBeNull();

    const up = await stepUp(t, owner, AGENCY_OWNER.phone);
    await post(owner, `/remittances/${rem.id}/approve`, {}, 200, { 'X-Step-Up': up });
    const paidRem = (
      await post(
        owner,
        `/remittances/${rem.id}/pay`,
        { method: 'BANK', reference: 'BNK-NORULE' },
        200,
        { 'X-Step-Up': up },
      )
    ).data;
    expect(paidRem.status).toBe('PAID');

    const dep = await createEndedTenancy({ depositHeld: KES(30_000) });
    const agreed = await draftSendAndAgree(owner, dep, [
      { kind: 'CLEANING', reason: 'Cleaning', amount: KES(2_000) },
    ]);
    await post(owner, `${dep.staffPath}/approve`, { updatedAt: agreed.updatedAt }, 200);
    const refunded = (
      await post(owner, `${dep.staffPath}/refund`, {
        method: 'CASH',
        reference: 'CSH-NORULE',
        paidOn: TODAY,
      })
    ).data;
    expect(refunded.settlement.status).toBe('PAID');
  });

  it('4. remittance rule (KES 50,000): blocks approver on >= 50k TO_LANDLORD before step-up, allows colleague, allows < 50k, ignores FROM_LANDLORD', async () => {
    const ownerUp = await stepUp(t, owner, AGENCY_OWNER.phone);
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(50_000) }, 200, {
      'X-Step-Up': ownerUp,
    });

    const drafter = await inviteCustomMember(owner, ownerHeader, {
      email: 'drafter@example.invalid',
      phone: '+254700000211',
      permissions: ['remittances:view', 'remittances:create', 'remittances:pay'],
    });

    // Case A: KES 60,000 TO_LANDLORD -> owner approves, owner blocked on pay (even without step-up!), drafter pays.
    const { landlord: ll60 } = await createLandlordPayable(KES(60_000));
    const rem60 = (
      await post(drafter, '/remittances', { landlordId: ll60.id, period: PERIOD }, 201)
    ).data;

    // Wrong state and future date still run before SAME_PERSON.
    expect(
      (
        await post(
          owner,
          `/remittances/${rem60.id}/pay`,
          { method: 'BANK', reference: 'EARLY' },
          409,
        )
      ).error.code,
    ).toBe('REMITTANCE_STATE');

    await post(owner, `/remittances/${rem60.id}/approve`, {}, 200, { 'X-Step-Up': ownerUp });
    await post(
      owner,
      `/remittances/${rem60.id}/pay`,
      { method: 'BANK', reference: 'FUTURE', paidAt: day(2) },
      422,
    );

    // Refused BEFORE asking for step-up (fresh login with no step-up token gets 409 SAME_PERSON, not 403 STEP_UP_REQUIRED).
    const ownerFresh = await login(t, AGENCY_OWNER.email);
    const refused = await post(
      ownerFresh,
      `/remittances/${rem60.id}/pay`,
      { method: 'BANK', reference: 'SELF-PAY' },
      409,
    );
    expect(refused.error).toMatchObject({
      code: 'SAME_PERSON',
      message: 'Someone other than the person who approved it must record it paid.',
    });

    const drafterUp = await stepUp(t, drafter, '+254700000211');
    const paidByColleague = (
      await post(
        drafter,
        `/remittances/${rem60.id}/pay`,
        { method: 'BANK', reference: 'COL-PAY' },
        200,
        { 'X-Step-Up': drafterUp },
      )
    ).data;
    expect(paidByColleague.status).toBe('PAID');

    // Case B: KES 40,000 TO_LANDLORD (below threshold) -> approver can record paid.
    const { landlord: ll40 } = await createLandlordPayable(KES(40_000));
    const rem40 = (
      await post(drafter, '/remittances', { landlordId: ll40.id, period: PERIOD }, 201)
    ).data;
    await post(owner, `/remittances/${rem40.id}/approve`, {}, 200, { 'X-Step-Up': ownerUp });
    const paid40 = (
      await post(
        owner,
        `/remittances/${rem40.id}/pay`,
        { method: 'BANK', reference: 'UNDER-MIN' },
        200,
        { 'X-Step-Up': ownerUp },
      )
    ).data;
    expect(paid40.status).toBe('PAID');

    // Case C: KES 60,000 FROM_LANDLORD -> rule does not apply, approver can record paid.
    const { landlord: llOwed } = await createLandlordPayable(-KES(60_000));
    const remFrom = (
      await post(drafter, '/remittances', { landlordId: llOwed.id, period: PERIOD }, 201)
    ).data;
    expect(remFrom.direction).toBe('FROM_LANDLORD');
    expect(remFrom.net).toBe(KES(60_000));
    await post(owner, `/remittances/${remFrom.id}/approve`, {}, 200, { 'X-Step-Up': ownerUp });
    const paidFrom = (
      await post(
        owner,
        `/remittances/${remFrom.id}/pay`,
        { method: 'BANK', reference: 'FROM-LL' },
        200,
        { 'X-Step-Up': ownerUp },
      )
    ).data;
    expect(paidFrom.status).toBe('PAID');
  });

  it('5. deposit rule: blocks sender on approve (409 SAME_PERSON), blocks approver on hand/M-Pesa/resolve refund (403 SAME_APPROVER), allows below minimum, preserves existing checks order', async () => {
    await setUpB2c(owner, AGENCY_OWNER.phone);
    const ownerUp = await stepUp(t, owner, AGENCY_OWNER.phone);
    await put(owner, '/approval-rules/DEPOSIT_REFUND', { minAmount: KES(20_000) }, 200, {
      'X-Step-Up': ownerUp,
    });

    const accountant = await addMember(t, owner, {
      email: 'dep-acc@example.invalid',
      phone: '+254700000221',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, accountant, '+254700000221');

    // Existing checks run before SAME_PERSON:
    // - approving on a NOTICE (not ended) tenancy -> TENANCY_NOT_ENDED
    const notEnded = await createEndedTenancy({ depositHeld: KES(30_000), ended: false });
    await put(owner, notEnded.staffPath, { deductions: [] });
    await post(owner, `${notEnded.staffPath}/send`, {});
    expect(
      (
        await post(
          owner,
          `${notEnded.staffPath}/approve`,
          { updatedAt: new Date().toISOString(), resolutionNote: 'Long enough resolution note' },
          409,
        )
      ).error.code,
    ).toBe('TENANCY_NOT_ENDED');

    // - approving a DRAFT statement on an ended tenancy -> DEPOSIT_SETTLEMENT_NOT_SENT
    const draftOnly = await createEndedTenancy({ depositHeld: KES(30_000) });
    const savedDraft = (await put(owner, draftOnly.staffPath, { deductions: [] })).data.settlement;
    expect(
      (
        await post(
          owner,
          `${draftOnly.staffPath}/approve`,
          { updatedAt: savedDraft.updatedAt },
          409,
        )
      ).error.code,
    ).toBe('DEPOSIT_SETTLEMENT_NOT_SENT');

    // Above threshold (refund = 28,000 >= 20,000): owner sends -> owner cannot approve -> accountant approves -> accountant cannot refund/send/resolve -> owner can.
    const above = await createEndedTenancy({ depositHeld: KES(30_000) });
    const agreed = await draftSendAndAgree(owner, above, [
      { kind: 'CLEANING', reason: 'Deep clean', amount: KES(2_000) },
    ]);
    expect((await get(owner, above.staffPath)).data.depositRefundSecondApprover).toBe(true);

    const selfApprove = await post(
      owner,
      `${above.staffPath}/approve`,
      { updatedAt: agreed.updatedAt },
      409,
    );
    expect(selfApprove.error).toMatchObject({
      code: 'SAME_PERSON',
      message: 'Someone other than the person who sent the statement must approve it.',
    });
    // Nothing written when refused (no ADHOC charges invoice created).
    expect(await t.prisma.invoice.count({ where: { tenancyId: above.ty.id, kind: 'ADHOC' } })).toBe(
      0,
    );

    await post(accountant, `${above.staffPath}/approve`, { updatedAt: agreed.updatedAt }, 200);

    // Accountant (the approver) cannot record refund by hand -> 403 SAME_APPROVER.
    expect(
      (
        await post(
          accountant,
          `${above.staffPath}/refund`,
          { method: 'CASH', reference: 'CSH-DENY', paidOn: TODAY },
          403,
        )
      ).error.code,
    ).toBe('SAME_APPROVER');

    // Accountant cannot send refund by M-Pesa -> 403 SAME_APPROVER.
    expect(
      (
        await post(accountant, `${above.staffPath}/payout`, { to: 'TENANT_PHONE' }, 403, {
          'X-Step-Up': accUp,
        })
      ).error.code,
    ).toBe('SAME_APPROVER');

    // Owner sends by M-Pesa with dropped connection -> UNCERTAIN; accountant still blocked from resolving -> owner resolves PAID.
    fake.b2cError = new Error('ETIMEDOUT');
    const uncertain = (
      await post(owner, `${above.staffPath}/payout`, { to: 'TENANT_PHONE' }, 200, {
        'X-Step-Up': ownerUp,
      })
    ).data;
    expect(uncertain.refundPayout.state).toBe('UNCERTAIN');
    fake.b2cError = null;

    expect(
      (
        await post(
          accountant,
          `${above.staffPath}/payout/resolve`,
          { outcome: 'NOT_PAID', note: 'Checked statement' },
          403,
          { 'X-Step-Up': accUp },
        )
      ).error.code,
    ).toBe('SAME_APPROVER');

    const resolved = (
      await post(
        owner,
        `${above.staffPath}/payout/resolve`,
        { outcome: 'PAID', receipt: 'QWE12345RT', note: 'Confirmed on B2C portal' },
        200,
        { 'X-Step-Up': ownerUp },
      )
    ).data;
    expect(resolved.settlement.status).toBe('PAID');

    // Below threshold (refund = 15,000 < 20,000): one person can send, approve and refund.
    const below = await createEndedTenancy({ depositHeld: KES(18_000) });
    const agreedBelow = await draftSendAndAgree(owner, below, [
      { kind: 'CLEANING', reason: 'Light clean', amount: KES(3_000) },
    ]);
    expect((await get(owner, below.staffPath)).data.depositRefundSecondApprover).toBe(false);
    await post(owner, `${below.staffPath}/approve`, { updatedAt: agreedBelow.updatedAt }, 200);
    const paidBelow = (
      await post(owner, `${below.staffPath}/refund`, {
        method: 'CASH',
        reference: 'CSH-BELOW',
        paidOn: TODAY,
      })
    ).data;
    expect(paidBelow.settlement.status).toBe('PAID');
  });

  it('6 & 7. approvals list and dashboard: all four kinds, actor/permission/property scoping, oldest first, and exact dashboard agreement', async () => {
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: 0 }, 200, {
      'X-Step-Up': ownerHeader,
    });
    await put(owner, '/approval-rules/DEPOSIT_REFUND', { minAmount: 0 }, 200, {
      'X-Step-Up': ownerHeader,
    });

    const colleague = await inviteCustomMember(owner, ownerHeader, {
      email: 'colleague@example.invalid',
      phone: '+254700000231',
      permissions: [
        'remittances:view',
        'remittances:create',
        'remittances:approve',
        'remittances:pay',
        'payments:view',
        'payments:refund',
        'tenancies:view',
        'reports:view',
      ],
    });
    const colUp = await stepUp(t, colleague, '+254700000231');

    // Two properties so we can test property-scoped staff.
    const { landlord: llA, prop: propA } = await createLandlordPayable(KES(25_000));
    const { landlord: llB, prop: propB } = await createLandlordPayable(KES(45_000));

    const propAScoped = await inviteCustomMember(owner, ownerHeader, {
      email: 'scoped-a@example.invalid',
      permissions: [
        'remittances:approve',
        'remittances:pay',
        'payments:view',
        'payments:refund',
        'tenancies:view',
        'reports:view',
      ],
      propertyIds: [propA.id],
    });
    const noPermStaff = await inviteCustomMember(owner, ownerHeader, {
      email: 'noperm@example.invalid',
      permissions: ['tenants:view', 'reports:view'],
    });

    // 1) REMITTANCE_APPROVE: drafted by owner -> colleague sees it, owner does not.
    const remDraft = (
      await post(owner, '/remittances', { landlordId: llA.id, period: PERIOD }, 201)
    ).data;
    await t.prisma.remittance.update({
      where: { id: remDraft.id },
      data: { createdAt: new Date('2026-12-01T08:00:00Z') },
    });

    // 2) REMITTANCE_RELEASE: drafted by colleague, approved by owner -> colleague sees it, owner does not.
    const remApproved = (
      await post(colleague, '/remittances', { landlordId: llB.id, period: PERIOD }, 201)
    ).data;
    await post(owner, `/remittances/${remApproved.id}/approve`, {}, 200, {
      'X-Step-Up': ownerHeader,
    });
    await t.prisma.remittance.update({
      where: { id: remApproved.id },
      data: { approvedAt: new Date('2026-12-01T09:00:00Z') },
    });

    // 3) DEPOSIT_APPROVE on propA: sent by owner -> colleague & propAScoped see it, owner does not.
    const depAgreeA = await createEndedTenancy({
      depositHeld: KES(20_000),
      propertyId: propA.id,
    });
    await draftSendAndAgree(owner, depAgreeA, [
      { kind: 'CLEANING', reason: 'Clean', amount: KES(2_000) },
    ]);
    await t.prisma.depositSettlement.update({
      where: { tenancyId: depAgreeA.ty.id },
      data: { respondedAt: new Date('2026-12-01T07:00:00Z') },
    });

    // 4) DEPOSIT_RELEASE on propB: sent by colleague, approved by owner -> colleague sees it, owner & propAScoped do not.
    const depRelB = await createEndedTenancy({
      depositHeld: KES(35_000),
      propertyId: propB.id,
    });
    const agreedRelB = await draftSendAndAgree(colleague, depRelB, []);
    await post(owner, `${depRelB.staffPath}/approve`, { updatedAt: agreedRelB.updatedAt }, 200);
    await t.prisma.depositSettlement.update({
      where: { tenancyId: depRelB.ty.id },
      data: { approvedAt: new Date('2026-12-01T10:00:00Z') },
    });

    // Colleague sees all 4 items, oldest requestedAt first!
    const colList = (await get(colleague, '/approvals')).data;
    expect(colList.map((i: any) => i.kind)).toEqual([
      'DEPOSIT_APPROVE', // 07:00
      'REMITTANCE_APPROVE', // 08:00
      'REMITTANCE_RELEASE', // 09:00
      'DEPOSIT_RELEASE', // 10:00
    ]);
    expect(colList.map((i: any) => i.amount)).toEqual([
      KES(18_000),
      KES(25_000),
      KES(45_000),
      KES(35_000),
    ]);
    expect(colList[1].link).toBe(`/app/remittances/${remDraft.id}`);
    expect(colList[0].link).toBe(`/app/tenants/${depAgreeA.ty.tenant.id}`);

    // Owner was the drafter/approver/sender/approver on all 4 -> sees 0!
    expect((await get(owner, '/approvals')).data).toEqual([]);

    // Property-scoped staff on propA sees ONLY propA's DEPOSIT_APPROVE (no remittances, no propB deposit).
    const scopedList = (await get(propAScoped, '/approvals')).data;
    expect(scopedList).toHaveLength(1);
    expect(scopedList[0].kind).toBe('DEPOSIT_APPROVE');

    // Staff without any of the three permissions sees nothing.
    expect((await get(noPermStaff, '/approvals')).data).toEqual([]);

    // Dashboard agreement (#7): count and amount match GET /approvals for each caller, and old kinds are gone.
    for (const s of [colleague, owner, propAScoped, noPermStaff]) {
      const listItems = (await get(s, '/approvals')).data as { amount: number }[];
      const dash = (await get(s, '/reports/dashboard')).data;
      expect(
        dash.actions.some(
          (a: any) =>
            a.kind === 'REMITTANCES_TO_APPROVE' || a.kind === 'DEPOSIT_SETTLEMENTS_TO_APPROVE',
        ),
      ).toBe(false);
      const pending = dash.actions.find((a: any) => a.kind === 'APPROVALS_PENDING');
      if (listItems.length === 0) {
        expect(pending).toBeUndefined();
      } else {
        expect(pending).toEqual({
          kind: 'APPROVALS_PENDING',
          count: listItems.length,
          amount: listItems.reduce((sum, x) => sum + x.amount, 0),
        });
      }
    }

    // Dashboard property filter on colleague (`?propertyId=propA.id`) drops org-wide remittances and propB.
    const filteredDash = (await get(colleague, `/reports/dashboard?propertyId=${propA.id}`)).data;
    expect(filteredDash.actions.find((a: any) => a.kind === 'APPROVALS_PENDING')).toEqual({
      kind: 'APPROVALS_PENDING',
      count: 1,
      amount: KES(18_000),
    });
    void colUp;
  });

  it('8. notifications: draft, rule-covered approve, nightly single summary per org, and resilience on notification failure', async () => {
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(10_000) }, 200, {
      'X-Step-Up': ownerHeader,
    });
    await put(owner, '/approval-rules/DEPOSIT_REFUND', { minAmount: KES(10_000) }, 200, {
      'X-Step-Up': ownerHeader,
    });

    const approver = await inviteCustomMember(owner, ownerHeader, {
      email: 'approver-n@example.invalid',
      phone: '+254700000241',
      permissions: ['remittances:view', 'remittances:approve'],
    });
    const releaser = await inviteCustomMember(owner, ownerHeader, {
      email: 'releaser-n@example.invalid',
      phone: '+254700000242',
      permissions: ['remittances:view', 'remittances:pay', 'payments:refund'],
    });
    const bystander = await inviteCustomMember(owner, ownerHeader, {
      email: 'bystander-n@example.invalid',
      permissions: ['tenants:view'],
    });

    await post(
      approver,
      '/notifications/devices',
      { token: 'fcm-approver-1', platform: 'android' },
      200,
    );
    await post(
      releaser,
      '/notifications/devices',
      { token: 'fcm-releaser-1', platform: 'ios' },
      200,
    );

    const { landlord: ll1, prop: p1 } = await createLandlordPayable(KES(20_000), 1);
    const { landlord: ll2 } = await createLandlordPayable(KES(30_000), 1);
    const propScopedApprover = await inviteCustomMember(owner, ownerHeader, {
      email: 'scoped-approver-n@example.invalid',
      permissions: ['remittances:approve'],
      propertyIds: [p1.id],
    });

    // 8a. Owner drafts remittance -> notifies `approver`, NOT `owner` (drafter), NOT `releaser`/`bystander`, NOT `propScopedApprover`.
    const pushStart1 = outbox.length;
    const rem1 = (await post(owner, '/remittances', { landlordId: ll1.id, period: PERIOD }, 201))
      .data;
    const draftNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, kind: 'APPROVALS_PENDING' },
    });
    expect(draftNotices.map((n) => n.userId)).toEqual([approver.userId]);
    expect(draftNotices[0]?.actionUrl).toBe('/app/approvals');
    expect(
      outbox
        .slice(pushStart1)
        .filter((m) => m.channel === 'push')
        .map((p) => p.to),
    ).toEqual(['fcm-approver-1']);

    // 8b. Approver approves remittance under rule -> notifies `owner` and `releaser` (who have remittances:pay), NOT `approver` or `bystander`.
    await t.prisma.userNotification.deleteMany({ where: { kind: 'APPROVALS_PENDING' } });
    const approverUp = await stepUp(t, approver, '+254700000241');
    const pushStart2 = outbox.length;
    await post(approver, `/remittances/${rem1.id}/approve`, {}, 200, { 'X-Step-Up': approverUp });
    const remApproveNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, kind: 'APPROVALS_PENDING' },
    });
    expect(new Set(remApproveNotices.map((n) => n.userId))).toEqual(
      new Set([owner.body.user.id, releaser.userId]),
    );
    expect(remApproveNotices[0]?.title).toContain('Approved, waiting for someone else to pay:');
    expect(
      outbox
        .slice(pushStart2)
        .filter((m) => m.channel === 'push')
        .map((p) => p.to),
    ).toEqual(['fcm-releaser-1']);

    // Deposit settlement approved under rule -> notifies `releaser`, NOT `owner` (the approver).
    const dep = await createEndedTenancy({ depositHeld: KES(25_000), propertyId: p1.id });
    const agreed = await draftSendAndAgree(releaser, dep, []);
    await t.prisma.userNotification.deleteMany({ where: { kind: 'APPROVALS_PENDING' } });
    await post(owner, `${dep.staffPath}/approve`, { updatedAt: agreed.updatedAt }, 200);
    const depApproveNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, kind: 'APPROVALS_PENDING' },
    });
    expect(depApproveNotices.map((n) => n.userId)).toEqual([releaser.userId]);
    expect(depApproveNotices[0]?.title).toContain('Approved, waiting for someone else to pay:');

    // 8c. Nightly job across multiple landlords in the same org -> ONE summary notice per org.
    await post(owner, `/remittances/${rem1.id}/cancel`, { reason: 'Re-run via nightly' }, 200);
    await t.prisma.userNotification.deleteMany({ where: { kind: 'APPROVALS_PENDING' } });
    const nightlyRes = await t.app.get(RemittancesService).draftDueAll(TODAY);
    expect(nightlyRes.drafted).toBe(2); // ll1 and ll2

    const nightlyNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, kind: 'APPROVALS_PENDING' },
    });
    // Only 1 notice per approver (`owner` + `approver`), NOT 2 per approver, and none for `bystander` / `propScopedApprover`.
    expect(new Set(nightlyNotices.map((n) => n.userId))).toEqual(
      new Set([owner.body.user.id, approver.userId]),
    );
    expect(nightlyNotices).toHaveLength(2);
    expect(nightlyNotices[0]?.title).toBe('2 remittances to approve');
    void ll2;
    void bystander;
    void propScopedApprover;

    // 8d. Notification failure never fails the action.
    const { landlord: ll3 } = await createLandlordPayable(KES(25_000), 28);
    vi.spyOn(t.app.get(NotificationsService), 'findStaffWithPermission').mockRejectedValueOnce(
      new Error('db hiccup'),
    );
    const rem3 = (await post(owner, '/remittances', { landlordId: ll3.id, period: PERIOD }, 201))
      .data;
    expect(rem3.status).toBe('DRAFT');

    vi.spyOn(t.app.get(NotificationsService), 'notifyUsers').mockRejectedValueOnce(
      new Error('push provider down'),
    );
    const approved3 = (
      await post(approver, `/remittances/${rem3.id}/approve`, {}, 200, { 'X-Step-Up': approverUp })
    ).data;
    expect(approved3.status).toBe('APPROVED');
  });

  it('9. rule changes take effect at the next step: rule added after approval blocks approver; removing it lets them proceed', async () => {
    const ownerUp = ownerHeader;
    const colleague = await inviteCustomMember(owner, ownerHeader, {
      email: 'step-col@example.invalid',
      permissions: ['remittances:create'],
    });

    // Remittance approved while NO rule exists -> adding rule blocks approver -> removing rule allows approver.
    const { landlord } = await createLandlordPayable(KES(30_000));
    const rem = (
      await post(colleague, '/remittances', { landlordId: landlord.id, period: PERIOD }, 201)
    ).data;
    await post(owner, `/remittances/${rem.id}/approve`, {}, 200, { 'X-Step-Up': ownerUp });

    await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(10_000) }, 200, {
      'X-Step-Up': ownerUp,
    });
    expect(
      (
        await post(
          owner,
          `/remittances/${rem.id}/pay`,
          { method: 'BANK', reference: 'LATE-RULE' },
          409,
          { 'X-Step-Up': ownerUp },
        )
      ).error.code,
    ).toBe('SAME_PERSON');

    await del(owner, '/approval-rules/REMITTANCE', 204, { 'X-Step-Up': ownerUp });
    const paidRem = (
      await post(
        owner,
        `/remittances/${rem.id}/pay`,
        { method: 'BANK', reference: 'RULE-REMOVED' },
        200,
        { 'X-Step-Up': ownerUp },
      )
    ).data;
    expect(paidRem.status).toBe('PAID');

    // Deposit settlement approved while NO rule exists -> adding rule blocks approver -> removing rule allows approver.
    const dep = await createEndedTenancy({ depositHeld: KES(25_000) });
    const agreed = await draftSendAndAgree(owner, dep, []);
    await post(owner, `${dep.staffPath}/approve`, { updatedAt: agreed.updatedAt }, 200);

    await put(owner, '/approval-rules/DEPOSIT_REFUND', { minAmount: KES(10_000) }, 200, {
      'X-Step-Up': ownerUp,
    });
    expect(
      (
        await post(
          owner,
          `${dep.staffPath}/refund`,
          { method: 'CASH', reference: 'CSH-LATE', paidOn: TODAY },
          403,
        )
      ).error.code,
    ).toBe('SAME_APPROVER');

    await del(owner, '/approval-rules/DEPOSIT_REFUND', 204, { 'X-Step-Up': ownerUp });
    const paidDep = (
      await post(owner, `${dep.staffPath}/refund`, {
        method: 'CASH',
        reference: 'CSH-REMOVED',
        paidOn: TODAY,
      })
    ).data;
    expect(paidDep.settlement.status).toBe('PAID');
  });

  it('10. (review) the remittance approver is not told to pay what they approved, even when they can pay', async () => {
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(10_000) }, 200, {
      'X-Step-Up': ownerHeader,
    });
    const drafter = await inviteCustomMember(owner, ownerHeader, {
      email: 'drafter-r@example.invalid',
      permissions: ['remittances:create'],
    });
    const releaser = await inviteCustomMember(owner, ownerHeader, {
      email: 'releaser-r@example.invalid',
      permissions: ['remittances:view', 'remittances:pay'],
    });

    const { landlord } = await createLandlordPayable(KES(30_000));
    const rem = (
      await post(drafter, '/remittances', { landlordId: landlord.id, period: PERIOD }, 201)
    ).data;
    await t.prisma.userNotification.deleteMany({ where: { kind: 'APPROVALS_PENDING' } });

    // The owner can approve and pay; approving must notify the other payer only.
    await post(owner, `/remittances/${rem.id}/approve`, {}, 200, { 'X-Step-Up': ownerHeader });
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, kind: 'APPROVALS_PENDING' },
    });
    expect(notices.map((n) => n.userId)).toEqual([releaser.userId]);
  });

  it('11. (review) under a remittance rule, the approver cannot settle an unconfirmed M-Pesa payout', async () => {
    await put(owner, '/approval-rules/REMITTANCE', { minAmount: KES(10_000) }, 200, {
      'X-Step-Up': ownerHeader,
    });
    await setUpB2c(owner, AGENCY_OWNER.phone);
    const drafter = await inviteCustomMember(owner, ownerHeader, {
      email: 'drafter-u@example.invalid',
      permissions: ['remittances:create'],
    });
    const sender = await inviteCustomMember(owner, ownerHeader, {
      email: 'sender-u@example.invalid',
      permissions: ['remittances:view', 'remittances:pay'],
    });
    const senderUp = await stepUp(t, sender, 'sender-u@example.invalid');

    const { landlord } = await createLandlordPayable(KES(30_000));
    await put(
      owner,
      `/landlords/${landlord.id}/payout`,
      { method: 'MPESA', phone: '0700000711' },
      200,
      {
        'X-Step-Up': ownerHeader,
      },
    );
    const rem = (
      await post(drafter, '/remittances', { landlordId: landlord.id, period: PERIOD }, 201)
    ).data;
    await post(owner, `/remittances/${rem.id}/approve`, {}, 200, { 'X-Step-Up': ownerHeader });

    // Lost contact while sending -> the payout is UNCERTAIN.
    fake.b2cError = new TypeError('fetch failed');
    const lost = (
      await post(sender, `/remittances/${rem.id}/send`, {}, 200, { 'X-Step-Up': senderUp })
    ).data;
    fake.b2cError = null;
    expect(lost).toMatchObject({ status: 'SENDING', payout: { state: 'UNCERTAIN' } });

    // "Not paid" would make it sendable again, so the approver can't answer.
    const refused = await post(
      owner,
      `/remittances/${rem.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'Not on the B2C statement' },
      409,
      { 'X-Step-Up': ownerHeader },
    );
    expect(refused.error.code).toBe('SAME_PERSON');

    await post(
      sender,
      `/remittances/${rem.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'Not on the B2C statement' },
      200,
      { 'X-Step-Up': senderUp },
    );
    expect((await get(owner, `/remittances/${rem.id}`)).data.status).toBe('APPROVED');
  });
});
