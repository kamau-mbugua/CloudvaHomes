-- CreateTable
CREATE TABLE "lease_templates" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "clauses" JSONB NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lease_templates_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "tenancies" ADD COLUMN "leaseTemplateId" UUID;

-- CreateIndex
CREATE INDEX "lease_templates_orgId_archivedAt_idx" ON "lease_templates"("orgId", "archivedAt");

-- CreateIndex (at most one active default per organisation)
CREATE UNIQUE INDEX "lease_templates_org_default_idx" ON "lease_templates"("orgId") WHERE "isDefault" = true AND "archivedAt" IS NULL;

-- CreateIndex (case-insensitive unique active name per organisation)
CREATE UNIQUE INDEX "lease_templates_org_name_active_idx" ON "lease_templates"("orgId", lower("name")) WHERE "archivedAt" IS NULL;

-- CreateIndex
CREATE INDEX "tenancies_leaseTemplateId_idx" ON "tenancies"("leaseTemplateId");

-- AddForeignKey
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_leaseTemplateId_fkey" FOREIGN KEY ("leaseTemplateId") REFERENCES "lease_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
