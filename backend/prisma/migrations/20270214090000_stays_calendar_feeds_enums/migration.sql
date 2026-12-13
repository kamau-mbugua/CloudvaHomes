-- Phase 20, slice 1: enums for external calendar feeds and blocks.
ALTER TYPE "BookingKind" ADD VALUE 'EXTERNAL';
ALTER TYPE "BookingSource" ADD VALUE 'CHANNEL';

CREATE TYPE "CalendarChannel" AS ENUM ('AIRBNB', 'BOOKING_COM', 'VRBO', 'OTHER');
