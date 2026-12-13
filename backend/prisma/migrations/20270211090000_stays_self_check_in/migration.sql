-- Phase 22, slice 2: self check-in and check-out on the guest booking page.
ALTER TABLE "host_sites"
  ADD COLUMN "selfCheckIn" BOOLEAN NOT NULL DEFAULT false;
