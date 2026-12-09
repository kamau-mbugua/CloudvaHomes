export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';

export interface ChartAccountView {
  code: string;
  name: string;
  type: AccountType;
  isDefault: boolean;
  isRenamed: boolean;
}

export interface AccountMappingView {
  key: string;
  label: string;
  group: string;
  type: AccountType;
  code: string;
  parentKey: string | null;
  isDefault: boolean;
}

export interface AccountingChartResponse {
  accounts: ChartAccountView[];
  mappings: AccountMappingView[];
}

export interface JournalLineView {
  code: string;
  name: string;
  debit: number;
  credit: number;
  propertyId: string | null;
}

export interface JournalEntryView {
  date: string;
  source: {
    kind: string;
    id: string;
    number: string;
  };
  memo: string;
  lines: JournalLineView[];
}

export interface JournalResponse {
  period: string;
  entries: JournalEntryView[];
  totals: {
    debit: number;
    credit: number;
  };
}

export interface TrialBalanceRowView {
  code: string;
  name: string;
  type: AccountType;
  debit: number;
  credit: number;
}

export interface TrialBalanceResponse {
  period: string;
  rows: TrialBalanceRowView[];
  totals: {
    debit: number;
    credit: number;
  };
}

export type JournalExportFormat = 'CSV' | 'XLSX' | 'PASTEL' | 'IIF';
export type ExportFormatOption = 'csv' | 'xlsx' | 'pastel' | 'iif';
export type IifDateOrder = 'DMY' | 'MDY';

export interface JournalExportRowView {
  id: string;
  format: JournalExportFormat;
  createdAt: string;
  actor: {
    id: string;
    name: string;
  };
  entryCount: number;
  totalDebit: number;
  journalHash: string;
  fileHash: string;
  changedSince: boolean;
}

export interface JournalExportsResponse {
  period: string;
  currentHash: string;
  exports: JournalExportRowView[];
}
