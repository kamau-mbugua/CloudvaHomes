import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { todayInNairobi, periodOf } from '../src/modules/billing/billing-math.js';
import { parseDateOnly } from '../src/common/dates/date-only.js';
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

interface JournalLineJson {
  code: string;
  name: string;
  debit: string;
  credit: string;
  propertyId: string | null;
}

interface JournalEntryJson {
  date: string;
  source: { kind: string; id: string; number: string };
  memo: string;
  lines: JournalLineJson[];
}

interface TrialBalanceRowJson {
  code: string;
  name: string;
  type: string;
  debit: string;
  credit: string;
}

describe('Phase 24, slice 2 — Agencies, stays, estate funds and host accounting (e2e)', () => {
  let t: TestApp;
  let admin: Session;

  const TODAY = todayInNairobi();
  const PERIOD = periodOf(TODAY);
  const RUN_DATE = `${PERIOD}-01`;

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

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma, 'acct2-admin@hodi.invalid');
    admin = await login(t, 'acct2-admin@hodi.invalid');
  });

  function netMovement(rows: TrialBalanceRowJson[], code: string): bigint {
    const row = rows.find((r) => r.code === code);
    if (!row) return 0n;
    return BigInt(row.credit) - BigInt(row.debit);
  }

  it('5. Agency month: collection, 10% commission, landlord expense and paid remittance match 2310 and clear 2300', async () => {
    const ownerPhone = '+254727200001';
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Prime Agency',
      kind: 'AGENCY',
      ownerEmail: 'acct2-agency@hodi.invalid',
      ownerPhone,
    });

    const landlord = (
      await post(agency, '/landlords', {
        name: 'Lucy Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254727200002',
        email: 'lucy@hodi.invalid',
      })
    ).data as { id: string };

    const prop = (
      await post(agency, '/properties', {
        name: 'Lucy Court',
        code: 'LUC',
        landlordId: landlord.id,
      })
    ).data as { id: string };

    const unit = (
      await post(agency, '/units', {
        propertyId: prop.id,
        number: 'L1',
        rentAmount: KES(20_000),
      })
    ).data as { id: string };

    await post(agency, '/agreements', {
      landlordId: landlord.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 1000, // 10%
      remittanceDay: 5,
      startDate: '2025-01-01',
    });

    const tenancy = (
      await post(agency, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Tom', lastName: 'Tenant', phone: '+254727200003' },
        startDate: RUN_DATE,
        billingDay: 1,
        rentAmount: KES(20_000),
      })
    ).data as { id: string; tenant: { id: string } };

    // Issue invoice for KES 20,000 rent
    await post(agency, '/invoices/run', { date: RUN_DATE }, 200);

    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Agency Cash' }))
      .data as { id: string };

    // Record payment of KES 20,000 (auto-allocates to the rent invoice)
    await post(agency, '/payments', {
      tenantId: tenancy.tenant.id,
      channelId: cash.id,
      amount: KES(20_000),
      receivedAt: TODAY,
      notifyTenant: false,
    });

    // Expense of KES 3,000 charged to landlord
    await post(agency, '/expenses', {
      propertyId: prop.id,
      category: 'REPAIRS',
      name: 'Tap repair',
      amount: KES(3_000),
      incurredOn: TODAY,
    });

    // Draft, approve and pay remittance of KES 15,000 (20,000 - 2,000 comm - 3,000 exp)
    // Remittances enforce maker-checker (two-person approval): invite a second Owner user.
    const roles = (await get(agency, '/roles')).data as { id: string; name: string }[];
    const ownerRole = roles.find((r) => r.name === 'Owner')!;
    const approverPhone = '+254727200004';
    const ownerUp = await stepUp(t, agency, ownerPhone);
    await post(
      agency,
      '/users/invitations',
      {
        firstName: 'Abe',
        lastName: 'Approver',
        email: 'acct2-approver@hodi.invalid',
        phone: approverPhone,
        roleId: ownerRole.id,
      },
      201,
      { 'X-Step-Up': ownerUp },
    );
    const approver = await acceptInvite(t, 'acct2-approver@hodi.invalid');

    const rem = (await post(agency, '/remittances', { landlordId: landlord.id, period: PERIOD }))
      .data as { id: string; net: string };
    expect(rem.net).toBe(KES(15_000));

    const up = await stepUp(t, approver, approverPhone);
    await post(approver, `/remittances/${rem.id}/approve`, {}, 200, { 'X-Step-Up': up });
    await post(
      approver,
      `/remittances/${rem.id}/pay`,
      { method: 'BANK', reference: 'REM-BANK-1' },
      200,
      { 'X-Step-Up': up },
    );

    const journal = (await get(agency, `/accounting/journal?period=${PERIOD}`)).data as {
      entries: JournalEntryJson[];
      totals: { debit: string; credit: string };
    };
    expect(journal.totals.debit).toBe(journal.totals.credit);

    const kinds = new Set(journal.entries.map((e) => e.source.kind));
    expect(kinds.has('LANDLORD_COLLECTION')).toBe(true);
    expect(kinds.has('LANDLORD_COMMISSION')).toBe(true);
    expect(kinds.has('LANDLORD_EXPENSE')).toBe(true);
    expect(kinds.has('REMITTANCE')).toBe(true);

    const tb = (await get(agency, `/accounting/trial-balance?period=${PERIOD}`)).data as {
      rows: TrialBalanceRowJson[];
      totals: { debit: string; credit: string };
    };
    expect(tb.totals.debit).toBe(tb.totals.credit);

    // 2300 is back to zero for the paid invoice
    expect(netMovement(tb.rows, '2300')).toBe(0n);

    // 2310 movement equals the change in landlord's payable balance (which is 0 after full remittance)
    const account = (await get(agency, `/landlords/${landlord.id}/account`)).data as {
      balances: { payable: string };
    };
    expect(netMovement(tb.rows, '2310')).toBe(BigInt(account.balances.payable));
    expect(netMovement(tb.rows, '2310')).toBe(0n);

    // Commission income 4500 = KES 2,000 credit
    expect(netMovement(tb.rows, '4500')).toBe(BigInt(KES(2_000)));
  });

  it('6. Landlord collects: payment cash account nets to zero and 2310 does not move for the collection', async () => {
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Direct Agency',
      kind: 'AGENCY',
      ownerEmail: 'acct2-direct@hodi.invalid',
      ownerPhone: '+254727200011',
    });

    const landlord = (
      await post(agency, '/landlords', {
        name: 'Dan Direct',
        kind: 'INDIVIDUAL',
        phone: '+254727200012',
        email: 'dan@hodi.invalid',
      })
    ).data as { id: string };

    const prop = (
      await post(agency, '/properties', {
        name: 'Dan Apartments',
        code: 'DAN',
        landlordId: landlord.id,
      })
    ).data as { id: string };

    const unit = (
      await post(agency, '/units', {
        propertyId: prop.id,
        number: 'D1',
        rentAmount: KES(15_000),
      })
    ).data as { id: string };

    // 0% commission so only collection + paid-directly adjustment are posted to 2310
    await post(agency, '/agreements', {
      landlordId: landlord.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 0,
      collection: 'LANDLORD_COLLECTS',
      remittanceDay: 5,
      startDate: '2025-01-01',
    });

    const tenancy = (
      await post(agency, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Tessa', lastName: 'Tenant', phone: '+254727200013' },
        startDate: RUN_DATE,
        billingDay: 1,
        rentAmount: KES(15_000),
      })
    ).data as { id: string; tenant: { id: string } };

    await post(agency, '/invoices/run', { date: RUN_DATE }, 200);

    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Direct Cash' }))
      .data as { id: string };

    await post(agency, '/payments', {
      tenantId: tenancy.tenant.id,
      channelId: cash.id,
      amount: KES(15_000),
      receivedAt: TODAY,
      notifyTenant: false,
    });

    const tb = (await get(agency, `/accounting/trial-balance?period=${PERIOD}`)).data as {
      rows: TrialBalanceRowJson[];
      totals: { debit: string; credit: string };
    };
    expect(tb.totals.debit).toBe(tb.totals.credit);

    // Cash account 1000 (Cash on hand) nets to zero: Dr 15,000 on payment, Cr 15,000 on paid-directly
    expect(netMovement(tb.rows, '1000')).toBe(0n);
    // 2310 (Landlord funds payable) nets to zero: Cr 15,000 on collection, Dr 15,000 on paid-directly
    expect(netMovement(tb.rows, '2310')).toBe(0n);
    // 2300 is also cleared
    expect(netMovement(tb.rows, '2300')).toBe(0n);
  });

  it('7. Deposits not held (holdDeposits = false) go to 2300 then 2310, and do NOT leak to another landlord with no agreement', async () => {
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Deposit Agency',
      kind: 'AGENCY',
      ownerEmail: 'acct2-dep@hodi.invalid',
      ownerPhone: '+254727200021',
    });

    // Landlord A: all-properties agreement with holdDeposits = false
    const landlordA = (
      await post(agency, '/landlords', {
        name: 'Landlord Alpha',
        kind: 'INDIVIDUAL',
        phone: '+254727200022',
        email: 'alpha@hodi.invalid',
      })
    ).data as { id: string };

    const propA = (
      await post(agency, '/properties', {
        name: 'Alpha Court',
        code: 'ALP',
        landlordId: landlordA.id,
      })
    ).data as { id: string };

    const unitA = (
      await post(agency, '/units', {
        propertyId: propA.id,
        number: 'A1',
        rentAmount: KES(10_000),
      })
    ).data as { id: string };

    await post(agency, '/agreements', {
      landlordId: landlordA.id,
      // propertyIds omitted -> covers all of Landlord A's properties ONLY
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 0,
      holdDeposits: false,
      remittanceDay: 5,
      startDate: '2025-01-01',
    });

    await post(agency, '/move-in-charges', {
      propertyId: propA.id,
      name: 'Deposit',
      kind: 'DEPOSIT',
      rentMonths: 1,
    });

    const tenancyA = (
      await post(agency, '/tenancies', {
        unitId: unitA.id,
        tenant: { firstName: 'Alice', lastName: 'Alpha', phone: '+254727200023' },
        startDate: RUN_DATE,
        billingDay: 1,
        rentAmount: KES(10_000),
      })
    ).data as { id: string; tenant: { id: string } };

    // Landlord B: NO agreement at all -> deposit must still go to 2200
    const landlordB = (
      await post(agency, '/landlords', {
        name: 'Landlord Beta',
        kind: 'INDIVIDUAL',
        phone: '+254727200024',
        email: 'beta@hodi.invalid',
      })
    ).data as { id: string };

    const propB = (
      await post(agency, '/properties', {
        name: 'Beta Court',
        code: 'BET',
        landlordId: landlordB.id,
      })
    ).data as { id: string };

    const unitB = (
      await post(agency, '/units', {
        propertyId: propB.id,
        number: 'B1',
        rentAmount: KES(12_000),
      })
    ).data as { id: string };

    await post(agency, '/move-in-charges', {
      propertyId: propB.id,
      name: 'Deposit',
      kind: 'DEPOSIT',
      rentMonths: 1,
    });

    await post(agency, '/tenancies', {
      unitId: unitB.id,
      tenant: { firstName: 'Bob', lastName: 'Beta', phone: '+254727200025' },
      startDate: RUN_DATE,
      billingDay: 1,
      rentAmount: KES(12_000),
    });

    // Check move-in invoices BEFORE payment:
    // Landlord A's deposit (10,000) goes to 2300, NOT 2200
    // Landlord B's deposit (12,000) goes to 2200 (default holdDeposits = true)
    const journalBefore = (await get(agency, `/accounting/journal?period=${PERIOD}`)).data as {
      entries: JournalEntryJson[];
    };
    const invA = journalBefore.entries.find(
      (e) => e.source.kind === 'INVOICE' && e.lines.some((l) => l.propertyId === propA.id),
    )!;
    const invB = journalBefore.entries.find(
      (e) => e.source.kind === 'INVOICE' && e.lines.some((l) => l.propertyId === propB.id),
    )!;

    expect(invA.lines.find((l) => l.code === '2300')?.credit).toBe(KES(10_000));
    expect(invA.lines.find((l) => l.code === '2200')).toBeUndefined();

    expect(invB.lines.find((l) => l.code === '2200')?.credit).toBe(KES(12_000));
    expect(invB.lines.find((l) => l.code === '2300')).toBeUndefined();

    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Dep Cash' }))
      .data as { id: string };

    // Pay Landlord A's deposit invoice -> 2310 carries the KES 10,000 deposit
    await post(agency, '/payments', {
      tenantId: tenancyA.tenant.id,
      channelId: cash.id,
      amount: KES(10_000),
      receivedAt: TODAY,
      notifyTenant: false,
    });

    const tb = (await get(agency, `/accounting/trial-balance?period=${PERIOD}`)).data as {
      rows: TrialBalanceRowJson[];
      totals: { debit: string; credit: string };
    };
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(netMovement(tb.rows, '2310')).toBe(BigInt(KES(10_000)));
    expect(netMovement(tb.rows, '2300')).toBe(0n);
    expect(netMovement(tb.rows, '2200')).toBe(BigInt(KES(12_000)));
  });

  it('8 & 9. Host month (stay payment, refund, void) and Host roles (Accountant PUTs chart; Manager views, 403 on PUT)', async () => {
    const ownerPhone = '+254727200031';
    const { owner: host } = await onboardOrg(t, admin, {
      name: 'Coral Stays',
      kind: 'HOST',
      ownerEmail: 'acct2-host@hodi.invalid',
      ownerPhone,
    });

    const prop = (await post(host, '/properties', { name: 'Coral Gardens', code: 'CG' })).data as {
      id: string;
    };
    const listing = (
      await post(host, '/host/listings', {
        propertyId: prop.id,
        unitNumber: 'C1',
        title: 'Coral Studio',
        maxGuests: 2,
        bedrooms: 1,
        bathrooms: 1,
        nightlyPrice: String(KES(5_000)),
        cleaningFee: '0',
        minNights: 1,
      })
    ).data as { id: string };

    const booking = (
      await post(host, '/host/bookings', {
        listingId: listing.id,
        checkIn: TODAY,
        checkOut: '2099-01-05',
        guests: 2,
        guest: { name: 'Amina Hassan', phone: '+254727200032' },
        confirm: true,
      })
    ).data as { id: string; code: string };

    // Record two payments (one will stay, one will be voided) and a refund
    const p1 = (
      await post(host, `/host/bookings/${booking.id}/payments`, {
        method: 'BANK_ACCOUNT',
        amount: String(KES(10_000)),
        reference: 'STAY-BANK-1',
      })
    ).data as { id: string; number: string };

    const p2 = (
      await post(host, `/host/bookings/${booking.id}/payments`, {
        method: 'CASH',
        amount: String(KES(4_000)),
        reference: 'STAY-CASH-VOID',
      })
    ).data as { id: string; number: string };

    await post(
      host,
      `/host/bookings/${booking.id}/payments/${p2.id}/void`,
      { reason: 'Duplicate entry' },
      200,
    );

    await post(host, `/host/bookings/${booking.id}/refunds`, {
      method: 'CASH',
      amount: String(KES(2_000)),
      note: 'Goodwill refund',
    });

    const journal = (await get(host, `/accounting/journal?period=${PERIOD}`)).data as {
      entries: JournalEntryJson[];
      totals: { debit: string; credit: string };
    };
    expect(journal.totals.debit).toBe(journal.totals.credit);

    const kinds = journal.entries.map((e) => e.source.kind);
    expect(kinds).toContain('STAY_PAYMENT');
    expect(kinds).toContain('STAY_REFUND');
    expect(kinds).toContain('STAY_PAYMENT_VOID');

    const p1Entry = journal.entries.find(
      (e) => e.source.kind === 'STAY_PAYMENT' && e.source.id === p1.id,
    )!;
    expect(p1Entry.memo).toBe(`${p1.number} · ${booking.code} · Amina Hassan`);

    const tb = (await get(host, `/accounting/trial-balance?period=${PERIOD}`)).data as {
      rows: TrialBalanceRowJson[];
      totals: { debit: string; credit: string };
    };
    expect(tb.totals.debit).toBe(tb.totals.credit);
    // Net stay income 4600: +10,000 + 4,000 - 4,000 (void) - 2,000 (refund) = +8,000
    expect(netMovement(tb.rows, '4600')).toBe(BigInt(KES(8_000)));

    // Test 9: HOST Accountant can PUT chart; HOST Manager can GET but gets 403 on PUT
    const roles = (await get(host, '/roles')).data as { id: string; name: string }[];
    const accountantRole = roles.find((r) => r.name === 'Accountant')!;
    const managerRole = roles.find((r) => r.name === 'Manager')!;

    await post(host, '/users/invitations', {
      firstName: 'Host',
      lastName: 'Accountant',
      email: 'host-acct@hodi.invalid',
      phone: '+254727200033',
      roleId: accountantRole.id,
    });
    const hostAccountant = await acceptInvite(t, 'host-acct@hodi.invalid');

    await post(host, '/users/invitations', {
      firstName: 'Host',
      lastName: 'Manager',
      email: 'host-mgr@hodi.invalid',
      phone: '+254727200034',
      roleId: managerRole.id,
    });
    const hostManager = await acceptInvite(t, 'host-mgr@hodi.invalid');

    const chartBefore = (await get(hostAccountant, '/accounting/chart')).data as {
      accounts: { code: string; name: string; type: string }[];
      mappings: { key: string; code: string }[];
    };
    await put(
      hostAccountant,
      '/accounting/chart',
      {
        accounts: [
          ...chartBefore.accounts.map((a) => ({ code: a.code, name: a.name, type: a.type })),
          { code: '4610', name: 'Villa stays', type: 'INCOME' },
        ],
        mappings: chartBefore.mappings.map((m) =>
          m.key === 'STAY_INCOME' ? { key: m.key, code: '4610' } : { key: m.key, code: m.code },
        ),
      },
      200,
    );

    // Manager can view chart & journal, but PUT chart is 403
    await get(hostManager, '/accounting/chart', 200);
    await get(hostManager, `/accounting/journal?period=${PERIOD}`, 200);
    await put(
      hostManager,
      '/accounting/chart',
      {
        accounts: chartBefore.accounts.map((a) => ({ code: a.code, name: a.name, type: a.type })),
        mappings: chartBefore.mappings.map((m) => ({ key: m.key, code: m.code })),
      },
      403,
    );
  });

  it('10. Estate funds: sinking fund charge, expense and adjustment go to FUND: (2600 -> custom 2610); operating fund stays on 4100', async () => {
    const { owner: estateOrg } = await onboardOrg(t, admin, {
      name: 'Karen Estate HOA',
      kind: 'LANDLORD',
      ownerEmail: 'acct2-estate@hodi.invalid',
      ownerPhone: '+254727200041',
    });

    const estate = (
      await post(estateOrg, '/properties', {
        name: 'Karen Gardens',
        code: 'KG',
        mode: 'ESTATE',
      })
    ).data as { id: string };

    const unit = (
      await post(estateOrg, '/units', {
        propertyId: estate.id,
        number: 'E1',
        rentAmount: KES(10_000),
      })
    ).data as { id: string };

    const ownerTenancy = (
      await post(estateOrg, `/units/${unit.id}/owners`, {
        quotaBps: 10_000,
        tenant: { firstName: 'Grace', lastName: 'Owner', phone: '+254727200042' },
        startDate: RUN_DATE,
        billingDay: 1,
      })
    ).data as { id: string; tenant: { id: string } };

    const sinking = (
      await post(estateOrg, '/funds', {
        propertyId: estate.id,
        name: 'Roof Sinking',
        kind: 'SINKING',
      })
    ).data as { id: string };

    const operating = (
      await post(estateOrg, '/funds', {
        propertyId: estate.id,
        name: 'General Operating',
        kind: 'OPERATING',
      })
    ).data as { id: string };

    // Sinking charge type & operating charge type billed to estate owners
    await post(estateOrg, '/charge-types', {
      propertyId: estate.id,
      name: 'Roof Sinking Levy',
      kind: 'FIXED',
      amount: KES(5_000),
      billTo: 'OWNER',
      fundId: sinking.id,
    });
    await post(estateOrg, '/charge-types', {
      propertyId: estate.id,
      name: 'Estate Operating Levy',
      kind: 'FIXED',
      amount: KES(3_000),
      billTo: 'OWNER',
      fundId: operating.id,
    });

    // Invoice & pay both charges
    await post(estateOrg, '/invoices/run', { date: RUN_DATE }, 200);
    const cash = (await post(estateOrg, '/payment-channels', { kind: 'CASH', name: 'Estate Cash' }))
      .data as { id: string };
    await post(estateOrg, '/payments', {
      tenantId: ownerTenancy.tenant.id,
      channelId: cash.id,
      amount: KES(8_000),
      receivedAt: TODAY,
      notifyTenant: false,
    });

    // Sinking-fund expense of KES 2,000
    await post(estateOrg, '/expenses', {
      propertyId: estate.id,
      category: 'REPAIRS',
      name: 'Roof membrane',
      amount: KES(2_000),
      incurredOn: TODAY,
      fundId: sinking.id,
    });

    // Sinking-fund adjustment of +KES 10,000
    await post(estateOrg, `/funds/${sinking.id}/adjustments`, {
      amount: KES(10_000),
      memo: 'Opening sinking balance',
    });

    // Chart lists FUND:<sinking.id> but NOT FUND:<operating.id>
    const chart = (await get(estateOrg, '/accounting/chart')).data as {
      accounts: { code: string; name: string; type: string }[];
      mappings: { key: string; code: string; parentKey: string | null }[];
    };
    expect(chart.mappings.find((m) => m.key === `FUND:${sinking.id}`)).toMatchObject({
      code: '2600',
      parentKey: 'FUNDS_HELD',
    });
    expect(chart.mappings.find((m) => m.key === `FUND:${operating.id}`)).toBeUndefined();

    // Default trial balance:
    // 2600: +5,000 (charge) + 10,000 (adj) - 2,000 (expense) = +13,000 credit
    // 4100: +3,000 credit (operating fund charge stays regular charge income)
    const tbDefault = (await get(estateOrg, `/accounting/trial-balance?period=${PERIOD}`)).data as {
      rows: TrialBalanceRowJson[];
      totals: { debit: string; credit: string };
    };
    expect(tbDefault.totals.debit).toBe(tbDefault.totals.credit);
    expect(netMovement(tbDefault.rows, '2600')).toBe(BigInt(KES(13_000)));
    expect(netMovement(tbDefault.rows, '4100')).toBe(BigInt(KES(3_000)));

    // Remap FUND:<sinking.id> to custom 2610 -> all sinking-fund lines move to 2610
    await put(
      estateOrg,
      '/accounting/chart',
      {
        accounts: [
          ...chart.accounts.map((a) => ({ code: a.code, name: a.name, type: a.type })),
          { code: '2610', name: 'Roof Sinking Fund', type: 'LIABILITY' },
        ],
        mappings: chart.mappings.map((m) =>
          m.key === `FUND:${sinking.id}`
            ? { key: m.key, code: '2610' }
            : { key: m.key, code: m.code },
        ),
      },
      200,
    );

    const tbRemapped = (await get(estateOrg, `/accounting/trial-balance?period=${PERIOD}`))
      .data as {
      rows: TrialBalanceRowJson[];
      totals: { debit: string; credit: string };
    };
    expect(tbRemapped.totals.debit).toBe(tbRemapped.totals.credit);
    expect(netMovement(tbRemapped.rows, '2610')).toBe(BigInt(KES(13_000)));
    expect(netMovement(tbRemapped.rows, '2600')).toBe(0n);
  });

  // ── Added at review ──

  it('11. a stay payment just after midnight Nairobi on the 1st is dated the 1st, in the new month', async () => {
    const { owner: host, orgId } = await onboardOrg(t, admin, {
      name: 'Boundary Stays',
      kind: 'HOST',
      ownerEmail: 'acct2-boundary@hodi.invalid',
      ownerPhone: '+254727200091',
    });
    const prop = (await post(host, '/properties', { name: 'Edge House', code: 'EH' })).data as {
      id: string;
    };
    const listing = (
      await post(host, '/host/listings', {
        propertyId: prop.id,
        unitNumber: 'E1',
        title: 'Edge Studio',
        maxGuests: 2,
        bedrooms: 1,
        bathrooms: 1,
        nightlyPrice: String(KES(5_000)),
        cleaningFee: '0',
        minNights: 1,
      })
    ).data as { id: string };
    const booking = (
      await post(host, '/host/bookings', {
        listingId: listing.id,
        checkIn: TODAY,
        checkOut: '2099-01-05',
        guests: 1,
        guest: { name: 'Night Owl', phone: '+254727200092' },
        confirm: true,
      })
    ).data as { id: string };
    // 2025-06-30T21:30Z is 00:30 on 1 July in Nairobi.
    await t.prisma.stayPayment.create({
      data: {
        orgId,
        bookingId: booking.id,
        number: 'SP-BOUNDARY-1',
        kind: 'PAYMENT',
        method: 'CASH',
        amount: BigInt(KES(1_000)),
        receivedAt: new Date('2025-06-30T21:30:00Z'),
      },
    });

    const jun = (await get(host, '/accounting/journal?period=2025-06')).data as {
      entries: JournalEntryJson[];
    };
    expect(jun.entries).toEqual([]);
    const jul = (await get(host, '/accounting/journal?period=2025-07')).data as {
      entries: JournalEntryJson[];
    };
    expect(jul.entries).toHaveLength(1);
    expect(jul.entries[0]).toMatchObject({ date: '2025-07-01', source: { kind: 'STAY_PAYMENT' } });
  });

  it('12. a collection for an invoice issued after the payment is dated by the invoice, in its month only', async () => {
    const { owner: agency, orgId } = await onboardOrg(t, admin, {
      name: 'Early Pay Agency',
      kind: 'AGENCY',
      ownerEmail: 'acct2-early@hodi.invalid',
      ownerPhone: '+254727200093',
    });
    const landlord = (
      await post(agency, '/landlords', {
        name: 'Early Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254727200094',
      })
    ).data as { id: string };
    const prop = (
      await post(agency, '/properties', {
        name: 'Early Court',
        code: 'EC',
        landlordId: landlord.id,
      })
    ).data as { id: string };
    const unit = (
      await post(agency, '/units', { propertyId: prop.id, number: 'E1', rentAmount: KES(10_000) })
    ).data as { id: string };
    const tenancy = (
      await post(agency, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Early', lastName: 'Payer', phone: '+254727200095' },
        startDate: '2025-01-01',
        billingDay: 1,
        rentAmount: KES(10_000),
      })
    ).data as { id: string; tenant: { id: string } };

    const invoice = await t.prisma.invoice.create({
      data: {
        orgId,
        number: 'INV-2025-000901',
        tenancyId: tenancy.id,
        tenantId: tenancy.tenant.id,
        unitId: unit.id,
        propertyId: prop.id,
        period: '2025-03',
        kind: 'MONTHLY',
        issueDate: parseDateOnly('2025-03-01'),
        dueDate: parseDateOnly('2025-03-05'),
        total: BigInt(KES(10_000)),
      },
    });
    // Paid on 28 February, collected against the invoice issued on 1 March.
    await t.prisma.landlordLedgerEntry.create({
      data: {
        orgId,
        landlordId: landlord.id,
        propertyId: prop.id,
        bucket: 'PAYABLE',
        kind: 'COLLECTION',
        amount: BigInt(KES(10_000)),
        invoiceId: invoice.id,
        occurredAt: parseDateOnly('2025-02-28'),
      },
    });

    const feb = (await get(agency, '/accounting/journal?period=2025-02')).data as {
      entries: JournalEntryJson[];
    };
    expect(feb.entries.filter((e) => e.source.kind === 'LANDLORD_COLLECTION')).toEqual([]);
    const mar = (await get(agency, '/accounting/journal?period=2025-03')).data as {
      entries: JournalEntryJson[];
    };
    const collections = mar.entries.filter((e) => e.source.kind === 'LANDLORD_COLLECTION');
    expect(collections).toHaveLength(1);
    expect(collections[0]!.date).toBe('2025-03-01');
  });
});
