import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { LeaseTemplate } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import type {
  CreateLeaseTemplateDto,
  ListLeaseTemplatesQueryDto,
  UpdateLeaseTemplateDto,
} from './lease-templates.dto.js';
import {
  BUILT_IN_LEASE_CLAUSES,
  LEASE_MERGE_FIELDS,
  LEASE_TEMPLATE_MAX_ACTIVE_PER_ORG,
  validateLeaseTemplateInput,
} from './lease-templates.rules.js';

const NAME_UNIQUE_IDX = 'lease_templates_org_name_active_idx';
const DEFAULT_UNIQUE_IDX = 'lease_templates_org_default_idx';

function readClausesJson(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((c): c is string => typeof c === 'string');
}

export function toLeaseTemplate(row: LeaseTemplate) {
  const clauses = readClausesJson(row.clauses);
  return {
    id: row.id,
    name: row.name,
    clauses,
    clauseCount: clauses.length,
    isDefault: row.isDefault,
    archivedAt: row.archivedAt,
    createdById: row.createdById,
    updatedById: row.updatedById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class LeaseTemplatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  private async assertNotHostOrg(): Promise<void> {
    const org = await this.db.organization.findUnique({
      where: { id: orgContext().orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }
  }

  async builtIn() {
    await this.assertNotHostOrg();
    return {
      clauses: [...BUILT_IN_LEASE_CLAUSES],
      mergeFields: [...LEASE_MERGE_FIELDS],
    };
  }

  async list(q: ListLeaseTemplatesQueryDto) {
    await this.assertNotHostOrg();
    const rows = await this.db.leaseTemplate.findMany({
      where: q.includeArchived ? {} : { archivedAt: null },
      orderBy: [{ isDefault: 'desc' }, { archivedAt: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toLeaseTemplate);
  }

  async get(id: string) {
    await this.assertNotHostOrg();
    const row = await this.db.leaseTemplate.findUnique({ where: { id } });
    if (!row) throw AppError.notFound('Lease template');
    return toLeaseTemplate(row);
  }

  async create(dto: CreateLeaseTemplateDto) {
    await this.assertNotHostOrg();
    const checked = validateLeaseTemplateInput({ name: dto.name, clauses: dto.clauses });
    if (!checked.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Some fields are invalid', checked.errors);
    }
    const { name, clauses } = checked.value;
    const ctx = orgContext();

    const activeCount = await this.db.leaseTemplate.count({ where: { archivedAt: null } });
    if (activeCount >= LEASE_TEMPLATE_MAX_ACTIVE_PER_ORG) {
      throw AppError.fieldInvalid(
        'name',
        `At most ${LEASE_TEMPLATE_MAX_ACTIVE_PER_ORG} active lease templates are allowed per organisation`,
      );
    }

    const dup = await this.db.leaseTemplate.findFirst({
      where: { archivedAt: null, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (dup) {
      throw AppError.fieldInvalid('name', 'A lease template with this name already exists');
    }

    try {
      const created = await this.db.$transaction(async (tx) => {
        const row = await tx.leaseTemplate.create({
          data: {
            orgId: ctx.orgId,
            name,
            clauses,
            isDefault: false,
            createdById: ctx.userId,
            updatedById: ctx.userId,
          },
        });
        await this.audit.record(
          {
            action: 'lease_template.create',
            entity: 'lease_template',
            entityId: row.id,
            after: { name: row.name, clauseCount: clauses.length },
          },
          tx,
        );
        return row;
      });
      return toLeaseTemplate(created);
    } catch (e) {
      if (violatesUnique(e, NAME_UNIQUE_IDX)) {
        throw AppError.fieldInvalid('name', 'A lease template with this name already exists');
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateLeaseTemplateDto) {
    await this.assertNotHostOrg();
    const existing = await this.db.leaseTemplate.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Lease template');
    if (existing.archivedAt) {
      throw AppError.conflict('Archived lease templates cannot be edited', 'TEMPLATE_ARCHIVED');
    }

    const checked = validateLeaseTemplateInput({ name: dto.name, clauses: dto.clauses });
    if (!checked.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Some fields are invalid', checked.errors);
    }
    const { name, clauses } = checked.value;
    const ctx = orgContext();

    const dup = await this.db.leaseTemplate.findFirst({
      where: {
        id: { not: id },
        archivedAt: null,
        name: { equals: name, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (dup) {
      throw AppError.fieldInvalid('name', 'A lease template with this name already exists');
    }

    try {
      const updated = await this.db.$transaction(async (tx) => {
        const row = await tx.leaseTemplate.update({
          where: { id },
          data: { name, clauses, updatedById: ctx.userId },
        });
        await this.audit.record(
          {
            action: 'lease_template.update',
            entity: 'lease_template',
            entityId: row.id,
            before: { name: existing.name, clauseCount: readClausesJson(existing.clauses).length },
            after: { name: row.name, clauseCount: clauses.length },
          },
          tx,
        );
        return row;
      });
      return toLeaseTemplate(updated);
    } catch (e) {
      if (violatesUnique(e, NAME_UNIQUE_IDX)) {
        throw AppError.fieldInvalid('name', 'A lease template with this name already exists');
      }
      throw e;
    }
  }

  async setDefault(id: string) {
    await this.assertNotHostOrg();
    const existing = await this.db.leaseTemplate.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Lease template');
    if (existing.archivedAt) {
      throw AppError.conflict(
        'Archived lease templates cannot be made the default',
        'TEMPLATE_ARCHIVED',
      );
    }

    const ctx = orgContext();
    try {
      const updated = await this.db.$transaction(async (tx) => {
        await tx.leaseTemplate.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false, updatedById: ctx.userId },
        });
        const row = await tx.leaseTemplate.update({
          where: { id },
          data: { isDefault: true, updatedById: ctx.userId },
        });
        await this.audit.record(
          {
            action: 'lease_template.default',
            entity: 'lease_template',
            entityId: row.id,
            before: { isDefault: existing.isDefault },
            after: { isDefault: true, name: row.name },
          },
          tx,
        );
        return row;
      });
      return toLeaseTemplate(updated);
    } catch (e) {
      if (violatesUnique(e, DEFAULT_UNIQUE_IDX)) {
        throw AppError.conflict(
          'Another template was just set as the default. Please try again.',
          'TEMPLATE_DEFAULT_CONFLICT',
        );
      }
      throw e;
    }
  }

  async archive(id: string) {
    await this.assertNotHostOrg();
    const existing = await this.db.leaseTemplate.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Lease template');
    if (existing.isDefault) {
      throw AppError.conflict(
        'Choose another default template before archiving this one',
        'TEMPLATE_IS_DEFAULT',
      );
    }
    if (existing.archivedAt) {
      return toLeaseTemplate(existing);
    }

    const ctx = orgContext();
    const now = new Date();
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.leaseTemplate.update({
        where: { id },
        data: { archivedAt: now, updatedById: ctx.userId },
      });
      await this.audit.record(
        {
          action: 'lease_template.archive',
          entity: 'lease_template',
          entityId: row.id,
          before: { archivedAt: null },
          after: { archivedAt: now, name: row.name },
        },
        tx,
      );
      return row;
    });
    return toLeaseTemplate(updated);
  }
}
