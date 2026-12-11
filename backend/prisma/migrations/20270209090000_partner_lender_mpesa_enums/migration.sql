-- Phase 23, slice 8 (enums): lender payment M-Pesa B2B mode and SENDING status

CREATE TYPE "LenderPaymentMode" AS ENUM ('RECORDED', 'MPESA');

ALTER TYPE "LenderPaymentStatus" ADD VALUE IF NOT EXISTS 'SENDING';
