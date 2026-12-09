# Phase 24, slice 3: monthly journal export

The third slice of Phase 24. Plan: `docs/plans/2026-12-09-phase-24-plan.md`. Slices 1 and 2
are built:
- `docs/plans/2026-12-09-phase-24-slice-1-chart-and-journal.md`;
- `docs/plans/2026-12-09-phase-24-slice-2-agencies-stays-funds.md`.

Read their decisions and review notes first. The journal itself doesn't change in this slice.

**The feature:** a month's journal can be downloaded in four formats, for the organisation's
accountant:
- a **generic CSV**;
- an **Excel workbook (XLSX)**, with the journal and the trial balance;
- a **Sage Pastel** general-ledger batch import file;
- a **QuickBooks Desktop** import file (IIF).

**Every export is recorded:** who ran it, when, the format, and two hashes. The page lists a
month's exports and shows which ones the books have changed since. Slice 4 (period locking)
will build on this record.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

### 1. Routes

Both routes need `accounting:view`, and both call `requireAllProperties()` first, like the
other four accounting routes. An export shows nothing that the Journal tab doesn't already
show.

**`GET /accounting/export`** downloads the file.

| Query | Rule |
|---|---|
| `period` | `YYYY-MM`, checked by `assertValidPeriod` (not in the future) |
| `format` | `csv`, `xlsx`, `pastel` or `iif` |
| `pastelPeriod` | Required when `format = pastel`, otherwise refused. Integer 1–13. |
| `dateOrder` | Only for `format = iif`, otherwise refused. `DMY` (default) or `MDY`. |

- **A month with no journal entries** is refused:
  `fieldInvalid('period', 'There are no journal entries in this month.')`.
- **Order of work:**
  1. build the journal as `getJournal` does;
  2. build the file;
  3. write the `JournalExport` row;
  4. send the file.

  If the file is refused (see the Pastel and IIF rules) no row is written.
- **Headers:** the same three as `sendCsv` (`Content-Type`, `Content-Disposition`,
  `Cache-Control: private, no-store`), with:

| Format | File name | Content-Type |
|---|---|---|
| `csv` | `journal-2025-03.csv` | `text/csv; charset=utf-8` |
| `xlsx` | `journal-2025-03.xlsx` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` |
| `pastel` | `journal-2025-03-pastel.csv` | `text/csv; charset=us-ascii` |
| `iif` | `journal-2025-03.iif` | `text/plain; charset=us-ascii` |

  The XLSX body is binary. Check in e2e that it arrives byte for byte: the response
  interceptors must not wrap or re-encode a `Buffer`.

**`GET /accounting/exports?period=YYYY-MM`** lists that month's exports, newest first, at
most 50.

```json
{
  "period": "2025-03",
  "currentHash": "<journalHash of the month now>",
  "exports": [
    {
      "id": "…",
      "format": "PASTEL",
      "createdAt": "…",
      "actor": { "id": "…", "name": "…" },
      "entryCount": 42,
      "totalDebit": 123450,
      "journalHash": "…",
      "fileHash": "…",
      "changedSince": false
    }
  ]
}
```

- `changedSince` is `journalHash !== currentHash`.
- An empty month gives `exports: []`. It isn't an error here.

### 2. The record: `JournalExport`

```prisma
enum JournalExportFormat {
  CSV
  XLSX
  PASTEL
  IIF
}

/// Phase 24, slice 3: one row per downloaded journal export. Never edited or deleted.
model JournalExport {
  id          String              @id @default(uuid(7)) @db.Uuid
  orgId       String              @db.Uuid
  period      String // YYYY-MM
  format      JournalExportFormat
  actorId     String              @db.Uuid
  journalHash String // sha256 hex of the journal's content, whatever the format
  fileHash    String // sha256 hex of the bytes sent
  entryCount  Int
  totalDebit  BigInt
  createdAt   DateTime            @default(now())

  @@index([orgId, period, createdAt])
  @@map("journal_exports")
}
```

- Add it to `ORG_SCOPED_MODELS`.
- `actorId` is the signed-in user from the org context.
- **Nothing edits or deletes these rows.**
- Add the migration (one new table and one enum). It doesn't change any other table.

**The two hashes:**
- **`journalHash`** tells whether the books for the month have changed, whatever format
  was downloaded.
  - It's the sha256 hex of `JSON.stringify` of the entries in journal order. Each entry is
    `[date, source.kind, source.id, memo, lines]`, and each line is
    `[code, name, debit, credit, propertyId]`.
  - Amounts are written as decimal strings of minor units.
  - It's a pure function, `journalHash(entries)`, in the new export module.
- **`fileHash`** is the sha256 hex of the exact bytes sent. With it, a file can later be
  matched to its export.

### 3. What every format shares

- **Entry numbers:**
  - entries are numbered 1, 2, 3… in journal order, which is already deterministic;
  - the number is written `KH000001`, zero-padded to 6 digits;
  - every format uses the same number. Running the same month again gives the same numbers,
    unless the books changed.
- **The text of an entry** is `<source number> - <memo>`, with a plain ASCII hyphen.
- **One row per journal line.**
  - Debits are positive and credits negative in the signed formats (Pastel and IIF).
  - Amounts are written with `toMajorString`, e.g. `1234.50` or `-1234.50`. There's no
    digit grouping.
- **Lines carry their property where they have one.** The export loads the properties named
  in the month's lines, archived ones included, for their `code` and `name`.
- **The source label** is the kind in sentence case: `LANDLORD_COLLECTION` becomes
  "Landlord collection". The Journal tab already shows it this way.

**ASCII text for Pastel and IIF.** Both are read by Windows desktop software that expects
ANSI text. So every text field is converted to ASCII the same way:
1. NFKD;
2. remove combining marks;
3. replace any character outside `0x20`–`0x7E` with `?`.

Both files have no BOM and use CRLF line endings, ending with a CRLF.

### 4. Generic CSV (`format = csv`)

Use `toCsv` from `common/http/csv.ts`, unchanged: BOM, CRLF and the formula guard. Its
columns:

| Entry | Date | Source | Number | Memo | Account code | Account name | Debit | Credit | Property code | Property name |
|---|---|---|---|---|---|---|---|---|---|---|

- The date is `YYYY-MM-DD`.
- **Debit and Credit:** fill only the line's own side, and leave the other cell empty.
- **Property code and name** are empty for a line with no property.

### 5. Excel workbook (`format = xlsx`)

There is no XLSX library in the backend.
- Add **`fflate`**, pinned to an exact version. It has no dependencies, and its licence is
  MIT; check both in your plan.
- **Write the SpreadsheetML by hand** in the new export module. Don't add a spreadsheet
  library.

**The parts:**
- `[Content_Types].xml`;
- `_rels/.rels`;
- `xl/workbook.xml`;
- `xl/_rels/workbook.xml.rels`;
- `xl/styles.xml`;
- `xl/worksheets/sheet1.xml`;
- `xl/worksheets/sheet2.xml`.

There's no `docProps`, so nothing in the file holds the time it was made.

**Sheet 1, "Journal":** the generic CSV's columns and rows.
- Amounts are number cells (`<v>`) with the built-in format `numFmtId="4"` (`#,##0.00`).
- Every other value is an inline string (`t="inlineStr"`). A spreadsheet never runs an
  inline string as a formula, so no apostrophe is needed.

**Sheet 2, "Trial balance":** the columns Code, Name, Type, Debit and Credit, from
`buildTrialBalance`, then a bold "Total" row.

**Styles:**

| Index | Style |
|---|---|
| 0 | default |
| 1 | bold, for the header rows |
| 2 | the number format |
| 3 | bold number, for the total row |

**XML text:**
- escape `& < > " '`;
- drop the characters XML 1.0 doesn't allow;
- keep all other Unicode, because XLSX is UTF-8.

**Deterministic bytes:** call `zipSync` with a fixed `mtime` (`1980-01-01T00:00:00`, the
earliest a zip can hold). The same journal must then give byte-identical files.

### 6. Sage Pastel (`format = pastel`)

This is the general-ledger journal batch import file, as Sage documents it.
- It's comma-delimited, with **no header row**, and has 18 columns per line.
- Every line is a general-ledger line (`G`).

| # | Column | Value |
|---|---|---|
| 1 | Period | `pastelPeriod` |
| 2 | Date | `DD/MM/YYYY` |
| 3 | GDC | `G` |
| 4 | Account | the Pastel account number (below) |
| 5 | Reference | the entry number, e.g. `KH000001` (8 characters) |
| 6 | Description | the entry's text, cut to 36 characters |
| 7 | Amount | signed: debit positive, credit negative |
| 8 | Tax type | `0` |
| 9 | Tax amount | `0.00` |
| 10–18 | Open item type, Projects code, Contra account, Exchange rate, Bank exchange rate, Batch ID, Discount tax type, Discount amount, Home amount | empty |

**The Pastel period** is the month's number in the organisation's Pastel financial year.
- KodiHQ doesn't know when that year starts, so the person exporting enters it.
- The page suggests the calendar month number.

**The Pastel account number:**
1. Remove `.` and `-` from the account code.
2. A code of 4 digits gets `000` added, so `1100` becomes `1100000` (Pastel's `1100/000`).
3. A code of 7 digits is used as it is.
4. Anything else is refused, and no file is made. The refusal names every code of the
   month's lines that doesn't fit, in code order:
   `fieldInvalid('format', 'Sage Pastel needs account codes of 4 or 7 digits. Change these on the Chart tab: 1100A, 2300-01.')`.

**Text fields:**
- convert them to ASCII (§3);
- replace commas and double quotes with spaces;
- then cut them to length;
- apply the same formula guard as `csvCell` (a leading `'`).

  Pastel doesn't read quoted fields reliably, so no field is quoted.

### 7. QuickBooks Desktop (`format = iif`)

This is a tab-delimited IIF file. In order, it holds:

1. **The accounts the month's lines use,** so QuickBooks creates each one with the right
   type. Without this, QuickBooks creates any account it doesn't know as a bank account.
   ```
   !ACCNT	NAME	ACCNTTYPE	ACCNUM
   ACCNT	Tenant receivables	OCASSET	1100
   ```
   They are listed in code order.
2. **The classes the month's lines use, one per property.** Plan decision 7 keeps the
   property on every line for this.
   ```
   !CLASS	NAME
   CLASS	CG Coral Gardens
   ```
   - A class name is `<property code> <property name>`, cut to 31 characters.
   - Property codes are unique per organisation, so class names are too.
   - They are listed in name order.
3. **One general journal per entry:**
   ```
   !TRNS	TRNSID	TRNSTYPE	DATE	ACCNT	CLASS	AMOUNT	DOCNUM	MEMO
   !SPL	SPLID	TRNSTYPE	DATE	ACCNT	CLASS	AMOUNT	DOCNUM	MEMO
   !ENDTRNS
   TRNS		GENERAL JOURNAL	01/03/2025	Tenant receivables	CG Coral Gardens	10000.00	KH000001	INV-2025-000901 - …
   SPL		GENERAL JOURNAL	01/03/2025	Rent income	CG Coral Gardens	-10000.00	KH000001	INV-2025-000901 - …
   ENDTRNS
   ```
   - The entry's first line is `TRNS`, and each further line is `SPL`.
   - Each entry's amounts sum to zero.
   - `TRNSID` and `SPLID` are empty.
   - `CLASS` is empty for a line with no property.
   - The date is `DD/MM/YYYY`, or `MM/DD/YYYY` when `dateOrder = MDY`. QuickBooks reads IIF
     dates in the computer's regional format, so the person exporting chooses.

**Account types:**

| KodiHQ | `ACCNTTYPE` |
|---|---|
| `ASSET` used by any `CHANNEL:`, `CASH_IN:` or `MONEY_OUT:` key in the effective chart | `BANK` |
| any other `ASSET` | `OCASSET` |
| `LIABILITY` | `OCLIAB` |
| `EQUITY` | `EQUITY` |
| `INCOME` | `INC` |
| `EXPENSE` | `EXP` |

Receivables are deliberately `OCASSET`, not `AR`. QuickBooks requires a customer on every
`AR` line of a journal, and the journal has no customers. Say so in a comment.

**Refusals.** QuickBooks matches accounts by name. So the export is refused, and no file is
made, when one of the month's accounts has a name that:
- is longer than 31 characters;
- contains `:` (QuickBooks reads it as a sub-account);
- is the same as another of the month's accounts' names, ignoring case.

One `fieldInvalid('format', …)` names every account with a problem, by code, in code
order, e.g. "QuickBooks Desktop needs account names of at most 31 characters, without ':',
and different from each other. Change these on the Chart tab: 1100, 2300."

**Text fields:** convert them to ASCII (§3), then replace tabs, CR, LF and double quotes
with spaces. `MEMO` is cut to 255 characters.

### 8. The page

The Journal tab gets an **Export** section above the entries.

- **Format** select:
  - Generic CSV;
  - Excel (XLSX);
  - Sage Pastel;
  - QuickBooks Desktop (IIF).
- **Sage Pastel** also shows "Pastel period (1–13)". It defaults to the month number of the
  selected period, with the hint "The number of this month in your Pastel financial year."
- **QuickBooks Desktop** also shows "Date order": DD/MM/YYYY (the default) or MM/DD/YYYY.
- **A Download button.**
  - It's disabled while the journal is loading, and when the month has no entries.
  - It uses `api.download` and `saveBlob`, and saves the file under the server's file name.
  - A 422 shows its message in the section.
- **"Exports of <month>":** a small table from `GET /accounting/exports`, with:
  - When;
  - Who;
  - Format;
  - Entries;
  - Total;
  - a status: "Up to date", or "Changed since". The second has the hint "Records in this
    month changed after this export. Export again and replace it in your accounting
    system."

  It refreshes after each download. It's hidden when the month has no exports.
- **Property-limited staff** see the slice 2 `PROPERTY_SCOPE` message here, as on the
  other tabs.
- **Pure helpers in `rules.ts`:**
  - `defaultPastelPeriod(period)`;
  - the Pastel period check (an integer 1–13);
  - `exportFileName(period, format)`, used when the server sends no name.

## Out of scope

- **Period locking** (slice 4) and the online syncs (slices 5 and 6).
- **Exporting the chart of accounts on its own,** or importing one.
- **Pastel customer and supplier lines** (`D`/`C`), tax types, and project codes.
- **Xero or QuickBooks Online CSV layouts.** Their syncs come in slices 5 and 6.
- **Any change to the journal, the chart, or how either is built.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the `fflate` version you'll pin, with its licence and dependency count;
   - the new module's files and its pure functions;
   - how the controller sends a `Buffer`, and why the interceptors leave it alone;
   - the migration;
   - the files you will add or change;
   - the tests you will add, and any existing test you will edit and why.

   Stop if anything in the code doesn't match this brief. In particular, check that:
   - `JournalLine` carries `propertyId`, and the property's `code` is unique per
     organisation;
   - `toMajorString` writes no digit grouping;
   - the effective chart tells you which keys map to each account code.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The journal:** `accounting/journal-math.ts` (`buildJournal`, `journalTotals`,
  `buildTrialBalance`), `chart.ts` (the effective chart), and `accounting.service.ts`
  (`getJournal`, `assertValidPeriod`, `requireAllProperties()`).
- **CSV:** `common/http/csv.ts` (`toCsv`, `csvCell`, `sendCsv`), and `common/money/money.ts`
  (`toMajorString`).
- **Downloads in the web app:** `api.download` in `frontend/src/lib/api/client.ts`, and
  `saveBlob` as used by `features/agency/api.ts`.
- **The page:** `frontend/src/features/accounting/` (`AccountingPage.tsx`, `api.ts`,
  `rules.ts`, `types.ts`).
- **Org scoping:** `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.

## Tests that must exist

**Unit** (a new spec next to the export module)

1. **`journalHash`:**
   - it's the same for the same entries;
   - it changes when an amount, a memo, an account name or the order of entries changes.
2. **Generic CSV:** the exact text for a two-entry fixture. It checks the BOM, CRLF, the
   columns, the empty side of each line, and a line with no property.
3. **Pastel:**
   - the exact lines for a fixture: 18 columns, no header and no BOM;
   - `1000` becomes `1000000`, `1100.000` becomes `1100000`, and a 7-digit code is
     unchanged;
   - the date is `DD/MM/YYYY`;
   - the signs are right;
   - a 37-character description is cut to 36;
   - commas and quotes become spaces, and `é` becomes `e`;
   - a description starting with `=` gets the guard.
4. **The Pastel refusal** names every bad code (`1100A`, a 5-digit code, a 6-digit code
   after removing dots), and only those.
5. **IIF:**
   - the exact file for a fixture. Only the accounts and classes used appear, each with
     its type: `BANK` for a channel's account and for cash, `OCASSET` for receivables, then
     `OCLIAB`, `EQUITY`, `INC` and `EXP`;
   - the `TRNS`/`SPL`/`ENDTRNS` blocks sum to zero;
   - both date orders;
   - a class cut to 31 characters;
   - a line with no property has an empty `CLASS`;
   - tabs, newlines and quotes are removed from memos.
6. **The IIF refusals:** a name of 32 characters, a name with `:`, and two names that
   differ only in case. One error names all three.
7. **XLSX:**
   - unzip it with `fflate` in the test. All seven parts are there;
   - sheet 1 has one row per line plus the header;
   - amounts are `<v>` number cells, and text is inline strings;
   - `& < >` are escaped, and a control character is dropped;
   - sheet 2's total row equals `journalTotals`;
   - two builds of the same input are byte-identical.
8. **Every format has one row per journal line** for the slice 2 fixture that covers every
   source kind. In the IIF file, each block sums to zero.

**E2E** (new `test/accounting-3.e2e-spec.ts`)

9. **Each format downloads** for a seeded month, with the right `Content-Type` and file
   name.
   - The CSV's debit total equals the trial balance's.
   - The XLSX body starts with `PK` and unzips.
   - The Pastel file has one line per journal line.
   - Each IIF block sums to zero.
   - Each download writes one `JournalExport` with the actor, the format and
     `entryCount`, and its `fileHash` is the sha256 of the bytes received.
10. **`GET /accounting/exports`:**
    - it lists exports newest first, with the actor's name;
    - after a new payment in the month, `currentHash` changes, and the earlier exports
      show `changedSince: true`;
    - a new export after that shows `false`.
11. **Refusals, with 422:**
    - an empty month;
    - a future month;
    - a bad `format`;
    - `pastelPeriod` missing, `0` or `14` for Pastel;
    - `pastelPeriod` given for CSV;
    - a bad `dateOrder`;
    - `dateOrder` given for Pastel.

    None of them writes a `JournalExport`.
12. **Chart refusals:**
    - after `PUT /accounting/chart` renames account `1100`'s code to `1100A`, the Pastel
      export is refused, naming it;
    - after `1100` is renamed to a 40-character name, the IIF export is refused, naming it;
    - no row is written for either.
13. **Access:**
    - a built-in Manager (view only) can export;
    - a role without `accounting:view` gets 403;
    - property-limited staff get `403 PROPERTY_SCOPE` on both routes;
    - another organisation's exports aren't listed.

**Frontend** (`rules.test.ts`, and a page test if the page already has one)

14. `defaultPastelPeriod`, the Pastel period check, and `exportFileName`.
15. The Pastel period field shows only for Sage Pastel, and date order only for IIF. The
    Download button is disabled when the month has no entries.

## Legal / Compliance

- **Exports carry tenants', guests' and landlords' names and amounts** to the
  organisation's own accountant. The organisation is the data controller.
- **The record** shows who took each file and when.
- **Nothing is sent anywhere by KodiHQ:** the person downloads the file.

## Plan review changes (added at plan review)

Antigravity's plan is approved, with one correction to this brief and two clarifications.

**The correction: test 12 sets up the Pastel refusal differently.**
- A default account's code can't be changed. The chart identifies default accounts by code,
  and only their names can be edited.
- So the test adds a custom account `1100A` and maps `RECEIVABLES` to it, as the plan says.
- The IIF half is unchanged: it renames `1100` to a 40-character name.

**Clarifications:**
1. **Validate the export's query in the DTO wherever possible.** The global
   `ValidationPipe` already turns DTO errors into 422 through `AppError.validation`, and
   `forbidNonWhitelisted` refuses unknown fields.
   - `pastelPeriod` arrives as a string. Transform it to an integer and check 1–13 there.
   - The cross-field rules belong in the service, as `fieldInvalid` on that field: these
     are `pastelPeriod` required only for Pastel and `dateOrder` only for IIF.
2. **`exportFormState`** stays only if the panel uses it and test 15 covers it. Otherwise,
   leave it out.

**Confirmed against the code:**
- `fflate` 0.8.4 is on npm, under the MIT licence, with no dependencies.
- There are no global response interceptors. With `@Res()` and no passthrough, Nest sends
  the `Buffer` as it is, as `public-receipts.controller.ts` already does for PDFs.
- `JournalLine.propertyId` exists, and so does `@@unique([orgId, code])` on `Property`.
- `toMajorString` writes no digit grouping.
- `EffectiveChart.mappings` gives each key's account code.
- `renderToStaticMarkup` is already used in frontend tests.

## Progress

### What was built
- **Dependency & schema:**
  - Pinned `"fflate": "0.8.4"` (exact, MIT, 0 dependencies) in `backend/package.json`.
  - Added `JournalExportFormat` enum and `JournalExport` model to `backend/prisma/schema.prisma`, added `'JournalExport'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`, and created migration `backend/prisma/migrations/20270129090000_journal_exports/migration.sql` (applied to `hodi_dev` and `hodi_test`).
- **Pure export module (`backend/src/modules/accounting/journal-export.ts`):**
  - Implemented `journalHash`, `entryNumber` (`KH000001`), `entryText`, `sourceKindLabel`, `toAscii`, `formatPastelAccountCode`, `buildGenericCsv` (via `toCsv`), `buildXlsx` (hand-written 7-part SpreadsheetML with `inlineStr` text, `<v>` numeric cells with `numFmtId="4"`, styles 0–3, XML escaping & control-char stripping, no `docProps`, fixed `mtime: 1980-01-01T00:00:00Z` via `fflate.zipSync`), `buildPastel` (18-column no-header no-BOM ASCII CRLF with 4/7-digit account refusal, 36-char description truncation, comma/quote sanitization, formula guard), `buildIif` (tab-delimited ASCII CRLF with `!ACCNT`/`!CLASS`/`!TRNS`/`!SPL`/`!ENDTRNS`, `BANK`/`OCASSET`/`OCLIAB`/`EQUITY`/`INC`/`EXP`, 31-char / `:` / case-insensitive duplicate refusal, `DMY`/`MDY`), and `buildJournalExport`.
- **Routes, DTO & service:**
  - Added `ExportJournalQueryDto` in `backend/src/modules/accounting/accounting.dto.ts` validating `period`, `format`, `pastelPeriod` (transformed to int 1–13), and `dateOrder`.
  - Added `exportJournal` and `listExports` to `backend/src/modules/accounting/accounting.service.ts` (enforcing `requireAllProperties()`, cross-field `pastelPeriod`/`dateOrder` checks, empty-month refusal, property lookup including archived properties, `JournalExport` persistence only after file generation succeeds, and `changedSince` comparison against `currentHash`).
  - Added `GET /accounting/export` (sending raw `Buffer` via `@Res()` after service returns with `Content-Type`, `Content-Disposition`, and `Cache-Control: private, no-store`) and `GET /accounting/exports` in `backend/src/modules/accounting/accounting.controller.ts`, both guarded by `@RequirePermission('accounting:view')`.
- **Frontend (`frontend/src/features/accounting/`):**
  - Added export types in `types.ts`, `defaultPastelPeriod`, `isValidPastelPeriod`, `exportFileName`, and `EXPORT_FORMAT_LABELS` in `rules.ts`, and `useAccountingExports` + `useDownloadJournalExport` (`api.download` + `saveBlob`) in `api.ts`.
  - Added `JournalExportPanel` above the entries in `AccountingPage.tsx` (Format select, conditional Pastel period input with hint, conditional IIF date order select, Download button disabled while loading/empty/invalid, inline error display, and `"Exports of <month>"` table hidden when empty and refreshing after each download).
- **Tests:**
  - Backend unit (`backend/src/modules/accounting/journal-export.spec.ts`): tests 1–8 covering `journalHash`, CSV, Pastel, Pastel refusal, IIF, IIF refusals, XLSX unzip & determinism, and the full 20-source-kind slice 2 fixture.
  - Backend E2E (`backend/test/accounting-3.e2e-spec.ts`): tests 9–13 covering all 4 downloads & byte-exact `fileHash`, `GET /accounting/exports` & `changedSince`, query/empty/future refusals, chart refusals (custom `1100A` mapped to `RECEIVABLES` for Pastel; 40-char `1100` name for IIF), and role/property-scope/cross-org access.
  - Frontend (`frontend/src/features/accounting/rules.test.ts`): tests 14 & 15 covering `defaultPastelPeriod`, `isValidPastelPeriod`, `exportFileName`, and `JournalExportPanel` rendering via `renderToStaticMarkup`.

### What wasn't built / deviations
- Nothing omitted; `exportFormState` was left out per plan review clarification #2 since `JournalExportPanel` is tested directly in test 15. No changes to `hodi_app/` or `mobile/`, and nothing committed or pushed.

### Checks run
- **Database migrations:** `npx prisma generate` + `npx prisma migrate deploy` on `hodi_dev` and `hodi_test` — 100 migrations applied cleanly.
- **Backend format, lint & typecheck:** `npm run format && npm run lint && npm run typecheck` — 0 errors, 0 warnings.
- **Backend unit tests & build:** `npm test && npm run build` — 108/108 files, 635/635 tests passed; build succeeded.
- **Backend full E2E suite:** `npm run test:e2e` (all 90 files, single run) — **90/90 files, 673/673 tests passed**.
- **Frontend lint, typecheck, unit tests & build:** `npm run lint && npm run typecheck && npm test && npm run build` — 0 errors, 0 warnings; 100/100 test files passed (including tests 14 & 15 in `rules.test.ts`); build succeeded.

### Fixed after review (Claude)

- **Bug: the Excel export failed on a server whose timezone is west of UTC.**
  - The zip's fixed time was `1980-01-01T00:00:00Z`. Zip stores local time, so west of UTC
    that is 31 December 1979. `fflate` refuses it with "date not in range 1980-2099", and
    the download would fail with a 500.
  - Production runs in UTC, so it wasn't failing there. But a server or developer machine
    in, say, New York would fail, and the bytes depended on the server's timezone.
  - **Fix:** `journal-export.ts` now uses local midnight, `new Date(1980, 0, 1)`, built on
    each call. It is 1980-01-01 00:00 in every timezone, and the file's bytes are the same
    everywhere.
  - **Unit test 9** builds the same workbook in Nairobi and New York time, expects identical
    bytes, and checks the stored date and time. It fails on the code as delivered.
- **Mutation testing:** 37 mutants on `journal-export.ts`, `accounting.service.ts` and
  `accounting.dto.ts`; 33 killed as built. The four survivors are now killed:
  - the zip's fixed time replaced by the current time: unit test 9;
  - `CASH_IN:` keys dropped from the QuickBooks bank types, so an M-Pesa account with no
    channel (`1010`) would have been "other current asset". **Unit test 10** expects
    `BANK`;
  - the IIF memo cut at 256 instead of 255 characters: unit test 10;
  - the export route's period check removed. A future month was still refused, but as
    "empty", so the test couldn't tell. **E2E test 14** expects "Period cannot be in the
    future".
- **Not tested here:** no Excel, Pastel or QuickBooks is available on this machine.
  - The workbook follows the OOXML minimum and unzips and parses in the tests, but it
    hasn't been opened in Excel.
  - The Pastel and IIF layouts follow the vendors' documentation.

  Import one real file into each before an accountant relies on it.
