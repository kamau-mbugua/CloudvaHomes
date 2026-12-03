import { SetMetadata } from '@nestjs/common';
import { currentContext, type RequestContext } from '../../common/context/request-context.js';
import { AppError } from '../../common/errors/app-error.js';

export const IS_PUBLIC = 'hodi:isPublic';
export const IS_PUBLIC_API = 'hodi:isPublicApi';
export const OWNER_ONLY = 'hodi:ownerOnly';
export const REQUIRED_PERMISSIONS = 'hodi:permissions';
export const ANY_PERMISSION = 'hodi:anyPermission';
export const REQUIRES_ORG = 'hodi:requiresOrg';
export const PLATFORM_ADMIN_ONLY = 'hodi:platformAdmin';
export const PLATFORM_OPERATOR_ONLY = 'hodi:platformOperator';
export const ALLOW_WHEN_SUSPENDED = 'hodi:allowWhenSuspended';
export const ALLOW_WHEN_MUST_CHANGE_PASSWORD = 'hodi:allowWhenMustChangePassword';

/** No sign-in needed. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Server-to-server public API route authenticated exclusively with a KodiHQ API key (`khq_...`). */
export const PublicApi = () => SetMetadata(IS_PUBLIC_API, true);

/** Caller must hold an active `OWNER` membership in the active organisation (`403 OWNER_ONLY`). */
export const OwnerOnly = () => SetMetadata(OWNER_ONLY, true);

/** Caller must act in an organisation and hold ALL of these permissions there. */
export const RequirePermission = (...permissions: string[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

/** Caller must act in an organisation and hold AT LEAST ONE of these permissions. */
export const RequireAnyPermission = (...permissions: string[]) =>
  SetMetadata(ANY_PERMISSION, permissions);

/** Caller must act in an organisation (any permissions). */
export const RequireOrg = () => SetMetadata(REQUIRES_ORG, true);

export const PlatformAdminOnly = () => SetMetadata(PLATFORM_ADMIN_ONLY, true);

/** Caller must be a platform operator (`SUPERADMIN` or `SALESPERSON`). */
export const PlatformOperatorOnly = () => SetMetadata(PLATFORM_OPERATOR_ONLY, true);

/**
 * Still allowed while the organisation is SUSPENDED for an unpaid KodiHQ bill (design §5.4):
 * paying KodiHQ, signing in, and taking money in — rent collection is never blocked.
 */
export const AllowWhenSuspended = () => SetMetadata(ALLOW_WHEN_SUSPENDED, true);

/**
 * Allowed while `user.mustChangePassword` is true (reading the session via `GET /me` and
 * changing the temporary password via `POST /me/password`). All other authenticated routes
 * are rejected with `403 PASSWORD_CHANGE_REQUIRED`.
 */
export const AllowWhenMustChangePassword = () => SetMetadata(ALLOW_WHEN_MUST_CHANGE_PASSWORD, true);

/** Context of an authenticated caller (either a user session or an API key). */
export function authContext(): RequestContext & { userId: string } {
  const ctx = currentContext();
  if (!ctx?.userId || (!ctx.sessionId && !ctx.apiKeyId)) throw AppError.unauthenticated();
  return ctx as RequestContext & { userId: string };
}

/** Context of a human session caller (never satisfied by an API key). */
export function sessionContext(): RequestContext & { userId: string; sessionId: string } {
  const ctx = authContext();
  if (!ctx.sessionId) throw AppError.unauthenticated();
  return ctx as RequestContext & { userId: string; sessionId: string };
}

/** Context of a caller acting in an organisation. */
export function orgContext(): RequestContext & {
  userId: string;
  orgId: string;
} {
  const ctx = authContext();
  if (!ctx.orgId)
    throw AppError.forbidden('NO_ACTIVE_ORGANIZATION', 'Choose an organisation first');
  return ctx as RequestContext & { userId: string; orgId: string };
}

/**
 * For sensitive changes (design §4.4). The client answers 403 STEP_UP_REQUIRED by verifying an
 * OTP and retrying with the `X-Step-Up` header.
 */
export function requireStepUp(): void {
  if (!authContext().stepUpVerified) {
    throw AppError.forbidden(
      'STEP_UP_REQUIRED',
      'Confirm it’s you with a one-time code to continue',
    );
  }
}
