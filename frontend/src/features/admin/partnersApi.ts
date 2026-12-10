import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';

export type FinancialProduct =
  | 'RENT_ADVANCE'
  | 'DEPOSIT_FINANCING'
  | 'CONTENTS_INSURANCE'
  | 'RENT_GUARANTEE_INSURANCE'
  | 'LANDLORD_FINANCING';
export type PartnerConnectionKind = 'API' | 'MANUAL' | 'SIMULATED';
export type PartnerLicenceAuthority = 'CBK' | 'IRA';
export type CommissionSource = 'REPORTED' | 'REVENUE_SHARE';
export type InsurancePolicyStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
export type ReferralStatus =
  | 'PENDING'
  | 'SENT'
  | 'APPROVED'
  | 'PAID'
  | 'ISSUED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'FAILED'
  | 'WITHDRAWN';

export type LandlordRepaymentMode = 'DIRECT' | 'FROM_REMITTANCES';

export interface FinancialPartnerView {
  id: string;
  name: string;
  product: FinancialProduct;
  connection: PartnerConnectionKind;
  revenueShareBps: number;
  licenceAuthority: PartnerLicenceAuthority | null;
  licenceNumber: string | null;
  privacyPolicyUrl: string | null;
  lenderName: string | null;
  costSummary: string | null;
  repaymentTerms: string | null;
  minAmount: number;
  maxAmount: number;
  endpointUrl: string | null;
  hasSigningSecret: boolean;
  inboundKeyPrefix: string | null;
  landlordRepayment?: LandlordRepaymentMode;
  withdrawalStopsDeductions?: boolean;
  paybillShortcode?: string | null;
  paybillAccount?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankAccountName?: string | null;
  enabled: boolean;
  enabledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminReferralRowView {
  id: string;
  partnerId: string;
  partnerName: string;
  partnerConnection: PartnerConnectionKind;
  product: FinancialProduct;
  status: ReferralStatus;
  partnerReference: string | null;
  partnerLink: string | null;
  partnerMessage: string | null;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  statusAt: string;
  createdAt: string;
  consentWithdrawnAt: string | null;
  paymentAmount?: number | null;
  paymentReference?: string | null;
  paymentPaidAt?: string | null;
  paymentReportedAt?: string | null;
  paymentLinkedAt?: string | null;
  paymentReceived?: boolean;
  paymentReversed?: boolean;
  notReceivedDays?: number | null;
  commissionAmount?: number | null;
  commissionSource?: CommissionSource | null;
  landlordRepayment?: LandlordRepaymentMode;
  withdrawalStopsDeductions?: boolean;
  repaymentPlan?: {
    id: string;
    installmentMinor: number;
    totalMinor: number;
    collectedMinor: number;
    remainingMinor: number;
    startPeriod: string;
    status: 'ACTIVE' | 'COMPLETED' | 'ENDED' | 'STOPPED';
    endedAt: string | null;
    endedReason: 'REPAID' | 'OTHER' | null;
    lenderPayments: {
      id: string;
      remittanceNumber: string;
      period: string;
      amountMinor: number;
      status: 'DUE' | 'PAID';
      method: string | null;
      reference: string | null;
      paidAt: string | null;
    }[];
  } | null;
  policy?: {
    policyNumber: string;
    coverStart: string;
    coverEnd: string;
    cancelledOn: string | null;
    status: InsurancePolicyStatus;
  } | null;
}

export interface CommissionReportRowView {
  partnerId: string;
  partnerName: string;
  month: string;
  referralsPaid: number;
  amountReported: number;
  amountReceived: number;
  commissionReported: number;
  commissionRevenueShare: number;
  commissionTotal: number;
}

export interface CommissionReportView {
  from: string;
  to: string;
  rows: CommissionReportRowView[];
  totals: {
    referralsPaid: number;
    amountReported: number;
    amountReceived: number;
    commissionReported: number;
    commissionRevenueShare: number;
    commissionTotal: number;
  };
}

export const partnerKeys = {
  all: ['admin', 'partners'] as const,
  list: ['admin', 'partners', 'list'] as const,
  referrals: (partnerId?: string, status?: string, product?: string) =>
    ['admin', 'partners', 'referrals', partnerId ?? '', status ?? '', product ?? ''] as const,
  commission: (from: string, to: string) =>
    ['admin', 'partners', 'commission', from, to] as const,
};

export function partnerErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.details && err.details.length > 0) {
      return err.details.map((d) => d.message).join('; ');
    }
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong. Please try again.';
}

export function useAdminPartners() {
  return useQuery({
    queryKey: partnerKeys.list,
    queryFn: () => api.get<DataEnvelope<FinancialPartnerView[]>>('/platform/partners'),
  });
}

export function useAdminReferrals(partnerId?: string, status?: string, product?: string) {
  return useQuery({
    queryKey: partnerKeys.referrals(partnerId, status, product),
    queryFn: () =>
      api.get<DataEnvelope<AdminReferralRowView[]>>('/platform/partners/referrals', {
        ...(partnerId ? { partnerId } : {}),
        ...(status ? { status } : {}),
        ...(product ? { product } : {}),
      }),
  });
}

export function useCreatePartner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<DataEnvelope<FinancialPartnerView>>('/platform/partners', body),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useUpdatePartner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: { id: string; body: Record<string, unknown>; stepUp?: boolean }) =>
      api.patch<DataEnvelope<FinancialPartnerView>>(
        `/platform/partners/${encodeURIComponent(params.id)}`,
        params.body,
        params.stepUp ? { stepUp: true } : undefined,
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useTogglePartner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: { id: string; enable: boolean }) =>
      api.post<DataEnvelope<FinancialPartnerView>>(
        `/platform/partners/${encodeURIComponent(params.id)}/${params.enable ? 'enable' : 'disable'}`,
        {},
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useRotatePartnerSigningSecret() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<{ signingSecret: string }>>(
        `/platform/partners/${encodeURIComponent(id)}/signing-secret`,
        {},
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useRotatePartnerInboundKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<{ apiKey: string; prefix: string }>>(
        `/platform/partners/${encodeURIComponent(id)}/inbound-key`,
        {},
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useDownloadManualReferral() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<Record<string, unknown>>>(
        `/platform/partners/referrals/${encodeURIComponent(id)}/download`,
        {},
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useRecordReferralOutcome() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      id: string;
      status: 'APPROVED' | 'DECLINED' | 'EXPIRED';
      reference?: string;
      link?: string;
      message?: string;
    }) =>
      api.post<DataEnvelope<Record<string, unknown>>>(
        `/platform/partners/referrals/${encodeURIComponent(params.id)}/outcome`,
        {
          status: params.status,
          ...(params.reference ? { reference: params.reference } : {}),
          ...(params.link ? { link: params.link } : {}),
          ...(params.message ? { message: params.message } : {}),
        },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useRecordManualPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      id: string;
      amount: number;
      reference: string;
      paidAt: string;
      commission?: number;
    }) =>
      api.post<DataEnvelope<Record<string, unknown>>>(
        `/platform/partners/referrals/${encodeURIComponent(params.id)}/payment`,
        {
          amount: params.amount,
          reference: params.reference,
          paidAt: params.paidAt,
          ...(params.commission !== undefined ? { commission: params.commission } : {}),
        },
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useRecordManualPolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      id: string;
      policyNumber: string;
      coverStart: string;
      coverEnd: string;
      premium: number;
      sumInsured?: number;
      commission?: number;
    }) =>
      api.post<DataEnvelope<Record<string, unknown>>>(
        `/platform/partners/referrals/${encodeURIComponent(params.id)}/policy`,
        {
          policyNumber: params.policyNumber,
          coverStart: params.coverStart,
          coverEnd: params.coverEnd,
          premium: params.premium,
          ...(params.sumInsured !== undefined ? { sumInsured: params.sumInsured } : {}),
          ...(params.commission !== undefined ? { commission: params.commission } : {}),
        },
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function useCancelManualPolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: { id: string; cancelledOn: string }) =>
      api.post<DataEnvelope<Record<string, unknown>>>(
        `/platform/partners/referrals/${encodeURIComponent(params.id)}/policy/cancel`,
        { cancelledOn: params.cancelledOn },
        { stepUp: true },
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: partnerKeys.all });
    },
  });
}

export function usePartnerCommission(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: partnerKeys.commission(from, to),
    enabled,
    queryFn: () =>
      api.get<DataEnvelope<CommissionReportView>>('/platform/partners/commission', { from, to }),
  });
}

export async function downloadPartnerCommissionCsv(from: string, to: string) {
  const file = await api.download('/platform/partners/commission', {
    from,
    to,
    format: 'csv',
  });
  const url = URL.createObjectURL(file.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.filename ?? `partner-commission-${from}-to-${to}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
