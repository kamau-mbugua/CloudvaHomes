import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/modules/auth/crypto.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  type Session,
  type TestApp,
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  PASSWORD,
  resetDb,
  stepUp,
} from './helpers.js';

const KES = (shillings: number) => shillings * 100;

const MIGRATION_PATH = join(
  process.cwd(),
  'prisma/migrations/20270109090000_work_order_approval_limits/migration.sql',
);

async function loginOtp(t: TestApp, phone: string): Promise<string> {
  await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
  const res = await t
    .http()
    .post('/api/v1/auth/otp/verify')
    .send({ phone, code: lastCode(phone) })
    .expect(200);
  return res.body.data.accessToken as string;
}

describe('Phase 18, slice 3: work-order approval limits (e2e)', () => {
  let t: TestApp;

  // Agency org
  let agencyOwner: Session;
  let agencyOwnerPhone: string;
  let agencyOrgId: string;
  let manager: Session & { userId: string };
  let scopedManager: Session & { userId: string };
  let caretaker: Session & { userId: string };

  let landlordAId: string;
  let landlordAToken: string;
  let landlordAUserId: string;
  let landlordAEmail: string;
  let landlordBId: string;
  let landlordBToken: string;

  let propAId: string;
  let unitAId: string;
  let propBId: string;
  let unitBId: string;
  let vendorId: string;
  let agreementAId: string;

  // Landlord (non-agency) org
  let landlordOrgOwner: Session;
  let landlordOrgId: string;
  let landlordOrgPropId: string;
  let landlordOrgUnitId: string;
  let landlordOrgVendorId: string;
  let landlordOrgCaretaker: Session & { userId: string };

  // Host org
  let hostOwner: Session;
  let hostOwnerPhone: string;

  // Unlinked user (no landlord link)
  let unlinkedUserToken: string;

  const get = (s: Session | string, path: string, expected = 200) =>
    t.http().get(`/api/v1${path}`).set(auth(s)).expect(expected);
  const post = (
    s: Session | string,
    path: string,
    body: object = {},
    expected = 200,
    headers: Record<string, string> = {},
  ) => t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body).expect(expected);
  const patch = (
    s: Session | string,
    path: string,
    body: object,
    expected = 200,
    headers: Record<string, string> = {},
  ) => t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body).expect(expected);
  const put = (
    s: Session | string,
    path: string,
    body: object,
    expected = 200,
    headers: Record<string, string> = {},
  ) => t.http().put(`/api/v1${path}`).set(auth(s)).set(headers).send(body).expect(expected);
  const del = (
    s: Session | string,
    path: string,
    expected = 204,
    headers: Record<string, string> = {},
  ) => t.http().delete(`/api/v1${path}`).set(auth(s)).set(headers).expect(expected);

  async function createRequestAndQuotedWo(
    s: Session | string,
    opts: { propertyId: string; unitId: string; vId?: string; quoteTotal: number; title?: string },
  ) {
    const reqRes = await post(
      s,
      '/maintenance-requests',
      {
        unitId: opts.unitId,
        category: 'PLUMBING',
        priority: 'HIGH',
        title: opts.title ?? 'Burst pipe repair',
        description: 'Replace damaged main valve',
      },
      201,
    );
    const reqId = reqRes.body.data.id as string;
    const reqNumber = reqRes.body.data.number as string;

    const woRes = await post(
      s,
      `/maintenance-requests/${reqId}/work-orders`,
      { vendorId: opts.vId ?? vendorId, quoteRequired: true, send: true, notify: false },
      201,
    );
    const woId = woRes.body.data.id as string;

    const linkRes = await get(s, `/work-orders/${woId}/link`, 200);
    const woToken = (linkRes.body.data.url as string).split('/w/')[1]!;

    await t
      .http()
      .post(`/api/v1/public/work-orders/${woToken}/quote`)
      .send({
        lines: [{ description: 'Valve and labour', quantity: 1, unitAmount: opts.quoteTotal }],
        note: 'Includes parts',
      })
      .expect(200);

    return { reqId, reqNumber, woId, woToken };
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    const admin = await login(t, 'admin@example.invalid');

    // 1. Onboard AGENCY organisation
    agencyOwnerPhone = '+254711100001';
    const ag = await onboardOrg(t, admin, {
      name: 'Savanna Letting Agency',
      kind: 'AGENCY',
      ownerEmail: 'agency-owner-p18s3@example.invalid',
      ownerPhone: agencyOwnerPhone,
    });
    agencyOwner = ag.owner;
    agencyOrgId = ag.orgId;

    // Create two landlords with portal access
    landlordAEmail = 'landlord-a-p18s3@example.invalid';
    const laRes = await post(
      agencyOwner,
      '/landlords',
      {
        kind: 'INDIVIDUAL',
        name: 'Alice Kamau',
        phone: '+254711100011',
        email: landlordAEmail,
      },
      201,
    );
    landlordAId = laRes.body.data.id;
    await post(agencyOwner, `/landlords/${landlordAId}/portal-access`, {}, 200);
    landlordAToken = await loginOtp(t, '+254711100011');
    const laRow = await t.prisma.landlord.findUniqueOrThrow({ where: { id: landlordAId } });
    landlordAUserId = laRow.userId!;

    const lbRes = await post(
      agencyOwner,
      '/landlords',
      {
        kind: 'INDIVIDUAL',
        name: 'Bob Otieno',
        phone: '+254711100012',
        email: 'landlord-b-p18s3@example.invalid',
      },
      201,
    );
    landlordBId = lbRes.body.data.id;
    await post(agencyOwner, `/landlords/${landlordBId}/portal-access`, {}, 200);
    landlordBToken = await loginOtp(t, '+254711100012');

    // Create properties A (Landlord A) and B (Landlord B)
    const pA = await post(
      agencyOwner,
      '/properties',
      { name: 'Acacia Heights', code: 'ACA', location: 'Kilimani', landlordId: landlordAId },
      201,
    );
    propAId = pA.body.data.id;
    const uA = await post(
      agencyOwner,
      '/units',
      { propertyId: propAId, number: 'A1', floor: 1, rentAmount: KES(45_000) },
      201,
    );
    unitAId = uA.body.data.id;

    const pB = await post(
      agencyOwner,
      '/properties',
      { name: 'Baobab Court', code: 'BAO', location: 'Westlands', landlordId: landlordBId },
      201,
    );
    propBId = pB.body.data.id;
    const uB = await post(
      agencyOwner,
      '/units',
      { propertyId: propBId, number: 'B1', floor: 1, rentAmount: KES(55_000) },
      201,
    );
    unitBId = uB.body.data.id;

    // Staff: manager (all properties), scoped manager (propA only), caretaker
    manager = await addMember(t, agencyOwner, {
      email: 'mgr-p18s3@example.invalid',
      phone: '+254711100021',
      role: 'MANAGER',
    });

    scopedManager = await addMember(t, agencyOwner, {
      email: 'scoped-mgr-p18s3@example.invalid',
      phone: '+254711100022',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId: agencyOrgId, userId: scopedManager.userId },
      data: { propertyIds: [propAId] },
    });

    caretaker = await addMember(t, agencyOwner, {
      email: 'caretaker-p18s3@example.invalid',
      phone: '+254711100023',
      role: 'CARETAKER',
    });

    // Vendor in agency
    const vRes = await post(
      agencyOwner,
      '/vendors',
      { name: 'Nairobi Plumbers Ltd', phone: '+254711100031', trades: ['PLUMBING'] },
      201,
    );
    vendorId = vRes.body.data.id;

    // 2. Onboard LANDLORD (non-agency) organisation
    const llOrg = await onboardOrg(t, admin, {
      name: 'Direct Landlord Estates',
      kind: 'LANDLORD',
      ownerEmail: 'll-org-owner-p18s3@example.invalid',
      ownerPhone: '+254711100041',
    });
    landlordOrgOwner = llOrg.owner;
    landlordOrgId = llOrg.orgId;
    landlordOrgCaretaker = await addMember(t, landlordOrgOwner, {
      email: 'll-org-ct-p18s3@example.invalid',
      phone: '+254711100042',
      role: 'CARETAKER',
    });

    const llProp = await post(
      landlordOrgOwner,
      '/properties',
      { name: 'Direct Flats', code: 'DIR', location: 'Kileleshwa' },
      201,
    );
    landlordOrgPropId = llProp.body.data.id;
    const llUnit = await post(
      landlordOrgOwner,
      '/units',
      { propertyId: landlordOrgPropId, number: 'D1', floor: 1, rentAmount: KES(30_000) },
      201,
    );
    landlordOrgUnitId = llUnit.body.data.id;
    const llVendor = await post(
      landlordOrgOwner,
      '/vendors',
      { name: 'Direct Fixers', phone: '+254711100043', trades: ['PLUMBING'] },
      201,
    );
    landlordOrgVendorId = llVendor.body.data.id;

    // 3. Onboard HOST organisation
    hostOwnerPhone = '+254711100051';
    const hostOrg = await onboardOrg(t, admin, {
      name: 'Coast Stays',
      kind: 'HOST',
      ownerEmail: 'host-owner-p18s3@example.invalid',
      ownerPhone: hostOwnerPhone,
    });
    hostOwner = hostOrg.owner;

    // 4. Unlinked user (no landlord link)
    await t.prisma.user.create({
      data: {
        email: 'unlinked-p18s3@example.invalid',
        phone: '+254711100061',
        firstName: 'Una',
        lastName: 'Unlinked',
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    const unlinkedSession = await login(t, 'unlinked-p18s3@example.invalid');
    unlinkedUserToken = unlinkedSession.token;
  });

  afterAll(async () => {
    await t.close();
  });

  it('1. no rule, no landlord limit: caretaker approves a quote and sends an agreed-amount work order as today', async () => {
    const { woId } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(60_000),
    });

    const approved = await post(
      caretaker,
      `/work-orders/${woId}/approve-quote`,
      { quoteTotal: KES(60_000) },
      200,
    );
    expect(approved.body.data.status).toBe('APPROVED');
    expect(approved.body.data.approvedAmount).toBe(KES(60_000));

    // Agreed-amount draft sent by caretaker
    const req2 = await post(
      caretaker,
      '/maintenance-requests',
      {
        unitId: unitAId,
        category: 'PLUMBING',
        priority: 'MEDIUM',
        title: 'Tap washer',
        description: 'Replace washer',
      },
      201,
    );
    const draft = await post(
      caretaker,
      `/maintenance-requests/${req2.body.data.id}/work-orders`,
      { vendorId, quoteRequired: false, agreedAmount: KES(60_000), send: false },
      201,
    );
    const sent = await post(
      caretaker,
      `/work-orders/${draft.body.data.id}/send`,
      { notify: false },
      200,
    );
    expect(sent.body.data.status).toBe('SENT');
  });

  it('2. organisation limit on quotes: caretaker 403 at/above limit, ok below; manager approves; removing rule restores caretaker; HOST gets 403', async () => {
    // HOST org cannot set WORK_ORDER approval rule
    const hostStepUp = await stepUp(t, hostOwner, hostOwnerPhone);
    await put(hostOwner, '/approval-rules/WORK_ORDER', { minAmount: KES(10_000) }, 403, {
      'X-Step-Up': hostStepUp,
    });

    // Set rule at KES 50,000 on agency
    const up = await stepUp(t, agencyOwner, agencyOwnerPhone);
    const ruleRes = await put(
      agencyOwner,
      '/approval-rules/WORK_ORDER',
      { minAmount: KES(50_000) },
      200,
      { 'X-Step-Up': up },
    );
    expect(ruleRes.body.data.kind).toBe('WORK_ORDER');
    expect(ruleRes.body.data.rule.minAmount).toBe(KES(50_000));
    expect(ruleRes.body.data.peopleWhoCanApprove).toBe(3); // owner + manager + scopedManager

    // Quote at 50,000: caretaker gets 403 WORK_ORDER_APPROVER_REQUIRED, unchanged
    const { woId: wo50 } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(50_000),
    });
    const viewForCaretaker = await get(caretaker, `/work-orders/${wo50}`, 200);
    expect(viewForCaretaker.body.data.needsApprover).toBe(true);

    const err = await post(
      caretaker,
      `/work-orders/${wo50}/approve-quote`,
      { quoteTotal: KES(50_000) },
      403,
    );
    expect(err.body.error.code).toBe('WORK_ORDER_APPROVER_REQUIRED');
    const stillQuoted = await get(manager, `/work-orders/${wo50}`, 200);
    expect(stillQuoted.body.data.status).toBe('QUOTED');
    expect(stillQuoted.body.data.needsApprover).toBe(false);

    // Quote at 49,999: caretaker succeeds
    const { woId: wo49 } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(49_999),
    });
    const ok49 = await post(
      caretaker,
      `/work-orders/${wo49}/approve-quote`,
      { quoteTotal: KES(49_999) },
      200,
    );
    expect(ok49.body.data.status).toBe('APPROVED');

    // Manager approves the 50,000 quote
    const ok50 = await post(
      manager,
      `/work-orders/${wo50}/approve-quote`,
      { quoteTotal: KES(50_000) },
      200,
    );
    expect(ok50.body.data.status).toBe('APPROVED');

    // Removing the rule lets the caretaker approve 50,000 again
    await del(agencyOwner, '/approval-rules/WORK_ORDER', 204, { 'X-Step-Up': up });
    const { woId: woAfter } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(50_000),
    });
    const okAfter = await post(
      caretaker,
      `/work-orders/${woAfter}/approve-quote`,
      { quoteTotal: KES(50_000) },
      200,
    );
    expect(okAfter.body.data.status).toBe('APPROVED');
  });

  it('3. organisation limit on agreed amounts: sending (and create+send) at 50,000 needs work-orders:approve', async () => {
    const up = await stepUp(t, agencyOwner, agencyOwnerPhone);
    await put(agencyOwner, '/approval-rules/WORK_ORDER', { minAmount: KES(50_000) }, 200, {
      'X-Step-Up': up,
    });

    const req = await post(
      caretaker,
      '/maintenance-requests',
      {
        unitId: unitAId,
        category: 'PLUMBING',
        priority: 'HIGH',
        title: 'Agreed amount pump',
        description: 'Replace pump',
      },
      201,
    );

    // Direct create with send: true refused for caretaker
    const createSendErr = await post(
      caretaker,
      `/maintenance-requests/${req.body.data.id}/work-orders`,
      { vendorId, quoteRequired: false, agreedAmount: KES(50_000), send: true, notify: false },
      403,
    );
    expect(createSendErr.body.error.code).toBe('WORK_ORDER_APPROVER_REQUIRED');

    // Draft then send refused for caretaker, succeeds for manager
    const draft = await post(
      caretaker,
      `/maintenance-requests/${req.body.data.id}/work-orders`,
      { vendorId, quoteRequired: false, agreedAmount: KES(50_000), send: false },
      201,
    );
    const sendErr = await post(
      caretaker,
      `/work-orders/${draft.body.data.id}/send`,
      { notify: false },
      403,
    );
    expect(sendErr.body.error.code).toBe('WORK_ORDER_APPROVER_REQUIRED');

    const sendOk = await post(
      manager,
      `/work-orders/${draft.body.data.id}/send`,
      { notify: false },
      200,
    );
    expect(sendOk.body.data.status).toBe('SENT');

    // Clean up rule
    await del(agencyOwner, '/approval-rules/WORK_ORDER', 204, { 'X-Step-Up': up });
  });

  it('4. approvals list & dashboard count: listed for manager, property-scoped, hidden for caretaker, leaves on approve or landlord pending', async () => {
    const up = await stepUp(t, agencyOwner, agencyOwnerPhone);
    await put(agencyOwner, '/approval-rules/WORK_ORDER', { minAmount: KES(50_000) }, 200, {
      'X-Step-Up': up,
    });

    const { woId: woA, reqNumber: reqNumA } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(55_000),
      title: 'Roof leak A',
    });
    const { woId: woB } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propBId,
      unitId: unitBId,
      quoteTotal: KES(65_000),
      title: 'Roof leak B',
    });

    // Manager sees both
    const mgrApprovals = await get(manager, '/approvals', 200);
    const mgrWoIds = (mgrApprovals.body.data as { kind: string; id: string }[])
      .filter((i) => i.kind === 'WORK_ORDER_APPROVE')
      .map((i) => i.id);
    expect(mgrWoIds).toContain(woA);
    expect(mgrWoIds).toContain(woB);

    const itemA = (
      mgrApprovals.body.data as { id: string; link: string; requestedBy: unknown }[]
    ).find((i) => i.id === woA)!;
    expect(itemA.requestedBy).toBeNull();
    expect(itemA.link).toBe(`/app/maintenance?q=${encodeURIComponent(reqNumA)}`);

    // Caretaker sees none
    const ctApprovals = await get(caretaker, '/approvals', 200);
    expect(ctApprovals.body.data).toEqual([]);

    // Property-scoped manager (propA only) sees woA and not woB
    const scopedApprovals = await get(scopedManager, '/approvals', 200);
    const scopedWoIds = (scopedApprovals.body.data as { kind: string; id: string }[])
      .filter((i) => i.kind === 'WORK_ORDER_APPROVE')
      .map((i) => i.id);
    expect(scopedWoIds).toContain(woA);
    expect(scopedWoIds).not.toContain(woB);

    // Dashboard action-item count matches
    const dash = await get(scopedManager, '/reports/dashboard', 200);
    const approvalsAction = (dash.body.data.actions as { kind: string; count: number }[]).find(
      (a) => a.kind === 'APPROVALS_PENDING',
    );
    expect(approvalsAction?.count).toBe(scopedApprovals.body.meta.total);

    // Approving woB removes it from manager's list
    await post(manager, `/work-orders/${woB}/approve-quote`, { quoteTotal: KES(65_000) }, 200);
    const afterApprove = await get(manager, '/approvals', 200);
    expect((afterApprove.body.data as { id: string }[]).map((i) => i.id)).not.toContain(woB);

    // Create agreement on Landlord A with limit 30,000, then manager approves woA -> landlord PENDING -> leaves approvals list
    const agRes = await post(
      agencyOwner,
      '/agreements',
      {
        landlordId: landlordAId,
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        repairApprovalLimit: KES(30_000),
        startDate: '2026-01-01',
      },
      201,
    );
    agreementAId = agRes.body.data.id;

    const toLandlord = await post(
      manager,
      `/work-orders/${woA}/approve-quote`,
      { quoteTotal: KES(55_000) },
      200,
    );
    expect(toLandlord.body.data.landlordApproval.status).toBe('PENDING');

    const afterLandlordReq = await get(manager, '/approvals', 200);
    expect((afterLandlordReq.body.data as { id: string }[]).map((i) => i.id)).not.toContain(woA);

    // Clean up woA and org rule
    await post(
      manager,
      `/work-orders/${woA}/cancel`,
      { reason: 'Test cleanup', notify: false },
      200,
    );
    await del(agencyOwner, '/approval-rules/WORK_ORDER', 204, { 'X-Step-Up': up });
  });

  it('5. landlord approval in the portal (quote): stays QUOTED, no vendor SMS, landlord notified, approves -> APPROVED + vendor SMS + audits + public link hides landlord', async () => {
    const { woId, woToken } = await createRequestAndQuotedWo(manager, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(40_000),
      title: 'Water heater replacement',
    });

    const emailBefore = outbox.filter(
      (m) => m.channel === 'email' && m.to === landlordAEmail,
    ).length;

    // Staff approve -> stays QUOTED, landlordApproval PENDING
    const reqApproval = await post(
      manager,
      `/work-orders/${woId}/approve-quote`,
      { quoteTotal: KES(40_000) },
      200,
    );
    expect(reqApproval.body.data.status).toBe('QUOTED');
    expect(reqApproval.body.data.landlordApproval.status).toBe('PENDING');
    expect(reqApproval.body.data.landlordApproval.amount).toBe(KES(40_000));
    expect(reqApproval.body.data.vendorNotified).toBe(false);

    // Vendor got no approval SMS; landlord got SMS and e-mail
    const newSms = await t.prisma.smsLog.findMany({
      where: { orgId: agencyOrgId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    expect(newSms.some((s) => s.type === 'landlord_repair_approval')).toBe(true);
    expect(
      outbox.filter(
        (m) =>
          m.channel === 'sms' &&
          m.text.includes(reqApproval.body.data.number) &&
          m.text.includes('approved'),
      ),
    ).toHaveLength(0);
    const emailAfter = outbox.filter(
      (m) => m.channel === 'email' && m.to === landlordAEmail,
    ).length;
    expect(emailAfter).toBeGreaterThan(emailBefore);

    // Landlord lists it in portal with no tenant details
    const portalList = await get(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders?status=PENDING`,
      200,
    );
    const item = (portalList.body.data as Record<string, unknown>[]).find((x) => x.id === woId)!;
    expect(item).toBeDefined();
    expect(item.amount).toBe(KES(40_000));
    expect(item.vendor).toEqual({ name: 'Nairobi Plumbers Ltd' });
    expect(JSON.stringify(item)).not.toContain('tenant');

    // Landlord approves
    const approveRes = await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/approve`,
      { note: 'Approved, please proceed' },
      200,
    );
    expect(approveRes.body.data.decision).toBe('APPROVED');
    expect(approveRes.body.data.status).toBe('APPROVED');

    // Work order is APPROVED, approvedAmount 40,000, approvedById = staff who asked
    const woAfter = await get(manager, `/work-orders/${woId}`, 200);
    expect(woAfter.body.data.status).toBe('APPROVED');
    expect(woAfter.body.data.approvedAmount).toBe(KES(40_000));
    expect(woAfter.body.data.approvedById).toBe(manager.userId);

    // Vendor got approval SMS
    expect(
      outbox.some(
        (m) =>
          m.channel === 'sms' &&
          m.text.includes(woAfter.body.data.number) &&
          m.text.includes('approved'),
      ),
    ).toBe(true);

    // Both audit entries exist, landlord's with landlord user as actor
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId: agencyOrgId, entityId: woId },
      orderBy: { createdAt: 'asc' },
    });
    const reqAudit = audits.find((a) => a.action === 'work_order.landlord_requested');
    const appAudit = audits.find((a) => a.action === 'work_order.landlord_approve');
    expect(reqAudit?.actorId).toBe(manager.userId);
    expect(appAudit?.actorId).toBe(landlordAUserId);

    // Second approve gets 409
    const secondErr = await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/approve`,
      {},
      409,
    );
    expect(secondErr.body.error.code).toBe('WORK_ORDER_STATE');

    // Vendor's link shows no LANDLORD update or landlord note
    const pub = await t.http().get(`/api/v1/public/work-orders/${woToken}`).expect(200);
    const updates = pub.body.data.updates as { actor: string; note: string | null }[];
    expect(updates.some((u) => u.actor === 'LANDLORD')).toBe(false);
    expect(updates.some((u) => (u.note ?? '').includes('Approved, please proceed'))).toBe(false);
  });

  it('6. landlord declines: no note -> 422; with note -> DECLINED, still QUOTED, staff notified; staff can ask again or reject', async () => {
    const { woId } = await createRequestAndQuotedWo(manager, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(40_000),
      title: 'Gate motor repair',
    });
    await post(manager, `/work-orders/${woId}/approve-quote`, { quoteTotal: KES(40_000) }, 200);

    // No note -> 422
    await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/decline`,
      { note: '   ' },
      422,
    );

    const notifBefore = await t.prisma.userNotification.count({
      where: { orgId: agencyOrgId, userId: manager.userId, kind: 'MAINTENANCE_UPDATE' },
    });

    // With note -> DECLINED, status still QUOTED
    const declined = await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/decline`,
      { note: 'Quote is too high' },
      200,
    );
    expect(declined.body.data.decision).toBe('DECLINED');
    expect(declined.body.data.status).toBe('QUOTED');

    const notifAfter = await t.prisma.userNotification.count({
      where: { orgId: agencyOrgId, userId: manager.userId, kind: 'MAINTENANCE_UPDATE' },
    });
    expect(notifAfter).toBeGreaterThan(notifBefore);

    // Staff can ask again (PENDING again)
    const askAgain = await post(
      manager,
      `/work-orders/${woId}/approve-quote`,
      { quoteTotal: KES(40_000) },
      200,
    );
    expect(askAgain.body.data.landlordApproval.status).toBe('PENDING');

    // Staff can reject the quote, clearing PENDING
    const rejected = await post(
      manager,
      `/work-orders/${woId}/reject-quote`,
      { note: 'Please lower parts cost' },
      200,
    );
    expect(rejected.body.data.status).toBe('SENT');
    expect(rejected.body.data.landlordApproval).toBeNull();
  });

  it('7. quote changes while pending: clears landlord fields, update note says so; landlord approve 409; staff old total 409', async () => {
    const { woId, woToken } = await createRequestAndQuotedWo(manager, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(40_000),
      title: 'Solar inverter',
    });
    await post(manager, `/work-orders/${woId}/approve-quote`, { quoteTotal: KES(40_000) }, 200);

    // Vendor sends new quote (35,000)
    await t
      .http()
      .post(`/api/v1/public/work-orders/${woToken}/quote`)
      .send({
        lines: [{ description: 'Revised inverter quote', quantity: 1, unitAmount: KES(35_000) }],
        note: 'Discounted',
      })
      .expect(200);

    const view = await get(manager, `/work-orders/${woId}`, 200);
    expect(view.body.data.landlordApproval).toBeNull();
    expect(view.body.data.quoteTotal).toBe(KES(35_000));
    const updates = view.body.data.updates as { note: string | null }[];
    expect(
      updates.some((u) => (u.note ?? '').includes('withdrawn because the quote changed')),
    ).toBe(true);

    // Landlord approve now gets 409 and nothing changes
    await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/approve`,
      {},
      409,
    );

    // Staff approve of old total gets 409
    await post(manager, `/work-orders/${woId}/approve-quote`, { quoteTotal: KES(40_000) }, 409);
  });

  it('8. agreed amount needing the landlord: send 409 -> request-landlord-approval -> approve -> edit clears -> send refused -> re-approve -> send ok', async () => {
    const req = await post(
      manager,
      '/maintenance-requests',
      {
        unitId: unitAId,
        category: 'PLUMBING',
        priority: 'HIGH',
        title: 'Tank replacement',
        description: 'Install 5000L tank',
      },
      201,
    );

    const draft = await post(
      manager,
      `/maintenance-requests/${req.body.data.id}/work-orders`,
      { vendorId, quoteRequired: false, agreedAmount: KES(40_000), send: false },
      201,
    );
    const woId = draft.body.data.id as string;

    // Send gets 409 LANDLORD_APPROVAL_REQUIRED
    const sendErr = await post(manager, `/work-orders/${woId}/send`, { notify: false }, 409);
    expect(sendErr.body.error.code).toBe('LANDLORD_APPROVAL_REQUIRED');

    // (review) Creating and sending in one step is refused the same way.
    const oneStepReq = await post(
      manager,
      '/maintenance-requests',
      {
        unitId: unitAId,
        category: 'PLUMBING',
        priority: 'HIGH',
        title: 'Pump replacement',
        description: 'Replace booster pump',
      },
      201,
    );
    const createSendErr = await post(
      manager,
      `/maintenance-requests/${oneStepReq.body.data.id}/work-orders`,
      { vendorId, quoteRequired: false, agreedAmount: KES(40_000), send: true, notify: false },
      409,
    );
    expect(createSendErr.body.error.code).toBe('LANDLORD_APPROVAL_REQUIRED');

    // Request landlord approval -> landlord approves
    const reqRes = await post(manager, `/work-orders/${woId}/request-landlord-approval`, {}, 200);
    expect(reqRes.body.data.landlordApproval.status).toBe('PENDING');

    await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/approve`,
      { note: 'Approved' },
      200,
    );

    // Editing agreedAmount while DRAFT clears the answer, and send is refused again
    const edited = await patch(manager, `/work-orders/${woId}`, { agreedAmount: KES(42_000) }, 200);
    expect(edited.body.data.landlordApproval).toBeNull();

    await post(manager, `/work-orders/${woId}/send`, { notify: false }, 409);

    // Request again, approve again, now send succeeds
    await post(manager, `/work-orders/${woId}/request-landlord-approval`, {}, 200);
    await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woId}/approve`,
      {},
      200,
    );
    const sent = await post(manager, `/work-orders/${woId}/send`, { notify: false }, 200);
    expect(sent.body.data.status).toBe('SENT');
  });

  it('9. staff record the landlord answer: caretaker 403, manager no note 422, manager with note sets landlordRecordedById, tells landlord, approves QUOTED + texts vendor', async () => {
    const { woId, woToken } = await createRequestAndQuotedWo(manager, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(40_000),
      title: 'Emergency roof patch',
    });
    await post(manager, `/work-orders/${woId}/approve-quote`, { quoteTotal: KES(40_000) }, 200);

    // Caretaker -> 403
    await post(
      caretaker,
      `/work-orders/${woId}/landlord-approval`,
      { decision: 'APPROVED', note: 'Phone call' },
      403,
    );

    // Manager without note -> 422
    await post(
      manager,
      `/work-orders/${woId}/landlord-approval`,
      { decision: 'APPROVED', note: '   ' },
      422,
    );

    const emailBefore = outbox.filter(
      (m) => m.channel === 'email' && m.to === landlordAEmail,
    ).length;

    // Manager with note -> APPROVED, landlordRecordedById set, landlord told, vendor texted
    const rec = await post(
      manager,
      `/work-orders/${woId}/landlord-approval`,
      { decision: 'APPROVED', note: 'Approved by phone with A. Kamau, 4 Dec' },
      200,
    );
    expect(rec.body.data.status).toBe('APPROVED');
    expect(rec.body.data.landlordApproval.status).toBe('APPROVED');
    expect(rec.body.data.landlordApproval.recordedBy?.id).toBe(manager.userId);
    expect(rec.body.data.landlordApproval.decidedBy).toBeNull();
    expect(rec.body.data.vendorNotified).toBe(true);

    const emailAfter = outbox.filter(
      (m) => m.channel === 'email' && m.to === landlordAEmail,
    ).length;
    expect(emailAfter).toBeGreaterThan(emailBefore);

    // (review) The vendor's link never shows the landlord's answer, even when staff record it.
    const pub = await t.http().get(`/api/v1/public/work-orders/${woToken}`).expect(200);
    const updates = pub.body.data.updates as { actor: string; note: string | null }[];
    expect(updates.some((u) => (u.note ?? '').includes('A. Kamau'))).toBe(false);
  });

  it('10. owner portal isolation: landlord A cannot list/approve/decline landlord B work order (404); unlinked user 404; existing owner routes unchanged', async () => {
    // Set an agreement with limit on Landlord B
    await post(
      agencyOwner,
      '/agreements',
      {
        landlordId: landlordBId,
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        repairApprovalLimit: KES(20_000),
        startDate: '2026-01-01',
      },
      201,
    );

    const { woId: woB } = await createRequestAndQuotedWo(manager, {
      propertyId: propBId,
      unitId: unitBId,
      quoteTotal: KES(35_000),
      title: 'Landlord B repair',
    });
    await post(manager, `/work-orders/${woB}/approve-quote`, { quoteTotal: KES(35_000) }, 200);

    // Landlord A cannot see woB in their list
    const listA = await get(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders?status=PENDING`,
      200,
    );
    expect((listA.body.data as { id: string }[]).map((x) => x.id)).not.toContain(woB);

    // Landlord A cannot approve or decline woB (using own landlordId or landlordBId)
    await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woB}/approve`,
      {},
      404,
    );
    await post(
      landlordAToken,
      `/owner/landlords/${landlordAId}/work-orders/${woB}/decline`,
      { note: 'Nope' },
      404,
    );
    await post(
      landlordAToken,
      `/owner/landlords/${landlordBId}/work-orders/${woB}/approve`,
      {},
      404,
    );

    // Unlinked user gets 404
    await get(unlinkedUserToken, `/owner/landlords/${landlordBId}/work-orders?status=PENDING`, 404);
    await post(
      unlinkedUserToken,
      `/owner/landlords/${landlordBId}/work-orders/${woB}/approve`,
      {},
      404,
    );

    // Existing owner portal routes keep their shapes
    const mine = await get(landlordBToken, '/owner/landlords', 200);
    expect(mine.body.data[0]).toMatchObject({ landlordId: landlordBId, name: 'Bob Otieno' });
    const overview = await get(landlordBToken, `/owner/landlords/${landlordBId}`, 200);
    expect(overview.body.data).toHaveProperty('balances');
    expect(overview.body.data).toHaveProperty('occupancy');
    const rems = await get(landlordBToken, `/owner/landlords/${landlordBId}/remittances`, 200);
    expect(Array.isArray(rems.body.data)).toBe(true);
  });

  it('11. when landlord limit does not apply: landlord org approves as before; ended agreement does not apply', async () => {
    // Non-agency LANDLORD org approves without any landlord approval step
    const { woId: llWo } = await createRequestAndQuotedWo(landlordOrgCaretaker, {
      propertyId: landlordOrgPropId,
      unitId: landlordOrgUnitId,
      vId: landlordOrgVendorId,
      quoteTotal: KES(80_000),
      title: 'Direct org plumbing',
    });
    const llApproved = await post(
      landlordOrgCaretaker,
      `/work-orders/${llWo}/approve-quote`,
      { quoteTotal: KES(80_000) },
      200,
    );
    expect(llApproved.body.data.status).toBe('APPROVED');
    expect(llApproved.body.data.landlordApproval).toBeNull();

    // End Landlord A's agreement in the past (so no applicable agreement today)
    await patch(agencyOwner, `/agreements/${agreementAId}`, { endDate: '2026-01-31' }, 200);

    const { woId: noAgWo } = await createRequestAndQuotedWo(manager, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(40_000),
      title: 'After agreement ended',
    });
    const approved = await post(
      manager,
      `/work-orders/${noAgWo}/approve-quote`,
      { quoteTotal: KES(40_000) },
      200,
    );
    expect(approved.body.data.status).toBe('APPROVED');
    expect(approved.body.data.landlordApproval).toBeNull();

    // Restore Landlord A's agreement for test 12
    await patch(agencyOwner, `/agreements/${agreementAId}`, { endDate: '2028-12-31' }, 200);
  });

  it('12. both limits: rule 20,000 + landlord limit 30,000, quote 40,000 -> caretaker 403 (does not send to landlord), manager sends to landlord', async () => {
    const up = await stepUp(t, agencyOwner, agencyOwnerPhone);
    await put(agencyOwner, '/approval-rules/WORK_ORDER', { minAmount: KES(20_000) }, 200, {
      'X-Step-Up': up,
    });

    const { woId } = await createRequestAndQuotedWo(caretaker, {
      propertyId: propAId,
      unitId: unitAId,
      quoteTotal: KES(40_000),
      title: 'Both limits job',
    });

    // Caretaker gets 403 and does NOT trigger landlord approval
    const ctErr = await post(
      caretaker,
      `/work-orders/${woId}/approve-quote`,
      { quoteTotal: KES(40_000) },
      403,
    );
    expect(ctErr.body.error.code).toBe('WORK_ORDER_APPROVER_REQUIRED');
    const afterCt = await get(manager, `/work-orders/${woId}`, 200);
    expect(afterCt.body.data.landlordApproval).toBeNull();

    // Manager sends it to the landlord
    const mgrRes = await post(
      manager,
      `/work-orders/${woId}/approve-quote`,
      { quoteTotal: KES(40_000) },
      200,
    );
    expect(mgrRes.body.data.status).toBe('QUOTED');
    expect(mgrRes.body.data.landlordApproval.status).toBe('PENDING');

    // (review) Asking the landlord about an agreed amount also needs an approver above the rule.
    const req2 = await post(
      caretaker,
      '/maintenance-requests',
      {
        unitId: unitAId,
        category: 'PLUMBING',
        priority: 'HIGH',
        title: 'Both limits agreed',
        description: 'Agreed amount above both limits',
      },
      201,
    );
    const draft2 = await post(
      caretaker,
      `/maintenance-requests/${req2.body.data.id}/work-orders`,
      { vendorId, quoteRequired: false, agreedAmount: KES(40_000), send: false },
      201,
    );
    const askErr = await post(
      caretaker,
      `/work-orders/${draft2.body.data.id}/request-landlord-approval`,
      {},
      403,
    );
    expect(askErr.body.error.code).toBe('WORK_ORDER_APPROVER_REQUIRED');

    await del(agencyOwner, '/approval-rules/WORK_ORDER', 204, { 'X-Step-Up': up });
  });

  it('13. permissions backfill: adds work-orders:approve to existing MANAGER roles of LANDLORD/AGENCY only, idempotent', async () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    const updateIdx = sql.indexOf('UPDATE "roles"');
    expect(updateIdx).toBeGreaterThan(0);
    const backfillSql = sql.slice(updateIdx);

    // Strip work-orders:approve from agency MANAGER & landlord MANAGER and add a custom role
    const agencyMgr = await t.prisma.role.findFirstOrThrow({
      where: { orgId: agencyOrgId, systemKey: 'MANAGER' },
    });
    const llMgr = await t.prisma.role.findFirstOrThrow({
      where: { orgId: landlordOrgId, systemKey: 'MANAGER' },
    });
    const customRole = await t.prisma.role.create({
      data: {
        orgId: agencyOrgId,
        name: 'Backfill Test Custom',
        permissions: ['maintenance:view', 'maintenance:update'],
      },
    });

    await t.prisma.role.update({
      where: { id: agencyMgr.id },
      data: { permissions: agencyMgr.permissions.filter((p) => p !== 'work-orders:approve') },
    });
    await t.prisma.role.update({
      where: { id: llMgr.id },
      data: { permissions: llMgr.permissions.filter((p) => p !== 'work-orders:approve') },
    });

    // Run backfill once
    await t.prisma.$executeRawUnsafe(backfillSql);

    const [agencyMgrAfter, llMgrAfter, ctAfter, accAfter, customAfter, hostMgrAfter] =
      await Promise.all([
        t.prisma.role.findUniqueOrThrow({ where: { id: agencyMgr.id } }),
        t.prisma.role.findUniqueOrThrow({ where: { id: llMgr.id } }),
        t.prisma.role.findFirstOrThrow({ where: { orgId: agencyOrgId, systemKey: 'CARETAKER' } }),
        t.prisma.role.findFirstOrThrow({ where: { orgId: agencyOrgId, systemKey: 'ACCOUNTANT' } }),
        t.prisma.role.findUniqueOrThrow({ where: { id: customRole.id } }),
        t.prisma.role.findFirstOrThrow({
          where: { organization: { kind: 'HOST' }, systemKey: 'MANAGER' },
        }),
      ]);

    expect(agencyMgrAfter.permissions).toContain('work-orders:approve');
    expect(llMgrAfter.permissions).toContain('work-orders:approve');
    expect(ctAfter.permissions).not.toContain('work-orders:approve');
    expect(accAfter.permissions).not.toContain('work-orders:approve');
    expect(customAfter.permissions).not.toContain('work-orders:approve');
    expect(hostMgrAfter.permissions).not.toContain('work-orders:approve');

    // Run backfill a second time -> changes nothing (0 rows updated)
    const secondCount = await t.prisma.$executeRawUnsafe(backfillSql);
    expect(secondCount).toBe(0);
    const agencyMgrTwice = await t.prisma.role.findUniqueOrThrow({ where: { id: agencyMgr.id } });
    expect(agencyMgrTwice.permissions).toEqual(agencyMgrAfter.permissions);
  });
});
