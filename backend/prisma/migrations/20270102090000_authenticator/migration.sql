-- Phase 26, slice 1: authenticator apps, recovery codes, remembered browsers, and KodiHQ 2FA default

ALTER TABLE "users"
  ADD COLUMN "totpSecretEnc" BYTEA,
  ADD COLUMN "twoFactorEnabledAt" TIMESTAMP(3),
  ADD COLUMN "totpLastStep" INTEGER,
  ADD COLUMN "totpPendingEnc" BYTEA,
  ADD COLUMN "totpPendingAt" TIMESTAMP(3);

CREATE TABLE "recovery_codes" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "codeHash" TEXT NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "recovery_codes_codeHash_key" ON "recovery_codes"("codeHash");
CREATE INDEX "recovery_codes_userId_idx" ON "recovery_codes"("userId");

ALTER TABLE "recovery_codes"
  ADD CONSTRAINT "recovery_codes_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "trusted_devices" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "userAgent" TEXT,
  "ip" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),

  CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trusted_devices_tokenHash_key" ON "trusted_devices"("tokenHash");
CREATE INDEX "trusted_devices_userId_idx" ON "trusted_devices"("userId");

ALTER TABLE "trusted_devices"
  ADD CONSTRAINT "trusted_devices_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Turn on two-step sign-in by default for KodiHQ staff on live/fresh databases
-- while keeping the column default `false` so e2e suites that empty `platform_settings` stay unaffected.
UPDATE "platform_settings" SET "requireAdminTwoFactor" = true WHERE "id" = 1;
