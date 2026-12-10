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

export interface JournalLockStatus {
  locked: true;
  lockedAt: string;
  lockedBy: {
    id: string;
    name: string;
  };
  changedSinceLocked: boolean | null;
}

export interface JournalEntryView {
  date: string;
  source: {
    kind: string;
    id: string;
    number: string;
  };
  memo: string;
  lateFrom?: string;
  lines: JournalLineView[];
}

export interface JournalResponse {
  period: string;
  entries: JournalEntryView[];
  totals: {
    debit: number;
    credit: number;
  };
  lock: JournalLockStatus | null;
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
  lock: JournalLockStatus | null;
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

export type PeriodLockEventKind = 'LOCK' | 'UNLOCK';
export type PeriodLockEventStatus = 'APPLIED' | 'PENDING' | 'REJECTED';

export interface PeriodLockEventView {
  id: string;
  kind: PeriodLockEventKind;
  throughPeriod: string | null;
  status: PeriodLockEventStatus;
  reason: string | null;
  requestedBy: { id: string; name: string };
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  appliedAt: string | null;
  createdAt: string;
}

export interface AccountingLocksResponse {
  throughPeriod: string | null;
  pending: PeriodLockEventView | null;
  events: PeriodLockEventView[];
}

export type QuickBooksConnectionStatus = 'CONNECTED' | 'NEEDS_RECONNECT' | 'DISCONNECTED';
export type QuickBooksSyncTrigger = 'SCHEDULED' | 'MANUAL';
export type QuickBooksSyncAction = 'CREATED' | 'UPDATED' | 'DELETED' | 'FAILED';

export interface QuickBooksConnectionView {
  id: string;
  provider: 'QUICKBOOKS';
  companyName: string;
  status: QuickBooksConnectionStatus;
  syncFrom: string;
  syncRequestedAt: string | null;
  running: boolean;
  lastRunAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface QuickBooksAccountRowView {
  code: string;
  name: string;
  type: AccountType;
  externalId: string | null;
  externalName: string | null;
}

export interface QuickBooksExternalAccountView {
  id: string;
  name: string;
  acctNum: string | null;
  accountType: string;
  active: boolean;
}

export interface QuickBooksMonthView {
  period: string;
  completedAt: string | null;
  locked: boolean;
}

export interface QuickBooksRunView {
  id: string;
  trigger: QuickBooksSyncTrigger;
  startedById: string | null;
  startedAt: string;
  finishedAt: string | null;
  created: number;
  updated: number;
  deleted: number;
  failed: number;
  error: string | null;
}

export interface QuickBooksEventView {
  id: string;
  day: string;
  action: QuickBooksSyncAction;
  message: string | null;
  createdAt: string;
}

export interface QuickBooksStatusResponse {
  available: boolean;
  connection: QuickBooksConnectionView | null;
  accounts: QuickBooksAccountRowView[];
  months: QuickBooksMonthView[];
  runs: QuickBooksRunView[];
}

export interface QuickBooksRunEventsResponse {
  run: QuickBooksRunView;
  events: QuickBooksEventView[];
}
