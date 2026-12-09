import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import type {
  AccountType,
  AccountingChartResponse,
  JournalResponse,
  TrialBalanceResponse,
} from './types';

export const accountingKeys = {
  all: ['accounting'] as const,
  chart: ['accounting', 'chart'] as const,
  journal: (period: string) => ['accounting', 'journal', period] as const,
  trialBalance: (period: string) => ['accounting', 'trial-balance', period] as const,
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
