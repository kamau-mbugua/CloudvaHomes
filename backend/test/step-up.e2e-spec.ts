import { decodeJwt } from 'jose';
import { vi } from 'vitest';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { STEP_UP_TRIES_PER_HOUR } from '../src/modules/auth/auth.service.js';
import { STEP_UP_TTL_SECONDS, TokensService } from '../src/modules/auth/tokens.service.js';
import { totpCode, totpStep } from '../src/modules/auth/totp.js';
import { addDays, periodOf } from '../src/modules/billing/billing-math.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  PASSWORD,
  resetDb,
  roleId,
  type Session,
  stepUp,
  type TestApp,
} from './helpers.js';

const OWNER = { email: 'stepup-owner@example.invalid', phone: '+254700002620' };
const EMAIL_ONLY = { email: 'stepup-email@example.invalid' };
const KES = (major: number) => major * 100;

type Res = { status: number; body: any; headers: Record<string, any> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Phase 26 slice 2 — Step-up with authenticator, 10-minute window & newly protected actions (e2e)', () => {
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

  /** Enables an authenticator on `session` and moves into the next 30-second TOTP step. */
  async function enableAuthenticator(session: Session, contact: string): Promise<string> {
    const up = await stepUp(t, session, contact);
    const started = (
      await post(session, '/me/two-factor/authenticator', {}, 200, { 'X-Step-Up': up })
    ).data as { secret: string };
    const code = totpCode(started.secret, totpStep(Date.now()));
    await post(session, '/me/two-factor/authenticator/confirm', { code }, 200);
    await advanceSeconds(31);
    return started.secret;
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
      name: 'Acacia Agency',
      kind: 'AGENCY',
      ownerEmail: OWNER.email,
      ownerPhone: OWNER.phone,
    }));
    // Start 5 seconds into a clean 30-second step:
    await setClockMs(Date.UTC(2027, 0, 3, 9, 0, 5));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 1. Options (`GET /auth/step-up`)
  // ──────────────────────────────────────────────────────────────────────────
  it('1. reports step-up options for SMS, EMAIL, authenticator-on, and no-contact users without leaking secrets', async () => {
    const withoutTotp = (await get(owner, '/auth/step-up')).data;
    expect(withoutTotp).toEqual({
      authenticator: false,
      codeChannel: 'SMS',
      destinationMasked: '+25470••••20',
    });

    // Email-only staff member -> EMAIL channel:
    const emailMember = await addMember(t, owner, { email: EMAIL_ONLY.email, role: 'MANAGER' });
    const emailOpts = (await get(emailMember, '/auth/step-up')).data;
    expect(emailOpts).toEqual({
      authenticator: false,
      codeChannel: 'EMAIL',
      destinationMasked: 'st••••••••••@example.invalid',
    });

    // Enable authenticator on owner -> authenticator: true, no secrets returned:
    const secret = await enableAuthenticator(owner, OWNER.phone);
    const withTotp = (await get(owner, '/auth/step-up')).data;
    expect(withTotp).toEqual({
      authenticator: true,
      codeChannel: 'SMS',
      destinationMasked: '+25470••••20',
    });
    expect(JSON.stringify(withTotp)).not.toContain(secret);

    // Clear both phone and email -> codeChannel: null, destinationMasked: null:
    await t.prisma.user.update({
      where: { id: owner.body.user.id },
      data: { phone: null, email: null },
    });
    const noContactOpts = (await get(owner, '/auth/step-up')).data;
    expect(noContactOpts).toEqual({
      authenticator: true,
      codeChannel: null,
      destinationMasked: null,
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 2. Authenticator code: grants step-up without sending SMS, refuses replay & sign-in code reuse
  // ──────────────────────────────────────────────────────────────────────────
  it('2. verifies an authenticator code without sending SMS/email, marks unused STEP_UP codes used by userId, and refuses replayed or sign-in-consumed codes', async () => {
    const secret = await enableAuthenticator(owner, OWNER.phone);

    // Pre-issue an unused STEP_UP code, then change the user's phone to prove cleanup matches by `userId`:
    await post(owner, '/auth/step-up/request', {}, 202);
    await t.prisma.user.update({
      where: { id: owner.body.user.id },
      data: { phone: '+254700002699' },
    });
    const unusedBefore = await t.prisma.otpCode.count({
      where: { userId: owner.body.user.id, purpose: 'STEP_UP', usedAt: null },
    });
    expect(unusedBefore).toBe(1);

    const outboxBefore = outbox.length;
    const code1 = totpCode(secret, totpStep(Date.now()));
    const verified = (await post(owner, '/auth/step-up/verify', { code: code1 }, 200)).data as {
      stepUpToken: string;
      expiresAt: string;
    };
    expect(outbox.length).toBe(outboxBefore);
    expect(verified.stepUpToken).toBeTruthy();

    // Unused STEP_UP OTP was marked used by `userId`:
    const unusedAfter = await t.prisma.otpCode.count({
      where: { userId: owner.body.user.id, purpose: 'STEP_UP', usedAt: null },
    });
    expect(unusedAfter).toBe(0);

    // Grant lets a newly protected action through:
    await post(
      owner,
      '/payment-channels',
      { kind: 'MPESA_PAYBILL', name: 'Totp Paybill', shortcode: '600261' },
      201,
      { 'X-Step-Up': verified.stepUpToken },
    );

    // Same authenticator code again in the same step -> exact wrong-code error:
    const replay = await post(owner, '/auth/step-up/verify', { code: code1 }, 401);
    expect(replay.error).toEqual({
      code: 'INVALID_CODE',
      message: 'That code is wrong or has expired. Request a new one.',
    });

    // Recovery codes are not accepted on `/auth/step-up/verify`:
    const recoveryAttempt = await post(owner, '/auth/step-up/verify', { code: '7KQ4-M2XD' }, 422);
    expect(recoveryAttempt.error.code).toBe('VALIDATION_FAILED');

    // Advance to the next 30s step, sign in with `password+authenticator`, then try that same code for step-up:
    await advanceSeconds(31);
    const loginStepCode = totpCode(secret, totpStep(Date.now()));
    const ch = (
      await check(
        await t
          .http()
          .post('/api/v1/auth/login')
          .send({ identifier: OWNER.email, password: PASSWORD }),
        200,
      )
    ).data;
    const signedInRes = await check(
      await t
        .http()
        .post('/api/v1/auth/login/2fa')
        .send({ challengeToken: ch.challengeToken, code: loginStepCode }),
      200,
    );
    const freshSession: Session = {
      token: signedInRes.data.accessToken,
      refreshCookie: null,
      body: signedInRes.data,
    };

    const crossReplay = await post(
      freshSession,
      '/auth/step-up/verify',
      { code: loginStepCode },
      401,
    );
    expect(crossReplay.error).toEqual({
      code: 'INVALID_CODE',
      message: 'That code is wrong or has expired. Request a new one.',
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Sent code still works for a person with an authenticator
  // ──────────────────────────────────────────────────────────────────────────
  it('3. still accepts a sent STEP_UP code when the person has an authenticator turned on', async () => {
    await enableAuthenticator(owner, OWNER.phone);

    await post(owner, '/auth/step-up/request', {}, 202);
    const sentCode = lastCode(OWNER.phone);

    const verified = (await post(owner, '/auth/step-up/verify', { code: sentCode }, 200)).data;
    expect(verified.stepUpToken).toBeTruthy();

    await post(
      owner,
      '/payment-channels',
      { kind: 'MPESA_TILL', name: 'Fallback Till', shortcode: '600263' },
      201,
      { 'X-Step-Up': verified.stepUpToken },
    );
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 4. 10-minute window: works at 9 minutes, refused at 11 minutes
  // ──────────────────────────────────────────────────────────────────────────
  it('4. issues a 10-minute step-up grant that works at 9 minutes and is refused at 11 minutes', async () => {
    expect(STEP_UP_TTL_SECONDS).toBe(600);
    const secret = await enableAuthenticator(owner, OWNER.phone);

    const issuedAtMs = Date.now();
    const verified = (
      await post(
        owner,
        '/auth/step-up/verify',
        { code: totpCode(secret, totpStep(issuedAtMs)) },
        200,
      )
    ).data as { stepUpToken: string; expiresAt: string };

    const expiresAtMs = new Date(verified.expiresAt).getTime();
    expect(expiresAtMs - issuedAtMs).toBeGreaterThanOrEqual(599_000);
    expect(expiresAtMs - issuedAtMs).toBeLessThanOrEqual(601_000);

    // At +9 minutes (540s): still valid
    await advanceSeconds(9 * 60);
    await post(
      owner,
      '/payment-channels',
      { kind: 'MPESA_PAYBILL', name: 'Nine Min Paybill', shortcode: '600264' },
      201,
      { 'X-Step-Up': verified.stepUpToken },
    );

    // At +11 minutes total (+120s more = 660s): expired -> 403 STEP_UP_REQUIRED
    await advanceSeconds(2 * 60);
    const expired = await post(
      owner,
      '/payment-channels',
      { kind: 'MPESA_PAYBILL', name: 'Eleven Min Paybill', shortcode: '600265' },
      403,
      { 'X-Step-Up': verified.stepUpToken },
    );
    expect(expired.error.code).toBe('STEP_UP_REQUIRED');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 5. Bound to the session
  // ──────────────────────────────────────────────────────────────────────────
  it('5. refuses a step-up grant from one session when presented in another session of the same person', async () => {
    const secondSession = await login(t, OWNER.email);
    const secondActive = (
      await post(secondSession, '/auth/switch-org', { organizationId: orgId }, 200)
    ).data;
    const ownerSession2: Session = {
      ...secondSession,
      token: secondActive.accessToken,
      body: secondActive,
    };

    const grantSession1 = await stepUp(t, owner, OWNER.phone);

    // Valid in session 1:
    await post(
      owner,
      '/payment-channels',
      { kind: 'MPESA_PAYBILL', name: 'Session One Paybill', shortcode: '600266' },
      201,
      { 'X-Step-Up': grantSession1 },
    );

    // Refused in session 2 of the same user:
    const crossSession = await post(
      ownerSession2,
      '/payment-channels',
      { kind: 'MPESA_PAYBILL', name: 'Session Two Paybill', shortcode: '600267' },
      403,
      { 'X-Step-Up': grantSession1 },
    );
    expect(crossSession.error.code).toBe('STEP_UP_REQUIRED');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 6. Rate limit: 10 wrong codes in an hour -> 429 even with a valid code; works an hour later; uniform error
  // ──────────────────────────────────────────────────────────────────────────
  it('6. rate-limits step-up/verify at 10 tries per hour per user, returns identical errors for wrong codes, and recovers after an hour', async () => {
    expect(STEP_UP_TRIES_PER_HOUR).toBe(10);
    const secret = await enableAuthenticator(owner, OWNER.phone);

    // Request a sent STEP_UP code too so we exercise both wrong-TOTP/replayed-TOTP and wrong-sent-OTP paths:
    await post(owner, '/auth/step-up/request', {}, 202);
    const sentCode = lastCode(OWNER.phone);

    // Consume the current step's TOTP code first (resets the verify counter on success), then advance?
    // Wait: let's test a replayed TOTP code AND wrong 6-digit codes within the 10 wrong tries!
    const usedTotp = totpCode(secret, totpStep(Date.now()));
    await post(owner, '/auth/step-up/verify', { code: usedTotp }, 200);

    // Re-issue a sent code after TOTP consumed the earlier one:
    await post(owner, '/auth/step-up/request', {}, 202);
    const sentCode2 = lastCode(OWNER.phone);
    await advanceSeconds(31);
    const validNextTotp = totpCode(secret, totpStep(Date.now()));
    const wrongSix =
      validNextTotp !== '111111' && sentCode !== '111111' && sentCode2 !== '111111'
        ? '111111'
        : '222222';

    const seenErrors = new Set<string>();
    // 5 replayed TOTP tries (`usedTotp` is 1 step behind, so in the ±1 window with `step <= totpLastStep` -> `replayed_or_raced`)
    // + 5 non-matching 6-digit tries (falls through to `otp.verify`):
    for (let i = 0; i < 10; i++) {
      const code = i < 5 ? usedTotp : wrongSix;
      const err = await post(owner, '/auth/step-up/verify', { code }, 401);
      expect(err.error.code).toBe('INVALID_CODE');
      seenErrors.add(JSON.stringify(err.error));
    }
    // Identical error payload across replayed authenticator codes and wrong sent codes:
    expect(seenErrors.size).toBe(1);

    // 11th try with a genuinely valid authenticator code -> 429 RATE_LIMITED!
    const eleventh = await post(owner, '/auth/step-up/verify', { code: validNextTotp }, 429);
    expect(eleventh.error.code).toBe('RATE_LIMITED');

    // One hour later -> works!
    await advanceSeconds(3601);
    const freshTotp = totpCode(secret, totpStep(Date.now()));
    const recovered = await post(owner, '/auth/step-up/verify', { code: freshTotp }, 200);
    expect(recovered.data.stepUpToken).toBeTruthy();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 7. No contact: authenticator works, `/request` answers 409 NO_CONTACT
  // ──────────────────────────────────────────────────────────────────────────
  it('7. lets a user with an authenticator and no phone or email verify with TOTP while request answers 409 NO_CONTACT', async () => {
    const secret = await enableAuthenticator(owner, OWNER.phone);
    await t.prisma.user.update({
      where: { id: owner.body.user.id },
      data: { phone: null, email: null },
    });

    const reqErr = await post(owner, '/auth/step-up/request', {}, 409);
    expect(reqErr.error.code).toBe('NO_CONTACT');

    // Wrong code without contact still returns the exact same INVALID_CODE error:
    const validTotp = totpCode(secret, totpStep(Date.now()));
    const badCode = validTotp === '000000' ? '999999' : '000000';
    const wrongNoContact = await post(owner, '/auth/step-up/verify', { code: badCode }, 401);
    expect(wrongNoContact.error).toEqual({
      code: 'INVALID_CODE',
      message: 'That code is wrong or has expired. Request a new one.',
    });

    // Valid TOTP code grants step-up:
    const okGrant = (await post(owner, '/auth/step-up/verify', { code: validTotp }, 200)).data;
    expect(okGrant.stepUpToken).toBeTruthy();

    await post(
      owner,
      '/payment-channels',
      { kind: 'MPESA_PAYBILL', name: 'No Contact Paybill', shortcode: '600268' },
      201,
      { 'X-Step-Up': okGrant.stepUpToken },
    );
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 8. Payment channels: create, update & delete rules
  // ──────────────────────────────────────────────────────────────────────────
  it('8. requires step-up when creating or changing payment-destination fields on channels, and leaves cash, non-destination edits, and delete unprompted', async () => {
    const ll = (
      await post(
        owner,
        '/landlords',
        { name: 'Channel Landlord', kind: 'INDIVIDUAL', phone: '0700002680' },
        201,
      )
    ).data;
    const prop = (
      await post(owner, '/properties', { name: 'Maple Court', code: 'MC', landlordId: ll.id }, 201)
    ).data;

    // Validation error on propertyIds still comes back as 422 before step-up:
    const badProp = await post(
      owner,
      '/payment-channels',
      {
        kind: 'MPESA_PAYBILL',
        name: 'Bad Prop Paybill',
        shortcode: '600800',
        propertyIds: ['00000000-0000-4000-8000-000000000099'],
      },
      422,
    );
    expect(badProp.error.code).toBe('VALIDATION_FAILED');

    // Creating paybill, till, and bank account without X-Step-Up -> 403 STEP_UP_REQUIRED:
    for (const body of [
      { kind: 'MPESA_PAYBILL', name: 'Main Paybill', shortcode: '600801' },
      { kind: 'MPESA_TILL', name: 'Shop Till', shortcode: '600802' },
      {
        kind: 'BANK_ACCOUNT',
        name: 'Rent Bank',
        bankName: 'Equity Bank',
        accountNumber: '0110220330',
        accountName: 'Acacia Collections',
      },
      { kind: 'CASH', name: 'Cash With Account', accountNumber: '998877' },
    ]) {
      const res = await post(owner, '/payment-channels', body, 403);
      expect(res.error.code).toBe('STEP_UP_REQUIRED');
    }

    // Creating cash (and cheque) without destination fields needs NO step-up:
    const cash = (
      await post(owner, '/payment-channels', { kind: 'CASH', name: 'Office Cash' }, 201)
    ).data;
    expect(cash.kind).toBe('CASH');
    const cheque = (
      await post(owner, '/payment-channels', { kind: 'CHEQUE', name: 'Office Cheque' }, 201)
    ).data;
    expect(cheque.kind).toBe('CHEQUE');

    // Creating paybill, till, and bank account WITH X-Step-Up -> 201:
    const up = await stepUp(t, owner, OWNER.phone);
    const paybill = (
      await post(
        owner,
        '/payment-channels',
        { kind: 'MPESA_PAYBILL', name: 'Main Paybill', shortcode: '600801' },
        201,
        { 'X-Step-Up': up },
      )
    ).data;
    const till = (
      await post(
        owner,
        '/payment-channels',
        { kind: 'MPESA_TILL', name: 'Shop Till', shortcode: '600802' },
        201,
        { 'X-Step-Up': up },
      )
    ).data;
    const bank = (
      await post(
        owner,
        '/payment-channels',
        {
          kind: 'BANK_ACCOUNT',
          name: 'Rent Bank',
          bankName: 'Equity Bank',
          accountNumber: '0110220330',
          accountName: 'Acacia Collections',
        },
        201,
        { 'X-Step-Up': up },
      )
    ).data;

    // Updating only name, status, or properties without X-Step-Up -> 200:
    await patch(
      owner,
      `/payment-channels/${paybill.id}`,
      { name: 'Renamed Paybill', status: 'INACTIVE', propertyIds: [prop.id] },
      200,
    );

    // "Updating" shortcode to its current value without X-Step-Up -> 200:
    await patch(owner, `/payment-channels/${paybill.id}`, { shortcode: '600801' }, 200);

    // Updating shortcode or accountNumber to a different value without X-Step-Up -> 403:
    expect(
      (await patch(owner, `/payment-channels/${paybill.id}`, { shortcode: '600999' }, 403)).error
        .code,
    ).toBe('STEP_UP_REQUIRED');
    expect(
      (await patch(owner, `/payment-channels/${bank.id}`, { accountNumber: '0999888777' }, 403))
        .error.code,
    ).toBe('STEP_UP_REQUIRED');

    // With X-Step-Up -> 200:
    const updatedPaybill = (
      await patch(owner, `/payment-channels/${paybill.id}`, { shortcode: '600999' }, 200, {
        'X-Step-Up': up,
      })
    ).data;
    expect(updatedPaybill.shortcode).toBe('600999');

    const updatedBank = (
      await patch(owner, `/payment-channels/${bank.id}`, { accountNumber: '0999888777' }, 200, {
        'X-Step-Up': up,
      })
    ).data;
    expect(updatedBank.accountNumber).toBe('0999888777');

    // Deleting works without X-Step-Up:
    await del(owner, `/payment-channels/${till.id}`, 204);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 9. Remittances: approve & pay ask for step-up after state & same-person checks
  // ──────────────────────────────────────────────────────────────────────────
  it('9. requires step-up for remittance approve and pay while preserving SAME_PERSON and state errors first', async () => {
    const today = formatDateOnly(new Date(Date.now()));
    const period = periodOf(today);
    const start = formatDateOnly(addDays(parseDateOnly(`${period}-01`), -35));

    const ll = (
      await post(
        owner,
        '/landlords',
        { name: 'Lucy Landlord', kind: 'INDIVIDUAL', phone: '0700002690' },
        201,
      )
    ).data;
    const prop = (
      await post(
        owner,
        '/properties',
        { name: 'Remit Heights', code: 'RH', landlordId: ll.id },
        201,
      )
    ).data;
    const unit = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'R1', rentAmount: KES(20_000) },
        201,
      )
    ).data;
    await post(
      owner,
      '/agreements',
      {
        landlordId: ll.id,
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 10,
        startDate: start,
      },
      201,
    );
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'Tim', lastName: 'Tenant', phone: '0711002691' },
          rentAmount: KES(20_000),
          startDate: start,
          billingDay: 1,
        },
        201,
      )
    ).data;
    await post(owner, '/invoices/run', { date: `${period}-01` }, 200);
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201)).data;
    await post(
      owner,
      '/payments',
      {
        tenantId: ty.tenant.id,
        channelId: cash.id,
        amount: KES(20_000),
        receivedAt: today,
        notifyTenant: false,
      },
      201,
    );

    const draft = (await post(owner, '/remittances', { landlordId: ll.id, period }, 201)).data;

    // Approving by the drafter WITHOUT X-Step-Up still returns 409 SAME_PERSON:
    expect((await post(owner, `/remittances/${draft.id}/approve`, {}, 409)).error.code).toBe(
      'SAME_PERSON',
    );
    // Paying a draft WITHOUT X-Step-Up still returns 409 REMITTANCE_STATE:
    expect(
      (
        await post(
          owner,
          `/remittances/${draft.id}/pay`,
          { method: 'BANK', reference: 'FT-DRAFT' },
          409,
        )
      ).error.code,
    ).toBe('REMITTANCE_STATE');

    // Create a second staff member with remittances permissions:
    const role = (
      await post(
        owner,
        '/roles',
        {
          name: 'Remittance Approver',
          permissions: ['remittances:view', 'remittances:approve', 'remittances:pay'],
        },
        201,
      )
    ).data;
    await post(
      owner,
      '/users/invitations',
      { firstName: 'Abe', lastName: 'Approver', email: 'abe-s2@example.invalid', roleId: role.id },
      201,
    );
    const abe = await acceptInvite(t, 'abe-s2@example.invalid');

    // `approve` by Abe without X-Step-Up -> 403 STEP_UP_REQUIRED; with it -> 200:
    expect((await post(abe, `/remittances/${draft.id}/approve`, {}, 403)).error.code).toBe(
      'STEP_UP_REQUIRED',
    );
    const abeUp = await stepUp(t, abe, 'abe-s2@example.invalid');
    const approved = (
      await post(abe, `/remittances/${draft.id}/approve`, {}, 200, { 'X-Step-Up': abeUp })
    ).data;
    expect(approved.status).toBe('APPROVED');

    // Future paidAt validation runs before step-up -> 422 without X-Step-Up:
    const tomorrow = formatDateOnly(addDays(parseDateOnly(today), 1));
    expect(
      (
        await post(
          abe,
          `/remittances/${draft.id}/pay`,
          { method: 'BANK', reference: 'FT-FUT', paidAt: tomorrow },
          422,
        )
      ).error.code,
    ).toBe('VALIDATION_FAILED');

    // `pay` without X-Step-Up -> 403 STEP_UP_REQUIRED; with it -> 200:
    expect(
      (await post(abe, `/remittances/${draft.id}/pay`, { method: 'BANK', reference: 'FT-OK' }, 403))
        .error.code,
    ).toBe('STEP_UP_REQUIRED');
    const paid = (
      await post(abe, `/remittances/${draft.id}/pay`, { method: 'BANK', reference: 'FT-OK' }, 200, {
        'X-Step-Up': abeUp,
      })
    ).data;
    expect(paid.status).toBe('PAID');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 10. Table-driven test: all 10 listed actions answer 403 STEP_UP_REQUIRED without X-Step-Up
  // ──────────────────────────────────────────────────────────────────────────
  it('10. answers 403 STEP_UP_REQUIRED without X-Step-Up across all 10 listed sensitive actions', async () => {
    const today = formatDateOnly(new Date(Date.now()));
    const period = periodOf(today);
    const start = formatDateOnly(addDays(parseDateOnly(`${period}-01`), -35));
    const ownerUp = await stepUp(t, owner, OWNER.phone);

    // Fixture setup (landlord, property, tenancy, paybill channel, custom role, team member, draft + approved remittances):
    const ll = (
      await post(
        owner,
        '/landlords',
        { name: 'Table Landlord', kind: 'INDIVIDUAL', phone: '0700002695' },
        201,
      )
    ).data;
    const prop = (
      await post(owner, '/properties', { name: 'Table Plaza', code: 'TP', landlordId: ll.id }, 201)
    ).data;
    const unit = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'T1', rentAmount: KES(15_000) },
        201,
      )
    ).data;
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'Tara', lastName: 'Tenant', phone: '0711002696' },
          rentAmount: KES(15_000),
          startDate: start,
          billingDay: 1,
        },
        201,
      )
    ).data;
    await post(owner, '/invoices/run', { date: `${period}-01` }, 200);
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash' }, 201)).data;
    await post(
      owner,
      '/payments',
      {
        tenantId: ty.tenant.id,
        channelId: cash.id,
        amount: KES(15_000),
        receivedAt: today,
        notifyTenant: false,
      },
      201,
    );

    const paybill = (
      await post(
        owner,
        '/payment-channels',
        { kind: 'MPESA_PAYBILL', name: 'Existing Paybill', shortcode: '600810' },
        201,
        { 'X-Step-Up': ownerUp },
      )
    ).data;

    const customRole = (
      await post(
        owner,
        '/roles',
        {
          name: 'Ops Role',
          permissions: ['remittances:view', 'remittances:approve', 'remittances:pay'],
        },
        201,
      )
    ).data;
    const caretakerRoleId = await roleId(t, owner, 'CARETAKER');
    const member = await addMember(t, owner, {
      email: 'member-s2@example.invalid',
      role: 'MANAGER',
    });

    // Invite approver `abe` so `draftRem` can be approved by someone other than `owner`:
    await post(
      owner,
      '/users/invitations',
      {
        firstName: 'Abe',
        lastName: 'Table',
        email: 'abe-table@example.invalid',
        roleId: customRole.id,
      },
      201,
    );
    const abe = await acceptInvite(t, 'abe-table@example.invalid');

    // Remittance 1 (for landlord 1): kept in DRAFT to test `remittance approve` by `abe`:
    const draftRem = (await post(owner, '/remittances', { landlordId: ll.id, period }, 201)).data;

    // Remittance 2 (for landlord 2): approved by `abe` so `remittance pay` and `payout send` are ready:
    const ll2 = (
      await post(
        owner,
        '/landlords',
        { name: 'Second Landlord', kind: 'INDIVIDUAL', phone: '0700002697' },
        201,
      )
    ).data;
    const prop2 = (
      await post(
        owner,
        '/properties',
        { name: 'Second Plaza', code: 'SP', landlordId: ll2.id },
        201,
      )
    ).data;
    const unit2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop2.id, number: 'S1', rentAmount: KES(12_000) },
        201,
      )
    ).data;
    const ty2 = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: unit2.id,
          tenant: { firstName: 'Sam', lastName: 'Tenant', phone: '0711002698' },
          rentAmount: KES(12_000),
          startDate: start,
          billingDay: 1,
        },
        201,
      )
    ).data;
    await post(owner, '/invoices/run', { date: `${period}-01` }, 200);
    await post(
      owner,
      '/payments',
      {
        tenantId: ty2.tenant.id,
        channelId: cash.id,
        amount: KES(12_000),
        receivedAt: today,
        notifyTenant: false,
      },
      201,
    );
    const approvedRem = (await post(owner, '/remittances', { landlordId: ll2.id, period }, 201))
      .data;
    const abeUp = await stepUp(t, abe, 'abe-table@example.invalid');
    await post(abe, `/remittances/${approvedRem.id}/approve`, {}, 200, { 'X-Step-Up': abeUp });

    const cases: Array<{
      name: string;
      session: Session;
      method: 'post' | 'put' | 'patch';
      path: string;
      body: object;
    }> = [
      {
        name: 'payout send',
        session: owner,
        method: 'post',
        path: `/remittances/${approvedRem.id}/send`,
        body: {},
      },
      {
        name: 'deposit refund send',
        session: owner,
        method: 'post',
        path: `/tenancies/${ty.id}/deposit-settlement/payout`,
        body: { to: 'TENANT_PHONE' },
      },
      {
        name: 'payout account (setB2c)',
        session: owner,
        method: 'put',
        path: '/payout-accounts/b2c',
        body: {
          name: 'Payouts',
          shortcode: '600900',
          environment: 'SANDBOX',
          initiatorName: 'apiop',
          consumerKey: 'b2c-consumer-key-1234',
          consumerSecret: 'b2c-consumer-secret-1234',
          securityCredential: 'b2c-security-credential-1234567890',
        },
      },
      {
        name: 'landlord payout details',
        session: owner,
        method: 'put',
        path: `/landlords/${ll.id}/payout`,
        body: { method: 'MPESA', phone: '0700002695' },
      },
      {
        name: 'Daraja settings',
        session: owner,
        method: 'put',
        path: `/payment-channels/${paybill.id}/daraja`,
        body: {
          environment: 'SANDBOX',
          consumerKey: 'daraja-consumer-key-1234',
          consumerSecret: 'daraja-consumer-secret-1234',
          passkey: 'daraja-passkey-1234',
        },
      },
      {
        name: 'role update',
        session: owner,
        method: 'patch',
        path: `/roles/${customRole.id}`,
        body: { permissions: ['remittances:view'] },
      },
      {
        name: "changing a team member's role",
        session: owner,
        method: 'patch',
        path: `/users/${member.userId}`,
        body: { roleId: caretakerRoleId },
      },
      {
        name: 'payment channel create (paybill)',
        session: owner,
        method: 'post',
        path: '/payment-channels',
        body: { kind: 'MPESA_PAYBILL', name: 'Table Paybill', shortcode: '600811' },
      },
      {
        name: 'remittance approve',
        session: abe,
        method: 'post',
        path: `/remittances/${draftRem.id}/approve`,
        body: {},
      },
      {
        name: 'remittance pay',
        session: abe,
        method: 'post',
        path: `/remittances/${approvedRem.id}/pay`,
        body: { method: 'BANK', reference: 'FT-TABLE' },
      },
    ];

    expect(cases).toHaveLength(10);
    for (const c of cases) {
      const res = await t.http()[c.method](`/api/v1${c.path}`).set(auth(c.session)).send(c.body);
      expect(res.status, `${c.name} status`).toBe(403);
      expect(res.body.error.code, `${c.name} error code`).toBe('STEP_UP_REQUIRED');
    }
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 11. Mobile unchanged: `request` then `verify` returns `{ stepUpToken, expiresAt }`
  // ──────────────────────────────────────────────────────────────────────────
  it('11. preserves exact request and verify response shapes for mobile step-up flows', async () => {
    const reqRes = await check(
      await t.http().post('/api/v1/auth/step-up/request').set(auth(owner)),
      202,
    );
    expect(reqRes).toEqual({ data: { sent: true } });

    const code = lastCode(OWNER.phone);
    const verRes = await check(
      await t.http().post('/api/v1/auth/step-up/verify').set(auth(owner)).send({ code }),
      200,
    );
    expect(Object.keys(verRes.data).sort()).toEqual(['expiresAt', 'stepUpToken']);
    expect(typeof verRes.data.stepUpToken).toBe('string');
    expect(typeof verRes.data.expiresAt).toBe('string');
  });
});
