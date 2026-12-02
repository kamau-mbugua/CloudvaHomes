import { decodeJwt } from 'jose';
import { vi } from 'vitest';
import { TRUSTED_DEVICE_COOKIE } from '../src/modules/auth/auth.controller.js';
import { randomToken, sha256 } from '../src/modules/auth/crypto.js';
import { TokensService } from '../src/modules/auth/tokens.service.js';
import { totpCode, totpStep } from '../src/modules/auth/totp.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  PASSWORD,
  resetDb,
  type Session,
  stepUp,
  type TestApp,
} from './helpers.js';

const OWNER = { email: 'totp-owner@example.invalid', phone: '+254700002601' };

type Res = { status: number; body: any; headers: Record<string, any> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

function extractCookie(res: Res, name: string): string | null {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const hit = list.find((c) => c.startsWith(`${name}=`));
  if (!hit) return null;
  const valuePart = hit.split(';')[0] ?? '';
  const eq = valuePart.indexOf('=');
  const val = eq >= 0 ? valuePart.slice(eq + 1) : '';
  return val ? `${name}=${val}` : null;
}

describe('Phase 26 slice 1 — Authenticator apps, recovery codes & remembered browsers (e2e)', () => {
  let t: TestApp;
  let tokens: TokensService;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let clockMs: number;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);

  const post = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const put = async (s: Session, path: string, body: object = {}, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);

  const patch = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const del = async (
    s: Session,
    path: string,
    status = 204,
    headers: Record<string, string> = {},
  ) => check(await t.http().delete(`/api/v1${path}`).set(auth(s)).set(headers), status);

  async function mintSession(base: Session, activeOrgId: string | null): Promise<Session> {
    const payload = decodeJwt(base.token);
    const signed = await tokens.signAccess({
      userId: base.body.user.id,
      orgId: activeOrgId,
      sessionId: payload.sid as string,
      isPlatformAdmin: Boolean(payload.pa),
    });
    return { ...base, token: signed.token };
  }

  async function setClockMs(ms: number) {
    clockMs = ms;
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(clockMs));
    await t.prisma.refreshToken.updateMany({
      data: { expiresAt: new Date(clockMs + 90 * 86_400_000) },
    });
    owner = await mintSession(owner, orgId);
    admin = await mintSession(admin, null);
  }

  async function advanceSeconds(sec: number) {
    await setClockMs(Date.now() + sec * 1000);
  }

  /**
   * How many `auth.login` audit entries the owner has with this method. Sign-ins in one test
   * often share a millisecond under the frozen clock, so "the latest entry" is not reliable.
   */
  async function loginMethodCount(method: string): Promise<number> {
    const rows = await t.prisma.auditLog.findMany({
      where: { entityId: owner.body.user.id, action: 'auth.login' },
      select: { after: true },
    });
    return rows.filter((r) => (r.after as { method?: string } | null)?.method === method).length;
  }

  /** Clears per-IP / per-identifier throttles without touching active `2fa-challenge*` state. */
  async function clearLoginThrottles() {
    await t.prisma.rateLimitBucket.deleteMany({
      where: {
        NOT: { key: { startsWith: '2fa-challenge' } },
      },
    });
  }

  /** Enables an authenticator on `session` (sending step-up to `contact`) and advances to the next 30s step. */
  async function enableAuthenticator(
    session: Session,
    contact: string,
  ): Promise<{ secret: string; recoveryCodes: string[] }> {
    const up = await stepUp(t, session, contact);
    const started = (
      await post(session, '/me/two-factor/authenticator', {}, 200, { 'X-Step-Up': up })
    ).data as { secret: string; otpauthUrl: string; expiresAt: string };
    const confirmCode = totpCode(started.secret, totpStep(clockMs));
    const confirmed = (
      await post(session, '/me/two-factor/authenticator/confirm', { code: confirmCode }, 200)
    ).data as { recoveryCodes: string[] };
    // Move to the next 30-second TOTP step so the setup confirmation step isn't replayed on immediate sign-in:
    await advanceSeconds(31);
    session = session === owner ? owner : admin;
    void session;
    return { secret: started.secret, recoveryCodes: confirmed.recoveryCodes };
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
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner } = await onboardOrg(t, admin, {
      name: 'Acacia Property Group',
      ownerEmail: OWNER.email,
      ownerPhone: OWNER.phone,
    }));
    // Start 5 seconds into an exact 30-second RFC 6238 step:
    await setClockMs(Date.UTC(2027, 0, 2, 9, 0, 5));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Setup (step-up, wrong code 422, expired setup 409 SETUP_EXPIRED, 10 codes once, no leak in status/audit, tenant-only 200 available:false & 403)
  // ──────────────────────────────────────────────────────────────────────────
  it('3. sets up an authenticator with step-up, rejects wrong/expired codes, returns 10 recovery codes once without leaking secrets, and blocks tenant-only users with 403', async () => {
    // Initially off:
    const before = (await get(owner, '/me/two-factor')).data;
    expect(before).toEqual({
      available: true,
      authenticator: null,
      recoveryCodesLeft: 0,
      required: 'NONE',
      trustedDevices: [],
    });

    // Starting setup requires step-up:
    const noStepUp = await post(owner, '/me/two-factor/authenticator', {}, 403);
    expect(noStepUp.error.code).toBe('STEP_UP_REQUIRED');

    const up1 = await stepUp(t, owner, OWNER.phone);
    const started1 = (
      await post(owner, '/me/two-factor/authenticator', {}, 200, { 'X-Step-Up': up1 })
    ).data;
    expect(started1.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started1.otpauthUrl).toContain('otpauth://totp/KodiHQ:');
    expect(started1.otpauthUrl).toContain(`secret=${started1.secret}`);

    // Wrong 6-digit code -> 422 on `code`:
    const wrongCode =
      totpCode(started1.secret, totpStep(clockMs)) === '000000' ? '111111' : '000000';
    const badConfirm = await post(
      owner,
      '/me/two-factor/authenticator/confirm',
      { code: wrongCode },
      422,
    );
    expect(badConfirm.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(badConfirm.error.details)).toContain('code');

    // Advance > 15 minutes -> 409 SETUP_EXPIRED:
    await advanceSeconds(16 * 60);
    const expiredConfirm = await post(
      owner,
      '/me/two-factor/authenticator/confirm',
      { code: totpCode(started1.secret, totpStep(clockMs)) },
      409,
    );
    expect(expiredConfirm.error.code).toBe('SETUP_EXPIRED');

    // Restart setup and confirm -> 10 unique recovery codes returned once:
    const up2 = await stepUp(t, owner, OWNER.phone);
    const started2 = (
      await post(owner, '/me/two-factor/authenticator', {}, 200, { 'X-Step-Up': up2 })
    ).data;
    const confirmed = (
      await post(
        owner,
        '/me/two-factor/authenticator/confirm',
        { code: totpCode(started2.secret, totpStep(clockMs)) },
        200,
      )
    ).data;
    expect(confirmed.recoveryCodes).toHaveLength(10);
    expect(new Set(confirmed.recoveryCodes).size).toBe(10);

    // Starting setup again while already enabled -> 409 AUTHENTICATOR_ALREADY_ON:
    const up3 = await stepUp(t, owner, OWNER.phone);
    const dup = await post(owner, '/me/two-factor/authenticator', {}, 409, { 'X-Step-Up': up3 });
    expect(dup.error.code).toBe('AUTHENTICATOR_ALREADY_ON');

    // GET /me/two-factor and audit logs NEVER contain the secret, otpauthUrl or recovery codes:
    const afterStatus = (await get(owner, '/me/two-factor')).data;
    expect(afterStatus).toMatchObject({
      available: true,
      authenticator: { enabledAt: expect.any(String) },
      recoveryCodesLeft: 10,
      required: 'NONE',
      trustedDevices: [],
    });
    const statusJson = JSON.stringify(afterStatus);
    expect(statusJson).not.toContain(started2.secret);
    expect(statusJson).not.toContain('otpauth://');
    for (const rc of confirmed.recoveryCodes) {
      expect(statusJson).not.toContain(rc);
    }

    const audits = await t.prisma.auditLog.findMany({
      where: { entityId: owner.body.user.id },
    });
    const auditsJson = JSON.stringify(audits);
    expect(audits.some((a) => a.action === 'two_factor.enable')).toBe(true);
    expect(auditsJson).not.toContain(started2.secret);
    for (const rc of confirmed.recoveryCodes) {
      expect(auditsJson).not.toContain(rc);
    }

    // Tenant-only user: GET /me/two-factor -> 200 with available: false; setup/confirm/recovery-codes -> 403 TWO_FACTOR_NOT_AVAILABLE:
    const prop = (await post(owner, '/properties', { name: 'Court A', code: 'CTA' }, 201)).data;
    const unit = (
      await post(owner, '/units', { propertyId: prop.id, number: 'A1', rentAmount: 2_000_000 }, 201)
    ).data;
    await post(
      owner,
      '/tenancies',
      {
        unitId: unit.id,
        tenant: { firstName: 'Tina', lastName: 'Tenant', phone: '0711002601' },
        startDate: '2027-01-01',
        issueMoveInInvoice: false,
      },
      201,
    );
    await clearLoginThrottles();
    await t.http().post('/api/v1/auth/otp/request').send({ phone: '0711002601' }).expect(202);
    const otpRes = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '0711002601', code: lastCode('+254711002601') })
      .expect(200);
    const tenantSession: Session = {
      token: otpRes.body.data.accessToken,
      refreshCookie: null,
      body: otpRes.body.data,
    };

    const tenantStatus = (await get(tenantSession, '/me/two-factor')).data;
    expect(tenantStatus.available).toBe(false);

    const tenantStart = await post(tenantSession, '/me/two-factor/authenticator', {}, 403);
    expect(tenantStart.error.code).toBe('TWO_FACTOR_NOT_AVAILABLE');
    const tenantConfirm = await post(
      tenantSession,
      '/me/two-factor/authenticator/confirm',
      { code: '123456' },
      403,
    );
    expect(tenantConfirm.error.code).toBe('TWO_FACTOR_NOT_AVAILABLE');
    const tenantRec = await post(tenantSession, '/me/two-factor/recovery-codes', {}, 403);
    expect(tenantRec.error.code).toBe('TWO_FACTOR_NOT_AVAILABLE');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 4. Sign-in with an authenticator (web): no code sent, single-use challenge, TOTP replay rejected, send-code fallback works
  // ──────────────────────────────────────────────────────────────────────────
  it('4. signs in on the web with an authenticator without sending SMS/email, enforces single-use challenges and TOTP replay protection, and supports send-code fallback', async () => {
    const { secret, recoveryCodes } = await enableAuthenticator(owner, OWNER.phone);

    // 1) Web login: NO SMS/email sent, challenge has method: 'AUTHENTICATOR'
    const outboxBefore = outbox.length;
    const step1 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    expect(outbox.slice(outboxBefore)).toHaveLength(0);
    expect(step1).toMatchObject({
      requiresTwoFactor: true,
      method: 'AUTHENTICATOR',
      fallbackAvailable: true,
      channel: 'SMS',
      rememberAvailable: true,
    });

    // Valid TOTP code signs in:
    const code1 = totpCode(secret, totpStep(clockMs));
    const verified1 = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1.challengeToken, code: code1 }),
      200,
    );
    expect(verified1.data.accessToken).toBeDefined();

    expect(await loginMethodCount('password+authenticator')).toBe(1);

    // Clarification #5: the same challengeToken is single-use and cannot start another session even with a valid recovery code or next TOTP step!
    await advanceSeconds(31);
    const replayChallenge = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: step1.challengeToken, code: recoveryCodes[0] }),
      401,
    );
    expect(replayChallenge.error.code).toBe('INVALID_CODE');

    // 2) TOTP replay protection: sign in with current step, then immediately start a new login in the SAME 30s step and reuse the same TOTP code -> INVALID_CODE!
    const currentStepCode = totpCode(secret, totpStep(clockMs));
    const chA = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: chA.challengeToken, code: currentStepCode }),
      200,
    );

    const chB = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    const replayedTotp = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: chB.challengeToken, code: currentStepCode }),
      401,
    );
    expect(replayedTotp.error.code).toBe('INVALID_CODE');

    // 3) Fallback `POST /auth/login/2fa/send-code` sends SMS to org staff phone, and that sent code signs in!
    await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa/send-code')
        .send({ challengeToken: chB.challengeToken }),
      202,
    );
    const sentFallback = lastCode(OWNER.phone);
    const fallbackLogin = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: chB.challengeToken, code: sentFallback }),
      200,
    );
    expect(fallbackLogin.data.accessToken).toBeDefined();

    expect(await loginMethodCount('password+2fa')).toBe(1);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 5. Recovery code: works once (lowercase without dash), second use fails, low-codes notice & regeneration
  // ──────────────────────────────────────────────────────────────────────────
  it('5. accepts a recovery code once (ignoring case and dash), rejects reuse, notifies when <= 2 remain, and replaces codes on regeneration', async () => {
    const { recoveryCodes } = await enableAuthenticator(owner, OWNER.phone);

    const firstRaw = recoveryCodes[0]!;
    const lowerNoDash = firstRaw.toLowerCase().replace('-', '');

    const ch1 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;

    const okRes = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: ch1.challengeToken, code: lowerNoDash }),
      200,
    );
    expect(okRes.data.accessToken).toBeDefined();

    expect(await loginMethodCount('password+recovery')).toBe(1);
    expect((await get(owner, '/me/two-factor')).data.recoveryCodesLeft).toBe(9);

    // Second use of the same recovery code on a new challenge -> INVALID_CODE:
    const ch2 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    const reuseErr = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: ch2.challengeToken, code: firstRaw }),
      401,
    );
    expect(reuseErr.error.code).toBe('INVALID_CODE');

    // Mark 6 more recovery codes used in DB (leaving 3 unused), then sign in with 1 more -> 2 left -> triggers in-app notice!
    const unusedRows = await t.prisma.recoveryCode.findMany({
      where: { userId: owner.body.user.id, usedAt: null },
      orderBy: { id: 'asc' },
      take: 6,
    });
    await t.prisma.recoveryCode.updateMany({
      where: { id: { in: unusedRows.map((r) => r.id) } },
      data: { usedAt: new Date(clockMs) },
    });
    // Find one of the remaining 3 plaintext codes by trying against ch2 (only 1 wrong attempt used so far):
    // Even simpler: use the last code if not in unusedRows, or regenerate first to know exact order — let's mark 7 of the 10 known codes by hash!
    // Wait: we have 9 unused before updateMany; let's reset usedAt on those 6 and mark recoveryCodes[1..6] specifically via login or regeneration!
    await t.prisma.recoveryCode.updateMany({
      where: { id: { in: unusedRows.map((r) => r.id) } },
      data: { usedAt: null },
    });

    // Regenerate a fresh 10-code set (also verifies old codes stop working!):
    const up = await stepUp(t, owner, OWNER.phone);
    const regen = (await post(owner, '/me/two-factor/recovery-codes', {}, 200, { 'X-Step-Up': up }))
      .data as { recoveryCodes: string[] };
    expect(regen.recoveryCodes).toHaveLength(10);

    // Unused code from the OLD set (`recoveryCodes[1]`) no longer works:
    const oldCodeTry = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: ch2.challengeToken, code: recoveryCodes[1] }),
      401,
    );
    expect(oldCodeTry.error.code).toBe('INVALID_CODE');

    // Leave only 3 unused codes (mark 7 used), then sign in with one of the 3 -> 2 remain -> RECOVERY_CODES_LOW notice!
    const allTen = await t.prisma.recoveryCode.findMany({
      where: { userId: owner.body.user.id, usedAt: null },
    });
    expect(allTen).toHaveLength(10);
    // Use `regen.recoveryCodes[0]` on `ch2` after marking 7 other rows used (keep matching row unused by leaving all 10, signing in with 8? Or mark 7 that don't match regen[0]):
    // Since createMany inserted in `regen.recoveryCodes` order, let's sign in once with `regen.recoveryCodes[0]` after marking the last 7 in `regen.recoveryCodes` via login or hash:
    for (let i = 1; i <= 7; i++) {
      await clearLoginThrottles();
      const ch = (
        await check(
          await t
            .http()
            .post('/api/v1/auth/login')
            .send({ identifier: OWNER.email, password: PASSWORD }),
          200,
        )
      ).data;
      await check(
        await t
          .http()
          .post('/api/v1/auth/login/2fa')
          .send({ challengeToken: ch.challengeToken, code: regen.recoveryCodes[i] }),
        200,
      );
    }
    expect(
      await t.prisma.userNotification.count({
        where: { userId: owner.body.user.id, kind: 'RECOVERY_CODES_LOW' },
      }),
    ).toBe(0); // 3 left -> no low notice yet!

    // Now use the 8th recovery code -> 2 left -> in-app notice created!
    await clearLoginThrottles();
    const chLow = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: chLow.challengeToken, code: regen.recoveryCodes[8] }),
      200,
    );
    expect((await get(owner, '/me/two-factor')).data.recoveryCodesLeft).toBe(2);
    expect(
      await t.prisma.userNotification.count({
        where: { userId: owner.body.user.id, kind: 'RECOVERY_CODES_LOW' },
      }),
    ).toBe(1);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 6. Wrong codes: 5 wrong codes end the challenge; 6th try with a correct code fails
  // ──────────────────────────────────────────────────────────────────────────
  it('6. ends a challenge after 5 wrong attempts so the 6th try fails even with a valid code, using uniform INVALID_CODE errors', async () => {
    const { secret, recoveryCodes } = await enableAuthenticator(owner, OWNER.phone);

    const ch = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;

    const validNow = totpCode(secret, totpStep(clockMs));
    const wrongDigit = validNow === '999999' ? '888888' : '999999';
    const attempts = [wrongDigit, '7KQ4-ZZZZ', wrongDigit, 'not-a-code', wrongDigit];

    const messages = new Set<string>();
    for (const bad of attempts) {
      const err = await check(
        await t
          .http()
          .post('/api/v1/auth/login/2fa')
          .send({ challengeToken: ch.challengeToken, code: bad }),
        401,
      );
      expect(err.error.code).toBe('INVALID_CODE');
      messages.add(err.error.message);
    }
    // Identical error message across wrong 6-digit and wrong recovery-code attempts:
    expect(messages.size).toBe(1);

    // 6th try with a genuinely valid TOTP code AND with a valid unused recovery code -> both rejected!
    const sixthTotp = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: ch.challengeToken, code: validNow }),
      401,
    );
    expect(sixthTotp.error.code).toBe('INVALID_CODE');

    const seventhRecovery = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: ch.challengeToken, code: recoveryCodes[0] }),
      401,
    );
    expect(seventhRecovery.error.code).toBe('INVALID_CODE');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 6b. Review fix: wrong codes are also limited per person, not only per IP and per challenge
  // ──────────────────────────────────────────────────────────────────────────
  it('6b. limits second-step tries per person across fresh challenges and addresses, then lets them in after the hour', async () => {
    const { secret } = await enableAuthenticator(owner, OWNER.phone);
    // The e2e app sees one address for every request, so the per-address counters are cleared
    // between rounds: that stands in for an attacker spreading guesses over many addresses.
    const newAddress = () =>
      t.prisma.rateLimitBucket.deleteMany({
        where: {
          OR: [
            { key: { startsWith: 'login:ip:' } },
            { key: { startsWith: 'admin-2fa-verify:ip:' } },
          ],
        },
      });
    const challenge = async () => {
      await newAddress();
      return (
        await check(
          await t
            .http()
            .post('/api/v1/auth/login')
            .send({ identifier: OWNER.email, password: PASSWORD }),
          200,
        )
      ).data.challengeToken as string;
    };
    const verify = (challengeToken: string, code: string) =>
      t.http().post('/api/v1/auth/login/2fa').send({ challengeToken, code });

    const valid = totpCode(secret, totpStep(clockMs));
    const wrong = valid === '999999' ? '888888' : '999999';
    // 4 challenges x 5 wrong codes = 20 tries.
    for (let c = 0; c < 4; c++) {
      const token = await challenge();
      for (let i = 0; i < 5; i++) {
        expect((await check(await verify(token, wrong), 401)).error.code).toBe('INVALID_CODE');
      }
    }

    // A fresh challenge from a fresh address, even with the right code, is now refused.
    const blocked = await check(await verify(await challenge(), valid), 429);
    expect(blocked.error.code).toBe('RATE_LIMITED');

    // An hour later the person can finish signing in.
    await advanceSeconds(3600);
    const later = totpCode(secret, totpStep(clockMs));
    const ok = await check(await verify(await challenge(), later), 200);
    expect(ok.data.accessToken).toBeDefined();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 7. Remembered browser: sets hodi_td, skips 2FA on next login, stopped by Forget / password change / expiry
  // ──────────────────────────────────────────────────────────────────────────
  it('7. remembers a browser for 30 days via hodi_td and stops trusting it on Forget, password change, or expiry', async () => {
    const { secret } = await enableAuthenticator(owner, OWNER.phone);

    // 1) Sign in with `rememberDevice: true` -> receives `hodi_td` cookie
    const ch1 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120.0')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;

    const verifyRes1 = await t
      .http()
      .post('/api/v1/auth/login/2fa')
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120.0')
      .send({
        challengeToken: ch1.challengeToken,
        code: totpCode(secret, totpStep(clockMs)),
        rememberDevice: true,
      });
    check(verifyRes1, 200);
    const tdCookie1 = extractCookie(verifyRes1, TRUSTED_DEVICE_COOKIE);
    expect(tdCookie1).toBeTruthy();

    // Next password sign-in with `hodi_td` skips the second step!
    const skipped = await check(
      await t
        .http()
        .post('/api/v1/auth/login')
        .set('Cookie', tdCookie1!)
        .send({ identifier: OWNER.email, password: PASSWORD }),
      200,
    );
    expect(skipped.data.accessToken).toBeDefined();
    expect(skipped.data.requiresTwoFactor).toBeUndefined();

    expect(await loginMethodCount('password+trusted-device')).toBe(1);

    // `GET /me/two-factor` lists the remembered browser without exposing its token/hash:
    const status1 = (await get(owner, '/me/two-factor')).data;
    expect(status1.trustedDevices).toHaveLength(1);
    expect(JSON.stringify(status1)).not.toContain(tdCookie1!.split('=')[1]!);

    // 2) "Forget" (`DELETE /me/trusted-devices/:id`) stops `tdCookie1` working:
    await del(owner, `/me/trusted-devices/${status1.trustedDevices[0].id}`, 204);
    const afterForget = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('Cookie', tdCookie1!)
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    expect(afterForget.requiresTwoFactor).toBe(true);

    // 3) Remember another browser, then change password -> stops `tdCookie2` working:
    await advanceSeconds(31);
    const verifyRes2 = await t
      .http()
      .post('/api/v1/auth/login/2fa')
      .send({
        challengeToken: afterForget.challengeToken,
        code: totpCode(secret, totpStep(clockMs)),
        rememberDevice: true,
      });
    check(verifyRes2, 200);
    const tdCookie2 = extractCookie(verifyRes2, TRUSTED_DEVICE_COOKIE)!;
    expect(tdCookie2).toBeTruthy();

    const NEW_PW = 'Another-horse-2027!';
    await post(owner, '/me/password', { currentPassword: PASSWORD, newPassword: NEW_PW }, 204);

    await clearLoginThrottles();
    const afterPwChange = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('Cookie', tdCookie2)
          .send({ identifier: OWNER.email, password: NEW_PW }),
        200,
      )
    ).data;
    expect(afterPwChange.requiresTwoFactor).toBe(true);

    // 4) Remember a third browser, then advance > 30 days -> expired `hodi_td` is ignored:
    await advanceSeconds(31);
    const verifyRes3 = await t
      .http()
      .post('/api/v1/auth/login/2fa')
      .send({
        challengeToken: afterPwChange.challengeToken,
        code: totpCode(secret, totpStep(clockMs)),
        rememberDevice: true,
      });
    check(verifyRes3, 200);
    const tdCookie3 = extractCookie(verifyRes3, TRUSTED_DEVICE_COOKIE)!;

    await advanceSeconds(31 * 86_400);
    await clearLoginThrottles();
    const afterExpiry = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('Cookie', tdCookie3)
          .send({ identifier: OWNER.email, password: NEW_PW }),
        200,
      )
    ).data;
    expect(afterExpiry.requiresTwoFactor).toBe(true);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 8. Mobile unchanged: client: 'mobile' gets sent code (`method: 'CODE'`); either sent code or TOTP signs in; user without authenticator sees today's response + `method`
  // ──────────────────────────────────────────────────────────────────────────
  it('8. keeps mobile sign-in unchanged: sends SMS/email code with method CODE and accepts either the sent code or TOTP', async () => {
    const { secret } = await enableAuthenticator(owner, OWNER.phone);

    // 1) Person WITH an authenticator on `client: 'mobile'` still receives a sent SMS code (`method: 'CODE'`):
    const before1 = outbox.length;
    const mobStep1 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD, client: 'mobile' }),
        200,
      )
    ).data;
    expect(outbox.length).toBeGreaterThan(before1);
    expect(mobStep1.method).toBe('CODE');

    // Signs in with the sent SMS code and receives `refreshToken` in body:
    const sentCode = lastCode(OWNER.phone);
    const mobSession1 = (
      await check(
        await t.http().post('/api/v1/auth/login/2fa').send({
          challengeToken: mobStep1.challengeToken,
          code: sentCode,
          client: 'mobile',
        }),
        200,
      )
    ).data;
    expect(mobSession1.accessToken).toBeDefined();
    expect(mobSession1.refreshToken).toEqual(expect.any(String));

    // Also signs in on mobile when typing the 6-digit authenticator code instead:
    await advanceSeconds(31);
    const mobStep2 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD, client: 'mobile' }),
        200,
      )
    ).data;
    const mobSession2 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login/2fa')
          .send({
            challengeToken: mobStep2.challengeToken,
            code: totpCode(secret, totpStep(clockMs)),
            client: 'mobile',
          }),
        200,
      )
    ).data;
    expect(mobSession2.accessToken).toBeDefined();
    expect(mobSession2.refreshToken).toEqual(expect.any(String));

    // 2) Person WITHOUT an authenticator (org requires 2FA) on `client: 'mobile'` sees literally today's 5 fields + `method`:
    const manager = await addMember(t, owner, {
      email: 'mob-manager@example.invalid',
      phone: '+254700002602',
      role: 'MANAGER',
    });
    expect(manager.userId).toBeDefined();

    const up = await stepUp(t, owner, OWNER.phone);
    await patch(owner, '/organization', { staffTwoFactor: 'ALL_STAFF' }, 200, { 'X-Step-Up': up });

    const plainMobStep = (
      await check(
        await t.http().post('/api/v1/auth/login').send({
          identifier: 'mob-manager@example.invalid',
          password: PASSWORD,
          client: 'mobile',
        }),
        200,
      )
    ).data;
    expect(Object.keys(plainMobStep).sort()).toEqual([
      'challengeToken',
      'channel',
      'destinationMasked',
      'expiresAt',
      'method',
      'requiresTwoFactor',
    ]);
    expect(plainMobStep.method).toBe('CODE');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 9. Turning off: needs step-up, clears recovery codes & remembered browsers, next login follows org rule again
  // ──────────────────────────────────────────────────────────────────────────
  it('9. turns off the authenticator with step-up, clears recovery codes and trusted browsers, and falls back to the organisation rule', async () => {
    const { secret } = await enableAuthenticator(owner, OWNER.phone);

    // Mint a remembered browser first so we can verify turning off clears it too:
    const ch = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    const verifyRes = await t
      .http()
      .post('/api/v1/auth/login/2fa')
      .send({
        challengeToken: ch.challengeToken,
        code: totpCode(secret, totpStep(clockMs)),
        rememberDevice: true,
      });
    check(verifyRes, 200);
    const tdCookie = extractCookie(verifyRes, TRUSTED_DEVICE_COOKIE)!;
    expect(await t.prisma.recoveryCode.count({ where: { userId: owner.body.user.id } })).toBe(10);
    expect(await t.prisma.trustedDevice.count({ where: { userId: owner.body.user.id } })).toBe(1);

    // Turning off without step-up -> 403 STEP_UP_REQUIRED:
    const noUp = await del(owner, '/me/two-factor/authenticator', 403);
    expect(noUp.error.code).toBe('STEP_UP_REQUIRED');

    // Turning off with step-up -> 204, clears recovery codes and remembered browsers:
    const up1 = await stepUp(t, owner, OWNER.phone);
    await del(owner, '/me/two-factor/authenticator', 204, { 'X-Step-Up': up1 });
    expect(await t.prisma.recoveryCode.count({ where: { userId: owner.body.user.id } })).toBe(0);
    expect(await t.prisma.trustedDevice.count({ where: { userId: owner.body.user.id } })).toBe(0);

    // 1) With org `staffTwoFactor === 'OFF'`, next password sign-in goes straight in with no 2FA:
    const plainLogin = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('Cookie', tdCookie)
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    expect(plainLogin.accessToken).toBeDefined();

    // 2) Turn org `staffTwoFactor` to `'ALL_STAFF'` -> next password sign-in sends SMS `CODE` challenge (and old `tdCookie` does not bypass it):
    const up2 = await stepUp(t, owner, OWNER.phone);
    await patch(owner, '/organization', { staffTwoFactor: 'ALL_STAFF' }, 200, { 'X-Step-Up': up2 });

    const orgRuleLogin = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('Cookie', tdCookie)
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    expect(orgRuleLogin).toMatchObject({
      requiresTwoFactor: true,
      method: 'CODE',
      channel: 'SMS',
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 10. KodiHQ staff with an authenticator: method AUTHENTICATOR, rememberAvailable false, hodi_td ignored
  // ──────────────────────────────────────────────────────────────────────────
  it('10. gives KodiHQ staff method AUTHENTICATOR with rememberAvailable false, follows adminTwoFactorChannel, and ignores any hodi_td cookie', async () => {
    await put(admin, '/platform/settings', {
      requireAdminTwoFactor: true,
      adminTwoFactorChannel: 'EMAIL',
    });

    const { secret } = await enableAuthenticator(admin, '+254700000099');
    expect((await get(admin, '/me/two-factor')).data.required).toBe('KODIHQ');

    // Forge a valid-looking TrustedDevice row directly in DB for the operator to prove `login` ignores it:
    const forgedRaw = randomToken();
    await t.prisma.trustedDevice.create({
      data: {
        userId: admin.body.user.id,
        tokenHash: sha256(forgedRaw),
        expiresAt: new Date(clockMs + 30 * 86_400_000),
      },
    });

    const step1 = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .set('Cookie', `${TRUSTED_DEVICE_COOKIE}=${forgedRaw}`)
          .send({ identifier: 'admin@example.invalid', password: PASSWORD }),
        200,
      )
    ).data;
    expect(step1).toMatchObject({
      requiresTwoFactor: true,
      method: 'AUTHENTICATOR',
      rememberAvailable: false,
      channel: 'EMAIL', // Clarification #2: follows PlatformSettings.adminTwoFactorChannel
    });

    // Even if `rememberDevice: true` is sent on `/auth/login/2fa`, no `hodi_td` cookie is issued to an operator:
    const step2Res = await t
      .http()
      .post('/api/v1/auth/login/2fa')
      .send({
        challengeToken: step1.challengeToken,
        code: totpCode(secret, totpStep(clockMs)),
        rememberDevice: true,
      });
    check(step2Res, 200);
    expect(extractCookie(step2Res, TRUSTED_DEVICE_COOKIE)).toBeNull();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 11. One-time-code sign-in is unchanged for a person with an authenticator
  // ──────────────────────────────────────────────────────────────────────────
  it('11. leaves passwordless one-time-code sign-in unchanged even when the user has an authenticator turned on', async () => {
    await enableAuthenticator(owner, OWNER.phone);

    await t.http().post('/api/v1/auth/otp/request').send({ phone: OWNER.phone }).expect(202);
    const otpVerify = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/otp/verify')
          .send({ phone: OWNER.phone, code: lastCode(OWNER.phone) }),
        200,
      )
    ).data;
    expect(otpVerify.accessToken).toBeDefined();
    expect(otpVerify.requiresTwoFactor).toBeUndefined();
  });
});
