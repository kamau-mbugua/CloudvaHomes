import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDateOnly } from '../src/common/dates/date-only.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

describe('Phase 24, slice 1 — Chart of accounts and rent journal (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let ownerUserId: string;
  let propertyId: string;
  let unitId: string;
  let tenantId: string;
  let tenancyId: string;
  let mpesaChannelId: string;
  let waterChargeTypeId: string;

  const get = (path: string, expectStatus: number, session?: Session) =>
    t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .expect(expectStatus);

  const post = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .post(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

  const put = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .put(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);

    const adminEmail = 'acct-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    const onboarded = await onboardOrg(t, admin, {
      name: 'Kilimani Estates',
      kind: 'LANDLORD',
      ownerEmail: 'acct-owner@hodi.invalid',
      ownerPhone: '+254727000001',
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;
    const ownerUser = await t.prisma.user.findUniqueOrThrow({
      where: { email: 'acct-owner@hodi.invalid' },
      select: { id: true },
    });
    ownerUserId = ownerUser.id;

    const prop = (
      await post('/properties', { name: 'Kilimani Court', code: 'KC', county: 'Nairobi' }, 201)
    ).body.data as { id: string };
    propertyId = prop.id;

    const unit = (await post('/units', { propertyId, number: 'A1', rentAmount: 2_000_000 }, 201))
      .body.data as { id: string };
    unitId = unit.id;

    const tenant = (
      await post(
        '/tenants',
        { firstName: 'Jane', lastName: 'Wanjiru', phone: '+254712000101' },
        201,
      )
    ).body.data as { id: string };
    tenantId = tenant.id;

    const tenancy = (
      await post(
        '/tenancies',
        { unitId, tenantId, startDate: '2026-01-01', rentAmount: 2_000_000 },
        201,
      )
    ).body.data as { id: string };
    tenancyId = tenancy.id;

    const ch = await t.prisma.paymentChannel.create({
      data: { orgId, kind: 'MPESA_PAYBILL', name: 'Paybill 123456', shortcode: '123456' },
    });
    mpesaChannelId = ch.id;

    const ct = await t.prisma.chargeType.create({
      data: {
        orgId,
        propertyId,
        name: 'Water',
        kind: 'FIXED',
        amount: 150_000n,
      },
    });
    waterChargeTypeId = ct.id;
  });

  afterAll(async () => {
    await t.close();
  });

  it('4. builds a balanced month journal and matching trial balance (invoice, payment + allocation, credit note, expense)', async () => {
    // Seed 2026-03 records
    const inv = await t.prisma.invoice.create({
      data: {
        orgId,
        number: 'INV-2026-000101',
        tenancyId,
        tenantId,
        unitId,
        propertyId,
        period: '2026-03',
        kind: 'MONTHLY',
        issueDate: parseDateOnly('2026-03-01'),
        dueDate: parseDateOnly('2026-03-10'),
        total: 4_150_000n,
        status: 'PARTIALLY_PAID',
        lines: {
          create: [
            {
              orgId,
              position: 0,
              kind: 'RENT',
              description: 'March rent',
              quantity: 1,
              unitAmount: 2_000_000n,
              amount: 2_000_000n,
              refundable: false,
            },
            {
              orgId,
              position: 1,
              kind: 'CHARGE',
              description: 'Water',
              quantity: 1,
              unitAmount: 150_000n,
              amount: 150_000n,
              refundable: false,
              chargeTypeId: waterChargeTypeId,
            },
            {
              orgId,
              position: 2,
              kind: 'MOVE_IN',
              description: 'Security deposit',
              quantity: 1,
              unitAmount: 2_000_000n,
              amount: 2_000_000n,
              refundable: true,
            },
          ],
        },
      },
    });

    const pay = await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000101',
        tenantId,
        channelId: mpesaChannelId,
        method: 'MPESA_PAYBILL',
        amount: 3_000_000n,
        unallocated: 0n,
        receivedAt: parseDateOnly('2026-03-05'),
      },
    });
    await t.prisma.paymentAllocation.create({
      data: { orgId, paymentId: pay.id, invoiceId: inv.id, amount: 3_000_000n },
    });

    await t.prisma.creditNote.create({
      data: {
        orgId,
        number: 'CN-2026-000101',
        invoiceId: inv.id,
        amount: 150_000n,
        reason: 'Water waiver',
        createdById: ownerUserId,
        createdAt: new Date('2026-03-10T09:00:00+03:00'),
      },
    });

    await t.prisma.expense.create({
      data: {
        orgId,
        propertyId,
        category: 'REPAIRS',
        name: 'Pipe repair',
        payee: 'Fundi Juma',
        amount: 400_000n,
        incurredOn: parseDateOnly('2026-03-15'),
      },
    });

    const j = (await get('/accounting/journal?period=2026-03', 200)).body.data;
    expect(j.period).toBe('2026-03');
    expect(j.entries.map((e: { source: { kind: string } }) => e.source.kind)).toEqual([
      'INVOICE',
      'PAYMENT',
      'ALLOCATION',
      'CREDIT_NOTE',
      'EXPENSE',
    ]);
    expect(j.totals.debit).toBe(j.totals.credit);
    // 4,150,000 + 3,000,000 + 3,000,000 + 150,000 + 400,000 = 10,700,000
    expect(j.totals.debit).toBe(10_700_000);

    const tb = (await get('/accounting/trial-balance?period=2026-03', 200)).body.data;
    expect(tb.totals).toEqual(j.totals);
    expect(tb.rows.find((r: { code: string }) => r.code === '4000')).toMatchObject({
      credit: 2_000_000,
      debit: 0,
    });
    expect(tb.rows.find((r: { code: string }) => r.code === '2200')).toMatchObject({
      credit: 2_000_000,
      debit: 0,
    });
    expect(tb.rows.find((r: { code: string }) => r.code === '1010')).toMatchObject({
      debit: 3_000_000,
      credit: 0,
    });
    expect(tb.rows.find((r: { code: string }) => r.code === '5000')).toMatchObject({
      debit: 400_000,
      credit: 0,
    });
  });

  it('5. puts early payment in month 1 (2100 credit) and allocation in month 2 (invoice issue date)', async () => {
    const inv = await t.prisma.invoice.create({
      data: {
        orgId,
        number: 'INV-2026-000201',
        tenancyId,
        tenantId,
        unitId,
        propertyId,
        period: '2026-05',
        kind: 'MONTHLY',
        issueDate: parseDateOnly('2026-05-01'),
        dueDate: parseDateOnly('2026-05-10'),
        total: 2_000_000n,
        status: 'PAID',
        lines: {
          create: [
            {
              orgId,
              position: 0,
              kind: 'RENT',
              description: 'May rent',
              quantity: 1,
              unitAmount: 2_000_000n,
              amount: 2_000_000n,
              refundable: false,
            },
          ],
        },
      },
    });
    const pay = await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000201',
        tenantId,
        channelId: mpesaChannelId,
        method: 'MPESA_PAYBILL',
        amount: 2_000_000n,
        unallocated: 0n,
        receivedAt: parseDateOnly('2026-04-30'),
      },
    });
    await t.prisma.paymentAllocation.create({
      data: { orgId, paymentId: pay.id, invoiceId: inv.id, amount: 2_000_000n },
    });

    const jApr = (await get('/accounting/journal?period=2026-04', 200)).body.data;
    expect(jApr.entries.map((e: { source: { kind: string } }) => e.source.kind)).toEqual([
      'PAYMENT',
    ]);
    const tbApr = (await get('/accounting/trial-balance?period=2026-04', 200)).body.data;
    expect(tbApr.rows.find((r: { code: string }) => r.code === '2100')).toMatchObject({
      debit: 0,
      credit: 2_000_000,
    });

    const jMay = (await get('/accounting/journal?period=2026-05', 200)).body.data;
    expect(jMay.entries.map((e: { source: { kind: string } }) => e.source.kind)).toEqual([
      'INVOICE',
      'ALLOCATION',
    ]);
  });

  it('6. posts an invoice in month 1 and its INVOICE_VOID reversal in month 2', async () => {
    await t.prisma.invoice.create({
      data: {
        orgId,
        number: 'INV-2026-000301',
        tenancyId,
        tenantId,
        unitId,
        propertyId,
        period: '2026-06',
        kind: 'MONTHLY',
        issueDate: parseDateOnly('2026-06-05'),
        dueDate: parseDateOnly('2026-06-15'),
        total: 1_500_000n,
        status: 'VOID',
        voidedAt: new Date('2026-07-02T11:00:00+03:00'),
        voidReason: 'Billed in error',
        lines: {
          create: [
            {
              orgId,
              position: 0,
              kind: 'RENT',
              description: 'June rent',
              quantity: 1,
              unitAmount: 1_500_000n,
              amount: 1_500_000n,
              refundable: false,
            },
          ],
        },
      },
    });

    const jJun = (await get('/accounting/journal?period=2026-06', 200)).body.data;
    expect(jJun.entries).toHaveLength(1);
    expect(jJun.entries[0].source.kind).toBe('INVOICE');

    const jJul = (await get('/accounting/journal?period=2026-07', 200)).body.data;
    expect(jJul.entries).toHaveLength(1);
    expect(jJul.entries[0].source.kind).toBe('INVOICE_VOID');
    expect(jJul.entries[0].lines).toEqual(
      expect.arrayContaining([
        { code: '1100', name: 'Tenant receivables', debit: 0, credit: 1_500_000, propertyId },
        { code: '4000', name: 'Rent income', debit: 1_500_000, credit: 0, propertyId },
      ]),
    );
  });

  it('7. posts a payment reversal with swapped sides', async () => {
    const orig = await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000401',
        tenantId,
        channelId: mpesaChannelId,
        method: 'MPESA_PAYBILL',
        amount: 1_000_000n,
        unallocated: 0n,
        receivedAt: parseDateOnly('2026-08-01'),
      },
    });
    await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000402',
        tenantId,
        channelId: mpesaChannelId,
        method: 'MPESA_PAYBILL',
        amount: -1_000_000n,
        unallocated: 0n,
        reversesId: orig.id,
        reversalReason: 'Duplicate entry',
        receivedAt: parseDateOnly('2026-08-02'),
      },
    });

    const jAug = (await get('/accounting/journal?period=2026-08', 200)).body.data;
    const revEntry = jAug.entries.find(
      (e: { source: { number: string } }) => e.source.number === 'RCT-2026-000402',
    );
    expect(revEntry.lines).toEqual([
      { code: '1010', name: 'M-Pesa collections', debit: 0, credit: 1_000_000, propertyId: null },
      { code: '2100', name: 'Tenant prepayments', debit: 1_000_000, credit: 0, propertyId: null },
    ]);
  });

  it('8. posts deposit used at move-out (DEPOSIT payment) and a deposit refund', async () => {
    await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000501',
        tenantId,
        tenancyId,
        method: 'DEPOSIT',
        amount: 500_000n,
        unallocated: 0n,
        receivedAt: parseDateOnly('2026-09-05'),
      },
    });
    await t.prisma.depositTransaction.create({
      data: {
        orgId,
        tenancyId,
        kind: 'REFUNDED',
        amount: -1_500_000n,
        reference: 'BANK-REF-9',
        createdAt: new Date('2026-09-06T10:00:00+03:00'),
      },
    });

    const jSep = (await get('/accounting/journal?period=2026-09', 200)).body.data;
    const depPay = jSep.entries.find(
      (e: { source: { kind: string } }) => e.source.kind === 'PAYMENT',
    );
    expect(depPay.lines).toEqual([
      { code: '2200', name: 'Tenant deposits held', debit: 500_000, credit: 0, propertyId: null },
      { code: '2100', name: 'Tenant prepayments', debit: 0, credit: 500_000, propertyId: null },
    ]);

    const depRef = jSep.entries.find(
      (e: { source: { kind: string } }) => e.source.kind === 'DEPOSIT_REFUND',
    );
    expect(depRef.lines).toEqual([
      { code: '2200', name: 'Tenant deposits held', debit: 1_500_000, credit: 0, propertyId },
      { code: '1020', name: 'Bank', debit: 0, credit: 1_500_000, propertyId },
    ]);
  });

  it('9. posts a vendor bill with withholding: expense credits 2000, payment splits between money-out and 2400', async () => {
    const vendor = await t.prisma.vendor.create({
      data: { orgId, name: 'Nairobi Plumbers', phone: '+254720000111' },
    });
    const req = await t.prisma.maintenanceRequest.create({
      data: {
        orgId,
        number: 'MR-2026-0001',
        propertyId,
        unitId,
        title: 'Burst pipe',
        description: 'Main line',
        category: 'PLUMBING',
        priority: 'HIGH',
        status: 'RESOLVED',
        createdById: ownerUserId,
      },
    });
    const wo = await t.prisma.workOrder.create({
      data: {
        orgId,
        number: 'WO-2026-0001',
        maintenanceRequestId: req.id,
        vendorId: vendor.id,
        instructions: 'Fix pipe',
        status: 'VERIFIED',
        createdById: ownerUserId,
      },
    });
    const exp = await t.prisma.expense.create({
      data: {
        orgId,
        propertyId,
        category: 'REPAIRS',
        name: 'Burst pipe repair',
        payee: vendor.name,
        amount: 1_000_000n,
        incurredOn: parseDateOnly('2026-10-10'),
      },
    });
    await t.prisma.vendorBill.create({
      data: {
        orgId,
        number: 'VB-2026-000001',
        workOrderId: wo.id,
        vendorId: vendor.id,
        propertyId,
        amount: 1_000_000n,
        withholdingRateBps: 500,
        withholdingAmount: 50_000n,
        payer: 'OWNER',
        expenseId: exp.id,
        status: 'PAID',
        paidOn: parseDateOnly('2026-10-12'),
        paidMethod: 'MPESA',
      },
    });

    const jOct = (await get('/accounting/journal?period=2026-10', 200)).body.data;
    const expEntry = jOct.entries.find(
      (e: { source: { kind: string } }) => e.source.kind === 'EXPENSE',
    );
    expect(expEntry.lines).toEqual([
      { code: '5000', name: 'Repairs and maintenance', debit: 1_000_000, credit: 0, propertyId },
      { code: '2000', name: 'Accounts payable', debit: 0, credit: 1_000_000, propertyId },
    ]);

    const vbEntry = jOct.entries.find(
      (e: { source: { kind: string } }) => e.source.kind === 'VENDOR_BILL_PAID',
    );
    expect(vbEntry.lines).toEqual([
      { code: '2000', name: 'Accounts payable', debit: 1_000_000, credit: 0, propertyId },
      { code: '1015', name: 'M-Pesa payouts', debit: 0, credit: 950_000, propertyId },
      { code: '2400', name: 'Withholding tax payable', debit: 0, credit: 50_000, propertyId },
    ]);
  });

  it('10. agency: landlord property -> 2300, agency-kept late fee -> 4300, own property -> 4000', async () => {
    const agency = await onboardOrg(t, admin, {
      name: 'Westlands Agency',
      kind: 'AGENCY',
      ownerEmail: 'acct-agency@hodi.invalid',
      ownerPhone: '+254727000002',
    });

    const landlord = (
      await post(
        '/landlords',
        { name: 'Mama Njeri', kind: 'INDIVIDUAL', phone: '+254722111222' },
        201,
        agency.owner,
      )
    ).body.data as { id: string };

    const llProp = (
      await post(
        '/properties',
        { name: 'Njeri Flats', code: 'NF', county: 'Nairobi', landlordId: landlord.id },
        201,
        agency.owner,
      )
    ).body.data as { id: string };
    const ownProp = await t.prisma.property.create({
      data: { orgId: agency.orgId, name: 'Agency HQ Flats', code: 'AHQ', county: 'Nairobi' },
    });

    const llUnit = (
      await post(
        '/units',
        { propertyId: llProp.id, number: 'N1', rentAmount: 3_000_000 },
        201,
        agency.owner,
      )
    ).body.data as { id: string };
    const ownUnit = (
      await post(
        '/units',
        { propertyId: ownProp.id, number: 'O1', rentAmount: 1_800_000 },
        201,
        agency.owner,
      )
    ).body.data as { id: string };

    const agTenant = (
      await post(
        '/tenants',
        { firstName: 'David', lastName: 'Otieno', phone: '+254722333444' },
        201,
        agency.owner,
      )
    ).body.data as { id: string };

    const llTenancy = (
      await post(
        '/tenancies',
        {
          unitId: llUnit.id,
          tenantId: agTenant.id,
          startDate: '2026-01-01',
          rentAmount: 3_000_000,
        },
        201,
        agency.owner,
      )
    ).body.data as { id: string };
    const ownTenancy = (
      await post(
        '/tenancies',
        {
          unitId: ownUnit.id,
          tenantId: agTenant.id,
          startDate: '2026-01-01',
          rentAmount: 1_800_000,
        },
        201,
        agency.owner,
      )
    ).body.data as { id: string };

    await t.prisma.invoice.create({
      data: {
        orgId: agency.orgId,
        number: 'INV-2026-000010',
        tenancyId: llTenancy.id,
        tenantId: agTenant.id,
        unitId: llUnit.id,
        propertyId: llProp.id,
        period: '2026-02',
        kind: 'MONTHLY',
        issueDate: parseDateOnly('2026-02-01'),
        dueDate: parseDateOnly('2026-02-10'),
        total: 3_200_000n,
        status: 'ISSUED',
        lateFeeKeptBy: 'AGENCY',
        lines: {
          create: [
            {
              orgId: agency.orgId,
              position: 0,
              kind: 'RENT',
              description: 'Feb rent',
              quantity: 1,
              unitAmount: 3_000_000n,
              amount: 3_000_000n,
            },
            {
              orgId: agency.orgId,
              position: 1,
              kind: 'LATE_FEE',
              description: 'Late fee',
              quantity: 1,
              unitAmount: 200_000n,
              amount: 200_000n,
            },
          ],
        },
      },
    });
    await t.prisma.invoice.create({
      data: {
        orgId: agency.orgId,
        number: 'INV-2026-000011',
        tenancyId: ownTenancy.id,
        tenantId: agTenant.id,
        unitId: ownUnit.id,
        propertyId: ownProp.id,
        period: '2026-02',
        kind: 'MONTHLY',
        issueDate: parseDateOnly('2026-02-01'),
        dueDate: parseDateOnly('2026-02-10'),
        total: 1_800_000n,
        status: 'ISSUED',
        lines: {
          create: [
            {
              orgId: agency.orgId,
              position: 0,
              kind: 'RENT',
              description: 'Own rent',
              quantity: 1,
              unitAmount: 1_800_000n,
              amount: 1_800_000n,
            },
          ],
        },
      },
    });

    const tb = (await get('/accounting/trial-balance?period=2026-02', 200, agency.owner)).body.data;
    expect(tb.rows.find((r: { code: string }) => r.code === '2300')).toMatchObject({
      credit: 3_000_000,
    });
    expect(tb.rows.find((r: { code: string }) => r.code === '4300')).toMatchObject({
      credit: 200_000,
    });
    expect(tb.rows.find((r: { code: string }) => r.code === '4000')).toMatchObject({
      credit: 1_800_000,
    });
  });

  it('11. chart: custom accounts & mappings reflect in journal, reset deletes stored rows, and invalid saves return 422', async () => {
    const updated = (
      await put(
        '/accounting/chart',
        {
          accounts: [
            { code: '1020', name: 'KCB Main Account', type: 'ASSET' },
            { code: '4110', name: 'Water income', type: 'INCOME' },
          ],
          mappings: [{ key: 'CHARGE:water', code: '4110' }],
        },
        200,
      )
    ).body.data;
    expect(updated.accounts.find((a: { code: string }) => a.code === '1020')).toMatchObject({
      name: 'KCB Main Account',
      isRenamed: true,
    });
    expect(updated.mappings.find((m: { key: string }) => m.key === 'CHARGE:water')).toMatchObject({
      code: '4110',
      isDefault: false,
    });

    // Reflected in 2026-03 journal
    const jMar = (await get('/accounting/journal?period=2026-03', 200)).body.data;
    const invEntry = jMar.entries.find(
      (e: { source: { kind: string } }) => e.source.kind === 'INVOICE',
    );
    expect(invEntry.lines).toEqual(
      expect.arrayContaining([
        { code: '4110', name: 'Water income', debit: 0, credit: 150_000, propertyId },
      ]),
    );

    // Invalid saves -> 422
    await put(
      '/accounting/chart',
      { accounts: [{ code: '1020', name: 'Wrong type', type: 'LIABILITY' }], mappings: [] },
      422,
    );
    await put(
      '/accounting/chart',
      { accounts: [], mappings: [{ key: 'CHARGE:water', code: '1020' }] },
      422,
    );
    await put(
      '/accounting/chart',
      { accounts: [], mappings: [{ key: 'UNKNOWN_KEY', code: '4000' }] },
      422,
    );

    // Saving defaults back removes stored rows
    await put('/accounting/chart', { accounts: [], mappings: [] }, 200);
    expect(await t.prisma.chartAccount.count({ where: { orgId } })).toBe(0);
    expect(await t.prisma.accountMapping.count({ where: { orgId } })).toBe(0);
  });

  it('12. permissions & audit: Caretaker 403, Manager GET 200 / PUT 403, Accountant PUT 200 with accounting.chart audit', async () => {
    const roles = await t.prisma.role.findMany({ where: { orgId } });
    const roleByKey = new Map<string, string>(
      roles.filter((r) => r.systemKey !== null).map((r) => [r.systemKey!, r.id]),
    );

    const inviteRole = async (email: string, key: string) => {
      await post(
        '/users/invitations',
        { firstName: key, lastName: 'User', email, roleId: roleByKey.get(key) },
        201,
      );
      return acceptInvite(t, email);
    };

    const caretaker = await inviteRole('acct-caretaker@hodi.invalid', 'CARETAKER');
    const manager = await inviteRole('acct-manager@hodi.invalid', 'MANAGER');
    const accountant = await inviteRole('acct-accountant@hodi.invalid', 'ACCOUNTANT');

    await get('/accounting/chart', 403, caretaker);
    await get('/accounting/journal?period=2026-03', 403, caretaker);
    await get('/accounting/trial-balance?period=2026-03', 403, caretaker);

    await get('/accounting/chart', 200, manager);
    await put('/accounting/chart', { accounts: [], mappings: [] }, 403, manager);

    await put(
      '/accounting/chart',
      { accounts: [{ code: '1020', name: 'Equity Bank', type: 'ASSET' }], mappings: [] },
      200,
      accountant,
    );

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'accounting.chart' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();
    expect(audit!.after).toMatchObject({
      accounts: [{ accountCode: '1020', name: 'Equity Bank', type: 'ASSET' }],
    });
  });

  it('13. organisations stay apart: another org never sees this org data or chart changes', async () => {
    const other = await onboardOrg(t, admin, {
      name: 'Separate Org',
      kind: 'LANDLORD',
      ownerEmail: 'acct-other@hodi.invalid',
      ownerPhone: '+254727000003',
    });

    const otherJournal = (await get('/accounting/journal?period=2026-03', 200, other.owner)).body
      .data;
    expect(otherJournal.entries).toEqual([]);
    expect(otherJournal.totals).toEqual({ debit: 0, credit: 0 });

    const otherChart = (await get('/accounting/chart', 200, other.owner)).body.data;
    expect(otherChart.accounts.find((a: { code: string }) => a.code === '1020')).toMatchObject({
      name: 'Bank',
      isRenamed: false,
    });
  });

  it('14. period validation: bad format and future month each give 422', async () => {
    await get('/accounting/journal?period=2026-13', 422);
    await get('/accounting/journal?period=bad', 422);
    await get('/accounting/trial-balance?period=2099-01', 422);
    await get('/accounting/journal?period=2099-01', 422);
  });

  // ── Added at review ──

  async function rentInvoice(
    number: string,
    onProperty: string,
    issueDate: string,
    voidedAt?: Date,
  ) {
    await t.prisma.invoice.create({
      data: {
        orgId,
        number,
        tenancyId,
        tenantId,
        unitId,
        propertyId: onProperty,
        period: issueDate.slice(0, 7),
        kind: 'MONTHLY',
        issueDate: parseDateOnly(issueDate),
        dueDate: parseDateOnly(issueDate),
        total: 1_000_000n,
        status: voidedAt ? 'VOID' : 'ISSUED',
        voidedAt: voidedAt ?? null,
        lines: {
          create: [
            {
              orgId,
              position: 0,
              kind: 'RENT',
              description: 'Rent',
              quantity: 1,
              unitAmount: 1_000_000n,
              amount: 1_000_000n,
              refundable: false,
            },
          ],
        },
      },
    });
  }

  it('15. a landlord organisation keeps its rent as income even when a property has a landlord', async () => {
    const landlord = await t.prisma.landlord.create({
      data: {
        orgId,
        code: 'L9001',
        name: 'Owner Self',
        kind: 'INDIVIDUAL',
        phone: '+254722000901',
      },
    });
    const owned = await t.prisma.property.create({
      data: { orgId, name: 'Owned Block', code: 'OB', county: 'Nairobi', landlordId: landlord.id },
    });
    await rentInvoice('INV-2025-000501', owned.id, '2025-05-10');

    const j = (await get('/accounting/journal?period=2025-05', 200)).body.data;
    expect(j.entries).toHaveLength(1);
    expect(j.entries[0].lines).toEqual(
      expect.arrayContaining([
        { code: '4000', name: 'Rent income', debit: 0, credit: 1_000_000, propertyId: owned.id },
      ]),
    );
  });

  it('16. a void just after midnight Nairobi on the 1st is dated the 1st, in the new month', async () => {
    // 2025-06-30T21:30Z is 00:30 on 1 July in Nairobi.
    await rentInvoice(
      'INV-2025-000601',
      propertyId,
      '2025-06-10',
      new Date('2025-06-30T21:30:00Z'),
    );

    const jun = (await get('/accounting/journal?period=2025-06', 200)).body.data;
    expect(jun.entries.map((e: { source: { kind: string } }) => e.source.kind)).toEqual([
      'INVOICE',
    ]);

    const jul = (await get('/accounting/journal?period=2025-07', 200)).body.data;
    expect(jul.entries).toHaveLength(1);
    expect(jul.entries[0]).toMatchObject({ date: '2025-07-01', source: { kind: 'INVOICE_VOID' } });
  });

  it('17. staff limited to some properties are refused, because the journal covers the whole organisation', async () => {
    const accountantRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, systemKey: 'ACCOUNTANT' },
    });
    await post(
      '/users/invitations',
      {
        firstName: 'Limited',
        lastName: 'Accountant',
        email: 'acct-limited@hodi.invalid',
        roleId: accountantRole.id,
        propertyIds: [propertyId],
      },
      201,
    );
    const limited = await acceptInvite(t, 'acct-limited@hodi.invalid');

    await get('/accounting/chart', 403, limited);
    await get('/accounting/journal?period=2026-03', 403, limited);
    await get('/accounting/trial-balance?period=2026-03', 403, limited);
    await put('/accounting/chart', { accounts: [], mappings: [] }, 403, limited);
  });
});
