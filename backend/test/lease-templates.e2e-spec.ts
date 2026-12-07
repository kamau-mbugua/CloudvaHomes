import { inflateSync } from 'node:zlib';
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

/**
 * Phase 17, slice 1 — Lease templates with merge fields (E2E tests 5–9).
 */
describe('Lease templates (e2e, phase 17 slice 1)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let seq = 760000;

  const nextPhone = () => `+2547${String(++seq).padStart(8, '0')}`;

  const get = async (path: string, expected = 200, session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(session)), expected);

  const post = async (path: string, body: object, expected = 201, session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(session)).send(body), expected);

  const patch = async (path: string, body: object, expected = 200, session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(session)).send(body), expected);

  const put = async (path: string, body: object, expected = 200, session = owner) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(session)).send(body), expected);

  async function addUserWithRole(
    rId: string,
    propertyIds: string[] = [],
    orgOwner = owner,
    targetOrgId = orgId,
  ): Promise<Session> {
    const email = `staff.${++seq}@leasetpl.invalid`;
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(orgOwner))
      .send({ firstName: 'Staff', lastName: `User${seq}`, email, roleId: rId })
      .expect(201);
    const session = await acceptInvite(t, email);
    if (propertyIds.length > 0) {
      await t.prisma.membership.updateMany({
        where: { orgId: targetOrgId, userId: res.body.data.userId },
        data: { propertyIds },
      });
    }
    return session;
  }

  async function seedTenancy() {
    const prop = (await post('/properties', { name: 'Kilimani Residences', code: 'KIL' })).data;
    const unit = (
      await post('/units', { propertyId: prop.id, number: 'B4', rentAmount: 3_000_000 })
    ).data;
    const phone = nextPhone();
    const tenant = (
      await post('/tenants', {
        firstName: 'Amina',
        lastName: 'Ochieng',
        phone,
        email: `amina.${seq}@example.invalid`,
      })
    ).data;
    const tenancy = (
      await post('/tenancies', {
        unitId: unit.id,
        tenantId: tenant.id,
        startDate: '2026-01-01',
        rentAmount: 3_000_000,
      })
    ).data;
    await post(`/tenants/${tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const verify = check(
      await t
        .http()
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: lastCode(phone) }),
      200,
    );
    const tenantSession: Session = {
      token: verify.data.accessToken,
      refreshCookie: '',
      body: verify.data,
    };
    return { prop, unit, tenant, tenancy, tenantSession };
  }

  async function fetchPdfText(path: string, session = owner): Promise<string> {
    const res = await t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(session))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return extractPdfContent(res.body as Buffer);
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner, orgId } = await onboardOrg(t, admin, {
      name: 'Kilimani Homes Ltd',
      ownerEmail: 'owner@leasetpl.invalid',
      ownerPhone: '+254700009970',
    }));
  });

  // ── Test 5: CRUD, permissions, audit, and 422 validation (incl. 21st active template) ──

  it('creates, edits, lists, audits, enforces permissions, and rejects invalid payloads and 21st active template (test 5)', async () => {
    const manager = await addUserWithRole(await roleId(t, owner, 'MANAGER'));

    // Built-in starter endpoint works for tenancies:view and carries no leading numbers
    const builtIn = (await get('/lease-templates/built-in', 200, manager)).data;
    expect(builtIn.clauses).toHaveLength(5);
    expect(builtIn.clauses[0]).toMatch(/^RENT & UTILITIES:/);

    // Owner creates and edits a template -> audited
    const created = (
      await post('/lease-templates', {
        name: 'Standard Residential',
        clauses: ['Tenant {{tenant.name}} pays {{rent}} monthly.'],
      })
    ).data;
    expect(created.name).toBe('Standard Residential');
    expect(created.clauseCount).toBe(1);
    expect(created.isDefault).toBe(false);

    const updated = (
      await patch(`/lease-templates/${created.id}`, {
        name: 'Standard Residential v2',
        clauses: [
          'Tenant {{tenant.name}} pays {{rent}} monthly.',
          'Notice period is {{noticeDays}} days.',
        ],
      })
    ).data;
    expect(updated.name).toBe('Standard Residential v2');
    expect(updated.clauseCount).toBe(2);

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, entity: 'lease_template', entityId: created.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual(['lease_template.create', 'lease_template.update']);

    // Manager can list and read, but gets 403 on create, edit, default, archive
    expect((await get('/lease-templates', 200, manager)).data).toHaveLength(1);
    expect((await get(`/lease-templates/${created.id}`, 200, manager)).data.id).toBe(created.id);
    await post('/lease-templates', { name: 'Mgr Attempt', clauses: ['Clause 1'] }, 403, manager);
    await patch(
      `/lease-templates/${created.id}`,
      { name: 'Mgr Edit', clauses: ['Clause 1'] },
      403,
      manager,
    );
    await post(`/lease-templates/${created.id}/default`, {}, 403, manager);
    await post(`/lease-templates/${created.id}/archive`, {}, 403, manager);

    // 422 validations: short name, duplicate name (case-insensitive), 31 clauses, 2001-char clause, unknown field, unclosed {{
    await post('/lease-templates', { name: 'A', clauses: ['Ok'] }, 422);
    await post(
      '/lease-templates',
      { name: 'standard residential v2', clauses: ['Duplicate name'] },
      422,
    );
    await post(
      '/lease-templates',
      {
        name: 'Too Many Clauses',
        clauses: Array.from({ length: 31 }, (_, i) => `Clause ${i + 1}`),
      },
      422,
    );
    await post('/lease-templates', { name: 'Long Clause', clauses: ['x'.repeat(2001)] }, 422);
    const badField = await post(
      '/lease-templates',
      { name: 'Bad Field', clauses: ['Hello {{tenant.pet}}'] },
      422,
    );
    expect(badField.error.details[0]).toMatchObject({
      field: 'clauses[0]',
      message: expect.stringContaining('tenant.pet'),
    });
    await post('/lease-templates', { name: 'Unclosed', clauses: ['Hello {{rent'] }, 422);

    // Fill up to 20 active templates (1 already exists -> add 19 more), then 21st is 422
    for (let i = 2; i <= 20; i++) {
      await post('/lease-templates', { name: `Template ${i}`, clauses: [`Clause for #${i}`] });
    }
    await post('/lease-templates', { name: 'Template 21', clauses: ['Too many'] }, 422);
  });

  // ── Test 6: Default & archive lifecycle ──

  it('keeps at most one default, blocks archiving default (409), blocks editing/defaulting archived (409), and lists archived with ?includeArchived=true (test 6)', async () => {
    const tplA = (await post('/lease-templates', { name: 'Template A', clauses: ['Clause A'] }))
      .data;
    const tplB = (await post('/lease-templates', { name: 'Template B', clauses: ['Clause B'] }))
      .data;

    // Make A default, then make B default -> clears A
    await post(`/lease-templates/${tplA.id}/default`, {}, 200);
    await post(`/lease-templates/${tplB.id}/default`, {}, 200);

    const freshA = (await get(`/lease-templates/${tplA.id}`)).data;
    const freshB = (await get(`/lease-templates/${tplB.id}`)).data;
    expect(freshA.isDefault).toBe(false);
    expect(freshB.isDefault).toBe(true);

    // Archiving default B is 409 TEMPLATE_IS_DEFAULT
    const archDefault = await post(`/lease-templates/${tplB.id}/archive`, {}, 409);
    expect(archDefault.error.code).toBe('TEMPLATE_IS_DEFAULT');

    // Archiving non-default A succeeds
    const archA = (await post(`/lease-templates/${tplA.id}/archive`, {}, 200)).data;
    expect(archA.archivedAt).toBeTruthy();

    // Active list hides A; ?includeArchived=true includes A (Plan review #3)
    const activeList = (await get('/lease-templates')).data as any[];
    expect(activeList.map((x) => x.id)).toEqual([tplB.id]);

    const allList = (await get('/lease-templates?includeArchived=true')).data as any[];
    expect(allList.map((x) => String(x.id)).sort((a, b) => a.localeCompare(b))).toEqual(
      [String(tplA.id), String(tplB.id)].sort((a, b) => a.localeCompare(b)),
    );

    // Editing or making archived A default is 409 TEMPLATE_ARCHIVED
    const editArch = await patch(
      `/lease-templates/${tplA.id}`,
      { name: 'Edited A', clauses: ['New'] },
      409,
    );
    expect(editArch.error.code).toBe('TEMPLATE_ARCHIVED');

    const defArch = await post(`/lease-templates/${tplA.id}/default`, {}, 409);
    expect(defArch.error.code).toBe('TEMPLATE_ARCHIVED');
  });

  // ── Test 7: PDF clauses (built-in, default, tenancy template, tenant portal parity, preview, built-in starter numbering) ──

  it('renders built-in clauses, org default, tenancy template, tenant portal parity, preview, and single numbering on built-in starter (test 7)', async () => {
    const { tenant, tenancy, tenantSession } = await seedTenancy();

    // Set invoice instructions so clause 6 appears on the built-in PDF
    await patch('/organization', { invoiceInstructions: 'SPECIAL NOTE PAYBILL 998877' });

    // 1. No templates -> built-in clauses + clause 6 appear
    const builtInText = await fetchPdfText(`/tenancies/${tenancy.id}/lease/pdf`);
    expect(builtInText).toContain('1. RENT & UTILITIES:');
    expect(builtInText).toContain('6. SPECIAL CONDITIONS: SPECIAL NOTE PAYBILL 998877');

    // 2. Organisation default -> its clauses with merge fields filled appear; built-in & clause 6 do not
    const orgDefaultTpl = (
      await post('/lease-templates', {
        name: 'Org Default Lease',
        clauses: [
          'CUSTOM DEFAULT CLAUSE for {{tenant.name}} at {{rent}} in unit {{unit.number}}.',
          'NOTICE WINDOW is {{noticeDays}} days and ends {{leaseEndDate}}.',
        ],
      })
    ).data;
    await post(`/lease-templates/${orgDefaultTpl.id}/default`, {}, 200);

    const defaultPdfText = await fetchPdfText(`/tenancies/${tenancy.id}/lease/pdf`);
    expect(defaultPdfText).toContain('1. CUSTOM DEFAULT CLAUSE for Amina Ochieng at KES 30,000.00');
    expect(defaultPdfText).toContain('2. NOTICE WINDOW is 30 days and ends no fixed end date.');
    expect(defaultPdfText).not.toContain('RENT & UTILITIES:');
    expect(defaultPdfText).not.toContain('SPECIAL NOTE PAYBILL 998877');

    // 3. Tenancy's own template wins over org default
    const customTpl = (
      await post('/lease-templates', {
        name: 'Penthouse Lease',
        clauses: ['PENTHOUSE COVENANT for {{tenant.name}} ({{tenant.code}}).'],
      })
    ).data;
    await put(`/tenancies/${tenancy.id}/lease-template`, { templateId: customTpl.id });

    const staffPdfText = await fetchPdfText(`/tenancies/${tenancy.id}/lease/pdf`);
    expect(staffPdfText).toContain(`1. PENTHOUSE COVENANT for Amina Ochieng (${tenant.code}).`);
    expect(staffPdfText).not.toContain('CUSTOM DEFAULT CLAUSE');

    // 4. Tenant portal PDF shows the exact same clauses
    const portalPdfText = await fetchPdfText(
      `/tenant/accounts/${tenant.id}/tenancies/${tenancy.id}/lease/pdf`,
      tenantSession,
    );
    expect(portalPdfText).toContain(`1. PENTHOUSE COVENANT for Amina Ochieng (${tenant.code}).`);
    expect(portalPdfText).not.toContain('CUSTOM DEFAULT CLAUSE');

    // 5. ?templateId= previews without changing the tenancy
    const builtInStarter = (await get('/lease-templates/built-in')).data;
    const starterTpl = (
      await post('/lease-templates', {
        name: 'From Built-In Starter',
        clauses: builtInStarter.clauses,
      })
    ).data;
    const previewText = await fetchPdfText(
      `/tenancies/${tenancy.id}/lease/pdf?templateId=${starterTpl.id}`,
    );
    // Plan review #2: rendered once as "1. RENT & UTILITIES", never "1. 1."
    expect(previewText).toContain('1. RENT & UTILITIES:');
    expect(previewText).not.toContain('1. 1.');
    // Tenancy itself is still on customTpl
    expect((await get(`/tenancies/${tenancy.id}`)).data.leaseTemplate).toEqual({
      id: customTpl.id,
      name: 'Penthouse Lease',
    });
  });

  // ── Test 8: Tenancy's template assignment, cross-org/archived 422, Caretaker 403, archived still renders ──

  it('sets/clears tenancy template with audit, rejects archived/other-org (422) and Caretaker (403), and keeps rendering archived template (test 8)', async () => {
    const { prop, tenancy } = await seedTenancy();
    const viewOnlyRole = (
      await post('/roles', {
        name: 'Caretaker (view only)',
        permissions: ['properties:view', 'units:view', 'tenancies:view'],
      })
    ).data;
    const caretaker = await addUserWithRole(viewOnlyRole.id, [prop.id]);

    const tpl = (
      await post('/lease-templates', {
        name: 'Executive Lease',
        clauses: ['EXECUTIVE CLAUSE for {{tenant.name}}.'],
      })
    ).data;

    // Caretaker without tenancies:update gets 403
    await put(`/tenancies/${tenancy.id}/lease-template`, { templateId: tpl.id }, 403, caretaker);

    // Owner sets template -> reflected on GET /tenancies/:id and audited
    const setRes = (await put(`/tenancies/${tenancy.id}/lease-template`, { templateId: tpl.id }))
      .data;
    expect(setRes.leaseTemplate).toEqual({ id: tpl.id, name: 'Executive Lease' });
    expect((await get(`/tenancies/${tenancy.id}`)).data.leaseTemplate).toEqual({
      id: tpl.id,
      name: 'Executive Lease',
    });

    // Archive tpl -> tenancy still renders it!
    await post(`/lease-templates/${tpl.id}/archive`, {}, 200);
    const archivedPdfText = await fetchPdfText(`/tenancies/${tenancy.id}/lease/pdf`);
    expect(archivedPdfText).toContain('1. EXECUTIVE CLAUSE for Amina Ochieng.');

    // Clear back to default (null) -> audited
    const cleared = (await put(`/tenancies/${tenancy.id}/lease-template`, { templateId: null }))
      .data;
    expect(cleared.leaseTemplate).toBeNull();

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'tenancy.lease_template', entityId: tenancy.id },
    });
    expect(audits).toHaveLength(2);

    // Choosing archived template is 422 on templateId
    const archChoice = await put(
      `/tenancies/${tenancy.id}/lease-template`,
      { templateId: tpl.id },
      422,
    );
    expect(archChoice.error.details[0]?.field).toBe('templateId');

    // Choosing another organisation's template is 422 on templateId
    const org2 = await onboardOrg(t, admin, {
      name: 'Other Org Ltd',
      ownerEmail: 'owner@otherorg.invalid',
      ownerPhone: '+254700009972',
    });
    const otherTpl = (
      await post(
        '/lease-templates',
        { name: 'Other Org Lease', clauses: ['Other org clause.'] },
        201,
        org2.owner,
      )
    ).data;
    const crossOrg = await put(
      `/tenancies/${tenancy.id}/lease-template`,
      { templateId: otherTpl.id },
      422,
    );
    expect(crossOrg.error.details[0]?.field).toBe('templateId');
  });

  // ── Test 9: Host organisations cannot use lease template routes ──

  it('refuses host organisations on lease template routes with 409 HOST_ORG_NO_TENANCIES (test 9)', async () => {
    const hostOrg = await onboardOrg(t, admin, {
      name: 'Coastal Stays Host',
      kind: 'HOST',
      ownerEmail: 'host@coastalstays.invalid',
      ownerPhone: '+254700009975',
    });

    const listRes = await get('/lease-templates', 409, hostOrg.owner);
    expect(listRes.error.code).toBe('HOST_ORG_NO_TENANCIES');

    const builtInRes = await get('/lease-templates/built-in', 409, hostOrg.owner);
    expect(builtInRes.error.code).toBe('HOST_ORG_NO_TENANCIES');

    const createRes = await post(
      '/lease-templates',
      { name: 'Host Attempt', clauses: ['Nope'] },
      409,
      hostOrg.owner,
    );
    expect(createRes.error.code).toBe('HOST_ORG_NO_TENANCIES');
  });
});
