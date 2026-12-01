-- Phase 15, slice 1: vacancy listings and photos on the public site.
CREATE TYPE "VacancyStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED');
CREATE TYPE "VacancyCloseReason" AS ENUM ('TENANCY_STARTED', 'WITHDRAWN');

ALTER TYPE "UploadPurpose" ADD VALUE IF NOT EXISTS 'VACANCY_PHOTO';

CREATE TABLE "vacancies" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "unitId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "status" "VacancyStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "rentAmount" BIGINT NOT NULL,
    "availableFrom" DATE NOT NULL,
    "bedrooms" INTEGER,
    "bathrooms" INTEGER,
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "furnished" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closeReason" "VacancyCloseReason",
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vacancies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vacancies_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "vacancies_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "vacancies_orgId_status_idx" ON "vacancies"("orgId", "status");
CREATE INDEX "vacancies_orgId_propertyId_idx" ON "vacancies"("orgId", "propertyId");
CREATE INDEX "vacancies_unitId_idx" ON "vacancies"("unitId");
CREATE UNIQUE INDEX "vacancies_one_open_per_unit" ON "vacancies"("unitId") WHERE "status" IN ('DRAFT', 'PUBLISHED');

CREATE TABLE "vacancy_photos" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "vacancyId" UUID NOT NULL,
    "uploadId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "caption" TEXT,

    CONSTRAINT "vacancy_photos_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vacancy_photos_vacancyId_fkey" FOREIGN KEY ("vacancyId") REFERENCES "vacancies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "vacancy_photos_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "vacancy_photos_uploadId_key" ON "vacancy_photos"("uploadId");
CREATE INDEX "vacancy_photos_vacancyId_position_idx" ON "vacancy_photos"("vacancyId", "position");
