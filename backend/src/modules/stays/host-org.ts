import { AppError } from '../../common/errors/app-error.js';
import type { OrgKind } from '../../generated/prisma/client.js';
import type { Db, Tx } from '../../prisma/prisma.module.js';
import { orgContext } from '../auth/decorators.js';

export async function isHostOrg(db: Db | Tx, orgId: string): Promise<boolean> {
  const org = await db.organization.findUnique({
    where: { id: orgId },
    select: { kind: true },
  });
  return org?.kind === 'HOST';
}

export async function assertHostOrg(db: Db | Tx, orgId = orgContext().orgId): Promise<void> {
  if (!(await isHostOrg(db, orgId))) {
    throw AppError.conflict('This is for short-stay hosts only', 'HOST_ONLY');
  }
}

export async function getPublicSiteOrgKind(
  db: Db | Tx,
  orgId = orgContext().orgId,
): Promise<OrgKind> {
  const org = await db.organization.findUnique({
    where: { id: orgId },
    select: { kind: true },
  });
  if (!org) throw AppError.notFound('Organization');
  return org.kind;
}
