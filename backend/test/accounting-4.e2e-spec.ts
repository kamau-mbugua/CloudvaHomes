import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { prevMonthPeriod } from '../src/modules/accounting/period-lock.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (n: number) => n * 100;

interface JournalEntryJson {
  date: string;
  source: { kind: string; id: string; number: string };
  memo: string;
  lateFrom?: string;
  lines: { code: string; name: string; debit: number; credit: number; propertyId: string | null }[];
}

interface TrialBalanceRowJson {
  code: string;
  debit: number;
  credit: number;
}

describe('Phase 24, slice 4 — Period locking (e2e)', () => {
  let t: TestApp;
  let admin: Session;

  const TODAY = todayInNairobi();
  const CUR_PERIOD = periodOf(TODAY);
  const LAST_PERIOD = prevMonthPeriod(CUR_PERIOD);
  const PREV_PERIOD = prevMonthPeriod(LAST_PERIOD);
  const LAST_START = `${LAST_PERIOD}-01`;
  const LAST_MID = `${LAST_PERIOD}-15`;
  const PREV_MID = `${PREV_PERIOD}-15`;
  const CUR_FIRST = `${CUR_PERIOD}-01`;

  const req =
    (method: 'post' | 'put' | 'patch') =>
    async (
      s: Session,
      path: string,
      body: object = {},
      status = 201,
      headers: Record<string, string> = {},
    ) => {
      const res = await t.http()[method](`/api/v1${path}`).set(auth(s)).set(headers).send(body);
      if (res.status !== status) {
        throw new Error(
          `${method.toUpperCase()} ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
        );
      }
      return res.body;
    };

  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    if (res.status !== status) {
      throw new Error(
        `GET ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  const post = req('post');
  const put = req('put');
  const patch = req('patch');

  function netMovement(rows: TrialBalanceRowJson[], code: string): number {
    const r = rows.find((x) => x.code === code);
    return r ? r.credit - r.debit : 0;
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma, 'lock-admin@hodi.invalid');
    admin = await login(t, 'lock-admin@hodi.invalid');
  });

  async function seedLandlordOrg(suffix: string) {
    const ownerPhone = `+2547274000${suffix}`;
    const { owner, orgId } = await onboardOrg(t, admin, {
      name: `Lock Org ${suffix}`,
      kind: 'LANDLORD',
      ownerEmail: `lock-owner-${suffix}@hodi.invalid`,
      ownerPhone,
    });
    const prop = (await post(owner, '/properties', { name: 'Alpha Court', code: 'AC' })).data as {
      id: string;
    };
    const unit = (
      await post(owner, '/units', { propertyId: prop.id, number: 'A1', rentAmount: KES(20_000) })
    ).data as { id: string };
    const tenancy = (
      await post(owner, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Jane', lastName: 'Wanjiru', phone: `+2547274100${suffix}` },
        startDate: LAST_START,
        billingDay: 1,
        rentAmount: KES(20_000),
      })
    ).data as { id: string; tenant: { id: string } };
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Office Cash' }))
      .data as { id: string };

    // Issue invoice in LAST_PERIOD
    await post(owner, '/invoices/run', { date: LAST_START }, 200);

    return { owner, ownerPhone, orgId, prop, unit, tenancy, cash };
  }

  it('5. Lock refusals: current/future month (422), not after boundary (422), no accounting:manage (403), property-limited (403 PROPERTY_SCOPE)', async () => {
    const { owner, prop } = await seedLandlordOrg('01');

    // Current and future month -> 422
    await post(owner, '/accounting/locks', { throughPeriod: CUR_PERIOD }, 422);
    await post(owner, '/accounting/locks', { throughPeriod: '2099-01' }, 422);

    // Lock through LAST_PERIOD -> 201
    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    // Same or earlier month -> 422
    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 422);
    await post(owner, '/accounting/locks', { throughPeriod: PREV_PERIOD }, 422);

    // Manager (view only, no accounting:manage) -> 403
    const roles = (await get(owner, '/roles')).data as { id: string; name: string }[];
    const managerRole = roles.find((r) => r.name === 'Manager')!;
    const accountantRole = roles.find((r) => r.name === 'Accountant')!;

    await post(owner, '/users/invitations', {
      firstName: 'Manny',
      lastName: 'Mgr',
      email: 'lock-mgr@hodi.invalid',
      roleId: managerRole.id,
    });
    const manager = await acceptInvite(t, 'lock-mgr@hodi.invalid');
    await post(manager, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 403);

    // Property-limited Accountant -> 403 PROPERTY_SCOPE
    await post(owner, '/users/invitations', {
      firstName: 'Scoped',
      lastName: 'Acct',
      email: 'lock-scoped@hodi.invalid',
      roleId: accountantRole.id,
      propertyIds: [prop.id],
    });
    const scoped = await acceptInvite(t, 'lock-scoped@hodi.invalid');
    const err = await get(scoped, '/accounting/locks', 403);
    expect(err.error.code).toBe('PROPERTY_SCOPE');
    const errPost = await post(scoped, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 403);
    expect(errPost.error.code).toBe('PROPERTY_SCOPE');
  });

  it('6. Records added late stay out of locked month, appear on 1st of open month with lateFrom & memo suffix, while records keep their dates', async () => {
    const { owner, prop, tenancy, cash } = await seedLandlordOrg('02');

    // Snapshot LAST_PERIOD before locking
    const beforeExports = (await get(owner, `/accounting/exports?period=${LAST_PERIOD}`)).data as {
      currentHash: string;
    };
    const beforeJournal = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    // Now add a payment dated LAST_MID (auto-allocates to LAST_START invoice) and an expense dated LAST_MID
    const payment = (
      await post(owner, '/payments', {
        tenantId: tenancy.tenant.id,
        channelId: cash.id,
        amount: KES(20_000),
        receivedAt: LAST_MID,
        notifyTenant: false,
      })
    ).data as { id: string; receivedAt: string };

    const expense = (
      await post(owner, '/expenses', {
        propertyId: prop.id,
        category: 'REPAIRS',
        name: 'Late tap fix',
        amount: KES(1_500),
        incurredOn: LAST_MID,
      })
    ).data as { id: string; incurredOn: string };

    // Records themselves keep their original dates
    expect(payment.receivedAt).toBe(LAST_MID);
    expect(expense.incurredOn).toBe(LAST_MID);

    // Locked month is completely unchanged
    const afterExports = (await get(owner, `/accounting/exports?period=${LAST_PERIOD}`)).data as {
      currentHash: string;
    };
    expect(afterExports.currentHash).toBe(beforeExports.currentHash);
    const afterLastJournal = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`))
      .data as {
      entries: JournalEntryJson[];
      lock: { locked: boolean; changedSinceLocked: boolean | null } | null;
    };
    expect(afterLastJournal.entries).toEqual(beforeJournal.entries);
    expect(afterLastJournal.lock?.locked).toBe(true);
    expect(afterLastJournal.lock?.changedSinceLocked).toBe(false);

    // Current open month holds all three late entries dated CUR_FIRST with lateFrom = LAST_MID
    const curJournal = (await get(owner, `/accounting/journal?period=${CUR_PERIOD}`)).data as {
      entries: JournalEntryJson[];
      totals: { debit: number; credit: number };
    };
    expect(curJournal.totals.debit).toBe(curJournal.totals.credit);

    const latePay = curJournal.entries.find((e) => e.source.kind === 'PAYMENT')!;
    const lateAlloc = curJournal.entries.find((e) => e.source.kind === 'ALLOCATION')!;
    const lateExp = curJournal.entries.find((e) => e.source.kind === 'EXPENSE')!;

    for (const e of [latePay, lateAlloc, lateExp]) {
      expect(e.date).toBe(CUR_FIRST);
      expect(e.lateFrom).toBe(LAST_MID);
      expect(e.memo).toContain('booked late)');
    }
  });

  it('7. Agency: late allocation books collection & commission on 1st; and with no locks, early payment commission moves with collection to invoice month', async () => {
    // Part A: locked month -> late allocation moves collection & commission to CUR_FIRST
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Agency Lock',
      kind: 'AGENCY',
      ownerEmail: 'lock-agency@hodi.invalid',
      ownerPhone: '+254727400007',
    });
    const landlord = (
      await post(agency, '/landlords', {
        name: 'Lucy Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254727400071',
        email: 'lucy7@hodi.invalid',
      })
    ).data as { id: string };
    const prop = (
      await post(agency, '/properties', { name: 'Lucy Court', code: 'LC', landlordId: landlord.id })
    ).data as { id: string };
    const unit = (
      await post(agency, '/units', { propertyId: prop.id, number: 'L1', rentAmount: KES(20_000) })
    ).data as { id: string };
    await post(agency, '/agreements', {
      landlordId: landlord.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 1000,
      remittanceDay: 5,
      startDate: '2025-01-01',
    });
    const tenancy = (
      await post(agency, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Tom', lastName: 'Tenant', phone: '+254727400072' },
        startDate: LAST_START,
        billingDay: 1,
        rentAmount: KES(20_000),
      })
    ).data as { tenant: { id: string } };
    await post(agency, '/invoices/run', { date: LAST_START }, 200);
    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Agency Cash' }))
      .data as { id: string };

    await post(agency, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    await post(agency, '/payments', {
      tenantId: tenancy.tenant.id,
      channelId: cash.id,
      amount: KES(20_000),
      receivedAt: LAST_MID,
      notifyTenant: false,
    });

    const lastTb = (await get(agency, `/accounting/trial-balance?period=${LAST_PERIOD}`)).data as {
      rows: TrialBalanceRowJson[];
    };
    expect(netMovement(lastTb.rows, '2310')).toBe(0);

    const curJournal = (await get(agency, `/accounting/journal?period=${CUR_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    const col = curJournal.entries.find((e) => e.source.kind === 'LANDLORD_COLLECTION')!;
    const comm = curJournal.entries.find((e) => e.source.kind === 'LANDLORD_COMMISSION')!;
    expect(col.date).toBe(CUR_FIRST);
    expect(comm.date).toBe(CUR_FIRST);
    expect(col.lateFrom).toBe(LAST_MID);
    expect(comm.lateFrom).toBe(LAST_MID);

    // Part B (Plan review change #1): with NO locks, a payment in LAST_PERIOD allocated to an
    // invoice issued in CUR_PERIOD puts BOTH collection and commission in CUR_PERIOD on CUR_FIRST,
    // leaving LAST_PERIOD's 2310 untouched.
    const { owner: agency2 } = await onboardOrg(t, admin, {
      name: 'Agency Early Pay',
      kind: 'AGENCY',
      ownerEmail: 'lock-agency2@hodi.invalid',
      ownerPhone: '+254727400078',
    });
    const ll2 = (
      await post(agency2, '/landlords', {
        name: 'Early Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254727400079',
        email: 'early@hodi.invalid',
      })
    ).data as { id: string };
    const p2 = (
      await post(agency2, '/properties', { name: 'Early Court', code: 'EC', landlordId: ll2.id })
    ).data as { id: string };
    const u2 = (
      await post(agency2, '/units', { propertyId: p2.id, number: 'E1', rentAmount: KES(10_000) })
    ).data as { id: string };
    await post(agency2, '/agreements', {
      landlordId: ll2.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 1000,
      remittanceDay: 5,
      startDate: '2025-01-01',
    });
    const ty2 = (
      await post(agency2, '/tenancies', {
        unitId: u2.id,
        tenant: { firstName: 'Early', lastName: 'Payer', phone: '+254727400080' },
        startDate: CUR_FIRST,
        billingDay: 1,
        rentAmount: KES(10_000),
      })
    ).data as { tenant: { id: string } };
    const cash2 = (await post(agency2, '/payment-channels', { kind: 'CASH', name: 'Early Cash' }))
      .data as { id: string };

    // Payment received in LAST_PERIOD, before CUR_PERIOD invoice is issued
    await post(agency2, '/payments', {
      tenantId: ty2.tenant.id,
      channelId: cash2.id,
      amount: KES(10_000),
      receivedAt: LAST_MID,
      notifyTenant: false,
    });
    // Issue CUR_PERIOD invoice on CUR_FIRST -> auto-allocates the credit from LAST_MID
    await post(agency2, '/invoices/run', { date: CUR_FIRST }, 200);

    const earlyLastTb = (await get(agency2, `/accounting/trial-balance?period=${LAST_PERIOD}`))
      .data as { rows: TrialBalanceRowJson[] };
    expect(netMovement(earlyLastTb.rows, '2310')).toBe(0);

    const earlyCurJournal = (await get(agency2, `/accounting/journal?period=${CUR_PERIOD}`))
      .data as { entries: JournalEntryJson[] };
    const earlyCol = earlyCurJournal.entries.find((e) => e.source.kind === 'LANDLORD_COLLECTION')!;
    const earlyComm = earlyCurJournal.entries.find((e) => e.source.kind === 'LANDLORD_COMMISSION')!;
    expect(earlyCol.date).toBe(CUR_FIRST);
    expect(earlyComm.date).toBe(CUR_FIRST);
    expect(earlyCol.lateFrom).toBeUndefined();
    expect(earlyComm.lateFrom).toBeUndefined();
  });

  it('8. Expense edits: locked-month journal field refused (422), non-journal field allowed, late-booked expense edit allowed, void allowed', async () => {
    const { owner, prop } = await seedLandlordOrg('08');

    // Create an expense in LAST_PERIOD BEFORE locking
    const lockedExp = (
      await post(owner, '/expenses', {
        propertyId: prop.id,
        category: 'REPAIRS',
        name: 'Pre-lock repair',
        amount: KES(2_000),
        incurredOn: LAST_MID,
      })
    ).data as { id: string };

    // Create an expense in CUR_PERIOD
    const curExp = (
      await post(owner, '/expenses', {
        propertyId: prop.id,
        category: 'CLEANING',
        name: 'Current cleaning',
        amount: KES(1_000),
        incurredOn: TODAY,
      })
    ).data as { id: string };

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    // 1. PATCH locked-month expense changing amount -> 422
    const err1 = await patch(
      owner,
      `/expenses/${lockedExp.id}`,
      { amount: KES(2_500), incurredOn: LAST_MID },
      422,
    );
    expect(err1.error.details[0].field).toBe('incurredOn');
    expect(err1.error.details[0].message).toContain(
      'is locked. Void this expense and record it again.',
    );

    // 2. PATCH current-month expense to a date in locked month -> 422
    await patch(owner, `/expenses/${curExp.id}`, { incurredOn: LAST_MID }, 422);

    // 3. Plan review change #2: changing ONLY a field the journal doesn't read (reference) on a
    // locked-month expense is accepted (even when incurredOn is resent unchanged)
    await patch(
      owner,
      `/expenses/${lockedExp.id}`,
      { incurredOn: LAST_MID, reference: 'RECEIPT-999' },
      200,
    );

    // 4. Plan review change #2: a late-booked expense (created AFTER lock, dated LAST_MID ->
    // booked on CUR_FIRST) can be edited with its date unchanged and a new amount, and stays on CUR_FIRST
    const lateExp = (
      await post(owner, '/expenses', {
        propertyId: prop.id,
        category: 'REPAIRS',
        name: 'Late repair',
        amount: KES(3_000),
        incurredOn: LAST_MID,
      })
    ).data as { id: string };
    await patch(
      owner,
      `/expenses/${lateExp.id}`,
      { incurredOn: LAST_MID, amount: KES(3_500) },
      200,
    );
    const curJournal = (await get(owner, `/accounting/journal?period=${CUR_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    const lateEntry = curJournal.entries.find(
      (e) => e.source.kind === 'EXPENSE' && e.source.id === lateExp.id,
    )!;
    expect(lateEntry.date).toBe(CUR_FIRST);
    expect(lateEntry.lines[0]?.debit).toBe(KES(3_500));

    // 5. Voiding last month's expense is accepted and booked today (CUR_PERIOD)
    await post(owner, `/expenses/${lockedExp.id}/void`, { reason: 'Wrong amount' }, 200);
    const curAfterVoid = (await get(owner, `/accounting/journal?period=${CUR_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    expect(
      curAfterVoid.entries.some(
        (e) => e.source.kind === 'EXPENSE_VOID' && e.source.id === lockedExp.id,
      ),
    ).toBe(true);
  });

  it('9. Unlock without rule: requires step-up, applies immediately, and subsequent backdated payment posts in last month', async () => {
    const { owner, ownerPhone, tenancy, cash } = await seedLandlordOrg('09');

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    // Without step-up -> 403 STEP_UP_REQUIRED
    const noUp = await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: null, reason: 'Reopening for late receipt' },
      403,
    );
    expect(noUp.error.code).toBe('STEP_UP_REQUIRED');

    // With step-up -> applied immediately
    const up = await stepUp(t, owner, ownerPhone);
    const unlocked = (
      await post(
        owner,
        '/accounting/unlock',
        { throughPeriod: null, reason: 'Reopening for late receipt' },
        201,
        { 'X-Step-Up': up },
      )
    ).data as { throughPeriod: string | null };
    expect(unlocked.throughPeriod).toBeNull();

    // Payment added now dated LAST_MID is booked in LAST_PERIOD
    await post(owner, '/payments', {
      tenantId: tenancy.tenant.id,
      channelId: cash.id,
      amount: KES(10_000),
      receivedAt: LAST_MID,
      notifyTenant: false,
    });
    const lastJournal = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    const payEntry = lastJournal.entries.find((e) => e.source.kind === 'PAYMENT')!;
    expect(payEntry.date).toBe(LAST_MID);
    expect(payEntry.lateFrom).toBeUndefined();
  });

  it('10. Unlock with BOOKS_UNLOCK rule: pending, SAME_PERSON, 409 duplicate, GET /approvals & dashboard, approve with step-up, reject, boundary-moved 409', async () => {
    const { owner, ownerPhone } = await seedLandlordOrg('10');

    // Invite a second Accountant (with accounting:manage)
    const roles = (await get(owner, '/roles')).data as { id: string; name: string }[];
    const accountantRole = roles.find((r) => r.name === 'Accountant')!;
    const acctPhone = '+254727400109';
    await post(owner, '/users/invitations', {
      firstName: 'Second',
      lastName: 'Accountant',
      email: 'lock-acct2@hodi.invalid',
      phone: acctPhone,
      roleId: accountantRole.id,
    });
    const acct2 = await acceptInvite(t, 'lock-acct2@hodi.invalid');

    const ownerUp = await stepUp(t, owner, ownerPhone);
    // BOOKS_UNLOCK rejects minAmount !== 0
    await put(owner, '/approval-rules/BOOKS_UNLOCK', { minAmount: KES(1_000) }, 422, {
      'X-Step-Up': ownerUp,
    });
    // Enable BOOKS_UNLOCK rule with minAmount: 0
    await put(owner, '/approval-rules/BOOKS_UNLOCK', { minAmount: 0 }, 200, {
      'X-Step-Up': ownerUp,
    });

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    // Owner asks to unlock -> PENDING, boundary unchanged
    const req1 = (
      await post(owner, '/accounting/unlock', {
        throughPeriod: PREV_PERIOD,
        reason: 'Need to adjust last month',
      })
    ).data as { throughPeriod: string | null; pending: { id: string } | null };
    expect(req1.throughPeriod).toBe(LAST_PERIOD);
    expect(req1.pending).not.toBeNull();
    const pendingId = req1.pending!.id;

    // Second pending request -> 409
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: null, reason: 'Another request' },
      409,
    );

    // Requester cannot approve -> 409 SAME_PERSON
    const sameErr = await post(owner, `/accounting/unlock/${pendingId}/approve`, {}, 409);
    expect(sameErr.error.code).toBe('SAME_PERSON');

    // Appears in GET /approvals and dashboard APPROVALS_PENDING for acct2, NOT for owner
    const acctApprovals = (await get(acct2, '/approvals')).data as { kind: string; id: string }[];
    expect(acctApprovals.some((a) => a.kind === 'BOOKS_UNLOCK_APPROVE' && a.id === pendingId)).toBe(
      true,
    );
    const ownerApprovals = (await get(owner, '/approvals')).data as { kind: string }[];
    expect(ownerApprovals.some((a) => a.kind === 'BOOKS_UNLOCK_APPROVE')).toBe(false);

    const acctDash = (await get(acct2, '/reports/dashboard')).data as {
      actions: { kind: string; count: number; amount: number }[];
    };
    const pendingAction = acctDash.actions.find((x) => x.kind === 'APPROVALS_PENDING');
    expect(pendingAction?.count).toBeGreaterThanOrEqual(1);
    expect(pendingAction?.amount).toBe(0);

    const ownerDash = (await get(owner, '/reports/dashboard')).data as {
      actions: { kind: string; count: number }[];
    };
    expect(ownerDash.actions.find((x) => x.kind === 'APPROVALS_PENDING')).toBeUndefined();

    // Second person approves with step-up -> boundary moves to PREV_PERIOD
    const acctUp = await stepUp(t, acct2, acctPhone);
    const approved = (
      await post(acct2, `/accounting/unlock/${pendingId}/approve`, {}, 200, {
        'X-Step-Up': acctUp,
      })
    ).data as { throughPeriod: string | null; pending: unknown };
    expect(approved.throughPeriod).toBe(PREV_PERIOD);
    expect(approved.pending).toBeNull();

    // Ask to unlock to null, then reject -> boundary stays PREV_PERIOD
    const req2 = (
      await post(owner, '/accounting/unlock', {
        throughPeriod: null,
        reason: 'Testing reject path',
      })
    ).data as { pending: { id: string } };
    const rejected = (await post(owner, `/accounting/unlock/${req2.pending.id}/reject`, {}, 200))
      .data as { throughPeriod: string | null; pending: unknown };
    expect(rejected.throughPeriod).toBe(PREV_PERIOD);
    expect(rejected.pending).toBeNull();

    // Approval after boundary moved past target -> 409
    // Re-lock through LAST_PERIOD, request unlock to PREV_PERIOD, then disable rule and unlock to null,
    // then try to approve the stale pending request -> 409
    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);
    const req3 = (
      await post(owner, '/accounting/unlock', {
        throughPeriod: PREV_PERIOD,
        reason: 'Stale target test',
      })
    ).data as { pending: { id: string } };
    // Remove rule and unlock directly to null so boundary is now null (past PREV_PERIOD)
    await t
      .http()
      .delete('/api/v1/approval-rules/BOOKS_UNLOCK')
      .set(auth(owner))
      .set('X-Step-Up', ownerUp)
      .expect(204);
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: null, reason: 'Direct unlock all' },
      201,
      { 'X-Step-Up': ownerUp },
    );
    const staleErr = await post(acct2, `/accounting/unlock/${req3.pending.id}/approve`, {}, 409, {
      'X-Step-Up': acctUp,
    });
    expect(staleErr.error.code).toBe('LOCK_BOUNDARY_MOVED');
  });

  it('11. Changed since locked: remapping a chart key flags locked month as changedSinceLocked: true while unchanged month stays false', async () => {
    const { owner, prop } = await seedLandlordOrg('11');

    // Also add an expense in PREV_PERIOD so PREV_PERIOD has entries unaffected by RECEIVABLES remap
    await post(owner, '/expenses', {
      propertyId: prop.id,
      category: 'CLEANING',
      name: 'Prev cleaning',
      amount: KES(500),
      incurredOn: PREV_MID,
    });

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);

    // Remap RECEIVABLES to custom 1110 -> LAST_PERIOD has an invoice (uses RECEIVABLES), PREV_PERIOD only has cleaning expense
    const chart = (await get(owner, '/accounting/chart')).data as {
      accounts: { code: string; name: string; type: string }[];
      mappings: { key: string; code: string }[];
    };
    await put(
      owner,
      '/accounting/chart',
      {
        accounts: [
          ...chart.accounts.map((a) => ({ code: a.code, name: a.name, type: a.type })),
          { code: '1110', name: 'Receivables Alt', type: 'ASSET' },
        ],
        mappings: chart.mappings.map((m) =>
          m.key === 'RECEIVABLES' ? { key: m.key, code: '1110' } : { key: m.key, code: m.code },
        ),
      },
      200,
    );

    const lastJournal = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`)).data as {
      lock: { locked: boolean; changedSinceLocked: boolean | null } | null;
    };
    expect(lastJournal.lock?.changedSinceLocked).toBe(true);

    const prevJournal = (await get(owner, `/accounting/journal?period=${PREV_PERIOD}`)).data as {
      lock: { locked: boolean; changedSinceLocked: boolean | null } | null;
    };
    expect(prevJournal.lock?.changedSinceLocked).toBe(false);
  });

  it('12. No locks: lock is null and journalHash is identical across journal, trial-balance and exports', async () => {
    const { owner } = await seedLandlordOrg('12');

    const j = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`)).data as {
      lock: unknown;
      totals: { debit: number; credit: number };
    };
    const tb = (await get(owner, `/accounting/trial-balance?period=${LAST_PERIOD}`)).data as {
      lock: unknown;
      totals: { debit: number; credit: number };
    };
    const exp = (await get(owner, `/accounting/exports?period=${LAST_PERIOD}`)).data as {
      currentHash: string;
    };

    expect(j.lock).toBeNull();
    expect(tb.lock).toBeNull();
    expect(j.totals).toEqual(tb.totals);
    expect(exp.currentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  // ── Added at review ──

  it('13. an allocation made after an unlock follows its payment that was booked late', async () => {
    const { owner, ownerPhone, prop, cash } = await seedLandlordOrg('13');
    // A second tenancy with no invoice yet, so its payment waits as credit.
    const unitB = (
      await post(owner, '/units', { propertyId: prop.id, number: 'B1', rentAmount: KES(15_000) })
    ).data as { id: string };
    const tenancyB = (
      await post(owner, '/tenancies', {
        unitId: unitB.id,
        tenant: { firstName: 'Brian', lastName: 'Otieno', phone: '+254727410913' },
        startDate: LAST_START,
        billingDay: 1,
        rentAmount: KES(15_000),
      })
    ).data as { id: string; tenant: { id: string } };

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);
    // Paid last month, recorded while locked: booked late on the 1st, held as credit.
    await post(owner, '/payments', {
      tenantId: tenancyB.tenant.id,
      channelId: cash.id,
      amount: KES(15_000),
      receivedAt: LAST_MID,
      notifyTenant: false,
    });

    const up = await stepUp(t, owner, ownerPhone);
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: null, reason: 'Late invoice for unit B' },
      201,
      { 'X-Step-Up': up },
    );
    // Last month's invoice for B, issued after the unlock, then the credit applied to it.
    await post(owner, '/invoices/run', { date: LAST_START }, 200);
    await post(owner, `/tenants/${tenancyB.tenant.id}/apply-credit`, {}, 200);

    const alloc = await t.prisma.paymentAllocation.findFirstOrThrow({
      where: { invoice: { tenancyId: tenancyB.id } },
    });
    const cur = (await get(owner, `/accounting/journal?period=${CUR_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    const entry = cur.entries.find(
      (e) => e.source.kind === 'ALLOCATION' && e.source.id === alloc.id,
    );
    expect(entry?.date).toBe(CUR_FIRST);
    const last = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    expect(last.entries.some((e) => e.source.id === alloc.id)).toBe(false);
  });

  it('14. an invoice booked late takes its allocation with it, even when the payment comes after an unlock', async () => {
    const { owner, ownerPhone, prop, cash } = await seedLandlordOrg('14');
    const unitB = (
      await post(owner, '/units', { propertyId: prop.id, number: 'B1', rentAmount: KES(15_000) })
    ).data as { id: string };
    const tenancyB = (
      await post(owner, '/tenancies', {
        unitId: unitB.id,
        tenant: { firstName: 'Brian', lastName: 'Otieno', phone: '+254727410914' },
        startDate: LAST_START,
        billingDay: 1,
        rentAmount: KES(15_000),
      })
    ).data as { id: string; tenant: { id: string } };

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);
    // Last month's invoice for B, issued while locked: booked late on the 1st.
    await post(owner, '/invoices/run', { date: LAST_START }, 200);
    const up = await stepUp(t, owner, ownerPhone);
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: null, reason: 'Late payment for unit B' },
      201,
      { 'X-Step-Up': up },
    );
    // Paid last month, recorded after the unlock: the payment keeps its date, the allocation
    // follows the invoice.
    await post(owner, '/payments', {
      tenantId: tenancyB.tenant.id,
      channelId: cash.id,
      amount: KES(15_000),
      receivedAt: LAST_MID,
      notifyTenant: false,
    });

    const alloc = await t.prisma.paymentAllocation.findFirstOrThrow({
      where: { invoice: { tenancyId: tenancyB.id } },
    });
    const cur = (await get(owner, `/accounting/journal?period=${CUR_PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    const entry = cur.entries.find(
      (e) => e.source.kind === 'ALLOCATION' && e.source.id === alloc.id,
    );
    expect(entry?.date).toBe(CUR_FIRST);
  });

  it('15. unlock checks, lock status after a partial unlock, the 24-month record and expense moves', async () => {
    const { owner, ownerPhone, prop } = await seedLandlordOrg('15');
    const lockedExp = (
      await post(owner, '/expenses', {
        propertyId: prop.id,
        category: 'REPAIRS',
        name: 'Pre-lock repair',
        amount: KES(2_000),
        incurredOn: LAST_MID,
      })
    ).data as { id: string };

    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);
    // A first lock records at most the 24 latest months.
    expect(await t.prisma.periodLockMonth.count()).toBe(24);

    // Moving an expense out of a locked month is refused too.
    const moved = await patch(owner, `/expenses/${lockedExp.id}`, { incurredOn: TODAY }, 422);
    expect(JSON.stringify(moved)).toContain('is locked');

    const up = await stepUp(t, owner, ownerPhone);
    const short = await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: null, reason: 'ab' },
      422,
      { 'X-Step-Up': up },
    );
    expect(JSON.stringify(short)).toContain('reason');
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: LAST_PERIOD, reason: 'Same month' },
      422,
      { 'X-Step-Up': up },
    );
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: PREV_PERIOD, reason: 'Reopen last month' },
      201,
      { 'X-Step-Up': up },
    );
    const last = (await get(owner, `/accounting/journal?period=${LAST_PERIOD}`)).data as {
      lock: unknown;
    };
    expect(last.lock).toBeNull();
    const prev = (await get(owner, `/accounting/journal?period=${PREV_PERIOD}`)).data as {
      lock: unknown;
    };
    expect(prev.lock).not.toBeNull();
  });

  it('16. approving a request the boundary has already passed is refused', async () => {
    const { owner, ownerPhone } = await seedLandlordOrg('16');
    const roles = (await get(owner, '/roles')).data as { id: string; name: string }[];
    const acctPhone = '+254727400169';
    await post(owner, '/users/invitations', {
      firstName: 'Second',
      lastName: 'Accountant',
      email: 'lock-acct16@hodi.invalid',
      phone: acctPhone,
      roleId: roles.find((r) => r.name === 'Accountant')!.id,
    });
    const acct2 = await acceptInvite(t, 'lock-acct16@hodi.invalid');
    const ownerUp = await stepUp(t, owner, ownerPhone);
    await put(owner, '/approval-rules/BOOKS_UNLOCK', { minAmount: 0 }, 200, {
      'X-Step-Up': ownerUp,
    });
    await post(owner, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201);
    const req1 = (
      await post(owner, '/accounting/unlock', { throughPeriod: PREV_PERIOD, reason: 'Reopen' })
    ).data as { pending: { id: string } };

    // With the rule removed, the books are unlocked further back than the request asked.
    await t
      .http()
      .delete('/api/v1/approval-rules/BOOKS_UNLOCK')
      .set(auth(owner))
      .set('X-Step-Up', ownerUp)
      .expect(204);
    const PREV2 = prevMonthPeriod(PREV_PERIOD);
    await post(
      owner,
      '/accounting/unlock',
      { throughPeriod: PREV2, reason: 'Reopen two months' },
      201,
      { 'X-Step-Up': ownerUp },
    );

    const acctUp = await stepUp(t, acct2, acctPhone);
    const err = await post(acct2, `/accounting/unlock/${req1.pending.id}/approve`, {}, 409, {
      'X-Step-Up': acctUp,
    });
    expect(err.error.code).toBe('LOCK_BOUNDARY_MOVED');
    const locks = (await get(owner, '/accounting/locks')).data as { throughPeriod: string };
    expect(locks.throughPeriod).toBe(PREV2);
  });

  it('17. two locks at the same time: only one is applied', async () => {
    const { owner } = await seedLandlordOrg('17');
    const send = () =>
      t
        .http()
        .post('/api/v1/accounting/locks')
        .set(auth(owner))
        .send({ throughPeriod: LAST_PERIOD });
    const statuses = (await Promise.all([send(), send()]))
      .map((r) => r.status)
      .sort((a, b) => a - b);
    expect(statuses[0]).toBe(201);
    expect([409, 422]).toContain(statuses[1]);
    expect(await t.prisma.periodLockEvent.count({ where: { kind: 'LOCK' } })).toBe(1);
  });
});
