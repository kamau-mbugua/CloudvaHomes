import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { AppError } from '../../common/errors/app-error.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import type { FinancialPartner } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PARTNER_KEY_PREFIX, sha256Hex } from './partners.rules.js';

export const PARTNER_API_RATE_LIMIT = 60;
export const PARTNER_API_RATE_WINDOW_SEC = 60;

export type PartnerRequest = Request & { financialPartner?: FinancialPartner };

/**
 * Authenticates server-to-server calls on `/api/partners/v1/*`:
 * - `Authorization: Bearer kpp_...`, matched by SHA-256 hash to an enabled API partner;
 * - enforces 60 requests/minute per partner via `RateLimitBucket`.
 */
@Injectable()
export class PartnerApiGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PartnerRequest>();
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token || !token.startsWith(PARTNER_KEY_PREFIX)) {
      throw AppError.unauthenticated('INVALID_PARTNER_KEY', 'Invalid partner API key');
    }

    const inboundKeyHash = sha256Hex(token);
    const partner = await this.prisma.financialPartner.findUnique({
      where: { inboundKeyHash },
    });

    if (!partner || !partner.enabled || partner.connection !== 'API') {
      throw AppError.unauthenticated('INVALID_PARTNER_KEY', 'Invalid partner API key');
    }

    await this.rateLimit.hit({
      key: `partner-api:${partner.id}`,
      limit: PARTNER_API_RATE_LIMIT,
      windowSeconds: PARTNER_API_RATE_WINDOW_SEC,
    });

    req.financialPartner = partner;
    return true;
  }
}
