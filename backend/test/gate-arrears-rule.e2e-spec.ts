import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { nairobiNowParts } from '../src/modules/gate/gate.rules.js';
import { DEFAULT_PAUSED_PASSES_MESSAGE } from '../src/modules/gate/gate-settings.js';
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

type Res = { status: number; body: any; text: string };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

function addDays(day: string, delta: number): string {
  const d = parseDateOnly(day);
  d.setUTCDate(d.getUTCDate() + delta);
  return formatDateOnly(d);
}

/**
 * Phase 27, slice 7 — Gate arrears rule (E2E tests 5–12).
 */
describe('Gate arrears rule (e2e, slice 7)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let phoneSeq = 740000;

  const nextPhone = () => `+2547${String(++phoneSeq).padStart(8, '0')}`;

  const get = async (path: string, expected = 200, session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(session)), expected);

  const post = async (
    path: string,
    body: object,
    expected = 201,
    session = owner,
    extraHeaders: Record<string, string> = {},
  ) => {
    let req = t.http().post(`/api/v1${path}`).set(auth(session));
    for (const [k, v] of Object.entries(extraHeaders)) req = req.set(k, v);
    return check(await req.send(body), expected);
  };

  const patch = async (path: string, body: object, expected = 200, session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(session)).send(body), expected);

  async function addUserWithRole(rId: string, propertyIds: string[] = []): Promise<Session> {
    const email = `staff.${++phoneSeq}@arrearsgate.invalid`;
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(owner))
      .send({ firstName: 'Staff', lastName: `User${phoneSeq}`, email, roleId: rId })
      .expect(201);
    const session = await acceptInvite(t, email);
    if (propertyIds.length > 0) {
      await t.prisma.membership.updateMany({
        where: { orgId, userId: res.body.data.userId },
        data: { propertyIds },
      });
    }
    return session;
  }

  function windowAroundNow(minuteOfDay: number): { from: string; to: string } {
    const start = Math.max(0, minuteOfDay - 30);
    const end = Math.min(1440, minuteOfDay + 30);
    const fmt = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return { from: fmt(start), to: fmt(end) };
  }

  async function seedProperty(
    name: string,
    code: string,
    opts: { restrictAmenitiesAfterDays?: number | null; mode?: 'RENTAL' | 'ESTATE' } = {},
  ) {
    const prop = (
      await post('/properties', {
        name,
        code,
        mode: opts.mode ?? 'ESTATE',
        visitorPassesEnabled: true,
        ...(opts.restrictAmenitiesAfterDays !== undefined &&
        opts.restrictAmenitiesAfterDays !== null
          ? { restrictAmenitiesAfterDays: opts.restrictAmenitiesAfterDays }
          : {}),
      })
    ).data;
    const unit1 = (await post('/units', { propertyId: prop.id, number: 'A1', rentAmount: 3000000 }))
      .data;
    const unit2 = (await post('/units', { propertyId: prop.id, number: 'A2', rentAmount: 3000000 }))
      .data;
    return { prop, unit1, unit2 };
  }

  async function createResidentSession(
    unitId: string,
    firstName: string,
    extraUnitIds: string[] = [],
  ) {
    const phone = nextPhone();
    const email = `${firstName.toLowerCase()}.${phoneSeq}@example.invalid`;
    const tenant = (await post('/tenants', { firstName, lastName: 'Resident', phone, email })).data;
    const tenancy = (
      await post('/tenancies', {
        unitId,
        tenantId: tenant.id,
        startDate: '2026-01-01',
        rentAmount: 3000000,
      })
    ).data;
    const extraTenancies = [];
    for (const uId of extraUnitIds) {
      extraTenancies.push(
        (
          await post('/tenancies', {
            unitId: uId,
            tenantId: tenant.id,
            startDate: '2026-01-01',
            rentAmount: 3000000,
          })
        ).data,
      );
    }
    await post(`/tenants/${tenant.id}/portal-access`, {}, 200);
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
    return { tenant, tenancy, extraTenancies, session };
  }

  async function createOverdueInvoice(tenancyId: string, daysOverdue: number, amount = 500000) {
    const today = todayInNairobi();
    const dueDay = addDays(today, -daysOverdue);
    const inv = (
      await post('/invoices', {
        tenancyId,
        lines: [{ description: 'Service charge', amount }],
      })
    ).data;
    await t.prisma.invoice.update({
      where: { id: inv.id },
      data: { dueDate: parseDateOnly(dueDay) },
    });
    return { inv, dueDay };
  }

  async function saveGateSettings(
    overrides: Partial<{
      walkInGuardWaitMinutes: number;
      exportReasonRequired: boolean;
      privacyPolicyUrl: string | null;
      logRetentionMonths: number | null;
      arrearsPausesNewPasses: boolean;
      pausedPassesMessage: string | null;
    }>,
  ) {
    return (
      await patch('/organization', {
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
      })
    ).data;
  }

  beforeAll(async () => {
    t = await createTestApp();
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
      name: 'Arrears Gate Estates',
      ownerEmail: 'owner@arrearsgate.invalid',
      ownerPhone: '+254700009901',
    }));
  });

  // ── Tests 5, 6, 7, 8: Default off, paused 409 + neutral wording, 30-day edge + paid, custom wording ──

  it('pauses new resident passes only when enabled and strictly past threshold, with neutral or custom wording (tests 5–8)', async () => {
    const { unit1 } = await seedProperty('Kilimani Court', 'KIL', {
      restrictAmenitiesAfterDays: 30,
    });
    const resident = await createResidentSession(unit1.id, 'Amina');
    const today = todayInNairobi();

    // Create a 40-day overdue invoice for the resident
    const { inv: inv40 } = await createOverdueInvoice(resident.tenancy.id, 40, 250000);

    // Test 5 — Off by default: resident 40 days overdue creates a pass (201)
    const beforeOn = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Before Switch',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resident.session,
      )
    ).data;
    expect(beforeOn.id).toBeTruthy();

    // Switch arrearsPausesNewPasses ON (with default message)
    await saveGateSettings({ arrearsPausesNewPasses: true, pausedPassesMessage: null });

    const passCountBefore = await t.prisma.visitorPass.count({ where: { orgId } });
    const smsCountBefore = outbox.length;

    // Test 6 — On, refused: 409 NEW_PASSES_PAUSED with default wording, no payment details, no pass/SMS
    const pausedRes = await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      {
        visitorName: 'Blocked Visitor',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: today,
      },
      409,
      resident.session,
    );
    expect(pausedRes.error.code).toBe('NEW_PASSES_PAUSED');
    expect(pausedRes.error.message).toBe(DEFAULT_PAUSED_PASSES_MESSAGE);
    // Only the error itself: the body also carries a random requestId, which can contain "40".
    const bodyText = JSON.stringify(pausedRes.error).toLowerCase();
    expect(bodyText).not.toContain('arrears');
    expect(bodyText).not.toContain('rent');
    expect(bodyText).not.toContain('overdue');
    expect(bodyText).not.toContain('2500');
    expect(bodyText).not.toContain('2,500');
    expect(bodyText).not.toContain('40');
    expect(await t.prisma.visitorPass.count({ where: { orgId } })).toBe(passCountBefore);
    expect(outbox.length).toBe(smsCountBefore);

    // Test 8 — Organisation's custom wording carried verbatim
    const customMsg = 'Visitor pass creation is temporarily paused. Please call 0700 123 456.';
    await saveGateSettings({ arrearsPausesNewPasses: true, pausedPassesMessage: customMsg });
    const customRes = await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      {
        visitorName: 'Custom Msg Visitor',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: today,
      },
      409,
      resident.session,
    );
    expect(customRes.error.code).toBe('NEW_PASSES_PAUSED');
    expect(customRes.error.message).toBe(customMsg);

    // Test 7 — Threshold edge: add an invoice exactly 30 days overdue, then pay the 40-day invoice in full -> allowed (201)
    await createOverdueInvoice(resident.tenancy.id, 30, 100000);
    const channel = (
      await post('/payment-channels', {
        kind: 'CASH',
        name: 'Office Cash',
      })
    ).data;
    await post(
      '/payments',
      {
        tenantId: resident.tenant.id,
        channelId: channel.id,
        amount: 250000,
        receivedAt: today,
        allocations: [{ invoiceId: inv40.id, amount: 250000 }],
        notifyTenant: false,
      },
      201,
      owner,
      { 'Idempotency-Key': 'pay-inv40-in-full' },
    );

    // With only the 30-day overdue invoice remaining (not > 30), creating a pass succeeds (201)
    const afterPaid = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        { visitorName: 'After Paid', visitorPhone: nextPhone(), validFrom: today, validTo: today },
        201,
        resident.session,
      )
    ).data;
    expect(afterPaid.id).toBeTruthy();
  });

  // ── Test 9: Nothing else changes for a paused resident ──

  it('keeps existing passes, resend, cancel, gate check-in, walk-ins and office passes working for a paused resident (test 9)', async () => {
    const { prop, unit1 } = await seedProperty('Lavington Palms', 'LAV', {
      restrictAmenitiesAfterDays: 30,
    });
    const resident = await createResidentSession(unit1.id, 'Wanjiku');
    const guard = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop.id]);
    const manager = await addUserWithRole(await roleId(t, owner, 'MANAGER'), [prop.id]);
    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // Create a pass BEFORE switching the rule on
    const existingPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Early Visitor',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 2,
        },
        201,
        resident.session,
      )
    ).data;

    // Make resident 40 days overdue and switch the rule ON
    await createOverdueInvoice(resident.tenancy.id, 40, 300000);
    await saveGateSettings({ arrearsPausesNewPasses: true, pausedPassesMessage: null });

    // Confirm resident is paused for new passes
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { visitorName: 'Blocked', visitorPhone: nextPhone(), validFrom: today, validTo: today },
      409,
      resident.session,
    );

    // Existing pass still checks in at the gate and says nothing about payments
    const checkRes = (
      await post('/gate/check', { propertyId: prop.id, code: existingPass.code }, 200, guard)
    ).data;
    expect(checkRes.verdict).toBe('VALID');
    const checkText = JSON.stringify(checkRes).toLowerCase();
    expect(checkText).not.toContain('arrears');
    expect(checkText).not.toContain('payment');
    expect(checkText).not.toContain('overdue');
    expect(checkText).not.toContain('paused');

    await post(`/gate/passes/${existingPass.id}/entry`, {}, 200, guard);

    // Existing pass can still be resent and cancelled by the resident
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes/${existingPass.id}/resend`,
      {},
      200,
      resident.session,
    );
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes/${existingPass.id}/cancel`,
      {},
      200,
      resident.session,
    );

    // Walk-in for their unit is recorded and the resident can let it in
    const walkIn = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Delivery Rider' },
        201,
        guard,
      )
    ).data;
    const approved = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/walk-ins/${walkIn.id}/approve`,
        {},
        200,
        resident.session,
      )
    ).data;
    expect(approved.status).toBe('APPROVED');

    // Office creates a repeating pass for the paused resident (201)
    const officePass = (
      await post(
        '/visitor-passes',
        {
          unitId: unit1.id,
          tenantId: resident.tenant.id,
          visitorName: 'House Help',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: addDays(today, 30),
          repeat: { days: [1, 2, 3, 4, 5], from: openWin.from, to: openWin.to },
        },
        201,
        manager,
      )
    ).data;
    expect(officePass.kind).toBe('REPEATING');
  });

  // ── Test 10 & 11: Only their own invoices (owner vs occupant, two units) & no threshold ──

  it('checks only the resident’s own invoices on the chosen unit and skips properties without a threshold (tests 10–11)', async () => {
    const { unit1 } = await seedProperty('Westlands Ridge', 'WES', {
      restrictAmenitiesAfterDays: 30,
      mode: 'ESTATE',
    });
    const today = todayInNairobi();

    // Unit 1: unit owner (OWNERSHIP tenancy) is 40 days overdue; occupant (OCCUPANCY tenancy) has nothing overdue
    const unitOwnerOwnership = (
      await post(`/units/${unit1.id}/owners`, {
        tenant: {
          firstName: 'Charles',
          lastName: 'UnitOwner',
          phone: nextPhone(),
          email: `unitowner.${phoneSeq}@example.invalid`,
        },
        startDate: '2026-01-01',
        billingDay: 1,
      })
    ).data;
    await createOverdueInvoice(unitOwnerOwnership.id, 40, 400000);

    const occupant = await createResidentSession(unit1.id, 'Occupant');

    // Switch rule ON
    await saveGateSettings({ arrearsPausesNewPasses: true, pausedPassesMessage: null });

    // Test 10a: occupant is NOT paused by the unit owner's overdue service charge on unit1
    const occPass = (
      await post(
        `/tenant/accounts/${occupant.tenant.id}/visitor-passes`,
        {
          visitorName: 'Occupant Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        occupant.session,
      )
    ).data;
    expect(occPass.id).toBeTruthy();

    // Test 10b: resident with two units (uA overdue, uB current) -> paused on uA, allowed on uB
    const { unit1: uA, unit2: uB } = await seedProperty('Kileleshwa View', 'KLV', {
      restrictAmenitiesAfterDays: 30,
    });
    const twoUnitRes = await createResidentSession(uA.id, 'DualUnit', [uB.id]);
    await createOverdueInvoice(twoUnitRes.tenancy.id, 40, 350000);

    await post(
      `/tenant/accounts/${twoUnitRes.tenant.id}/visitor-passes`,
      {
        unitId: uA.id,
        visitorName: 'Blocked On A',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: today,
      },
      409,
      twoUnitRes.session,
    );

    const allowedOnB = (
      await post(
        `/tenant/accounts/${twoUnitRes.tenant.id}/visitor-passes`,
        {
          unitId: uB.id,
          visitorName: 'Allowed On B',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        twoUnitRes.session,
      )
    ).data;
    expect(allowedOnB.id).toBeTruthy();

    // Test 11: property with blank threshold (restrictAmenitiesAfterDays = null) -> resident 40 days overdue still creates pass
    const { unit1: noThreshUnit } = await seedProperty('No Threshold Heights', 'NTH', {
      restrictAmenitiesAfterDays: null,
    });
    const noThreshRes = await createResidentSession(noThreshUnit.id, 'NoThresh');
    await createOverdueInvoice(noThreshRes.tenancy.id, 40, 300000);

    const noThreshPass = (
      await post(
        `/tenant/accounts/${noThreshRes.tenant.id}/visitor-passes`,
        {
          visitorName: 'No Thresh Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        noThreshRes.session,
      )
    ).data;
    expect(noThreshPass.id).toBeTruthy();
  });

  // ── Test 12: Settings save, read back, audit, and 422 validation ──

  it('saves, reads back, audits and validates arrearsPausesNewPasses and pausedPassesMessage (test 12)', async () => {
    const saved = await saveGateSettings({
      arrearsPausesNewPasses: true,
      pausedPassesMessage: '  Please visit the estate office.  ',
    });
    expect(saved.gate.arrearsPausesNewPasses).toBe(true);
    expect(saved.gate.pausedPassesMessage).toBe('Please visit the estate office.');

    const fetched = (await get('/organization')).data;
    expect(fetched.gate.arrearsPausesNewPasses).toBe(true);
    expect(fetched.gate.pausedPassesMessage).toBe('Please visit the estate office.');

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'organization.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect((audit?.after as any)?.gate).toMatchObject({
      arrearsPausesNewPasses: true,
      pausedPassesMessage: 'Please visit the estate office.',
    });

    // 200 chars with surrounding spaces passes (trimmed in validateGateSettings, not rejected by DTO)
    const msg200 = 'x'.repeat(200);
    const saved200 = await saveGateSettings({
      arrearsPausesNewPasses: true,
      pausedPassesMessage: `  ${msg200}  `,
    });
    expect(saved200.gate.pausedPassesMessage).toBe(msg200);

    // Invalid payloads -> 422
    const base = {
      walkInGuardWaitMinutes: 3,
      exportReasonRequired: false,
      privacyPolicyUrl: null,
      logRetentionMonths: 12,
      visitorPhotos: false,
      visitorPhotoDays: 30,
    };
    const badPayloads = [
      { ...base, arrearsPausesNewPasses: 'true', pausedPassesMessage: null },
      { ...base, arrearsPausesNewPasses: true, pausedPassesMessage: 123 },
      { ...base, arrearsPausesNewPasses: true, pausedPassesMessage: 'a'.repeat(201) },
      { ...base, pausedPassesMessage: null }, // missing arrearsPausesNewPasses
      { ...base, arrearsPausesNewPasses: true }, // missing pausedPassesMessage
    ];
    for (const gate of badPayloads) {
      await patch('/organization', { gate }, 422, owner);
    }
  });
});
