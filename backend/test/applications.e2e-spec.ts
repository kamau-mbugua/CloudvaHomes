import sharp from 'sharp';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  followShortLink,
  login,
  onboardOrg,
  resetDb,
  roleId,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;
const JOB_SECRET = 'applicant-purge-test-secret-0123456789abcdef';

// Minimal valid 1-page PDF header/body that passes magic-byte sniffing (%PDF-).
const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n115\n%%EOF\n',
  'utf8',
);

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

function smsMessagesTo(phone: string): string[] {
  return outbox.filter((m) => m.channel === 'sms' && m.to === phone).map((m) => m.text);
}

function tokenFromApplyLink(link: string): string {
  const m = /\/apply\/([A-Za-z0-9_-]+)$/.exec(link);
  if (!m) throw new Error(`Expected /apply/{token} in link, got: ${link}`);
  return m[1]!;
}

describe('Phase 15 Slice 3 — Applications, approval, Make tenant and applicant purge (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let realJpeg: Buffer;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);
  const del = async (s: Session, path: string, status = 204) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  const inviteMember = async (
    role: 'MANAGER' | 'ACCOUNTANT' | 'CARETAKER',
    p: { email: string; phone: string; propertyIds?: string[] },
  ): Promise<Session> => {
    const rId = await roleId(t, owner, role);
    await post(
      owner,
      '/users/invitations',
      {
        firstName: 'Staff',
        lastName: 'Member',
        email: p.email,
        phone: p.phone,
        roleId: rId,
        ...(p.propertyIds ? { propertyIds: p.propertyIds } : {}),
      },
      201,
    );
    return acceptInvite(t, p.email);
  };

  const runPurge = async (now: Date, status = 200) =>
    check(
      await t
        .http()
        .post('/api/v1/internal/jobs/applicant-purge')
        .set('Authorization', `Bearer ${JOB_SECRET}`)
        .send({ now: now.toISOString() }),
      status,
    );

  beforeAll(async () => {
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    realJpeg = await sharp({
      create: { width: 1000, height: 700, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();
    t = await createTestApp();
  });

  afterAll(async () => {
    delete process.env.SITE_DOMAIN;
    delete process.env.JOBS_SHARED_SECRET;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner } = await onboardOrg(t, admin, {
      name: 'Baraka Properties',
      kind: 'LANDLORD',
      ownerEmail: 'baraka-owner@example.invalid',
      ownerPhone: '+254700000701',
    }));
  });

  async function setUpPublishedVacancy(opts?: {
    slug?: string;
    propCode?: string;
    propName?: string;
    unitNumber?: string;
    rent?: number;
  }) {
    const slug = opts?.slug ?? 'baraka-homes';
    const prop = (
      await post(
        owner,
        '/properties',
        {
          code: opts?.propCode ?? 'BRK1',
          name: opts?.propName ?? 'Baraka Court',
          county: 'Nairobi',
          location: 'Kilimani',
        },
        201,
      )
    ).data;
    const unit = (
      await post(
        owner,
        '/units',
        {
          propertyId: prop.id,
          number: opts?.unitNumber ?? 'B1',
          floor: 1,
          rentAmount: opts?.rent ?? KES(40_000),
        },
        201,
      )
    ).data;

    await patch(owner, '/host/site', {
      slug,
      businessName: 'Baraka Properties',
      contactPhone: '+254711333444',
      whatsappPhone: '+254711333444',
      published: true,
    });

    const vacancy = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: unit.id,
          title: 'Spacious 2 bedroom in Kilimani',
          description: 'Quiet compound with borehole water.',
          rentAmount: opts?.rent ?? KES(40_000),
          availableFrom: '2026-12-10',
          bedrooms: 2,
          bathrooms: 2,
        },
        201,
      )
    ).data;

    const uploadRes = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(owner))
        .field('purpose', 'VACANCY_PHOTO')
        .attach('file', realJpeg, { filename: 'cover.jpg', contentType: 'image/jpeg' }),
      201,
    );
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [uploadRes.data.id] });
    const published = (await post(owner, `/vacancies/${vacancy.id}/publish`, {})).data;

    return { slug, prop, unit, vacancy: published };
  }

  async function createInvitedApplicant(
    vacancyId: string,
    opts?: { name?: string; phone?: string; email?: string },
  ) {
    const applicant = (
      await post(
        owner,
        '/applicants',
        {
          vacancyId,
          name: opts?.name ?? 'Faith Njeri',
          phone: opts?.phone ?? '+254722300001',
          ...(opts?.email ? { email: opts.email } : {}),
          source: 'WALK_IN',
          message: 'Looking for a quiet 2BR close to work',
        },
        201,
      )
    ).data;
    const invite = (await post(owner, `/applicants/${applicant.id}/invite`, {})).data as {
      link: string;
      shortLink: string;
      expiresAt: string;
    };
    return {
      applicant,
      invite,
      token: tokenFromApplyLink(invite.link),
    };
  }

  async function uploadPublicDoc(
    token: string,
    kind: string,
    buf: Buffer,
    filename: string,
    contentType: string,
    expectedStatus = 201,
  ) {
    return check(
      await t
        .http()
        .post(`/api/v1/public/applications/${token}/documents`)
        .field('kind', kind)
        .attach('file', buf, { filename, contentType }),
      expectedStatus,
    );
  }

  it('1. invites an ENQUIRY applicant by SMS short link, rotates on second invite (old link -> 404), and rejects closed/HOST', async () => {
    const { slug, vacancy } = await setUpPublishedVacancy();
    const phone = '+254722300010';
    const applicant = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Kevin Otieno', phone, source: 'PHONE' },
        201,
      )
    ).data;

    outbox.length = 0;
    const firstInvite = (await post(owner, `/applicants/${applicant.id}/invite`, {})).data;
    expect(firstInvite.link).toMatch(
      new RegExp(`^https://${slug}\\.kodihq\\.co\\.ke/apply/[A-Za-z0-9_-]{32,}$`),
    );

    // SMS carries an 'application' short link resolving to /apply/{token}.
    const texts = smsMessagesTo(phone);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('please apply for Spacious 2 bedroom in Kilimani here:');
    expect(texts[0]).toContain('The link works for 14 days.');
    const resolvedTarget = await followShortLink(t, texts[0]!);
    expect(resolvedTarget).toBe(firstInvite.link);

    const shortRow = await t.prisma.shortLink.findFirstOrThrow({
      where: { orgId, kind: 'application' },
    });
    expect(shortRow.kind).toBe('application');

    // Staff can fetch the current link while valid.
    const fetchedLink = (await get(owner, `/applicants/${applicant.id}/invite-link`)).data;
    expect(fetchedLink.link).toBe(firstInvite.link);

    const firstToken = tokenFromApplyLink(firstInvite.link);
    check(await t.http().get(`/api/v1/public/applications/${firstToken}`), 200);

    // Second invite replaces the token -> old link 404, new link 200.
    const secondInvite = (await post(owner, `/applicants/${applicant.id}/invite`, {})).data;
    expect(secondInvite.link).not.toBe(firstInvite.link);
    check(await t.http().get(`/api/v1/public/applications/${firstToken}`), 404);
    const secondToken = tokenFromApplyLink(secondInvite.link);
    check(await t.http().get(`/api/v1/public/applications/${secondToken}`), 200);

    // Closed applicant -> 409.
    await post(owner, `/applicants/${applicant.id}/reject`, { reason: 'Changed plans' });
    await post(owner, `/applicants/${applicant.id}/invite`, {}, 409);

    // Closed vacancy -> 409.
    const otherApp = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Mercy Wambui', phone: '+254722300011', source: 'WALK_IN' },
        201,
      )
    ).data;
    await t.prisma.vacancy.update({
      where: { id: vacancy.id },
      data: { status: 'CLOSED', closedAt: new Date(), closeReason: 'WITHDRAWN' },
    });
    const closedVacRes = await post(owner, `/applicants/${otherApp.id}/invite`, {}, 409);
    expect(closedVacRes.error.code).toBe('VACANCY_CLOSED');

    // HOST owner -> 409 HOST_ORG_NO_APPLICANTS (grant custom role to bypass 403 and test service guard).
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Coastal Stays',
      kind: 'HOST',
      ownerEmail: 'host-slice3@example.invalid',
      ownerPhone: '+254700000709',
    });
    const hostRes = await post(hostOwner, `/applicants/${applicant.id}/invite`, {}, 409);
    expect(hostRes.error.code).toBe('HOST_ORG_NO_APPLICANTS');
  });

  it('2. public read returns business, vacancy and firstName only (no phone or other stored data), and 404s on unknown, expired or used tokens', async () => {
    const { vacancy } = await setUpPublishedVacancy();
    const secretPhone = '+254722300020';
    const secretEmail = 'faith.secret@example.invalid';
    const { applicant, token } = await createInvitedApplicant(vacancy.id, {
      name: 'Faith Njeri',
      phone: secretPhone,
      email: secretEmail,
    });

    const pub = check(await t.http().get(`/api/v1/public/applications/${token}`), 200).data;
    expect(pub).toEqual({
      businessName: 'Baraka Properties',
      vacancy: {
        title: 'Spacious 2 bedroom in Kilimani',
        propertyName: 'Baraka Court',
        rentAmount: KES(40_000),
      },
      firstName: 'Faith',
      documents: [],
    });

    const rawJson = JSON.stringify(pub);
    expect(rawJson).not.toContain(secretPhone);
    expect(rawJson).not.toContain('722300020');
    expect(rawJson).not.toContain(secretEmail);
    expect(rawJson).not.toContain('Njeri');
    expect(rawJson).not.toContain('quiet 2BR');
    expect(rawJson).not.toContain(applicant.id);

    // Unknown token -> 404.
    check(
      await t.http().get('/api/v1/public/applications/unknown_token_value_1234567890abcdef'),
      404,
    );

    // Expired token -> 404.
    await t.prisma.applicant.update({
      where: { id: applicant.id },
      data: { applyTokenExpiresAt: new Date(Date.now() - 60_000) },
    });
    check(await t.http().get(`/api/v1/public/applications/${token}`), 404);
    await get(owner, `/applicants/${applicant.id}/invite-link`, 404);

    // Re-invite, upload ID, submit -> used token -> 404.
    const freshInvite = (await post(owner, `/applicants/${applicant.id}/invite`, {})).data;
    const freshToken = tokenFromApplyLink(freshInvite.link);
    await uploadPublicDoc(freshToken, 'ID_DOCUMENT', realJpeg, 'id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${freshToken}`).send({
        firstName: 'Faith',
        lastName: 'Njeri',
        idNumber: '34567890',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      200,
    );
    check(await t.http().get(`/api/v1/public/applications/${freshToken}`), 404);
  });

  it('3. uploads ID (JPEG) and payslip (PDF), rejects 7th (422) and .txt (415), releases deleted uploads, and enforces staff/public read rules', async () => {
    const { prop, vacancy } = await setUpPublishedVacancy();
    const otherProp = (await post(owner, '/properties', { code: 'BRK2', name: 'Other Court' }, 201))
      .data;

    const caretakerThisProp = await inviteMember('CARETAKER', {
      email: 'caretaker-here@example.invalid',
      phone: '+254700000711',
      propertyIds: [prop.id],
    });
    const caretakerOtherProp = await inviteMember('CARETAKER', {
      email: 'caretaker-other@example.invalid',
      phone: '+254700000712',
      propertyIds: [otherProp.id],
    });
    const accountant = await inviteMember('ACCOUNTANT', {
      email: 'accountant-s3@example.invalid',
      phone: '+254700000713',
    });

    const { applicant, token } = await createInvitedApplicant(vacancy.id);

    // Upload ID (JPEG) and payslip (PDF).
    const idDoc = (
      await uploadPublicDoc(token, 'ID_DOCUMENT', realJpeg, 'national-id.jpg', 'image/jpeg')
    ).data;
    expect(idDoc.kind).toBe('ID_DOCUMENT');

    const payslipDoc = (
      await uploadPublicDoc(token, 'PAYSLIP', MINIMAL_PDF, 'payslip.pdf', 'application/pdf')
    ).data;
    expect(payslipDoc.kind).toBe('PAYSLIP');

    // .txt file -> 415 UNSUPPORTED_FILE.
    const txtRes = await uploadPublicDoc(
      token,
      'OTHER',
      Buffer.from('plain text file', 'utf8'),
      'notes.txt',
      'text/plain',
      415,
    );
    expect(txtRes.error.code).toBe('UNSUPPORTED_FILE');

    // Fill up to 6 documents, then 7th -> 422.
    for (let i = 0; i < 4; i++) {
      await uploadPublicDoc(
        token,
        'BANK_STATEMENT',
        MINIMAL_PDF,
        `stmt-${i}.pdf`,
        'application/pdf',
      );
    }
    await uploadPublicDoc(token, 'OTHER', realJpeg, 'seventh.jpg', 'image/jpeg', 422);

    // Delete payslip before submitting -> row removed and upload released.
    const payslipRowBefore = await t.prisma.applicantDocument.findUniqueOrThrow({
      where: { id: payslipDoc.id },
    });
    check(
      await t.http().delete(`/api/v1/public/applications/${token}/documents/${payslipDoc.id}`),
      204,
    );
    const releasedUpload = await t.prisma.upload.findUniqueOrThrow({
      where: { id: payslipRowBefore.uploadId },
    });
    expect(releasedUpload.attachedAt).toBeNull();
    expect(releasedUpload.createdAt.getTime()).toBe(0);

    // Read access checks on the attached ID document upload:
    const detail = (await get(owner, `/applicants/${applicant.id}`)).data;
    const idUploadId = detail.documents.find((d: { id: string }) => d.id === idDoc.id).uploadId;

    // Staff with applicants:view on this property -> 200.
    const okRead = await t
      .http()
      .get(`/api/v1/uploads/${idUploadId}/content`)
      .set(auth(caretakerThisProp));
    expect(okRead.status).toBe(200);
    expect(okRead.headers['content-type']).toBe('image/jpeg');

    // Caretaker on another property -> 404.
    const wrongPropRead = await t
      .http()
      .get(`/api/v1/uploads/${idUploadId}/content`)
      .set(auth(caretakerOtherProp));
    expect(wrongPropRead.status).toBe(404);

    // Accountant (no applicants:view) -> 404.
    const accRead = await t
      .http()
      .get(`/api/v1/uploads/${idUploadId}/content`)
      .set(auth(accountant));
    expect(accRead.status).toBe(404);

    // Public photo route -> 404.
    const pubPhotoRead = await t.http().get(`/api/v1/public/photos/${idUploadId}`);
    expect(pubPhotoRead.status).toBe(404);
  });

  it('4. requires consent and ID_DOCUMENT (422), seals ID on submit, burns token, alerts staff, and writes zero PII to audit logs', async () => {
    const { prop, vacancy } = await setUpPublishedVacancy();
    const manager = await inviteMember('MANAGER', {
      email: 'mgr-s3@example.invalid',
      phone: '+254700000721',
    });
    const otherProp = (
      await post(owner, '/properties', { code: 'BRK3', name: 'Distant Court' }, 201)
    ).data;
    const otherCaretaker = await inviteMember('CARETAKER', {
      email: 'ct-distant@example.invalid',
      phone: '+254700000722',
      propertyIds: [otherProp.id],
    });

    const applicantPhone = '+254722300040';
    const plainId = '29876543';
    const employer = 'Safaricom PLC';
    const { applicant, token } = await createInvitedApplicant(vacancy.id, {
      name: 'Brian Mwangi',
      phone: applicantPhone,
    });

    // Upload only a PAYSLIP first -> missing ID_DOCUMENT -> 422 naming idDocument.
    await uploadPublicDoc(token, 'PAYSLIP', MINIMAL_PDF, 'payslip.pdf', 'application/pdf');
    const noIdDocRes = check(
      await t.http().post(`/api/v1/public/applications/${token}`).send({
        firstName: 'Brian',
        lastName: 'Mwangi',
        idNumber: plainId,
        employer,
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      422,
    );
    expect(noIdDocRes.error.details.map((d: { field: string }) => d.field)).toContain('idDocument');

    // Upload ID_DOCUMENT, then submit with consent: false -> 422 naming consent.
    await uploadPublicDoc(token, 'ID_DOCUMENT', realJpeg, 'id.jpg', 'image/jpeg');
    const noConsentRes = check(
      await t.http().post(`/api/v1/public/applications/${token}`).send({
        firstName: 'Brian',
        lastName: 'Mwangi',
        idNumber: plainId,
        employer,
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: false,
      }),
      422,
    );
    expect(noConsentRes.error.details.map((d: { field: string }) => d.field)).toContain('consent');

    // Valid full submit.
    const submitRes = check(
      await t.http().post(`/api/v1/public/applications/${token}`).send({
        firstName: 'Brian',
        lastName: 'Mwangi',
        email: 'brian.mwangi@example.invalid',
        idNumber: plainId,
        employer,
        occupation: 'Software Engineer',
        incomeRange: 'FROM_100K_TO_250K',
        currentLandlordName: 'Peter Kamau',
        currentLandlordPhone: '0722999111',
        occupants: 3,
        moveInDate: '2026-12-15',
        consent: true,
      }),
      200,
    );
    expect(submitRes.data).toEqual({ submitted: true });

    // Link is ended immediately -> 404 on GET and POST.
    check(await t.http().get(`/api/v1/public/applications/${token}`), 404);
    check(await t.http().post(`/api/v1/public/applications/${token}`).send({}), 404);

    // Database row has APPLIED, appliedAt, consentAt, cleared token, and sealed ID (no plain ID).
    const dbRow = await t.prisma.applicant.findUniqueOrThrow({ where: { id: applicant.id } });
    expect(dbRow.status).toBe('APPLIED');
    expect(dbRow.appliedAt).not.toBeNull();
    expect(dbRow.consentAt).not.toBeNull();
    expect(dbRow.applyTokenHash).toBeNull();
    expect(dbRow.applyTokenEnc).toBeNull();
    expect(dbRow.idNumberEnc).not.toBeNull();
    expect(dbRow.idNumberHint).toBe('543');
    expect(Buffer.from(dbRow.idNumberEnc!).toString('utf8')).not.toContain(plainId);
    expect(dbRow.idNumberIndex).not.toContain(plainId);

    // Staff notice APPLICATION_RECEIVED went to owner & manager, NOT otherCaretaker.
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'APPLICATION_RECEIVED' },
    });
    const recipientIds = notices.map((n) => n.userId);
    expect(recipientIds).toContain(owner.body.user.id);
    expect(recipientIds).toContain(manager.body.user.id);
    expect(recipientIds).not.toContain(otherCaretaker.body.user.id);
    expect(notices[0]!.title).toBe(`Application: ${vacancy.title}`);
    expect(notices[0]!.body).toBe(`Brian · ${prop.name}`);
    expect(notices[0]!.actionUrl).toBe(`/app/applicants/${applicant.id}`);

    // Audit rows contain zero applicant PII (name, ID number, employer, phone, landlord).
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, entity: 'applicant' },
    });
    expect(audits.map((a) => a.action)).toContain('applicant.apply');
    const auditBlob = JSON.stringify(audits);
    expect(auditBlob).not.toContain('Brian');
    expect(auditBlob).not.toContain('Mwangi');
    expect(auditBlob).not.toContain(plainId);
    expect(auditBlob).not.toContain(employer);
    expect(auditBlob).not.toContain(applicantPhone);
    expect(auditBlob).not.toContain('722300040');
    expect(auditBlob).not.toContain('Peter Kamau');
  });

  it('5. masks ID number on applicant detail and reveals it with audit on GET /applicants/:id/id-number', async () => {
    const { vacancy } = await setUpPublishedVacancy();
    const { applicant, token } = await createInvitedApplicant(vacancy.id);
    await uploadPublicDoc(token, 'ID_DOCUMENT', realJpeg, 'id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${token}`).send({
        firstName: 'Faith',
        lastName: 'Njeri',
        idNumber: 'AB123987',
        incomeRange: 'FROM_50K_TO_100K',
        occupants: 1,
        consent: true,
      }),
      200,
    );

    const detail = (await get(owner, `/applicants/${applicant.id}`)).data;
    expect(detail.idNumberHint).toBe('987');
    expect(JSON.stringify(detail)).not.toContain('AB123987');

    const revealed = (await get(owner, `/applicants/${applicant.id}/id-number`)).data;
    expect(revealed).toEqual({ idNumber: 'AB123987' });

    const revealAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'applicant.reveal_id', entityId: applicant.id },
    });
    expect(revealAudit).not.toBeNull();
    expect(JSON.stringify(revealAudit)).not.toContain('AB123987');
  });

  it('6. approves only from APPLIED (409 from ENQUIRY), allows multiple approved back-ups, and allows rejecting from APPROVED', async () => {
    const { vacancy } = await setUpPublishedVacancy();

    const enquirer = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Just Enquired', phone: '+254722300061', source: 'PHONE' },
        201,
      )
    ).data;
    const badApprove = await post(owner, `/applicants/${enquirer.id}/approve`, {}, 409);
    expect(badApprove.error.code).toBe('APPLICANT_NOT_APPLIED');

    // Submit two applications on the same vacancy and approve both.
    const app1 = await createInvitedApplicant(vacancy.id, {
      name: 'Alice One',
      phone: '+254722300062',
    });
    await uploadPublicDoc(app1.token, 'ID_DOCUMENT', realJpeg, 'id1.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${app1.token}`).send({
        firstName: 'Alice',
        lastName: 'One',
        idNumber: '11112222',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      200,
    );

    const app2 = await createInvitedApplicant(vacancy.id, {
      name: 'Bob Backup',
      phone: '+254722300063',
    });
    await uploadPublicDoc(app2.token, 'ID_DOCUMENT', realJpeg, 'id2.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${app2.token}`).send({
        firstName: 'Bob',
        lastName: 'Backup',
        idNumber: '33334444',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 1,
        consent: true,
      }),
      200,
    );

    outbox.length = 0;
    const approved1 = (await post(owner, `/applicants/${app1.applicant.id}/approve`, {})).data;
    const approved2 = (await post(owner, `/applicants/${app2.applicant.id}/approve`, {})).data;
    expect(approved1.status).toBe('APPROVED');
    expect(approved1.approvedAt).not.toBeNull();
    expect(approved2.status).toBe('APPROVED');
    // No SMS on approve.
    expect(smsMessagesTo('+254722300062')).toHaveLength(0);
    expect(smsMessagesTo('+254722300063')).toHaveLength(0);

    // Reject works from APPROVED with no SMS.
    const rejected2 = (
      await post(owner, `/applicants/${app2.applicant.id}/reject`, {
        reason: 'Chose another applicant',
      })
    ).data;
    expect(rejected2.status).toBe('REJECTED');
    expect(smsMessagesTo('+254722300063')).toHaveLength(0);
  });

  it('7. Make tenant creates tenant + tenancy + move-in invoice, marks CONVERTED, closes vacancy and other applicants without rejection SMS, 409s on repeat, and 403s without tenancies:create', async () => {
    const { prop, vacancy } = await setUpPublishedVacancy({ rent: KES(45_000) });

    // Add an active move-in deposit charge so move-in issues an invoice.
    await post(
      owner,
      '/move-in-charges',
      {
        propertyId: prop.id,
        name: 'Security Deposit',
        kind: 'DEPOSIT',
        rentMonths: 1,
        refundable: true,
      },
      201,
    );

    // Winner: submit and approve.
    const winnerPhone = '+254722300071';
    const winner = await createInvitedApplicant(vacancy.id, {
      name: 'Grace Winner',
      phone: winnerPhone,
    });
    await uploadPublicDoc(winner.token, 'ID_DOCUMENT', realJpeg, 'id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${winner.token}`).send({
        firstName: 'Grace',
        lastName: 'Wanjiku',
        email: 'grace.wanjiku@example.invalid',
        idNumber: '25678901',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${winner.applicant.id}/approve`, {});

    // Backup approved applicant + an enquiring applicant on the same vacancy.
    const backupPhone = '+254722300072';
    const backup = await createInvitedApplicant(vacancy.id, {
      name: 'Henry Backup',
      phone: backupPhone,
    });
    await uploadPublicDoc(backup.token, 'ID_DOCUMENT', realJpeg, 'id-b.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${backup.token}`).send({
        firstName: 'Henry',
        lastName: 'Backup',
        idNumber: '26789012',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 1,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${backup.applicant.id}/approve`, {});

    const enquirerPhone = '+254722300073';
    const enquirer = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Irene Enquiry', phone: enquirerPhone, source: 'WHATSAPP' },
        201,
      )
    ).data;

    // Staff member with applicants:update ONLY (no tenancies:create) -> 403.
    const customRole = (
      await post(
        owner,
        '/roles',
        {
          name: 'Leasing Clerk',
          description: 'Reviews applications only',
          permissions: ['applicants:view', 'applicants:update'],
        },
        201,
      )
    ).data;
    await post(
      owner,
      '/users/invitations',
      {
        email: 'clerk@example.invalid',
        phone: '+254700000774',
        firstName: 'Clara',
        lastName: 'Clerk',
        roleId: customRole.id,
      },
      201,
    );
    const clerk = await acceptInvite(t, 'clerk@example.invalid');
    await post(
      clerk,
      `/applicants/${winner.applicant.id}/convert`,
      { startDate: '2026-12-10' },
      403,
    );

    // Converting creates a tenant, so it needs tenants:create like any move-in.
    const leasingRole = (
      await post(
        owner,
        '/roles',
        {
          name: 'Leasing Officer',
          description: 'Moves in approved applicants, but cannot add tenants',
          permissions: ['applicants:view', 'applicants:update', 'tenancies:create'],
        },
        201,
      )
    ).data;
    await post(
      owner,
      '/users/invitations',
      {
        email: 'officer@example.invalid',
        phone: '+254700000775',
        firstName: 'Otto',
        lastName: 'Officer',
        roleId: leasingRole.id,
      },
      201,
    );
    const officer = await acceptInvite(t, 'officer@example.invalid');
    await post(
      officer,
      `/applicants/${winner.applicant.id}/convert`,
      { startDate: '2026-12-10' },
      403,
    );
    expect((await get(owner, `/applicants/${winner.applicant.id}`)).data.status).toBe('APPROVED');

    outbox.length = 0;

    // Owner converts the winner -> creates tenant, tenancy at vacancy rent, and move-in invoice.
    const tenancy = (
      await post(owner, `/applicants/${winner.applicant.id}/convert`, {
        startDate: '2026-12-10',
        issueMoveInInvoice: true,
      })
    ).data;

    expect(tenancy.rentAmount).toBe(KES(45_000));
    expect(tenancy.applicantId).toBe(winner.applicant.id);
    expect(tenancy.tenant.firstName).toBe('Grace');
    expect(tenancy.tenant.lastName).toBe('Wanjiku');
    expect(tenancy.tenant.phone).toBe(winnerPhone);

    const tenantIdRevealed = (await get(owner, `/tenants/${tenancy.tenant.id}/id-number`)).data;
    expect(tenantIdRevealed.idNumber).toBe('25678901');

    const invoices = (await get(owner, `/invoices?tenancyId=${tenancy.id}`)).data;
    expect(invoices.some((inv: { kind: string }) => inv.kind === 'MOVE_IN')).toBe(true);

    // Winner is CONVERTED with tenancyId.
    const winnerAfter = (await get(owner, `/applicants/${winner.applicant.id}`)).data;
    expect(winnerAfter.status).toBe('CONVERTED');
    expect(winnerAfter.tenancyId).toBe(tenancy.id);
    expect(winnerAfter.convertedAt).not.toBeNull();

    // Vacancy is CLOSED.
    const vacAfter = (await get(owner, `/vacancies/${vacancy.id}`)).data;
    expect(vacAfter.status).toBe('CLOSED');

    // Other approved & enquiring applicants are REJECTED ("The unit has been let") with no SMS.
    const backupAfter = (await get(owner, `/applicants/${backup.applicant.id}`)).data;
    expect(backupAfter.status).toBe('REJECTED');
    expect(backupAfter.closeReason).toBe('The unit has been let');
    expect(smsMessagesTo(backupPhone)).toHaveLength(0);

    const enquirerAfter = (await get(owner, `/applicants/${enquirer.id}`)).data;
    expect(enquirerAfter.status).toBe('REJECTED');
    expect(enquirerAfter.closeReason).toBe('The unit has been let');
    expect(smsMessagesTo(enquirerPhone)).toHaveLength(0);

    // Second convert -> 409.
    await post(
      owner,
      `/applicants/${winner.applicant.id}/convert`,
      { startDate: '2026-12-10' },
      409,
    );
  });

  it('8. stays all-or-nothing when unit still has a NOTICE tenancy (409 UNIT_OCCUPIED, applicant remains APPROVED, no tenant/tenancy created)', async () => {
    const prop = (await post(owner, '/properties', { code: 'NTC1', name: 'Notice House' }, 201))
      .data;
    const unit = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'N1', floor: 1, rentAmount: KES(30_000) },
        201,
      )
    ).data;
    await patch(owner, '/host/site', {
      slug: 'notice-homes',
      businessName: 'Baraka Properties',
      published: true,
    });

    // Outgoing tenant gives notice so a vacancy can be opened while unit is still NOTICE.
    const outgoing = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: unit.id,
          startDate: '2026-06-01',
          tenant: { firstName: 'Old', lastName: 'Resident', phone: '+254722300080' },
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${outgoing.id}/notice`, { endDate: '2026-12-31' });

    const vacancy = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: unit.id,
          title: '1BR available January',
          rentAmount: KES(32_000),
          availableFrom: '2027-01-01',
        },
        201,
      )
    ).data;
    const up = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(owner))
        .field('purpose', 'VACANCY_PHOTO')
        .attach('file', realJpeg, { filename: 'c.jpg', contentType: 'image/jpeg' }),
      201,
    );
    await put(owner, `/vacancies/${vacancy.id}/photos`, { uploadIds: [up.data.id] });
    await post(owner, `/vacancies/${vacancy.id}/publish`, {});

    const incomingPhone = '+254722300081';
    const incoming = await createInvitedApplicant(vacancy.id, {
      name: 'New Applicant',
      phone: incomingPhone,
    });
    await uploadPublicDoc(incoming.token, 'ID_DOCUMENT', realJpeg, 'id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${incoming.token}`).send({
        firstName: 'New',
        lastName: 'Applicant',
        idNumber: '88776655',
        incomeRange: 'FROM_50K_TO_100K',
        occupants: 1,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${incoming.applicant.id}/approve`, {});

    // Converting while NOTICE tenancy still occupies unit -> 409 UNIT_OCCUPIED.
    const conflict = await post(
      owner,
      `/applicants/${incoming.applicant.id}/convert`,
      { startDate: '2027-01-01' },
      409,
    );
    expect(conflict.error.code).toBe('UNIT_OCCUPIED');

    // Applicant stays APPROVED, no new tenant or tenancy created, vacancy stays PUBLISHED.
    const appAfter = (await get(owner, `/applicants/${incoming.applicant.id}`)).data;
    expect(appAfter.status).toBe('APPROVED');
    expect(appAfter.tenancyId).toBeNull();

    const newTenantCount = await t.prisma.tenant.count({ where: { orgId, phone: incomingPhone } });
    expect(newTenantCount).toBe(0);

    const tenancyCount = await t.prisma.tenancy.count({ where: { unitId: unit.id } });
    expect(tenancyCount).toBe(1);

    const vacAfter = (await get(owner, `/vacancies/${vacancy.id}`)).data;
    expect(vacAfter.status).toBe('PUBLISHED');
  });

  it('9. withdrawing a vacancy closes its open applicants as REJECTED with "No longer available"', async () => {
    const { vacancy } = await setUpPublishedVacancy();

    const enq = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Enq One', phone: '+254722300091', source: 'WEBSITE' },
        201,
      )
    ).data;

    const app = await createInvitedApplicant(vacancy.id, {
      name: 'App Two',
      phone: '+254722300092',
    });
    await uploadPublicDoc(app.token, 'ID_DOCUMENT', realJpeg, 'id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${app.token}`).send({
        firstName: 'App',
        lastName: 'Two',
        idNumber: '44556677',
        incomeRange: 'FROM_50K_TO_100K',
        occupants: 2,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${app.applicant.id}/approve`, {});

    outbox.length = 0;
    await post(owner, `/vacancies/${vacancy.id}/withdraw`, {});

    const enqAfter = (await get(owner, `/applicants/${enq.id}`)).data;
    const appAfter = (await get(owner, `/applicants/${app.applicant.id}`)).data;
    expect(enqAfter.status).toBe('REJECTED');
    expect(enqAfter.closeReason).toBe('No longer available');
    expect(appAfter.status).toBe('REJECTED');
    expect(appAfter.closeReason).toBe('No longer available');
    expect(smsMessagesTo('+254722300091')).toHaveLength(0);
    expect(smsMessagesTo('+254722300092')).toHaveLength(0);
  });

  it('10. applicant-purge deletes old rejected, ended-tenancy converted, and deleted-tenancy converted applicants + releases uploads + cleans notices, leaving recent/active ones & Tenant/Tenancy intact', async () => {
    const {
      prop,
      unit: unit1,
      vacancy: vac1,
    } = await setUpPublishedVacancy({
      unitNumber: 'P1',
    });

    // Helper to create two more units + published vacancies on the same property for converted tests.
    const makeExtraVacancy = async (unitNo: string) => {
      const u = (
        await post(
          owner,
          '/units',
          { propertyId: prop.id, number: unitNo, floor: 1, rentAmount: KES(35_000) },
          201,
        )
      ).data;
      const v = (
        await post(
          owner,
          '/vacancies',
          {
            unitId: u.id,
            title: `Unit ${unitNo}`,
            rentAmount: KES(35_000),
            availableFrom: '2026-06-01',
          },
          201,
        )
      ).data;
      const up = check(
        await t
          .http()
          .post('/api/v1/uploads')
          .set(auth(owner))
          .field('purpose', 'VACANCY_PHOTO')
          .attach('file', realJpeg, { filename: `${unitNo}.jpg`, contentType: 'image/jpeg' }),
        201,
      );
      await put(owner, `/vacancies/${v.id}/photos`, { uploadIds: [up.data.id] });
      await post(owner, `/vacancies/${v.id}/publish`, {});
      return { unit: u, vacancy: v };
    };

    const { vacancy: vac2 } = await makeExtraVacancy('P2');
    const { vacancy: vac3 } = await makeExtraVacancy('P3');

    // (a) Rejected 6 months + 1 day ago (closed 2026-06-01, purge at 2026-12-02) with document, note, viewing & notice.
    const oldRej = await createInvitedApplicant(vac1.id, {
      name: 'Old Rejected',
      phone: '+254722300101',
    });
    await uploadPublicDoc(oldRej.token, 'ID_DOCUMENT', realJpeg, 'old-id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${oldRej.token}`).send({
        firstName: 'Old',
        lastName: 'Rejected',
        idNumber: '90000001',
        incomeRange: 'FROM_50K_TO_100K',
        occupants: 1,
        consent: true,
      }),
      200,
    );
    await post(
      owner,
      `/applicants/${oldRej.applicant.id}/notes`,
      { body: 'Checked references' },
      201,
    );
    const futureSlot = new Date(Date.now() + 3 * 86_400_000);
    futureSlot.setUTCMinutes(0, 0, 0);
    await post(
      owner,
      `/applicants/${oldRej.applicant.id}/viewings`,
      { startsAt: futureSlot.toISOString() },
      201,
    );
    await post(owner, `/applicants/${oldRej.applicant.id}/reject`, { reason: 'Declined' });
    await t.prisma.applicant.update({
      where: { id: oldRej.applicant.id },
      data: { closedAt: new Date('2026-06-01T10:00:00.000+03:00') },
    });
    const oldRejDoc = await t.prisma.applicantDocument.findFirstOrThrow({
      where: { applicantId: oldRej.applicant.id },
    });

    // (b) Rejected 5 months ago (closed 2026-07-02) -> must stay.
    const recentRej = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vac1.id, name: 'Recent Rejected', phone: '+254722300102', source: 'PHONE' },
        201,
      )
    ).data;
    await post(owner, `/applicants/${recentRej.id}/reject`, { reason: 'Too soon' });
    await t.prisma.applicant.update({
      where: { id: recentRej.id },
      data: { closedAt: new Date('2026-07-02T10:00:00.000+03:00') },
    });

    // (c) Converted applicant on unit P1 whose tenancy is still ACTIVE -> must stay, then end it and purge later.
    const convRunning = await createInvitedApplicant(vac1.id, {
      name: 'Running Tenant',
      phone: '+254722300103',
    });
    await uploadPublicDoc(convRunning.token, 'ID_DOCUMENT', realJpeg, 'run-id.jpg', 'image/jpeg');
    check(
      await t.http().post(`/api/v1/public/applications/${convRunning.token}`).send({
        firstName: 'Running',
        lastName: 'Tenant',
        idNumber: '90000003',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${convRunning.applicant.id}/approve`, {});
    const runningTenancy = (
      await post(owner, `/applicants/${convRunning.applicant.id}/convert`, {
        startDate: '2026-05-01',
        issueMoveInInvoice: false,
      })
    ).data;
    const convRunningDoc = await t.prisma.applicantDocument.findFirstOrThrow({
      where: { applicantId: convRunning.applicant.id },
    });

    // (d) Owner go-ahead case: Converted applicant on vac2 whose tenancy is DELETED (tenancyId -> null).
    const convDeleted = await createInvitedApplicant(vac2.id, {
      name: 'Mistaken Tenancy',
      phone: '+254722300104',
    });
    await uploadPublicDoc(convDeleted.token, 'ID_DOCUMENT', realJpeg, 'del-id.jpg', 'image/jpeg');
    await uploadPublicDoc(
      convDeleted.token,
      'PAYSLIP',
      MINIMAL_PDF,
      'del-pay.pdf',
      'application/pdf',
    );
    check(
      await t.http().post(`/api/v1/public/applications/${convDeleted.token}`).send({
        firstName: 'Mistaken',
        lastName: 'Tenancy',
        idNumber: '90000004',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 1,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${convDeleted.applicant.id}/approve`, {});
    const mistakenTenancy = (
      await post(owner, `/applicants/${convDeleted.applicant.id}/convert`, {
        startDate: '2026-06-01',
        issueMoveInInvoice: false,
      })
    ).data;
    const convDeletedDocs = await t.prisma.applicantDocument.findMany({
      where: { applicantId: convDeleted.applicant.id },
    });
    expect(convDeletedDocs).toHaveLength(2);

    // Backdate convertedAt to 2026-06-01 and delete the mistaken tenancy via DELETE /tenancies/:id.
    await t.prisma.applicant.update({
      where: { id: convDeleted.applicant.id },
      data: { convertedAt: new Date('2026-06-01T12:00:00.000+03:00') },
    });
    await del(owner, `/tenancies/${mistakenTenancy.id}`, 204);
    const afterDeleteRow = await t.prisma.applicant.findUniqueOrThrow({
      where: { id: convDeleted.applicant.id },
    });
    expect(afterDeleteRow.status).toBe('CONVERTED');
    expect(afterDeleteRow.tenancyId).toBeNull();

    // Also backdate an unlinked VIEWING_BOOKED notice > 6 months ago to verify kind-based notice cleanup.
    const staleViewingNotice = await t.prisma.userNotification.create({
      data: {
        userId: owner.body.user.id,
        orgId,
        kind: 'VIEWING_BOOKED',
        title: 'Viewing: Unit P3',
        body: 'OldFirstName · Baraka Court',
        actionUrl: '/app/viewings',
        createdAt: new Date('2026-05-15T09:00:00.000+03:00'),
      },
    });
    void vac3;
    void unit1;

    // Unauthenticated job call -> 401.
    check(await t.http().post('/api/v1/internal/jobs/applicant-purge').send({}), 401);

    // Run 1 at 2026-12-02 (6 months + 1 day after 2026-06-01):
    // - oldRej -> purged
    // - convDeleted (tenancyId null, convertedAt 2026-06-01) -> purged
    // - recentRej (5m ago) -> stays
    // - convRunning (ACTIVE tenancy) -> stays
    const run1 = (await runPurge(new Date('2026-12-02T01:40:00.000+03:00'))).data;
    expect(run1.applicants).toBe(2);
    expect(run1.notices).toBeGreaterThanOrEqual(2);

    expect(await t.prisma.applicant.findUnique({ where: { id: oldRej.applicant.id } })).toBeNull();
    expect(
      await t.prisma.applicantNote.count({ where: { applicantId: oldRej.applicant.id } }),
    ).toBe(0);
    expect(await t.prisma.viewing.count({ where: { applicantId: oldRej.applicant.id } })).toBe(0);
    expect(
      (await t.prisma.upload.findUniqueOrThrow({ where: { id: oldRejDoc.uploadId } })).attachedAt,
    ).toBeNull();
    expect(
      await t.prisma.userNotification.count({
        where: { actionUrl: `/app/applicants/${oldRej.applicant.id}` },
      }),
    ).toBe(0);
    expect(
      await t.prisma.userNotification.findUnique({ where: { id: staleViewingNotice.id } }),
    ).toBeNull();

    // Deleted-tenancy converted applicant is also gone and both of its uploads are released.
    expect(
      await t.prisma.applicant.findUnique({ where: { id: convDeleted.applicant.id } }),
    ).toBeNull();
    for (const d of convDeletedDocs) {
      const u = await t.prisma.upload.findUniqueOrThrow({ where: { id: d.uploadId } });
      expect(u.attachedAt).toBeNull();
      expect(u.createdAt.getTime()).toBe(0);
    }

    // recentRej and convRunning stay.
    expect(await t.prisma.applicant.findUnique({ where: { id: recentRej.id } })).not.toBeNull();
    expect(
      await t.prisma.applicant.findUnique({ where: { id: convRunning.applicant.id } }),
    ).not.toBeNull();

    // Second run at same `now` is idempotent -> deletes nothing more.
    const run2 = (await runPurge(new Date('2026-12-02T01:40:00.000+03:00'))).data;
    expect(run2).toEqual({ applicants: 0, notices: 0, waitlist: 0 });

    // Now end convRunning's tenancy on 2026-12-10 and run purge 6 months + 1 day later (2027-06-11).
    await post(owner, `/tenancies/${runningTenancy.id}/move-out`, { endDate: '2026-12-10' });
    const run3 = (await runPurge(new Date('2027-06-11T01:40:00.000+03:00'))).data;
    // Both recentRej (closed 2026-07-02) and convRunning (ended 2026-12-10) are now > 6m old!
    expect(run3.applicants).toBe(2);

    expect(
      await t.prisma.applicant.findUnique({ where: { id: convRunning.applicant.id } }),
    ).toBeNull();
    expect(
      (await t.prisma.upload.findUniqueOrThrow({ where: { id: convRunningDoc.uploadId } }))
        .attachedAt,
    ).toBeNull();

    // Tenant and Tenancy made by Make tenant are left intact.
    expect(await t.prisma.tenancy.findUnique({ where: { id: runningTenancy.id } })).not.toBeNull();
    expect(
      await t.prisma.tenant.findUnique({ where: { id: runningTenancy.tenant.id } }),
    ).not.toBeNull();

    // Purge audit rows hold counts only (no applicant IDs or PII).
    const purgeAudits = await t.prisma.auditLog.findMany({
      where: { action: 'applicant.purge' },
      orderBy: [{ createdAt: 'asc' }],
    });
    expect(purgeAudits).toHaveLength(3);
    for (const a of purgeAudits) {
      expect(a.entityId).toBeNull();
      expect(a.orgId).toBeNull();
      expect(Object.keys((a.after as Record<string, unknown>) ?? {}).sort()).toEqual([
        'applicants',
        'notices',
        'waitlist',
      ]);
    }
    const purgeAuditJson = JSON.stringify(purgeAudits);
    expect(purgeAuditJson).not.toContain(oldRej.applicant.id);
    expect(purgeAuditJson).not.toContain(convRunning.applicant.id);
    expect(purgeAuditJson).not.toContain(convDeleted.applicant.id);
    expect(purgeAuditJson).not.toContain('Old Rejected');
    expect(purgeAuditJson).not.toContain('Mistaken');
  });
});
