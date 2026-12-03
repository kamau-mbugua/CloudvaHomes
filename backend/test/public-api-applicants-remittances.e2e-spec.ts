import sharp from 'sharp';
import { emptyContext, runWithContext } from '../src/common/context/request-context.js';
import {
  WEBHOOK_TRANSPORT,
  type SendWebhookRequest,
  type SendWebhookResult,
  type WebhookTransport,
} from '../src/common/http/safe-webhook-request.js';
import { RemittancesService } from '../src/modules/agency/remittances.service.js';
import { periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import {
  DarajaClient,
  type B2cAccepted,
  type B2cRequest,
  type StkQueryResult,
} from '../src/modules/mpesa/daraja.client.js';
import { WebhookOutbox } from '../src/modules/webhooks/webhook-outbox.service.js';
import { verifyWebhookSignature } from '../src/modules/webhooks/webhooks.signing.js';
import { DB, type Db } from '../src/prisma/prisma.module.js';
import {
  addMember,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const JOB_SECRET = 'slice4-webhook-sweep-secret-0123456789abcdef';
const KES = (major: number) => major * 100;

const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n115\n%%EOF\n',
  'utf8',
);

const EXPECTED_APPLICANT_KEYS = [
  'appliedAt',
  'approvedAt',
  'closedAt',
  'convertedAt',
  'createdAt',
  'email',
  'id',
  'moveInDate',
  'name',
  'phone',
  'propertyId',
  'source',
  'status',
  'tenancyId',
  'unitId',
  'updatedAt',
  'vacancyId',
];

const EXPECTED_REMITTANCE_KEYS = [
  'adjustments',
  'approvedAt',
  'collections',
  'commission',
  'createdAt',
  'cutoff',
  'direction',
  'expenses',
  'id',
  'landlordId',
  'method',
  'net',
  'number',
  'paidAt',
  'period',
  'reference',
  'status',
  'updatedAt',
];

const EXPECTED_PUBLIC_OPENAPI_PATHS = [
  '/api/public/v1/applicants',
  '/api/public/v1/applicants/{id}',
  '/api/public/v1/bookings',
  '/api/public/v1/bookings/{id}',
  '/api/public/v1/invoices',
  '/api/public/v1/invoices/{id}',
  '/api/public/v1/maintenance-requests',
  '/api/public/v1/maintenance-requests/{id}',
  '/api/public/v1/payment-channels',
  '/api/public/v1/payments',
  '/api/public/v1/payments/{id}',
  '/api/public/v1/properties',
  '/api/public/v1/properties/{id}',
  '/api/public/v1/remittances',
  '/api/public/v1/remittances/{id}',
  '/api/public/v1/tenancies',
  '/api/public/v1/tenancies/{id}',
  '/api/public/v1/tenants',
  '/api/public/v1/tenants/{id}',
  '/api/public/v1/units',
  '/api/public/v1/units/{id}',
  '/api/public/v1/vacancies',
  '/api/public/v1/vacancies/{id}',
];

class FakeDaraja extends DarajaClient {
  b2cCalls: B2cRequest[] = [];
  b2cError: Error | null = null;
  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'C' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: '' });
  }
  registerC2b() {
    return Promise.resolve();
  }
  override b2c(_t: unknown, r: B2cRequest): Promise<B2cAccepted> {
    if (this.b2cError) return Promise.reject(this.b2cError);
    this.b2cCalls.push(r);
    const n = this.b2cCalls.length;
    return Promise.resolve({ conversationId: `AG_${n}`, originatorConversationId: `OC_${n}` });
  }
}

interface RecordedWebhookCall {
  url: string;
  event: string;
  deliveryId: string;
  signature: string;
  rawBody: string;
  parsedBody: {
    id: string;
    type: string;
    apiVersion: string;
    createdAt: string;
    organizationId: string;
    data: { object: Record<string, unknown> };
  };
}

class RecordingWebhookTransport implements WebhookTransport {
  calls: RecordedWebhookCall[] = [];

  reset() {
    this.calls = [];
  }

  async send(req: SendWebhookRequest): Promise<SendWebhookResult> {
    const rawBody = req.body.toString('utf8');
    this.calls.push({
      url: req.url,
      event: req.event,
      deliveryId: req.deliveryId,
      signature: req.signature,
      rawBody,
      parsedBody: JSON.parse(rawBody),
    });
    return {
      ok: true,
      statusCode: 200,
      error: null,
      responseExcerpt: '{"ok":true}',
      durationMs: 3,
    };
  }
}

function tokenFromApplyLink(link: string): string {
  const m = /\/apply\/([A-Za-z0-9_-]+)$/.exec(link);
  if (!m) throw new Error(`Expected /apply/{token} in link, got: ${link}`);
  return m[1]!;
}

describe('Phase 25, slice 4: applicant and remittance public routes & webhook events (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let realJpeg: Buffer;
  const fakeDaraja = new FakeDaraja();
  const fakeWebhook = new RecordingWebhookTransport();

  beforeAll(async () => {
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    realJpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();

    t = await createTestApp([], (b) =>
      b
        .overrideProvider(DarajaClient)
        .useValue(fakeDaraja)
        .overrideProvider(WEBHOOK_TRANSPORT)
        .useValue(fakeWebhook),
    );
  });

  afterAll(async () => {
    delete process.env.SITE_DOMAIN;
    delete process.env.JOBS_SHARED_SECRET;
    delete process.env.MPESA_CALLBACK_IPS;
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    fakeDaraja.b2cCalls = [];
    fakeDaraja.b2cError = null;
    fakeWebhook.reset();
    await createPlatformAdmin(t.prisma, 'admin@example.invalid');
    admin = await login(t, 'admin@example.invalid');
  });

  async function createOwnerKey(
    owner: Session,
    ownerPhone: string,
    body: { name: string; scopes?: string[] } = { name: 'Integration key' },
  ): Promise<{ id: string; prefix: string; scopes: string[]; secret: string }> {
    const su = await stepUp(t, owner, ownerPhone);
    const res = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', su)
      .send(body)
      .expect(201);
    return res.body.data;
  }

  async function createWebhookEndpoint(
    owner: Session,
    ownerPhone: string,
    body: { url: string; events: string[] },
  ): Promise<{ id: string; url: string; events: string[]; secret: string }> {
    const su = await stepUp(t, owner, ownerPhone);
    const res = await t
      .http()
      .post('/api/v1/webhook-endpoints')
      .set(auth(owner))
      .set('x-step-up', su)
      .send(body)
      .expect(201);
    return res.body.data;
  }

  async function runSweep(now?: Date) {
    const res = await t
      .http()
      .post('/api/v1/internal/jobs/webhook-sweep')
      .set('Authorization', `Bearer ${JOB_SECRET}`)
      .send(now ? { now: now.toISOString() } : {})
      .expect(200);
    return res.body.data;
  }

  async function createPublishedVacancy(
    owner: Session,
    opts: {
      slug: string;
      propCode: string;
      propName: string;
      unitNumber: string;
      landlordId?: string;
    },
  ) {
    const propRes = await t
      .http()
      .post('/api/v1/properties')
      .set(auth(owner))
      .send({
        code: opts.propCode,
        name: opts.propName,
        county: 'Nairobi',
        location: 'Kilimani',
        ...(opts.landlordId ? { landlordId: opts.landlordId } : {}),
      })
      .expect(201);
    const unitRes = await t
      .http()
      .post('/api/v1/units')
      .set(auth(owner))
      .send({ propertyId: propRes.body.data.id, number: opts.unitNumber, rentAmount: KES(40_000) })
      .expect(201);

    await t
      .http()
      .patch('/api/v1/host/site')
      .set(auth(owner))
      .send({
        slug: opts.slug,
        businessName: opts.propName,
        contactPhone: '+254711222333',
        whatsappPhone: '+254711222333',
        published: true,
      })
      .expect(200);

    const vacRes = await t
      .http()
      .post('/api/v1/vacancies')
      .set(auth(owner))
      .send({
        unitId: unitRes.body.data.id,
        title: `2BR at ${opts.propName}`,
        description: 'Bright corner unit.',
        rentAmount: KES(40_000),
        availableFrom: '2026-12-15',
        bedrooms: 2,
        bathrooms: 2,
      })
      .expect(201);

    const uploadRes = await t
      .http()
      .post('/api/v1/uploads')
      .set(auth(owner))
      .field('purpose', 'VACANCY_PHOTO')
      .attach('file', realJpeg, { filename: 'cover.jpg', contentType: 'image/jpeg' })
      .expect(201);

    await t
      .http()
      .put(`/api/v1/vacancies/${vacRes.body.data.id}/photos`)
      .set(auth(owner))
      .send({ uploadIds: [uploadRes.body.data.id] })
      .expect(200);

    const pubRes = await t
      .http()
      .post(`/api/v1/vacancies/${vacRes.body.data.id}/publish`)
      .set(auth(owner))
      .send({})
      .expect(200);

    return {
      slug: opts.slug,
      property: propRes.body.data,
      unit: unitRes.body.data,
      vacancy: pubRes.body.data,
    };
  }

  // ── 1. Scopes ──

  it('1. Scopes: opt-in defaultOn=false per kind, omitted from default keys, 422 on wrong kind, 403 without scope', async () => {
    const { owner: landlordOwner } = await onboardOrg(t, admin, {
      name: 'Landlord Scopes',
      ownerEmail: 's1-landlord@example.invalid',
      ownerPhone: '+254712100001',
      kind: 'LANDLORD',
    });
    const { owner: agencyOwner } = await onboardOrg(t, admin, {
      name: 'Agency Scopes',
      ownerEmail: 's1-agency@example.invalid',
      ownerPhone: '+254712100002',
      kind: 'AGENCY',
    });
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Host Scopes',
      ownerEmail: 's1-host@example.invalid',
      ownerPhone: '+254712100003',
      kind: 'HOST',
    });

    type ScopeItem = { key: string; label: string; access: string; defaultOn: boolean };
    const flatScopes = async (s: Session): Promise<ScopeItem[]> => {
      const res = await t.http().get('/api/v1/api-keys/scopes').set(auth(s)).expect(200);
      return res.body.data.flatMap((g: { permissions: ScopeItem[] }) => g.permissions);
    };

    const landlordScopes = await flatScopes(landlordOwner);
    const agencyScopes = await flatScopes(agencyOwner);
    const hostScopes = await flatScopes(hostOwner);

    expect(landlordScopes.find((p) => p.key === 'applicants:view')).toMatchObject({
      access: 'read',
      defaultOn: false,
    });
    expect(landlordScopes.find((p) => p.key === 'remittances:view')).toBeUndefined();
    expect(landlordScopes.find((p) => p.key === 'properties:view')?.defaultOn).toBe(true);

    expect(agencyScopes.find((p) => p.key === 'applicants:view')).toMatchObject({
      access: 'read',
      defaultOn: false,
    });
    expect(agencyScopes.find((p) => p.key === 'remittances:view')).toMatchObject({
      access: 'read',
      defaultOn: false,
    });

    expect(hostScopes.find((p) => p.key === 'applicants:view')).toBeUndefined();
    expect(hostScopes.find((p) => p.key === 'remittances:view')).toBeUndefined();

    // Keys created without `scopes` get neither opt-in scope
    const defaultLandlordKey = await createOwnerKey(landlordOwner, '+254712100001');
    const defaultAgencyKey = await createOwnerKey(agencyOwner, '+254712100002');
    expect(defaultLandlordKey.scopes).not.toContain('applicants:view');
    expect(defaultAgencyKey.scopes).not.toContain('applicants:view');
    expect(defaultAgencyKey.scopes).not.toContain('remittances:view');

    // Requesting remittances:view for a LANDLORD key -> 422
    const suLandlord = await stepUp(t, landlordOwner, '+254712100001');
    const badLandlordScope = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(landlordOwner))
      .set('x-step-up', suLandlord)
      .send({ name: 'Bad scope', scopes: ['remittances:view'] })
      .expect(422);
    expect(badLandlordScope.body.error.code).toBe('VALIDATION_FAILED');

    // Requesting applicants:view for a HOST key -> 422
    const suHost = await stepUp(t, hostOwner, '+254712100003');
    await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(hostOwner))
      .set('x-step-up', suHost)
      .send({ name: 'Bad host scope', scopes: ['applicants:view'] })
      .expect(422);

    // Default keys (lacking the opt-in scopes) get 403 PERMISSION_DENIED on the routes
    const deniedApp = await t
      .http()
      .get('/api/public/v1/applicants')
      .set(auth(defaultAgencyKey.secret))
      .expect(403);
    expect(deniedApp.body.error.code).toBe('PERMISSION_DENIED');

    const deniedRem = await t
      .http()
      .get('/api/public/v1/remittances')
      .set(auth(defaultAgencyKey.secret))
      .expect(403);
    expect(deniedRem.body.error.code).toBe('PERMISSION_DENIED');
  });

  // ── 2. Applicants ──

  it('2. Applicants: exact 17 keys, zero leakage of application/PII/notes/docs, cursor pagination, filters, and 404 cross-org', async () => {
    const { owner } = await onboardOrg(t, admin, {
      name: 'Applicant Landlord',
      ownerEmail: 's2-owner@example.invalid',
      ownerPhone: '+254712200001',
      kind: 'LANDLORD',
    });
    const { owner: otherOwner } = await onboardOrg(t, admin, {
      name: 'Other Landlord',
      ownerEmail: 's2-other@example.invalid',
      ownerPhone: '+254712200002',
      kind: 'LANDLORD',
    });

    const apiKey = await createOwnerKey(owner, '+254712200001', {
      name: 'CRM sync',
      scopes: ['applicants:view'],
    });

    const fx1 = await createPublishedVacancy(owner, {
      slug: 's2-homes-1',
      propCode: 'S2P1',
      propName: 'Jacaranda Court',
      unitNumber: 'J1',
    });
    const prop2Res = await t
      .http()
      .post('/api/v1/properties')
      .set(auth(owner))
      .send({ code: 'S2P2', name: 'Acacia Place', county: 'Nairobi', location: 'Lavington' })
      .expect(201);
    const unit2Res = await t
      .http()
      .post('/api/v1/units')
      .set(auth(owner))
      .send({ propertyId: prop2Res.body.data.id, number: 'A1', rentAmount: KES(50_000) })
      .expect(201);
    const vac2Res = await t
      .http()
      .post('/api/v1/vacancies')
      .set(auth(owner))
      .send({
        unitId: unit2Res.body.data.id,
        title: '3BR at Acacia',
        description: 'Spacious',
        rentAmount: KES(50_000),
        availableFrom: '2026-12-20',
        bedrooms: 3,
        bathrooms: 2,
      })
      .expect(201);

    // Applicant 1: fills in the FULL application form + ID document + staff note + message
    const app1Create = await t
      .http()
      .post('/api/v1/applicants')
      .set(auth(owner))
      .send({
        vacancyId: fx1.vacancy.id,
        name: 'Wanjiku Ndungu',
        phone: '+254722200101',
        email: 'wanjiku@example.com',
        moveInDate: '2026-12-20',
        source: 'WALK_IN',
        message: 'SECRET_FREE_TEXT_MESSAGE_DO_NOT_LEAK',
      })
      .expect(201);
    const app1Id: string = app1Create.body.data.id;

    // Staff note
    await t
      .http()
      .post(`/api/v1/applicants/${app1Id}/notes`)
      .set(auth(owner))
      .send({ body: 'SECRET_INTERNAL_STAFF_NOTE_DO_NOT_LEAK' })
      .expect(201);

    // Invite & submit full application with ID number, employer, income, current landlord & PDF doc
    const inviteRes = await t
      .http()
      .post(`/api/v1/applicants/${app1Id}/invite`)
      .set(auth(owner))
      .send({})
      .expect(200);
    const applyToken = tokenFromApplyLink(inviteRes.body.data.link);

    await t
      .http()
      .post(`/api/v1/public/applications/${applyToken}/documents`)
      .field('kind', 'ID_DOCUMENT')
      .attach('file', MINIMAL_PDF, { filename: 'secret-id.pdf', contentType: 'application/pdf' })
      .expect(201);

    await t
      .http()
      .post(`/api/v1/public/applications/${applyToken}`)
      .send({
        firstName: 'WanjikuSecretFirst',
        lastName: 'NdunguSecretLast',
        email: 'wanjiku@example.com',
        idNumber: '33445566',
        employer: 'SECRET_EMPLOYER_CORP',
        occupation: 'SECRET_OCCUPATION_ENGINEER',
        incomeRange: 'FROM_100K_TO_250K',
        currentLandlordName: 'SECRET_THIRD_PARTY_LANDLORD',
        currentLandlordPhone: '+254799887766',
        occupants: 3,
        moveInDate: '2026-12-20',
        consent: true,
      })
      .expect(200);

    const afterApp1Checkpoint = new Date(Date.now() + 20);
    await new Promise((r) => setTimeout(r, 30));

    // Applicant 2 (ENQUIRY on vacancy 1) & Applicant 3 (ENQUIRY on vacancy 2, property 2)
    const app2Create = await t
      .http()
      .post('/api/v1/applicants')
      .set(auth(owner))
      .send({
        vacancyId: fx1.vacancy.id,
        name: 'Otieno Ochieng',
        phone: '+254722200102',
        source: 'PHONE',
      })
      .expect(201);
    const app2Id: string = app2Create.body.data.id;

    const app3Create = await t
      .http()
      .post('/api/v1/applicants')
      .set(auth(owner))
      .send({
        vacancyId: vac2Res.body.data.id,
        name: 'Fatuma Omar',
        phone: '+254722200103',
        source: 'WHATSAPP',
      })
      .expect(201);
    const app3Id: string = app3Create.body.data.id;

    // Detail check: exact 17 keys and zero sensitive values anywhere in JSON
    const detail1 = await t
      .http()
      .get(`/api/public/v1/applicants/${app1Id}`)
      .set(auth(apiKey.secret))
      .expect(200);
    expect(Object.keys(detail1.body.data).sort()).toEqual(EXPECTED_APPLICANT_KEYS);
    expect(detail1.body.data.status).toBe('APPLIED');
    expect(detail1.body.data.appliedAt).not.toBeNull();
    expect(detail1.body.data.moveInDate).toBe('2026-12-20');

    const rawDetailJson = JSON.stringify(detail1.body);
    for (const forbiddenSubstring of [
      'SECRET_FREE_TEXT_MESSAGE_DO_NOT_LEAK',
      'SECRET_INTERNAL_STAFF_NOTE_DO_NOT_LEAK',
      '33445566',
      'SECRET_EMPLOYER_CORP',
      'SECRET_OCCUPATION_ENGINEER',
      'FROM_100K_TO_250K',
      'SECRET_THIRD_PARTY_LANDLORD',
      '+254799887766',
      '799887766',
      'secret-id.pdf',
      applyToken,
    ]) {
      expect(rawDetailJson).not.toContain(forbiddenSubstring);
    }
    // The ID hint (the last three digits, "566") on its own, not inside a UUID or the full number.
    expect(rawDetailJson).not.toMatch(/(?<![0-9a-f-])566(?![0-9a-f-])/);

    // Cursor pagination over 3 applicants (limit=2 -> 2 + nextCursor, then 1 + null)
    const page1 = await t
      .http()
      .get('/api/public/v1/applicants?limit=2')
      .set(auth(apiKey.secret))
      .expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(Object.keys(page1.body.data[0]).sort()).toEqual(EXPECTED_APPLICANT_KEYS);
    expect(page1.body.nextCursor).toEqual(expect.any(String));

    const page2 = await t
      .http()
      .get(`/api/public/v1/applicants?limit=2&cursor=${page1.body.nextCursor}`)
      .set(auth(apiKey.secret))
      .expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.nextCursor).toBeNull();
    expect([...page1.body.data, ...page2.body.data].map((a: { id: string }) => a.id)).toEqual([
      app1Id,
      app2Id,
      app3Id,
    ]);

    // Filters: status, propertyId, vacancyId, updatedSince
    const byStatus = await t
      .http()
      .get('/api/public/v1/applicants?status=APPLIED')
      .set(auth(apiKey.secret))
      .expect(200);
    expect(byStatus.body.data.map((a: { id: string }) => a.id)).toEqual([app1Id]);

    const byProperty = await t
      .http()
      .get(`/api/public/v1/applicants?propertyId=${prop2Res.body.data.id}`)
      .set(auth(apiKey.secret))
      .expect(200);
    expect(byProperty.body.data.map((a: { id: string }) => a.id)).toEqual([app3Id]);

    const byVacancy = await t
      .http()
      .get(`/api/public/v1/applicants?vacancyId=${fx1.vacancy.id}`)
      .set(auth(apiKey.secret))
      .expect(200);
    expect(byVacancy.body.data.map((a: { id: string }) => a.id)).toEqual([app1Id, app2Id]);

    const byUpdatedSince = await t
      .http()
      .get(`/api/public/v1/applicants?updatedSince=${afterApp1Checkpoint.toISOString()}`)
      .set(auth(apiKey.secret))
      .expect(200);
    expect(byUpdatedSince.body.data.map((a: { id: string }) => a.id)).toEqual([app2Id, app3Id]);

    // Cross-org applicant -> 404
    const otherVac = await createPublishedVacancy(otherOwner, {
      slug: 's2-other-homes',
      propCode: 'OTH1',
      propName: 'Other Court',
      unitNumber: 'O1',
    });
    const otherApp = await t
      .http()
      .post('/api/v1/applicants')
      .set(auth(otherOwner))
      .send({
        vacancyId: otherVac.vacancy.id,
        name: 'Other Person',
        phone: '+254722299999',
        source: 'WALK_IN',
      })
      .expect(201);

    await t
      .http()
      .get(`/api/public/v1/applicants/${otherApp.body.data.id}`)
      .set(auth(apiKey.secret))
      .expect(404);
  });

  // ── 3. Remittances ──

  it('3. Remittances: exact 18 keys, filters, LANDLORD key blocked (403), and another agency remittance -> 404', async () => {
    const { orgId: agencyOrgId, owner: agencyOwner } = await onboardOrg(t, admin, {
      name: 'Rift Letting Agency',
      ownerEmail: 's3-agency@example.invalid',
      ownerPhone: '+254712300001',
      kind: 'AGENCY',
    });
    const { orgId: agencyBOrgId, owner: agencyBOwner } = await onboardOrg(t, admin, {
      name: 'Coast Letting Agency',
      ownerEmail: 's3-agencyb@example.invalid',
      ownerPhone: '+254712300002',
      kind: 'AGENCY',
    });
    const { owner: landlordOwner } = await onboardOrg(t, admin, {
      name: 'Solo Landlord',
      ownerEmail: 's3-landlord@example.invalid',
      ownerPhone: '+254712300003',
      kind: 'LANDLORD',
    });

    const agencyKey = await createOwnerKey(agencyOwner, '+254712300001', {
      name: 'Agency ERP',
      scopes: ['remittances:view'],
    });
    const landlordKey = await createOwnerKey(landlordOwner, '+254712300003', {
      name: 'Landlord key',
    });

    const ll1 = await t.prisma.landlord.create({
      data: {
        orgId: agencyOrgId,
        code: 'LL001',
        name: 'Grace Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254733100001',
      },
    });
    const ll2 = await t.prisma.landlord.create({
      data: {
        orgId: agencyOrgId,
        code: 'LL002',
        name: 'Peter Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254733100002',
      },
    });

    const rem1 = await t.prisma.remittance.create({
      data: {
        orgId: agencyOrgId,
        number: 'REM-2026-000001',
        landlordId: ll1.id,
        period: '2026-10',
        direction: 'TO_LANDLORD',
        collections: 5_000_000n,
        commission: 500_000n,
        expenses: 100_000n,
        adjustments: 0n,
        net: 4_400_000n,
        cutoff: new Date('2026-10-31T20:59:59.000Z'),
        status: 'PAID',
        draftedById: agencyOwner.body.user.id,
        approvedById: agencyOwner.body.user.id,
        approvedAt: new Date('2026-11-01T08:00:00.000Z'),
        paidById: agencyOwner.body.user.id,
        paidAt: new Date('2026-11-02T00:00:00.000Z'),
        method: 'BANK',
        reference: 'EFT-998877',
        payoutMasked: '•••• 4321',
      },
    });

    const checkpoint = new Date(Date.now() + 20);
    await new Promise((r) => setTimeout(r, 30));

    const rem2 = await t.prisma.remittance.create({
      data: {
        orgId: agencyOrgId,
        number: 'REM-2026-000002',
        landlordId: ll2.id,
        period: '2026-11',
        direction: 'TO_LANDLORD',
        collections: 3_000_000n,
        commission: 300_000n,
        expenses: 0n,
        adjustments: 0n,
        net: 2_700_000n,
        cutoff: new Date('2026-11-30T20:59:59.000Z'),
        status: 'CANCELLED',
        cancelledReason: 'SECRET_CANCEL_REASON_DO_NOT_LEAK',
      },
    });

    const listRes = await t
      .http()
      .get('/api/public/v1/remittances')
      .set(auth(agencyKey.secret))
      .expect(200);
    expect(listRes.body.data).toHaveLength(2);
    expect(Object.keys(listRes.body.data[0]).sort()).toEqual(EXPECTED_REMITTANCE_KEYS);

    const detailRes = await t
      .http()
      .get(`/api/public/v1/remittances/${rem1.id}`)
      .set(auth(agencyKey.secret))
      .expect(200);
    expect(Object.keys(detailRes.body.data).sort()).toEqual(EXPECTED_REMITTANCE_KEYS);
    expect(detailRes.body.data).toMatchObject({
      id: rem1.id,
      number: 'REM-2026-000001',
      landlordId: ll1.id,
      period: '2026-10',
      direction: 'TO_LANDLORD',
      collections: 5_000_000,
      commission: 500_000,
      expenses: 100_000,
      adjustments: 0,
      net: 4_400_000,
      status: 'PAID',
      paidAt: '2026-11-02',
      method: 'BANK',
      reference: 'EFT-998877',
    });

    // Excluded fields never appear in JSON
    const rawJson = JSON.stringify(listRes.body);
    expect(rawJson).not.toContain('4321');
    expect(rawJson).not.toContain('SECRET_CANCEL_REASON_DO_NOT_LEAK');
    expect(rawJson).not.toContain(agencyOwner.body.user.id);

    // Filters: status, landlordId, period, updatedSince
    const byStatus = await t
      .http()
      .get('/api/public/v1/remittances?status=PAID')
      .set(auth(agencyKey.secret))
      .expect(200);
    expect(byStatus.body.data.map((r: { id: string }) => r.id)).toEqual([rem1.id]);

    const byLandlord = await t
      .http()
      .get(`/api/public/v1/remittances?landlordId=${ll2.id}`)
      .set(auth(agencyKey.secret))
      .expect(200);
    expect(byLandlord.body.data.map((r: { id: string }) => r.id)).toEqual([rem2.id]);

    const byPeriod = await t
      .http()
      .get('/api/public/v1/remittances?period=2026-10')
      .set(auth(agencyKey.secret))
      .expect(200);
    expect(byPeriod.body.data.map((r: { id: string }) => r.id)).toEqual([rem1.id]);

    const byUpdatedSince = await t
      .http()
      .get(`/api/public/v1/remittances?updatedSince=${checkpoint.toISOString()}`)
      .set(auth(agencyKey.secret))
      .expect(200);
    expect(byUpdatedSince.body.data.map((r: { id: string }) => r.id)).toEqual([rem2.id]);

    // LANDLORD key cannot reach /remittances (403 PERMISSION_DENIED, even if scope injected directly)
    const landlordDenied1 = await t
      .http()
      .get('/api/public/v1/remittances')
      .set(auth(landlordKey.secret))
      .expect(403);
    expect(landlordDenied1.body.error.code).toBe('PERMISSION_DENIED');

    await t.prisma.apiKey.update({
      where: { id: landlordKey.id },
      data: { scopes: ['remittances:view'] },
    });
    const landlordDenied2 = await t
      .http()
      .get('/api/public/v1/remittances')
      .set(auth(landlordKey.secret))
      .expect(403);
    expect(landlordDenied2.body.error.code).toBe('PERMISSION_DENIED');

    // Another agency's remittance -> 404
    const otherLl = await t.prisma.landlord.create({
      data: {
        orgId: agencyBOrgId,
        code: 'LLB01',
        name: 'Other Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254733999999',
      },
    });
    const otherRem = await t.prisma.remittance.create({
      data: {
        orgId: agencyBOrgId,
        number: 'REM-2026-000001',
        landlordId: otherLl.id,
        period: '2026-10',
        direction: 'TO_LANDLORD',
        collections: 1_000_000n,
        commission: 100_000n,
        expenses: 0n,
        adjustments: 0n,
        net: 900_000n,
        cutoff: new Date('2026-10-31T20:59:59.000Z'),
        status: 'DRAFT',
      },
    });
    await t
      .http()
      .get(`/api/public/v1/remittances/${otherRem.id}`)
      .set(auth(agencyKey.secret))
      .expect(404);
    expect(agencyBOwner.body.user.id).toBeDefined();
  });

  // ── 4. applicant.created ──

  it('4. applicant.created: emits on staff create & public enquiry, matches GET detail, skips duplicate enquiry & unsubscribed org', async () => {
    const { owner } = await onboardOrg(t, admin, {
      name: 'Enquiry Landlord',
      ownerEmail: 's4-owner@example.invalid',
      ownerPhone: '+254712400001',
      kind: 'LANDLORD',
    });
    const { owner: silentOwner } = await onboardOrg(t, admin, {
      name: 'Silent Landlord',
      ownerEmail: 's4-silent@example.invalid',
      ownerPhone: '+254712400002',
      kind: 'LANDLORD',
    });

    const apiKey = await createOwnerKey(owner, '+254712400001', {
      name: 'Applicants reader',
      scopes: ['applicants:view'],
    });
    const hook = await createWebhookEndpoint(owner, '+254712400001', {
      url: 'https://hooks.example.com/applicants',
      events: ['applicant.created'],
    });

    const fx = await createPublishedVacancy(owner, {
      slug: 's4-kilimani',
      propCode: 'S4K1',
      propName: 'Kilimani Views',
      unitNumber: 'K1',
    });

    // (a) Staff create -> 1 event
    const staffCreated = await t
      .http()
      .post('/api/v1/applicants')
      .set(auth(owner))
      .send({
        vacancyId: fx.vacancy.id,
        name: 'Njeri Kamau',
        phone: '+254722400101',
        email: 'njeri@example.com',
        source: 'WALK_IN',
        message: 'Staff walk-in private note',
      })
      .expect(201);
    const staffAppId: string = staffCreated.body.data.id;

    // (b) Public enquiry -> 1 event
    const publicPhone = '+254722400102';
    await t
      .http()
      .post(`/api/v1/public/sites/${fx.slug}/rent/${fx.vacancy.id}/verify`)
      .send({ phone: publicPhone })
      .expect(202);
    await t
      .http()
      .post(`/api/v1/public/sites/${fx.slug}/rent/${fx.vacancy.id}/enquiries`)
      .send({
        name: 'Hassan Abdi',
        phone: publicPhone,
        code: lastCode(publicPhone),
        moveInDate: '2026-12-22',
        message: 'Public enquiry free text should stay private',
      })
      .expect(200);
    const publicAppRow = await t.prisma.applicant.findFirstOrThrow({
      where: { vacancyId: fx.vacancy.id, phone: publicPhone },
      select: { id: true },
    });
    const publicAppId: string = publicAppRow.id;

    expect(await t.prisma.outboxEvent.count()).toBe(2);

    const sweepNow = new Date();
    await runSweep(sweepNow);
    expect(fakeWebhook.calls).toHaveLength(2);

    const nowSec = Math.floor(sweepNow.getTime() / 1000);
    for (const [idx, expectedId] of [staffAppId, publicAppId].entries()) {
      const call = fakeWebhook.calls[idx]!;
      expect(call.event).toBe('applicant.created');
      expect(
        verifyWebhookSignature({
          secret: hook.secret,
          header: call.signature,
          rawBody: call.rawBody,
          nowSec,
        }),
      ).toBe(true);

      const getDetail = await t
        .http()
        .get(`/api/public/v1/applicants/${expectedId}`)
        .set(auth(apiKey.secret))
        .expect(200);
      expect(call.parsedBody.data.object).toEqual(getDetail.body.data);
      expect(Object.keys(call.parsedBody.data.object).sort()).toEqual(EXPECTED_APPLICANT_KEYS);
    }

    // (c) Second enquiry from the same phone for the same vacancy reuses open applicant -> emits nothing
    fakeWebhook.reset();
    await clearRateLimits(t.prisma);
    await t
      .http()
      .post(`/api/v1/public/sites/${fx.slug}/rent/${fx.vacancy.id}/verify`)
      .send({ phone: publicPhone })
      .expect(202);
    await t
      .http()
      .post(`/api/v1/public/sites/${fx.slug}/rent/${fx.vacancy.id}/enquiries`)
      .send({
        name: 'Hassan Abdi Updated',
        phone: publicPhone,
        code: lastCode(publicPhone),
        message: 'Follow-up message',
      })
      .expect(200);

    expect(await t.prisma.outboxEvent.count()).toBe(2);
    await runSweep();
    expect(fakeWebhook.calls).toHaveLength(0);

    // (d) Organisation with no subscribed endpoint gets zero outbox rows
    const silentFx = await createPublishedVacancy(silentOwner, {
      slug: 's4-silent-site',
      propCode: 'SIL1',
      propName: 'Silent Court',
      unitNumber: 'S1',
    });
    await t
      .http()
      .post('/api/v1/applicants')
      .set(auth(silentOwner))
      .send({
        vacancyId: silentFx.vacancy.id,
        name: 'No Outbox Person',
        phone: '+254722400999',
        source: 'PHONE',
      })
      .expect(201);

    expect(await t.prisma.outboxEvent.count()).toBe(2);
  });

  // ── 5. remittance.paid ──

  it('5. remittance.paid: emits across manual pay, B2C callback (ignoring retry), and UNCERTAIN resolve; skips cancel & failed payout', async () => {
    const today = todayInNairobi();
    const period = periodOf(today);

    const { owner } = await onboardOrg(t, admin, {
      name: 'Payout Agency',
      ownerEmail: 's5-owner@example.invalid',
      ownerPhone: '+254712500001',
      kind: 'AGENCY',
    });
    const manager = await addMember(t, owner, {
      email: 's5-mgr@example.invalid',
      phone: '+254712500002',
      role: 'MANAGER',
    });
    // Grant manager remittances:approve & remittances:create so owner and manager can split maker-checker
    const customRole = await t
      .http()
      .post('/api/v1/roles')
      .set(auth(owner))
      .send({
        name: 'Remittance Approver',
        permissions: [
          'landlords:view',
          'remittances:view',
          'remittances:create',
          'remittances:approve',
        ],
      })
      .expect(201);
    const suRole = await stepUp(t, owner, '+254712500001');
    await t
      .http()
      .patch(`/api/v1/users/${manager.userId}`)
      .set(auth(owner))
      .set('x-step-up', suRole)
      .send({ roleId: customRole.body.data.id })
      .expect(200);

    const apiKey = await createOwnerKey(owner, '+254712500001', {
      name: 'Agency Remittances Reader',
      scopes: ['remittances:view'],
    });
    const hook = await createWebhookEndpoint(owner, '+254712500001', {
      url: 'https://hooks.example.com/remittances',
      events: ['remittance.paid'],
    });

    // Configure B2C payout account
    const suB2c = await stepUp(t, owner, '+254712500001');
    const b2cRes = await t
      .http()
      .put('/api/v1/payout-accounts/b2c')
      .set(auth(owner))
      .set('x-step-up', suB2c)
      .send({
        name: 'Agency B2C',
        shortcode: '600900',
        environment: 'SANDBOX',
        initiatorName: 'apiop',
        consumerKey: 'b2c-consumer-key',
        consumerSecret: 'b2c-consumer-secret',
        securityCredential: 'c2VjdXJpdHktY3JlZGVudGlhbC1zYW1wbGU=',
      })
      .expect(200);
    const resultCallbackPath = new URL(b2cRes.body.data.callbackUrls.result).pathname;

    async function draftAndApproveForNewLandlord(name: string, phone: string, amountKes: number) {
      await clearRateLimits(t.prisma);
      const suPayout = await stepUp(t, owner, '+254712500001');
      const llRes = await t
        .http()
        .post('/api/v1/landlords')
        .set(auth(owner))
        .send({ name, kind: 'INDIVIDUAL', phone })
        .expect(201);
      const llId: string = llRes.body.data.id;

      await t
        .http()
        .put(`/api/v1/landlords/${llId}/payout`)
        .set(auth(owner))
        .set('x-step-up', suPayout)
        .send({ method: 'MPESA', phone })
        .expect(200);

      await t
        .http()
        .post(`/api/v1/landlords/${llId}/ledger/adjustments`)
        .set(auth(owner))
        .set('x-step-up', suPayout)
        .send({ bucket: 'PAYABLE', amount: KES(amountKes), memo: 'Opening rent balance' })
        .expect(201);

      const draftRes = await t
        .http()
        .post('/api/v1/remittances')
        .set(auth(owner))
        .send({ landlordId: llId, period })
        .expect(201);
      const remId: string = draftRes.body.data.id;

      const suApprove = await stepUp(t, manager, '+254712500002');
      await t
        .http()
        .post(`/api/v1/remittances/${remId}/approve`)
        .set(auth(manager))
        .set('x-step-up', suApprove)
        .send({})
        .expect(200);

      return { llId, remId };
    }

    // (a) Manual payment -> emits 1 event matching GET detail
    const { remId: manualRemId } = await draftAndApproveForNewLandlord(
      'Manual Landlord',
      '0700111001',
      15_000,
    );
    const suPay = await stepUp(t, owner, '+254712500001');
    await t
      .http()
      .post(`/api/v1/remittances/${manualRemId}/pay`)
      .set(auth(owner))
      .set('x-step-up', suPay)
      .send({ method: 'BANK', reference: 'BNK-MAN-001', paidAt: today })
      .expect(200);

    // (b) M-Pesa B2C payout confirmed by Daraja callback -> emits 1 event; retried callback emits nothing more
    const { remId: b2cRemId } = await draftAndApproveForNewLandlord(
      'B2C Landlord',
      '0700111002',
      18_000,
    );
    const suSend1 = await stepUp(t, owner, '+254712500001');
    await t
      .http()
      .post(`/api/v1/remittances/${b2cRemId}/send`)
      .set(auth(owner))
      .set('x-step-up', suSend1)
      .set('Idempotency-Key', 'b2c-send-1')
      .send({})
      .expect(200);

    const b2cSuccessPayload = {
      Result: {
        ResultType: 0,
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        OriginatorConversationID: 'OC_1',
        ConversationID: 'AG_1',
        TransactionID: 'RCP1SUCCESS',
        ResultParameters: {
          ResultParameter: [
            { Key: 'TransactionAmount', Value: 18_000 },
            { Key: 'TransactionReceipt', Value: 'RCP1SUCCESS' },
          ],
        },
      },
    };
    await t.http().post(resultCallbackPath).send(b2cSuccessPayload).expect(200);
    // Retried identical callback -> emits nothing more!
    await t.http().post(resultCallbackPath).send(b2cSuccessPayload).expect(200);

    // (c) UNCERTAIN M-Pesa payout resolved manually (`resolve` -> `succeed`) -> emits 1 event
    const { remId: resolveRemId } = await draftAndApproveForNewLandlord(
      'Uncertain Landlord',
      '0700111003',
      12_000,
    );
    fakeDaraja.b2cError = new TypeError('fetch failed');
    const suSend2 = await stepUp(t, owner, '+254712500001');
    const uncertainSend = await t
      .http()
      .post(`/api/v1/remittances/${resolveRemId}/send`)
      .set(auth(owner))
      .set('x-step-up', suSend2)
      .set('Idempotency-Key', 'b2c-send-uncertain')
      .send({})
      .expect(200);
    expect(uncertainSend.body.data.payout.state).toBe('UNCERTAIN');
    fakeDaraja.b2cError = null;

    const suResolve = await stepUp(t, owner, '+254712500001');
    await t
      .http()
      .post(`/api/v1/remittances/${resolveRemId}/payout/resolve`)
      .set(auth(owner))
      .set('x-step-up', suResolve)
      .send({ outcome: 'PAID', receipt: 'rcp2resolved', note: 'Verified on M-Pesa statement' })
      .expect(200);

    // (d) Negative cases: cancelled remittance and failed B2C payout emit NOTHING
    const { remId: cancelledRemId } = await draftAndApproveForNewLandlord(
      'Cancelled Landlord',
      '0700111004',
      10_000,
    );
    await t
      .http()
      .post(`/api/v1/remittances/${cancelledRemId}/cancel`)
      .set(auth(owner))
      .send({ reason: 'Wrong landlord' })
      .expect(200);

    const { remId: failedB2cRemId } = await draftAndApproveForNewLandlord(
      'Failed Payout Landlord',
      '0700111005',
      14_000,
    );
    const suSend3 = await stepUp(t, owner, '+254712500001');
    await t
      .http()
      .post(`/api/v1/remittances/${failedB2cRemId}/send`)
      .set(auth(owner))
      .set('x-step-up', suSend3)
      .set('Idempotency-Key', 'b2c-send-fail')
      .send({})
      .expect(200);
    await t
      .http()
      .post(resultCallbackPath)
      .send({
        Result: {
          ResultType: 0,
          ResultCode: 1,
          ResultDesc: 'Insufficient balance',
          OriginatorConversationID: 'OC_2',
          ConversationID: 'AG_2',
          TransactionID: '',
        },
      })
      .expect(200);
    // The failure callback really ran: the payout failed and the remittance went back to APPROVED.
    expect(
      await t.prisma.payout.findFirstOrThrow({
        where: { remittanceId: failedB2cRemId },
        select: { state: true },
      }),
    ).toEqual({ state: 'FAILED' });
    expect(
      await t.prisma.remittance.findUniqueOrThrow({
        where: { id: failedB2cRemId },
        select: { status: true },
      }),
    ).toEqual({ status: 'APPROVED' });
    expect(
      await t.prisma.remittance.findUniqueOrThrow({
        where: { id: cancelledRemId },
        select: { status: true },
      }),
    ).toEqual({ status: 'CANCELLED' });

    // Exactly 3 outbox events total: manual, B2C callback, and manual resolve
    expect(await t.prisma.outboxEvent.count()).toBe(3);

    const sweepNow = new Date();
    await runSweep(sweepNow);
    expect(fakeWebhook.calls).toHaveLength(3);

    const expectedCases = [
      { remId: manualRemId, method: 'BANK', reference: 'BNK-MAN-001' },
      { remId: b2cRemId, method: 'MPESA', reference: 'RCP1SUCCESS' },
      { remId: resolveRemId, method: 'MPESA', reference: 'RCP2RESOLVED' },
    ];
    const nowSec = Math.floor(sweepNow.getTime() / 1000);

    for (const [idx, exp] of expectedCases.entries()) {
      const call = fakeWebhook.calls[idx]!;
      expect(call.event).toBe('remittance.paid');
      expect(
        verifyWebhookSignature({
          secret: hook.secret,
          header: call.signature,
          rawBody: call.rawBody,
          nowSec,
        }),
      ).toBe(true);
      expect(call.parsedBody.data.object).toMatchObject({
        id: exp.remId,
        status: 'PAID',
        method: exp.method,
        reference: exp.reference,
      });

      const getDetail = await t
        .http()
        .get(`/api/public/v1/remittances/${exp.remId}`)
        .set(auth(apiKey.secret))
        .expect(200);
      expect(call.parsedBody.data.object).toEqual(getDetail.body.data);
      expect(Object.keys(call.parsedBody.data.object).sort()).toEqual(EXPECTED_REMITTANCE_KEYS);
    }
  });

  // ── 6. Rollback ──

  it('6. Rollback: throwing after real markPaid or applicant emit inside the same transaction leaves zero outbox or delivery rows', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Rollback Agency',
      ownerEmail: 's6-owner@example.invalid',
      ownerPhone: '+254712600001',
      kind: 'AGENCY',
    });

    await createWebhookEndpoint(owner, '+254712600001', {
      url: 'https://hooks.example.com/rollback-slice4',
      events: ['applicant.created', 'remittance.paid'],
    });

    const db = t.app.get<Db>(DB);
    const remittances = t.app.get(RemittancesService);
    const outbox = t.app.get(WebhookOutbox);

    // 6a: Real markPaid runs and writes OutboxEvent + WebhookDelivery in tx, then tx throws -> rolled back
    const ll = await t.prisma.landlord.create({
      data: {
        orgId,
        code: 'LLR01',
        name: 'Rollback Landlord',
        kind: 'INDIVIDUAL',
        phone: '+254733600001',
      },
    });
    const rem = await t.prisma.remittance.create({
      data: {
        orgId,
        number: 'REM-2026-000099',
        landlordId: ll.id,
        period: '2026-11',
        direction: 'TO_LANDLORD',
        collections: 2_000_000n,
        commission: 200_000n,
        expenses: 0n,
        adjustments: 0n,
        net: 1_800_000n,
        cutoff: new Date('2026-11-30T20:59:59.000Z'),
        status: 'APPROVED',
      },
    });

    let sawRemittanceOutboxInTx = false;
    await expect(
      runWithContext(emptyContext({ orgId }), () =>
        db.$transaction(async (tx) => {
          await remittances.markPaid(tx, rem, 'APPROVED', {
            method: 'BANK',
            reference: 'RB-REF-1',
            paidAt: '2026-12-01',
            userId: owner.body.user.id,
            masked: null,
          });
          // Prove the real emit ran and wrote the outbox & delivery rows inside tx before throwing!
          expect(await tx.outboxEvent.count({ where: { orgId } })).toBe(1);
          expect(await tx.webhookDelivery.count({ where: { orgId } })).toBe(1);
          sawRemittanceOutboxInTx = true;
          throw new Error('Force rollback after real markPaid emit');
        }),
      ),
    ).rejects.toThrow('Force rollback after real markPaid emit');

    expect(sawRemittanceOutboxInTx).toBe(true);
    expect(await t.prisma.outboxEvent.count()).toBe(0);
    expect(await t.prisma.webhookDelivery.count()).toBe(0);

    // 6b: Real applicant create + real outbox.emit inside createApplicant's transaction, then throw -> rolled back
    const fx = await createPublishedVacancy(owner, {
      slug: 's6-rollback-site',
      propCode: 'S6RB',
      propName: 'Rollback Court',
      unitNumber: 'R1',
      landlordId: ll.id,
    });

    const realEmit = outbox.emit.bind(outbox);
    let sawApplicantOutboxInTx = false;
    outbox.emit = async (tx, input) => {
      await realEmit(tx, input);
      if (input.type === 'applicant.created') {
        expect(await tx.outboxEvent.count({ where: { orgId } })).toBe(1);
        expect(await tx.webhookDelivery.count({ where: { orgId } })).toBe(1);
        sawApplicantOutboxInTx = true;
        throw new Error('Force rollback after real applicant.created emit');
      }
    };
    try {
      const failedRes = await t.http().post('/api/v1/applicants').set(auth(owner)).send({
        vacancyId: fx.vacancy.id,
        name: 'Rolled Back Applicant',
        phone: '+254722600999',
        source: 'WALK_IN',
      });
      expect(failedRes.status).toBe(500);
    } finally {
      outbox.emit = realEmit;
    }

    expect(sawApplicantOutboxInTx).toBe(true);
    expect(await t.prisma.applicant.count({ where: { orgId } })).toBe(0);
    expect(await t.prisma.outboxEvent.count()).toBe(0);
    expect(await t.prisma.webhookDelivery.count()).toBe(0);
  });

  // ── 7. Docs and lists ──

  it('7. Docs and lists: OpenAPI paths & Webhooks description, plus ordered GET /webhook-endpoints/events per kind', async () => {
    const openApiRes = await t.http().get('/api/public/v1/openapi.json').expect(200);
    expect(Object.keys(openApiRes.body.paths).sort()).toEqual(EXPECTED_PUBLIC_OPENAPI_PATHS);
    expect(openApiRes.body.info.description).toContain('applicant.created');
    expect(openApiRes.body.info.description).toContain('remittance.paid');
    expect(openApiRes.body.info.description).toContain('applicants');
    expect(openApiRes.body.info.description).toContain('remittances');

    for (const newGetPath of [
      '/api/public/v1/applicants',
      '/api/public/v1/applicants/{id}',
      '/api/public/v1/remittances',
      '/api/public/v1/remittances/{id}',
    ]) {
      const op = openApiRes.body.paths[newGetPath].get;
      expect(op).toBeDefined();
      expect(Object.keys(op.responses)).toEqual(
        expect.arrayContaining(['200', '401', '403', '404', '422', '429']),
      );
    }

    const { owner: landlordOwner } = await onboardOrg(t, admin, {
      name: 'Events Landlord',
      ownerEmail: 's7-landlord@example.invalid',
      ownerPhone: '+254712700001',
      kind: 'LANDLORD',
    });
    const { owner: agencyOwner } = await onboardOrg(t, admin, {
      name: 'Events Agency',
      ownerEmail: 's7-agency@example.invalid',
      ownerPhone: '+254712700002',
      kind: 'AGENCY',
    });
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Events Host',
      ownerEmail: 's7-host@example.invalid',
      ownerPhone: '+254712700003',
      kind: 'HOST',
    });

    const eventsFor = async (s: Session): Promise<string[]> => {
      const res = await t.http().get('/api/v1/webhook-endpoints/events').set(auth(s)).expect(200);
      return res.body.data.map((e: { type: string }) => e.type);
    };

    expect(await eventsFor(landlordOwner)).toEqual([
      'payment.received',
      'invoice.issued',
      'tenancy.started',
      'tenancy.notice',
      'maintenance.created',
      'applicant.created',
    ]);
    expect(await eventsFor(agencyOwner)).toEqual([
      'payment.received',
      'invoice.issued',
      'tenancy.started',
      'tenancy.notice',
      'maintenance.created',
      'applicant.created',
      'remittance.paid',
    ]);
    expect(await eventsFor(hostOwner)).toEqual(['booking.confirmed', 'maintenance.created']);
  });
});
