import { Inject, Injectable, Optional } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ALL_PERMISSIONS } from '../roles/permissions.js';
import { hashCode, randomToken, safeEqualHex, sha256 } from './crypto.js';
import { authContext, requireStepUp } from './decorators.js';
import { describeDevice } from './devices.js';
import { staffNeedsSecondCode } from './staff-two-factor.js';
import {
  checkTotp,
  isValidNormalisedRecoveryCode,
  newRecoveryCodes,
  newTotpSecret,
  normaliseRecoveryCode,
  otpauthUrl,
} from './totp.js';

export const TOTP_SETUP_TTL_MINUTES = 15;
export const TRUSTED_DEVICE_TTL_DAYS = 30;
export const CHALLENGE_MAX_ATTEMPTS = 5;
export const LOW_RECOVERY_CODES_THRESHOLD = 2;

const MIN = 60;
const DAY_MS = 24 * 3600 * 1000;
const EPOCH = new Date(0);

export type TwoFactorRequiredBy = 'NONE' | 'ORGANISATION' | 'KODIHQ';

export interface TwoFactorStatus {
  available: boolean;
  authenticator: { enabledAt: string } | null;
  recoveryCodesLeft: number;
  required: TwoFactorRequiredBy;
  trustedDevices: {
    id: string;
    device: string;
    createdAt: string;
    lastUsedAt: string;
    expiresAt: string;
  }[];
}

function totpContext(userId: string): string {
  return `user-totp:${userId}`;
}

@Injectable()
export class TwoFactorService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @Inject(ENV) private readonly env: Env,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /** Whether this user is active staff of an open organisation or a KodiHQ operator. */
  async isAvailableFor(user: {
    id: string;
    isPlatformAdmin: boolean;
    platformRole: string | null;
  }): Promise<boolean> {
    if (user.isPlatformAdmin || user.platformRole !== null) return true;
    const count = await this.prisma.membership.count({
      where: {
        userId: user.id,
        status: 'ACTIVE',
        organization: { status: { not: 'CLOSED' } },
      },
    });
    return count > 0;
  }

  /** Whether an active organisation membership requires a second code for this user. */
  async staffNeedSecondCode(userId: string): Promise<boolean> {
    const memberships = await this.prisma.membership.findMany({
      where: {
        userId,
        status: 'ACTIVE',
        organization: { status: { not: 'CLOSED' }, staffTwoFactor: { not: 'OFF' } },
      },
      select: {
        organization: { select: { staffTwoFactor: true } },
        role: { select: { permissions: true, systemKey: true } },
      },
    });
    return staffNeedsSecondCode(
      memberships.map((m) => ({
        rule: m.organization.staffTwoFactor,
        permissions: m.role.systemKey === 'OWNER' ? [...ALL_PERMISSIONS] : m.role.permissions,
      })),
    );
  }

  private async requiredByFor(user: {
    id: string;
    isPlatformAdmin: boolean;
    platformRole: string | null;
  }): Promise<TwoFactorRequiredBy> {
    const isOperator = user.isPlatformAdmin || user.platformRole !== null;
    if (isOperator) {
      const settings = await this.prisma.platformSettings.findUnique({ where: { id: 1 } });
      return settings?.requireAdminTwoFactor ? 'KODIHQ' : 'NONE';
    }
    if (await this.staffNeedSecondCode(user.id)) return 'ORGANISATION';
    return 'NONE';
  }

  private assertEligible(available: boolean): void {
    if (!available) {
      throw AppError.forbidden(
        'TWO_FACTOR_NOT_AVAILABLE',
        'Two-step sign-in with an authenticator app is only available to organisation and KodiHQ staff.',
      );
    }
  }

  private hashRecovery(userId: string, normalisedCode: string): string {
    return hashCode(this.env.JWT_SECRET, normalisedCode, `recovery:${userId}`);
  }

  /** `GET /me/two-factor`: never includes secrets, otpauth URLs, recovery codes or device tokens. */
  async getStatus(userId: string): Promise<TwoFactorStatus> {
    const now = new Date();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        isPlatformAdmin: true,
        platformRole: true,
        twoFactorEnabledAt: true,
      },
    });
    const [available, required, recoveryCodesLeft, devices] = await Promise.all([
      this.isAvailableFor(user),
      this.requiredByFor(user),
      user.twoFactorEnabledAt
        ? this.prisma.recoveryCode.count({ where: { userId, usedAt: null } })
        : Promise.resolve(0),
      this.prisma.trustedDevice.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: now } },
        orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          userAgent: true,
          createdAt: true,
          lastUsedAt: true,
          expiresAt: true,
        },
      }),
    ]);

    return {
      available,
      authenticator: user.twoFactorEnabledAt
        ? { enabledAt: user.twoFactorEnabledAt.toISOString() }
        : null,
      recoveryCodesLeft,
      required,
      trustedDevices: devices.map((d) => ({
        id: d.id,
        device: describeDevice(d.userAgent),
        createdAt: d.createdAt.toISOString(),
        lastUsedAt: d.lastUsedAt.toISOString(),
        expiresAt: d.expiresAt.toISOString(),
      })),
    };
  }

  /** `POST /me/two-factor/authenticator` (requires step-up). Stores a 15-minute pending secret. */
  async startSetup(): Promise<{ secret: string; otpauthUrl: string; expiresAt: string }> {
    const { userId } = authContext();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        phone: true,
        isPlatformAdmin: true,
        platformRole: true,
        twoFactorEnabledAt: true,
      },
    });
    this.assertEligible(await this.isAvailableFor(user));
    requireStepUp();

    if (user.twoFactorEnabledAt !== null) {
      throw AppError.conflict(
        'An authenticator app is already turned on for this account.',
        'AUTHENTICATOR_ALREADY_ON',
      );
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + TOTP_SETUP_TTL_MINUTES * 60_000);
    const secret = newTotpSecret();
    const pendingEnc = this.cipher.encrypt(secret, totpContext(user.id));
    const accountLabel = user.email ?? user.phone ?? user.id;

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        totpPendingEnc: pendingEnc,
        totpPendingAt: now,
      },
    });

    return {
      secret,
      otpauthUrl: otpauthUrl(secret, accountLabel, 'KodiHQ'),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** `POST /me/two-factor/authenticator/confirm`: verifies code, activates TOTP and returns 10 recovery codes once. */
  async confirmSetup(rawCode: string): Promise<{ recoveryCodes: string[] }> {
    const { userId } = authContext();
    await this.rateLimit.hit({
      key: `two-factor-confirm:user:${userId}`,
      limit: 10,
      windowSeconds: 15 * MIN,
    });

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        isPlatformAdmin: true,
        platformRole: true,
        twoFactorEnabledAt: true,
        totpLastStep: true,
        totpPendingEnc: true,
        totpPendingAt: true,
      },
    });
    this.assertEligible(await this.isAvailableFor(user));

    if (user.twoFactorEnabledAt !== null) {
      throw AppError.conflict(
        'An authenticator app is already turned on for this account.',
        'AUTHENTICATOR_ALREADY_ON',
      );
    }

    const now = new Date();
    if (
      !user.totpPendingEnc ||
      !user.totpPendingAt ||
      now.getTime() - user.totpPendingAt.getTime() > TOTP_SETUP_TTL_MINUTES * 60_000
    ) {
      throw AppError.conflict(
        'That authenticator setup expired. Start again to get a fresh QR code.',
        'SETUP_EXPIRED',
      );
    }

    const secret = this.cipher.decrypt(user.totpPendingEnc, totpContext(user.id));
    const matchedStep = checkTotp(secret, rawCode, now.getTime(), user.totpLastStep);
    if (matchedStep === null) {
      throw AppError.fieldInvalid(
        'code',
        'That code didn’t match. Enter the current 6-digit code from your authenticator app.',
      );
    }

    const codes = newRecoveryCodes();
    const secretEnc = this.cipher.encrypt(secret, totpContext(user.id));

    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const activated = await tx.user.updateMany({
          where: { id: user.id, twoFactorEnabledAt: null },
          data: {
            totpSecretEnc: secretEnc,
            twoFactorEnabledAt: now,
            totpLastStep: matchedStep,
            totpPendingEnc: null,
            totpPendingAt: null,
          },
        });
        if (activated.count === 0) {
          throw AppError.conflict(
            'An authenticator app is already turned on for this account.',
            'AUTHENTICATOR_ALREADY_ON',
          );
        }
        await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
        await tx.recoveryCode.createMany({
          data: codes.map((c) => ({
            userId: user.id,
            codeHash: this.hashRecovery(user.id, normaliseRecoveryCode(c)),
          })),
        });
        await this.audit.record(
          {
            action: 'two_factor.enable',
            entity: 'user',
            entityId: user.id,
            actorId: user.id,
            orgId: null,
            after: { recoveryCodesIssued: codes.length },
          },
          tx,
        );
      }),
    );

    await this.rateLimit.reset(`two-factor-confirm:user:${user.id}`);
    return { recoveryCodes: codes };
  }

  /** `DELETE /me/two-factor/authenticator` (requires step-up). Always allowed for an authenticated user. */
  async disable(): Promise<void> {
    const { userId } = authContext();
    requireStepUp();

    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: {
            totpSecretEnc: null,
            twoFactorEnabledAt: null,
            totpLastStep: null,
            totpPendingEnc: null,
            totpPendingAt: null,
          },
        });
        await tx.recoveryCode.deleteMany({ where: { userId } });
        await tx.trustedDevice.deleteMany({ where: { userId } });
        await this.audit.record(
          {
            action: 'two_factor.disable',
            entity: 'user',
            entityId: userId,
            actorId: userId,
            orgId: null,
          },
          tx,
        );
      }),
    );
  }

  /** `POST /me/two-factor/recovery-codes` (requires step-up, authenticator on). Replaces all codes. */
  async regenerateRecoveryCodes(): Promise<{ recoveryCodes: string[] }> {
    const { userId } = authContext();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        isPlatformAdmin: true,
        platformRole: true,
        twoFactorEnabledAt: true,
      },
    });
    this.assertEligible(await this.isAvailableFor(user));
    requireStepUp();

    if (user.twoFactorEnabledAt === null) {
      throw AppError.conflict(
        'Turn on an authenticator app before making recovery codes.',
        'AUTHENTICATOR_OFF',
      );
    }

    const codes = newRecoveryCodes();
    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        await tx.recoveryCode.deleteMany({ where: { userId } });
        await tx.recoveryCode.createMany({
          data: codes.map((c) => ({
            userId,
            codeHash: this.hashRecovery(userId, normaliseRecoveryCode(c)),
          })),
        });
        await this.audit.record(
          {
            action: 'two_factor.recovery_codes',
            entity: 'user',
            entityId: userId,
            actorId: userId,
            orgId: null,
            after: { recoveryCodesIssued: codes.length },
          },
          tx,
        );
      }),
    );

    return { recoveryCodes: codes };
  }

  /** `DELETE /me/trusted-devices/:id`: revokes one remembered browser owned by `userId`. */
  async revokeTrustedDevice(userId: string, id: string): Promise<void> {
    const row = await this.prisma.trustedDevice.findFirst({
      where: { id, userId, revokedAt: null },
      select: { id: true },
    });
    if (!row) throw AppError.notFound('Remembered browser');

    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        await tx.trustedDevice.update({
          where: { id: row.id },
          data: { revokedAt: new Date() },
        });
        await this.audit.record(
          {
            action: 'two_factor.trusted_device_revoke',
            entity: 'user',
            entityId: userId,
            actorId: userId,
            orgId: null,
            after: { trustedDeviceId: row.id },
          },
          tx,
        );
      }),
    );
  }

  /** `DELETE /me/trusted-devices`: revokes all remembered browsers owned by `userId`. */
  async revokeAllTrustedDevices(userId: string): Promise<void> {
    const now = new Date();
    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const res = await tx.trustedDevice.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now },
        });
        await this.audit.record(
          {
            action: 'two_factor.trusted_device_revoke',
            entity: 'user',
            entityId: userId,
            actorId: userId,
            orgId: null,
            after: { all: true, count: res.count },
          },
          tx,
        );
      }),
    );
  }

  /** Silent revocation used when the user changes or resets their password. */
  async revokeTrustedDevicesOnPasswordChange(userId: string): Promise<void> {
    await this.prisma.trustedDevice.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Verifies an incoming `hodi_td` cookie for `userId`. Updates `lastUsedAt` when valid. */
  async verifyTrustedDeviceToken(userId: string, rawToken: string | undefined): Promise<boolean> {
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) return false;
    const now = new Date();
    const candidateHash = sha256(rawToken);
    const active = await this.prisma.trustedDevice.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true, tokenHash: true },
    });
    let matchedId: string | null = null;
    for (const d of active) {
      if (safeEqualHex(candidateHash, d.tokenHash)) {
        matchedId = d.id;
      }
    }
    if (!matchedId) return false;
    await this.prisma.trustedDevice.update({
      where: { id: matchedId },
      data: { lastUsedAt: now },
    });
    return true;
  }

  /** Creates a 30-day `TrustedDevice` row and returns the raw cookie token (never stored in DB). */
  async issueTrustedDevice(userId: string): Promise<{ rawToken: string; expiresAt: Date }> {
    const ctx = currentContext();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + TRUSTED_DEVICE_TTL_DAYS * DAY_MS);
    const rawToken = randomToken();
    await this.prisma.trustedDevice.create({
      data: {
        userId,
        tokenHash: sha256(rawToken),
        userAgent: ctx?.userAgent ?? null,
        ip: ctx?.ip ?? null,
        createdAt: now,
        lastUsedAt: now,
        expiresAt,
      },
    });
    return { rawToken, expiresAt };
  }

  /**
   * Verifies a 6-digit TOTP code against the user's confirmed secret and atomically advances
   * `totpLastStep` (shared across sign-in and step-up). Returns:
   * - `'matched'` when valid and atomically claimed;
   * - `'replayed_or_raced'` when the code matched a TOTP step in the ±1 window, but `step <= totpLastStep`
   *   or lost the atomic claim (must fail immediately with `INVALID_CODE`);
   * - `'no_match'` when the 6-digit code is not a TOTP match (caller may check a sent OTP).
   */
  async verifyTotp(
    user: { id: string; totpSecretEnc: Uint8Array; totpLastStep: number | null },
    digits: string,
  ): Promise<'matched' | 'replayed_or_raced' | 'no_match'> {
    const secret = this.cipher.decrypt(user.totpSecretEnc, totpContext(user.id));
    const nowMs = Date.now();
    const anyStep = checkTotp(secret, digits, nowMs, null);
    if (anyStep === null) return 'no_match';

    if (user.totpLastStep !== null && anyStep <= user.totpLastStep) {
      return 'replayed_or_raced';
    }

    const claimed = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        twoFactorEnabledAt: { not: null },
        OR: [{ totpLastStep: null }, { totpLastStep: { lt: anyStep } }],
      },
      data: { totpLastStep: anyStep },
    });
    return claimed.count === 1 ? 'matched' : 'replayed_or_raced';
  }

  /**
   * Constant-time check & single-use consumption of a recovery code for `userId`.
   * Sends an in-app notification if 2 or fewer unused codes remain afterwards.
   */
  async verifyAndConsumeRecoveryCode(userId: string, rawCode: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(rawCode);
    if (!isValidNormalisedRecoveryCode(normalised)) return false;

    const expectedHash = this.hashRecovery(userId, normalised);
    const unused = await this.prisma.recoveryCode.findMany({
      where: { userId, usedAt: null },
      select: { id: true, codeHash: true },
    });
    if (unused.length === 0) return false;

    let matchedId: string | null = null;
    for (const row of unused) {
      if (safeEqualHex(expectedHash, row.codeHash)) {
        matchedId = row.id;
      }
    }
    if (!matchedId) return false;

    const now = new Date();
    const consumed = await this.prisma.recoveryCode.updateMany({
      where: { id: matchedId, usedAt: null },
      data: { usedAt: now },
    });
    if (consumed.count === 0) return false;

    const remaining = await this.prisma.recoveryCode.count({
      where: { userId, usedAt: null },
    });
    if (remaining <= LOW_RECOVERY_CODES_THRESHOLD && this.notifications) {
      await this.notifications.notifyUser({
        userId,
        kind: 'RECOVERY_CODES_LOW',
        title:
          remaining === 0
            ? 'You have used your last recovery code'
            : `Only ${remaining} recovery ${remaining === 1 ? 'code' : 'codes'} left`,
        body: 'Open your account settings and make a new set of 10 recovery codes so you don’t get locked out if you lose your phone.',
        actionUrl: '/account?tab=password',
      });
    }

    return true;
  }

  /** Ensures a challenge hasn't already been used or exhausted its 5 attempts (without incrementing). */
  async assertChallengeAlive(jti: string): Promise<void> {
    const [used, attempts] = await Promise.all([
      this.prisma.rateLimitBucket.findUnique({
        where: { key_windowStart: { key: `2fa-challenge-used:${jti}`, windowStart: EPOCH } },
      }),
      this.prisma.rateLimitBucket.findUnique({
        where: { key_windowStart: { key: `2fa-challenge:${jti}`, windowStart: EPOCH } },
      }),
    ]);
    if (used || (attempts && attempts.count >= CHALLENGE_MAX_ATTEMPTS)) {
      throw this.invalidCodeError();
    }
  }

  /** Increments the challenge's attempt counter and rejects if used or > 5 attempts. */
  async claimChallengeAttempt(jti: string, challengeExpiresAt: Date): Promise<void> {
    const used = await this.prisma.rateLimitBucket.findUnique({
      where: { key_windowStart: { key: `2fa-challenge-used:${jti}`, windowStart: EPOCH } },
    });
    if (used) throw this.invalidCodeError();

    const key = `2fa-challenge:${jti}`;
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_buckets ("key", "windowStart", "count", "expiresAt")
      VALUES (${key}, ${EPOCH}, 1, ${challengeExpiresAt})
      ON CONFLICT ("key", "windowStart")
      DO UPDATE SET "count" = rate_limit_buckets."count" + 1
      RETURNING "count"`;
    if ((rows[0]?.count ?? 0) > CHALLENGE_MAX_ATTEMPTS) {
      throw this.invalidCodeError();
    }
  }

  /** Marks a challenge as single-use consumed; throws `INVALID_CODE` if a concurrent request beat it. */
  async consumeChallengeOnce(jti: string, challengeExpiresAt: Date): Promise<void> {
    const usedKey = `2fa-challenge-used:${jti}`;
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_buckets ("key", "windowStart", "count", "expiresAt")
      VALUES (${usedKey}, ${EPOCH}, 1, ${challengeExpiresAt})
      ON CONFLICT ("key", "windowStart") DO NOTHING
      RETURNING "count"`;
    if (rows.length === 0) {
      throw this.invalidCodeError();
    }
  }

  private invalidCodeError(): AppError {
    return AppError.unauthenticated(
      'INVALID_CODE',
      'That code is wrong or has expired. Please sign in again.',
    );
  }
}
