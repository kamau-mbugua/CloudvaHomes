import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  DEFAULT_AREAS,
  inspectionContentHash,
} from '../src/modules/portfolio/inspections/inspection-rules.js';
import { decryptSignatureDrawing } from '../src/modules/portfolio/inspections/inspections.service.js';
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

const TODAY = todayInNairobi();

// Valid 1x1 transparent PNG (68 bytes) so PDFKit can parse and embed it cleanly.
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Inspection signing on the phone (e2e)', () => {
  let t: TestApp;
  let owner: Session;
  let orgId: string;
  let other: Session;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (s: Session, path: string, body: object = {}, status = 201) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);

  const getPdfBuffer = async (s: Session, path: string, status = 200): Promise<Buffer> => {
    const res = await t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(s))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    if (res.status !== status) {
      throw new Error(`expected PDF ${status}, got ${res.status}`);
    }
    return res.body as Buffer;
  };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t?.close());

  beforeEach(async () => {
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    await createPlatformAdmin(t.prisma);
    const admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner } = await onboardOrg(t, admin, {
      name: 'Sign Org',
      ownerEmail: 'sign-owner@example.invalid',
      ownerPhone: '+254700000051',
    }));
    ({ owner: other } = await onboardOrg(t, admin, {
      name: 'Other Sign Org',
      ownerEmail: 'sign-other@example.invalid',
      ownerPhone: '+254700000052',
    }));
  });

  async function seedTenancyWithInspection(kind: 'MOVE_IN' | 'MOVE_OUT' = 'MOVE_IN') {
    const p = (await post(owner, '/properties', { name: 'Sign Court', code: 'SGN' })).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'C1', rentAmount: 2_500_000 })
    ).data;
    const ty = (
      await post(owner, '/tenancies', {
        unitId: u.id,
        tenant: { firstName: 'Ivy', lastName: 'Tenant', phone: '0711000801' },
        startDate: TODAY,
        issueMoveInInvoice: false,
      })
    ).data;

    // Link tenant portal session for Ivy.
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone: '0711000801' }).expect(202);
    const loginRes = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '0711000801', code: lastCode('+254711000801') })
      .expect(200);
    const ivy: Session = {
      token: loginRes.body.data.accessToken,
      refreshCookie: null,
      body: loginRes.body.data,
    };
    outbox.length = 0;

    const saved = (
      await put(owner, `/tenancies/${ty.id}/inspections/${kind}`, {
        inspectedOn: TODAY,
        inspectorName: 'Caretaker Joe',
        notes: 'All keys checked',
        items: [
          { area: 'Kitchen', condition: 'GOOD', note: 'Clean sink', photoUploadIds: [] },
          { area: 'Floors', condition: 'FAIR', photoUploadIds: [] },
        ],
      })
    ).data;

    return { property: p, unit: u, ty, ivy, tenantId: ty.tenant.id as string, saved };
  }

  it('2 & 3. sends SMS sign code with masked phone + audit, then signs, stores locked PDF and serves exact bytes', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');

    // 2. Request sign code.
    const codeRes = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`,
      {},
      202,
    );
    expect(codeRes.data).toEqual({
      sentTo: '+2547•••••801',
      expiresInMinutes: 10,
    });

    const code = lastCode('+254711000801');
    expect(JSON.stringify(codeRes)).not.toContain(code);
    const sms = outbox.find((m) => m.to === '+254711000801');
    expect(sms?.text).toBe(
      `Your KodiHQ code to sign the move-in inspection of unit C1 is ${code}. ` +
        `Give it to the inspector only if you agree with the inspection. It expires in 10 minutes.`,
    );

    const codeAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'inspection.sign_code_sent', entityId: x.ty.id },
    });
    expect(codeAudit).not.toBeNull();
    expect(JSON.stringify(codeAudit)).not.toContain(code);

    // 3. Sign with the right code.
    const signRes = check(
      await t
        .http()
        .post(`/api/v1/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`)
        .set(auth(owner))
        .set('User-Agent', 'KodiHQ-Mobile-Test/1.0')
        .send({
          code,
          typedName: 'Ivy W. Tenant',
          consent: true,
          baseVersion: x.saved.updatedAt,
        }),
      200,
    ).data;

    expect(signRes.tenantAcknowledgedAt).toBeTruthy();
    expect(signRes.signature).toMatchObject({
      typedName: 'Ivy W. Tenant',
      sentTo: '+2547•••••801',
      hasDrawing: false,
      witnessedBy: 'Olive Owner',
    });

    const expectedContentHash = inspectionContentHash({
      tenancyId: x.ty.id,
      kind: 'MOVE_IN',
      inspectedOn: TODAY,
      items: x.saved.items,
      notes: 'All keys checked',
      inspectorName: 'Caretaker Joe',
    });

    const otpRow = await t.prisma.otpCode.findFirstOrThrow({
      where: { target: `+254711000801#inspection:${x.saved.id}`, purpose: 'INSPECTION_SIGN' },
      orderBy: { createdAt: 'desc' },
    });
    const sigRow = await t.prisma.signature.findFirstOrThrow({
      where: { subjectType: 'INSPECTION', subjectId: x.saved.id },
    });
    expect(sigRow).toMatchObject({
      orgId,
      tenancyId: x.ty.id,
      signerTenantId: x.tenantId,
      typedName: 'Ivy W. Tenant',
      method: 'SMS_OTP',
      otpCodeId: otpRow.id,
      sentTo: '+2547•••••801',
      witnessedById: owner.body.user.id,
      userAgent: 'KodiHQ-Mobile-Test/1.0',
      contentSha256: expectedContentHash,
      supersededAt: null,
    });
    expect(sigRow.ip).toBeTruthy();

    const reportUpload = await t.prisma.upload.findUniqueOrThrow({
      where: { id: sigRow.documentUploadId },
    });
    expect(reportUpload.purpose).toBe('INSPECTION_REPORT');
    expect(reportUpload.attachedAt).not.toBeNull();
    expect(reportUpload.sha256).toBe(sigRow.documentSha256);

    const staffPdf = await getPdfBuffer(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/pdf`);
    const staffPdfSha = createHash('sha256').update(staffPdf).digest('hex');
    expect(staffPdfSha).toBe(sigRow.documentSha256);

    const tenantPdf = await getPdfBuffer(
      x.ivy,
      `/tenant/accounts/${x.tenantId}/tenancies/${x.ty.id}/inspections/MOVE_IN/pdf`,
    );
    expect(Buffer.compare(tenantPdf, staffPdf)).toBe(0);

    const signAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'inspection.sign', entityId: x.ty.id },
    });
    expect(signAudit).not.toBeNull();
    expect(JSON.stringify(signAudit)).toContain(expectedContentHash);
    expect(JSON.stringify(signAudit)).not.toContain(code);
  });

  it('4. wrong code returns 422 on code (never 401), and after 5 wrong tries the code is dead', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const rightCode = lastCode('+254711000801');
    const wrongCode = rightCode === '000000' ? '999999' : '000000';

    for (let attempt = 1; attempt <= 5; attempt++) {
      const bad = await post(
        owner,
        `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
        {
          code: wrongCode,
          typedName: 'Ivy Tenant',
          consent: true,
          baseVersion: x.saved.updatedAt,
        },
        422,
      );
      expect(bad.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'code' })]),
      );
    }

    // Even the right code now fails with 422 because all 5 attempts were exhausted.
    const dead = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      {
        code: rightCode,
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: x.saved.updatedAt,
      },
      422,
    );
    expect(dead.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'code' })]),
    );
    expect(await t.prisma.signature.count()).toBe(0);
  });

  it('5. stale baseVersion returns 409 INSPECTION_CHANGED without consuming the code', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const code = lastCode('+254711000801');

    // Inspection is edited before signing.
    const updated = (
      await put(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN`, {
        inspectedOn: TODAY,
        items: [{ area: 'Kitchen', condition: 'POOR', note: 'Cracked tile', photoUploadIds: [] }],
      })
    ).data;

    const stale = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      {
        code,
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: x.saved.updatedAt,
      },
      409,
    );
    expect(stale.error.code).toBe('INSPECTION_CHANGED');
    expect(await t.prisma.signature.count()).toBe(0);

    // Using the same code with the fresh baseVersion succeeds.
    await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      {
        code,
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: updated.updatedAt,
      },
      200,
    );
    expect(await t.prisma.signature.count()).toBe(1);
  });

  it('a code sent to sign one inspection cannot sign another of the same tenant', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');
    const moveOut = (
      await put(owner, `/tenancies/${x.ty.id}/inspections/MOVE_OUT`, {
        inspectedOn: TODAY,
        items: [{ area: 'Kitchen', condition: 'DAMAGED', photoUploadIds: [] }],
      })
    ).data;

    // The SMS names the move-in inspection; its code must not sign the move-out one.
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const code = lastCode('+254711000801');
    const misused = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_OUT/sign`,
      { code, typedName: 'Ivy Tenant', consent: true, baseVersion: moveOut.updatedAt },
      422,
    );
    expect(misused.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'code' })]),
    );
    expect(await t.prisma.signature.count()).toBe(0);

    // It still signs the inspection it was sent for.
    await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      { code, typedName: 'Ivy Tenant', consent: true, baseVersion: x.saved.updatedAt },
      200,
    );
    const sig = await t.prisma.signature.findFirstOrThrow();
    expect(sig.subjectId).toBe(x.saved.id);
  });

  it('refuses a small drawing that declares huge dimensions (memory exhaustion)', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const code = lastCode('+254711000801');
    // A well-formed PNG declaring 20000x20000 RGBA: tiny file, ~1.6 GB if decoded. Also the
    // bypass form: a 1x1 IHDR first and the huge one second (the renderer uses the last).
    const chunk = (type: string, data: Buffer = Buffer.alloc(0)) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, data, Buffer.alloc(4)]);
    };
    const ihdr = (w: number, h: number) => {
      const d = Buffer.alloc(13);
      d.writeUInt32BE(w, 0);
      d.writeUInt32BE(h, 4);
      d[8] = 8;
      d[9] = 6;
      return chunk('IHDR', d);
    };
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bomb = Buffer.concat([sig, ihdr(20_000, 20_000), chunk('IEND')]);
    const doubled = Buffer.concat([sig, ihdr(1, 1), ihdr(20_000, 20_000), chunk('IEND')]);
    for (const png of [doubled]) {
      const res = await post(
        owner,
        `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
        {
          code,
          typedName: 'Ivy Tenant',
          consent: true,
          baseVersion: x.saved.updatedAt,
          drawnSignature: png.toString('base64'),
        },
        422,
      );
      expect(res.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'drawnSignature' })]),
      );
    }
    const refused = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      {
        code,
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: x.saved.updatedAt,
        drawnSignature: bomb.toString('base64'),
      },
      422,
    );
    expect(refused.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'drawnSignature' })]),
    );
    expect(await t.prisma.signature.count()).toBe(0);
  });

  it('waits 7 days after staff change the tenant phone, and records the number as evidence', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');

    // Saving the same number is not a change.
    await t
      .http()
      .patch(`/api/v1/tenants/${x.tenantId}`)
      .set(auth(owner))
      .send({ phone: '0711000801' })
      .expect(200);
    expect(
      (await t.prisma.tenant.findUniqueOrThrow({ where: { id: x.tenantId } })).phoneChangedAt,
    ).toBeNull();

    // A new number blocks signing on the phone for 7 days, before any code is sent.
    await t
      .http()
      .patch(`/api/v1/tenants/${x.tenantId}`)
      .set(auth(owner))
      .send({ phone: '0711000802' })
      .expect(200);
    outbox.length = 0;
    const blocked = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`,
      {},
      409,
    );
    expect(blocked.error.code).toBe('TENANT_PHONE_RECENTLY_CHANGED');
    expect(blocked.error.message).toContain('portal');
    expect(outbox).toHaveLength(0);
    const signBlocked = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      { code: '123456', typedName: 'Ivy Tenant', consent: true, baseVersion: x.saved.updatedAt },
      409,
    );
    expect(signBlocked.error.code).toBe('TENANT_PHONE_RECENTLY_CHANGED');

    // Eight days later the tenant can sign; the evidence names the number and its age.
    const changedAt = new Date(Date.now() - 8 * 24 * 3_600_000);
    await t.prisma.tenant.update({
      where: { id: x.tenantId },
      data: { phoneChangedAt: changedAt },
    });
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      {
        code: lastCode('+254711000802'),
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: x.saved.updatedAt,
      },
      200,
    );
    const sig = await t.prisma.signature.findFirstOrThrow();
    expect(sig.phoneOnFileSince?.getTime()).toBe(changedAt.getTime());
    expect(sig.phoneHash).toBeTruthy();
    expect(sig.phoneHash).not.toContain('711000802');
    expect(sig.sentTo).toBe('+2547•••••802');
  });

  it('6. validates consent, typedName length, and drawnSignature PNG header and 100 KB limit with 422 on each field', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const code = lastCode('+254711000801');
    const signPath = `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`;

    const missingConsent = await post(
      owner,
      signPath,
      { code, typedName: 'Ivy Tenant', baseVersion: x.saved.updatedAt },
      422,
    );
    expect(missingConsent.error.details.map((d: any) => d.field)).toContain('consent');

    const falseConsent = await post(
      owner,
      signPath,
      { code, typedName: 'Ivy Tenant', consent: false, baseVersion: x.saved.updatedAt },
      422,
    );
    expect(falseConsent.error.details.map((d: any) => d.field)).toContain('consent');

    const shortName = await post(
      owner,
      signPath,
      { code, typedName: ' I ', consent: true, baseVersion: x.saved.updatedAt },
      422,
    );
    expect(shortName.error.details.map((d: any) => d.field)).toContain('typedName');

    const notPng = await post(
      owner,
      signPath,
      {
        code,
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: x.saved.updatedAt,
        drawnSignature: Buffer.from('not-a-png-file').toString('base64'),
      },
      422,
    );
    expect(notPng.error.details.map((d: any) => d.field)).toContain('drawnSignature');

    const tooLargePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(100 * 1024 + 10),
    ]).toString('base64');
    const overLimit = await post(
      owner,
      signPath,
      {
        code,
        typedName: 'Ivy Tenant',
        consent: true,
        baseVersion: x.saved.updatedAt,
        drawnSignature: tooLargePng,
      },
      422,
    );
    expect(overLimit.error.details.map((d: any) => d.field)).toContain('drawnSignature');
  });

  it('7, 8 & 9. encrypts drawn signature at rest without leaking it, blocks duplicate code requests (409), and supersedes on reopen', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const code1 = lastCode('+254711000801');
    const pngB64 = VALID_PNG.toString('base64');

    const signed1 = (
      await post(
        owner,
        `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
        {
          code: code1,
          typedName: 'Ivy Tenant',
          consent: true,
          baseVersion: x.saved.updatedAt,
          drawnSignature: pngB64,
        },
        200,
      )
    ).data;

    expect(signed1.signature.hasDrawing).toBe(true);
    expect(JSON.stringify(signed1)).not.toContain(pngB64);

    const listed = (await get(owner, `/tenancies/${x.ty.id}/inspections`)).data;
    expect(listed[0].signature.hasDrawing).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(pngB64);

    // 7. Encrypted column does not contain PNG bytes and decrypts to the drawing, re-encoded
    //    by sharp (the bytes sent from the phone are never stored or rendered as-is).
    const sig1 = await t.prisma.signature.findFirstOrThrow({
      where: { subjectId: x.saved.id },
    });
    expect(sig1.drawnSignatureEnc).not.toBeNull();
    const rawCiphertext = Buffer.from(sig1.drawnSignatureEnc!);
    expect(rawCiphertext.includes(VALID_PNG)).toBe(false);
    expect(rawCiphertext.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    const cipher = t.app.get(FieldCipher);
    const decrypted = decryptSignatureDrawing(cipher, sig1.drawnSignatureEnc!, orgId);
    const stored = await sharp(decrypted).metadata();
    expect([stored.format, stored.width, stored.height]).toEqual(['png', 1, 1]);
    expect(rawCiphertext.includes(decrypted)).toBe(false);

    // 8. Already signed -> requesting another code gets 409 INSPECTION_SIGNED.
    const dupCode = await post(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`,
      {},
      409,
    );
    expect(dupCode.error.code).toBe('INSPECTION_SIGNED');

    const lockedPdfBytes = await getPdfBuffer(
      owner,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/pdf`,
    );

    // 9. Reopen and save -> signature gets supersededAt, tenantAcknowledgedAt cleared, live PDF rendered, can sign again.
    const reopened = (
      await put(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN`, {
        inspectedOn: TODAY,
        reopen: true,
        items: [{ area: 'Kitchen', condition: 'FAIR', note: 'Updated note', photoUploadIds: [] }],
      })
    ).data;
    expect(reopened.tenantAcknowledgedAt).toBeNull();
    expect(reopened.signature).toBeNull();

    const afterReopenSig = await t.prisma.signature.findUniqueOrThrow({ where: { id: sig1.id } });
    expect(afterReopenSig.supersededAt).not.toBeNull();

    const livePdfBytes = await getPdfBuffer(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/pdf`);
    expect(Buffer.compare(livePdfBytes, lockedPdfBytes)).not.toBe(0);

    // Sign again -> two rows total, one current.
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    const code2 = lastCode('+254711000801');
    const signed2 = (
      await post(
        owner,
        `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
        {
          code: code2,
          typedName: 'Ivy Tenant II',
          consent: true,
          baseVersion: reopened.updatedAt,
        },
        200,
      )
    ).data;
    expect(signed2.signature.typedName).toBe('Ivy Tenant II');

    const allSigs = await t.prisma.signature.findMany({
      where: { subjectId: x.saved.id },
      orderBy: { signedAt: 'asc' },
    });
    expect(allSigs).toHaveLength(2);
    expect(allSigs[0]!.supersededAt).not.toBeNull();
    expect(allSigs[1]!.supersededAt).toBeNull();
  });

  it('10 & 11. enforces tenancies:update (403), cross-org 404, and code request rate limit (429)', async () => {
    const x = await seedTenancyWithInspection('MOVE_IN');

    // Create a view-only role with tenancies:view only.
    const viewerRole = (
      await post(owner, '/roles', {
        name: 'Tenancy Viewer',
        permissions: ['tenancies:view'],
      })
    ).data;
    await post(owner, '/users/invitations', {
      firstName: 'Vera',
      lastName: 'Viewer',
      email: 'viewer@example.invalid',
      roleId: viewerRole.id,
    });
    const viewer = await acceptInvite(t, 'viewer@example.invalid');

    await post(viewer, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 403);
    await post(
      viewer,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      { code: '123456', typedName: 'Ivy Tenant', consent: true, baseVersion: x.saved.updatedAt },
      403,
    );

    // Another organisation's tenancy -> 404.
    await post(other, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 404);
    await post(
      other,
      `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign`,
      { code: '123456', typedName: 'Ivy Tenant', consent: true, baseVersion: x.saved.updatedAt },
      404,
    );
    await get(other, `/tenancies/${x.ty.id}/inspections/areas?kind=MOVE_IN`, 404);

    // 11. Rate limit: 5 per 10 minutes per inspection succeed, 6th gets 429.
    for (let n = 0; n < 5; n++) {
      await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 202);
    }
    await post(owner, `/tenancies/${x.ty.id}/inspections/MOVE_IN/sign/code`, {}, 429);
  });

  it('12, 13 & 14. tenant portal signature summary + idempotent acknowledge, previous-tenancy areas, and move-out PDF comparison', async () => {
    // 13a. Unit with no inspections -> DEFAULT_AREAS.
    const p = (await post(owner, '/properties', { name: 'Area Court', code: 'ARC' })).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'A1', rentAmount: 2_000_000 })
    ).data;
    const ty1 = (
      await post(owner, '/tenancies', {
        unitId: u.id,
        tenant: { firstName: 'First', lastName: 'Tenant', phone: '0711000811' },
        startDate: '2026-01-01',
        issueMoveInInvoice: false,
      })
    ).data;

    const initialAreas = (await get(owner, `/tenancies/${ty1.id}/inspections/areas?kind=MOVE_IN`))
      .data;
    expect(initialAreas).toEqual({ areas: [...DEFAULT_AREAS], source: 'DEFAULT' });

    // Save move-in and move-out on ty1 (14: move-out PDF with move-in present, unsigned & signed).
    await put(owner, `/tenancies/${ty1.id}/inspections/MOVE_IN`, {
      inspectedOn: '2026-01-02',
      items: [
        { area: 'Balcony', condition: 'GOOD', photoUploadIds: [] },
        { area: 'Pantry', condition: 'GOOD', photoUploadIds: [] },
      ],
    });
    const moveOutSaved = (
      await put(owner, `/tenancies/${ty1.id}/inspections/MOVE_OUT`, {
        inspectedOn: TODAY,
        items: [
          { area: 'Balcony', condition: 'POOR', note: 'Railing loose', photoUploadIds: [] },
          { area: 'Pantry', condition: 'GOOD', photoUploadIds: [] },
        ],
      })
    ).data;

    // 14a. Unsigned move-out PDF with move-in comparison renders cleanly.
    const unsignedMoveOutPdf = await getPdfBuffer(
      owner,
      `/tenancies/${ty1.id}/inspections/MOVE_OUT/pdf`,
    );
    expect(unsignedMoveOutPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Link portal access for First Tenant to verify 12 & 14b.
    await post(owner, `/tenants/${ty1.tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone: '0711000811' }).expect(202);
    const tLogin = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '0711000811', code: lastCode('+254711000811') })
      .expect(200);
    const tenantSession: Session = {
      token: tLogin.body.data.accessToken,
      refreshCookie: null,
      body: tLogin.body.data,
    };

    // 14b. Sign MOVE_OUT and verify signed PDF + 12. Tenant portal signature summary & acknowledge no-op.
    await post(owner, `/tenancies/${ty1.id}/inspections/MOVE_OUT/sign/code`, {}, 202);
    const signCode = lastCode('+254711000811');
    const signedMoveOut = (
      await post(
        owner,
        `/tenancies/${ty1.id}/inspections/MOVE_OUT/sign`,
        {
          code: signCode,
          typedName: 'First Tenant',
          consent: true,
          baseVersion: moveOutSaved.updatedAt,
          drawnSignature: VALID_PNG.toString('base64'),
        },
        200,
      )
    ).data;

    const signedMoveOutPdf = await getPdfBuffer(
      owner,
      `/tenancies/${ty1.id}/inspections/MOVE_OUT/pdf`,
    );
    expect(signedMoveOutPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const portalList = (
      await get(tenantSession, `/tenant/accounts/${ty1.tenant.id}/tenancies/${ty1.id}/inspections`)
    ).data;
    const portalMoveOut = portalList.find((r: any) => r.kind === 'MOVE_OUT');
    expect(portalMoveOut.signature).toMatchObject({
      typedName: 'First Tenant',
      sentTo: '+2547•••••811',
      hasDrawing: true,
      witnessedBy: 'Olive Owner',
    });

    const ackBeforeCount = await t.prisma.auditLog.count({
      where: { orgId, action: 'inspection.acknowledge' },
    });
    const ackRes = (
      await post(
        tenantSession,
        `/tenant/accounts/${ty1.tenant.id}/tenancies/${ty1.id}/inspections/MOVE_OUT/acknowledge`,
        {},
        200,
      )
    ).data;
    expect(ackRes.tenantAcknowledgedAt).toBe(signedMoveOut.tenantAcknowledgedAt);
    expect(ackRes.signature.typedName).toBe('First Tenant');
    expect(
      await t.prisma.auditLog.count({ where: { orgId, action: 'inspection.acknowledge' } }),
    ).toBe(ackBeforeCount);

    // 13b. Move out ty1 and start a second tenancy on the same unit -> LAST_INSPECTION areas.
    await post(owner, `/tenancies/${ty1.id}/move-out`, { endDate: TODAY }, 200);
    const ty2 = (
      await post(owner, '/tenancies', {
        unitId: u.id,
        tenant: { firstName: 'Second', lastName: 'Tenant', phone: '0711000812' },
        startDate: TODAY,
        issueMoveInInvoice: false,
      })
    ).data;

    const inheritedAreas = (await get(owner, `/tenancies/${ty2.id}/inspections/areas?kind=MOVE_IN`))
      .data;
    expect(inheritedAreas).toEqual({
      areas: ['Balcony', 'Pantry'],
      source: 'LAST_INSPECTION',
    });
  });
});
