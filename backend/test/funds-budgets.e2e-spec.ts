import { decodeJwt } from 'jose';
import { vi } from 'vitest';
import { TokensService } from '../src/modules/auth/tokens.service.js';
import {
  acceptInvite,
  addMember,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  type Session,
  stepUp,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;

const AGENCY_OWNER = { email: 'funds-agency@example.invalid', phone: '+254700001621' };
const LANDLORD_OWNER = { email: 'funds-landlord@example.invalid', phone: '+254700001622' };
const HOST_OWNER = { email: 'funds-host@example.invalid', phone: '+254700001623' };

type Res = { status: number; body: any; text: string; headers: Record<string, any> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Phase 16 slice 2 — Estate funds, budgets, apportionment and closing bill on sale (e2e)', () => {
  let t: TestApp;
  let tokens: TokensService;
  let admin: Session;
  let agency: Session;
  let agencyOrgId: string;
  let landlordOrg: Session;
  let landlordOrgId: string;
  let hostOrg: Session;
  let hostOrgId: string;

  const post = async (
    s: Session,
    path: string,
    body: object = {},
    status = 201,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const put = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);

  const patch = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);

  async function mintSession(base: Session, orgId: string): Promise<Session> {
    const payload = decodeJwt(base.token);
    const signed = await tokens.signAccess({
      userId: base.body.user.id,
      orgId,
      sessionId: payload.sid as string,
      isPlatformAdmin: false,
    });
    return { ...base, token: signed.token };
  }

  /** Moves the simulated Nairobi date, extends refresh-token expiry, and re-signs active JWTs. */
  async function setClock(isoDay: string) {
    const now = new Date(`${isoDay}T09:00:00+03:00`);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    await t.prisma.refreshToken.updateMany({
      data: { expiresAt: new Date(now.getTime() + 90 * 86_400_000) },
    });
    agency = await mintSession(agency, agencyOrgId);
    landlordOrg = await mintSession(landlordOrg, landlordOrgId);
    hostOrg = await mintSession(hostOrg, hostOrgId);
  }

  beforeAll(async () => {
    t = await createTestApp();
    tokens = t.app.get(TokensService);
  });

  afterAll(async () => {
    vi.useRealTimers();
    await t?.close();
  });

  beforeEach(async () => {
    vi.useRealTimers();
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId: agencyOrgId, owner: agency } = await onboardOrg(t, admin, {
      name: 'Ridgeway Estates Management',
      kind: 'AGENCY',
      ownerEmail: AGENCY_OWNER.email,
      ownerPhone: AGENCY_OWNER.phone,
    }));
    ({ orgId: landlordOrgId, owner: landlordOrg } = await onboardOrg(t, admin, {
      name: 'Karen Self-Managed Estate',
      kind: 'LANDLORD',
      ownerEmail: LANDLORD_OWNER.email,
      ownerPhone: LANDLORD_OWNER.phone,
    }));
    ({ orgId: hostOrgId, owner: hostOrg } = await onboardOrg(t, admin, {
      name: 'Coast Stays Host',
      kind: 'HOST',
      ownerEmail: HOST_OWNER.email,
      ownerPhone: HOST_OWNER.phone,
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Shared 4-unit estate fixture required by the brief:
   * - Quotas: 40%, 30%, 20%, 10% (4000, 3000, 2000, 1000 bps)
   * - Different floor areas: 2000, 1500, 1100, 800 sq ft (total 5400 sq ft)
   * - Two unit types: 3 Bedroom (E1, E2) and 2 Bedroom (E3, E4)
   * - An owner on every unit (kind: OWNERSHIP)
   */
  async function setUpFourUnitEstate(opts: { startDate?: string } = {}) {
    const startDate = opts.startDate ?? '2025-11-01';

    const landlord = (
      await post(agency, '/landlords', {
        name: 'Ridgeway Owners Association',
        kind: 'COMPANY',
        phone: '+254712162000',
      })
    ).data;

    await post(agency, '/agreements', {
      landlordId: landlord.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 1000, // 10%
      commissionableLines: ['RENT', 'CHARGE'],
      remittanceDay: 25,
      lateFeeRecipient: 'AGENCY',
      startDate: '2025-01-01',
    });

    const type3Br = (await post(agency, '/unit-types', { name: '3 Bedroom' })).data;
    const type2Br = (await post(agency, '/unit-types', { name: '2 Bedroom' })).data;

    const estate = (
      await post(agency, '/properties', {
        name: 'Ridgeway Gardens',
        code: 'RWG',
        mode: 'ESTATE',
        landlordId: landlord.id,
      })
    ).data;

    const rental = (
      await post(agency, '/properties', {
        name: 'Plainview Rentals',
        code: 'PVR',
        mode: 'RENTAL',
        landlordId: landlord.id,
      })
    ).data;

    const e1 = (
      await post(agency, '/units', {
        propertyId: estate.id,
        number: 'E1',
        unitTypeId: type3Br.id,
        sizeSqft: 2000,
        rentAmount: KES(40_000),
      })
    ).data;
    const e2 = (
      await post(agency, '/units', {
        propertyId: estate.id,
        number: 'E2',
        unitTypeId: type3Br.id,
        sizeSqft: 1500,
        rentAmount: KES(35_000),
      })
    ).data;
    const e3 = (
      await post(agency, '/units', {
        propertyId: estate.id,
        number: 'E3',
        unitTypeId: type2Br.id,
        sizeSqft: 1100,
        rentAmount: KES(28_000),
      })
    ).data;
    const e4 = (
      await post(agency, '/units', {
        propertyId: estate.id,
        number: 'E4',
        unitTypeId: type2Br.id,
        sizeSqft: 800,
        rentAmount: KES(24_000),
      })
    ).data;

    const o1 = (
      await post(agency, `/units/${e1.id}/owners`, {
        quotaBps: 4000,
        tenant: { firstName: 'Alice', lastName: 'Owner', phone: '+254712162001' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o2 = (
      await post(agency, `/units/${e2.id}/owners`, {
        quotaBps: 3000,
        tenant: { firstName: 'Brian', lastName: 'Owner', phone: '+254712162002' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o3 = (
      await post(agency, `/units/${e3.id}/owners`, {
        quotaBps: 2000,
        tenant: { firstName: 'Clara', lastName: 'Owner', phone: '+254712162003' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o4 = (
      await post(agency, `/units/${e4.id}/owners`, {
        quotaBps: 1000,
        tenant: { firstName: 'David', lastName: 'Owner', phone: '+254712162004' },
        startDate,
        billingDay: 1,
      })
    ).data;

    const agencyUp = await stepUp(t, agency, AGENCY_OWNER.phone);
    const channel = (
      await post(
        agency,
        '/payment-channels',
        {
          kind: 'BANK_ACCOUNT',
          name: 'Estate Collection Account',
          bankName: 'Equity Bank',
          accountNumber: '0123456789',
        },
        201,
        { 'X-Step-Up': agencyUp },
      )
    ).data;

    return {
      landlord,
      estate,
      rental,
      unitTypes: { type3Br, type2Br },
      units: { e1, e2, e3, e4 },
      owners: { o1, o2, o3, o4 },
      channel,
    };
  }

  it('1. creates, renames and archives funds, and enforces rental (422), host (409), duplicate name (409), in-use archive (409), and mode-switch (409) guards', async () => {
    await setClock('2026-03-10');
    const f = await setUpFourUnitEstate();

    // Create, rename, and archive an unused fund.
    const reserve = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Reserve Fund',
        kind: 'RESERVE',
      })
    ).data;
    expect(reserve).toMatchObject({
      propertyId: f.estate.id,
      name: 'Reserve Fund',
      kind: 'RESERVE',
      status: 'ACTIVE',
      balance: 0,
    });

    const renamed = (await patch(agency, `/funds/${reserve.id}`, { name: 'Major Repairs Reserve' }))
      .data;
    expect(renamed.name).toBe('Major Repairs Reserve');

    const archived = (await patch(agency, `/funds/${reserve.id}`, { archive: true })).data;
    expect(archived.status).toBe('INACTIVE');

    // Fund on a RENTAL property -> 422.
    await post(
      agency,
      '/funds',
      { propertyId: f.rental.id, name: 'Illegal Fund', kind: 'OPERATING' },
      422,
    );

    // Host organisation -> 409.
    const hostProp = (await post(hostOrg, '/properties', { name: 'Diani Villa', code: 'DNV' }))
      .data;
    const hostErr = await post(
      hostOrg,
      '/funds',
      { propertyId: hostProp.id, name: 'Villa Fund', kind: 'OPERATING' },
      409,
    );
    expect(hostErr.error.code).toBe('HOST_ORG_NO_FUNDS');
    await get(hostOrg, '/funds', 409);

    // Duplicate fund name on the same property -> 409.
    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    const dupErr = await post(
      agency,
      '/funds',
      { propertyId: f.estate.id, name: 'Operating Fund', kind: 'SINKING' },
      409,
    );
    expect(dupErr.error.code).toBe('NAME_TAKEN');

    // Save a budget on Operating Fund -> archiving it while a current budget/charge uses it -> 409.
    await put(agency, `/funds/${operating.id}/budgets/2026`, {
      amount: KES(120_000),
      basis: 'QUOTA',
      everyMonths: 1,
    });
    const inUseErr = await patch(agency, `/funds/${operating.id}`, { archive: true }, 409);
    expect(inUseErr.error.code).toBe('FUND_IN_USE');

    // Switching an estate property with no owners/charges but an active fund to RENTAL -> 409 PROPERTY_HAS_FUNDS.
    const emptySectional = (
      await post(landlordOrg, '/properties', {
        name: 'Kilimani Sectional',
        code: 'KLS',
        mode: 'SECTIONAL',
      })
    ).data;
    const secFund = (
      await post(landlordOrg, '/funds', {
        propertyId: emptySectional.id,
        name: 'Sinking Fund',
        kind: 'SINKING',
      })
    ).data;
    const switchErr = await patch(
      landlordOrg,
      `/properties/${emptySectional.id}`,
      { mode: 'RENTAL' },
      409,
    );
    expect(switchErr.error.code).toBe('PROPERTY_HAS_FUNDS');

    // Once the fund is archived, switching to RENTAL succeeds.
    await patch(landlordOrg, `/funds/${secFund.id}`, { archive: true }, 200);
    const switched = (
      await patch(landlordOrg, `/properties/${emptySectional.id}`, { mode: 'RENTAL' }, 200)
    ).data;
    expect(switched.mode).toBe('RENTAL');
  });

  it('2. previews and saves budgets across all 4 bases with largest-remainder rounding, validates missing unit data (422), and creates one FIXED owner charge', async () => {
    await setClock('2025-12-10');
    const f = await setUpFourUnitEstate();

    const fund = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;

    // 1. QUOTA preview with uneven total: 100,000 cents/yr -> monthly periodTotal = 8,333 cents.
    // 40/30/20/10% -> remainders 0.2, 0.9, 0.6, 0.3 -> E2 (+1) and E3 (+1) get the 2 leftover cents!
    const quotaPreview = (
      await post(
        agency,
        `/funds/${fund.id}/budgets/preview`,
        { amount: 100_000, basis: 'QUOTA', everyMonths: 1, year: 2026 },
        200,
      )
    ).data;
    expect(quotaPreview.periodTotal).toBe(8_333);
    expect(quotaPreview.rows.map((r: any) => [r.unitNumber, r.amount])).toEqual([
      ['E1', 3_333],
      ['E2', 2_500],
      ['E3', 1_667],
      ['E4', 833],
    ]);
    expect(quotaPreview.rows.reduce((s: number, r: any) => s + r.amount, 0)).toBe(
      quotaPreview.periodTotal,
    );

    // 2. FLOOR_AREA preview (2000, 1500, 1100, 800 = 5400 sqft) with uneven total 100,000 cents/yr.
    const areaPreview = (
      await post(
        agency,
        `/funds/${fund.id}/budgets/preview`,
        { amount: 100_000, basis: 'FLOOR_AREA', everyMonths: 1, year: 2026 },
        200,
      )
    ).data;
    expect(areaPreview.periodTotal).toBe(8_333);
    expect(areaPreview.rows.reduce((s: number, r: any) => s + r.amount, 0)).toBe(8_333);

    // 3. EQUAL preview across 4 units: 8,333 / 4 = 2083 rem 1 -> [2084, 2083, 2083, 2083].
    const equalPreview = (
      await post(
        agency,
        `/funds/${fund.id}/budgets/preview`,
        { amount: 100_000, basis: 'EQUAL', everyMonths: 1, year: 2026 },
        200,
      )
    ).data;
    expect(equalPreview.rows.map((r: any) => r.amount)).toEqual([2_084, 2_083, 2_083, 2_083]);
    expect(equalPreview.rows.reduce((s: number, r: any) => s + r.amount, 0)).toBe(8_333);

    // 4. UNIT_TYPE preview: 3BR = KES 6,000/qtr, 2BR = KES 4,000/qtr (quarterly -> 4 periods/yr).
    const typePreview = (
      await post(
        agency,
        `/funds/${fund.id}/budgets/preview`,
        {
          basis: 'UNIT_TYPE',
          everyMonths: 3,
          unitTypeAmounts: {
            [f.unitTypes.type3Br.id]: KES(6_000),
            [f.unitTypes.type2Br.id]: KES(4_000),
          },
          year: 2026,
        },
        200,
      )
    ).data;
    expect(typePreview.periodTotal).toBe(KES(20_000)); // 2*6k + 2*4k
    expect(typePreview.yearlyAmount).toBe(KES(80_000)); // * 4 quarters

    // Missing UNIT_TYPE amount -> 422 naming units.
    const missingTypeErr = await post(
      agency,
      `/funds/${fund.id}/budgets/preview`,
      {
        basis: 'UNIT_TYPE',
        everyMonths: 1,
        unitTypeAmounts: { [f.unitTypes.type3Br.id]: KES(6_000) },
      },
      422,
    );
    expect(missingTypeErr.error.message).toContain('E3');
    expect(missingTypeErr.error.message).toContain('E4');

    // Add unit E5 without sizeSqft and with an owner missing quotaBps -> test QUOTA and FLOOR_AREA 422s.
    const e5 = (
      await post(agency, '/units', {
        propertyId: f.estate.id,
        number: 'E5',
        unitTypeId: f.unitTypes.type2Br.id,
        rentAmount: KES(20_000),
      })
    ).data;
    await post(agency, `/units/${e5.id}/owners`, {
      tenant: { firstName: 'Eve', lastName: 'NoQuota', phone: '+254712162005' },
      startDate: '2025-11-01',
      billingDay: 1,
    });

    const missingQuotaErr = await post(
      agency,
      `/funds/${fund.id}/budgets/preview`,
      { amount: KES(120_000), basis: 'QUOTA', everyMonths: 1 },
      422,
    );
    expect(missingQuotaErr.error.message).toContain('E5');

    const missingAreaErr = await post(
      agency,
      `/funds/${fund.id}/budgets/preview`,
      { amount: KES(120_000), basis: 'FLOOR_AREA', everyMonths: 1 },
      422,
    );
    expect(missingAreaErr.error.message).toContain('E5');

    // Mark E5 inactive so active units E1..E4 remain valid, then save quarterly QUOTA budget.
    await patch(agency, `/units/${e5.id}`, { status: 'INACTIVE' });

    const saved = (
      await put(agency, `/funds/${fund.id}/budgets/2026`, {
        amount: KES(120_000),
        basis: 'QUOTA',
        everyMonths: 3,
      })
    ).data;
    expect(saved).toMatchObject({
      fundId: fund.id,
      year: 2026,
      amount: KES(120_000),
      basis: 'QUOTA',
      everyMonths: 3,
      fromPeriod: '2026-01',
    });

    const charges = (await get(agency, `/charge-types?propertyId=${f.estate.id}`)).data;
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      id: saved.chargeTypeId,
      name: 'Operating Fund contribution',
      kind: 'FIXED',
      amount: null,
      billTo: 'OWNER',
      fundId: fund.id,
      everyMonths: 3,
      isBudgetDriven: true,
    });

    // Audit entry records year, basis, total and unitCount only.
    const auditRow = await t.prisma.auditLog.findFirstOrThrow({
      where: { orgId: agencyOrgId, action: 'fund.budget_save', entityId: fund.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(auditRow.after).toEqual({
      year: 2026,
      basis: 'QUOTA',
      total: String(KES(120_000)),
      unitCount: 4,
    });
  });

  it('3. bills owners from budgets, honours quarterly months, skips post-budget units, updates from next period only, and keeps current-year monthly billing when next-year quarterly budget is saved', async () => {
    await setClock('2025-12-15');
    const f = await setUpFourUnitEstate();

    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    const sinking = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Sinking Fund',
        kind: 'SINKING',
      })
    ).data;

    // Monthly 2026 Operating budget: KES 120,000/yr -> KES 10,000/mo -> E1 4k, E2 3k, E3 2k, E4 1k.
    const op2026 = (
      await put(agency, `/funds/${operating.id}/budgets/2026`, {
        amount: KES(120_000),
        basis: 'QUOTA',
        everyMonths: 1,
      })
    ).data;

    // Quarterly 2026 Sinking budget: KES 40,000/yr -> KES 10,000/quarter EQUAL -> KES 2,500 each.
    await put(agency, `/funds/${sinking.id}/budgets/2026`, {
      amount: KES(40_000),
      basis: 'EQUAL',
      everyMonths: 3,
    });

    // Add a 5th unit E5 with an owner AFTER saving both 2026 budgets -> E5 has no ChargeUnitAmount rows.
    const e5 = (
      await post(agency, '/units', {
        propertyId: f.estate.id,
        number: 'E5',
        rentAmount: KES(20_000),
      })
    ).data;
    const o5 = (
      await post(agency, `/units/${e5.id}/owners`, {
        quotaBps: 1000,
        tenant: { firstName: 'Frank', lastName: 'NewOwner', phone: '+254712162099' },
        startDate: '2025-12-20',
        billingDay: 1,
      })
    ).data;

    // January 2026: bills BOTH monthly Operating AND quarterly Sinking on E1..E4; E5 gets no invoice!
    await setClock('2026-01-05');
    await post(agency, '/invoices/run', { date: '2026-01-01' }, 200);

    const janInvoices = (await get(agency, `/invoices?propertyId=${f.estate.id}&period=2026-01`))
      .data as any[];
    expect(janInvoices).toHaveLength(4);
    expect(janInvoices.some((i) => i.tenancyId === o5.id)).toBe(false);

    const e1Jan = (
      await get(agency, `/invoices/${janInvoices.find((i) => i.tenancyId === f.owners.o1.id).id}`)
    ).data;
    expect(e1Jan.lines.map((l: any) => [l.description, l.amount])).toEqual([
      ['Operating Fund contribution — January 2026', KES(4_000)],
      ['Sinking Fund contribution — January 2026', KES(2_500)],
    ]);

    // February 2026: Operating bills monthly; Sinking (quarterly) does NOT bill in Feb; E5 still unbilled.
    await setClock('2026-02-05');
    await post(agency, '/invoices/run', { date: '2026-02-01' }, 200);
    const febE1List = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-02`))
      .data as any[];
    expect(febE1List).toHaveLength(1);
    const e1Feb = (await get(agency, `/invoices/${febE1List[0].id}`)).data;
    expect(e1Feb.lines.map((l: any) => [l.description, l.amount])).toEqual([
      ['Operating Fund contribution — February 2026', KES(4_000)],
    ]);
    expect((await get(agency, `/invoices?tenancyId=${o5.id}&period=2026-02`)).data).toHaveLength(0);

    // April, July, October bill the quarterly Sinking Fund; May does not.
    await setClock('2026-04-05');
    await post(agency, '/invoices/run', { date: '2026-04-01' }, 200);
    const aprE1Id = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-04`))
      .data[0].id;
    expect((await get(agency, `/invoices/${aprE1Id}`)).data.lines).toHaveLength(2);

    await setClock('2026-05-10');
    await post(agency, '/invoices/run', { date: '2026-05-01' }, 200);
    const mayE1Id = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-05`))
      .data[0].id;
    expect((await get(agency, `/invoices/${mayE1Id}`)).data.lines).toHaveLength(1);

    // Mid-year budget change in May 2026 (2026-05-10): double Operating Fund to KES 240,000/yr (EQUAL across 5 active units = KES 4,000/mo each).
    // Takes effect from 2026-06; issued Jan..May invoices remain untouched!
    await put(agency, `/funds/${operating.id}/budgets/2026`, {
      amount: KES(240_000),
      basis: 'EQUAL',
      everyMonths: 1,
    });
    expect((await get(agency, `/invoices/${mayE1Id}`)).data.total).toBe(KES(4_000));
    const e4MayId = (await get(agency, `/invoices?tenancyId=${f.owners.o4.id}&period=2026-05`))
      .data[0].id;
    expect((await get(agency, `/invoices/${e4MayId}`)).data.total).toBe(KES(1_000)); // still old amount!

    // June 2026: new EQUAL amounts (KES 4,000 each across all 5 active units, including E5!) take effect.
    await setClock('2026-06-05');
    await post(agency, '/invoices/run', { date: '2026-06-01' }, 200);
    const e4JunId = (await get(agency, `/invoices?tenancyId=${f.owners.o4.id}&period=2026-06`))
      .data[0].id;
    expect((await get(agency, `/invoices/${e4JunId}`)).data.total).toBe(KES(4_000));
    expect((await get(agency, `/invoices?tenancyId=${o5.id}&period=2026-06`)).data).toHaveLength(1);

    // July & October 2026 also include quarterly Sinking for E1..E4.
    await setClock('2026-07-05');
    await post(agency, '/invoices/run', { date: '2026-07-01' }, 200);
    const julE1Id = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-07`))
      .data[0].id;
    expect((await get(agency, `/invoices/${julE1Id}`)).data.lines).toHaveLength(2);

    await setClock('2026-10-15');
    await post(agency, '/invoices/run', { date: '2026-10-01' }, 200);
    const octE1Id = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-10`))
      .data[0].id;
    expect((await get(agency, `/invoices/${octE1Id}`)).data.lines).toHaveLength(2);

    // User Change #1: While still in 2026 (2026-10-15), save a QUARTERLY 2027 budget on Operating Fund
    // (which has a MONTHLY 2026 budget and reuses the same ChargeType).
    const op2027 = (
      await put(agency, `/funds/${operating.id}/budgets/2027`, {
        amount: KES(100_000), // KES 25,000 / quarter -> KES 5,000 per unit across 5 units
        basis: 'EQUAL',
        everyMonths: 3,
      })
    ).data;
    expect(op2027.chargeTypeId).toBe(op2026.chargeTypeId);

    // Remaining 2026 months (Nov & Dec 2026) MUST still bill Operating Fund MONTHLY!
    await setClock('2026-11-05');
    await post(agency, '/invoices/run', { date: '2026-11-01' }, 200);
    const novE1 = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-11`))
      .data as any[];
    expect(novE1).toHaveLength(1);
    expect(novE1[0].total).toBe(KES(4_000));

    await setClock('2026-12-05');
    await post(agency, '/invoices/run', { date: '2026-12-01' }, 200);
    const decE1 = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-12`))
      .data as any[];
    expect(decE1).toHaveLength(1);
    expect(decE1[0].total).toBe(KES(4_000));

    // In 2027, Operating Fund switches to QUARTERLY (Jan billed at KES 5,000, Feb not billed;
    // Sinking Fund has no 2027 budget so it stops after Dec 2026!).
    await setClock('2027-01-05');
    await post(agency, '/invoices/run', { date: '2027-01-01' }, 200);
    const jan27E1List = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2027-01`))
      .data as any[];
    expect(jan27E1List).toHaveLength(1);
    const jan27E1 = (await get(agency, `/invoices/${jan27E1List[0].id}`)).data;
    expect(jan27E1.lines.map((l: any) => [l.description, l.amount])).toEqual([
      ['Operating Fund contribution — January 2027', KES(5_000)],
    ]);

    await setClock('2027-02-05');
    await post(agency, '/invoices/run', { date: '2027-02-01' }, 200);
    expect(
      (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2027-02`)).data,
    ).toHaveLength(0);
  });

  it('4. credits funds via waterfall on partial/full/multi-fund payments, reverses on reversal, handles voiding paid invoices safely, and credits funds when earlier overpayment credit settles a new invoice', async () => {
    await setClock('2025-12-15');
    const f = await setUpFourUnitEstate();

    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    const sinking = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Sinking Fund',
        kind: 'SINKING',
      })
    ).data;

    // Non-fund charge ("Admin Levy", sorted first alphabetically -> position 0: KES 2,000)
    await post(agency, '/charge-types', {
      propertyId: f.estate.id,
      name: 'Admin Levy',
      kind: 'FIXED',
      amount: KES(2_000),
      billTo: 'OWNER',
    });
    // Operating Fund (position 1 on E1: 40% of 10,000 = KES 4,000; on E2: KES 3,000)
    await put(agency, `/funds/${operating.id}/budgets/2026`, {
      amount: KES(120_000),
      basis: 'QUOTA',
      everyMonths: 1,
    });
    // Sinking Fund (position 2 on E1: 40% of 5,000 = KES 2,000; on E2: KES 1,500)
    await put(agency, `/funds/${sinking.id}/budgets/2026`, {
      amount: KES(60_000),
      basis: 'QUOTA',
      everyMonths: 1,
    });

    await setClock('2026-01-05');
    await post(agency, '/invoices/run', { date: '2026-01-01' }, 200);

    const e1Inv = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-01`))
      .data[0];
    // Total on E1 = Admin 2,000 + Operating 4,000 + Sinking 2,000 = KES 8,000.
    expect(e1Inv.total).toBe(KES(8_000));

    const fundBalances = async () => {
      const list = (await get(agency, `/funds?propertyId=${f.estate.id}`)).data as any[];
      return {
        op: list.find((x) => x.id === operating.id).balance,
        sink: list.find((x) => x.id === sinking.id).balance,
      };
    };

    // 1) Partial payment of KES 3,500 -> Admin gets 2,000, Operating gets 1,500, Sinking gets 0.
    const pay1 = (
      await post(agency, '/payments', {
        tenantId: f.owners.o1.tenant.id,
        channelId: f.channel.id,
        amount: KES(3_500),
        reference: 'REF-PART-1',
        receivedAt: '2026-01-05',
      })
    ).data;
    expect(await fundBalances()).toEqual({ op: KES(1_500), sink: 0 });

    // 2) Paying the remaining KES 4,500 splits across Operating (+2,500) and Sinking (+2,000)!
    const pay2 = (
      await post(agency, '/payments', {
        tenantId: f.owners.o1.tenant.id,
        channelId: f.channel.id,
        amount: KES(4_500),
        reference: 'REF-PART-2',
        receivedAt: '2026-01-05',
      })
    ).data;
    expect(await fundBalances()).toEqual({ op: KES(4_000), sink: KES(2_000) });

    // 3) Attempting to void a paid invoice directly is refused with 409 INVOICE_SETTLED; fund balances stay intact.
    const voidSettled = await post(
      agency,
      `/invoices/${e1Inv.id}/void`,
      { reason: 'Mistaken bill' },
      409,
    );
    expect(voidSettled.error.code).toBe('INVOICE_SETTLED');
    expect(await fundBalances()).toEqual({ op: KES(4_000), sink: KES(2_000) });

    // 4) Reversing pay2 takes back Operating (-2,500) and Sinking (-2,000); reversing pay1 takes back Operating (-1,500);
    //    then voiding the invoice succeeds and leaves both funds at 0!
    await post(agency, `/payments/${pay2.id}/reverse`, { reason: 'Wrong reference' }, 200);
    expect(await fundBalances()).toEqual({ op: KES(1_500), sink: 0 });

    await post(agency, `/payments/${pay1.id}/reverse`, { reason: 'Wrong reference' }, 200);
    expect(await fundBalances()).toEqual({ op: 0, sink: 0 });

    await post(agency, `/invoices/${e1Inv.id}/void`, { reason: 'Void after reversal' }, 200);
    expect(await fundBalances()).toEqual({ op: 0, sink: 0 });

    // 5) User Change #2: Owner E2 overpays in January -> credit balance pays E2's February invoice on issue -> funds get their exact shares!
    // E2's Jan invoice = Admin 2,000 + Operating 3,000 + Sinking 1,500 = KES 6,500.
    // E2 pays KES 13,000 -> Jan settled (Operating +3,000, Sinking +1,500) and KES 6,500 remains as unallocated credit.
    await post(agency, '/payments', {
      tenantId: f.owners.o2.tenant.id,
      channelId: f.channel.id,
      amount: KES(13_000),
      reference: 'REF-OVERPAY-E2',
      receivedAt: '2026-01-05',
    });
    expect(await fundBalances()).toEqual({ op: KES(3_000), sink: KES(1_500) });
    expect((await get(agency, `/tenants/${f.owners.o2.tenant.id}`)).data.creditBalance).toBe(
      KES(6_500),
    );

    // Issue February 2026 invoices -> E2's Feb invoice (KES 6,500) is immediately settled from credit,
    // adding another +KES 3,000 to Operating and +KES 1,500 to Sinking!
    await setClock('2026-02-05');
    await post(agency, '/invoices/run', { date: '2026-02-01' }, 200);
    const e2Feb = (await get(agency, `/invoices?tenancyId=${f.owners.o2.id}&period=2026-02`))
      .data[0];
    expect(e2Feb.status).toBe('PAID');
    // Note: E1, E3, E4 had no credit, so only E2's Feb invoice was paid -> Operating = 3k + 3k = 6k, Sinking = 1.5k + 1.5k = 3k!
    expect(await fundBalances()).toEqual({ op: KES(6_000), sink: KES(3_000) });
  });

  it('5. tracks expenses paid from a fund (create, amount edit, fund move, void, recurring generation) and rejects wrong-property or rental funds (422)', async () => {
    await setClock('2026-03-10');
    const f = await setUpFourUnitEstate();

    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    const sinking = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Sinking Fund',
        kind: 'SINKING',
      })
    ).data;
    const otherEstate = (
      await post(agency, '/properties', {
        name: 'Second Estate',
        code: 'SCE',
        mode: 'ESTATE',
        landlordId: f.landlord.id,
      })
    ).data;
    const otherFund = (
      await post(agency, '/funds', {
        propertyId: otherEstate.id,
        name: 'Other Operating',
        kind: 'OPERATING',
      })
    ).data;

    const balances = async () => {
      const list = (await get(agency, `/funds?propertyId=${f.estate.id}`)).data as any[];
      return {
        op: list.find((x) => x.id === operating.id).balance,
        sink: list.find((x) => x.id === sinking.id).balance,
      };
    };

    // 1) Create expense paid from Operating Fund -> lowers balance.
    const exp = (
      await post(agency, '/expenses', {
        propertyId: f.estate.id,
        fundId: operating.id,
        category: 'REPAIRS',
        name: 'Gate motor repair',
        amount: KES(5_000),
        incurredOn: '2026-03-05',
      })
    ).data;
    expect(exp.fundId).toBe(operating.id);
    expect(await balances()).toEqual({ op: -KES(5_000), sink: 0 });

    // 2) Edit amount to KES 6,500 -> moves the difference (-1,500).
    await patch(agency, `/expenses/${exp.id}`, { amount: KES(6_500) });
    expect(await balances()).toEqual({ op: -KES(6_500), sink: 0 });

    // 3) Move expense to Sinking Fund -> Operating returns to 0, Sinking becomes -6,500.
    await patch(agency, `/expenses/${exp.id}`, { fundId: sinking.id });
    expect(await balances()).toEqual({ op: 0, sink: -KES(6_500) });

    // 4) Void the expense -> Sinking restored to 0.
    await post(agency, `/expenses/${exp.id}/void`, { reason: 'Duplicate supplier invoice' }, 200);
    expect(await balances()).toEqual({ op: 0, sink: 0 });

    // 5) Fund from another property -> 422; fund on a RENTAL property -> 422.
    await post(
      agency,
      '/expenses',
      {
        propertyId: f.estate.id,
        fundId: otherFund.id,
        category: 'CLEANING',
        name: 'Wrong fund',
        amount: KES(1_000),
        incurredOn: '2026-03-05',
      },
      422,
    );
    await post(
      agency,
      '/expenses',
      {
        propertyId: f.rental.id,
        fundId: operating.id,
        category: 'CLEANING',
        name: 'Rental with fund',
        amount: KES(1_000),
        incurredOn: '2026-03-05',
      },
      422,
    );

    // 6) Recurring expense with a fund copies fundId to generated expenses and deducts from the fund.
    const rec = (
      await post(agency, '/recurring-expenses', {
        propertyId: f.estate.id,
        fundId: operating.id,
        category: 'SECURITY',
        name: 'Estate night guards',
        amount: KES(18_000),
        everyMonths: 1,
        startDate: '2026-03-01',
      })
    ).data;
    expect(rec.fundId).toBe(operating.id);

    const runRes = (await post(agency, '/recurring-expenses/run', {}, 200)).data;
    expect(runRes.created).toBe(1);

    const generated = (await get(agency, `/expenses?propertyId=${f.estate.id}`)).data as any[];
    expect(generated[0]).toMatchObject({
      recurringExpenseId: rec.id,
      fundId: operating.id,
      amount: KES(18_000),
    });
    expect(await balances()).toEqual({ op: -KES(18_000), sink: 0 });
  });

  it('6. records audited adjustments (requiring memo), computes opening/running/closing statement balances across date ranges, exports CSV, and allows negative balances', async () => {
    await setClock('2025-12-20');
    const f = await setUpFourUnitEstate();

    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    await put(agency, `/funds/${operating.id}/budgets/2026`, {
      amount: KES(120_000),
      basis: 'QUOTA',
      everyMonths: 1,
    });

    // Missing / blank memo -> 422.
    await post(
      agency,
      `/funds/${operating.id}/adjustments`,
      { amount: KES(50_000), date: '2026-01-01', memo: '   ' },
      422,
    );

    // Opening-balance adjustment on 2026-01-01 (+KES 50,000), audited as fund.adjust.
    await setClock('2026-01-02');
    const adj = (
      await post(agency, `/funds/${operating.id}/adjustments`, {
        amount: KES(50_000),
        date: '2026-01-01',
        memo: 'Opening balance brought forward',
      })
    ).data;
    expect(adj.balance).toBe(KES(50_000));

    const auditAdj = await t.prisma.auditLog.findFirstOrThrow({
      where: { orgId: agencyOrgId, action: 'fund.adjust', entityId: operating.id },
    });
    expect(auditAdj.after).toMatchObject({
      amount: String(KES(50_000)),
      date: '2026-01-01',
      memo: 'Opening balance brought forward',
    });

    // Contribution in Feb 2026 (+KES 4,000 from E1) and a large expense in Mar 2026 (-KES 70,000 -> negative balance -KES 16,000).
    await setClock('2026-02-10');
    await post(agency, '/invoices/run', { date: '2026-02-01' }, 200);
    const e1Feb = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&period=2026-02`))
      .data[0];
    await post(agency, '/payments', {
      tenantId: f.owners.o1.tenant.id,
      channelId: f.channel.id,
      amount: KES(4_000),
      reference: 'STMT-PAY-1',
      receivedAt: '2026-02-10',
    });

    await setClock('2026-03-15');
    await post(agency, '/expenses', {
      propertyId: f.estate.id,
      fundId: operating.id,
      category: 'REPAIRS',
      name: 'Borehole pump overhaul',
      amount: KES(70_000),
      incurredOn: '2026-03-15',
    });

    // Query statement for 2026-02-01..2026-03-31: opening = +50,000, running = +54,000 then -16,000, closing = -16,000.
    const stmt = (
      await get(agency, `/funds/${operating.id}/statement?from=2026-02-01&to=2026-03-31`)
    ).data;
    expect(stmt.openingBalance).toBe(KES(50_000));
    expect(stmt.closingBalance).toBe(-KES(16_000));
    expect(stmt.entries).toHaveLength(2);
    expect(stmt.entries[0]).toMatchObject({
      date: '2026-02-10',
      kind: 'CONTRIBUTION',
      description: `Invoice ${e1Feb.number} (Unit E1)`,
      amount: KES(4_000),
      balance: KES(54_000),
    });
    expect(stmt.entries[1]).toMatchObject({
      date: '2026-03-15',
      kind: 'EXPENSE',
      description: 'Borehole pump overhaul',
      amount: -KES(70_000),
      balance: -KES(16_000),
    });

    // CSV export works and contains opening, entries, and negative closing balance.
    const csvRes = await t
      .http()
      .get(`/api/v1/funds/${operating.id}/statement?from=2026-02-01&to=2026-03-31&format=csv`)
      .set(auth(agency))
      .expect(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('Opening balance');
    expect(csvRes.text).toContain(`Invoice ${e1Feb.number} (Unit E1)`);
    expect(csvRes.text).toContain('Borehole pump overhaul');
    expect(csvRes.text).toContain('-16000.00');
  });

  it('7. previews and issues a seller closing bill on an ended ownership (including handover-day reading), excludes it from the buyer invoice, rejects active ownerships (409), and updates FINAL_BILLS_PENDING', async () => {
    await setClock('2026-06-15');
    const f = await setUpFourUnitEstate({ startDate: '2026-01-01' });

    const water = (
      await post(agency, '/charge-types', {
        propertyId: f.estate.id,
        name: 'Estate Borehole Water',
        kind: 'METERED',
        unitRate: KES(150),
        unitLabel: 'm³',
        billTo: 'OCCUPANT_OR_OWNER',
      })
    ).data;
    await post(agency, '/charge-types', {
      propertyId: f.estate.id,
      name: 'Service Charge',
      kind: 'FIXED',
      amount: KES(3_000),
      billTo: 'OWNER',
    });
    const meterE1 = (
      await post(agency, '/meters', {
        unitId: f.units.e1.id,
        chargeTypeId: water.id,
        serialNo: 'MTR-SALE-E1',
        initialReading: '100',
      })
    ).data;

    // Active ownership -> 409 OWNERSHIP_TENANCY on preview and issue.
    const activePreviewErr = await get(
      agency,
      `/tenancies/${f.owners.o1.id}/final-bill/preview`,
      409,
    );
    expect(activePreviewErr.error.code).toBe('OWNERSHIP_TENANCY');
    const activeIssueErr = await post(agency, `/tenancies/${f.owners.o1.id}/final-bill`, {}, 409);
    expect(activeIssueErr.error.code).toBe('OWNERSHIP_TENANCY');

    // End E1's ownership on handover day 2026-06-15 and take a meter reading on that handover day (100 -> 114 = 14 m³ * 150 = KES 2,100).
    await post(
      agency,
      `/tenancies/${f.owners.o1.id}/end-ownership`,
      { endDate: '2026-06-15' },
      200,
    );
    await put(agency, '/meter-readings', {
      period: '2026-06',
      readings: [{ meterId: meterE1.id, current: '114' }],
    });

    // Dashboard FINAL_BILLS_PENDING and GET /tenancies?finalBill=pending include the ended ownership!
    const dashBefore = (await get(agency, '/reports/dashboard')).data;
    const pendingBefore = dashBefore.actions.find((a: any) => a.kind === 'FINAL_BILLS_PENDING');
    expect(pendingBefore).toMatchObject({ kind: 'FINAL_BILLS_PENDING', count: 1 });
    const pendingList = (await get(agency, '/tenancies?finalBill=pending')).data as any[];
    expect(pendingList.map((x) => x.id)).toContain(f.owners.o1.id);

    // Preview and issue the seller's closing bill.
    const preview = (await get(agency, `/tenancies/${f.owners.o1.id}/final-bill/preview`)).data;
    expect(preview.total).toBe(KES(2_100));
    expect(preview.lines).toHaveLength(1);

    const issued = (await post(agency, `/tenancies/${f.owners.o1.id}/final-bill`, {}, 200)).data;
    expect(issued.invoice.total).toBe(KES(2_100));

    // Pending count drops once issued.
    const dashAfter = (await get(agency, '/reports/dashboard')).data;
    expect(dashAfter.actions.find((a: any) => a.kind === 'FINAL_BILLS_PENDING')).toBeUndefined();

    // New buyer takes ownership on 2026-06-16 (billingDay 20) -> June invoice run bills Service Charge only, NOT the handover reading!
    const buyer = (
      await post(agency, `/units/${f.units.e1.id}/owners`, {
        quotaBps: 4000,
        tenant: { firstName: 'Grace', lastName: 'Buyer', phone: '+254712162077' },
        startDate: '2026-06-16',
        billingDay: 20,
      })
    ).data;

    await setClock('2026-06-20');
    await post(agency, '/invoices/run', { date: '2026-06-20' }, 200);
    const buyerInvSummary = (await get(agency, `/invoices?tenancyId=${buyer.id}&period=2026-06`))
      .data[0];
    const buyerInv = (await get(agency, `/invoices/${buyerInvSummary.id}`)).data;
    expect(buyerInv.lines.map((l: any) => [l.description, l.amount])).toEqual([
      ['Service Charge — June 2026', KES(3_000)],
    ]);
  });

  it('8. shows FUND_BUDGET_MISSING from 1 December only for funds with a current-year budget and none for next year, and clears it once next year is saved', async () => {
    await setClock('2026-11-20');
    const f = await setUpFourUnitEstate();

    // Fund A has a 2026 budget; Fund B is active with NO 2026 budget (User Change #3).
    const fundWithBudget = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    await post(agency, '/funds', {
      propertyId: f.estate.id,
      name: 'Unbudgeted Reserve',
      kind: 'RESERVE',
    });

    await put(agency, `/funds/${fundWithBudget.id}/budgets/2026`, {
      amount: KES(120_000),
      basis: 'QUOTA',
      everyMonths: 1,
    });

    // On 30 November 2026 -> FUND_BUDGET_MISSING does NOT appear yet.
    await setClock('2026-11-30');
    const novDash = (await get(agency, '/reports/dashboard')).data;
    expect(novDash.actions.find((a: any) => a.kind === 'FUND_BUDGET_MISSING')).toBeUndefined();

    // On 1 December 2026 -> FUND_BUDGET_MISSING appears with count 1 (Fund B without 2026 budget is excluded!), linking to Fund A.
    await setClock('2026-12-01');
    const decDash = (await get(agency, '/reports/dashboard')).data;
    expect(decDash.actions.find((a: any) => a.kind === 'FUND_BUDGET_MISSING')).toEqual({
      kind: 'FUND_BUDGET_MISSING',
      count: 1,
      propertyId: f.estate.id,
      fundId: fundWithBudget.id,
    });

    // Save 2027's budget on Fund A -> FUND_BUDGET_MISSING disappears!
    await put(agency, `/funds/${fundWithBudget.id}/budgets/2027`, {
      amount: KES(132_000),
      basis: 'QUOTA',
      everyMonths: 1,
    });
    const clearedDash = (await get(agency, '/reports/dashboard')).data;
    expect(clearedDash.actions.find((a: any) => a.kind === 'FUND_BUDGET_MISSING')).toBeUndefined();
  });

  it('9. credits both the agency landlord ledger (collection less commission) and the fund ledger when an owner pays a fund contribution in an agency organisation', async () => {
    await setClock('2025-12-15');
    const f = await setUpFourUnitEstate();

    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;
    await put(agency, `/funds/${operating.id}/budgets/2026`, {
      amount: KES(120_000), // E1 = KES 4,000/mo
      basis: 'QUOTA',
      everyMonths: 1,
    });

    await setClock('2026-01-05');
    await post(agency, '/invoices/run', { date: '2026-01-01' }, 200);
    await post(agency, '/payments', {
      tenantId: f.owners.o1.tenant.id,
      channelId: f.channel.id,
      amount: KES(4_000),
      reference: 'AGY-FUND-1',
      receivedAt: '2026-01-05',
    });

    // Fund ledger has +KES 4,000 contribution.
    const funds = (await get(agency, `/funds?propertyId=${f.estate.id}`)).data;
    expect(funds[0].balance).toBe(KES(4_000));

    // Landlord ledger has COLLECTION +KES 4,000 and 10% COMMISSION -KES 400 -> PAYABLE = KES 3,600.
    const account = (await get(agency, `/landlords/${f.landlord.id}/account`)).data;
    expect(account.balances.payable).toBe(KES(3_600));
  });

  it('10. enforces charges:update permission (403) and hides funds outside a staff member’s assigned properties', async () => {
    await setClock('2026-03-10');
    const f = await setUpFourUnitEstate();

    const operating = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating Fund',
        kind: 'OPERATING',
      })
    ).data;

    // CARETAKER has charges:view? Let's create an explicit role with charges:view + properties:view + units:view (no charges:update).
    const viewerRole = (
      await post(agency, '/roles', {
        name: 'Fund Viewer',
        permissions: ['properties:view', 'units:view', 'charges:view'],
      })
    ).data;
    await post(agency, '/users/invitations', {
      firstName: 'Vera',
      lastName: 'Viewer',
      email: 'viewer@example.invalid',
      roleId: viewerRole.id,
    });
    const viewer = await acceptInvite(t, 'viewer@example.invalid');

    // Viewer can read funds, but gets 403 on creating funds, saving budgets, or recording adjustments.
    const seenByViewer = (await get(viewer, `/funds?propertyId=${f.estate.id}`)).data;
    expect(seenByViewer).toHaveLength(1);
    await post(
      viewer,
      '/funds',
      { propertyId: f.estate.id, name: 'Forbidden', kind: 'SINKING' },
      403,
    );
    await put(
      viewer,
      `/funds/${operating.id}/budgets/2026`,
      { amount: KES(120_000), basis: 'EQUAL', everyMonths: 1 },
      403,
    );
    await post(
      viewer,
      `/funds/${operating.id}/adjustments`,
      { amount: KES(1_000), date: '2026-03-10', memo: 'Nope' },
      403,
    );

    // Property-scoped manager assigned only to f.rental cannot see or touch f.estate's funds!
    const scopedMgr = await addMember(t, agency, {
      email: 'scoped-mgr@example.invalid',
      role: 'MANAGER',
    });
    await patch(agency, `/users/${scopedMgr.userId}`, { propertyIds: [f.rental.id] });
    const scopedSession = await login(t, 'scoped-mgr@example.invalid');

    expect((await get(scopedSession, '/funds')).data).toEqual([]);
    expect((await get(scopedSession, `/funds?propertyId=${f.estate.id}`)).data).toEqual([]);
    await get(scopedSession, `/funds/${operating.id}/statement`, 404);
    await patch(scopedSession, `/funds/${operating.id}`, { name: 'Hijack' }, 404);
  });

  it("11. (review) a reading on the buyer's first day goes on the seller's closing bill, so no reading is billed to no one", async () => {
    await setClock('2026-06-17');
    const f = await setUpFourUnitEstate({ startDate: '2026-01-01' });
    const water = (
      await post(agency, '/charge-types', {
        propertyId: f.estate.id,
        name: 'Estate Water',
        kind: 'METERED',
        unitRate: KES(150),
        unitLabel: 'm³',
        billTo: 'OWNER',
      })
    ).data;
    const meter = (
      await post(agency, '/meters', {
        unitId: f.units.e1.id,
        chargeTypeId: water.id,
        serialNo: 'MTR-HANDOVER-E1',
        initialReading: '100',
      })
    ).data;

    // Sold: the seller's ownership ends on 15 June and the buyer's starts on 16 June.
    await post(
      agency,
      `/tenancies/${f.owners.o1.id}/end-ownership`,
      { endDate: '2026-06-15' },
      200,
    );
    const buyer = (
      await post(agency, `/units/${f.units.e1.id}/owners`, {
        quotaBps: 4000,
        tenant: { firstName: 'Grace', lastName: 'Buyer', phone: '+254712162088' },
        startDate: '2026-06-16',
        billingDay: 20,
      })
    ).data;

    // The handover reading is taken on the buyer's first day (100 -> 110 = 10 m³ = KES 1,500).
    await setClock('2026-06-16');
    await put(agency, '/meter-readings', {
      period: '2026-06',
      readings: [{ meterId: meter.id, current: '110' }],
    });

    // The buyer's invoices skip readings on or before their start day, so the seller pays it.
    await setClock('2026-06-17');
    const preview = (await get(agency, `/tenancies/${f.owners.o1.id}/final-bill/preview`)).data;
    expect(preview.total).toBe(KES(1_500));
    const issued = (await post(agency, `/tenancies/${f.owners.o1.id}/final-bill`, {}, 200)).data;
    expect(issued.invoice.total).toBe(KES(1_500));

    await setClock('2026-06-20');
    await post(agency, '/invoices/run', { date: '2026-06-20' }, 200);
    const buyerInvoices = (await get(agency, `/invoices?tenancyId=${buyer.id}&period=2026-06`))
      .data as { id: string }[];
    for (const inv of buyerInvoices) {
      const full = (await get(agency, `/invoices/${inv.id}`)).data;
      expect(full.lines.some((l: { description: string }) => l.description.includes('Water'))).toBe(
        false,
      );
    }
  });

  it('12. (review) only fixed charges can be quarterly: a variable or metered entry for a skipped month would never be billed', async () => {
    const f = await setUpFourUnitEstate();
    for (const body of [
      { name: 'Generator fuel', kind: 'VARIABLE' },
      { name: 'Borehole water', kind: 'METERED', unitRate: KES(150) },
    ]) {
      const err = await post(
        agency,
        '/charge-types',
        { propertyId: f.estate.id, billTo: 'OWNER', everyMonths: 3, ...body },
        422,
      );
      expect(JSON.stringify(err.error)).toContain('everyMonths');
    }
    const variable = (
      await post(agency, '/charge-types', {
        propertyId: f.estate.id,
        name: 'Generator fuel',
        kind: 'VARIABLE',
        billTo: 'OWNER',
      })
    ).data;
    await patch(agency, `/charge-types/${variable.id}`, { everyMonths: 3 }, 422);

    const fixed = (
      await post(agency, '/charge-types', {
        propertyId: f.estate.id,
        name: 'Garden service',
        kind: 'FIXED',
        amount: KES(3_000),
        billTo: 'OWNER',
        everyMonths: 3,
      })
    ).data;
    expect(fixed.everyMonths).toBe(3);
  });

  it("13. (review) a charge's fund can't change once it is billed, so a reversal never leaves a fund that didn't get the payment", async () => {
    await setClock('2026-03-01');
    const f = await setUpFourUnitEstate();
    const fundA = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Operating',
        kind: 'OPERATING',
      })
    ).data;
    const fundB = (
      await post(agency, '/funds', { propertyId: f.estate.id, name: 'Sinking', kind: 'SINKING' })
    ).data;
    const charge = (
      await post(agency, '/charge-types', {
        propertyId: f.estate.id,
        name: 'Security',
        kind: 'FIXED',
        amount: KES(1_000),
        billTo: 'OWNER',
        fundId: fundA.id,
      })
    ).data;

    // Not billed yet: the fund can still be changed.
    await patch(agency, `/charge-types/${charge.id}`, { fundId: fundB.id });
    await patch(agency, `/charge-types/${charge.id}`, { fundId: fundA.id });

    await post(agency, '/invoices/run', { date: '2026-03-01' }, 200);

    for (const fundId of [fundB.id, null]) {
      const err = await patch(agency, `/charge-types/${charge.id}`, { fundId }, 409);
      expect(err.error.code).toBe('CHARGE_FUND_LOCKED');
    }
    // Sending the same fund (as the web form does on every save) is still fine.
    await patch(agency, `/charge-types/${charge.id}`, {
      fundId: fundA.id,
      name: 'Estate security',
    });
  });
});
