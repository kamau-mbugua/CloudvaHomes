import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { previousPeriod } from '../src/modules/platform/platform-math.js';
import {
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  PASSWORD,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status)
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};

describe('Platform Admin Suite — Phase 11 (e2e)', () => {
  let t: TestApp;
  let admin: Session;

  const post = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);
  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma, 'admin@hodi.test');
    admin = await login(t, 'admin@hodi.test');
  });

  it('manages operators (salespeople & superadmins), assigns unassigned orgs, and enforces salesperson book scoping', async () => {
    // Create a plan
    const plan = (
      await post(
        admin,
        '/platform/plans',
        { name: 'Standard', pricePerUnit: 25000, minimumMonthly: 100000, isDefault: true },
        201,
      )
    ).data;

    // Admin creates an unassigned org
    const unassignedOrg = await onboardOrg(t, admin, {
      name: 'Unassigned Heights',
      ownerEmail: 'olive1@example.invalid',
      ownerPhone: '+254711000001',
    });

    // Create a salesperson operator
    const spCreated = (
      await post(
        admin,
        '/platform/operators',
        {
          firstName: 'Grace',
          lastName: 'Wanjiku',
          email: 'grace@hodi.test',
          phone: '0722111222',
          role: 'SALESPERSON',
          password: PASSWORD,
        },
        201,
      )
    ).data;
    expect(spCreated.role).toBe('SALESPERSON');
    expect(spCreated.organizationsCount).toBe(0);

    // Salesperson logs in and sees platformRole = SALESPERSON
    const spSession = await login(t, 'grace@hodi.test');
    expect((spSession.body.user as any).platformRole).toBe('SALESPERSON');
    expect((spSession.body.user as any).isPlatformAdmin).toBe(false);

    // Salesperson creates an organisation -> automatically assigned to their book
    const spOrgRes = await post(
      spSession,
      '/platform/organizations',
      {
        name: 'Grace Properties',
        kind: 'LANDLORD',
        phone: '0722333444',
        email: 'office@graceprops.test',
        planId: plan.id,
        owner: {
          firstName: 'Peter',
          lastName: 'Kamau',
          email: 'peter@graceprops.test',
          phone: '0722333445',
        },
      },
      201,
    );
    expect(spOrgRes.data.onboardedById).toBe(spCreated.id);

    // Salesperson only sees their own organisation in GET /platform/organizations
    const spOrgs = await get(spSession, '/platform/organizations');
    expect(spOrgs.data).toHaveLength(1);
    expect(spOrgs.data[0].id).toBe(spOrgRes.data.id);

    // Salesperson gets 404 when trying to view the unassigned organisation
    await get(spSession, `/platform/organizations/${unassignedOrg.orgId}`, 404);

    // Salesperson is forbidden from superadmin-only endpoints
    await get(spSession, '/platform/settings', 403);
    await get(spSession, '/platform/operators', 403);
    await get(spSession, '/platform/reports/salespeople', 403);

    // Admin sees 1 unassigned organisation and assigns it to Grace
    const unassignedList = (await get(admin, '/platform/organizations/unassigned')).data;
    expect(unassignedList).toHaveLength(1);
    expect(unassignedList[0].id).toBe(unassignedOrg.orgId);

    const assignRes = await post(
      admin,
      `/platform/operators/${spCreated.id}/assign-organizations`,
      { organizationIds: [unassignedOrg.orgId] },
    );
    expect(assignRes.data.assigned).toBe(1);

    // Now Grace sees both organisations!
    const spOrgsAfter = await get(spSession, '/platform/organizations');
    expect(spOrgsAfter.data).toHaveLength(2);

    // Admin cannot demote/disable themselves
    await patch(admin, `/platform/operators/${admin.body.user.id}`, { status: 'DISABLED' }, 409);

    // M1: Cannot promote an existing customer account into a platform operator
    await post(
      admin,
      '/platform/operators',
      {
        firstName: 'Olive',
        lastName: 'Owner',
        email: 'olive1@example.invalid',
        role: 'SALESPERSON',
      },
      409,
    );

    // M1 & M3: Operator created without password gets temporary password with mustChangePassword=true,
    // and AuthGuard blocks API calls with 403 PASSWORD_CHANGE_REQUIRED until POST /me/password
    outbox.length = 0;
    const tempOp = (
      await post(
        admin,
        '/platform/operators',
        {
          firstName: 'David',
          lastName: 'Kimani',
          email: 'david.op@hodi.test',
          role: 'SALESPERSON',
        },
        201,
      )
    ).data;
    expect(tempOp.mustChangePassword).toBe(true);
    const opWelcome = outbox.find((m) => m.channel === 'email' && m.to === 'david.op@hodi.test');
    const tempPw = /Temporary password: (\S+)/.exec(opWelcome!.text)![1]!;
    const tempSession = await login(t, 'david.op@hodi.test', tempPw);
    expect((tempSession.body.user as any).mustChangePassword).toBe(true);

    // Blocked on regular endpoints with 403 PASSWORD_CHANGE_REQUIRED
    const blocked = await t
      .http()
      .get('/api/v1/platform/organizations')
      .set(auth(tempSession))
      .expect(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Allowed on GET /me and POST /me/password
    await get(tempSession, '/me', 200);
    await post(
      tempSession,
      '/me/password',
      { currentPassword: tempPw, newPassword: 'David-New-Pass-2026!' },
      204,
    );
    await get(tempSession, '/platform/organizations', 200);
  });

  it("edits an operator's name, email and phone, and rejects details another account uses", async () => {
    const op = (
      await post(
        admin,
        '/platform/operators',
        {
          firstName: 'Grace',
          lastName: 'Wanjiku',
          email: 'grace@hodi.test',
          phone: '0722111222',
          role: 'SALESPERSON',
          password: PASSWORD,
        },
        201,
      )
    ).data;
    const before = await login(t, 'grace@hodi.test');

    const edited = (
      await patch(admin, `/platform/operators/${op.id}`, {
        firstName: ' Grace ',
        lastName: 'Achieng',
        email: 'Grace.Achieng@hodi.test',
        phone: '0733 444 555',
      })
    ).data;
    expect(edited).toMatchObject({
      firstName: 'Grace',
      lastName: 'Achieng',
      email: 'grace.achieng@hodi.test',
      phone: '+254733444555',
      role: 'SALESPERSON',
    });

    // The old sign-in identifier no longer works, the new one does, and old sessions ended.
    await t
      .http()
      .post('/api/v1/auth/login')
      .send({ identifier: 'grace@hodi.test', password: PASSWORD })
      .expect(401);
    await login(t, 'grace.achieng@hodi.test');
    await t
      .http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', before.refreshCookie!)
      .send({})
      .expect(401);

    // Another account's email or phone is refused, and an operator must keep a contact.
    const taken = await patch(
      admin,
      `/platform/operators/${op.id}`,
      { email: 'admin@hodi.test' },
      422,
    );
    expect(taken.error.details[0].field).toBe('email');
    await patch(admin, `/platform/operators/${op.id}`, { email: null, phone: null }, 422);
    await patch(admin, `/platform/operators/${op.id}`, { phone: 'not-a-phone' }, 422);

    // Clearing just the phone is fine while the email stays.
    const noPhone = (await patch(admin, `/platform/operators/${op.id}`, { phone: '' })).data;
    expect(noPhone.phone).toBeNull();
  });

  it("refuses a new organisation's owner details that would pick the wrong account", async () => {
    await post(
      admin,
      '/platform/operators',
      {
        firstName: 'Sam',
        lastName: 'Seller',
        email: 'sam@hodi.test',
        phone: '0722000111',
        role: 'SALESPERSON',
        password: PASSWORD,
      },
      201,
    );
    const sam = await login(t, 'sam@hodi.test');
    const create = (s: Session, owner: { email: string; phone: string }, status: number) =>
      post(
        s,
        '/platform/organizations',
        {
          name: `Org ${owner.email}`,
          kind: 'LANDLORD',
          phone: '0711000000',
          email: `office+${owner.email}`,
          owner: { firstName: 'Olive', lastName: 'Owner', ...owner },
        },
        status,
      );
    const fields = (body: any) => body.error.details.map((d: { field: string }) => d.field);

    // The salesperson's own phone, or the admin's email, would make them the owner.
    expect(fields(await create(sam, { email: 'olive@x.test', phone: '0722000111' }, 422))).toEqual([
      'owner.phone',
    ]);
    expect(
      fields(await create(admin, { email: 'admin@hodi.test', phone: '0733000222' }, 422)),
    ).toEqual(['owner.email']);
    expect(await t.prisma.organization.count()).toBe(0);

    // A customer's existing phone with a different email (or the reverse) is refused too…
    await create(admin, { email: 'olive@x.test', phone: '0733000222' }, 201);
    expect(
      fields(await create(admin, { email: 'other@x.test', phone: '0733000222' }, 422)),
    ).toEqual(['owner.phone']);
    expect(
      fields(await create(admin, { email: 'olive@x.test', phone: '0744000333' }, 422)),
    ).toEqual(['owner.email']);

    // …but the same person's matching details can own a second organisation.
    await create(sam, { email: 'Olive@X.test', phone: '+254733000222' }, 201);
    const olive = await t.prisma.user.findUniqueOrThrow({ where: { email: 'olive@x.test' } });
    expect(await t.prisma.membership.count({ where: { userId: olive.id } })).toBe(2);
    const samUser = await t.prisma.user.findUniqueOrThrow({ where: { email: 'sam@hodi.test' } });
    expect(await t.prisma.membership.count({ where: { userId: samUser.id } })).toBe(0);
  });

  it("lets staff fix an organisation's name, phone, email and KRA PIN", async () => {
    await post(
      admin,
      '/platform/operators',
      {
        firstName: 'Sam',
        lastName: 'Seller',
        email: 'sam@hodi.test',
        phone: '0722000111',
        role: 'SALESPERSON',
        password: PASSWORD,
      },
      201,
    );
    const sam = await login(t, 'sam@hodi.test');
    const create = async (s: Session, name: string) =>
      (
        await post(
          s,
          '/platform/organizations',
          {
            name,
            kind: 'LANDLORD',
            phone: '0711000000',
            email: 'ofice@typo.test',
            owner: {
              firstName: 'Olive',
              lastName: 'Owner',
              email: `${name.toLowerCase()}@x.test`,
              phone: name === 'Mine' ? '0733000222' : '0744000333',
            },
          },
          201,
        )
      ).data.id as string;
    const mine = await create(sam, 'Mine');
    const other = await create(admin, 'Other');

    const fixed = (
      await patch(sam, `/platform/organizations/${mine}/details`, {
        name: ' Mine Homes ',
        phone: '0712 345 678',
        email: 'Office@Mine.test',
        kraPin: 'a123456789z',
      })
    ).data;
    expect(fixed).toMatchObject({
      name: 'Mine Homes',
      phone: '+254712345678',
      email: 'office@mine.test',
      kraPin: 'A123456789Z',
    });
    const audit = await t.prisma.auditLog.findFirstOrThrow({
      where: { action: 'organization.details_update', entityId: mine },
    });
    expect(audit.before).toMatchObject({ name: 'Mine', email: 'ofice@typo.test' });
    expect(audit.after).toMatchObject({ name: 'Mine Homes', email: 'office@mine.test' });

    // Bad values are refused field by field; an empty KRA PIN clears it.
    const field = async (body: object) =>
      (await patch(admin, `/platform/organizations/${mine}/details`, body, 422)).error.details[0]
        .field;
    expect(await field({ phone: '12' })).toBe('phone');
    expect(await field({ email: 'nope' })).toBe('email');
    expect(await field({ name: ' ' })).toBe('name');
    const cleared = (await patch(admin, `/platform/organizations/${mine}/details`, { kraPin: '' }))
      .data;
    expect(cleared.kraPin).toBeNull();

    // A salesperson can't touch an organisation outside their book.
    await patch(sam, `/platform/organizations/${other}/details`, { name: 'Taken over' }, 404);
    expect((await get(admin, `/platform/organizations/${other}`)).data.name).toBe('Other');
  });

  it('requires a 6-digit 2FA code for platform operators when requireAdminTwoFactor is enabled', async () => {
    // Enable Admin 2FA via EMAIL
    const updatedSettings = (
      await put(admin, '/platform/settings', {
        requireAdminTwoFactor: true,
        adminTwoFactorChannel: 'EMAIL',
      })
    ).data;
    expect(updatedSettings.requireAdminTwoFactor).toBe(true);
    expect(updatedSettings.adminTwoFactorChannel).toBe('EMAIL');

    // Now logging in with password returns requiresTwoFactor challenge instead of a session
    const step1 = await t
      .http()
      .post('/api/v1/auth/login')
      .send({ identifier: 'admin@hodi.test', password: PASSWORD })
      .expect(200);
    expect(step1.body.data.requiresTwoFactor).toBe(true);
    expect(step1.body.data.channel).toBe('EMAIL');
    expect(step1.body.data.challengeToken).toBeDefined();

    // Verify 6-digit code at /auth/login/2fa
    const code = lastCode('admin@hodi.test');
    const step2 = await t
      .http()
      .post('/api/v1/auth/login/2fa')
      .send({ challengeToken: step1.body.data.challengeToken, code })
      .expect(200);
    expect(step2.body.data.accessToken).toBeDefined();
    expect(step2.body.data.user.isPlatformAdmin).toBe(true);

    // H1: Platform operators cannot bypass password + 2FA via passwordless /auth/otp/request
    outbox.length = 0;
    await t.http().post('/api/v1/auth/otp/request').send({ phone: 'admin@hodi.test' }).expect(202);
    expect(outbox.filter((m) => m.to === 'admin@hodi.test')).toHaveLength(0);
  });

  it('configures Email SMTP settings, sends owner welcome + platform invoice + test + broadcast emails, and records PlatformEmailLog entries', async () => {
    await post(
      admin,
      '/platform/plans',
      { name: 'Standard', pricePerUnit: 25000, minimumMonthly: 100000, isDefault: true },
      201,
    );
    await put(admin, '/platform/settings', { paybill: '4091234' });

    const { orgId } = await onboardOrg(t, admin, {
      name: 'Kilimani Estates',
      ownerEmail: 'owner@kilimani.test',
      ownerPhone: '+254711222333',
    });

    // Verify owner welcome email includes login details, plan, trial end date, first invoice date, and billing ref
    const welcomeEmail = outbox.find(
      (m): m is Extract<(typeof outbox)[number], { channel: 'email' }> =>
        m.channel === 'email' && m.to === 'owner@kilimani.test',
    );
    expect(welcomeEmail).toBeDefined();
    expect(welcomeEmail!.subject).toContain('Welcome to KodiHQ — Set up Kilimani Estates');
    expect(welcomeEmail!.text).toContain(
      'Sign-in identifier: owner@kilimani.test or +254711222333',
    );
    expect(welcomeEmail!.text).toContain('Plan: Standard');
    expect(welcomeEmail!.text).toContain(
      'Rate: KES 250.00 per let unit / month (monthly minimum KES 1,000.00)',
    );
    expect(welcomeEmail!.text).toContain('Free trial ends:');
    expect(welcomeEmail!.text).toContain('first invoice issued on');
    expect(welcomeEmail!.text).toMatch(
      /Billing account reference: H\d{5} \(M-Pesa Paybill 4091234\)/,
    );

    // Move trial end into the past and run monthly billing -> owner receives platform_invoice email
    await patch(admin, `/platform/organizations/${orgId}`, { trialEndsAt: '2025-01-01' });
    const lastMonth = previousPeriod(todayInNairobi());
    const runRes = await post(admin, '/platform/invoices/run', { period: lastMonth });
    expect(runRes.data.created).toBe(1);

    const invoiceEmail = outbox.find(
      (m): m is Extract<(typeof outbox)[number], { channel: 'email' }> =>
        m.channel === 'email' &&
        m.to === 'owner@kilimani.test' &&
        m.subject.includes(`(${lastMonth})`),
    );
    expect(invoiceEmail).toBeDefined();
    expect(invoiceEmail!.text).toContain(`Billing period: ${lastMonth}`);
    expect(invoiceEmail!.text).toContain('Total billed: KES 1,000.00');
    expect(invoiceEmail!.text).toContain('Balance due: KES 1,000.00');
    expect(invoiceEmail!.text).toMatch(/Pay via M-Pesa Paybill 4091234, Account H\d{5}/);
    expect(invoiceEmail!.attachments?.length).toBe(1);
    expect(invoiceEmail!.attachments![0]!.filename).toMatch(/\.pdf$/);
    expect(invoiceEmail!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');

    // L3: Rejects private/loopback/metadata SMTP hosts (SSRF protection)
    for (const badHost of ['localhost', '127.0.0.1', '169.254.169.254', '10.0.0.5', '[::1]']) {
      await put(admin, '/platform/email/settings', { host: badHost }, 422);
    }

    // L2: Rejects non-https store URLs
    await put(admin, '/platform/settings', { appStoreUrl: 'javascript:alert(1)' }, 422);

    // Save SMTP settings
    const smtp = (
      await put(admin, '/platform/email/settings', {
        host: 'smtp.example.com',
        port: 587,
        username: 'mailer@example.com',
        password: 'super-secret-smtp-pass',
        encryption: 'tls',
        fromEmail: 'noreply@hodi.co.ke',
        fromName: 'Hodi Platform',
        allowlist: '',
      })
    ).data;
    expect(smtp.host).toBe('smtp.example.com');
    expect(smtp.passwordSet).toBe(true);
    expect(smtp.source).toBe('database');

    // Send a test email
    const testRes = await post(admin, '/platform/email/test', { to: 'check@kilimani.test' });
    expect(testRes.data.sent).toBe(true);

    // Send a broadcast to active organisation owners
    const broadcastRes = await post(admin, '/platform/email/broadcast', {
      subject: 'Scheduled Maintenance Tonight',
      body: 'Hodi will undergo 10 minutes of maintenance at midnight EAT.',
    });
    expect(broadcastRes.data.total).toBe(1);
    expect(broadcastRes.data.sent).toBe(1);

    // Verify email logs recorded the invitation, platform_invoice, test, and broadcast emails
    const logs = await get(admin, '/platform/email/logs');
    expect(logs.data.length).toBeGreaterThanOrEqual(4);
    const kinds = logs.data.map((l: any) => l.kind);
    expect(kinds).toContain('invitation');
    expect(kinds).toContain('platform_invoice');
    expect(kinds).toContain('test');
    expect(kinds).toContain('broadcast');

    // List system email templates
    const templates = (await get(admin, '/platform/email/templates')).data;
    expect(templates.length).toBe(26); // 12 + landlord_tenancy_notice + SMS low / empty / failing + 10 guest emails
    const templateKeys = templates.map((tpl: any) => tpl.key);
    expect(templateKeys).toEqual(
      expect.arrayContaining([
        'guest_booking_confirmed',
        'guest_payment_received',
        'guest_checkin_info',
        'landlord_tenancy_notice',
        'tenant_welcome',
        'tenant_added_to_org',
        'tenant_unit_assigned',
        'tenant_invoice',
        'tenant_payment_receipt',
        'tenant_rent_reminder',
      ]),
    );
    const ownerWelcomeTpl = templates.find((tpl: any) => tpl.key === 'owner_welcome');
    expect(ownerWelcomeTpl).toBeDefined();
    expect(ownerWelcomeTpl.customized).toBe(false);
    expect(ownerWelcomeTpl.samplePreview.subject).toContain('Kilimani Crest Estates');

    // Customise the owner_welcome template
    const updatedTpl = (
      await put(admin, '/platform/email/templates/owner_welcome', {
        subject: 'Karibu KodiHQ: {{organizationName}} ({{planName}})',
        body: 'Jambo {{firstName}}, activate {{organizationName}} at {{inviteLink}} (Ref {{billingRef}})',
      })
    ).data;
    expect(updatedTpl.customized).toBe(true);
    expect(updatedTpl.subject).toBe('Karibu KodiHQ: {{organizationName}} ({{planName}})');

    // Send a test of the customised template
    const tplTestRes = await post(admin, '/platform/email/templates/owner_welcome/test', {
      to: 'preview@kilimani.test',
    });
    expect(tplTestRes.data.sent).toBe(true);
    expect(tplTestRes.data.subject).toBe('[Test] Karibu KodiHQ: Kilimani Crest Estates (Standard)');

    // Onboard another organisation and verify it uses the customised owner_welcome template
    await onboardOrg(t, admin, {
      name: 'Lavington Court',
      ownerEmail: 'amina@lavington.test',
      ownerPhone: '+254722888999',
    });
    const customEmail = outbox.find(
      (m): m is Extract<(typeof outbox)[number], { channel: 'email' }> =>
        m.channel === 'email' && m.to === 'amina@lavington.test',
    );
    expect(customEmail).toBeDefined();
    expect(customEmail!.subject).toBe('Karibu KodiHQ: Lavington Court (Standard)');
    expect(customEmail!.text).toMatch(
      /Jambo Olive, activate Lavington Court at http.*\/invite\/.* \(Ref H\d{5}\)/,
    );

    // Reset the template back to system default
    const resetTpl = (
      await put(admin, '/platform/email/templates/owner_welcome', {
        reset: true,
      })
    ).data;
    expect(resetTpl.customized).toBe(false);
    expect(resetTpl.subject).toBe(resetTpl.defaultSubject);
  });

  it('serves all 11 superadmin reports', async () => {
    await post(
      admin,
      '/platform/plans',
      { name: 'Growth', pricePerUnit: 30000, minimumMonthly: 150000, isDefault: true },
      201,
    );
    const { orgId } = await onboardOrg(t, admin, {
      name: 'Westlands Agency',
      ownerEmail: 'west@agency.test',
      ownerPhone: '+254711999888',
      kind: 'AGENCY',
    });

    // Custom price override on the org
    await patch(admin, `/platform/organizations/${orgId}`, {
      priceOverride: 25000,
      minimumOverride: 120000,
    });

    // Record a manual platform payment
    await post(
      admin,
      '/platform/payments',
      {
        orgId,
        amount: 150000,
        method: 'MPESA',
        reference: 'QWE12345TY',
        receivedAt: todayInNairobi(),
      },
      201,
    );

    const collections = (await get(admin, '/platform/reports/collections')).data;
    expect(collections.totals.count).toBe(1);
    expect(collections.totals.amount).toBe(150000);

    const aged = (await get(admin, '/platform/reports/aged-receivables')).data;
    expect(aged.totals).toBeDefined();

    const activity = (await get(admin, '/platform/reports/activity')).data;
    expect(activity.rows.length).toBe(1);
    expect(activity.rows[0].name).toBe('Westlands Agency');

    const subChanges = (await get(admin, '/platform/reports/subscription-changes')).data;
    expect(subChanges.rows.length).toBeGreaterThanOrEqual(2);

    const onboarding = (await get(admin, '/platform/reports/onboarding')).data;
    expect(onboarding.totals.created).toBe(1);
    expect(onboarding.totals.ownerAccepted).toBe(1);
    expect(onboarding.totals.paidHodi).toBe(1);

    const invoices = (await get(admin, '/platform/reports/invoices')).data;
    expect(invoices.totals).toBeDefined();

    const plans = (await get(admin, '/platform/reports/plans')).data;
    expect(plans.rows.length).toBeGreaterThanOrEqual(1);

    const reconciliation = (await get(admin, '/platform/reports/reconciliation')).data;
    expect(reconciliation.totals.unallocatedCount).toBe(1);

    const priceVariance = (await get(admin, '/platform/reports/price-variance')).data;
    expect(priceVariance.totals.customizedCount).toBe(1);

    const salespeople = (await get(admin, '/platform/reports/salespeople')).data;
    expect(salespeople.totals.organizationsTotal).toBe(1);

    const audit = await get(admin, '/platform/reports/audit');
    expect(audit.data.length).toBeGreaterThan(0);
  });

  it('opens a logged email with its secret hidden, and reveals it only with a reason (audited)', async () => {
    const { owner } = await onboardOrg(t, admin, {
      name: 'Makini Homes',
      ownerEmail: 'olive@makini.test',
      ownerPhone: '0700000301',
    });
    expect(owner.token).toBeTruthy();
    await t
      .http()
      .post('/api/v1/auth/password/forgot')
      .send({ identifier: 'olive@makini.test' })
      .expect(202);
    const code = lastCode('olive@makini.test');

    const logs = (await get(admin, '/platform/email/logs?q=olive@makini.test')).data;
    const reset = logs.find((l: any) => l.kind === 'password_reset');
    const invite = logs.find((l: any) => l.kind === 'invitation');
    expect(reset.canOpen).toBe(true);

    // Opening shows the email as sent, with the code blanked out.
    const opened = (await get(admin, `/platform/email/logs/${reset.id}`)).data;
    expect(opened.to).toBe('olive@makini.test');
    expect(opened.text).toContain('password reset code');
    expect(opened.text).not.toContain(code);
    expect(opened.secret).toEqual({ label: 'Code', hidden: true });
    expect(JSON.stringify(opened)).not.toContain(code);

    // The invitation link carries a token: hidden the same way.
    const inv = (await get(admin, `/platform/email/logs/${invite.id}`)).data;
    expect(inv.secret.label).toBe('Invitation link');
    expect(inv.text).not.toMatch(/\/invite\/[A-Za-z0-9_-]{10,}/);

    // Revealing needs a reason.
    await post(admin, `/platform/email/logs/${reset.id}/reveal`, {}, 422);
    await post(admin, `/platform/email/logs/${reset.id}/reveal`, { reason: 'short' }, 422);
    const reason = 'Owner phoned support: the reset email never arrived';
    const revealed = (await post(admin, `/platform/email/logs/${reset.id}/reveal`, { reason }))
      .data;
    expect(revealed.secret).toBe(code);

    // The reveal is audited with who, which email and why, never the code itself.
    const entry = await t.prisma.auditLog.findFirst({
      where: { action: 'platform.email_secret_reveal', entityId: reset.id },
    });
    expect(entry?.actorId).toBe(admin.body.user.id);
    expect(entry?.after).toMatchObject({ reason, to: 'olive@makini.test', kind: 'password_reset' });
    expect(JSON.stringify(entry)).not.toContain(code);

    // Salespeople can neither open nor reveal.
    const sales = await post(
      admin,
      '/platform/operators',
      {
        firstName: 'Sam',
        lastName: 'Sales',
        email: 'sam@hodi.test',
        password: PASSWORD,
        role: 'SALESPERSON',
      },
      201,
    );
    expect(sales.data).toBeTruthy();
    const sam = await login(t, 'sam@hodi.test');
    await get(sam, `/platform/email/logs/${reset.id}`, 403);
    await post(sam, `/platform/email/logs/${reset.id}/reveal`, { reason }, 403);
  });
});
