-- Phase 15, slice 2: enquiries with phone codes, viewing slots, viewings, and applicant pipeline.

ALTER TYPE "OtpPurpose" ADD VALUE IF NOT EXISTS 'RENTAL_ENQUIRY';

CREATE TYPE "ApplicantSource" AS ENUM (
  'WEBSITE',
  'WHATSAPP',
  'FACEBOOK',
  'WALK_IN',
  'PHONE',
  'REFERRAL',
  'OTHER'
);

CREATE TYPE "ApplicantStatus" AS ENUM (
  'ENQUIRY',
  'VIEWING',
  'APPLIED',
  'APPROVED',
  'CONVERTED',
  'REJECTED',
  'WITHDRAWN'
);

CREATE TYPE "ViewingStatus" AS ENUM (
  'BOOKED',
  'ATTENDED',
  'NO_SHOW',
  'CANCELLED'
);

CREATE TABLE "viewing_slots" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "weekday" INTEGER NOT NULL,
  "startTime" TEXT NOT NULL,
  "endTime" TEXT NOT NULL,
  "slotMinutes" INTEGER NOT NULL,
  "capacity" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "viewing_slots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "viewing_slots_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "viewing_slots_orgId_propertyId_idx" ON "viewing_slots"("orgId", "propertyId");
CREATE INDEX "viewing_slots_propertyId_weekday_idx" ON "viewing_slots"("propertyId", "weekday");

CREATE TABLE "applicants" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "unitId" UUID NOT NULL,
  "vacancyId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "email" TEXT,
  "moveInDate" DATE,
  "message" TEXT,
  "source" "ApplicantSource" NOT NULL,
  "status" "ApplicantStatus" NOT NULL DEFAULT 'ENQUIRY',
  "closedAt" TIMESTAMP(3),
  "closeReason" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "applicants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "applicants_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "applicants_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "applicants_vacancyId_fkey" FOREIGN KEY ("vacancyId") REFERENCES "vacancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "applicants_orgId_status_idx" ON "applicants"("orgId", "status");
CREATE INDEX "applicants_orgId_propertyId_idx" ON "applicants"("orgId", "propertyId");
CREATE INDEX "applicants_vacancyId_idx" ON "applicants"("vacancyId");

CREATE UNIQUE INDEX "applicants_one_open_per_phone_vacancy"
  ON "applicants"("vacancyId", "phone")
  WHERE "status" NOT IN ('REJECTED', 'WITHDRAWN', 'CONVERTED');

CREATE TABLE "viewings" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "vacancyId" UUID NOT NULL,
  "applicantId" UUID NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "status" "ViewingStatus" NOT NULL DEFAULT 'BOOKED',
  "cancelReason" TEXT,
  "bookedById" UUID,
  "outcomeById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "viewings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "viewings_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "viewings_vacancyId_fkey" FOREIGN KEY ("vacancyId") REFERENCES "vacancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "viewings_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "applicants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "viewings_orgId_startsAt_idx" ON "viewings"("orgId", "startsAt");
CREATE INDEX "viewings_propertyId_startsAt_status_idx" ON "viewings"("propertyId", "startsAt", "status");
CREATE INDEX "viewings_vacancyId_status_idx" ON "viewings"("vacancyId", "status");
CREATE INDEX "viewings_applicantId_idx" ON "viewings"("applicantId");

CREATE UNIQUE INDEX "viewings_one_booked_per_applicant"
  ON "viewings"("applicantId")
  WHERE "status" = 'BOOKED';

CREATE TABLE "applicant_notes" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "applicantId" UUID NOT NULL,
  "authorId" UUID,
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "applicant_notes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "applicant_notes_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "applicants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "applicant_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "applicant_notes_applicantId_createdAt_idx" ON "applicant_notes"("applicantId", "createdAt");
