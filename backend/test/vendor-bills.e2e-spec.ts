import { randomUUID } from 'node:crypto';
import { addDays, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { InvoiceIssuer } from '../src/modules/billing/invoices/invoice-issuer.js';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import {
  acceptInvite,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

type Res = { status: number; body: any };

const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Vendor bills, who pays, and vendor payout details (phase 18, slice 2, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (
    path: string,
    body: object,
    status = 201,
    s: Session = owner,
    extraHeaders: Record<string, string> = {},
  ) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(extraHeaders).send(body), status);
  const patch = async (path: string, body: object, status = 200, s: Session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (
    path: string,
    body: object,
    status = 200,
    s: Session = owner,
    extraHeaders: Record<string, string> = {},
  ) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).set(extraHeaders).send(body), status);
  const del = async (
    path: string,
    status = 200,
    s: Session = owner,
    extraHeaders: Record<string, string> = {},
  ) => check(await t.http().delete(`/api/v1${path}`).set(auth(s)).set(extraHeaders), status);

  const pubPost = (token: string, sub: string, body: object = {}) =>
    t
      .http()
      .post(`/api/v1/public/work-orders/${encodeURIComponent(token)}${sub}`)
      .send(body);

  async function createDoneWorkOrder(
    s: Session,
    opts: {
      propertyId: string;
      unitId: string;
      vendorId: string;
      amount?: number;
      title?: string;
    },
  ) {
    const job = (
      await post(
        '/maintenance-requests',
        {
          unitId: opts.unitId,
          title: opts.title ?? 'Kitchen pipe repair',
          description: 'Replace leaking trap under sink',
          category: 'PLUMBING',
          priority: 'HIGH',
        },
        201,
        s,
      )
    ).data;

    const wo = (
      await post(
        `/maintenance-requests/${job.id}/work-orders`,
        {
          vendorId: opts.vendorId,
          quoteRequired: false,
          agreedAmount: opts.amount ?? 200_000,
          send: true,
          notify: false,
        },
        201,
        s,
      )
    ).data;

    const url: string = (await get(`/work-orders/${wo.id}/link`, 200, s)).data.url;
    const token = url.split('/w/')[1]!;
    check(await pubPost(token, '/done', { note: 'Completed repair' }), 200);
    return { job, wo, token };
  }

  async function seedRental(s: Session = owner, code = 'RNT', landlordId?: string) {
    const prop = (
      await post(
        '/properties',
        { name: `Prop ${code}`, code, ...(landlordId ? { landlordId } : {}) },
        201,
        s,
      )
    ).data;
    const unit = (
      await post('/units', { propertyId: prop.id, number: 'U1', rentAmount: 2_500_000 }, 201, s)
    ).data;
    return { prop, unit };
  }

  async function seedVendor(s: Session = owner, name = 'Kamau Plumbing', phone = '0733 300 100') {
    return (await post('/vendors', { name, phone, trades: ['PLUMBING'] }, 201, s)).data as {
      id: string;
      name: string;
      phone: string;
    };
  }

  async function inviteWithRole(
    s: Session,
    email: string,
    permissions: string[],
    propertyIds: string[] = [],
  ) {
    const role = (
      await post('/roles', { name: `Role-${randomUUID().slice(0, 8)}`, permissions }, 201, s)
    ).data;
    await post(
      '/users/invitations',
      { firstName: 'Staff', lastName: 'User', email, roleId: role.id, propertyIds },
      201,
      s,
    );
    return acceptInvite(t, email);
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t?.close());

  beforeEach(async () => {
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner, orgId } = await onboardOrg(t, admin, {
      name: 'Bills Landlord Org',
      ownerEmail: 'owner@bills-org.invalid',
      ownerPhone: '+254700000091',
    }));
  });

  it('1. OWNER in a landlord org: verify creates expense + UNPAID bill, pay moves bill and WO to PAID', async () => {
    const { prop, unit } = await seedRental();
    const vendor = await seedVendor();
    const { wo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 200_000,
    });

    const verified = (await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER' }, 200)).data;
    expect(verified.status).toBe('VERIFIED');
    expect(verified.bill).toMatchObject({
      amount: 200_000,
      payer: 'OWNER',
      status: 'UNPAID',
    });
    expect(verified.bill.number).toMatch(/^VB-\d{4}-000001$/);

    // Expense created with exact attributes and linked vendorBill.
    const exp = (await get(`/expenses/${verified.bill.expenseId}`)).data;
    expect(exp).toMatchObject({
      amount: 200_000,
      category: 'REPAIRS',
      payee: vendor.name,
      reference: wo.number,
      unitId: unit.id,
      vendorBill: { id: verified.bill.id, number: verified.bill.number, status: 'UNPAID' },
    });
    expect(exp.property.id).toBe(prop.id);

    // Audit has work_order.verify and vendor_bill.create.
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'work_order.verify', entity: 'work_order', entityId: wo.id },
      }),
    ).toBe(1);
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'vendor_bill.create', entity: 'vendor_bill', entityId: verified.bill.id },
      }),
    ).toBe(1);

    // Pay via BANK with reference -> bill PAID and work order PAID.
    const today = todayInNairobi();
    const paid = (
      await post(
        `/vendor-bills/${verified.bill.id}/pay`,
        { paidOn: today, method: 'BANK', reference: 'FT-2026-991' },
        200,
      )
    ).data;
    expect(paid.status).toBe('PAID');
    expect(paid.paidMethod).toBe('BANK');
    expect(paid.paidReference).toBe('FT-2026-991');
    expect((await get(`/work-orders/${wo.id}`)).data.status).toBe('PAID');
  });

  it('2. OWNER in an agency: books landlord ledger, void reverses + returns WO to DONE, re-verify lower works, deductExpenses:false skips ledger', async () => {
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Bills Agency',
      kind: 'AGENCY',
      ownerEmail: 'agency@bills-org.invalid',
      ownerPhone: '+254700000092',
    });
    const landlord = (
      await post(
        '/landlords',
        {
          kind: 'INDIVIDUAL',
          name: 'Grace Mwangi',
          phone: '0722 111 222',
          email: 'grace@example.invalid',
        },
        201,
        agency,
      )
    ).data;
    const { prop, unit } = await seedRental(agency, 'AG1', landlord.id);
    const vendor = await seedVendor(agency, 'Agency Plumber', '0733 302 001');

    // Agreement with deductExpenses: true.
    await post(
      '/agreements',
      {
        landlordId: landlord.id,
        propertyIds: [prop.id],
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        deductExpenses: true,
        startDate: '2026-01-01',
      },
      201,
      agency,
    );

    const { wo } = await createDoneWorkOrder(agency, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 200_000,
    });
    const verified1 = (await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER' }, 200, agency))
      .data;
    const bill1Id = verified1.bill.id as string;
    const exp1Id = verified1.bill.expenseId as string;

    const ledger1 = await t.prisma.landlordLedgerEntry.findMany({
      where: { landlordId: landlord.id, expenseId: exp1Id },
    });
    expect(ledger1).toHaveLength(1);
    expect(ledger1[0]!.kind).toBe('EXPENSE');
    expect(ledger1[0]!.amount).toBe(-200_000n);

    // Void unpaid bill -> reverses ledger (+200,000), voids expense, returns WO to DONE.
    const voided = (
      await post(`/vendor-bills/${bill1Id}/void`, { reason: 'Wrong amount' }, 200, agency)
    ).data;
    expect(voided.status).toBe('VOID');
    expect((await get(`/work-orders/${wo.id}`, 200, agency)).data.status).toBe('DONE');
    expect(
      (await t.prisma.expense.findUniqueOrThrow({ where: { id: exp1Id } })).voidedAt,
    ).toBeTruthy();

    const ledgerAfterVoid = await t.prisma.landlordLedgerEntry.findMany({
      where: { landlordId: landlord.id, expenseId: exp1Id },
      orderBy: { createdAt: 'asc' },
    });
    expect(ledgerAfterVoid.map((e) => e.amount)).toEqual([-200_000n, 200_000n]);

    // Verify again with lower amount (150,000) -> makes a new bill and new expense; both bills exist, only one live.
    const verified2 = (
      await post(
        `/work-orders/${wo.id}/verify`,
        { payer: 'OWNER', billAmount: 150_000 },
        200,
        agency,
      )
    ).data;
    expect(verified2.bill.id).not.toBe(bill1Id);
    expect(verified2.bill.amount).toBe(150_000);
    const allBills = await t.prisma.vendorBill.findMany({ where: { workOrderId: wo.id } });
    expect(allBills).toHaveLength(2);
    expect(allBills.filter((b) => b.status !== 'VOID')).toHaveLength(1);

    // Agreement with deductExpenses: false -> no landlord ledger entry.
    const landlord2 = (
      await post(
        '/landlords',
        {
          kind: 'INDIVIDUAL',
          name: 'NoDeduct Owner',
          phone: '0722 111 333',
          email: 'nodeduct@example.invalid',
        },
        201,
        agency,
      )
    ).data;
    const { prop: prop2, unit: unit2 } = await seedRental(agency, 'AG2', landlord2.id);
    await post(
      '/agreements',
      {
        landlordId: landlord2.id,
        propertyIds: [prop2.id],
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        deductExpenses: false,
        startDate: '2026-01-01',
      },
      201,
      agency,
    );
    const { wo: wo2 } = await createDoneWorkOrder(agency, {
      propertyId: prop2.id,
      unitId: unit2.id,
      vendorId: vendor.id,
      amount: 100_000,
    });
    await post(`/work-orders/${wo2.id}/verify`, { payer: 'OWNER' }, 200, agency);
    expect(await t.prisma.landlordLedgerEntry.count({ where: { landlordId: landlord2.id } })).toBe(
      0,
    );
  });

  it('3. FUND: books estate fund ledger, refuses rental property and other property funds with 422', async () => {
    const estate1 = (
      await post('/properties', { name: 'Green Estate', code: 'EST1', mode: 'ESTATE' })
    ).data;
    const estateUnit1 = (
      await post('/units', { propertyId: estate1.id, number: 'E1', rentAmount: 0 })
    ).data;
    const fund1 = (
      await post('/funds', { propertyId: estate1.id, name: 'Reserve Fund', kind: 'RESERVE' })
    ).data;

    const estate2 = (
      await post('/properties', { name: 'Blue Estate', code: 'EST2', mode: 'ESTATE' })
    ).data;
    const fund2 = (
      await post('/funds', { propertyId: estate2.id, name: 'Other Fund', kind: 'RESERVE' })
    ).data;

    const { prop: rentalProp, unit: rentalUnit } = await seedRental(owner, 'RNT3');
    const vendor = await seedVendor(owner, 'Estate Contractor', '0733 303 001');

    // Fund on rental property -> 422 on fundId.
    const { wo: rentalWo } = await createDoneWorkOrder(owner, {
      propertyId: rentalProp.id,
      unitId: rentalUnit.id,
      vendorId: vendor.id,
      amount: 100_000,
    });
    const badRental = await post(
      `/work-orders/${rentalWo.id}/verify`,
      { payer: 'FUND', fundId: fund1.id },
      422,
    );
    expect(badRental.error.details[0].field).toBe('fundId');

    // Fund of another property -> 422 on fundId.
    const { wo: estateWo } = await createDoneWorkOrder(owner, {
      propertyId: estate1.id,
      unitId: estateUnit1.id,
      vendorId: vendor.id,
      amount: 180_000,
    });
    const badFund = await post(
      `/work-orders/${estateWo.id}/verify`,
      { payer: 'FUND', fundId: fund2.id },
      422,
    );
    expect(badFund.error.details[0].field).toBe('fundId');

    // Active fund on the same estate property -> expense carries fundId and fund ledger gets entry.
    const verified = (
      await post(`/work-orders/${estateWo.id}/verify`, { payer: 'FUND', fundId: fund1.id }, 200)
    ).data;
    expect(verified.bill.fundId).toBe(fund1.id);
    const exp = await t.prisma.expense.findUniqueOrThrow({
      where: { id: verified.bill.expenseId },
    });
    expect(exp.fundId).toBe(fund1.id);
    const fundEntries = await t.prisma.fundLedgerEntry.findMany({
      where: { fundId: fund1.id, expenseId: exp.id },
    });
    expect(fundEntries).toHaveLength(1);
    expect(fundEntries[0]!.amount).toBe(-180_000n);

    // (review) The linked expense can't leave its fund except through the bill.
    expect((await patch(`/expenses/${exp.id}`, { fundId: null }, 409)).error.code).toBe(
      'VENDOR_BILL_LINKED',
    );
  });

  it('4. TENANT: issues ADHOC invoice, checks tenancy/bounds/permission, and requires void or full credit note before voiding bill', async () => {
    const { prop, unit } = await seedRental(owner, 'TNT4');
    const unitNoTenancy = (
      await post('/units', { propertyId: prop.id, number: 'U2', rentAmount: 2_000_000 })
    ).data;
    const vendor = await seedVendor(owner, 'Tenant Repairer', '0733 304 001');

    // No tenancy on request -> 422 on payer.
    const { wo: vacantWo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unitNoTenancy.id,
      vendorId: vendor.id,
      amount: 200_000,
    });
    const noTenancyRes = await post(`/work-orders/${vacantWo.id}/verify`, { payer: 'TENANT' }, 422);
    expect(noTenancyRes.error.details[0].field).toBe('payer');

    // Create active tenancy on unit.
    const tenancy = (
      await post('/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Brian', lastName: 'Ochieng', phone: '0722 404 001' },
        startDate: '2026-01-01',
        billingDay: 1,
      })
    ).data;

    const { wo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 200_000,
    });

    // tenantAmount over billAmount or 0 -> 422.
    expect(
      (await post(`/work-orders/${wo.id}/verify`, { payer: 'TENANT', tenantAmount: 250_000 }, 422))
        .error.details[0].field,
    ).toBe('tenantAmount');
    expect(
      (await post(`/work-orders/${wo.id}/verify`, { payer: 'TENANT', tenantAmount: 0 }, 422)).error
        .details[0].field,
    ).toBe('tenantAmount');

    // Without invoices:create -> 403 and nothing written.
    const noInvStaff = await inviteWithRole(owner, 'noinv@bills-org.invalid', [
      'maintenance:view',
      'maintenance:update',
      'expenses:create',
    ]);
    await post(
      `/work-orders/${wo.id}/verify`,
      { payer: 'TENANT', tenantAmount: 150_000 },
      403,
      noInvStaff,
    );
    expect(await t.prisma.expense.count({ where: { orgId } })).toBe(0);
    expect(await t.prisma.vendorBill.count({ where: { orgId } })).toBe(0);
    expect((await get(`/work-orders/${wo.id}`)).data.status).toBe('DONE');

    // Verify with tenantAmount 150,000 of 200,000 -> ADHOC invoice of 150,000 + expense 200,000 + linked bill.
    const verified = (
      await post(`/work-orders/${wo.id}/verify`, { payer: 'TENANT', tenantAmount: 150_000 }, 200)
    ).data;
    expect(verified.bill.amount).toBe(200_000);
    expect(verified.bill.tenantAmount).toBe(150_000);
    const invId = verified.bill.tenantInvoiceId as string;
    const inv = await t.prisma.invoice.findUniqueOrThrow({
      where: { id: invId },
      include: { lines: true },
    });
    expect(inv.kind).toBe('ADHOC');
    expect(inv.tenancyId).toBe(tenancy.id);
    expect(inv.total).toBe(150_000n);
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0]!.kind).toBe('CHARGE');
    expect(inv.lines[0]!.description).toContain(wo.number);

    // Voiding bill while invoice is open -> 409 TENANT_INVOICE_OPEN.
    const blocked = await post(
      `/vendor-bills/${verified.bill.id}/void`,
      { reason: 'Try early' },
      409,
    );
    expect(blocked.error.code).toBe('TENANT_INVOICE_OPEN');

    // After invoice is voided, bill void works.
    await post(`/invoices/${invId}/void`, { reason: 'Wrong charge' }, 200);
    const voided1 = (
      await post(`/vendor-bills/${verified.bill.id}/void`, { reason: 'Invoice voided' }, 200)
    ).data;
    expect(voided1.status).toBe('VOID');

    // Plan review 2: tenant with credit on account pays the invoice automatically on issue;
    // voiding the bill is refused while paid, and succeeds once the payment is reversed and
    // a credit note covers the invoice's whole total (creditedAmount >= total).
    const cashChannel = (await post('/payment-channels', { kind: 'CASH', name: 'Office Cash' }))
      .data;
    const creditPay = (
      await post(
        '/payments',
        {
          tenantId: tenancy.tenant.id,
          channelId: cashChannel.id,
          amount: 500_000,
          receivedAt: todayInNairobi(),
        },
        201,
        owner,
        { 'Idempotency-Key': `credit-${randomUUID()}` },
      )
    ).data;
    const verifiedCredit = (
      await post(`/work-orders/${wo.id}/verify`, { payer: 'TENANT', tenantAmount: 120_000 }, 200)
    ).data;
    const paidInvId = verifiedCredit.bill.tenantInvoiceId as string;
    const paidInv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: paidInvId } });
    expect(paidInv.status).toBe('PAID');
    expect(paidInv.amountPaid).toBe(120_000n);

    // Bill void refused while paid invoice is uncredited.
    expect(
      (
        await post(
          `/vendor-bills/${verifiedCredit.bill.id}/void`,
          { reason: 'Before credit note' },
          409,
        )
      ).error.code,
    ).toBe('TENANT_INVOICE_OPEN');

    // Reverse the payment so the invoice balance reopens, then credit its whole total in two notes.
    await post(
      `/payments/${creditPay.id}/reverse`,
      { reason: 'Reopen to credit repair invoice' },
      200,
    );
    // (review) A part credit isn't enough: the tenant still owes the rest.
    await post(
      `/invoices/${paidInvId}/credit-notes`,
      { amount: 50_000, reason: 'Part waiver' },
      200,
    );
    expect(
      (await post(`/vendor-bills/${verifiedCredit.bill.id}/void`, { reason: 'Part credited' }, 409))
        .error.code,
    ).toBe('TENANT_INVOICE_OPEN');

    await post(
      `/invoices/${paidInvId}/credit-notes`,
      { amount: 70_000, reason: 'Waived the rest' },
      200,
    );
    const voidedAfterCredit = (
      await post(`/vendor-bills/${verifiedCredit.bill.id}/void`, { reason: 'Fully credited' }, 200)
    ).data;
    expect(voidedAfterCredit.status).toBe('VOID');
  });

  it('5. all or nothing: invoice failure rolls back expense, bill, landlord ledger, and WO status', async () => {
    const { owner: agency, orgId: agencyOrgId } = await onboardOrg(t, admin, {
      name: 'Rollback Agency',
      kind: 'AGENCY',
      ownerEmail: 'rollback@bills-org.invalid',
      ownerPhone: '+254700000093',
    });
    const landlord = (
      await post(
        '/landlords',
        { kind: 'INDIVIDUAL', name: 'Rollback Owner', phone: '0722 505 001' },
        201,
        agency,
      )
    ).data;
    const { prop, unit } = await seedRental(agency, 'RB1', landlord.id);
    await post(
      '/agreements',
      {
        landlordId: landlord.id,
        propertyIds: [prop.id],
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        deductExpenses: true,
        startDate: '2026-01-01',
      },
      201,
      agency,
    );
    await post(
      '/tenancies',
      {
        unitId: unit.id,
        tenant: { firstName: 'Roll', lastName: 'Back', phone: '0722 505 002' },
        startDate: '2026-01-01',
        billingDay: 1,
      },
      201,
      agency,
    );
    const vendor = await seedVendor(agency, 'Rollback Plumber', '0733 305 001');
    const { wo } = await createDoneWorkOrder(agency, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 200_000,
    });

    const issuer = t.app.get(InvoiceIssuer);
    const spy = vi
      .spyOn(issuer, 'issue')
      .mockRejectedValueOnce(new Error('Simulated invoice fail'));
    try {
      const res = await t
        .http()
        .post(`/api/v1/work-orders/${wo.id}/verify`)
        .set(auth(agency))
        .send({ payer: 'TENANT' });
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }

    expect(await t.prisma.expense.count({ where: { orgId: agencyOrgId } })).toBe(0);
    expect(await t.prisma.vendorBill.count({ where: { orgId: agencyOrgId } })).toBe(0);
    expect(await t.prisma.landlordLedgerEntry.count({ where: { landlordId: landlord.id } })).toBe(
      0,
    );
    expect((await get(`/work-orders/${wo.id}`, 200, agency)).data.status).toBe('DONE');
  });

  it('6. enforces amount caps, 0-amount verify, default OWNER payer, pay races/dates/refs, and permissions', async () => {
    const { prop, unit } = await seedRental(owner, 'AMT6');
    const vendor = await seedVendor(owner, 'Amount Plumber', '0733 306 001');
    const vendor2 = await seedVendor(owner, 'Zero Plumber', '0733 306 002');

    const { wo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 200_000,
    });

    // billAmount above approvedAmount -> 422.
    expect(
      (await post(`/work-orders/${wo.id}/verify`, { billAmount: 250_000 }, 422)).error.details[0]
        .field,
    ).toBe('billAmount');

    // Without expenses:create, verifying with a bill is 403; 0-amount verify still works.
    const maintOnly = await inviteWithRole(owner, 'maintonly@bills-org.invalid', [
      'maintenance:view',
      'maintenance:update',
    ]);
    await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER' }, 403, maintOnly);

    const { wo: zeroWo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor2.id,
      amount: 100_000,
    });
    const zeroVerified = (
      await post(`/work-orders/${zeroWo.id}/verify`, { billAmount: 0 }, 200, maintOnly)
    ).data;
    expect(zeroVerified.status).toBe('VERIFIED');
    expect(zeroVerified.bill).toBeNull();
    expect(await t.prisma.vendorBill.count({ where: { workOrderId: zeroWo.id } })).toBe(0);

    // Verifying with no payer defaults to OWNER.
    const verified = (await post(`/work-orders/${wo.id}/verify`, {}, 200)).data;
    expect(verified.bill.payer).toBe('OWNER');

    const today = todayInNairobi();
    const tomorrow = formatDateOnly(addDays(parseDateOnly(today), 1));
    const yesterday = formatDateOnly(addDays(parseDateOnly(today), -1));

    // paidOn in future or before verify date -> 422.
    expect(
      (
        await post(
          `/vendor-bills/${verified.bill.id}/pay`,
          { paidOn: tomorrow, method: 'CASH' },
          422,
        )
      ).error.details[0].field,
    ).toBe('paidOn');
    expect(
      (
        await post(
          `/vendor-bills/${verified.bill.id}/pay`,
          { paidOn: yesterday, method: 'CASH' },
          422,
        )
      ).error.details[0].field,
    ).toBe('paidOn');

    // MPESA without reference -> 422.
    expect(
      (await post(`/vendor-bills/${verified.bill.id}/pay`, { paidOn: today, method: 'MPESA' }, 422))
        .error.details[0].field,
    ).toBe('reference');

    // Two pays sent at once -> exactly one succeeds.
    const [p1, p2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/vendor-bills/${verified.bill.id}/pay`)
        .set(auth(owner))
        .send({ paidOn: today, method: 'MPESA', reference: 'QWE12345' }),
      t
        .http()
        .post(`/api/v1/vendor-bills/${verified.bill.id}/pay`)
        .set(auth(owner))
        .send({ paidOn: today, method: 'MPESA', reference: 'QWE12346' }),
    ]);
    expect([p1.status, p2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    // Paying again -> 409; voiding PAID bill -> 409 VENDOR_BILL_PAID.
    await post(`/vendor-bills/${verified.bill.id}/pay`, { paidOn: today, method: 'CASH' }, 409);
    expect(
      (await post(`/vendor-bills/${verified.bill.id}/void`, { reason: 'Already paid' }, 409)).error
        .code,
    ).toBe('VENDOR_BILL_PAID');
  });

  it('7. prevents double billing between request-level expense and work-order bill, including concurrent convert + verify', async () => {
    const { prop, unit } = await seedRental(owner, 'DBL7');
    const vendor = await seedVendor(owner, 'DoubleCheck Plumber', '0733 307 001');

    // A: live request-level expense refuses verify-with-bill (409 ALREADY_CONVERTED).
    const { job: job1, wo: wo1 } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 100_000,
    });
    await post(`/maintenance-requests/${job1.id}/expense`, { amount: 100_000 }, 200);
    expect((await post(`/work-orders/${wo1.id}/verify`, { payer: 'OWNER' }, 409)).error.code).toBe(
      'ALREADY_CONVERTED',
    );

    // B: live bill refuses convertToExpense (409 WORK_ORDER_BILLED) and canConvertToExpense is false;
    // once voided, convert works again.
    const { job: job2, wo: wo2 } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 120_000,
    });
    const verified2 = (await post(`/work-orders/${wo2.id}/verify`, { payer: 'OWNER' }, 200)).data;
    expect((await get(`/maintenance-requests/${job2.id}`)).data.canConvertToExpense).toBe(false);
    expect(
      (await post(`/maintenance-requests/${job2.id}/expense`, { amount: 120_000 }, 409)).error.code,
    ).toBe('WORK_ORDER_BILLED');

    await post(`/vendor-bills/${verified2.bill.id}/void`, { reason: 'Switch to manual' }, 200);
    expect((await get(`/maintenance-requests/${job2.id}`)).data.canConvertToExpense).toBe(true);
    await post(`/maintenance-requests/${job2.id}/expense`, { amount: 120_000 }, 200);

    // C (plan review 1): convertToExpense and verify-with-bill sent at once on the same request ->
    // exactly one succeeds, and there is exactly one live expense afterwards.
    const { job: job3, wo: wo3 } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 150_000,
    });
    const [rConvert, rVerify] = await Promise.all([
      t
        .http()
        .post(`/api/v1/maintenance-requests/${job3.id}/expense`)
        .set(auth(owner))
        .send({ amount: 150_000 }),
      t
        .http()
        .post(`/api/v1/work-orders/${wo3.id}/verify`)
        .set(auth(owner))
        .send({ payer: 'OWNER' }),
    ]);
    expect([rConvert.status, rVerify.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const liveExpenses = await t.prisma.expense.count({
      where: {
        orgId,
        voidedAt: null,
        OR: [{ maintenanceRequest: { id: job3.id } }, { vendorBill: { workOrderId: wo3.id } }],
      },
    });
    expect(liveExpenses).toBe(1);
  });

  it('8. locks linked expense amount/unit/fund/void (409 VENDOR_BILL_LINKED) while allowing reference edits and normal expenses', async () => {
    const { prop, unit } = await seedRental(owner, 'LCK8');
    const unit2 = (
      await post('/units', { propertyId: prop.id, number: 'U2', rentAmount: 2_000_000 })
    ).data;
    const vendor = await seedVendor(owner, 'Lock Plumber', '0733 308 001');
    const { wo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 100_000,
    });
    const verified = (await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER' }, 200)).data;
    const expId = verified.bill.expenseId as string;

    expect((await patch(`/expenses/${expId}`, { amount: 90_000 }, 409)).error.code).toBe(
      'VENDOR_BILL_LINKED',
    );
    expect((await patch(`/expenses/${expId}`, { unitId: unit2.id }, 409)).error.code).toBe(
      'VENDOR_BILL_LINKED',
    );
    expect(
      (await post(`/expenses/${expId}/void`, { reason: 'Try direct void' }, 409)).error.code,
    ).toBe('VENDOR_BILL_LINKED');

    // (review) The property can't be changed on any expense: the DTO rejects it.
    expect(
      (await patch(`/expenses/${expId}`, { propertyId: randomUUID() }, 422)).error.details[0].field,
    ).toBe('propertyId');

    // Editing reference still works.
    const edited = (await patch(`/expenses/${expId}`, { reference: 'INV-SUPP-77' }, 200)).data;
    expect(edited.reference).toBe('INV-SUPP-77');

    // Normal expense with no bill can still be edited and voided as before.
    const plain = (
      await post('/expenses', {
        propertyId: prop.id,
        category: 'REPAIRS',
        name: 'Standalone bulbs',
        amount: 25_000,
        incurredOn: todayInNairobi(),
      })
    ).data;
    expect((await patch(`/expenses/${plain.id}`, { amount: 30_000 }, 200)).data.amount).toBe(
      30_000,
    );
    await post(`/expenses/${plain.id}/void`, { reason: 'Entered twice' }, 200);
  });

  it('9. manages vendor KRA PIN and step-up encrypted payout details with masked audit logs', async () => {
    // Bad KRA PIN -> 422; lower-case good KRA PIN stored upper-case.
    await post('/vendors', { name: 'Bad Pin', phone: '0733 309 000', kraPin: 'NOTAPIN' }, 422);
    const vendor = (
      await post('/vendors', {
        name: 'Payout Plumber',
        phone: '0733 309 001',
        kraPin: 'a001234567z',
      })
    ).data;
    expect(vendor.kraPin).toBe('A001234567Z');
    expect(vendor.payout).toBeNull();

    // Without expenses:update -> 403 on all three payout routes.
    const maintOnly = await inviteWithRole(owner, 'nopayout@bills-org.invalid', [
      'maintenance:view',
      'maintenance:update',
    ]);
    await get(`/vendors/${vendor.id}/payout`, 403, maintOnly);
    await put(
      `/vendors/${vendor.id}/payout`,
      { method: 'MPESA', phone: '0712 341 234' },
      403,
      maintOnly,
    );
    await del(`/vendors/${vendor.id}/payout`, 403, maintOnly);

    // Setting payout without step-up -> 403 STEP_UP_REQUIRED.
    const noStepUp = await put(
      `/vendors/${vendor.id}/payout`,
      { method: 'MPESA', phone: '0712 341 234' },
      403,
    );
    expect(noStepUp.error.code).toBe('STEP_UP_REQUIRED');

    // With step-up -> succeeds; vendor list shows only masked hint.
    const stepUpToken = await stepUp(t, owner, '+254700000091');
    const saved = (
      await put(
        `/vendors/${vendor.id}/payout`,
        { method: 'MPESA', phone: '0712 341 234' },
        200,
        owner,
        { 'X-Step-Up': stepUpToken },
      )
    ).data;
    expect(saved.payout.masked).toBe('M-Pesa •••• 1234');

    const listed = (await get('/vendors')).data.find((v: { id: string }) => v.id === vendor.id);
    expect(listed.payout.masked).toBe('M-Pesa •••• 1234');
    expect(JSON.stringify(listed)).not.toContain('712341234');

    // Viewing full details returns phone and logs vendor.payout_view without full phone in audit JSON.
    const viewed = (await get(`/vendors/${vendor.id}/payout`)).data;
    expect(viewed.phone).toBe('+254712341234');

    const audits = await t.prisma.auditLog.findMany({
      where: {
        entity: 'vendor',
        entityId: vendor.id,
        action: { in: ['vendor.payout_set', 'vendor.payout_view'] },
      },
    });
    expect(audits.map((a) => a.action).sort()).toEqual(['vendor.payout_set', 'vendor.payout_view']);
    expect(JSON.stringify(audits)).not.toContain('712341234');

    // Removing payout requires step-up, then succeeds.
    expect((await del(`/vendors/${vendor.id}/payout`, 403)).error.code).toBe('STEP_UP_REQUIRED');
    const stepUp2 = await stepUp(t, owner, '+254700000091');
    const removed = (
      await del(`/vendors/${vendor.id}/payout`, 200, owner, { 'X-Step-Up': stepUp2 })
    ).data;
    expect(removed.payout).toBeNull();
  });

  it('10. enforces property scope and cross-org 404 isolation on vendor bills', async () => {
    const { prop, unit } = await seedRental(owner, 'SCP1');
    const otherProp = (await post('/properties', { name: 'Other Prop', code: 'SCP2' })).data;
    const vendor = await seedVendor(owner, 'Scope Plumber', '0733 310 001');
    const { wo } = await createDoneWorkOrder(owner, {
      propertyId: prop.id,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 100_000,
    });
    const verified = (await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER' }, 200)).data;
    const billId = verified.bill.id as string;

    // Staff limited to otherProp -> 404 on detail/pay/void, and bill missing from list.
    const otherPropStaff = await inviteWithRole(
      owner,
      'otherprop-bills@bills-org.invalid',
      ['expenses:view', 'expenses:update'],
      [otherProp.id],
    );
    expect((await get('/vendor-bills', 200, otherPropStaff)).data).toHaveLength(0);
    await get(`/vendor-bills/${billId}`, 404, otherPropStaff);
    await post(
      `/vendor-bills/${billId}/pay`,
      { paidOn: todayInNairobi(), method: 'CASH' },
      404,
      otherPropStaff,
    );
    await post(`/vendor-bills/${billId}/void`, { reason: 'Nope' }, 404, otherPropStaff);

    // Another organisation's owner -> 404.
    const { owner: org2 } = await onboardOrg(t, admin, {
      name: 'Foreign Org',
      ownerEmail: 'foreign@bills-org.invalid',
      ownerPhone: '+254700000094',
    });
    expect((await get('/vendor-bills', 200, org2)).data).toHaveLength(0);
    await get(`/vendor-bills/${billId}`, 404, org2);
    await post(
      `/vendor-bills/${billId}/pay`,
      { paidOn: todayInNairobi(), method: 'CASH' },
      404,
      org2,
    );
    await post(`/vendor-bills/${billId}/void`, { reason: 'Foreign' }, 404, org2);
  });
});
