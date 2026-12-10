import type {
  AccountType,
  ChannelKind,
  ExpenseCategory,
  FundKind,
  PaymentMethod,
  PayoutMethod,
  VendorBillPaidMethod,
} from '../../generated/prisma/client.js';

export const HELD_FUND_KINDS: readonly FundKind[] = ['SINKING', 'RESERVE', 'LEVY'] as const;

export function isHeldFundKind(kind: FundKind | null | undefined): boolean {
  return kind === 'SINKING' || kind === 'RESERVE' || kind === 'LEVY';
}

export const ACCOUNT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/;
export const MAX_ACCOUNT_NAME_LEN = 80;

export interface DefaultAccountDef {
  code: string;
  name: string;
  type: AccountType;
}

export const DEFAULT_ACCOUNTS: readonly DefaultAccountDef[] = [
  { code: '1000', name: 'Cash on hand', type: 'ASSET' },
  { code: '1010', name: 'M-Pesa collections', type: 'ASSET' },
  { code: '1015', name: 'M-Pesa payouts', type: 'ASSET' },
  { code: '1020', name: 'Bank', type: 'ASSET' },
  { code: '1100', name: 'Tenant receivables', type: 'ASSET' },
  { code: '2000', name: 'Accounts payable', type: 'LIABILITY' },
  { code: '2100', name: 'Tenant prepayments', type: 'LIABILITY' },
  { code: '2200', name: 'Tenant deposits held', type: 'LIABILITY' },
  { code: '2300', name: 'Rent billed for landlords', type: 'LIABILITY' },
  { code: '2310', name: 'Landlord funds payable', type: 'LIABILITY' },
  { code: '2320', name: 'Due to lenders', type: 'LIABILITY' },
  { code: '2400', name: 'Withholding tax payable', type: 'LIABILITY' },
  { code: '2600', name: 'Sinking and reserve funds held', type: 'LIABILITY' },
  { code: '3000', name: 'Opening balances', type: 'EQUITY' },
  { code: '4000', name: 'Rent income', type: 'INCOME' },
  { code: '4100', name: 'Service charges and utilities', type: 'INCOME' },
  { code: '4200', name: 'Move-in fees', type: 'INCOME' },
  { code: '4300', name: 'Late fees', type: 'INCOME' },
  { code: '4500', name: 'Commission income', type: 'INCOME' },
  { code: '4600', name: 'Stay income', type: 'INCOME' },
  { code: '4900', name: 'Other income', type: 'INCOME' },
  { code: '4950', name: 'Credit notes and allowances', type: 'INCOME' },
  { code: '5000', name: 'Repairs and maintenance', type: 'EXPENSE' },
  { code: '5100', name: 'Utilities', type: 'EXPENSE' },
  { code: '5200', name: 'Security', type: 'EXPENSE' },
  { code: '5300', name: 'Cleaning', type: 'EXPENSE' },
  { code: '5400', name: 'Salaries and wages', type: 'EXPENSE' },
  { code: '5500', name: 'Taxes and rental income tax', type: 'EXPENSE' },
  { code: '5600', name: 'Insurance', type: 'EXPENSE' },
  { code: '5700', name: 'Management fees', type: 'EXPENSE' },
  { code: '5800', name: 'Rent paid', type: 'EXPENSE' },
  { code: '5900', name: 'Other expenses', type: 'EXPENSE' },
  { code: '5950', name: 'Landlord adjustments', type: 'EXPENSE' },
] as const;

export const DEFAULT_ACCOUNT_MAP = new Map<string, DefaultAccountDef>(
  DEFAULT_ACCOUNTS.map((a) => [a.code, a]),
);

export interface FixedPostingKeyDef {
  key: string;
  label: string;
  group: string;
  type: AccountType;
  defaultCode: string;
}

export const EXPENSE_CATEGORIES_ORDERED: readonly ExpenseCategory[] = [
  'REPAIRS',
  'UTILITIES',
  'SECURITY',
  'CLEANING',
  'SALARIES',
  'TAXES',
  'INSURANCE',
  'MANAGEMENT',
  'RENT',
  'OTHER',
] as const;

const EXPENSE_LABELS: Record<ExpenseCategory, string> = {
  REPAIRS: 'Repairs and maintenance',
  UTILITIES: 'Utilities',
  SECURITY: 'Security',
  CLEANING: 'Cleaning',
  SALARIES: 'Salaries and wages',
  TAXES: 'Taxes and rental income tax',
  INSURANCE: 'Insurance',
  MANAGEMENT: 'Management fees',
  RENT: 'Rent paid',
  OTHER: 'Other expenses',
};

export const FIXED_POSTING_KEYS: readonly FixedPostingKeyDef[] = [
  {
    key: 'RECEIVABLES',
    label: 'Tenant receivables',
    group: 'Balances',
    type: 'ASSET',
    defaultCode: '1100',
  },
  {
    key: 'TENANT_CREDIT',
    label: 'Tenant prepayments',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2100',
  },
  {
    key: 'DEPOSITS_HELD',
    label: 'Tenant deposits held',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2200',
  },
  {
    key: 'LANDLORD_BILLED',
    label: 'Rent billed for landlords',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2300',
  },
  {
    key: 'LANDLORD_PAYABLE',
    label: 'Landlord funds payable',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2310',
  },
  {
    key: 'DUE_TO_LENDERS',
    label: 'Due to lenders',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2320',
  },
  {
    key: 'FUNDS_HELD',
    label: 'Sinking and reserve funds held',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2600',
  },
  {
    key: 'ACCOUNTS_PAYABLE',
    label: 'Accounts payable',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2000',
  },
  {
    key: 'WHT_PAYABLE',
    label: 'Withholding tax payable',
    group: 'Balances',
    type: 'LIABILITY',
    defaultCode: '2400',
  },
  {
    key: 'OPENING_BALANCES',
    label: 'Opening balances',
    group: 'Balances',
    type: 'EQUITY',
    defaultCode: '3000',
  },
  {
    key: 'CASH_IN:MPESA',
    label: 'M-Pesa collections',
    group: 'Cash & bank',
    type: 'ASSET',
    defaultCode: '1010',
  },
  {
    key: 'CASH_IN:BANK',
    label: 'Bank collections',
    group: 'Cash & bank',
    type: 'ASSET',
    defaultCode: '1020',
  },
  {
    key: 'CASH_IN:CASH',
    label: 'Cash collections',
    group: 'Cash & bank',
    type: 'ASSET',
    defaultCode: '1000',
  },
  {
    key: 'MONEY_OUT:MPESA',
    label: 'M-Pesa payouts',
    group: 'Cash & bank',
    type: 'ASSET',
    defaultCode: '1015',
  },
  {
    key: 'MONEY_OUT:BANK',
    label: 'Bank payouts',
    group: 'Cash & bank',
    type: 'ASSET',
    defaultCode: '1020',
  },
  {
    key: 'MONEY_OUT:CASH',
    label: 'Cash payouts',
    group: 'Cash & bank',
    type: 'ASSET',
    defaultCode: '1000',
  },
  {
    key: 'INCOME_RENT',
    label: 'Rent income',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4000',
  },
  {
    key: 'INCOME_CHARGE',
    label: 'Service charges and utilities',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4100',
  },
  {
    key: 'INCOME_MOVE_IN',
    label: 'Move-in fees',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4200',
  },
  {
    key: 'INCOME_LATE_FEE',
    label: 'Late fees',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4300',
  },
  {
    key: 'INCOME_COMMISSION',
    label: 'Commission income',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4500',
  },
  {
    key: 'STAY_INCOME',
    label: 'Stay income',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4600',
  },
  {
    key: 'INCOME_ADJUSTMENT',
    label: 'Other income & adjustments',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4900',
  },
  {
    key: 'INCOME_CREDIT_NOTES',
    label: 'Credit notes and allowances',
    group: 'Income',
    type: 'INCOME',
    defaultCode: '4950',
  },
  ...EXPENSE_CATEGORIES_ORDERED.map((cat, i) => ({
    key: `EXPENSE:${cat}`,
    label: EXPENSE_LABELS[cat],
    group: 'Expenses',
    type: 'EXPENSE' as AccountType,
    defaultCode: String(5000 + i * 100),
  })),
  {
    key: 'LANDLORD_ADJUSTMENTS',
    label: 'Landlord adjustments',
    group: 'Expenses',
    type: 'EXPENSE',
    defaultCode: '5950',
  },
];

export const FIXED_POSTING_KEY_MAP = new Map<string, FixedPostingKeyDef>(
  FIXED_POSTING_KEYS.map((k) => [k.key, k]),
);

export function cashInKeyForChannelKind(kind: ChannelKind): string {
  switch (kind) {
    case 'MPESA_PAYBILL':
    case 'MPESA_TILL':
      return 'CASH_IN:MPESA';
    case 'BANK_ACCOUNT':
    case 'CHEQUE':
      return 'CASH_IN:BANK';
    case 'CASH':
      return 'CASH_IN:CASH';
  }
}

export function cashInKeyForPaymentMethod(method: Exclude<PaymentMethod, 'DEPOSIT'>): string {
  return cashInKeyForChannelKind(method);
}

export function moneyOutKeyForVendorBillMethod(method: VendorBillPaidMethod): string {
  switch (method) {
    case 'MPESA':
      return 'MONEY_OUT:MPESA';
    case 'BANK':
    case 'CHEQUE':
      return 'MONEY_OUT:BANK';
    case 'CASH':
      return 'MONEY_OUT:CASH';
  }
}

export function moneyOutKeyForRemittanceMethod(method: PayoutMethod): string {
  switch (method) {
    case 'MPESA':
      return 'MONEY_OUT:MPESA';
    case 'BANK':
    case 'CHEQUE':
      return 'MONEY_OUT:BANK';
  }
}

export function moneyOutKeyForStayMethod(method: Exclude<PaymentMethod, 'DEPOSIT'>): string {
  switch (method) {
    case 'MPESA_PAYBILL':
    case 'MPESA_TILL':
      return 'MONEY_OUT:MPESA';
    case 'BANK_ACCOUNT':
    case 'CHEQUE':
      return 'MONEY_OUT:BANK';
    case 'CASH':
      return 'MONEY_OUT:CASH';
  }
}

export function chargePostingKey(chargeTypeName: string): string {
  return `CHARGE:${chargeTypeName.trim().toLowerCase()}`;
}

export interface OrgChartContext {
  channels: { id: string; label: string; kind: ChannelKind }[];
  chargeNames: string[];
  funds?: { id: string; name: string; propertyName: string; kind: FundKind }[];
}

export interface StoredAccount {
  code: string;
  name: string;
  type: AccountType;
}

export interface StoredMapping {
  key: string;
  code: string;
}

export interface EffectiveAccount {
  code: string;
  name: string;
  type: AccountType;
  isDefault: boolean;
  isRenamed: boolean;
}

export interface EffectiveMapping {
  key: string;
  label: string;
  group: string;
  type: AccountType;
  code: string;
  parentKey: string | null;
  isDefault: boolean;
}

export interface EffectiveChart {
  accounts: EffectiveAccount[];
  mappings: EffectiveMapping[];
  accountByCode: Map<string, EffectiveAccount>;
  mappingByKey: Map<string, EffectiveMapping>;
  resolve(key: string): EffectiveAccount;
}

interface KeySpec {
  key: string;
  label: string;
  group: string;
  type: AccountType;
  defaultCode: string | null;
  parentKey: string | null;
}

function buildKeySpecs(orgCtx: OrgChartContext): KeySpec[] {
  const specs: KeySpec[] = FIXED_POSTING_KEYS.map((k) => ({
    key: k.key,
    label: k.label,
    group: k.group,
    type: k.type,
    defaultCode: k.defaultCode,
    parentKey: null,
  }));

  for (const ch of orgCtx.channels) {
    specs.push({
      key: `CHANNEL:${ch.id}`,
      label: `${ch.label} (payment channel)`,
      group: 'Payment channels',
      type: 'ASSET',
      defaultCode: null,
      parentKey: cashInKeyForChannelKind(ch.kind),
    });
  }

  const seenCharges = new Set<string>();
  const sortedCharges = [...orgCtx.chargeNames]
    .map((n) => n.trim())
    .filter(Boolean)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  for (const name of sortedCharges) {
    const key = chargePostingKey(name);
    if (seenCharges.has(key)) continue;
    seenCharges.add(key);
    specs.push({
      key,
      label: `${name} (charge)`,
      group: 'Charges',
      type: 'INCOME',
      defaultCode: null,
      parentKey: 'INCOME_CHARGE',
    });
  }

  for (const f of orgCtx.funds ?? []) {
    if (!isHeldFundKind(f.kind)) continue;
    specs.push({
      key: `FUND:${f.id}`,
      label: `${f.name} · ${f.propertyName} (fund)`,
      group: 'Funds',
      type: 'LIABILITY',
      defaultCode: null,
      parentKey: 'FUNDS_HELD',
    });
  }

  return specs;
}

export function buildEffectiveChart(
  storedAccounts: readonly StoredAccount[],
  storedMappings: readonly StoredMapping[],
  orgCtx: OrgChartContext,
): EffectiveChart {
  const accountMap = new Map<string, EffectiveAccount>();
  for (const d of DEFAULT_ACCOUNTS) {
    accountMap.set(d.code, {
      code: d.code,
      name: d.name,
      type: d.type,
      isDefault: true,
      isRenamed: false,
    });
  }
  for (const s of storedAccounts) {
    const def = DEFAULT_ACCOUNT_MAP.get(s.code);
    if (def) {
      accountMap.set(s.code, {
        code: def.code,
        name: s.name,
        type: def.type,
        isDefault: true,
        isRenamed: s.name !== def.name,
      });
    } else {
      accountMap.set(s.code, {
        code: s.code,
        name: s.name,
        type: s.type,
        isDefault: false,
        isRenamed: false,
      });
    }
  }
  const accounts = [...accountMap.values()].sort((a, b) => a.code.localeCompare(b.code));

  const overrideMap = new Map(storedMappings.map((m) => [m.key, m.code]));
  const specs = buildKeySpecs(orgCtx);
  const resolvedCode = new Map<string, string>();
  const mappings: EffectiveMapping[] = [];

  for (const spec of specs) {
    const fallbackCode =
      spec.parentKey !== null
        ? (resolvedCode.get(spec.parentKey) ??
          FIXED_POSTING_KEY_MAP.get(spec.parentKey)!.defaultCode)
        : spec.defaultCode!;
    const override = overrideMap.get(spec.key);
    const code = override && accountMap.has(override) ? override : fallbackCode;
    resolvedCode.set(spec.key, code);
    mappings.push({
      key: spec.key,
      label: spec.label,
      group: spec.group,
      type: spec.type,
      code,
      parentKey: spec.parentKey,
      isDefault: code === fallbackCode,
    });
  }

  const mappingByKey = new Map(mappings.map((m) => [m.key, m]));

  const resolve = (key: string): EffectiveAccount => {
    const m = mappingByKey.get(key);
    if (m) {
      const acc = accountMap.get(m.code);
      if (acc) return acc;
    }
    if (key.startsWith('CHARGE:')) {
      return resolve('INCOME_CHARGE');
    }
    if (key.startsWith('FUND:')) {
      return resolve('FUNDS_HELD');
    }
    throw new Error(`Unknown posting key: ${key}`);
  };

  return {
    accounts,
    mappings,
    accountByCode: accountMap,
    mappingByKey,
    resolve,
  };
}

export interface ChartValidationError {
  field: string;
  message: string;
}

export interface ChartSaveInput {
  accounts: { code: string; name: string; type: AccountType }[];
  mappings: { key: string; code: string }[];
}

export function validateAndDiffChart(
  input: ChartSaveInput,
  orgCtx: OrgChartContext,
):
  | { ok: true; accountsToStore: StoredAccount[]; mappingsToStore: StoredMapping[] }
  | { ok: false; errors: ChartValidationError[] } {
  const errors: ChartValidationError[] = [];
  const seenCodes = new Set<string>();
  const nextAccounts = new Map<string, { code: string; name: string; type: AccountType }>();

  // Seed with defaults; input overrides/renames defaults and defines the org's custom accounts.
  for (const d of DEFAULT_ACCOUNTS) {
    nextAccounts.set(d.code, { code: d.code, name: d.name, type: d.type });
  }

  input.accounts.forEach((a, idx) => {
    const code = a.code.trim();
    const name = a.name.trim();
    if (!ACCOUNT_CODE_RE.test(code)) {
      errors.push({
        field: `accounts[${idx}].code`,
        message: 'Code must be 1 to 20 letters, digits, . or -, starting with a letter or digit',
      });
      return;
    }
    if (name.length < 1 || name.length > MAX_ACCOUNT_NAME_LEN) {
      errors.push({
        field: `accounts[${idx}].name`,
        message: `Name must be 1 to ${MAX_ACCOUNT_NAME_LEN} characters`,
      });
      return;
    }
    if (seenCodes.has(code)) {
      errors.push({
        field: `accounts[${idx}].code`,
        message: `Account code ${code} is duplicated`,
      });
      return;
    }
    seenCodes.add(code);

    const def = DEFAULT_ACCOUNT_MAP.get(code);
    if (def && a.type !== def.type) {
      errors.push({
        field: `accounts[${idx}].type`,
        message: `Default account ${code} must keep type ${def.type}`,
      });
      return;
    }
    nextAccounts.set(code, { code, name, type: a.type });
  });

  const specs = buildKeySpecs(orgCtx);
  const specMap = new Map(specs.map((s) => [s.key, s]));
  const seenKeys = new Set<string>();
  const candidateMappings = new Map<string, string>();

  input.mappings.forEach((m, idx) => {
    const key = m.key.trim();
    const code = m.code.trim();
    const spec = specMap.get(key);
    if (!spec) {
      errors.push({
        field: `mappings[${idx}].key`,
        message: `Unknown posting key: ${key}`,
      });
      return;
    }
    if (seenKeys.has(key)) {
      errors.push({
        field: `mappings[${idx}].key`,
        message: `Posting key ${key} is duplicated`,
      });
      return;
    }
    seenKeys.add(key);

    const acc = nextAccounts.get(code);
    if (!acc) {
      errors.push({
        field: `mappings[${idx}].code`,
        message: `Account ${code} is not in the chart`,
      });
      return;
    }
    if (acc.type !== spec.type) {
      errors.push({
        field: `mappings[${idx}].code`,
        message: `Account ${code} must be of type ${spec.type}`,
      });
      return;
    }
    candidateMappings.set(key, code);
  });

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Strip accounts identical to their default; keep renamed defaults and custom accounts.
  const accountsToStore: StoredAccount[] = [];
  for (const acc of nextAccounts.values()) {
    const def = DEFAULT_ACCOUNT_MAP.get(acc.code);
    if (!def || def.name !== acc.name) {
      accountsToStore.push({ code: acc.code, name: acc.name, type: acc.type });
    }
  }
  accountsToStore.sort((a, b) => a.code.localeCompare(b.code));

  // Strip mappings equal to their default or parent's effective code.
  const effectiveFixedCode = new Map<string, string>();
  const mappingsToStore: StoredMapping[] = [];
  for (const spec of specs) {
    const fallbackCode =
      spec.parentKey !== null
        ? (effectiveFixedCode.get(spec.parentKey) ??
          FIXED_POSTING_KEY_MAP.get(spec.parentKey)!.defaultCode)
        : spec.defaultCode!;
    const chosen = candidateMappings.get(spec.key) ?? fallbackCode;
    if (spec.parentKey === null) {
      effectiveFixedCode.set(spec.key, chosen);
    }
    if (chosen !== fallbackCode) {
      mappingsToStore.push({ key: spec.key, code: chosen });
    }
  }

  return { ok: true, accountsToStore, mappingsToStore };
}
