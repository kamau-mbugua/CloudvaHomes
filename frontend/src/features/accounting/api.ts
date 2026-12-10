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
  QuickBooksAccountRowView,
  QuickBooksConnectionView,
  QuickBooksExternalAccountView,
  QuickBooksRunEventsResponse,
  QuickBooksStatusResponse,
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
  quickbooks: ['accounting', 'quickbooks'] as const,
  quickbooksExternalAccounts: ['accounting', 'quickbooks', 'external-accounts'] as const,
  quickbooksRun: (id: string) => ['accounting', 'quickbooks', 'runs', id] as const,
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

// ---------------------------------------------------------------------------
// QuickBooks Online sync (Phase 24, slice 5)
// ---------------------------------------------------------------------------

export function useQuickBooksStatus(enabled = true) {
  return useQuery({
    queryKey: accountingKeys.quickbooks,
    queryFn: () => api.get<DataEnvelope<QuickBooksStatusResponse>>('/accounting/quickbooks'),
    enabled,
  });
}

export function useQuickBooksExternalAccounts(enabled = false) {
  return useQuery({
    queryKey: accountingKeys.quickbooksExternalAccounts,
    queryFn: () =>
      api.get<DataEnvelope<{ accounts: QuickBooksExternalAccountView[] }>>(
        '/accounting/quickbooks/external-accounts',
      ),
    enabled,
  });
}

export function useQuickBooksRunEvents(runId: string | null) {
  return useQuery({
    queryKey: accountingKeys.quickbooksRun(runId ?? ''),
    queryFn: () =>
      api.get<DataEnvelope<QuickBooksRunEventsResponse>>(
        `/accounting/quickbooks/runs/${encodeURIComponent(runId!)}`,
      ),
    enabled: Boolean(runId),
  });
}

export function useQuickBooksConnect() {
  return useMutation({
    mutationFn: (body: { syncFrom?: string }) =>
      api.post<DataEnvelope<{ url: string }>>('/accounting/quickbooks/connect', body, {
        stepUp: true,
      }),
  });
}

export function useQuickBooksCallback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { code: string; state: string; realmId: string }) =>
      api.post<DataEnvelope<{ connection: QuickBooksConnectionView }>>(
        '/accounting/quickbooks/callback',
        body,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks });
    },
  });
}

export function useQuickBooksUpdateSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { syncFrom: string }) =>
      api.put<DataEnvelope<{ connection: QuickBooksConnectionView }>>(
        '/accounting/quickbooks/settings',
        body,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks });
    },
  });
}

export function useQuickBooksSaveAccounts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { links: { code: string; externalId: string | null }[] }) =>
      api.put<DataEnvelope<{ accounts: QuickBooksAccountRowView[] }>>(
        '/accounting/quickbooks/accounts',
        body,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks });
    },
  });
}

export function useQuickBooksMatchAccounts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<{ matchedCount: number; accounts: QuickBooksAccountRowView[] }>>(
        '/accounting/quickbooks/accounts/match',
        {},
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks });
    },
  });
}

export function useQuickBooksCreateMissingAccounts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.post<
        DataEnvelope<{
          createdCount: number;
          errors: { code: string; name: string; message: string }[];
          accounts: QuickBooksAccountRowView[];
        }>
      >('/accounting/quickbooks/accounts/create', {}),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks }),
        queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooksExternalAccounts }),
      ]);
    },
  });
}

export function useQuickBooksSync() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { period?: string }) =>
      api.post<DataEnvelope<{ queued: boolean }>>('/accounting/quickbooks/sync', body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks });
    },
  });
}

export function useQuickBooksDisconnect() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<{ disconnected: boolean }>>(
        '/accounting/quickbooks/disconnect',
        {},
        { stepUp: true },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountingKeys.quickbooks });
    },
  });
}
