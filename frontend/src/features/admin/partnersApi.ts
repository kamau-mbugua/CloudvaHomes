import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';

export type FinancialProduct = 'RENT_ADVANCE';
export type PartnerConnectionKind = 'API' | 'MANUAL' | 'SIMULATED';
export type PartnerLicenceAuthority = 'CBK' | 'IRA';
export type ReferralStatus =
  | 'PENDING'
  | 'SENT'
  | 'APPROVED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'FAILED'
  | 'WITHDRAWN';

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
}

export const partnerKeys = {
  all: ['admin', 'partners'] as const,
  list: ['admin', 'partners', 'list'] as const,
  referrals: (partnerId?: string, status?: string) =>
    ['admin', 'partners', 'referrals', partnerId ?? '', status ?? ''] as const,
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

export function useAdminReferrals(partnerId?: string, status?: string) {
  return useQuery({
    queryKey: partnerKeys.referrals(partnerId, status),
    queryFn: () =>
      api.get<DataEnvelope<AdminReferralRowView[]>>('/platform/partners/referrals', {
        ...(partnerId ? { partnerId } : {}),
        ...(status ? { status } : {}),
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
    mutationFn: (params: { id: string; body: Record<string, unknown> }) =>
      api.patch<DataEnvelope<FinancialPartnerView>>(
        `/platform/partners/${encodeURIComponent(params.id)}`,
        params.body,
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
