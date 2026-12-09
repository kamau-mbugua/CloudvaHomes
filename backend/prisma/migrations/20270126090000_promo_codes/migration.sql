-- CreateEnum
CREATE TYPE "PromoCodeKind" AS ENUM ('PERCENT', 'AMOUNT');

-- CreateTable
CREATE TABLE "promo_codes" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "PromoCodeKind" NOT NULL,
    "percentBps" INTEGER,
    "amountOff" BIGINT,
    "listingId" UUID,
    "validFrom" DATE,
    "validTo" DATE,
    "minNights" INTEGER,
    "maxUses" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promo_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "promo_codes_valid_chk" CHECK (
        (
            ("kind" = 'PERCENT' AND "percentBps" BETWEEN 100 AND 9000 AND "amountOff" IS NULL)
            OR ("kind" = 'AMOUNT' AND "amountOff" > 0 AND "percentBps" IS NULL)
        )
        AND ("validFrom" IS NULL OR "validTo" IS NULL OR "validTo" >= "validFrom")
        AND ("minNights" IS NULL OR "minNights" BETWEEN 2 AND 365)
        AND ("maxUses" IS NULL OR "maxUses" BETWEEN 1 AND 100000)
    )
);

-- CreateTable
CREATE TABLE "promo_redemptions" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "promoCodeId" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_redemptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "promo_redemptions_amount_chk" CHECK ("amount" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "promo_codes_orgId_code_key" ON "promo_codes"("orgId", "code");

-- CreateIndex
CREATE INDEX "promo_codes_listingId_idx" ON "promo_codes"("listingId");

-- CreateIndex
CREATE UNIQUE INDEX "promo_redemptions_bookingId_key" ON "promo_redemptions"("bookingId");

-- CreateIndex
CREATE INDEX "promo_redemptions_promoCodeId_idx" ON "promo_redemptions"("promoCodeId");

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_promoCodeId_fkey" FOREIGN KEY ("promoCodeId") REFERENCES "promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
