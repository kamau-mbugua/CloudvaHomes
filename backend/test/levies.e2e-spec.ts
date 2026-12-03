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
const JOB_SECRET = 'levy-jobs-secret-phase16-slice3-32ch';

const AGENCY_OWNER = { email: 'levy-agency@example.invalid', phone: '+254700001631' };
const LANDLORD_OWNER = { email: 'levy-landlord@example.invalid', phone: '+254700001632' };
const HOST_OWNER = { email: 'levy-host@example.invalid', phone: '+254700001633' };

type Res = { status: number; body: any; text: string; headers: Record<string, any> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Phase 16 slice 3 — Estate special levies & instalments (e2e)', () => {
  let t: TestApp;
  let tokens: TokensService;
  let prevJobSecret: string | undefined;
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

  const patch = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const del = async (s: Session, path: string, status = 204) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);

  const runLevyJob = async (date?: string, status = 200, token = JOB_SECRET) =>
    check(
      await t
        .http()
        .post('/api/v1/internal/jobs/levy-instalments')
        .set(token ? { Authorization: `Bearer ${token}` } : {})
        .send(date ? { date } : {}),
      status,
    );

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
    prevJobSecret = process.env.JOBS_SHARED_SECRET;
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp();
    tokens = t.app.get(TokensService);
  });

  afterAll(async () => {
    vi.useRealTimers();
    if (prevJobSecret === undefined) delete process.env.JOBS_SHARED_SECRET;
    else process.env.JOBS_SHARED_SECRET = prevJobSecret;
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
   * 4-unit estate fixture (same shape as slice 2):
   * - Quotas: 40%, 30%, 20%, 10% (4000, 3000, 2000, 1000 bps)
   * - Floor areas: 2000, 1500, 1100, 800 sq ft (total 5400 sq ft)
   * - Two unit types: 3 Bedroom (E1, E2) and 2 Bedroom (E3, E4)
   * - Owner on every unit (kind: OWNERSHIP)
   */
  async function setUpFourUnitEstate(
    opts: { startDate?: string; e4QuotaBps?: number | null } = {},
  ) {
    const startDate = opts.startDate ?? '2025-11-01';
    const e4Quota = opts.e4QuotaBps === undefined ? 1000 : opts.e4QuotaBps;

    const landlord = (
      await post(agency, '/landlords', {
        name: 'Ridgeway Owners Association',
        kind: 'COMPANY',
        phone: '+254712163000',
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
        tenant: { firstName: 'Alice', lastName: 'Owner', phone: '+254712163001' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o2 = (
      await post(agency, `/units/${e2.id}/owners`, {
        quotaBps: 3000,
        tenant: { firstName: 'Brian', lastName: 'Owner', phone: '+254712163002' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o3 = (
      await post(agency, `/units/${e3.id}/owners`, {
        quotaBps: 2000,
        tenant: { firstName: 'Clara', lastName: 'Owner', phone: '+254712163003' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o4 = (
      await post(agency, `/units/${e4.id}/owners`, {
        ...(e4Quota !== null ? { quotaBps: e4Quota } : {}),
        tenant: { firstName: 'David', lastName: 'Owner', phone: '+254712163004' },
        startDate,
        billingDay: 1,
      })
    ).data;

    const levyFund = (
      await post(agency, '/funds', {
        propertyId: estate.id,
        name: 'Roof Levy Fund',
        kind: 'LEVY',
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
      levyFund,
      unitTypes: { type3Br, type2Br },
      units: { e1, e2, e3, e4 },
      owners: { o1, o2, o3, o4 },
      channel,
    };
  }

  it('1. creates, edits, previews and deletes draft levies; enforces rental (422), host (409), wrong/archived fund (422), past date (422), instalment bounds (422) and missing quota (422)', async () => {
    await setClock('2026-04-10');
    const f = await setUpFourUnitEstate({ e4QuotaBps: null });

    // Missing quota on E4 under QUOTA basis -> 422 naming E4
    const missingQuota = await post(
      agency,
      '/levies',
      {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Roof Replacement',
        basis: 'QUOTA',
        total: KES(100_000),
        instalments: 2,
        firstIssueOn: '2026-04-15',
      },
      422,
    );
    expect(JSON.stringify(missingQuota.error)).toContain('E4');

    // Give E4 its 10% quota so QUOTA works for the remaining checks.
    await patch(agency, `/tenancies/${f.owners.o4.id}`, { quotaBps: 1000 });

    // Preview split without writing
    const preview = (
      await post(
        agency,
        '/levies/preview',
        {
          propertyId: f.estate.id,
          fundId: f.levyFund.id,
          name: 'Roof Replacement',
          basis: 'QUOTA',
          total: KES(100_000),
          instalments: 2,
          firstIssueOn: '2026-04-15',
        },
        200,
      )
    ).data;
    expect(preview.total).toBe(KES(100_000));
    expect(preview.dates).toEqual(['2026-04-15', '2026-05-15']);
    expect(preview.rows).toHaveLength(4);

    // Create draft
    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Roof Replacement',
        reason: 'Membrane replacement',
        basis: 'QUOTA',
        total: KES(100_000),
        instalments: 2,
        firstIssueOn: '2026-04-15',
      })
    ).data;
    expect(draft.status).toBe('DRAFT');
    expect(draft.ownerCount).toBe(4);
    expect(draft.chargeTypeId).toBeNull();

    // Edit draft
    const edited = (
      await patch(agency, `/levies/${draft.id}`, {
        name: 'Roof & Gutter Levy',
        total: KES(120_000),
        instalments: 3,
      })
    ).data;
    expect(edited.name).toBe('Roof & Gutter Levy');
    expect(edited.total).toBe(KES(120_000));
    expect(edited.instalments).toBe(3);

    // Delete draft
    await del(agency, `/levies/${draft.id}`);
    expect((await get(agency, `/levies?propertyId=${f.estate.id}`)).data).toEqual([]);

    // Rental property -> 422
    await post(
      agency,
      '/levies',
      {
        propertyId: f.rental.id,
        fundId: f.levyFund.id,
        name: 'Rental Levy',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-04-15',
      },
      422,
    );

    // Host org -> 409
    await get(hostOrg, '/levies', 409);
    await post(
      hostOrg,
      '/levies',
      {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Host Levy',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-04-15',
      },
      409,
    );

    // Another property's fund -> 422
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
        name: 'Other Fund',
        kind: 'LEVY',
      })
    ).data;
    await post(
      agency,
      '/levies',
      {
        propertyId: f.estate.id,
        fundId: otherFund.id,
        name: 'Wrong Fund Levy',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-04-15',
      },
      422,
    );

    // Archived fund -> 422
    const archivedFund = (
      await post(agency, '/funds', {
        propertyId: f.estate.id,
        name: 'Old Levy Fund',
        kind: 'LEVY',
      })
    ).data;
    await patch(agency, `/funds/${archivedFund.id}`, { archive: true });
    await post(
      agency,
      '/levies',
      {
        propertyId: f.estate.id,
        fundId: archivedFund.id,
        name: 'Archived Fund Levy',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-04-15',
      },
      422,
    );

    // Past firstIssueOn -> 422
    await post(
      agency,
      '/levies',
      {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Past Date Levy',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-04-09',
      },
      422,
    );

    // 0 or 25 instalments -> 422
    for (const badInstalments of [0, 25]) {
      await post(
        agency,
        '/levies',
        {
          propertyId: f.estate.id,
          fundId: f.levyFund.id,
          name: `Bad ${badInstalments}`,
          basis: 'EQUAL',
          total: KES(40_000),
          instalments: badInstalments,
          firstIssueOn: '2026-04-15',
        },
        422,
      );
    }
  });

  it('2. splits uneven totals across QUOTA, FLOOR_AREA, EQUAL and UNIT_TYPE with 3 instalments so instalments sum to share, shares sum to total, and remainder sits on instalment 1', async () => {
    await setClock('2026-04-10');
    const f = await setUpFourUnitEstate();

    for (const basis of ['QUOTA', 'FLOOR_AREA', 'EQUAL'] as const) {
      const p = (
        await post(
          agency,
          '/levies/preview',
          {
            propertyId: f.estate.id,
            fundId: f.levyFund.id,
            name: `Split ${basis}`,
            basis,
            total: 100_003, // KES 1,000.03 (uneven across units and across 3 instalments)
            instalments: 3,
            firstIssueOn: '2026-04-10',
          },
          200,
        )
      ).data;

      expect(p.total).toBe(100_003);
      const sumShares = p.rows.reduce((s: number, r: any) => s + r.share, 0);
      expect(sumShares).toBe(100_003);

      for (const r of p.rows) {
        expect(r.instalments).toHaveLength(3);
        expect(r.instalments[0] + r.instalments[1] + r.instalments[2]).toBe(r.share);
        expect(r.instalments[1]).toBe(r.instalments[2]);
        expect(r.instalments[0]).toBeGreaterThanOrEqual(r.instalments[1]);
      }
    }

    const byType = (
      await post(
        agency,
        '/levies/preview',
        {
          propertyId: f.estate.id,
          fundId: f.levyFund.id,
          name: 'Split UNIT_TYPE',
          basis: 'UNIT_TYPE',
          unitTypeAmounts: {
            [f.unitTypes.type3Br.id]: 50_002,
            [f.unitTypes.type2Br.id]: 30_001,
          },
          instalments: 3,
          firstIssueOn: '2026-04-10',
        },
        200,
      )
    ).data;
    expect(byType.total).toBe(2 * 50_002 + 2 * 30_001);
    for (const r of byType.rows) {
      expect(r.instalments[0] + r.instalments[1] + r.instalments[2]).toBe(r.share);
      expect(r.instalments[1]).toBe(r.instalments[2]);
      expect(r.instalments[0]).toBeGreaterThanOrEqual(r.instalments[1]);
    }
  });

  it('3. issues a 1-instalment levy dated today (ADHOC invoices, line "{levy name}", billedCount 4), blocks re-issue/edit/delete (409), and deactivates its charge type once fully billed so the fund can be archived', async () => {
    await setClock('2026-05-05');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Lift Motor Overhaul',
        basis: 'QUOTA',
        total: KES(100_000),
        instalments: 1,
        firstIssueOn: '2026-05-05',
      })
    ).data;

    const issued = (await post(agency, `/levies/${draft.id}/issue`, {}, 200)).data;
    expect(issued.status).toBe('ISSUED');
    expect(issued.billedCount).toBe(4);
    expect(issued.billedAmount).toBe(KES(100_000));
    expect(issued.chargeTypeId).toBeTruthy();

    // Each owner received one ADHOC invoice with line "Lift Motor Overhaul" on the levy's charge type.
    const expectedByTenancy: [string, number][] = [
      [f.owners.o1.id, KES(40_000)],
      [f.owners.o2.id, KES(30_000)],
      [f.owners.o3.id, KES(20_000)],
      [f.owners.o4.id, KES(10_000)],
    ];
    for (const [tenancyId, expectedTotal] of expectedByTenancy) {
      const invList = (await get(agency, `/invoices?tenancyId=${tenancyId}`)).data;
      expect(invList).toHaveLength(1);
      expect(invList[0].kind).toBe('ADHOC');
      expect(invList[0].total).toBe(expectedTotal);
      const full = (await get(agency, `/invoices/${invList[0].id}`)).data;
      expect(full.lines).toHaveLength(1);
      expect(full.lines[0]).toMatchObject({
        kind: 'CHARGE',
        description: 'Lift Motor Overhaul',
        amount: expectedTotal,
        chargeTypeId: issued.chargeTypeId,
      });
    }

    // Issuing again -> 409 LEVY_ALREADY_ISSUED; editing or deleting -> 409 LEVY_NOT_DRAFT
    expect((await post(agency, `/levies/${draft.id}/issue`, {}, 409)).error.code).toBe(
      'LEVY_ALREADY_ISSUED',
    );
    expect((await patch(agency, `/levies/${draft.id}`, { name: 'Changed' }, 409)).error.code).toBe(
      'LEVY_NOT_DRAFT',
    );
    expect((await del(agency, `/levies/${draft.id}`, 409)).error.code).toBe('LEVY_NOT_DRAFT');

    // User Change #1: All rows are billed, so the levy's charge type is now INACTIVE (still visible with isLevyCharge: true)
    // and archiving the fund is allowed!
    const charges = (await get(agency, `/charge-types?propertyId=${f.estate.id}`)).data as any[];
    const levyCharge = charges.find((c) => c.id === issued.chargeTypeId);
    expect(levyCharge).toMatchObject({
      id: issued.chargeTypeId,
      isLevyCharge: true,
      status: 'INACTIVE',
    });

    const archived = (await patch(agency, `/funds/${f.levyFund.id}`, { archive: true })).data;
    expect(archived.status).toBe('INACTIVE');
  });

  it('4. bills instalment 1 on issue and bills instalment 2 via the daily job on month 2 (safe to run twice on the same day)', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Exterior Painting',
        basis: 'QUOTA',
        total: KES(90_000), // E1=36k (12k*3), E2=27k (9k*3), E3=18k (6k*3), E4=9k (3k*3)
        instalments: 3,
        firstIssueOn: '2026-05-10',
      })
    ).data;

    const issued = (await post(agency, `/levies/${draft.id}/issue`, {}, 200)).data;
    expect(issued.billedCount).toBe(4);
    expect(issued.billedAmount).toBe(KES(30_000));
    expect(issued.schedule.map((s: any) => [s.issueOn, s.billedCount])).toEqual([
      ['2026-05-10', 4],
      ['2026-06-10', 0],
      ['2026-07-10', 0],
    ]);

    // Check instalment 1 line text
    const e1May = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data;
    expect(e1May).toHaveLength(1);
    const e1MayFull = (await get(agency, `/invoices/${e1May[0].id}`)).data;
    expect(e1MayFull.lines[0].description).toBe('Exterior Painting — instalment 1 of 3');
    expect(e1MayFull.lines[0].amount).toBe(KES(12_000));

    // Job auth guard checks
    await runLevyJob('2026-05-10', 401, '');
    await runLevyJob('2026-05-10', 401, 'wrong-secret');

    // Before month 2's date -> job bills nothing
    await setClock('2026-06-09');
    expect((await runLevyJob('2026-06-09')).data.billed).toBe(0);

    // On month 2's date (2026-06-10) -> job bills instalment 2 (4 owners)
    await setClock('2026-06-10');
    expect((await runLevyJob('2026-06-10')).data.billed).toBe(4);

    // Running a second time on the same day bills nothing new
    expect((await runLevyJob('2026-06-10')).data.billed).toBe(0);

    const e1Invoices = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data;
    expect(e1Invoices).toHaveLength(2);
    const descriptions = await Promise.all(
      e1Invoices.map(
        async (inv: any) => (await get(agency, `/invoices/${inv.id}`)).data.lines[0].description,
      ),
    );
    expect(descriptions.sort((a: string, b: string) => a.localeCompare(b))).toEqual([
      'Exterior Painting — instalment 1 of 3',
      'Exterior Painting — instalment 2 of 3',
    ]);
  });

  it('5. excludes levy charge types from /invoices/run and rejects editing or deleting them on /charge-types with 409 LEVY_CHARGE', async () => {
    await setClock('2026-06-01');
    const f = await setUpFourUnitEstate();

    // Regular monthly owner charge so /invoices/run issues monthly owner invoices
    await post(agency, '/charge-types', {
      propertyId: f.estate.id,
      name: 'Estate Security',
      kind: 'FIXED',
      amount: KES(3_000),
      billTo: 'OWNER',
    });

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Perimeter Wall Upgrade',
        basis: 'EQUAL',
        total: KES(80_000),
        instalments: 2,
        firstIssueOn: '2026-06-15',
      })
    ).data;
    const issued = (await post(agency, `/levies/${draft.id}/issue`, {}, 200)).data;
    expect(issued.billedCount).toBe(0); // future firstIssueOn -> ChargeType is ACTIVE!

    // Run monthly billing on 2026-06-01 -> bills Estate Security (KES 3,000), never the levy
    await post(agency, '/invoices/run', { date: '2026-06-01' }, 200);
    const e1Monthly = (
      await get(agency, `/invoices?tenancyId=${f.owners.o1.id}&kind=MONTHLY&period=2026-06`)
    ).data;
    expect(e1Monthly).toHaveLength(1);
    expect(e1Monthly[0].total).toBe(KES(3_000));
    const full = (await get(agency, `/invoices/${e1Monthly[0].id}`)).data;
    expect(full.lines.map((l: any) => l.chargeTypeId)).not.toContain(issued.chargeTypeId);

    // Editing, deactivating or deleting the levy's charge type on /charge-types -> 409 LEVY_CHARGE
    expect(
      (await patch(agency, `/charge-types/${issued.chargeTypeId}`, { name: 'Rename' }, 409)).error
        .code,
    ).toBe('LEVY_CHARGE');
    expect(
      (await patch(agency, `/charge-types/${issued.chargeTypeId}`, { status: 'INACTIVE' }, 409))
        .error.code,
    ).toBe('LEVY_CHARGE');
    expect((await del(agency, `/charge-types/${issued.chargeTypeId}`, 409)).error.code).toBe(
      'LEVY_CHARGE',
    );
  });

  it('6. credits the levy fund on payment, reverses the contribution on payment reversal, and shows both on the fund statement', async () => {
    await setClock('2026-05-05');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Borehole Pump Levy',
        basis: 'QUOTA',
        total: KES(100_000), // E1 = KES 40,000
        instalments: 1,
        firstIssueOn: '2026-05-05',
      })
    ).data;
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);

    // Pay E1's KES 40,000 levy invoice (note: ChargeType is already INACTIVE after 1-of-1 billing!)
    const pay = (
      await post(agency, '/payments', {
        tenantId: f.owners.o1.tenant.id,
        channelId: f.channel.id,
        amount: KES(40_000),
        reference: 'LEVY-PAY-E1',
        receivedAt: '2026-05-05',
      })
    ).data;

    let funds = (await get(agency, `/funds?propertyId=${f.estate.id}`)).data as any[];
    expect(funds.find((x) => x.id === f.levyFund.id).balance).toBe(KES(40_000));

    let detail = (await get(agency, `/levies/${draft.id}`)).data;
    expect(detail.collectedAmount).toBe(KES(40_000));

    // Reverse the payment -> takes KES 40,000 back out of the levy fund
    await post(agency, `/payments/${pay.id}/reverse`, { reason: 'Bounced cheque' }, 200);

    funds = (await get(agency, `/funds?propertyId=${f.estate.id}`)).data as any[];
    expect(funds.find((x) => x.id === f.levyFund.id).balance).toBe(0);

    const stmt = (
      await get(agency, `/funds/${f.levyFund.id}/statement?from=2026-05-01&to=2026-05-31`)
    ).data;
    expect(stmt.entries).toHaveLength(2);
    expect(stmt.entries.map((e: any) => [e.kind, e.amount])).toEqual([
      ['CONTRIBUTION', KES(40_000)],
      ['CONTRIBUTION', -KES(40_000)],
    ]);
    expect(stmt.closingBalance).toBe(0);
  });

  it('7. leaves an ownerless unit unbilled on instalment 2, then bills instalment 2 to the buyer while instalment 1 stays on the seller', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Solar Streetlights',
        basis: 'QUOTA',
        total: KES(100_000), // E1 share = 40,000 -> 20,000 + 20,000
        instalments: 2,
        firstIssueOn: '2026-05-10',
      })
    ).data;
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);

    // Seller (o1) has instalment 1 (KES 20,000)
    const sellerBefore = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data;
    expect(sellerBefore).toHaveLength(1);
    expect(sellerBefore[0].total).toBe(KES(20_000));

    // Seller ends ownership on 2026-05-25 before instalment 2 (2026-06-10)
    await setClock('2026-05-25');
    await post(
      agency,
      `/tenancies/${f.owners.o1.id}/end-ownership`,
      { endDate: '2026-05-25' },
      200,
    );

    // Run job on 2026-06-10 -> bills E2, E3, E4 (3 units) and leaves E1 waiting for an owner
    await setClock('2026-06-10');
    expect((await runLevyJob('2026-06-10')).data.billed).toBe(3);

    const midDetail = (await get(agency, `/levies/${draft.id}`)).data;
    expect(midDetail.waitingOwnerCount).toBe(1);
    const e1Mid = midDetail.units.find((u: any) => u.unitId === f.units.e1.id);
    expect(e1Mid.waitingOwnerCount).toBe(1);

    // Add buyer on E1 on 2026-06-12 and run the job -> bills instalment 2 to the buyer!
    await setClock('2026-06-12');
    const buyer = (
      await post(agency, `/units/${f.units.e1.id}/owners`, {
        quotaBps: 4000,
        tenant: { firstName: 'Grace', lastName: 'Buyer', phone: '+254712163099' },
        startDate: '2026-06-12',
        billingDay: 1,
      })
    ).data;

    expect((await runLevyJob('2026-06-12')).data.billed).toBe(1);

    // Seller still has only instalment 1; buyer has instalment 2
    const sellerAfter = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data;
    expect(sellerAfter).toHaveLength(1);
    expect(sellerAfter[0].id).toBe(sellerBefore[0].id);

    const buyerInvoices = (await get(agency, `/invoices?tenancyId=${buyer.id}`)).data;
    expect(buyerInvoices).toHaveLength(1);
    expect(buyerInvoices[0].total).toBe(KES(20_000));
    const buyerFull = (await get(agency, `/invoices/${buyerInvoices[0].id}`)).data;
    expect(buyerFull.lines[0].description).toBe('Solar Streetlights — instalment 2 of 2');
  });

  it('8. bills a unit with both OWNERSHIP and OCCUPANCY tenancies on the OWNERSHIP tenancy, never OCCUPANCY', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    // Move a rental tenant (OCCUPANCY) into E1 alongside owner o1
    const occupant = (
      await post(agency, '/tenancies', {
        unitId: f.units.e1.id,
        tenant: { firstName: 'peter', lastName: 'renter', phone: '+254712163088' },
        startDate: '2026-05-01',
        rentAmount: KES(40_000),
        billingDay: 1,
        issueMoveInInvoice: false,
      })
    ).data;

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Clubhouse Roof',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-05-10',
      })
    ).data;
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);

    const ownerInvoices = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data;
    expect(ownerInvoices).toHaveLength(1);
    expect(ownerInvoices[0].total).toBe(KES(10_000));

    const occupantInvoices = (await get(agency, `/invoices?tenancyId=${occupant.id}`)).data;
    expect(occupantInvoices).toHaveLength(0);
  });

  it('9. blocks archiving a fund with a draft or unbilled levy (409), cancels unbilled instalments while keeping billed ones, and unlocks archiving after cancel', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Swimming Pool Resurfacing',
        basis: 'EQUAL',
        total: KES(120_000), // 30k per unit -> 10k per instalment
        instalments: 3,
        firstIssueOn: '2026-05-10',
      })
    ).data;

    // Cancelling a DRAFT levy -> 409 LEVY_NOT_ISSUED
    expect(
      (await post(agency, `/levies/${draft.id}/cancel`, { reason: 'Too early' }, 409)).error.code,
    ).toBe('LEVY_NOT_ISSUED');

    // Archiving the fund while a DRAFT levy references it -> 409 FUND_IN_USE
    expect(
      (await patch(agency, `/funds/${f.levyFund.id}`, { archive: true }, 409)).error.code,
    ).toBe('FUND_IN_USE');

    // Issue the levy: instalment 1 is billed now, instalments 2 & 3 remain unbilled
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);
    expect((await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data).toHaveLength(1);

    // Archiving the fund while instalments 2 & 3 are unbilled -> 409 FUND_IN_USE
    expect(
      (await patch(agency, `/funds/${f.levyFund.id}`, { archive: true }, 409)).error.code,
    ).toBe('FUND_IN_USE');

    // Cancel the levy with a reason
    const cancelled = (
      await post(
        agency,
        `/levies/${draft.id}/cancel`,
        { reason: 'Contractor quote revised; re-scoping works' },
        200,
      )
    ).data;
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancelReason).toBe('Contractor quote revised; re-scoping works');

    // Cancelling an already-cancelled levy -> 409 LEVY_NOT_ISSUED
    expect(
      (await post(agency, `/levies/${draft.id}/cancel`, { reason: 'Again' }, 409)).error.code,
    ).toBe('LEVY_NOT_ISSUED');

    // Advance to month 2 and run the job -> instalment 2 is NEVER billed, and instalment 1 stays
    await setClock('2026-06-10');
    expect((await runLevyJob('2026-06-10')).data.billed).toBe(0);
    const e1Invoices = (await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data;
    expect(e1Invoices).toHaveLength(1);
    expect(e1Invoices[0].status).toBe('ISSUED');

    // User Change #1: Archiving the fund now succeeds (200)!
    const archived = (await patch(agency, `/funds/${f.levyFund.id}`, { archive: true })).data;
    expect(archived.status).toBe('INACTIVE');
  });

  it('10. in an agency, paying a levy invoice credits both the landlord ledger (COLLECTION less commission) and the fund ledger', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Generator Replacement',
        basis: 'QUOTA',
        total: KES(100_000), // E1 = KES 40,000
        instalments: 1,
        firstIssueOn: '2026-05-10',
      })
    ).data;
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);

    await post(agency, '/payments', {
      tenantId: f.owners.o1.tenant.id,
      channelId: f.channel.id,
      amount: KES(40_000),
      reference: 'AGY-LEVY-PAY-1',
      receivedAt: '2026-05-10',
    });

    // Fund ledger received +KES 40,000 CONTRIBUTION
    const funds = (await get(agency, `/funds?propertyId=${f.estate.id}`)).data as any[];
    expect(funds.find((x) => x.id === f.levyFund.id).balance).toBe(KES(40_000));

    // Landlord ledger received COLLECTION +KES 40,000 and 10% COMMISSION -KES 4,000 -> payable = KES 36,000
    const account = (await get(agency, `/landlords/${f.landlord.id}/account`)).data;
    expect(account.balances.payable).toBe(KES(36_000));
  });

  it('11. enforces charges:update and invoices:create permissions (403) and hides levies outside a staff member’s assigned properties', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Cabro Paving Levy',
        basis: 'EQUAL',
        total: KES(80_000),
        instalments: 2,
        firstIssueOn: '2026-05-10',
      })
    ).data;

    // 1) Role without `charges:update` (has charges:view + invoices:create) -> 403 on create, issue, cancel
    const noChargesUpdateRole = (
      await post(agency, '/roles', {
        name: 'Invoice Clerk Without Charge Edit',
        permissions: ['properties:view', 'units:view', 'charges:view', 'invoices:create'],
      })
    ).data;
    await post(agency, '/users/invitations', {
      firstName: 'ina',
      lastName: 'clerk',
      email: 'no-charges-update@example.invalid',
      roleId: noChargesUpdateRole.id,
    });
    const noChargesUpdate = await acceptInvite(t, 'no-charges-update@example.invalid');

    expect((await get(noChargesUpdate, `/levies?propertyId=${f.estate.id}`)).data).toHaveLength(1);
    await post(
      noChargesUpdate,
      '/levies',
      {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Blocked Create',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-05-10',
      },
      403,
    );
    await post(noChargesUpdate, `/levies/${draft.id}/issue`, {}, 403);
    await post(noChargesUpdate, `/levies/${draft.id}/cancel`, { reason: 'Nope' }, 403);

    // 2) Role with `charges:update` but WITHOUT `invoices:create` -> can create draft, 403 on issue!
    const noInvoicesCreateRole = (
      await post(agency, '/roles', {
        name: 'Charge Setup Only',
        permissions: ['properties:view', 'units:view', 'charges:view', 'charges:update'],
      })
    ).data;
    await post(agency, '/users/invitations', {
      firstName: 'cara',
      lastName: 'setup',
      email: 'no-invoices-create@example.invalid',
      roleId: noInvoicesCreateRole.id,
    });
    const noInvoicesCreate = await acceptInvite(t, 'no-invoices-create@example.invalid');

    const secondDraft = (
      await post(noInvoicesCreate, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Allowed Draft Only',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-05-10',
      })
    ).data;
    expect(secondDraft.status).toBe('DRAFT');
    await post(noInvoicesCreate, `/levies/${secondDraft.id}/issue`, {}, 403);

    // Issue `draft` as agency owner so we can also test cancel permission for `noChargesUpdate` on an ISSUED levy
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);
    await post(noChargesUpdate, `/levies/${draft.id}/cancel`, { reason: 'Still forbidden' }, 403);

    // 3) Staff scoped to another property (`f.rental`) don't see `f.estate`'s levies
    const scopedMgr = await addMember(t, agency, {
      email: 'scoped-levy-mgr@example.invalid',
      role: 'MANAGER',
    });
    await patch(agency, `/users/${scopedMgr.userId}`, { propertyIds: [f.rental.id] });
    const scopedSession = await login(t, 'scoped-levy-mgr@example.invalid');

    expect((await get(scopedSession, '/levies')).data).toEqual([]);
    expect((await get(scopedSession, `/levies?propertyId=${f.estate.id}`)).data).toEqual([]);
    await get(scopedSession, `/levies/${draft.id}`, 404);
    await post(scopedSession, `/levies/${secondDraft.id}/issue`, {}, 404);
  });

  // ── Fixed after review (Claude) ──

  it('12. a levy charge cannot be picked on an ad-hoc invoice, so levy money only arrives through its instalments', async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();

    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Lift Replacement',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 2,
        firstIssueOn: '2026-05-20',
      })
    ).data;
    const issued = (await post(agency, `/levies/${draft.id}/issue`, {}, 200)).data;
    expect(issued.billedCount).toBe(0); // future date: the levy's charge is still ACTIVE

    const res = await post(
      agency,
      '/invoices',
      {
        tenancyId: f.owners.o1.id,
        lines: [
          {
            description: 'Lift Replacement',
            amount: KES(5_000),
            chargeTypeId: issued.chargeTypeId,
          },
        ],
      },
      422,
    );
    expect(res.error.details[0].field).toBe('lines.0.chargeTypeId');
    expect((await get(agency, `/invoices?tenancyId=${f.owners.o1.id}`)).data).toHaveLength(0);
  });

  it("13. shows owners' names on a levy only to staff who can view tenants", async () => {
    await setClock('2026-05-10');
    const f = await setUpFourUnitEstate();
    const draft = (
      await post(agency, '/levies', {
        propertyId: f.estate.id,
        fundId: f.levyFund.id,
        name: 'Gate Automation',
        basis: 'EQUAL',
        total: KES(40_000),
        instalments: 1,
        firstIssueOn: '2026-05-10',
      })
    ).data;
    await post(agency, `/levies/${draft.id}/issue`, {}, 200);

    const role = (
      await post(agency, '/roles', {
        name: 'Charges Viewer',
        permissions: ['properties:view', 'units:view', 'charges:view'],
      })
    ).data;
    await post(agency, '/users/invitations', {
      firstName: 'cv',
      lastName: 'viewer',
      email: 'charges-viewer@example.invalid',
      roleId: role.id,
    });
    const viewer = await acceptInvite(t, 'charges-viewer@example.invalid');

    const seen = (await get(viewer, `/levies/${draft.id}`)).data;
    expect(seen.units).toHaveLength(4);
    for (const u of seen.units) {
      expect(u.hasOwner).toBe(true);
      expect(u.owner).toBeNull();
    }

    const full = (await get(agency, `/levies/${draft.id}`)).data;
    expect(full.units.every((u: any) => u.hasOwner && u.owner?.firstName)).toBe(true);
  });
});
