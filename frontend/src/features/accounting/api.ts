import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { saveBlob } from '../../lib/files';
import { exportFileName } from './rules';
import type {
  AccountType,
  AccountingChartResponse,
  AccountingLocksResponse,
  ExportFormatOption,
  IifDateOrder,
  JournalExportsResponse,
  JournalResponse,
  TrialBalanceResponse,
} from './types';
import type { ApprovalRuleSummary } from '../approvals/approvalRules';

export const accountingKeys = {
  all: ['accounting'] as const,
  chart: ['accounting', 'chart'] as const,
  journal: (period: string) => ['accounting', 'journal', period] as const,
  trialBalance: (period: string) => ['accounting', 'trial-balance', period] as const,
  exports: (period: string) => ['accounting', 'exports', period] as const,
  locks: ['accounting', 'locks'] as const,
};

export function accountingErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.details && error.details.length > 0) {
      return error.details[0].message;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function useAccountingChart(enabled = true) {
  return useQuery({
    queryKey: accountingKeys.chart,
    queryFn: () => api.get<DataEnvelope<AccountingChartResponse>>('/accounting/chart'),
    enabled,
  });
}

export function useAccountingJournal(period: string, enabled = true) {
  return useQuery({
    queryKey: accountingKeys.journal(period),
    queryFn: () =>
      api.get<DataEnvelope<JournalResponse>>('/accounting/journal', { period }),
    enabled: enabled && Boolean(period),
  });
}

export function useAccountingTrialBalance(period: string, enabled = true) {
  return useQuery({
    queryKey: accountingKeys.trialBalance(period),
    queryFn: () =>
      api.get<DataEnvelope<TrialBalanceResponse>>('/accounting/trial-balance', { period }),
    enabled: enabled && Boolean(period),
  });
}

export function useAccountingExports(period: string, enabled = true) {
  return useQuery({
    queryKey: accountingKeys.exports(period),
    queryFn: () =>
      api.get<DataEnvelope<JournalExportsResponse>>('/accounting/exports', { period }),
    enabled: enabled && Boolean(period),
  });
}

export function useDownloadJournalExport(period: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      format: ExportFormatOption;
      pastelPeriod?: number;
      dateOrder?: IifDateOrder;
    }) => {
      const query: Record<string, string | number | undefined> = {
        period,
        format: params.format,
        ...(params.format === 'pastel' ? { pastelPeriod: params.pastelPeriod } : {}),
        ...(params.format === 'iif' ? { dateOrder: params.dateOrder } : {}),
      };
      const { blob, filename } = await api.download('/accounting/export', query);
      saveBlob(blob, filename ?? exportFileName(period, params.format), blob.type || undefined);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.exports(period) });
    },
  });
}

export function useSaveAccountingChart() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      accounts: { code: string; name: string; type: AccountType }[];
      mappings: { key: string; code: string }[];
    }) => api.put<DataEnvelope<AccountingChartResponse>>('/accounting/chart', body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.all });
    },
  });
}

export function useAccountingLocks(enabled = true) {
  return useQuery({
    queryKey: accountingKeys.locks,
    queryFn: () => api.get<DataEnvelope<AccountingLocksResponse>>('/accounting/locks'),
    enabled,
  });
}

export function useBooksUnlockRule(enabled = true) {
  return useQuery({
    queryKey: ['approval-rules'] as const,
    queryFn: () => api.get<DataEnvelope<ApprovalRuleSummary[]>>('/approval-rules'),
    select: (res) => res.data.some((r) => r.kind === 'BOOKS_UNLOCK' && r.rule !== null),
    enabled,
    retry: false,
  });
}

export function useLockBooks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { throughPeriod: string }) =>
      api.post<DataEnvelope<AccountingLocksResponse>>('/accounting/locks', body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.all });
    },
  });
}

export function useUnlockBooks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      throughPeriod: string | null;
      reason: string;
      needsApproval: boolean;
    }) =>
      api.post<DataEnvelope<AccountingLocksResponse>>(
        '/accounting/unlock',
        { throughPeriod: params.throughPeriod, reason: params.reason },
        params.needsApproval ? undefined : { stepUp: true },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountingKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      ]);
    },
  });
}

export function useApproveUnlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<AccountingLocksResponse>>(
        `/accounting/unlock/${encodeURIComponent(id)}/approve`,
        {},
        { stepUp: true },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountingKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      ]);
    },
  });
}

export function useRejectUnlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<AccountingLocksResponse>>(
        `/accounting/unlock/${encodeURIComponent(id)}/reject`,
        {},
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountingKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      ]);
    },
  });
}
