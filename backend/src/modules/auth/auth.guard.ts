import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { currentContext, type RequestContext } from '../../common/context/request-context.js';
import { AppError } from '../../common/errors/app-error.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ALL_PERMISSIONS } from '../roles/permissions.js';
import { sha256 } from './crypto.js';
import {
  ALLOW_WHEN_MUST_CHANGE_PASSWORD,
  ALLOW_WHEN_SUSPENDED,
  ANY_PERMISSION,
  IS_PUBLIC,
  IS_PUBLIC_API,
  OWNER_ONLY,
  PLATFORM_ADMIN_ONLY,
  PLATFORM_OPERATOR_ONLY,
  REQUIRED_PERMISSIONS,
  REQUIRES_ORG,
} from './decorators.js';
import { SessionsService } from './sessions.service.js';
import { TokensService } from './tokens.service.js';

export const STEP_UP_HEADER = 'x-step-up';
export const API_KEY_PREFIX = 'khq_';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LAST_USED_STALE_MS = 60_000;

/**
 * Global guard: authenticates every non-@Public route, loads the caller's membership and
 * permissions from the database (so removals and role changes apply immediately, not when the
 * token expires), then enforces @RequireOrg / @RequirePermission / @PlatformAdminOnly.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
    private readonly sessions: SessionsService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { id?: string }>();
    const ctx = currentContext();
    if (!ctx) throw new Error('Request context missing — is requestContextMiddleware mounted?');
    // pino-http assigns the request id after our middleware ran; pick it up here.
    ctx.requestId = typeof req.id === 'string' ? req.id : ctx.requestId;

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const header = req.get('authorization');
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;

    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_API, targets)) {
      await this.authenticateApiKey(bearer, ctx);
    } else {
      if (!bearer) throw AppError.unauthenticated();
      if (bearer.startsWith(API_KEY_PREFIX)) {
        throw AppError.unauthenticated(
          'API_KEY_NOT_ALLOWED',
          'KodiHQ API keys can only be used on /api/public/v1 routes',
        );
      }
      await this.authenticateSession(bearer, req, targets, ctx);
    }

    if (
      this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN_ONLY, targets) &&
      !ctx.isPlatformAdmin
    ) {
      throw AppError.forbidden();
    }
    if (
      this.reflector.getAllAndOverride<boolean>(PLATFORM_OPERATOR_ONLY, targets) &&
      !ctx.platformRole
    ) {
      throw AppError.forbidden();
    }
    const ownerOnly = this.reflector.getAllAndOverride<boolean>(OWNER_ONLY, targets) ?? false;
    const required =
      this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS, targets) ?? [];
    const anyOf = this.reflector.getAllAndOverride<string[]>(ANY_PERMISSION, targets) ?? [];
    const needsOrg =
      ownerOnly ||
      required.length > 0 ||
      anyOf.length > 0 ||
      this.reflector.getAllAndOverride<boolean>(REQUIRES_ORG, targets);
    if (needsOrg && !ctx.orgId) {
      throw AppError.forbidden('NO_ACTIVE_ORGANIZATION', 'Choose an organisation first');
    }
    if (ownerOnly && !ctx.isOwner) {
      throw AppError.forbidden('OWNER_ONLY', 'Only an organisation owner can manage API keys');
    }
    if (required.some((p) => !ctx.permissions.has(p))) throw AppError.forbidden();
    if (
      ctx.orgStatus === 'SUSPENDED' &&
      !SAFE_METHODS.has(req.method) &&
      !ctx.isPlatformAdmin &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_WHEN_SUSPENDED, targets)
    ) {
      throw AppError.forbidden(
        'ORG_SUSPENDED',
        'Your KodiHQ account is read-only until the KodiHQ bill is paid. Tenants can still pay rent.',
      );
    }
    if (anyOf.length && !anyOf.some((p) => ctx.permissions.has(p))) throw AppError.forbidden();
    return true;
  }

  private async authenticateApiKey(bearer: string | null, ctx: RequestContext): Promise<void> {
    if (!bearer || !bearer.startsWith(API_KEY_PREFIX)) {
      throw AppError.unauthenticated(
        'API_KEY_REQUIRED',
        'Use a KodiHQ API key (Authorization: Bearer khq_...)',
      );
    }

    const apiKey = await this.prisma.apiKey.findUnique({
      where: { secretHash: sha256(bearer) },
      select: {
        id: true,
        orgId: true,
        name: true,
        scopes: true,
        createdById: true,
        lastUsedAt: true,
        revokedAt: true,
        organization: { select: { status: true } },
      },
    });

    if (!apiKey || apiKey.revokedAt !== null) {
      await this.rateLimit.hit({
        key: `apikey-fail:ip:${ctx.ip ?? 'unknown'}`,
        limit: 30,
        windowSeconds: 60,
      });
      throw AppError.unauthenticated('API_KEY_INVALID', 'Invalid KodiHQ API key');
    }

    const activeOwner =
      apiKey.organization.status === 'CLOSED'
        ? null
        : await this.prisma.membership.findFirst({
            where: {
              orgId: apiKey.orgId,
              userId: apiKey.createdById,
              status: 'ACTIVE',
              role: { systemKey: 'OWNER' },
              user: { status: 'ACTIVE' },
            },
            select: { id: true },
          });
    if (!activeOwner) {
      throw AppError.unauthenticated(
        'API_KEY_INACTIVE',
        'This KodiHQ API key is no longer active. Ask an organisation owner to create a new key.',
      );
    }

    await this.rateLimit.hit({
      key: `apikey:${apiKey.id}`,
      limit: 120,
      windowSeconds: 60,
    });

    ctx.userId = apiKey.createdById;
    ctx.sessionId = null;
    ctx.apiKeyId = apiKey.id;
    ctx.apiKeyName = apiKey.name;
    ctx.orgId = apiKey.orgId;
    ctx.orgStatus = apiKey.organization.status;
    ctx.isOwner = false;
    ctx.permissions = new Set(apiKey.scopes);
    ctx.propertyIds = null;
    ctx.activePropertyId = null;
    ctx.stepUpVerified = false;

    const now = new Date();
    const staleBefore = new Date(now.getTime() - LAST_USED_STALE_MS);
    if (!apiKey.lastUsedAt || apiKey.lastUsedAt < staleBefore) {
      await this.prisma.apiKey.updateMany({
        where: {
          id: apiKey.id,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: staleBefore } }],
        },
        data: { lastUsedAt: now },
      });
    }
  }

  private async authenticateSession(
    bearer: string,
    req: Request,
    targets: Parameters<Reflector['getAllAndOverride']>[1],
    ctx: RequestContext,
  ): Promise<void> {
    const claims = await this.tokens.verifyAccess(bearer);

    const user = await this.prisma.user.findUnique({
      where: { id: claims.userId },
      select: {
        id: true,
        status: true,
        isPlatformAdmin: true,
        platformRole: true,
        mustChangePassword: true,
      },
    });
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      !(await this.sessions.isSessionActive(claims.sessionId))
    ) {
      throw AppError.unauthenticated('SESSION_REVOKED', 'Please sign in again');
    }
    const effectiveRole = user.platformRole ?? (user.isPlatformAdmin ? 'SUPERADMIN' : null);
    ctx.userId = user.id;
    ctx.sessionId = claims.sessionId;
    ctx.platformRole = effectiveRole;
    ctx.isPlatformAdmin = effectiveRole === 'SUPERADMIN';

    if (
      user.mustChangePassword &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_WHEN_MUST_CHANGE_PASSWORD, targets)
    ) {
      throw AppError.forbidden(
        'PASSWORD_CHANGE_REQUIRED',
        'You must change your temporary password before continuing.',
      );
    }

    if (claims.orgId) {
      const membership = await this.prisma.membership.findFirst({
        where: {
          userId: user.id,
          orgId: claims.orgId,
          status: 'ACTIVE',
          organization: { status: { not: 'CLOSED' } },
        },
        select: {
          propertyIds: true,
          role: { select: { systemKey: true, permissions: true } },
          organization: { select: { status: true } },
        },
      });
      if (membership) {
        ctx.orgId = claims.orgId;
        ctx.orgStatus = membership.organization.status;
        ctx.isOwner = membership.role.systemKey === 'OWNER';
        ctx.permissions = new Set(ctx.isOwner ? ALL_PERMISSIONS : membership.role.permissions);
        // Owners always see everything; an empty list means "all properties".
        ctx.propertyIds =
          ctx.isOwner || membership.propertyIds.length === 0 ? null : membership.propertyIds;
        ctx.activePropertyId = claims.propertyId ?? null;
      }
    }

    const stepUp = req.get(STEP_UP_HEADER);
    if (stepUp) {
      ctx.stepUpVerified = await this.tokens.isValidStepUp(stepUp, user.id, claims.sessionId);
    }
  }
}
