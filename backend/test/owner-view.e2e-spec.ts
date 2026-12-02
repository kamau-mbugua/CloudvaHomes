import { inflateSync } from 'node:zlib';
import { decodeJwt } from 'jose';
import { vi } from 'vitest';
import { TokensService } from '../src/modules/auth/tokens.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;

const AGENCY_OWNER = { email: 'ov-agency@example.invalid', phone: '+254700001641' };
const LANDLORD_OWNER = { email: 'ov-landlord@example.invalid', phone: '+254700001642' };
const HOST_OWNER = { email: 'ov-host@example.invalid', phone: '+254700001643' };

const SAMPLE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);

type Res = { status: number; body: any; text: string; headers: Record<string, any> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

/** Decodes hex TJ runs from a PDFKit buffer so tests can inspect rendered header lines directly. */
function extractPdfContent(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const streams: string[] = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const chunk = Buffer.from(m[1]!, 'latin1');
    try {
      streams.push(inflateSync(chunk).toString('latin1'));
    } catch {
      streams.push(m[1]!);
    }
  }
  const joined = streams.join('\n');
  const lines: string[] = [];
  const tjRe = /\[([^\]]+)\]\s*TJ/g;
  let tj: RegExpExecArray | null;
  while ((tj = tjRe.exec(joined)) !== null) {
    const hexParts = Array.from(tj[1]!.matchAll(/<([0-9a-fA-F]+)>/g), (x) => x[1]!).join('');
    if (hexParts) {
      lines.push(Buffer.from(hexParts, 'hex').toString('latin1'));
    }
  }
  return lines.join('\n');
}

describe('Phase 16 slice 4 — Owner view, shared documents, company owners, broadcast audiences & arrears flag (e2e)', () => {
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

  const patch = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const del = async (s: Session, path: string, status = 204) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);

  const getPdf = async (s: Session, path: string, status = 200): Promise<Buffer> => {
    const res = await t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(s))
      .buffer(true)
      .parse((resStream, cb) => {
        const chunks: Buffer[] = [];
        resStream.on('data', (c: Buffer) => chunks.push(c));
        resStream.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    if (res.status !== status) {
      throw new Error(`expected ${status}, got ${res.status}: ${res.body?.toString?.() ?? ''}`);
    }
    return res.body as Buffer;
  };

  async function mintSession(
    base: Session,
    orgId: string | null,
    propertyId?: string | null,
  ): Promise<Session> {
    const payload = decodeJwt(base.token);
    const signed = await tokens.signAccess({
      userId: base.body.user.id,
      orgId,
      propertyId: propertyId ?? (payload.propertyId as string | null) ?? null,
      sessionId: payload.sid as string,
      isPlatformAdmin: false,
    });
    return { ...base, token: signed.token };
  }

  async function setClock(isoDay: string, time = '09:00:00') {
    const now = new Date(`${isoDay}T${time}+03:00`);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    await t.prisma.refreshToken.updateMany({
      data: { expiresAt: new Date(now.getTime() + 90 * 86_400_000) },
    });
    agency = await mintSession(agency, agencyOrgId);
    landlordOrg = await mintSession(landlordOrg, landlordOrgId);
    hostOrg = await mintSession(hostOrg, hostOrgId);
  }

  async function signInAsTenant(phone: string): Promise<Session> {
    await clearRateLimits(t.prisma);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const e164 = phone.startsWith('+') ? phone : `+254${phone.replace(/^0/, '')}`;
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    return { token: res.body.data.accessToken, refreshCookie: null, body: res.body.data };
  }

  async function inviteWithCustomRole(
    ownerSession: Session,
    opts: { email: string; roleId: string; propertyIds?: string[] },
  ): Promise<Session> {
    await clearRateLimits(t.prisma);
    await post(ownerSession, '/users/invitations', {
      firstName: 'Staff',
      lastName: 'Member',
      email: opts.email,
      roleId: opts.roleId,
      ...(opts.propertyIds ? { propertyIds: opts.propertyIds } : {}),
    });
    return acceptInvite(t, opts.email);
  }

  async function uploadFileAs(
    s: Session,
    purpose: string,
    buf: Buffer = SAMPLE_PDF,
    filename = 'minutes.pdf',
    contentType = 'application/pdf',
    expectedStatus = 201,
  ) {
    return check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(s))
        .field('purpose', purpose)
        .attach('file', buf, { filename, contentType }),
      expectedStatus,
    );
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
   * 4-unit estate fixture:
   * - E1: owned by Alice (`o1`), AND owner-occupied by Alice (`occ1`, rent 0)
   * - E2: owned by Brian (`o2`), AND let to Grace Occupant (`occ2`, pure occupant)
   * - E3: owned by Carol (`o3`)
   * - E4: owned by Alice (`o4`, so Alice owns two units: E1 and E4)
   * - Plus a RENTAL property `PVR` with unit `R1` let to Dan Renter (`occR1`)
   */
  async function setUpFourUnitEstate(startDate = '2026-01-01') {
    const landlord = (
      await post(agency, '/landlords', {
        name: 'Ridgeway Owners Association',
        kind: 'COMPANY',
        phone: '+254712164000',
      })
    ).data;

    await post(agency, '/agreements', {
      landlordId: landlord.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 1000,
      commissionableLines: ['RENT', 'CHARGE'],
      remittanceDay: 25,
      lateFeeRecipient: 'AGENCY',
      startDate: '2025-01-01',
    });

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

    const mkUnit = async (propertyId: string, number: string, rentMajor: number) =>
      (await post(agency, '/units', { propertyId, number, rentAmount: KES(rentMajor) })).data;

    const e1 = await mkUnit(estate.id, 'E1', 40_000);
    const e2 = await mkUnit(estate.id, 'E2', 35_000);
    const e3 = await mkUnit(estate.id, 'E3', 28_000);
    const e4 = await mkUnit(estate.id, 'E4', 24_000);
    const r1 = await mkUnit(rental.id, 'R1', 20_000);

    // Alice owns E1 and E4, and also lives in E1 (owner-occupier):
    const o1 = (
      await post(agency, `/units/${e1.id}/owners`, {
        quotaBps: 4000,
        tenant: { firstName: 'Alice', lastName: 'Owner', phone: '+254712164001' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const o4 = (
      await post(agency, `/units/${e4.id}/owners`, {
        quotaBps: 1000,
        tenantId: o1.tenant.id,
        startDate,
        billingDay: 1,
      })
    ).data;
    const occ1 = (
      await post(agency, '/tenancies', {
        unitId: e1.id,
        tenantId: o1.tenant.id,
        rentAmount: 0,
        startDate,
        billingDay: 1,
      })
    ).data;

    // Brian owns E2; Grace rents E2 (pure occupant):
    const o2 = (
      await post(agency, `/units/${e2.id}/owners`, {
        quotaBps: 3000,
        tenant: { firstName: 'Brian', lastName: 'Owner', phone: '+254712164002' },
        startDate,
        billingDay: 1,
      })
    ).data;
    const occ2 = (
      await post(agency, '/tenancies', {
        unitId: e2.id,
        tenant: { firstName: 'Grace', lastName: 'Occupant', phone: '+254712164012' },
        rentAmount: KES(35_000),
        startDate,
        billingDay: 1,
        issueMoveInInvoice: false,
      })
    ).data;

    // Carol owns E3:
    const o3 = (
      await post(agency, `/units/${e3.id}/owners`, {
        quotaBps: 2000,
        tenant: { firstName: 'Carol', lastName: 'Owner', phone: '+254712164003' },
        startDate,
        billingDay: 1,
      })
    ).data;

    // Dan rents R1 in the rental property:
    const occR1 = (
      await post(agency, '/tenancies', {
        unitId: r1.id,
        tenant: { firstName: 'Dan', lastName: 'Renter', phone: '+254712164021' },
        rentAmount: KES(20_000),
        startDate,
        billingDay: 1,
        issueMoveInInvoice: false,
      })
    ).data;

    const cashChannel = (
      await post(agency, '/payment-channels', {
        kind: 'CASH',
        name: 'Office Cash',
      })
    ).data;

    return {
      landlord,
      estate,
      rental,
      e1,
      e2,
      e3,
      e4,
      r1,
      o1,
      o2,
      o3,
      o4,
      occ1,
      occ2,
      occR1,
      cashChannel,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 1. Unit statement (split payment across two units, credit note, staff vs portal, PDFs)
  // ──────────────────────────────────────────────────────────────────────────
  it('1. builds per-unit statements with each unit’s allocated share of a split payment, matching staff and portal + PDFs', async () => {
    await setClock('2026-03-01');
    const fx = await setUpFourUnitEstate('2026-01-01');

    // Issue invoice on E1 (KES 40,000, due 2026-03-08) and E4 (KES 25,000, due 2026-03-09) for Alice:
    const invE1 = (
      await post(agency, '/invoices', {
        tenancyId: fx.o1.id,
        dueDate: '2026-03-08',
        lines: [{ description: 'Service charge E1', amount: KES(40_000) }],
      })
    ).data;

    await setClock('2026-03-02');
    await post(agency, '/invoices', {
      tenancyId: fx.o4.id,
      dueDate: '2026-03-09',
      lines: [{ description: 'Service charge E4', amount: KES(25_000) }],
    });

    // Credit note of KES 5,000 on E1 (so E1 owes 35,000; E4 owes 25,000):
    await setClock('2026-03-03');
    await post(
      agency,
      `/invoices/${invE1.id}/credit-notes`,
      {
        amount: KES(5_000),
        reason: 'Early-bird rebate',
      },
      200,
    );

    // Single payment of KES 50,000 split oldest-first: 35,000 -> E1 (paid in full), 15,000 -> E4 (10,000 left):
    await setClock('2026-03-10');
    const splitPay = (
      await post(agency, '/payments', {
        tenantId: fx.o1.tenant.id,
        channelId: fx.cashChannel.id,
        amount: KES(50_000),
        receivedAt: '2026-03-05',
        reference: 'SPLIT-50K',
      })
    ).data;
    expect(splitPay.allocations).toHaveLength(2);

    // Staff unit statements for E1 and E4:
    const staffStmtE1 = (await get(agency, `/tenancies/${fx.o1.id}/statement`)).data;
    const staffStmtE4 = (await get(agency, `/tenancies/${fx.o4.id}/statement`)).data;

    expect(staffStmtE1.closingBalance).toBe(0);
    expect(staffStmtE1.unit.number).toBe('E1');
    expect(staffStmtE1.entries.map((e: any) => [e.type, e.debit, e.credit])).toEqual([
      ['INVOICE', KES(40_000), 0],
      ['CREDIT_NOTE', 0, KES(5_000)],
      ['PAYMENT', 0, KES(35_000)],
    ]);

    expect(staffStmtE4.closingBalance).toBe(KES(10_000));
    expect(staffStmtE4.unit.number).toBe('E4');
    expect(staffStmtE4.entries.map((e: any) => [e.type, e.debit, e.credit])).toEqual([
      ['INVOICE', KES(25_000), 0],
      ['PAYMENT', 0, KES(15_000)],
    ]);
    // Both unit statements reference the same receipt number with only their unit's share:
    expect(staffStmtE1.entries[2].reference).toBe(splitPay.number);
    expect(staffStmtE4.entries[1].reference).toBe(splitPay.number);

    // Portal unit statements match staff identically:
    const alicePortal = await signInAsTenant('+254712164001');
    const portalStmtE1 = (
      await get(alicePortal, `/tenant/accounts/${fx.o1.tenant.id}/tenancies/${fx.o1.id}/statement`)
    ).data;
    const portalStmtE4 = (
      await get(alicePortal, `/tenant/accounts/${fx.o1.tenant.id}/tenancies/${fx.o4.id}/statement`)
    ).data;
    expect(portalStmtE1).toEqual(staffStmtE1);
    expect(portalStmtE4).toEqual(staffStmtE4);

    // Both staff and portal PDFs return 200 application/pdf:
    const staffPdf = await getPdf(agency, `/tenancies/${fx.o1.id}/statement/pdf`);
    const portalPdf = await getPdf(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/tenancies/${fx.o1.id}/statement/pdf`,
    );
    expect(staffPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(portalPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(extractPdfContent(staffPdf)).toContain('UNIT STATEMENT');

    // Overpayment unallocated credit stays on the account statement and does not distort E4's unit balance:
    await post(agency, '/payments', {
      tenantId: fx.o1.tenant.id,
      channelId: fx.cashChannel.id,
      amount: KES(25_000), // 10k settles invE4, 15k stays unallocated credit
      receivedAt: '2026-03-06',
    });
    const afterE4 = (await get(agency, `/tenancies/${fx.o4.id}/statement`)).data;
    expect(afterE4.closingBalance).toBe(0);
    const acctStmt = (await get(agency, `/tenants/${fx.o1.tenant.id}/statement`)).data;
    expect(acctStmt.creditBalance).toBe(KES(15_000));
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 2. Unit statement access (cross-account 404, archived 404, missing invoices:view 403, property scope 404)
  // ──────────────────────────────────────────────────────────────────────────
  it('2. enforces unit-statement access rules across portal accounts, archived ownerships, permissions and property scope', async () => {
    await setClock('2024-06-01');
    const fx = await setUpFourUnitEstate('2024-01-01');

    // End Carol's E3 ownership on 2024-06-01 with 0 balance, while adding another unit so Carol can still sign in:
    await post(agency, `/tenancies/${fx.o3.id}/end-ownership`, { endDate: '2024-06-01' }, 200);
    const e5 = (
      await post(agency, '/units', {
        propertyId: fx.estate.id,
        number: 'E5',
        rentAmount: KES(20_000),
      })
    ).data;
    await post(agency, `/units/${e5.id}/owners`, {
      tenantId: fx.o3.tenant.id,
      startDate: '2024-06-02',
      billingDay: 1,
    });

    // Advance > 12 months past 2024-06-01 so fx.o3 is archived:
    await setClock('2026-03-10');

    const alicePortal = await signInAsTenant('+254712164001');
    const carolPortal = await signInAsTenant('+254712164003');

    // Another account's tenancy -> 404:
    await get(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/tenancies/${fx.o2.id}/statement`,
      404,
    );
    await getPdf(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/tenancies/${fx.o2.id}/statement/pdf`,
      404,
    );

    // Archived ownership (>12 months ended with 0 balance) -> 404 TENANCY_ARCHIVED:
    const archErr = await get(
      carolPortal,
      `/tenant/accounts/${fx.o3.tenant.id}/tenancies/${fx.o3.id}/statement`,
      404,
    );
    expect(archErr.error.code).toBe('TENANCY_ARCHIVED');

    // Staff with tenancies:view ONLY (missing invoices:view) -> 403:
    const noInvoicesRole = (
      await post(agency, '/roles', {
        name: 'Tenancy Viewer Only',
        permissions: ['properties:view', 'units:view', 'tenancies:view'],
      })
    ).data;
    const tenancyViewer = await inviteWithCustomRole(agency, {
      email: 'tenancy-only@example.invalid',
      roleId: noInvoicesRole.id,
    });
    await get(tenancyViewer, `/tenancies/${fx.o1.id}/statement`, 403);
    await getPdf(tenancyViewer, `/tenancies/${fx.o1.id}/statement/pdf`, 403);

    // Staff with both permissions but scoped to the rental property only -> 404:
    const fullViewerRole = (
      await post(agency, '/roles', {
        name: 'Scoped Accountant',
        permissions: ['properties:view', 'units:view', 'tenancies:view', 'invoices:view'],
      })
    ).data;
    const scopedStaff = await inviteWithCustomRole(agency, {
      email: 'scoped-acct@example.invalid',
      roleId: fullViewerRole.id,
      propertyIds: [fx.rental.id],
    });
    await get(scopedStaff, `/tenancies/${fx.o1.id}/statement`, 404);
    await getPdf(scopedStaff, `/tenancies/${fx.o1.id}/statement/pdf`, 404);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Owner fund statement (reconciliation, negative reversal month, itemised expenses/adjustments, privacy)
  // ──────────────────────────────────────────────────────────────────────────
  it('3. reconciles owner fund statements with staff statements, preserves negative months, and strips unit/owner/invoice/payment identifiers', async () => {
    await setClock('2027-03-01');
    const fx = await setUpFourUnitEstate('2027-01-01');

    const fund = (
      await post(agency, '/funds', {
        propertyId: fx.estate.id,
        name: 'Operating Service Charge',
        kind: 'OPERATING',
      })
    ).data;

    const scCharge = (
      await post(agency, '/charge-types', {
        propertyId: fx.estate.id,
        name: 'Service charge',
        kind: 'FIXED',
        billTo: 'OWNER',
        fundId: fund.id,
        amount: KES(30_000),
      })
    ).data;

    // Issue March 2027 service-charge invoices to E1 (Alice, 40k) and E2 (Brian, 30k):
    const invE1 = (
      await post(agency, '/invoices', {
        tenancyId: fx.o1.id,
        dueDate: '2027-03-08',
        lines: [
          {
            chargeTypeId: scCharge.id,
            description: 'Service charge',
            amount: KES(40_000),
          },
        ],
      })
    ).data;
    const invE2 = (
      await post(agency, '/invoices', {
        tenancyId: fx.o2.id,
        dueDate: '2027-03-08',
        lines: [
          {
            chargeTypeId: scCharge.id,
            description: 'Service charge',
            amount: KES(30_000),
          },
        ],
      })
    ).data;

    // Both Alice and Brian pay in March 2027 (+40k + 30k = +70k contributions in March):
    await setClock('2027-03-10');
    const payAlice = (
      await post(agency, '/payments', {
        tenantId: fx.o1.tenant.id,
        channelId: fx.cashChannel.id,
        amount: KES(40_000),
        receivedAt: '2027-03-05',
      })
    ).data;
    const payBrian = (
      await post(agency, '/payments', {
        tenantId: fx.o2.tenant.id,
        channelId: fx.cashChannel.id,
        amount: KES(30_000),
        receivedAt: '2027-03-08',
      })
    ).data;

    // Record a fund-tagged expense (-12k) and an adjustment (+5k) in March 2027:
    await setClock('2027-03-16');
    await post(agency, '/expenses', {
      propertyId: fx.estate.id,
      fundId: fund.id,
      category: 'REPAIRS',
      name: 'Borehole pump service',
      amount: KES(12_000),
      incurredOn: '2027-03-12',
    });
    await post(agency, `/funds/${fund.id}/adjustments`, {
      amount: KES(5_000),
      memo: 'Opening float transfer',
      date: '2027-03-15',
    });

    // Advance to April 2027 and reverse Brian's payment with NO new payments in April -> April nets -30k!
    await setClock('2027-04-10');
    const revBrian = (
      await post(agency, `/payments/${payBrian.id}/reverse`, { reason: 'Bounced cheque' }, 200)
    ).data;

    const staffStmt = (
      await get(agency, `/funds/${fund.id}/statement?from=2027-03-01&to=2027-04-30`)
    ).data;

    const alicePortal = await signInAsTenant('+254712164001');
    const fundsList = (await get(alicePortal, `/tenant/accounts/${fx.o1.tenant.id}/funds`)).data;
    expect(fundsList).toEqual([
      expect.objectContaining({
        id: fund.id,
        name: 'Operating Service Charge',
        balance: staffStmt.closingBalance,
      }),
    ]);

    const ownerStmt = (
      await get(
        alicePortal,
        `/tenant/accounts/${fx.o1.tenant.id}/funds/${fund.id}/statement?from=2027-03-01&to=2027-04-30`,
      )
    ).data;

    // Clarification #2: exact reconciliation with staff statement + negative month preserved:
    expect(ownerStmt.openingBalance).toBe(staffStmt.openingBalance);
    expect(ownerStmt.closingBalance).toBe(staffStmt.closingBalance);
    expect(ownerStmt.totals).toEqual(staffStmt.totals);

    const contribLines = ownerStmt.entries.filter((e: any) => e.kind === 'CONTRIBUTION');
    expect(contribLines).toEqual([
      expect.objectContaining({
        kind: 'CONTRIBUTION',
        description: 'Owner contributions — March 2027',
        amount: KES(70_000),
      }),
      expect.objectContaining({
        kind: 'CONTRIBUTION',
        description: 'Owner contributions — April 2027',
        amount: -KES(30_000),
      }),
    ]);
    expect(contribLines.reduce((sum: number, l: any) => sum + l.amount, 0)).toBe(
      staffStmt.totals.contributions,
    );

    // Itemised expense and adjustment preserved:
    expect(ownerStmt.entries.find((e: any) => e.kind === 'EXPENSE')).toMatchObject({
      description: 'Borehole pump service',
      amount: -KES(12_000),
    });
    expect(ownerStmt.entries.find((e: any) => e.kind === 'ADJUSTMENT')).toMatchObject({
      description: 'Opening float transfer',
      amount: KES(5_000),
    });

    // Zero leakage of unit numbers, invoice numbers, payment numbers, or owner names:
    const json = JSON.stringify(ownerStmt);
    for (const forbidden of [
      'E1',
      'E2',
      'E3',
      'E4',
      invE1.number,
      invE2.number,
      payAlice.number,
      payBrian.number,
      revBrian.number,
      'Alice',
      'Brian',
      'Carol',
    ]) {
      expect(json).not.toContain(forbidden);
    }

    // Portal PDF returns 200 application/pdf and contains no owner names or unit numbers:
    const ownerFundPdf = await getPdf(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/funds/${fund.id}/statement/pdf?from=2027-03-01&to=2027-04-30`,
    );
    expect(ownerFundPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const pdfText = extractPdfContent(ownerFundPdf);
    expect(pdfText).toContain('Owner contributions');
    expect(pdfText).not.toContain('Brian');
    expect(pdfText).not.toContain(invE1.number);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 4. Fund access (occupant 404, former owner 404, another estate's owner 404, >24 months 422)
  // ──────────────────────────────────────────────────────────────────────────
  it('4. blocks occupants, former owners and owners of other estates from fund statements, and rejects ranges > 24 months', async () => {
    await setClock('2026-05-10');
    const fx = await setUpFourUnitEstate('2026-01-01');

    const fund = (
      await post(agency, '/funds', {
        propertyId: fx.estate.id,
        name: 'Sinking Fund',
        kind: 'SINKING',
      })
    ).data;

    // Second estate in the same org with its own owner:
    const otherEstate = (
      await post(agency, '/properties', {
        name: 'Valley View Court',
        code: 'VVC',
        mode: 'ESTATE',
        landlordId: fx.landlord.id,
      })
    ).data;
    const v1 = (
      await post(agency, '/units', {
        propertyId: otherEstate.id,
        number: 'V1',
        rentAmount: KES(30_000),
      })
    ).data;
    const otherEstateOwner = (
      await post(agency, `/units/${v1.id}/owners`, {
        tenant: { firstName: 'Victor', lastName: 'Other', phone: '+254712164099' },
        startDate: '2026-01-01',
        billingDay: 1,
      })
    ).data;

    // End Carol's ownership on E3 -> former owner:
    await post(agency, `/tenancies/${fx.o3.id}/end-ownership`, { endDate: '2026-05-01' }, 200);

    const gracePortal = await signInAsTenant('+254712164012'); // occupant on E2
    const carolPortal = await signInAsTenant('+254712164003'); // former owner on E3
    const victorPortal = await signInAsTenant('+254712164099'); // owner on VVC
    const alicePortal = await signInAsTenant('+254712164001'); // current owner on RWG

    // Occupant sees empty funds list and gets 404 on statement + PDF:
    expect((await get(gracePortal, `/tenant/accounts/${fx.occ2.tenant.id}/funds`)).data).toEqual(
      [],
    );
    await get(gracePortal, `/tenant/accounts/${fx.occ2.tenant.id}/funds/${fund.id}/statement`, 404);
    await getPdf(
      gracePortal,
      `/tenant/accounts/${fx.occ2.tenant.id}/funds/${fund.id}/statement/pdf`,
      404,
    );

    // Former owner sees empty funds list and gets 404:
    expect((await get(carolPortal, `/tenant/accounts/${fx.o3.tenant.id}/funds`)).data).toEqual([]);
    await get(carolPortal, `/tenant/accounts/${fx.o3.tenant.id}/funds/${fund.id}/statement`, 404);

    // Owner of another estate gets 404 on RWG's fund:
    await get(
      victorPortal,
      `/tenant/accounts/${otherEstateOwner.tenant.id}/funds/${fund.id}/statement`,
      404,
    );

    // Period > 24 months -> 422:
    await get(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/funds/${fund.id}/statement?from=2024-01-01&to=2026-01-01`,
      422,
    );
    // Exactly 24 months -> 200:
    await get(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/funds/${fund.id}/statement?from=2024-01-01&to=2025-12-31`,
      200,
    );
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 5. Shared estate documents (CRUD, mode/org/purpose guards, owner download, occupant/former/other-org 404, permission 403)
  // ──────────────────────────────────────────────────────────────────────────
  it('5. manages shared estate documents and serves files only to current unit owners and authorised staff', async () => {
    await setClock('2026-06-10');
    const fx = await setUpFourUnitEstate('2026-01-01');

    // Host org -> 409:
    await get(hostOrg, `/estate-documents?propertyId=${fx.estate.id}`, 409);

    // Rental property -> 422 on create (and empty list on GET):
    const upForRental = (await uploadFileAs(agency, 'ESTATE_DOCUMENT')).data;
    expect((await get(agency, `/estate-documents?propertyId=${fx.rental.id}`)).data).toEqual([]);
    await post(
      agency,
      '/estate-documents',
      {
        propertyId: fx.rental.id,
        title: 'Rental notice',
        category: 'NOTICE',
        uploadId: upForRental.id,
      },
      422,
    );

    // Upload of another purpose -> 422:
    const wrongPurpose = (await uploadFileAs(agency, 'EXPENSE_RECEIPT')).data;
    await post(
      agency,
      '/estate-documents',
      {
        propertyId: fx.estate.id,
        title: 'Wrong upload',
        category: 'ACCOUNTS',
        uploadId: wrongPurpose.id,
      },
      422,
    );

    // Staff upload + create + list + raw upload read:
    const customPdf = Buffer.from(
      '%PDF-1.4\n% Ridgeway AGM Minutes 2026\n1 0 obj <<>> endobj\n%%EOF\n',
    );
    const up = (await uploadFileAs(agency, 'ESTATE_DOCUMENT', customPdf, 'agm-2026.pdf')).data;
    const createdDoc = (
      await post(agency, '/estate-documents', {
        propertyId: fx.estate.id,
        title: '2026 AGM Minutes',
        category: 'AGM_MINUTES',
        uploadId: up.id,
      })
    ).data;
    expect(createdDoc).toMatchObject({
      title: '2026 AGM Minutes',
      category: 'AGM_MINUTES',
      contentType: 'application/pdf',
    });

    const staffList = (await get(agency, `/estate-documents?propertyId=${fx.estate.id}`)).data;
    expect(staffList).toHaveLength(1);
    expect(staffList[0].id).toBe(createdDoc.id);

    const staffBytes = await getPdf(agency, `/uploads/${up.id}/content`);
    expect(Buffer.compare(staffBytes, customPdf)).toBe(0);

    // Staff without properties:update -> 403 on upload/create/delete, 200 on list/read:
    const viewerRole = (
      await post(agency, '/roles', {
        name: 'Property Viewer',
        permissions: ['properties:view'],
      })
    ).data;
    const propViewer = await inviteWithCustomRole(agency, {
      email: 'prop-viewer@example.invalid',
      roleId: viewerRole.id,
    });
    await get(propViewer, `/estate-documents?propertyId=${fx.estate.id}`, 200);
    await getPdf(propViewer, `/uploads/${up.id}/content`, 200);
    await uploadFileAs(propViewer, 'ESTATE_DOCUMENT', customPdf, 'x.pdf', 'application/pdf', 403);
    await post(
      propViewer,
      '/estate-documents',
      {
        propertyId: fx.estate.id,
        title: 'Blocked',
        category: 'RULES',
        uploadId: upForRental.id,
      },
      403,
    );
    await del(propViewer, `/estate-documents/${createdDoc.id}`, 403);

    // Current owner (Alice, owns E1 + E4) lists document once and downloads exact bytes:
    const alicePortal = await signInAsTenant('+254712164001');
    const ownerDocs = (await get(alicePortal, `/tenant/accounts/${fx.o1.tenant.id}/documents`))
      .data;
    expect(ownerDocs).toHaveLength(1);
    expect(ownerDocs[0]).toMatchObject({
      id: createdDoc.id,
      title: '2026 AGM Minutes',
      category: 'AGM_MINUTES',
    });
    const ownerBytes = await getPdf(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/documents/${createdDoc.id}/file`,
    );
    expect(Buffer.compare(ownerBytes, customPdf)).toBe(0);

    // Pure occupant (Grace) -> empty list + 404 on file:
    const gracePortal = await signInAsTenant('+254712164012');
    expect(
      (await get(gracePortal, `/tenant/accounts/${fx.occ2.tenant.id}/documents`)).data,
    ).toEqual([]);
    await getPdf(
      gracePortal,
      `/tenant/accounts/${fx.occ2.tenant.id}/documents/${createdDoc.id}/file`,
      404,
    );

    // Former owner (Carol after end-ownership) -> empty list + 404 on file:
    await post(agency, `/tenancies/${fx.o3.id}/end-ownership`, { endDate: '2026-06-05' }, 200);
    const carolPortal = await signInAsTenant('+254712164003');
    expect((await get(carolPortal, `/tenant/accounts/${fx.o3.tenant.id}/documents`)).data).toEqual(
      [],
    );
    await getPdf(
      carolPortal,
      `/tenant/accounts/${fx.o3.tenant.id}/documents/${createdDoc.id}/file`,
      404,
    );

    // Another org's owner -> 404:
    const otherOrgEst = (
      await post(landlordOrg, '/properties', {
        name: 'Karen Court',
        code: 'KRC',
        mode: 'ESTATE',
      })
    ).data;
    const k1 = (
      await post(landlordOrg, '/units', {
        propertyId: otherOrgEst.id,
        number: 'K1',
        rentAmount: KES(50_000),
      })
    ).data;
    const otherOrgOwner = (
      await post(landlordOrg, `/units/${k1.id}/owners`, {
        tenant: { firstName: 'Ken', lastName: 'OtherOrg', phone: '+254712164088' },
        startDate: '2026-01-01',
        billingDay: 1,
      })
    ).data;
    const kenPortal = await signInAsTenant('+254712164088');
    await getPdf(
      kenPortal,
      `/tenant/accounts/${otherOrgOwner.tenant.id}/documents/${createdDoc.id}/file`,
      404,
    );

    // Staff deletes the document -> 204, removed from list, and owner can no longer download:
    await del(agency, `/estate-documents/${createdDoc.id}`, 204);
    expect((await get(agency, `/estate-documents?propertyId=${fx.estate.id}`)).data).toEqual([]);
    await getPdf(
      alicePortal,
      `/tenant/accounts/${fx.o1.tenant.id}/documents/${createdDoc.id}/file`,
      404,
    );
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 6. Broadcast audiences (OWNERS, EVERYONE deduplicating owner-occupiers, OCCUPANTS, RENTAL 422)
  // ──────────────────────────────────────────────────────────────────────────
  it('6. targets OWNERS, EVERYONE (deduplicated for owner-occupiers) and OCCUPANTS, and rejects OWNERS/EVERYONE on rental-only broadcasts', async () => {
    await setClock('2026-07-01', '09:00:00');
    const fx = await setUpFourUnitEstate('2026-01-01');

    const waitDone = async (id: string) => {
      for (let i = 0; i < 40; i++) {
        const b = (await get(agency, `/broadcasts/${id}`)).data;
        if (b.status === 'DONE') return b;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('broadcast did not finish');
    };

    // OWNERS or EVERYONE targeting only a RENTAL property -> 422:
    await post(
      agency,
      '/broadcasts/preview',
      { propertyIds: [fx.rental.id], audience: 'OWNERS' },
      422,
    );
    await post(
      agency,
      '/broadcasts',
      { propertyIds: [fx.rental.id], audience: 'EVERYONE', text: 'AGM notice' },
      422,
    );

    // Preview counts on the estate:
    expect(
      (await post(agency, '/broadcasts/preview', { propertyIds: [fx.estate.id] }, 200)).data
        .recipients,
    ).toBe(2);
    expect(
      (
        await post(
          agency,
          '/broadcasts/preview',
          { propertyIds: [fx.estate.id], audience: 'OWNERS' },
          200,
        )
      ).data.recipients,
    ).toBe(3);
    expect(
      (
        await post(
          agency,
          '/broadcasts/preview',
          { propertyIds: [fx.estate.id], audience: 'EVERYONE' },
          200,
        )
      ).data.recipients,
    ).toBe(4);

    // 1) Send OWNERS broadcast:
    const beforeOwners = outbox.length;
    const bOwners = (
      await post(
        agency,
        '/broadcasts',
        { propertyIds: [fx.estate.id], audience: 'OWNERS', text: 'AGM on Friday at 6pm.' },
        202,
      )
    ).data;
    await waitDone(bOwners.id);
    const ownerSmsRecipients = outbox
      .slice(beforeOwners)
      .filter((m) => m.channel === 'sms')
      .map((m) => m.to)
      .sort();
    expect(ownerSmsRecipients).toEqual([
      '+254712164001', // Alice (once despite owning E1 & E4)
      '+254712164002', // Brian
      '+254712164003', // Carol
    ]);

    await setClock('2026-07-01', '09:05:00');

    // 2) Send EVERYONE broadcast (Alice is both owner & occupant of E1 -> gets ONE SMS, not two!):
    const beforeEveryone = outbox.length;
    const bEveryone = (
      await post(
        agency,
        '/broadcasts',
        { propertyIds: [fx.estate.id], audience: 'EVERYONE', text: 'Gate resurfacing tomorrow.' },
        202,
      )
    ).data;
    await waitDone(bEveryone.id);
    const everyoneSmsRecipients = outbox
      .slice(beforeEveryone)
      .filter((m) => m.channel === 'sms')
      .map((m) => m.to)
      .sort();
    expect(everyoneSmsRecipients).toEqual([
      '+254712164001', // Alice ONCE
      '+254712164002', // Brian
      '+254712164003', // Carol
      '+254712164012', // Grace
    ]);

    await setClock('2026-07-01', '09:10:00');

    // 3) Default OCCUPANTS broadcast reaches only Alice + Grace:
    const beforeOcc = outbox.length;
    const bOcc = (
      await post(
        agency,
        '/broadcasts',
        { propertyIds: [fx.estate.id], text: 'Bin collection moved to Tuesday.' },
        202,
      )
    ).data;
    await waitDone(bOcc.id);
    const occSmsRecipients = outbox
      .slice(beforeOcc)
      .filter((m) => m.channel === 'sms')
      .map((m) => m.to)
      .sort();
    expect(occSmsRecipients).toEqual(['+254712164001', '+254712164012']);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 7. Company name (Clarification #1: all 4 PDFs with & without companyName, search, portal accounts)
  // ──────────────────────────────────────────────────────────────────────────
  it('7. stores and searches companyName, shows company + Attn on all 4 PDFs when set, and leaves PDFs unchanged when unset', async () => {
    await setClock('2026-08-01');
    const fx = await setUpFourUnitEstate('2026-01-01');

    // Set companyName on Brian; leave Alice without companyName:
    const updatedBrian = (
      await patch(agency, `/tenants/${fx.o2.tenant.id}`, {
        companyName: 'Savannah Holdings Ltd',
      })
    ).data;
    expect(updatedBrian.companyName).toBe('Savannah Holdings Ltd');

    // Search by companyName finds Brian:
    const found = (await get(agency, '/tenants?q=Savannah')).data;
    expect(found.map((r: any) => r.id)).toEqual([fx.o2.tenant.id]);
    expect(found[0].companyName).toBe('Savannah Holdings Ltd');

    // Alice has companyName: null:
    const aliceRow = (await get(agency, `/tenants/${fx.o1.tenant.id}`)).data;
    expect(aliceRow.companyName).toBeNull();

    // Portal /tenant/accounts (`mine`) returns companyName as account name for Brian, and First Last for Alice:
    const brianPortal = await signInAsTenant('+254712164002');
    const brianAccounts = (await get(brianPortal, '/tenant/accounts')).data;
    expect(brianAccounts[0]).toMatchObject({
      tenantId: fx.o2.tenant.id,
      name: 'Savannah Holdings Ltd',
      companyName: 'Savannah Holdings Ltd',
      firstName: 'Brian',
      lastName: 'Owner',
    });

    const alicePortal = await signInAsTenant('+254712164001');
    const aliceAccounts = (await get(alicePortal, '/tenant/accounts')).data;
    expect(aliceAccounts[0]).toMatchObject({
      tenantId: fx.o1.tenant.id,
      name: 'Alice Owner',
      companyName: null,
    });

    // Issue invoice + payment for both Brian (company) and Alice (individual):
    const invBrian = (
      await post(agency, '/invoices', {
        tenancyId: fx.o2.id,
        dueDate: '2026-08-08',
        lines: [{ description: 'Service charge', amount: KES(30_000) }],
      })
    ).data;
    await setClock('2026-08-10');
    const payBrian = (
      await post(agency, '/payments', {
        tenantId: fx.o2.tenant.id,
        channelId: fx.cashChannel.id,
        amount: KES(30_000),
        receivedAt: '2026-08-05',
      })
    ).data;

    await setClock('2026-08-01');
    const invAlice = (
      await post(agency, '/invoices', {
        tenancyId: fx.o1.id,
        dueDate: '2026-08-08',
        lines: [{ description: 'Service charge', amount: KES(40_000) }],
      })
    ).data;
    await setClock('2026-08-10');
    const payAlice = (
      await post(agency, '/payments', {
        tenantId: fx.o1.tenant.id,
        channelId: fx.cashChannel.id,
        amount: KES(40_000),
        receivedAt: '2026-08-05',
      })
    ).data;

    // All 4 PDFs for Brian (companyName set) include companyName + Attn: Brian Owner:
    const brianInvPdf = extractPdfContent(await getPdf(agency, `/invoices/${invBrian.id}/pdf`));
    const brianRctPdf = extractPdfContent(await getPdf(agency, `/payments/${payBrian.id}/receipt`));
    const brianStmtPdf = extractPdfContent(
      await getPdf(agency, `/tenants/${fx.o2.tenant.id}/statement/pdf`),
    );
    const brianUnitStmtPdf = extractPdfContent(
      await getPdf(agency, `/tenancies/${fx.o2.id}/statement/pdf`),
    );

    expect(brianInvPdf).toContain(`Savannah Holdings Ltd (${fx.o2.tenant.code})`);
    expect(brianInvPdf).toContain('Attn: Brian Owner');
    expect(brianRctPdf).toContain(`Savannah Holdings Ltd (${fx.o2.tenant.code})`);
    expect(brianRctPdf).toContain('Attn: Brian Owner');
    expect(brianStmtPdf).toContain(`Savannah Holdings Ltd (${fx.o2.tenant.code})`);
    expect(brianStmtPdf).toContain('ATTN');
    expect(brianStmtPdf).toContain('Brian Owner');
    expect(brianUnitStmtPdf).toContain(`Savannah Holdings Ltd (${fx.o2.tenant.code})`);
    expect(brianUnitStmtPdf).toContain('ATTN');
    expect(brianUnitStmtPdf).toContain('Brian Owner');

    // Clarification #1: All 4 PDFs for Alice (no companyName) have NO Attn line and render identically to before:
    const aliceInvPdf = extractPdfContent(await getPdf(agency, `/invoices/${invAlice.id}/pdf`));
    const aliceRctPdf = extractPdfContent(await getPdf(agency, `/payments/${payAlice.id}/receipt`));
    const aliceStmtPdf = extractPdfContent(
      await getPdf(agency, `/tenants/${fx.o1.tenant.id}/statement/pdf`),
    );
    const aliceUnitStmtPdf = extractPdfContent(
      await getPdf(agency, `/tenancies/${fx.o1.id}/statement/pdf`),
    );

    for (const text of [aliceInvPdf, aliceRctPdf, aliceStmtPdf, aliceUnitStmtPdf]) {
      expect(text).toContain(`Alice Owner (${fx.o1.tenant.code})`);
      expect(text).not.toContain('Attn:');
      expect(text).not.toContain('ATTN');
    }
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 8. Arrears flag (off by default, 31d restricted vs 30d not restricted, RENTAL 422, hidden without invoices:view)
  // ──────────────────────────────────────────────────────────────────────────
  it('8. computes the estate arrears flag (> N days), rejects setting it on RENTAL properties, and hides it without invoices:view', async () => {
    await setClock('2026-09-01');
    const fx = await setUpFourUnitEstate('2026-01-01');

    // Setting restrictAmenitiesAfterDays on a RENTAL property -> 422:
    await patch(agency, `/properties/${fx.rental.id}`, { restrictAmenitiesAfterDays: 30 }, 422);

    // Issue overdue invoices:
    // - E1: due 2026-09-01 -> on 2026-10-02 it is 31 days overdue
    // - E2: due 2026-09-02 -> on 2026-10-02 it is 30 days overdue
    await post(agency, '/invoices', {
      tenancyId: fx.o1.id,
      dueDate: '2026-09-01',
      lines: [{ description: 'Service charge', amount: KES(40_000) }],
    });
    await post(agency, '/invoices', {
      tenancyId: fx.o2.id,
      dueDate: '2026-09-02',
      lines: [{ description: 'Service charge', amount: KES(30_000) }],
    });

    await setClock('2026-10-02');

    // Off by default (restrictAmenitiesAfterDays: null) -> restricted: false even at 31 days:
    const unitsDefault = (await get(agency, `/units?propertyId=${fx.estate.id}`)).data;
    const e1Default = unitsDefault.find((u: any) => u.id === fx.e1.id);
    expect(e1Default.arrears).toEqual({
      overdueAmount: KES(40_000),
      oldestOverdueDays: 31,
      restricted: false,
    });

    // Enable restrictAmenitiesAfterDays: 30 on the estate:
    const updatedEstate = (
      await patch(agency, `/properties/${fx.estate.id}`, { restrictAmenitiesAfterDays: 30 })
    ).data;
    expect(updatedEstate.restrictAmenitiesAfterDays).toBe(30);

    const unitsFlagged = (await get(agency, `/units?propertyId=${fx.estate.id}`)).data;
    const e1Flagged = unitsFlagged.find((u: any) => u.id === fx.e1.id);
    const e2Flagged = unitsFlagged.find((u: any) => u.id === fx.e2.id);
    const e3Flagged = unitsFlagged.find((u: any) => u.id === fx.e3.id);

    // 31 days > 30 -> restricted: true!
    expect(e1Flagged.arrears).toEqual({
      overdueAmount: KES(40_000),
      oldestOverdueDays: 31,
      restricted: true,
    });
    // 30 days == 30 -> restricted: false!
    expect(e2Flagged.arrears).toEqual({
      overdueAmount: KES(30_000),
      oldestOverdueDays: 30,
      restricted: false,
    });
    // No overdue invoices -> restricted: false:
    expect(e3Flagged.arrears).toEqual({
      overdueAmount: 0,
      oldestOverdueDays: 0,
      restricted: false,
    });

    // Rental unit never includes `arrears`:
    const rentalUnit = (await get(agency, `/units/${fx.r1.id}`)).data;
    expect(rentalUnit.arrears).toBeUndefined();

    // Staff with units:view (and properties:view) WITHOUT invoices:view does NOT receive `arrears`:
    const caretakerRole = (
      await post(agency, '/roles', {
        name: 'Estate Caretaker',
        permissions: ['properties:view', 'units:view'],
      })
    ).data;
    const caretaker = await inviteWithCustomRole(agency, {
      email: 'estate-ct@example.invalid',
      roleId: caretakerRole.id,
    });

    const ctUnits = (await get(caretaker, `/units?propertyId=${fx.estate.id}`)).data;
    expect(ctUnits.find((u: any) => u.id === fx.e1.id).arrears).toBeUndefined();
    const ctUnitDetail = (await get(caretaker, `/units/${fx.e1.id}`)).data;
    expect(ctUnitDetail.arrears).toBeUndefined();
  });
});
