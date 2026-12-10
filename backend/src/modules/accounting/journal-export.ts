import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import type { AccountType, JournalExportFormat } from '../../generated/prisma/client.js';
import { AppError } from '../../common/errors/app-error.js';
import { toCsv, type Cell } from '../../common/http/csv.js';
import { toMajorString } from '../../common/money/money.js';
import type { EffectiveChart } from './chart.js';
import type { JournalEntry, JournalLine, JournalSourceKind, TrialBalance } from './journal-math.js';

export type ExportFormat = 'csv' | 'xlsx' | 'pastel' | 'iif';
export type IifDateOrder = 'DMY' | 'MDY';

export interface ExportPropertyInfo {
  id: string;
  code: string;
  name: string;
}

export interface JournalExportInput {
  period: string;
  entries: readonly JournalEntry[];
  trialBalance: TrialBalance;
  chart: EffectiveChart;
  propertiesById: ReadonlyMap<string, ExportPropertyInfo>;
}

export interface BuiltExportFile {
  format: JournalExportFormat;
  body: Buffer;
  contentType: string;
  filename: string;
  fileHash: string;
}

const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  ASSET: 'Asset',
  LIABILITY: 'Liability',
  EQUITY: 'Equity',
  INCOME: 'Income',
  EXPENSE: 'Expense',
};

const CSV_HEADERS = [
  'Entry',
  'Date',
  'Source',
  'Number',
  'Memo',
  'Account code',
  'Account name',
  'Debit',
  'Credit',
  'Property code',
  'Property name',
];

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Deterministic sha256 hash of a month's journal entries, independent of export format.
 */
export function journalHash(entries: readonly JournalEntry[]): string {
  const payload = entries.map((e) => [
    e.date,
    e.source.kind,
    e.source.id,
    e.memo,
    e.lines.map((l) => [l.code, l.name, l.debit.toString(), l.credit.toString(), l.propertyId]),
  ]);
  return sha256Hex(JSON.stringify(payload));
}

export function entryNumber(indexZeroBased: number): string {
  return `KH${String(indexZeroBased + 1).padStart(6, '0')}`;
}

export function entryText(entry: Pick<JournalEntry, 'source' | 'memo'>): string {
  return `${entry.source.number} - ${entry.memo}`;
}

export function sourceKindLabel(kind: JournalSourceKind): string {
  const lower = kind.toLowerCase().replace(/_/g, ' ');
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Converts text to printable ASCII (0x20–0x7E) for desktop accounting software:
 * 1. NFKD; 2. strip combining marks; 3. replace any char outside 0x20–0x7E with '?'.
 */
export function toAscii(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x20-\x7e]/g, '?');
}

function signedLineAmount(line: Pick<JournalLine, 'debit' | 'credit'>): bigint {
  return line.debit > 0n ? line.debit : -line.credit;
}

function formatDateSlash(isoDate: string, order: IifDateOrder): string {
  const yyyy = isoDate.slice(0, 4);
  const mm = isoDate.slice(5, 7);
  const dd = isoDate.slice(8, 10);
  return order === 'MDY' ? `${mm}/${dd}/${yyyy}` : `${dd}/${mm}/${yyyy}`;
}

// ---------------------------------------------------------------------------
// Generic CSV
// ---------------------------------------------------------------------------

export function buildGenericCsv(input: JournalExportInput): Buffer {
  const rows: Cell[][] = [];
  input.entries.forEach((entry, idx) => {
    const num = entryNumber(idx);
    const srcLabel = sourceKindLabel(entry.source.kind);
    for (const line of entry.lines) {
      const prop = line.propertyId ? input.propertiesById.get(line.propertyId) : undefined;
      rows.push([
        num,
        entry.date,
        srcLabel,
        entry.source.number,
        entry.memo,
        line.code,
        line.name,
        line.debit > 0n ? line.debit : '',
        line.credit > 0n ? line.credit : '',
        prop?.code ?? '',
        prop?.name ?? '',
      ]);
    }
  });
  return Buffer.from(toCsv(CSV_HEADERS, rows), 'utf8');
}

// ---------------------------------------------------------------------------
// Excel workbook (XLSX) — hand-written SpreadsheetML zipped with fflate
// ---------------------------------------------------------------------------

function xmlText(raw: string): string {
  // Drop characters disallowed in XML 1.0 (control chars except TAB, LF, CR; plus FFFE/FFFF).
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(colIdxZeroBased: number): string {
  let n = colIdxZeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function inlineStrCell(rowNum: number, colIdx: number, value: string, styleIdx = 0): string {
  const ref = `${colLetter(colIdx)}${rowNum}`;
  const s = styleIdx > 0 ? ` s="${styleIdx}"` : '';
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

function numberCell(rowNum: number, colIdx: number, minor: bigint, styleIdx: number): string {
  const ref = `${colLetter(colIdx)}${rowNum}`;
  return `<c r="${ref}" s="${styleIdx}"><v>${toMajorString(minor)}</v></c>`;
}

function buildWorksheetXml(rowXmls: string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowXmls.join('')}</sheetData>` +
    '</worksheet>'
  );
}

export function buildXlsx(input: JournalExportInput): Buffer {
  // Sheet 1: Journal
  const s1Rows: string[] = [];
  s1Rows.push(`<row r="1">${CSV_HEADERS.map((h, c) => inlineStrCell(1, c, h, 1)).join('')}</row>`);
  let rowNum = 2;
  input.entries.forEach((entry, idx) => {
    const num = entryNumber(idx);
    const srcLabel = sourceKindLabel(entry.source.kind);
    for (const line of entry.lines) {
      const prop = line.propertyId ? input.propertiesById.get(line.propertyId) : undefined;
      const cells = [
        inlineStrCell(rowNum, 0, num),
        inlineStrCell(rowNum, 1, entry.date),
        inlineStrCell(rowNum, 2, srcLabel),
        inlineStrCell(rowNum, 3, entry.source.number),
        inlineStrCell(rowNum, 4, entry.memo),
        inlineStrCell(rowNum, 5, line.code),
        inlineStrCell(rowNum, 6, line.name),
        line.debit > 0n ? numberCell(rowNum, 7, line.debit, 2) : '',
        line.credit > 0n ? numberCell(rowNum, 8, line.credit, 2) : '',
        inlineStrCell(rowNum, 9, prop?.code ?? ''),
        inlineStrCell(rowNum, 10, prop?.name ?? ''),
      ];
      s1Rows.push(`<row r="${rowNum}">${cells.join('')}</row>`);
      rowNum++;
    }
  });

  // Sheet 2: Trial balance
  const tbHeaders = ['Code', 'Name', 'Type', 'Debit', 'Credit'];
  const s2Rows: string[] = [];
  s2Rows.push(`<row r="1">${tbHeaders.map((h, c) => inlineStrCell(1, c, h, 1)).join('')}</row>`);
  let tbRowNum = 2;
  for (const r of input.trialBalance.rows) {
    const cells = [
      inlineStrCell(tbRowNum, 0, r.code),
      inlineStrCell(tbRowNum, 1, r.name),
      inlineStrCell(tbRowNum, 2, ACCOUNT_TYPE_LABELS[r.type]),
      r.debit > 0n ? numberCell(tbRowNum, 3, r.debit, 2) : '',
      r.credit > 0n ? numberCell(tbRowNum, 4, r.credit, 2) : '',
    ];
    s2Rows.push(`<row r="${tbRowNum}">${cells.join('')}</row>`);
    tbRowNum++;
  }
  const totalCells = [
    inlineStrCell(tbRowNum, 0, 'Total', 1),
    inlineStrCell(tbRowNum, 1, '', 1),
    inlineStrCell(tbRowNum, 2, '', 1),
    numberCell(tbRowNum, 3, input.trialBalance.totals.debit, 3),
    numberCell(tbRowNum, 4, input.trialBalance.totals.credit, 3),
  ];
  s2Rows.push(`<row r="${tbRowNum}">${totalCells.join('')}</row>`);

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '</Types>';

  const rootRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' +
    '<sheet name="Journal" sheetId="1" r:id="rId1"/>' +
    '<sheet name="Trial balance" sheetId="2" r:id="rId2"/>' +
    '</sheets>' +
    '</workbook>';

  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  // Styles: 0 = default, 1 = bold, 2 = number (numFmtId="4" #,##0.00), 3 = bold number
  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="4">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>' +
    '</cellXfs>' +
    '</styleSheet>';

  // Zip stores local time, so local midnight is 1980-01-01 00:00 in any server timezone. A UTC
  // date would be 1979 west of UTC, which zip can't hold. Built per call so the bytes don't
  // depend on the timezone the module was loaded in.
  const mtime = new Date(1980, 0, 1);
  const zipped = zipSync(
    {
      '[Content_Types].xml': [strToU8(contentTypesXml), { mtime }],
      '_rels/.rels': [strToU8(rootRelsXml), { mtime }],
      'xl/workbook.xml': [strToU8(workbookXml), { mtime }],
      'xl/_rels/workbook.xml.rels': [strToU8(workbookRelsXml), { mtime }],
      'xl/styles.xml': [strToU8(stylesXml), { mtime }],
      'xl/worksheets/sheet1.xml': [strToU8(buildWorksheetXml(s1Rows)), { mtime }],
      'xl/worksheets/sheet2.xml': [strToU8(buildWorksheetXml(s2Rows)), { mtime }],
    },
    { mtime },
  );

  return Buffer.from(zipped);
}

// ---------------------------------------------------------------------------
// Sage Pastel (18-column GL batch import CSV, no header, ASCII, CRLF)
// ---------------------------------------------------------------------------

export function formatPastelAccountCode(code: string): string | null {
  const stripped = code.replace(/[.-]/g, '');
  if (/^\d{4}$/.test(stripped)) return `${stripped}000`;
  if (/^\d{7}$/.test(stripped)) return stripped;
  return null;
}

function pastelText(raw: string, maxLen: number): string {
  const ascii = toAscii(raw).replace(/[",]/g, ' ').slice(0, maxLen);
  return /^[=+\-@\t\r]/.test(ascii) ? `'${ascii}` : ascii;
}

export function buildPastel(input: JournalExportInput, pastelPeriod: number): Buffer {
  const usedCodes = new Set<string>();
  for (const e of input.entries) {
    for (const l of e.lines) usedCodes.add(l.code);
  }
  const pastelByCode = new Map<string, string>();
  const badCodes: string[] = [];
  for (const code of [...usedCodes].sort((a, b) => a.localeCompare(b))) {
    const formatted = formatPastelAccountCode(code);
    if (formatted === null) {
      badCodes.push(code);
    } else {
      pastelByCode.set(code, formatted);
    }
  }
  if (badCodes.length > 0) {
    throw AppError.fieldInvalid(
      'format',
      `Sage Pastel needs account codes of 4 or 7 digits. Change these on the Chart tab: ${badCodes.join(', ')}.`,
    );
  }

  const lines: string[] = [];
  input.entries.forEach((entry, idx) => {
    const ref = entryNumber(idx);
    const dateStr = formatDateSlash(entry.date, 'DMY');
    const desc = pastelText(entryText(entry), 36);
    for (const line of entry.lines) {
      const cols = [
        String(pastelPeriod),
        dateStr,
        'G',
        pastelByCode.get(line.code)!,
        ref,
        desc,
        toMajorString(signedLineAmount(line)),
        '0',
        '0.00',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ];
      lines.push(cols.join(','));
    }
  });

  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'ascii');
}

// ---------------------------------------------------------------------------
// QuickBooks Desktop (IIF, tab-delimited, ASCII, CRLF)
// ---------------------------------------------------------------------------

function iifText(raw: string): string {
  return toAscii(raw.replace(/[\t\r\n"]/g, ' '));
}

export function bankAccountCodes(chart: EffectiveChart): Set<string> {
  const bankCodes = new Set<string>();
  for (const m of chart.mappings) {
    if (
      m.key.startsWith('CHANNEL:') ||
      m.key.startsWith('CASH_IN:') ||
      m.key.startsWith('MONEY_OUT:')
    ) {
      bankCodes.add(m.code);
    }
  }
  return bankCodes;
}

export function iifAccountType(
  code: string,
  type: AccountType,
  bankCodes: ReadonlySet<string>,
): string {
  switch (type) {
    case 'ASSET':
      // Receivables are deliberately OCASSET, not AR: QuickBooks requires a customer on every
      // AR line of a general journal, and the journal carries no customer records.
      return bankCodes.has(code) ? 'BANK' : 'OCASSET';
    case 'LIABILITY':
      return 'OCLIAB';
    case 'EQUITY':
      return 'EQUITY';
    case 'INCOME':
      return 'INC';
    case 'EXPENSE':
      return 'EXP';
  }
}

export function buildIif(input: JournalExportInput, dateOrder: IifDateOrder): Buffer {
  const bankCodes = bankAccountCodes(input.chart);

  // Gather distinct accounts used in the month's lines
  const usedAccountsMap = new Map<string, { code: string; name: string; type: AccountType }>();
  for (const e of input.entries) {
    for (const l of e.lines) {
      if (!usedAccountsMap.has(l.code)) {
        const acc = input.chart.accountByCode.get(l.code);
        usedAccountsMap.set(l.code, {
          code: l.code,
          name: iifText(acc?.name ?? l.name),
          type: acc?.type ?? 'ASSET',
        });
      }
    }
  }
  const usedAccounts = [...usedAccountsMap.values()].sort((a, b) => a.code.localeCompare(b.code));

  // Validate QuickBooks account name constraints
  const lowerCounts = new Map<string, number>();
  for (const a of usedAccounts) {
    const k = a.name.toLowerCase();
    lowerCounts.set(k, (lowerCounts.get(k) ?? 0) + 1);
  }
  const badAccountCodes: string[] = [];
  for (const a of usedAccounts) {
    if (
      a.name.length > 31 ||
      a.name.includes(':') ||
      (lowerCounts.get(a.name.toLowerCase()) ?? 0) > 1
    ) {
      badAccountCodes.push(a.code);
    }
  }
  if (badAccountCodes.length > 0) {
    throw AppError.fieldInvalid(
      'format',
      `QuickBooks Desktop needs account names of at most 31 characters, without ':', and different from each other. Change these on the Chart tab: ${badAccountCodes.join(', ')}.`,
    );
  }

  // Gather distinct classes used (one per property referenced by any line)
  const classNameByPropertyId = new Map<string, string>();
  for (const e of input.entries) {
    for (const l of e.lines) {
      if (l.propertyId && !classNameByPropertyId.has(l.propertyId)) {
        const prop = input.propertiesById.get(l.propertyId);
        if (prop) {
          classNameByPropertyId.set(
            l.propertyId,
            iifText(`${prop.code} ${prop.name}`).slice(0, 31),
          );
        }
      }
    }
  }
  const classNames = [...new Set(classNameByPropertyId.values())].sort((a, b) =>
    a.localeCompare(b),
  );

  const out: string[] = [];

  // 1. !ACCNT
  out.push(['!ACCNT', 'NAME', 'ACCNTTYPE', 'ACCNUM'].join('\t'));
  for (const a of usedAccounts) {
    out.push(
      ['ACCNT', a.name, iifAccountType(a.code, a.type, bankCodes), iifText(a.code)].join('\t'),
    );
  }

  // 2. !CLASS
  out.push(['!CLASS', 'NAME'].join('\t'));
  for (const cls of classNames) {
    out.push(['CLASS', cls].join('\t'));
  }

  // 3. !TRNS / !SPL / !ENDTRNS
  out.push(
    ['!TRNS', 'TRNSID', 'TRNSTYPE', 'DATE', 'ACCNT', 'CLASS', 'AMOUNT', 'DOCNUM', 'MEMO'].join(
      '\t',
    ),
  );
  out.push(
    ['!SPL', 'SPLID', 'TRNSTYPE', 'DATE', 'ACCNT', 'CLASS', 'AMOUNT', 'DOCNUM', 'MEMO'].join('\t'),
  );
  out.push('!ENDTRNS');

  input.entries.forEach((entry, idx) => {
    const docNum = entryNumber(idx);
    const dateStr = formatDateSlash(entry.date, dateOrder);
    const memo = iifText(entryText(entry)).slice(0, 255);
    entry.lines.forEach((line, lineIdx) => {
      const rowKind = lineIdx === 0 ? 'TRNS' : 'SPL';
      const accName = usedAccountsMap.get(line.code)!.name;
      const cls = line.propertyId ? (classNameByPropertyId.get(line.propertyId) ?? '') : '';
      const amt = toMajorString(signedLineAmount(line));
      out.push(
        [rowKind, '', 'GENERAL JOURNAL', dateStr, accName, cls, amt, docNum, memo].join('\t'),
      );
    });
    out.push('ENDTRNS');
  });

  return Buffer.from(`${out.join('\r\n')}\r\n`, 'ascii');
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export function buildJournalExport(
  input: JournalExportInput,
  opts: { format: ExportFormat; pastelPeriod?: number; dateOrder?: IifDateOrder },
): BuiltExportFile {
  switch (opts.format) {
    case 'csv': {
      const body = buildGenericCsv(input);
      return {
        format: 'CSV',
        body,
        contentType: 'text/csv; charset=utf-8',
        filename: `journal-${input.period}.csv`,
        fileHash: sha256Hex(body),
      };
    }
    case 'xlsx': {
      const body = buildXlsx(input);
      return {
        format: 'XLSX',
        body,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: `journal-${input.period}.xlsx`,
        fileHash: sha256Hex(body),
      };
    }
    case 'pastel': {
      const body = buildPastel(input, opts.pastelPeriod!);
      return {
        format: 'PASTEL',
        body,
        contentType: 'text/csv; charset=us-ascii',
        filename: `journal-${input.period}-pastel.csv`,
        fileHash: sha256Hex(body),
      };
    }
    case 'iif': {
      const body = buildIif(input, opts.dateOrder ?? 'DMY');
      return {
        format: 'IIF',
        body,
        contentType: 'text/plain; charset=us-ascii',
        filename: `journal-${input.period}.iif`,
        fileHash: sha256Hex(body),
      };
    }
  }
}
