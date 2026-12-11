-- Phase 22, slice 1 (enums): pre-arrival guest registration ID photo upload purpose and document type

ALTER TYPE "UploadPurpose" ADD VALUE IF NOT EXISTS 'GUEST_ID';

CREATE TYPE "GuestIdDocument" AS ENUM ('NATIONAL_ID', 'PASSPORT', 'OTHER');
