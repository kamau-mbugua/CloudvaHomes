-- CreateEnum
CREATE TYPE "FinancialProduct" AS ENUM ('RENT_ADVANCE');

-- CreateEnum
CREATE TYPE "PartnerConnectionKind" AS ENUM ('API', 'MANUAL', 'SIMULATED');

-- CreateEnum
CREATE TYPE "PartnerLicenceAuthority" AS ENUM ('CBK', 'IRA');

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('PENDING', 'SENT', 'APPROVED', 'DECLINED', 'EXPIRED', 'FAILED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "financial_partners" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "product" "FinancialProduct" NOT NULL,
    "connection" "PartnerConnectionKind" NOT NULL,
    "revenueShareBps" INTEGER NOT NULL DEFAULT 0,
    "licenceAuthority" "PartnerLicenceAuthority",
    "licenceNumber" TEXT,
    "privacyPolicyUrl" TEXT,
    "lenderName" TEXT,
    "costSummary" TEXT,
    "repaymentTerms" TEXT,
    "minAmount" BIGINT NOT NULL DEFAULT 0,
    "maxAmount" BIGINT NOT NULL DEFAULT 0,
    "endpointUrl" TEXT,
    "signingSecretEnc" BYTEA,
    "inboundKeyHash" TEXT,
    "inboundKeyPrefix" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "financial_partners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_financial_products" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "product" "FinancialProduct" NOT NULL,
    "enabledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enabledById" UUID NOT NULL,

    CONSTRAINT "org_financial_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_consents" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "partnerId" UUID NOT NULL,
    "product" "FinancialProduct" NOT NULL,
    "textVersion" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "givenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "userAgent" TEXT,
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "partner_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "partnerId" UUID NOT NULL,
    "product" "FinancialProduct" NOT NULL,
    "consentId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "status" "ReferralStatus" NOT NULL DEFAULT 'PENDING',
    "payloadEnc" BYTEA NOT NULL,
    "partnerReference" TEXT,
    "partnerLink" TEXT,
    "partnerMessage" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "withdrawalNoticeStatus" TEXT,
    "withdrawalNoticeAttempts" INTEGER NOT NULL DEFAULT 0,
    "withdrawalNoticeNextAttemptAt" TIMESTAMP(3),
    "withdrawalNoticeLockedUntil" TIMESTAMP(3),
    "withdrawalNoticeSentAt" TIMESTAMP(3),
    "withdrawalNoticeLastError" TEXT,
    "statusAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "financial_partners_inboundKeyHash_key" ON "financial_partners"("inboundKeyHash");
CREATE INDEX "financial_partners_product_enabled_idx" ON "financial_partners"("product", "enabled");

-- Partial unique index: at most one enabled partner per product
CREATE UNIQUE INDEX "financial_partners_product_enabled_uidx" ON "financial_partners"("product") WHERE "enabled" = true;

-- CreateIndex
CREATE UNIQUE INDEX "org_financial_products_orgId_product_key" ON "org_financial_products"("orgId", "product");
CREATE INDEX "org_financial_products_orgId_idx" ON "org_financial_products"("orgId");

-- CreateIndex
CREATE INDEX "partner_consents_orgId_tenantId_givenAt_idx" ON "partner_consents"("orgId", "tenantId", "givenAt");
CREATE INDEX "partner_consents_userId_tenantId_idx" ON "partner_consents"("userId", "tenantId");

-- CreateIndex
CREATE INDEX "referrals_orgId_tenantId_createdAt_idx" ON "referrals"("orgId", "tenantId", "createdAt");
CREATE INDEX "referrals_partnerId_status_createdAt_idx" ON "referrals"("partnerId", "status", "createdAt");
CREATE INDEX "referrals_status_nextAttemptAt_lockedUntil_idx" ON "referrals"("status", "nextAttemptAt", "lockedUntil");
CREATE INDEX "referrals_withdrawalNoticeStatus_withdrawalNoticeNextAttemp_idx" ON "referrals"("withdrawalNoticeStatus", "withdrawalNoticeNextAttemptAt", "withdrawalNoticeLockedUntil");

-- Partial unique index: at most one open referral per tenant and invoice
CREATE UNIQUE INDEX "referrals_tenant_invoice_open_uidx" ON "referrals"("tenantId", "invoiceId") WHERE "status" IN ('PENDING', 'SENT', 'APPROVED');

-- AddForeignKey
ALTER TABLE "partner_consents" ADD CONSTRAINT "partner_consents_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "partner_consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
