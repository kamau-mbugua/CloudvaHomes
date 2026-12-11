-- Phase 22, slice 1: pre-arrival guest registration settings and tables

ALTER TABLE "host_sites"
  ADD COLUMN "guestRegistration" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "guestIdPhotos" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "host_sites"
  ADD CONSTRAINT "host_sites_guest_id_photos_chk"
  CHECK (NOT "guestIdPhotos" OR "guestRegistration");

CREATE TABLE "guest_registrations" (
  "id"                       UUID NOT NULL,
  "orgId"                    UUID NOT NULL,
  "bookingId"                UUID NOT NULL,
  "arrivalTime"              TEXT,
  "carPlateEnc"              BYTEA,
  "rulesAcceptedAt"          TIMESTAMP(3),
  "completedAt"              TIMESTAMP(3),
  "firstCompletedNotifiedAt" TIMESTAMP(3),
  "createdAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "guest_registrations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "guest_registrations_bookingId_key" UNIQUE ("bookingId"),
  CONSTRAINT "guest_registrations_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "bookings"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "guest_registrations_orgId_bookingId_idx"
  ON "guest_registrations" ("orgId", "bookingId");

CREATE INDEX "guest_registrations_completedAt_idx"
  ON "guest_registrations" ("completedAt");

CREATE TABLE "guest_registration_people" (
  "id"             UUID NOT NULL,
  "orgId"          UUID NOT NULL,
  "registrationId" UUID NOT NULL,
  "position"       INTEGER NOT NULL,
  "name"           TEXT NOT NULL,
  "document"       "GuestIdDocument",
  "nationality"    TEXT,
  "idNumberEnc"    BYTEA,
  "idNumberHint"   TEXT,
  "photoUploadId"  UUID,

  CONSTRAINT "guest_registration_people_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "guest_registration_people_position_chk" CHECK ("position" >= 1),
  CONSTRAINT "guest_registration_people_registrationId_position_key"
    UNIQUE ("registrationId", "position"),
  CONSTRAINT "guest_registration_people_photoUploadId_key" UNIQUE ("photoUploadId"),
  CONSTRAINT "guest_registration_people_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES "guest_registrations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "guest_registration_people_photoUploadId_fkey"
    FOREIGN KEY ("photoUploadId") REFERENCES "uploads"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "guest_registration_people_orgId_registrationId_idx"
  ON "guest_registration_people" ("orgId", "registrationId");
