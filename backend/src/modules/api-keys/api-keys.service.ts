import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import type { CreateApiKeyDto, UpdateApiKeyDto } from './api-keys.dto.js';
import {
  apiKeyScopeCatalogueForKind,
  cleanApiKeyName,
  generateApiKeySecret,
  MAX_ACTIVE_API_KEYS,
  resolveApiKeyScopes,
  scopesEqual,
} from './api-keys.rules.js';

const KEY_SELECT = {
  id: true,
  name: true,
  prefix: true,
  scopes: true,
  createdAt: true,
  lastUsedAt: true,
  revokedAt: true,
  createdBy: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
    },
  },
} satisfies Prisma.ApiKeySelect;

type ApiKeyRow = Prisma.ApiKeyGetPayload<{ select: typeof KEY_SELECT }>;

function toApiKeyView(row: ApiKeyRow) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    createdBy: {
      id: row.createdBy.id,
      name: `${row.createdBy.firstName} ${row.createdBy.lastName}`.trim(),
    },
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

function auditSnapshot(row: { name: string; prefix: string; scopes: string[] }) {
  return {
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
  };
}

@Injectable()
export class ApiKeysService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  private async orgKind(orgId: string) {
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { kind: true },
    });
    return org.kind;
  }

  private async findOrThrow(id: string): Promise<ApiKeyRow> {
    const row = await this.db.apiKey.findFirst({
      where: { id },
      select: KEY_SELECT,
    });
    if (!row) throw AppError.notFound('API key');
    return row;
  }

  async list() {
    orgContext();
    const rows = await this.db.apiKey.findMany({
      select: KEY_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toApiKeyView);
  }

  async listScopes() {
    const { orgId } = orgContext();
    const kind = await this.orgKind(orgId);
    return apiKeyScopeCatalogueForKind(kind);
  }

  async create(dto: CreateApiKeyDto) {
    const { orgId, userId } = orgContext();
    const kind = await this.orgKind(orgId);
    const name = cleanApiKeyName(dto.name);
    const scopes = resolveApiKeyScopes(dto.scopes, kind);
    requireStepUp();

    const generated = generateApiKeySecret();
    const created = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "organizations" WHERE "id" = ${orgId}::uuid FOR UPDATE`;
      const activeCount = await tx.apiKey.count({ where: { revokedAt: null } });
      if (activeCount >= MAX_ACTIVE_API_KEYS) {
        throw AppError.conflict(
          `An organisation can have at most ${MAX_ACTIVE_API_KEYS} active API keys. Revoke an unused key first.`,
          'API_KEY_LIMIT',
        );
      }

      const row = await tx.apiKey.create({
        data: {
          orgId,
          name,
          prefix: generated.prefix,
          secretHash: generated.secretHash,
          scopes,
          createdById: userId,
        },
        select: KEY_SELECT,
      });

      await this.audit.record(
        {
          action: 'api_key.create',
          entity: 'api_key',
          entityId: row.id,
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return {
      ...toApiKeyView(created),
      secret: generated.secret,
    };
  }

  async update(id: string, dto: UpdateApiKeyDto) {
    const { orgId } = orgContext();
    const existing = await this.findOrThrow(id);
    if (existing.revokedAt !== null) {
      throw AppError.conflict('Revoked API keys cannot be edited', 'API_KEY_REVOKED');
    }

    const kind = await this.orgKind(orgId);
    const nextName = dto.name !== undefined ? cleanApiKeyName(dto.name) : existing.name;
    const nextScopes =
      dto.scopes !== undefined ? resolveApiKeyScopes(dto.scopes, kind) : existing.scopes;

    if (dto.scopes !== undefined && !scopesEqual(existing.scopes, nextScopes)) {
      requireStepUp();
    }

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.apiKey.update({
        where: { id: existing.id },
        data: {
          name: nextName,
          scopes: nextScopes,
        },
        select: KEY_SELECT,
      });
      await this.audit.record(
        {
          action: 'api_key.update',
          entity: 'api_key',
          entityId: row.id,
          before: auditSnapshot(existing),
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return toApiKeyView(updated);
  }

  async rotate(id: string) {
    orgContext();
    const existing = await this.findOrThrow(id);
    if (existing.revokedAt !== null) {
      throw AppError.conflict('Revoked API keys cannot be rotated', 'API_KEY_REVOKED');
    }
    requireStepUp();

    const generated = generateApiKeySecret();
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.apiKey.update({
        where: { id: existing.id },
        data: {
          prefix: generated.prefix,
          secretHash: generated.secretHash,
        },
        select: KEY_SELECT,
      });
      await this.audit.record(
        {
          action: 'api_key.rotate',
          entity: 'api_key',
          entityId: row.id,
          before: auditSnapshot(existing),
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return {
      ...toApiKeyView(updated),
      secret: generated.secret,
    };
  }

  async revoke(id: string): Promise<void> {
    const { userId } = orgContext();
    const existing = await this.findOrThrow(id);
    requireStepUp();
    if (existing.revokedAt !== null) return;

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      const row = await tx.apiKey.update({
        where: { id: existing.id },
        data: {
          revokedAt: now,
          revokedById: userId,
        },
        select: KEY_SELECT,
      });
      await this.audit.record(
        {
          action: 'api_key.revoke',
          entity: 'api_key',
          entityId: row.id,
          before: { ...auditSnapshot(existing), revokedAt: null },
          after: { ...auditSnapshot(row), revokedAt: row.revokedAt },
        },
        tx,
      );
    });
  }
}
