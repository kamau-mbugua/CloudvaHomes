import sharp from 'sharp';
import { emptyContext, runWithContext } from '../src/common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { addDays, periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { LateFeesService } from '../src/modules/billing/late-fees/late-fees.service.js';
import { DarajaClient, type StkQueryResult } from '../src/modules/mpesa/daraja.client.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { PlatformBillingService } from '../src/modules/platform/platform-billing.service.js';
import { previousPeriod } from '../src/modules/platform/platform-math.js';
import { TenantAccountsService } from '../src/modules/tenant-portal/tenant-accounts.service.js';
import {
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

const TODAY = todayInNairobi();
const PERIOD = periodOf(TODAY);
const RUN_DATE = `${PERIOD}-01`;
const LAST_PERIOD = previousPeriod(TODAY);
const LAST_START = `${LAST_PERIOD}-01`;
const KES = (major: number) => major * 100;

const AGENCY_OWNER = { email: 'estate-agency@example.invalid', phone: '+254700001601' };
const LANDLORD_OWNER = { email: 'estate-landlord@example.invalid', phone: '+254700001602' };

class FakeDaraja extends DarajaClient {
  pushes: { checkoutRequestId: string; amountKes?: number; phone?: string }[] = [];
  answers = new Map<string, StkQueryResult>();
  stkPush(_t: unknown, r: { amountKes?: number; phone?: string }) {
    const checkoutRequestId = `ws_CO_EST_${this.pushes.length + 1}`;
    this.pushes.push({ checkoutRequestId, amountKes: r.amountKes, phone: r.phone });
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId });
  }
  stkQuery(_t: unknown, q: { checkoutRequestId: string }) {
    return Promise.resolve(
      this.answers.get(q.checkoutRequestId) ?? { resultCode: null, resultDesc: 'processing' },
    );
  }
  registerC2b() {
    return Promise.resolve();
  }
}

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Phase 16 slice 1 — Estate mode, unit owners and who pays (e2e)', () => {
  let t: TestApp;
  let fake: FakeDaraja;
  let realJpeg: Buffer;
  let admin: Session;
  let agency: Session;
  let agencyOrgId: string;
  let landlordOrg: Session;

  const post = async (
    s: Session,
    path: string,
    body: object = {},
    status = 201,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const put = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().put(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const patch = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);

  const del = async (s: Session, path: string, status = 200) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  beforeAll(async () => {
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    process.env.PUBLIC_API_URL = 'https://api.example.invalid';
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    realJpeg = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();
    fake = new FakeDaraja();
    t = await createTestApp([], (b) => b.overrideProvider(DarajaClient).useValue(fake));
  });

  afterAll(async () => {
    delete process.env.MPESA_CALLBACK_IPS;
    delete process.env.PUBLIC_API_URL;
    delete process.env.SITE_DOMAIN;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    fake.pushes = [];
    fake.answers.clear();
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId: agencyOrgId, owner: agency } = await onboardOrg(t, admin, {
      name: 'Oakwood Estate Management',
      kind: 'AGENCY',
      ownerEmail: AGENCY_OWNER.email,
      ownerPhone: AGENCY_OWNER.phone,
    }));
    ({ owner: landlordOrg } = await onboardOrg(t, admin, {
      name: 'Self Managed Courts',
      kind: 'LANDLORD',
      ownerEmail: LANDLORD_OWNER.email,
      ownerPhone: LANDLORD_OWNER.phone,
    }));
  });

  async function uploadPhoto(s: Session, purpose: string, filename = 'photo.jpg'): Promise<string> {
    const res = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(s))
        .field('purpose', purpose)
        .attach('file', realJpeg, { filename, contentType: 'image/jpeg' }),
      201,
    );
    return res.data.id as string;
  }

  async function signInAsTenant(phone: string): Promise<Session> {
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const e164 = phone.startsWith('+') ? phone : `+254${phone.replace(/^0/, '')}`;
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    return { token: res.body.data.accessToken, refreshCookie: null, body: res.body.data };
  }

  /**
   * Shared estate fixture:
   * - Agency with landlord + agreement (`lateFeeRecipient: 'AGENCY'`).
   * - `EST` (`ESTATE` property):
   *   - `E1`: owned by `e1Owner`, nobody living there;
   *   - `E2`: owned by `e2Owner`, let to `e2Tenant`;
   *   - `E3`: owner-occupied by `e3Owner` (`OWNERSHIP` + rent-0 `OCCUPANCY`).
   * - `RNT` (`RENTAL` property):
   *   - `R1`: let to `r1Tenant`;
   *   - `R2`: vacant.
   */
  async function setUpEstateFixture(opts: { withCharges?: boolean; startDate?: string } = {}) {
    const start = opts.startDate ?? LAST_START;
    const landlord = (
      await post(agency, '/landlords', {
        name: 'Oakwood Residents Association',
        kind: 'COMPANY',
        phone: '0700001610',
        email: 'board@oakwood.example.invalid',
      })
    ).data;
    await post(agency, '/agreements', {
      landlordId: landlord.id,
      commissionBasis: 'PERCENT_OF_COLLECTED',
      commissionBps: 800,
      remittanceDay: 5,
      startDate: start,
      lateFeeRecipient: 'AGENCY',
    });

    const estate = (
      await post(agency, '/properties', {
        name: 'Oakwood Gardens',
        code: 'EST',
        mode: 'ESTATE',
        landlordId: landlord.id,
        location: 'Karen, Nairobi',
      })
    ).data;
    expect(estate.mode).toBe('ESTATE');

    const rental = (
      await post(agency, '/properties', {
        name: 'Cedar Apartments',
        code: 'RNT',
        landlordId: landlord.id,
        location: 'Kilimani, Nairobi',
      })
    ).data;
    expect(rental.mode).toBe('RENTAL');

    await post(agency, '/units/bulk', {
      propertyId: estate.id,
      numbers: ['E1', 'E2', 'E3'],
      rentAmount: KES(25_000),
    });
    const estateUnits = (await get(agency, `/units?propertyId=${estate.id}`)).data as {
      id: string;
      number: string;
    }[];
    const e1 = estateUnits.find((u) => u.number === 'E1')!;
    const e2 = estateUnits.find((u) => u.number === 'E2')!;
    const e3 = estateUnits.find((u) => u.number === 'E3')!;

    await post(agency, '/units/bulk', {
      propertyId: rental.id,
      numbers: ['R1', 'R2'],
      rentAmount: KES(18_000),
    });
    const rentalUnits = (await get(agency, `/units?propertyId=${rental.id}`)).data as {
      id: string;
      number: string;
    }[];
    const r1 = rentalUnits.find((u) => u.number === 'R1')!;
    const r2 = rentalUnits.find((u) => u.number === 'R2')!;

    // Pre-register E2's owner as an existing Tenant record, add E1 as a new Tenant inline.
    const existingE2OwnerTenant = (
      await post(agency, '/tenants', {
        firstName: 'Beatrice',
        lastName: 'OwnerTwo',
        phone: '0712160002',
        email: 'beatrice.owner@example.invalid',
      })
    ).data;

    const e1Ownership = (
      await post(agency, `/units/${e1.id}/owners`, {
        tenant: {
          firstName: 'Amina',
          lastName: 'OwnerOne',
          phone: '0712160001',
          email: 'amina.owner@example.invalid',
        },
        startDate: start,
        billingDay: 1,
        quotaBps: 300,
      })
    ).data;

    const e2Ownership = (
      await post(agency, `/units/${e2.id}/owners`, {
        tenantId: existingE2OwnerTenant.id,
        startDate: start,
        billingDay: 1,
        quotaBps: 350,
      })
    ).data;

    const e3Ownership = (
      await post(agency, `/units/${e3.id}/owners`, {
        tenant: {
          firstName: 'Charles',
          lastName: 'OwnerThree',
          phone: '0712160003',
          email: 'charles.owner@example.invalid',
        },
        startDate: start,
        billingDay: 1,
        quotaBps: 350,
      })
    ).data;

    // Move in E2 tenant (paying KES 25,000), E3 owner-occupier (rent 0), and R1 tenant.
    const e2Occupancy = (
      await post(agency, '/tenancies', {
        unitId: e2.id,
        tenant: {
          firstName: 'David',
          lastName: 'RenterTwo',
          phone: '0712160012',
          email: 'david.renter@example.invalid',
        },
        rentAmount: KES(25_000),
        startDate: start,
        billingDay: 1,
        issueMoveInInvoice: false,
      })
    ).data;

    const e3Occupancy = (
      await post(agency, '/tenancies', {
        unitId: e3.id,
        tenantId: e3Ownership.tenant.id,
        rentAmount: 0,
        startDate: start,
        billingDay: 1,
      })
    ).data;

    const r1Occupancy = (
      await post(agency, '/tenancies', {
        unitId: r1.id,
        tenant: {
          firstName: 'Esther',
          lastName: 'RenterOne',
          phone: '0712160021',
        },
        rentAmount: KES(18_000),
        startDate: start,
        billingDay: 1,
        issueMoveInInvoice: false,
      })
    ).data;

    let charges:
      | {
          serviceCharge: { id: string };
          water: { id: string };
          garbage: { id: string };
          meters: { e1: { id: string }; e2: { id: string }; e3: { id: string } };
        }
      | undefined;

    if (opts.withCharges) {
      const serviceCharge = (
        await post(agency, '/charge-types', {
          propertyId: estate.id,
          name: 'Service charge',
          kind: 'FIXED',
          amount: KES(5_000),
          billTo: 'OWNER',
        })
      ).data;
      const water = (
        await post(agency, '/charge-types', {
          propertyId: estate.id,
          name: 'Water',
          kind: 'METERED',
          unitRate: KES(150),
          unitLabel: 'm³',
          billTo: 'OCCUPANT_OR_OWNER',
        })
      ).data;
      const garbage = (
        await post(agency, '/charge-types', {
          propertyId: estate.id,
          name: 'Garbage',
          kind: 'FIXED',
          amount: KES(500),
          billTo: 'OCCUPANT',
        })
      ).data;

      const m1 = (
        await post(agency, '/meters', {
          unitId: e1.id,
          chargeTypeId: water.id,
          serialNo: 'EST-W-E1',
          initialReading: '100',
        })
      ).data;
      const m2 = (
        await post(agency, '/meters', {
          unitId: e2.id,
          chargeTypeId: water.id,
          serialNo: 'EST-W-E2',
          initialReading: '200',
        })
      ).data;
      const m3 = (
        await post(agency, '/meters', {
          unitId: e3.id,
          chargeTypeId: water.id,
          serialNo: 'EST-W-E3',
          initialReading: '300',
        })
      ).data;

      charges = {
        serviceCharge,
        water,
        garbage,
        meters: { e1: m1, e2: m2, e3: m3 },
      };
    }

    return {
      landlord,
      estate,
      rental,
      units: { e1, e2, e3, r1, r2 },
      e1Ownership,
      e2Ownership,
      e3Ownership,
      e2Occupancy,
      e3Occupancy,
      r1Occupancy,
      charges,
    };
  }

  it('1. manages estate/sectional mode and unit owners, and enforces RENTAL, HOST, second-owner, handover, and mode-downgrade guards', async () => {
    const f = await setUpEstateFixture();

    // Landlord organisation variant also supports ESTATE and SECTIONAL properties + unit owners.
    const secProp = (
      await post(landlordOrg, '/properties', {
        name: 'Lavington Sectional Suites',
        code: 'LSS',
        mode: 'SECTIONAL',
      })
    ).data;
    expect(secProp.mode).toBe('SECTIONAL');
    const secUnit = (
      await post(landlordOrg, '/units', {
        propertyId: secProp.id,
        number: 'S1',
        rentAmount: KES(30_000),
      })
    ).data;
    const secOwner = (
      await post(landlordOrg, `/units/${secUnit.id}/owners`, {
        tenant: { firstName: 'Samuel', lastName: 'Sectional', phone: '0712160099' },
        startDate: LAST_START,
        quotaBps: 1000,
      })
    ).data;
    expect(secOwner).toMatchObject({
      kind: 'OWNERSHIP',
      status: 'ACTIVE',
      rentAmount: 0,
      depositHeld: 0,
      billingDay: 1,
      quotaBps: 1000,
    });

    // Verify E1 (new tenant) and E2 (existing tenant) ownership records & quota editing.
    expect(f.e1Ownership).toMatchObject({
      kind: 'OWNERSHIP',
      status: 'ACTIVE',
      rentAmount: 0,
      depositHeld: 0,
      quotaBps: 300,
    });
    expect(f.e2Ownership).toMatchObject({
      kind: 'OWNERSHIP',
      status: 'ACTIVE',
      quotaBps: 350,
    });
    const updatedQuota = (await patch(agency, `/tenancies/${f.e1Ownership.id}`, { quotaBps: 425 }))
      .data;
    expect(updatedQuota.quotaBps).toBe(425);
    // Setting quotaBps on an OCCUPANCY tenancy is rejected with 422.
    await patch(agency, `/tenancies/${f.e2Occupancy.id}`, { quotaBps: 100 }, 422);

    // Audit entry records ids and quota only (no PII).
    const addAudit = await t.prisma.auditLog.findFirstOrThrow({
      where: { orgId: agencyOrgId, action: 'tenancy.add_owner', entityId: f.e1Ownership.id },
    });
    expect(JSON.stringify(addAudit.after)).not.toContain('0712160001');
    expect(JSON.stringify(addAudit.after)).not.toContain('Amina');
    expect(addAudit.after).toMatchObject({ quotaBps: 300 });

    // Adding an owner on a RENTAL property -> 422.
    await post(
      agency,
      `/units/${f.units.r2.id}/owners`,
      {
        tenant: { firstName: 'Wrong', lastName: 'Mode', phone: '0712160050' },
        startDate: LAST_START,
      },
      422,
    );

    // Second current owner on E1 -> 409 UNIT_HAS_OWNER.
    const dup = await post(
      agency,
      `/units/${f.units.e1.id}/owners`,
      {
        tenant: { firstName: 'Second', lastName: 'Owner', phone: '0712160051' },
        startDate: LAST_START,
      },
      409,
    );
    expect(dup.error.code).toBe('UNIT_HAS_OWNER');

    // End ownership on E1, then add a new owner from the next day (same/earlier day -> 422).
    const saleDay = `${LAST_PERIOD}-15`;
    const nextDay = `${LAST_PERIOD}-16`;
    const ended = (
      await post(agency, `/tenancies/${f.e1Ownership.id}/end-ownership`, { endDate: saleDay }, 200)
    ).data;
    expect(ended).toMatchObject({ kind: 'OWNERSHIP', status: 'ENDED', endDate: saleDay });

    await post(
      agency,
      `/units/${f.units.e1.id}/owners`,
      {
        tenant: { firstName: 'Too', lastName: 'Early', phone: '0712160052' },
        startDate: saleDay,
      },
      422,
    );
    const nextOwner = (
      await post(agency, `/units/${f.units.e1.id}/owners`, {
        tenant: { firstName: 'Farah', lastName: 'Buyer', phone: '0712160053' },
        startDate: nextDay,
        quotaBps: 425,
      })
    ).data;
    expect(nextOwner).toMatchObject({ kind: 'OWNERSHIP', status: 'ACTIVE', startDate: nextDay });

    // HOST organisation setting mode -> 422.
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Diani Beach Stays',
      kind: 'HOST',
      ownerEmail: 'host-estate@example.invalid',
      ownerPhone: '+254700001609',
    });
    await post(hostOwner, '/properties', { name: 'Villa', code: 'VIL', mode: 'ESTATE' }, 422);

    // Switching the estate to RENTAL while units have current owners -> 409 PROPERTY_HAS_OWNERS.
    const hasOwners = await patch(agency, `/properties/${f.estate.id}`, { mode: 'RENTAL' }, 409);
    expect(hasOwners.error.code).toBe('PROPERTY_HAS_OWNERS');

    // Switching back to RENTAL while any charge has billTo OWNER or OCCUPANT_OR_OWNER -> 409 PROPERTY_HAS_OWNER_CHARGES.
    const ownerCharge = (
      await post(landlordOrg, '/charge-types', {
        propertyId: secProp.id,
        name: 'Estate Levy',
        kind: 'FIXED',
        amount: KES(4_000),
        billTo: 'OWNER',
      })
    ).data;
    await post(landlordOrg, `/tenancies/${secOwner.id}/end-ownership`, { endDate: saleDay }, 200);
    const hasOwnerCharges = await patch(
      landlordOrg,
      `/properties/${secProp.id}`,
      { mode: 'RENTAL' },
      409,
    );
    expect(hasOwnerCharges.error.code).toBe('PROPERTY_HAS_OWNER_CHARGES');

    await patch(landlordOrg, `/charge-types/${ownerCharge.id}`, { billTo: 'OCCUPANT' });
    const downgraded = (await patch(landlordOrg, `/properties/${secProp.id}`, { mode: 'RENTAL' }))
      .data;
    expect(downgraded.mode).toBe('RENTAL');
  });

  it('2. allows a tenant or an owner-occupier to move into an owned unit, skips move-in invoice by default for owner-occupiers, and rejects a second occupant', async () => {
    const p = (
      await post(landlordOrg, '/properties', {
        name: 'Maple Estate',
        code: 'MPL',
        mode: 'ESTATE',
      })
    ).data;
    await post(landlordOrg, '/move-in-charges', {
      propertyId: p.id,
      name: 'Security Deposit',
      kind: 'DEPOSIT',
      amount: KES(25_000),
      refundable: true,
    });
    await post(landlordOrg, '/move-in-charges', {
      propertyId: p.id,
      name: 'Lease Fee',
      kind: 'FEE',
      amount: KES(3_000),
      refundable: false,
    });
    await post(landlordOrg, '/units/bulk', {
      propertyId: p.id,
      numbers: ['M2', 'M3'],
      rentAmount: KES(25_000),
    });
    const units = (await get(landlordOrg, `/units?propertyId=${p.id}`)).data as {
      id: string;
      number: string;
    }[];
    const m2 = units.find((u) => u.number === 'M2')!;
    const m3 = units.find((u) => u.number === 'M3')!;

    const m2Owner = (
      await post(landlordOrg, `/units/${m2.id}/owners`, {
        tenant: { firstName: 'Owner', lastName: 'M2', phone: '0712160201' },
        startDate: LAST_START,
      })
    ).data;
    const m3Owner = (
      await post(landlordOrg, `/units/${m3.id}/owners`, {
        tenant: { firstName: 'Owner', lastName: 'M3', phone: '0712160202' },
        startDate: LAST_START,
      })
    ).data;

    // Tenant moves into M2 (omitting rentAmount -> defaults to unit.rentAmount KES 25,000, move-in invoice issued).
    const m2Tenant = (
      await post(landlordOrg, '/tenancies', {
        unitId: m2.id,
        tenant: { firstName: 'Tenant', lastName: 'M2', phone: '0712160204' },
        startDate: LAST_START,
      })
    ).data;
    expect(m2Tenant).toMatchObject({ kind: 'OCCUPANCY', rentAmount: KES(25_000) });
    const m2MoveInInvoices = (
      await get(landlordOrg, `/invoices?tenantId=${m2Tenant.tenant.id}&kind=MOVE_IN`)
    ).data;
    expect(m2MoveInInvoices).toHaveLength(1);
    const m2Detail = (await get(landlordOrg, `/units/${m2.id}`)).data;
    expect(m2Detail.currentOwner.id).toBe(m2Owner.id);
    expect(m2Detail.currentTenancy.id).toBe(m2Tenant.id);

    // Owner moves into M3 at rent 0 (omitting issueMoveInInvoice) -> move-in invoice skipped by default!
    const m3Occ = (
      await post(landlordOrg, '/tenancies', {
        unitId: m3.id,
        tenantId: m3Owner.tenant.id,
        rentAmount: 0,
        startDate: LAST_START,
      })
    ).data;
    expect(m3Occ).toMatchObject({ kind: 'OCCUPANCY', rentAmount: 0 });
    const m3MoveInInvoices = (
      await get(landlordOrg, `/invoices?tenantId=${m3Owner.tenant.id}&kind=MOVE_IN`)
    ).data;
    expect(m3MoveInInvoices).toHaveLength(0);

    // Second occupant on M2 -> 409 UNIT_OCCUPIED.
    const secondOcc = await post(
      landlordOrg,
      '/tenancies',
      {
        unitId: m2.id,
        tenant: { firstName: 'Second', lastName: 'Occupant', phone: '0712160205' },
        rentAmount: KES(25_000),
        startDate: LAST_START,
      },
      409,
    );
    expect(secondOcc.error.code).toBe('UNIT_OCCUPIED');
  });

  it('3. routes OWNER, OCCUPANT_OR_OWNER and OCCUPANT charges without double-billing, omits KES 0 rent lines, skips empty owner invoices, and excludes handover-day readings on sale', async () => {
    const f = await setUpEstateFixture({ withCharges: true });
    const m = f.charges!.meters;

    //OWNER / OCCUPANT_OR_OWNER on a RENTAL property's charge -> 422.
    await post(
      agency,
      '/charge-types',
      {
        propertyId: f.rental.id,
        name: 'Illegal Owner Charge',
        kind: 'FIXED',
        amount: KES(1_000),
        billTo: 'OWNER',
      },
      422,
    );
    await post(
      agency,
      '/charge-types',
      {
        propertyId: f.rental.id,
        name: 'Illegal Fallback Charge',
        kind: 'FIXED',
        amount: KES(1_000),
        billTo: 'OCCUPANT_OR_OWNER',
      },
      422,
    );

    // Record water meter readings for PERIOD: E1 = 10 m³ (1,500), E2 = 8 m³ (1,200), E3 = 6 m³ (900).
    await put(agency, '/meter-readings', {
      period: PERIOD,
      readings: [
        { meterId: m.e1.id, current: '110' },
        { meterId: m.e2.id, current: '208' },
        { meterId: m.e3.id, current: '306' },
      ],
    });

    // Also set up a second ESTATE property that ONLY has an OCCUPANT charge + an owned empty unit:
    // its owner must get NO invoice.
    const occOnlyEstate = (
      await post(agency, '/properties', {
        name: 'Occupant Only Estate',
        code: 'OOE',
        mode: 'ESTATE',
        landlordId: f.landlord.id,
      })
    ).data;
    const occOnlyUnit = (
      await post(agency, '/units', {
        propertyId: occOnlyEstate.id,
        number: 'O1',
        rentAmount: KES(20_000),
      })
    ).data;
    await post(agency, '/charge-types', {
      propertyId: occOnlyEstate.id,
      name: 'Tenant Garbage',
      kind: 'FIXED',
      amount: KES(400),
      billTo: 'OCCUPANT',
    });
    const unbilledOwner = (
      await post(agency, `/units/${occOnlyUnit.id}/owners`, {
        tenant: { firstName: 'Zero', lastName: 'Lines', phone: '0712160301' },
        startDate: LAST_START,
        billingDay: 1,
      })
    ).data;

    await post(agency, '/invoices/run', { date: RUN_DATE }, 200);

    const linesOf = async (tenancyId: string) => {
      const list = (await get(agency, `/invoices?tenancyId=${tenancyId}&period=${PERIOD}`)).data;
      expect(list).toHaveLength(1);
      const detail = (await get(agency, `/invoices/${list[0].id}`)).data;
      return detail.lines.map((l: { kind: string; description: string; amount: number }) => [
        l.kind,
        l.description.split(' — ')[0],
        l.amount,
      ]);
    };

    // E1 owner (vacant unit): Service charge (OWNER) + Water (OCCUPANT_OR_OWNER), no rent, no garbage.
    expect(await linesOf(f.e1Ownership.id)).toEqual([
      ['CHARGE', 'Service charge', KES(5_000)],
      ['CHARGE', 'Water', KES(1_500)],
    ]);

    // E2 owner (let unit): Service charge only.
    expect(await linesOf(f.e2Ownership.id)).toEqual([['CHARGE', 'Service charge', KES(5_000)]]);

    // E2 tenant: Rent + Garbage + Water.
    expect(await linesOf(f.e2Occupancy.id)).toEqual([
      ['RENT', 'Rent', KES(25_000)],
      ['CHARGE', 'Garbage', KES(500)],
      ['CHARGE', 'Water', KES(1_200)],
    ]);

    // E3 owner-occupier: ownership invoice has Service charge; occupancy invoice has Garbage + Water and NO KES 0 rent line.
    expect(await linesOf(f.e3Ownership.id)).toEqual([['CHARGE', 'Service charge', KES(5_000)]]);
    expect(await linesOf(f.e3Occupancy.id)).toEqual([
      ['CHARGE', 'Garbage', KES(500)],
      ['CHARGE', 'Water', KES(900)],
    ]);

    // Each meter reading for PERIOD is linked to exactly one invoice (and distinct invoices across units).
    const billedReadings = await t.prisma.meterReading.findMany({
      where: { meterId: { in: [m.e1.id, m.e2.id, m.e3.id] }, period: PERIOD },
    });
    expect(billedReadings).toHaveLength(3);
    expect(billedReadings.every((r) => r.invoiceId !== null)).toBe(true);
    expect(new Set(billedReadings.map((r) => r.invoiceId)).size).toBe(3);

    // Owner on property with only OCCUPANT charges gets no invoice at all.
    const skippedInvoices = (
      await get(agency, `/invoices?tenancyId=${unbilledOwner.id}&period=${PERIOD}`)
    ).data;
    expect(skippedInvoices).toHaveLength(0);

    // Changeover rule on sale: end the ownership in LAST_PERIOD, take a meter reading on the handover
    // day, add a new owner the next day, run invoices -> the reading is NOT on the new owner's invoice.
    // The period's variable entry has no date of its own, so it goes to whoever is billed for the
    // period (the buyer), exactly as variable entries work for tenants.
    const handoverEstate = (
      await post(landlordOrg, '/properties', {
        name: 'Handover Court',
        code: 'HND',
        mode: 'ESTATE',
      })
    ).data;
    const hUnit = (
      await post(landlordOrg, '/units', {
        propertyId: handoverEstate.id,
        number: 'H1',
        rentAmount: KES(20_000),
      })
    ).data;
    await post(landlordOrg, '/charge-types', {
      propertyId: handoverEstate.id,
      name: 'Service charge',
      kind: 'FIXED',
      amount: KES(3_000),
      billTo: 'OWNER',
    });
    const hWater = (
      await post(landlordOrg, '/charge-types', {
        propertyId: handoverEstate.id,
        name: 'Water',
        kind: 'METERED',
        unitRate: KES(150),
        unitLabel: 'm³',
        billTo: 'OCCUPANT_OR_OWNER',
      })
    ).data;
    const hVar = (
      await post(landlordOrg, '/charge-types', {
        propertyId: handoverEstate.id,
        name: 'Generator fuel',
        kind: 'VARIABLE',
        billTo: 'OWNER',
      })
    ).data;
    const hMeter = (
      await post(landlordOrg, '/meters', {
        unitId: hUnit.id,
        chargeTypeId: hWater.id,
        serialNo: 'HND-W-1',
        initialReading: '50',
      })
    ).data;

    const seller = (
      await post(landlordOrg, `/units/${hUnit.id}/owners`, {
        tenant: { firstName: 'Seller', lastName: 'One', phone: '0712160311' },
        startDate: LAST_START,
        billingDay: 1,
      })
    ).data;
    const handoverDay = `${LAST_PERIOD}-10`;
    const buyerStartDay = `${LAST_PERIOD}-11`;
    const buyerRunDay = `${LAST_PERIOD}-15`;

    await post(landlordOrg, `/tenancies/${seller.id}/end-ownership`, { endDate: handoverDay }, 200);

    await put(landlordOrg, '/meter-readings', {
      period: LAST_PERIOD,
      readings: [{ meterId: hMeter.id, current: '60' }],
    });
    await put(landlordOrg, '/charge-entries', {
      chargeTypeId: hVar.id,
      period: LAST_PERIOD,
      entries: [{ unitId: hUnit.id, amount: KES(800) }],
    });
    // Stamp the handover reading (and the entry's edit time) on handoverDay (Nairobi).
    const handoverTimestamp = new Date(`${handoverDay}T12:00:00+03:00`);
    await t.prisma.meterReading.updateMany({
      where: { meterId: hMeter.id, period: LAST_PERIOD },
      data: { readAt: handoverTimestamp },
    });
    await t.prisma.$executeRaw`
      UPDATE "charge_entries"
         SET "updatedAt" = ${handoverTimestamp}
       WHERE "chargeTypeId" = ${hVar.id}::uuid AND "period" = ${LAST_PERIOD}`;

    const buyer = (
      await post(landlordOrg, `/units/${hUnit.id}/owners`, {
        tenant: { firstName: 'Buyer', lastName: 'Two', phone: '0712160312' },
        startDate: buyerStartDay,
        billingDay: 15,
      })
    ).data;

    await post(landlordOrg, '/invoices/run', { date: buyerRunDay }, 200);
    const buyerInvs = (
      await get(landlordOrg, `/invoices?tenancyId=${buyer.id}&period=${LAST_PERIOD}`)
    ).data;
    expect(buyerInvs).toHaveLength(1);
    const buyerInvDetail = (await get(landlordOrg, `/invoices/${buyerInvs[0].id}`)).data;
    expect(
      buyerInvDetail.lines.map((l: { description: string; amount: number }) => [
        l.description.split(' — ')[0],
        l.amount,
      ]),
    ).toEqual([
      ['Generator fuel', KES(800)],
      ['Service charge', KES(3_000)],
    ]);
  });

  it('4. never counts an ownership tenancy as occupancy across units, properties, dashboard, occupancy/vacancy/platform reports, tenant filters, vacancies, or broadcasts', async () => {
    const f = await setUpEstateFixture();

    // Units list & vacant filter: E1 is VACANT; E2 & E3 are OCCUPIED.
    const allEstateUnits = (await get(agency, `/units?propertyId=${f.estate.id}`)).data as {
      id: string;
      number: string;
      occupancy: string;
      currentTenancy: unknown;
      currentOwner: { id: string } | null;
    }[];
    const byNum = Object.fromEntries(allEstateUnits.map((u) => [u.number, u]));
    expect(byNum.E1).toMatchObject({
      occupancy: 'VACANT',
      currentTenancy: null,
      currentOwner: { id: f.e1Ownership.id },
    });
    expect(byNum.E2!.occupancy).toBe('OCCUPIED');
    expect(byNum.E3!.occupancy).toBe('OCCUPIED');

    const vacantUnits = (await get(agency, `/units?propertyId=${f.estate.id}&occupancy=VACANT`))
      .data as { number: string }[];
    expect(vacantUnits.map((u) => u.number)).toEqual(['E1']);

    // Property occupancy figures (both detail and raw-SQL list).
    const propDetail = (await get(agency, `/properties/${f.estate.id}`)).data;
    expect(propDetail).toMatchObject({
      unitCount: 3,
      occupiedCount: 2,
      noticeCount: 0,
      vacantCount: 1,
    });
    const propList = (await get(agency, '/properties')).data as {
      id: string;
      occupiedCount: number;
      vacantCount: number;
    }[];
    expect(propList.find((p) => p.id === f.estate.id)).toMatchObject({
      occupiedCount: 2,
      vacantCount: 1,
    });

    // Dashboard & action items: occupancy is 2/3, unbilled counts only E2 & E3 (not E1's owner).
    const dash = (await get(agency, `/reports/dashboard?propertyId=${f.estate.id}`)).data;
    expect(dash.occupancy).toMatchObject({ units: 3, occupied: 2, notice: 0, vacant: 1 });
    const unbilledAction = dash.actions.find(
      (a: { kind: string }) => a.kind === 'INVOICE_RUN_PENDING',
    );
    expect(unbilledAction?.count ?? 0).toBe(2);
    for (const kind of [
      'MOVE_OUTS_THIS_WEEK',
      'NOTICE_ENDING',
      'LEASES_EXPIRING',
      'DEPOSIT_REFUNDS_PENDING',
    ]) {
      expect(dash.actions.find((a: { kind: string }) => a.kind === kind)).toBeUndefined();
    }

    // Occupancy report.
    const occReport = (await get(agency, `/reports/occupancy?propertyId=${f.estate.id}`)).data;
    expect(occReport.totals).toMatchObject({ units: 3, occupied: 2, notice: 0, vacant: 1 });
    expect(occReport.rows[0].vacantUnits.map((u: { number: string }) => u.number)).toEqual(['E1']);

    // Vacancy report (`vacantNow`, `daysVacant`).
    const vacReport = (
      await get(agency, `/reports/vacancies?propertyId=${f.estate.id}&from=${TODAY}&to=${TODAY}`)
    ).data;
    const vacUnits = Object.fromEntries(
      vacReport.units.map(
        (u: { unit: { number: string }; vacantNow: boolean; daysVacant: number }) => [
          u.unit.number,
          u,
        ],
      ),
    );
    expect(vacUnits.E1).toMatchObject({ vacantNow: true, daysVacant: 1 });
    expect(vacUnits.E2).toMatchObject({ vacantNow: false, daysVacant: 0 });
    expect(vacUnits.E3).toMatchObject({ vacantNow: false, daysVacant: 0 });

    // Platform occupancy report (`/platform/reports/activity`): 2 let on EST + 1 let on RNT = 3 (not 4).
    const platformActivity = (await get(admin, '/platform/reports/activity')).data;
    const orgActivity = platformActivity.rows.find((r: { id: string }) => r.id === agencyOrgId);
    expect(orgActivity).toMatchObject({ unitsCount: 5, occupiedUnits: 3 });

    // Publishing a vacancy on E1 (owned, unoccupied) is allowed.
    await patch(agency, '/host/site', {
      slug: 'oakwood-gardens',
      businessName: 'Oakwood Gardens',
      contactPhone: '0711000000',
      published: true,
    });
    const vac = (
      await post(agency, '/vacancies', {
        unitId: f.units.e1.id,
        title: 'Sunny 3BR Townhouse in Oakwood',
        rentAmount: KES(25_000),
      })
    ).data;
    const photoId = await uploadPhoto(agency, 'VACANCY_PHOTO');
    await put(agency, `/vacancies/${vac.id}/photos`, { uploadIds: [photoId] });
    const published = (await post(agency, `/vacancies/${vac.id}/publish`, {}, 200)).data;
    expect(published.status).toBe('PUBLISHED');

    // E1's owner is NOT in tenants list CURRENT filter, and IS in OWNERS filter (tagged OWNER).
    const currentTenants = (await get(agency, '/tenants?status=CURRENT')).data as {
      id: string;
    }[];
    expect(currentTenants.some((x) => x.id === f.e1Ownership.tenant.id)).toBe(false);
    expect(currentTenants.some((x) => x.id === f.e2Occupancy.tenant.id)).toBe(true);
    expect(currentTenants.some((x) => x.id === f.e3Ownership.tenant.id)).toBe(true);

    const ownerTenants = (await get(agency, '/tenants?status=OWNERS')).data as {
      id: string;
      status: string;
    }[];
    const e1InOwners = ownerTenants.find((x) => x.id === f.e1Ownership.tenant.id);
    expect(e1InOwners).toMatchObject({ id: f.e1Ownership.tenant.id, status: 'OWNER' });
    expect(ownerTenants.some((x) => x.id === f.e2Ownership.tenant.id)).toBe(true);
    expect(ownerTenants.some((x) => x.id === f.e3Ownership.tenant.id)).toBe(true);

    // "Message all tenants" (broadcasts) on the estate reaches E2 tenant + E3 owner-occupier, NOT E1's owner.
    const preview = (await post(agency, '/broadcasts/preview', { propertyIds: [f.estate.id] }, 200))
      .data;
    expect(preview.recipients).toBe(2);
    outbox.length = 0;
    const bc = (
      await post(
        agency,
        '/broadcasts',
        { propertyIds: [f.estate.id], text: 'Gate maintenance tomorrow at 10am.' },
        202,
      )
    ).data;
    for (let i = 0; i < 40; i++) {
      const b = (await get(agency, `/broadcasts/${bc.id}`)).data;
      if (b.status === 'DONE') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(outbox.some((m) => m.to === '+254712160001')).toBe(false);
    expect(outbox.some((m) => m.to === '+254712160012')).toBe(true);
    expect(outbox.some((m) => m.to === '+254712160003')).toBe(true);
  });

  it('5. rejects occupancy-only operations on OWNERSHIP tenancies with 409 OWNERSHIP_TENANCY, and lets Make tenant convert an applicant onto an owned unit', async () => {
    const f = await setUpEstateFixture();
    const ownId = f.e1Ownership.id as string;

    const expectOwnership409 = async (res: Promise<{ error: { code: string } }>) => {
      const body = await res;
      expect(body.error.code).toBe('OWNERSHIP_TENANCY');
    };

    await expectOwnership409(post(agency, `/tenancies/${ownId}/notice`, { endDate: TODAY }, 409));
    await expectOwnership409(del(agency, `/tenancies/${ownId}/notice`, 409));
    await expectOwnership409(post(agency, `/tenancies/${ownId}/notice/waive`, {}, 409));
    await expectOwnership409(post(agency, `/tenancies/${ownId}/move-out`, { endDate: TODAY }, 409));
    await expectOwnership409(
      post(
        agency,
        `/tenancies/${ownId}/rent-changes`,
        { effectivePeriod: '2027-06', newRent: KES(30_000) },
        409,
      ),
    );
    await expectOwnership409(
      post(agency, `/tenancies/${ownId}/renew`, { leaseEndDate: '2027-12-31' }, 409),
    );
    await expectOwnership409(get(agency, `/tenancies/${ownId}/lease/pdf`, 409));

    const leaseUploadId = await uploadPhoto(agency, 'LEASE_DOCUMENT');
    await expectOwnership409(
      post(agency, `/tenancies/${ownId}/lease-document`, { uploadId: leaseUploadId }, 409),
    );

    await expectOwnership409(get(agency, `/tenancies/${ownId}/inspections`, 409));
    await expectOwnership409(
      put(
        agency,
        `/tenancies/${ownId}/inspections/MOVE_IN`,
        {
          inspectedOn: TODAY,
          items: [{ area: 'Living room', condition: 'GOOD', photoUploadIds: [] }],
        },
        409,
      ),
    );

    await expectOwnership409(get(agency, `/tenancies/${ownId}/deposit`, 409));
    await expectOwnership409(
      post(agency, `/tenancies/${ownId}/deposit/settle`, { refundAmount: KES(1_000) }, 409),
    );
    await expectOwnership409(get(agency, `/tenancies/${ownId}/deposit-settlement`, 409));
    await expectOwnership409(
      put(agency, `/tenancies/${ownId}/deposit-settlement`, { deductions: [] }, 409),
    );

    await expectOwnership409(get(agency, `/tenancies/${ownId}/final-bill/preview`, 409));
    await expectOwnership409(post(agency, `/tenancies/${ownId}/final-bill`, {}, 409));
    await expectOwnership409(post(agency, `/tenancies/${ownId}/move-in-invoice`, {}, 409));

    // And end-ownership rejects an OCCUPANCY tenancy with 409.
    const notOwn = await post(
      agency,
      `/tenancies/${f.e2Occupancy.id}/end-ownership`,
      { endDate: TODAY },
      409,
    );
    expect(notOwn.error.code).toBe('NOT_OWNERSHIP_TENANCY');

    // "Make tenant" for an applicant on E1 creates an OCCUPANCY beside E1's owner.
    await patch(agency, '/host/site', {
      slug: 'oakwood-apply',
      businessName: 'Oakwood Gardens',
      contactPhone: '0711000000',
      published: true,
    });
    const vac = (
      await post(agency, '/vacancies', {
        unitId: f.units.e1.id,
        title: 'E1 Townhouse',
        rentAmount: KES(25_000),
      })
    ).data;
    const vacPhoto = await uploadPhoto(agency, 'VACANCY_PHOTO');
    await put(agency, `/vacancies/${vac.id}/photos`, { uploadIds: [vacPhoto] });
    await post(agency, `/vacancies/${vac.id}/publish`, {}, 200);

    const applicant = (
      await post(agency, '/applicants', {
        vacancyId: vac.id,
        name: 'Grace Applicant',
        phone: '+254712160501',
        source: 'WALK_IN',
      })
    ).data;
    const invite = (await post(agency, `/applicants/${applicant.id}/invite`, {}, 200)).data;
    const token = /\/apply\/([A-Za-z0-9_-]+)/.exec(invite.link)![1]!;
    check(
      await t
        .http()
        .post(`/api/v1/public/applications/${token}/documents`)
        .field('kind', 'ID_DOCUMENT')
        .attach('file', realJpeg, { filename: 'id.jpg', contentType: 'image/jpeg' }),
      201,
    );
    check(
      await t.http().post(`/api/v1/public/applications/${token}`).send({
        firstName: 'Grace',
        lastName: 'Applicant',
        idNumber: '34567890',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      200,
    );
    await post(agency, `/applicants/${applicant.id}/approve`, {}, 200);
    const converted = (
      await post(agency, `/applicants/${applicant.id}/convert`, { startDate: TODAY }, 200)
    ).data;
    expect(converted).toMatchObject({
      kind: 'OCCUPANCY',
      status: 'ACTIVE',
      unit: { id: f.units.e1.id },
    });

    const e1After = (await get(agency, `/units/${f.units.e1.id}`)).data;
    expect(e1After.currentOwner.id).toBe(f.e1Ownership.id);
    expect(e1After.currentTenancy.id).toBe(converted.id);
  });

  it('6. routes M-Pesa unit references to the occupant when let and to the owner when vacant, while preserving tenant-code and phone matching', async () => {
    const f = await setUpEstateFixture({ withCharges: true });
    await post(agency, '/invoices/run', { date: RUN_DATE }, 200);

    const header = await stepUp(t, agency, AGENCY_OWNER.phone);
    const channel = (
      await post(
        agency,
        '/payment-channels',
        {
          kind: 'MPESA_PAYBILL',
          name: 'Estate Paybill',
          shortcode: '600160',
        },
        201,
        { 'X-Step-Up': header },
      )
    ).data;
    const configured = (
      await put(
        agency,
        `/payment-channels/${channel.id}/daraja`,
        {
          environment: 'SANDBOX',
          consumerKey: 'test-consumer-key-est',
          consumerSecret: 'test-consumer-secret-est',
          passkey: 'test-passkey-est',
        },
        200,
        { 'X-Step-Up': header },
      )
    ).data;
    const hookToken = /hooks\/pay\/([^/]+)\//.exec(configured.daraja.callbackUrls.stk)![1]!;

    const sendC2b = (
      receipt: string,
      amountMinor: number,
      ref: string,
      msisdn = '2547 ***** 999',
    ) =>
      t
        .http()
        .post(`/api/v1/hooks/pay/${hookToken}/c2b/confirm`)
        .send({
          TransactionType: 'Pay Bill',
          TransID: receipt,
          TransTime: TODAY.replace(/-/g, '') + '101500',
          TransAmount: (amountMinor / 100).toFixed(2),
          BusinessShortCode: '600160',
          BillRefNumber: ref,
          MSISDN: msisdn,
          FirstName: 'Payer',
          LastName: 'Test',
        })
        .expect(200);

    // 1. Unit reference for E2 (owned + let) -> E2's tenant.
    await sendC2b('ESTMPESA01', KES(5_000), 'EST-E2');
    const e2TenantPayments = (await get(agency, `/payments?tenantId=${f.e2Occupancy.tenant.id}`))
      .data;
    expect(e2TenantPayments).toHaveLength(1);
    expect(e2TenantPayments[0].reference).toBe('ESTMPESA01');

    // 2. Unit reference for E1 (owned + vacant) -> E1's owner.
    await sendC2b('ESTMPESA02', KES(5_000), 'EST-E1');
    const e1OwnerPayments = (await get(agency, `/payments?tenantId=${f.e1Ownership.tenant.id}`))
      .data;
    expect(e1OwnerPayments).toHaveLength(1);
    expect(e1OwnerPayments[0].reference).toBe('ESTMPESA02');

    // 3. E2 owner's tenant code -> E2's owner (even though E2 is let to a tenant).
    await sendC2b('ESTMPESA03', KES(5_000), f.e2Ownership.tenant.code);
    const e2OwnerPayments = (await get(agency, `/payments?tenantId=${f.e2Ownership.tenant.id}`))
      .data;
    expect(e2OwnerPayments).toHaveLength(1);
    expect(e2OwnerPayments[0].reference).toBe('ESTMPESA03');

    // 4. Phone matching unchanged when BillRefNumber is empty.
    await sendC2b('ESTMPESA04', KES(1_000), '', '254712160001');
    const e1OwnerAfterPhone = (await get(agency, `/payments?tenantId=${f.e1Ownership.tenant.id}`))
      .data;
    expect(e1OwnerAfterPhone).toHaveLength(2);
  });

  it('7. treats overdue owner invoices like tenant invoices for reminders, late fees, arrears (tagged Owner), payment allocation, and statements', async () => {
    const startBeforeLast = formatDateOnly(addDays(parseDateOnly(LAST_START), -35));
    const f = await setUpEstateFixture({ withCharges: true, startDate: startBeforeLast });

    // Issue LAST_PERIOD invoices on LAST_START (due LAST_START + 7 days).
    await post(agency, '/invoices/run', { date: LAST_START }, 200);
    const dueDay = formatDateOnly(addDays(parseDateOnly(LAST_START), 7));
    const overdueDay3 = formatDateOnly(addDays(parseDateOnly(dueDay), 3));
    const overdueDay6 = formatDateOnly(addDays(parseDateOnly(dueDay), 6));

    // Configure reminders and run on overdueDay3 -> E1's owner gets an overdue SMS.
    await patch(agency, '/organization', {
      reminders: { enabled: true, daysBefore: 3, overdueDays: [3] },
      lateFees: { enabled: true, mode: 'PERCENT', percentBps: 1000, graceDays: 5, amount: 0 },
    });
    outbox.length = 0;
    const reminderRes = await runWithContext(emptyContext({ orgId: agencyOrgId }), () =>
      t.app.get(TenantAccountsService).runReminders(overdueDay3),
    );
    expect(reminderRes.overdue).toBeGreaterThanOrEqual(1);
    expect(outbox.some((m) => m.to === '+254712160001' && m.text.includes('is overdue'))).toBe(
      true,
    );

    // Run late fees on overdueDay6 -> E1's owner gets a 10% late fee (KES 500 on KES 5,000).
    const lateFeeRes = await runWithContext(emptyContext({ orgId: agencyOrgId }), () =>
      t.app.get(LateFeesService).run(overdueDay6),
    );
    expect(lateFeeRes.created).toBeGreaterThanOrEqual(1);
    const e1LateFees = (
      await get(agency, `/invoices?tenantId=${f.e1Ownership.tenant.id}&kind=LATE_FEE`)
    ).data;
    expect(e1LateFees).toHaveLength(1);
    expect(e1LateFees[0].total).toBe(KES(500));

    // Arrears report tags rows with ownership invoices (`isOwner: true`) and rental-only rows (`isOwner: false`).
    const arrears = (await get(agency, '/reports/arrears')).data;
    const e1Arrears = arrears.rows.find(
      (r: { tenant: { id: string } }) => r.tenant.id === f.e1Ownership.tenant.id,
    );
    const e2TenantArrears = arrears.rows.find(
      (r: { tenant: { id: string } }) => r.tenant.id === f.e2Occupancy.tenant.id,
    );
    expect(e1Arrears).toMatchObject({ isOwner: true, total: KES(5_500) });
    expect(e2TenantArrears).toMatchObject({ isOwner: false });

    // Record payment for E1's owner -> allocates across invoice + late fee, statement closes at 0.
    const cash = (await post(agency, '/payment-channels', { kind: 'CASH', name: 'Cash' })).data;
    await post(agency, '/payments', {
      tenantId: f.e1Ownership.tenant.id,
      channelId: cash.id,
      amount: KES(5_500),
      receivedAt: TODAY,
      notifyTenant: false,
    });
    const stmt = (await get(agency, `/tenants/${f.e1Ownership.tenant.id}/statement`)).data;
    expect(stmt.closingBalance).toBe(0);
    expect(stmt.entries.map((e: { type: string }) => e.type)).toEqual(
      expect.arrayContaining(['INVOICE', 'PAYMENT']),
    );
  });

  it('8. counts E1, E2 and E3 once each (3) plus let rental units in KodiHQ occupiedUnits', async () => {
    await setUpEstateFixture({ startDate: LAST_START });
    const platformBilling = t.app.get(PlatformBillingService);
    const count = await platformBilling.occupiedUnits(
      t.prisma as never,
      agencyOrgId,
      parseDateOnly(`${LAST_PERIOD}-15`),
    );
    // E1 (owned), E2 (owned + let), E3 (owner-occupied: 2 tenancies) = 3, plus R1 (let) = 4; R2 (vacant) = 0.
    expect(count).toBe(4);
  });

  it('9. lets an owner sign into the portal, see the unit marked OWNERSHIP, view and pay invoices, rejects ownership notice/maintenance, and excludes ownership invoices from payment certificates', async () => {
    const f = await setUpEstateFixture({ withCharges: true, startDate: LAST_START });
    // Issue LAST_PERIOD invoices (due LAST_START + 7 <= TODAY) so due invoices fall inside the certificate window.
    await post(agency, '/invoices/run', { date: LAST_START }, 200);

    const header = await stepUp(t, agency, AGENCY_OWNER.phone);
    const channel = (
      await post(
        agency,
        '/payment-channels',
        {
          kind: 'MPESA_PAYBILL',
          name: 'Portal Paybill',
          shortcode: '600169',
        },
        201,
        { 'X-Step-Up': header },
      )
    ).data;
    const configured = (
      await put(
        agency,
        `/payment-channels/${channel.id}/daraja`,
        {
          environment: 'SANDBOX',
          consumerKey: 'test-consumer-key-tp',
          consumerSecret: 'test-consumer-secret-tp',
          passkey: 'test-passkey-tp',
        },
        200,
        { 'X-Step-Up': header },
      )
    ).data;
    const hookToken = /hooks\/pay\/([^/]+)\//.exec(configured.daraja.callbackUrls.stk)![1]!;

    // Grant portal access to E1's owner and sign in.
    await post(agency, `/tenants/${f.e1Ownership.tenant.id}/portal-access`, {}, 200);
    const e1Portal = await signInAsTenant('0712160001');
    expect(e1Portal.body).toMatchObject({
      tenantOf: [
        {
          tenantId: f.e1Ownership.tenant.id,
          units: [expect.objectContaining({ unitNumber: 'E1', kind: 'OWNERSHIP' })],
        },
      ],
    });

    const accountView = (await get(e1Portal, `/tenant/accounts/${f.e1Ownership.tenant.id}`)).data;
    expect(accountView).toMatchObject({
      balance: KES(5_000),
      depositHeld: 0,
      canPayInApp: true,
      tenancies: [
        expect.objectContaining({
          id: f.e1Ownership.id,
          kind: 'OWNERSHIP',
          quotaBps: 300,
          unit: { id: f.units.e1.id, number: 'E1' },
        }),
      ],
    });
    const consolidated = (await get(e1Portal, '/tenant/accounts/overview')).data;
    expect(consolidated.homes).toBe(0); // non-resident owner has 0 lived-in homes

    // Notice on ownership tenancy in portal -> 409 OWNERSHIP_TENANCY.
    const portalNotice = await post(
      e1Portal,
      `/tenant/accounts/${f.e1Ownership.tenant.id}/tenancies/${f.e1Ownership.id}/notice`,
      { moveOutDate: formatDateOnly(addDays(parseDateOnly(TODAY), 30)) },
      409,
    );
    expect(portalNotice.error.code).toBe('OWNERSHIP_TENANCY');

    // Non-resident owner submitting maintenance -> 409 NO_ACTIVE_TENANCY.
    const maint = await post(
      e1Portal,
      `/tenant/accounts/${f.e1Ownership.tenant.id}/requests`,
      { title: 'Broken lamp', description: 'Corridor light out' },
      409,
    );
    expect(maint.error.code).toBe('NO_ACTIVE_TENANCY');

    // Pay via STK push in portal.
    const stkReq = (
      await post(
        e1Portal,
        `/tenant/accounts/${f.e1Ownership.tenant.id}/pay`,
        { amount: KES(5_000) },
        202,
        { 'Idempotency-Key': 'e1-owner-pay-1' },
      )
    ).data;
    const checkout = fake.pushes[0]!.checkoutRequestId;
    fake.answers.set(checkout, { resultCode: '0', resultDesc: 'ok' });
    await t
      .http()
      .post(`/api/v1/hooks/pay/${hookToken}/stk`)
      .send({
        Body: {
          stkCallback: {
            MerchantRequestID: 'M',
            CheckoutRequestID: checkout,
            ResultCode: 0,
            ResultDesc: 'ok',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: 5_000 },
                { Name: 'MpesaReceiptNumber', Value: 'ESTPORTAL01' },
                { Name: 'TransactionDate', Value: Number(TODAY.replace(/-/g, '') + '090000') },
                { Name: 'PhoneNumber', Value: 254712160001 },
              ],
            },
          },
        },
      })
      .expect(200);
    expect(
      (await get(e1Portal, `/tenant/accounts/${f.e1Ownership.tenant.id}/pay/${stkReq.id}`)).data
        .state,
    ).toBe('SUCCESS');
    expect((await get(e1Portal, `/tenant/accounts/${f.e1Ownership.tenant.id}`)).data.balance).toBe(
      0,
    );

    // Payment certificate leaves out ownership invoices:
    // 1) E1's owner has ONLY ownership invoices -> certificate has 0 invoices, 0 billed, 0 homes.
    const certPdfRes = await t
      .http()
      .get(`/api/v1/tenant/accounts/${f.e1Ownership.tenant.id}/payment-certificate/pdf`)
      .set(auth(e1Portal));
    expect(certPdfRes.status).toBe(200);
    const e1CertRow = await t.prisma.paymentCertificate.findFirstOrThrow({
      where: { tenantId: f.e1Ownership.tenant.id },
    });
    const verifiedE1 = check(
      await t.http().get(`/api/v1/public/certificates/${e1CertRow.code}`),
      200,
    ).data;
    expect(verifiedE1).toMatchObject({
      homes: [],
      invoices: 0,
      billed: '0',
      paid: '0',
    });

    // 2) E3's owner-occupier has BOTH an ownership invoice (KES 5,000) and an occupancy invoice (KES 500 garbage) ->
    //    certificate includes ONLY the occupancy invoice (KES 500)!
    await post(agency, `/tenants/${f.e3Ownership.tenant.id}/portal-access`, {}, 200);
    const e3Portal = await signInAsTenant('0712160003');
    const e3CertRes = await t
      .http()
      .get(`/api/v1/tenant/accounts/${f.e3Ownership.tenant.id}/payment-certificate/pdf`)
      .set(auth(e3Portal));
    expect(e3CertRes.status).toBe(200);
    const e3CertRow = await t.prisma.paymentCertificate.findFirstOrThrow({
      where: { tenantId: f.e3Ownership.tenant.id },
    });
    const verifiedE3 = check(
      await t.http().get(`/api/v1/public/certificates/${e3CertRow.code}`),
      200,
    ).data;
    expect(verifiedE3).toMatchObject({
      homes: ['E3, Oakwood Gardens'],
      invoices: 1,
      billed: String(KES(500)),
    });
  });

  it('11. (review) a variable entry made before a tenant moves in is still billed to that tenant, as before estate mode', async () => {
    const rental = (await post(landlordOrg, '/properties', { name: 'Plain Flats', code: 'PLF' }))
      .data;
    expect(rental.mode).toBe('RENTAL');
    const unit = (
      await post(landlordOrg, '/units', {
        propertyId: rental.id,
        number: 'P1',
        rentAmount: KES(15_000),
      })
    ).data;
    const garbage = (
      await post(landlordOrg, '/charge-types', {
        propertyId: rental.id,
        name: 'Garbage',
        kind: 'VARIABLE',
      })
    ).data;
    // The month's amount is keyed in on the 3rd; the tenant moves in on the 5th.
    await put(landlordOrg, '/charge-entries', {
      chargeTypeId: garbage.id,
      period: LAST_PERIOD,
      entries: [{ unitId: unit.id, amount: KES(400) }],
    });
    await t.prisma.$executeRaw`
      UPDATE "charge_entries" SET "updatedAt" = ${new Date(`${LAST_PERIOD}-03T09:00:00+03:00`)}
       WHERE "chargeTypeId" = ${garbage.id}::uuid`;
    const tenancy = (
      await post(landlordOrg, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Plain', lastName: 'Tenant', phone: '0712160411' },
        startDate: `${LAST_PERIOD}-05`,
        billingDay: 15,
        issueMoveInInvoice: false,
      })
    ).data;

    await post(landlordOrg, '/invoices/run', { date: `${LAST_PERIOD}-15` }, 200);
    const invs = (await get(landlordOrg, `/invoices?tenancyId=${tenancy.id}&period=${LAST_PERIOD}`))
      .data as { id: string; kind: string }[];
    const monthly = invs.find((i) => i.kind === 'MONTHLY');
    expect(monthly).toBeDefined();
    const detail = (await get(landlordOrg, `/invoices/${monthly!.id}`)).data;
    expect(
      detail.lines.map((l: { description: string; amount: number }) => [
        l.description.split(' — ')[0],
        l.amount,
      ]),
    ).toEqual([
      ['Rent', KES(15_000)],
      ['Garbage', KES(400)],
    ]);
  });
});
