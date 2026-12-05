import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useCan, useSession } from '../../lib/auth/useAuth';
import { formatDay, isDay, todayInNairobi } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { currentPeriod, formatPeriod, isPeriod } from '../../lib/periods';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { categoryText } from '../expenses/labels';
import { MonthPicker, PropertySelect } from '../billing/ui';
import { SignedAmount } from '../payments/ui';
import { useLandlordOptions, usePropertyOptions } from '../portfolio/api';
import { useListFilters } from '../portfolio/hooks';
import { personName } from '../portfolio/labels';
import { Badge } from '../portfolio/ui';
import { VACANCY_CLOSE_REASON, VACANCY_STATUS } from '../vacancies/rules';
import {
  downloadReportCsv,
  downloadVacancyReportCsv,
  reportsErrorMessage,
  useReport,
} from './api';
import {
  buildSourceShareRows,
  checkMonthRange,
  checkVacancyDateRange,
  daysBetween,
  defaultVacancyReportRange,
  formatRate,
  formatReportDays,
  mriNotice,
  mriRate,
  pnlCategories,
  readReportTab,
} from './rules';
import type { ReportTab } from './rules';
import type { ArrearsReport, OccupancyReport, PnlReport, VacancyReport } from './types';

/**
 * Reports (`/app/reports`): three tabs, each a table with totals and "Download CSV" for
 * the same figures — profit and loss per property over a month range (cash basis:
 * collected less expenses), arrears by age as of today, and occupancy with the vacant
 * units. Filters live in the address.
 */

const TABS: { id: ReportTab; label: string }[] = [
  { id: 'pnl', label: 'Profit & loss' },
  { id: 'arrears', label: 'Arrears' },
  { id: 'occupancy', label: 'Occupancy' },
  { id: 'vacancies', label: 'Vacancies' },
  { id: 'mri', label: 'Rental income tax' },
  { id: 'wht', label: 'Withholding tax' },
];

export function ReportsPage() {
  const filters = useListFilters();
  const tab = readReportTab(filters.get('tab'));
  const propertyId = filters.get('propertyId');

  return (
    <div className="pg">
      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Reports">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="pf__tab"
              onClick={() => filters.setFilter({ tab: t.id === 'pnl' ? '' : t.id })}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {tab === 'pnl' ? <PnlTab propertyId={propertyId} />
        : tab === 'arrears' ? <ArrearsTab propertyId={propertyId} />
          : tab === 'vacancies' ? <VacanciesTab propertyId={propertyId} />
            : tab === 'mri' ? <MriTab />
              : tab === 'wht' ? <WithholdingTaxTab />
                : <OccupancyTab propertyId={propertyId} />}
    </div>
  );
}

/** The property's code for a file name, when one property is chosen. */
function usePropertyCode(propertyId: string): string | undefined {
  const canSee = useCan('properties:view');
  const options = usePropertyOptions(canSee && Boolean(propertyId));
  return propertyId ? options.data?.data.find((p) => p.id === propertyId)?.code : undefined;
}

function DownloadCsv({
  onDownload,
  disabled,
  label = 'Download CSV',
}: {
  onDownload: () => Promise<void>;
  disabled?: boolean;
  label?: string;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await onDownload();
    } catch (error) {
      toast.failed(reportsErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="nx-btn pg-push" disabled={busy || disabled} onClick={run}>
      {busy ? 'Preparing…' : label}
    </button>
  );
}

function ReportState({ query, empty, children }: {
  query: { isPending: boolean; isError: boolean; error: unknown; data?: unknown };
  empty: boolean;
  children: ReactNode;
}) {
  if (query.isError && !query.data) return <p className="ad__error" role="alert">{reportsErrorMessage(query.error)}</p>;
  if (query.isPending) return <TableSkeleton />;
  return (
    <>
      {query.isError ? <p className="ad__error" role="alert">{reportsErrorMessage(query.error)}</p> : null}
      {empty ? null : children}
    </>
  );
}

// ---------------------------------------------------------------- P&L

function PnlTab({ propertyId }: { propertyId: string }) {
  const filters = useListFilters();
  const thisMonth = currentPeriod();
  const from = isPeriod(filters.get('from')) ? filters.get('from') : `${thisMonth.slice(0, 4)}-01`;
  const to = isPeriod(filters.get('to')) ? filters.get('to') : thisMonth;
  const rangeError = checkMonthRange(from, to, thisMonth);
  const params = { from, to, propertyId: propertyId || undefined };
  const report = useReport('pnl', params, !rangeError);
  const code = usePropertyCode(propertyId);
  const rows = report.data?.rows ?? [];

  return (
    <section>
      <div className="ad__filters">
        <MonthPicker label="First month" value={from} max={to} onChange={(p) => filters.setFilter({ from: p })} />
        <span className="ad__muted">to</span>
        <MonthPicker label="Last month" value={to} max={thisMonth} onChange={(p) => filters.setFilter({ to: p })} />
        <PropertySelect allowAll value={propertyId} onChange={(id) => filters.setFilter({ propertyId: id })} />
        <DownloadCsv disabled={Boolean(rangeError)} onDownload={() => downloadReportCsv('pnl', params, { from, to, extra: code })} />
      </div>
      <p className="ad__muted rp__note">
        Collected is money received in {from === to ? formatPeriod(from, true) : `${formatPeriod(from)} – ${formatPeriod(to)}`}, by
        the property of the invoices it paid; credit not yet allocated isn’t counted. Net is collected less expenses. Voided
        invoices and expenses are left out.
      </p>
      {rangeError ? <p className="ad__error" role="alert">{rangeError}</p> : (
        <ReportState query={report} empty={false}>
          {rows.length === 0 ? (
            <div className="ad__tablewrap">
              <EmptyState title="Nothing in this range" detail="No invoices, payments or expenses for these months. Try a wider range." />
            </div>
          ) : report.data ? <PnlTables report={report.data} /> : null}
        </ReportState>
      )}
    </section>
  );
}

function PnlTables({ report }: { report: PnlReport }) {
  const categories = pnlCategories(report);
  const t = report.totals;
  return (
    <>
      <div className="ad__tablewrap">
        <table className="ad__table rp__table">
          <thead>
            <tr>
              <th scope="col">Property</th>
              <th scope="col" className="num">Rent</th>
              <th scope="col" className="num">Charges</th>
              <th scope="col" className="num">Move-in</th>
              <th scope="col" className="num">Other</th>
              <th scope="col" className="num">Invoiced</th>
              <th scope="col" className="num">Collected</th>
              <th scope="col" className="num">Expenses</th>
              <th scope="col" className="num">Net</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.property.id}>
                <th scope="row">{r.property.name}<span className="ad__sub code">{r.property.code}</span></th>
                <td className="num">{formatKES(r.invoiced.rent)}</td>
                <td className="num">{formatKES(r.invoiced.charges)}</td>
                <td className="num">{formatKES(r.invoiced.moveIn)}</td>
                <td className="num">{formatKES(r.invoiced.other)}</td>
                <td className="num rp__strong">{formatKES(r.invoiced.total)}</td>
                <td className="num rp__strong">{formatKES(r.collected)}</td>
                <td className="num">{formatKES(r.expenses.total)}</td>
                <td className="num rp__strong"><SignedAmount minor={r.net} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <th className="num">{formatKES(t.invoiced.rent)}</th>
              <th className="num">{formatKES(t.invoiced.charges)}</th>
              <th className="num">{formatKES(t.invoiced.moveIn)}</th>
              <th className="num">{formatKES(t.invoiced.other)}</th>
              <th className="num">{formatKES(t.invoiced.total)}</th>
              <th className="num">{formatKES(t.collected)}</th>
              <th className="num">{formatKES(t.expenses.total)}</th>
              <th className="num"><SignedAmount minor={t.net} /></th>
            </tr>
          </tfoot>
        </table>
      </div>

      {categories.length > 0 ? (
        <>
          <h2 className="ad__h2 rp__subhead">Expenses by category</h2>
          <div className="ad__tablewrap">
            <table className="ad__table rp__table">
              <thead>
                <tr>
                  <th scope="col">Property</th>
                  {categories.map((c) => <th key={c} scope="col" className="num">{categoryText(c)}</th>)}
                  <th scope="col" className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.property.id}>
                    <th scope="row">{r.property.name}</th>
                    {categories.map((c) => <td key={c} className="num">{formatKES(r.expenses[c] ?? 0)}</td>)}
                    <td className="num rp__strong">{formatKES(r.expenses.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  {categories.map((c) => <th key={c} className="num">{formatKES(t.expenses[c] ?? 0)}</th>)}
                  <th className="num">{formatKES(t.expenses.total)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- arrears

const BUCKETS: { key: keyof ArrearsReport['totals']; label: string }[] = [
  { key: 'current', label: 'Not yet due' },
  { key: 'd1_30', label: '1–30 days' },
  { key: 'd31_60', label: '31–60 days' },
  { key: 'd61_90', label: '61–90 days' },
  { key: 'd90plus', label: 'Over 90 days' },
];

function ArrearsTab({ propertyId }: { propertyId: string }) {
  const filters = useListFilters();
  const params = { propertyId: propertyId || undefined };
  const report = useReport('arrears', params);
  const code = usePropertyCode(propertyId);
  const canTenants = useCan('tenants:view');
  const data = report.data;
  const asOf = data?.asOf ?? todayInNairobi();

  return (
    <section>
      <div className="ad__filters">
        <PropertySelect allowAll value={propertyId} onChange={(id) => filters.setFilter({ propertyId: id })} />
        <DownloadCsv onDownload={() => downloadReportCsv('arrears', params, { asOf, extra: code })} />
      </div>
      <p className="ad__muted rp__note">
        What each tenant owes as of {formatDay(asOf)}, by how long it has been past its due date. Credit is money the tenant has
        paid in advance that isn’t yet allocated.
      </p>
      <ReportState query={report} empty={false}>
        {data && data.rows.length === 0 ? (
          <div className="ad__tablewrap"><EmptyState title="No arrears" detail="Every invoice is paid up." /></div>
        ) : data ? (
          <div className="ad__tablewrap">
            <table className="ad__table rp__table">
              <thead>
                <tr>
                  <th scope="col">Tenant</th>
                  {BUCKETS.map((b) => <th key={b.key} scope="col" className="num">{b.label}</th>)}
                  <th scope="col" className="num">Total</th>
                  <th scope="col" className="num">Credit</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.tenant.id}>
                    <th scope="row">
                      {canTenants
                        ? <Link className="ad__link" to={`/app/tenants/${r.tenant.id}`}><strong>{personName(r.tenant)}</strong></Link>
                        : <strong>{personName(r.tenant)}</strong>}
                      {r.isOwner ? <> <span className="ad__badge ad__badge--info">Owner</span></> : null}
                      <span className="ad__sub"><span className="code">{r.tenant.code}</span>{r.units.length ? ` · ${r.units.join(', ')}` : ''}</span>
                      {r.oldestDueDate && r.total > r.current ? <span className="ad__sub">Oldest unpaid due {formatDay(r.oldestDueDate)}</span> : null}
                    </th>
                    {BUCKETS.map((b) => (
                      <td key={b.key} className={`num ${b.key !== 'current' && r[b.key] > 0 ? 'ad__owed' : ''}`}>
                        {r[b.key] ? formatKES(r[b.key]) : <span className="nx-muted">—</span>}
                      </td>
                    ))}
                    <td className="num rp__strong">{formatKES(r.total)}</td>
                    <td className="num">{r.credit ? formatKES(r.credit) : <span className="nx-muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total · {data.rows.length} {data.rows.length === 1 ? 'tenant' : 'tenants'}</th>
                  {BUCKETS.map((b) => <th key={b.key} className="num">{formatKES(data.totals[b.key])}</th>)}
                  <th className="num">{formatKES(data.totals.total)}</th>
                  <th className="num">{formatKES(data.totals.credit)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : null}
      </ReportState>
    </section>
  );
}

// ---------------------------------------------------------------- occupancy

function OccupancyTab({ propertyId }: { propertyId: string }) {
  const filters = useListFilters();
  const params = { propertyId: propertyId || undefined };
  const report = useReport('occupancy', params);
  const code = usePropertyCode(propertyId);
  const canUnits = useCan('units:view');
  const today = todayInNairobi();
  const data = report.data;
  const vacant = (data?.rows ?? []).flatMap((r) => r.vacantUnits.map((u) => ({ ...u, property: r.property })));

  return (
    <section>
      <div className="ad__filters">
        <PropertySelect allowAll value={propertyId} onChange={(id) => filters.setFilter({ propertyId: id })} />
        <DownloadCsv onDownload={() => downloadReportCsv('occupancy', params, { asOf: today, extra: code })} />
      </div>
      <p className="ad__muted rp__note">
        Today. The rate counts units let (occupied or on notice) out of those available — units marked unavailable are left out.
      </p>
      <ReportState query={report} empty={false}>
        {data && data.rows.length === 0 ? (
          <div className="ad__tablewrap"><EmptyState title="No properties" detail="Add properties and units to see occupancy." /></div>
        ) : data ? (
          <>
            <OccupancyTable report={data} />
            <h2 className="ad__h2 rp__subhead">Vacant units</h2>
            {vacant.length === 0 ? <p className="ad__muted">Every available unit is let.</p> : (
              <div className="ad__tablewrap">
                <table className="ad__table rp__table rp__table--compact">
                  <thead>
                    <tr>
                      <th scope="col">Unit</th>
                      <th scope="col">Property</th>
                      <th scope="col">Vacant since</th>
                      <th scope="col" className="num">Days</th>
                    </tr>
                  </thead>
                  <tbody>
                    {vacant.map((u) => {
                      const days = u.vacantSince ? daysBetween(u.vacantSince.slice(0, 10), today) : null;
                      return (
                        <tr key={u.id}>
                          <th scope="row">
                            {canUnits ? <Link className="ad__link" to={`/app/units/${u.id}`}><strong>{u.number}</strong></Link> : <strong>{u.number}</strong>}
                          </th>
                          <td>{u.property.name}</td>
                          <td>{formatDay(u.vacantSince?.slice(0, 10))}</td>
                          <td className="num">{days ?? '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </ReportState>
    </section>
  );
}

function OccupancyTable({ report }: { report: OccupancyReport }) {
  const t = report.totals;
  return (
    <div className="ad__tablewrap">
      <table className="ad__table rp__table">
        <thead>
          <tr>
            <th scope="col">Property</th>
            <th scope="col" className="num">Units</th>
            <th scope="col" className="num">Occupied</th>
            <th scope="col" className="num">On notice</th>
            <th scope="col" className="num">Vacant</th>
            <th scope="col" className="num">Unavailable</th>
            <th scope="col" className="num">Rate</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r) => (
            <tr key={r.property.id}>
              <th scope="row">{r.property.name}<span className="ad__sub code">{r.property.code}</span></th>
              <td className="num">{r.units}</td>
              <td className="num">{r.occupied}</td>
              <td className="num">{r.notice}</td>
              <td className="num">{r.vacant}</td>
              <td className="num">{r.unavailable}</td>
              <td className="num rp__strong">{formatRate(r.rate)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <th className="num">{t.units}</th>
            <th className="num">{t.occupied}</th>
            <th className="num">{t.notice}</th>
            <th className="num">{t.vacant}</th>
            <th className="num">{t.unavailable}</th>
            <th className="num">{formatRate(t.rate)}</th>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/**
 * Rental income tax (MRI, phase 13): residential rent received in a month, per landlord in
 * an agency, with the tax at the platform rate. Labelled as an estimate.
 */
function MriTab() {
  const filters = useListFilters();
  const month = isPeriod(filters.get('month')) ? filters.get('month') : currentPeriod();
  const landlordId = filters.get('landlordId');
  const params = { period: month, landlordId: landlordId || undefined };
  const report = useReport('mri', params);
  const session = useSession();
  const isAgency = session.activeOrganization?.kind === 'AGENCY';
  const landlords = useLandlordOptions(isAgency);
  const data = report.data;

  return (
    <section>
      <div className="ad__filters">
        <MonthPicker value={month} max={currentPeriod()} onChange={(p) => filters.setFilter({ month: p })} />
        {isAgency ? (
          <select className="ad__select" aria-label="Landlord" value={landlordId} onChange={(e) => filters.setFilter({ landlordId: e.target.value })}>
            <option value="">All landlords</option>
            {(landlords.data?.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        ) : null}
        <DownloadCsv onDownload={() => downloadReportCsv('mri', params, { from: month, to: month })} />
      </div>
      {data ? <p className="lf__notice lf__notice--warn rp__note">{mriNotice(data.rateBps, data.dueDate)}</p> : null}
      <ReportState query={report} empty={false}>
        {data && data.rows.length === 0 ? (
          <div className="ad__tablewrap"><EmptyState title="No residential rent received" detail={`Nothing was received for residential properties in ${formatPeriod(month)}.`} /></div>
        ) : data ? (
          <div className="ad__tablewrap">
            <table className="ad__table rp__table">
              <thead>
                <tr>
                  <th scope="col">{isAgency ? 'Landlord' : 'Organisation'}</th>
                  <th scope="col">KRA PIN</th>
                  <th scope="col" className="num">Rent received</th>
                  <th scope="col" className="num">Rate</th>
                  <th scope="col" className="num">Tax due</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.landlordId ?? 'org'}>
                    <th scope="row">{r.landlordName}</th>
                    <td>{r.kraPin ? <span className="code">{r.kraPin}</span> : <span className="ad__muted">Not recorded</span>}</td>
                    <td className="num">{formatKES(r.grossRentReceived)}</td>
                    <td className="num">{mriRate(r.rateBps)}</td>
                    <td className="num"><strong>{formatKES(r.taxDue)}</strong></td>
                  </tr>
                ))}
              </tbody>
              {data.rows.length > 1 ? (
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td />
                    <td className="num">{formatKES(data.totals.grossRentReceived)}</td>
                    <td />
                    <td className="num"><strong>{formatKES(data.totals.taxDue)}</strong></td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        ) : null}
      </ReportState>
    </section>
  );
}

/** Withholding tax on paid vendor bills (phase 18, slice 4). */
function WithholdingTaxTab() {
  const filters = useListFilters();
  const month = isPeriod(filters.get('month')) ? filters.get('month') : currentPeriod();
  const params = { period: month };
  const report = useReport('wht', params);
  const data = report.data;

  return (
    <section>
      <div className="ad__filters">
        <MonthPicker value={month} max={currentPeriod()} onChange={(p) => filters.setFilter({ month: p })} />
        <DownloadCsv onDownload={() => downloadReportCsv('wht', params, { from: month, to: month })} />
      </div>
      <p className="lf__notice lf__notice--warn rp__note">
        Bills paid in {formatPeriod(month)} with tax withheld. KodiHQ lists the figures for your accountant; it doesn’t file or pay KRA.
      </p>
      <ReportState query={report} empty={false}>
        {data && data.rows.length === 0 ? (
          <div className="ad__tablewrap">
            <EmptyState
              title="No withholding tax in this month"
              detail={`No paid vendor bills had tax withheld in ${formatPeriod(month)}.`}
            />
          </div>
        ) : data ? (
          <div className="ad__tablewrap">
            <table className="ad__table rp__table">
              <thead>
                <tr>
                  <th scope="col">Bill</th>
                  <th scope="col">Paid date</th>
                  <th scope="col">Vendor</th>
                  <th scope="col">KRA PIN</th>
                  <th scope="col">Property</th>
                  <th scope="col" className="num">Gross</th>
                  <th scope="col" className="num">Rate</th>
                  <th scope="col" className="num">Withheld</th>
                  <th scope="col" className="num">Net</th>
                  <th scope="col">Method & ref</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td><span className="code">{r.number}</span></td>
                    <td>{r.paidOn ?? '—'}</td>
                    <th scope="row">{r.vendorName}</th>
                    <td>{r.kraPin ? <span className="code">{r.kraPin}</span> : <span className="ad__muted">Missing</span>}</td>
                    <td>{r.propertyName}</td>
                    <td className="num">{formatKES(r.gross)}</td>
                    <td className="num">{mriRate(r.rateBps)}</td>
                    <td className="num"><strong>{formatKES(r.withheld)}</strong></td>
                    <td className="num">{formatKES(r.net)}</td>
                    <td>{[r.paidMethod, r.paidReference].filter(Boolean).join(' · ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={5}>Total</th>
                  <td className="num">{formatKES(data.totals.gross)}</td>
                  <td />
                  <td className="num"><strong>{formatKES(data.totals.withheld)}</strong></td>
                  <td className="num">{formatKES(data.totals.net)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : null}
      </ReportState>
    </section>
  );
}

// ---------------------------------------------------------------- Vacancies (phase 15 slice 4)

function VacanciesTab({ propertyId }: { propertyId: string }) {
  const filters = useListFilters();
  const defaults = defaultVacancyReportRange(todayInNairobi());
  const from = isDay(filters.get('vfrom')) ? filters.get('vfrom') : defaults.from;
  const to = isDay(filters.get('vto')) ? filters.get('vto') : defaults.to;
  const rangeError = checkVacancyDateRange(from, to);
  const params = { from, to, propertyId: propertyId || undefined };
  const report = useReport('vacancies', params, !rangeError);
  const code = usePropertyCode(propertyId);

  const [vacancySortAsc, setVacancySortAsc] = useState(false);
  const [unitSortAsc, setUnitSortAsc] = useState(false);

  return (
    <section>
      <div className="ad__filters">
        <label className="ad__filterlabel">
          <span className="ad__muted">From</span>
          <input
            type="date"
            className="ad__select"
            aria-label="Start date"
            value={from}
            max={to}
            onChange={(e) => filters.setFilter({ vfrom: e.target.value })}
          />
        </label>
        <label className="ad__filterlabel">
          <span className="ad__muted">to</span>
          <input
            type="date"
            className="ad__select"
            aria-label="End date"
            value={to}
            min={from}
            onChange={(e) => filters.setFilter({ vto: e.target.value })}
          />
        </label>
        <PropertySelect
          allowAll
          value={propertyId}
          onChange={(id) => filters.setFilter({ propertyId: id })}
        />
        <DownloadCsv
          label="Vacancies CSV"
          disabled={Boolean(rangeError)}
          onDownload={() => downloadVacancyReportCsv('vacancies', params, { from, to, extra: code })}
        />
        <DownloadCsv
          label="Units CSV"
          disabled={Boolean(rangeError)}
          onDownload={() => downloadVacancyReportCsv('units', params, { from, to, extra: code })}
        />
      </div>
      <p className="ad__muted rp__note">
        Days vacant per unit and the enquiry → viewing → application → tenant funnel for vacancies
        open between {formatDay(from)} and {formatDay(to)} (counts are preserved after applicant
        records pass retention).
      </p>
      {rangeError ? (
        <p className="ad__error" role="alert">
          {rangeError}
        </p>
      ) : (
        <ReportState query={report} empty={false}>
          {report.data ? (
            <VacanciesTables
              report={report.data}
              vacancySortAsc={vacancySortAsc}
              onToggleVacancySort={() => setVacancySortAsc((prev) => !prev)}
              unitSortAsc={unitSortAsc}
              onToggleUnitSort={() => setUnitSortAsc((prev) => !prev)}
            />
          ) : null}
        </ReportState>
      )}
    </section>
  );
}

function VacanciesTables({
  report,
  vacancySortAsc,
  onToggleVacancySort,
  unitSortAsc,
  onToggleUnitSort,
}: {
  report: VacancyReport;
  vacancySortAsc: boolean;
  onToggleVacancySort: () => void;
  unitSortAsc: boolean;
  onToggleUnitSort: () => void;
}) {
  const { totals } = report;
  const sourceRows = buildSourceShareRows(report.sources);
  const sortedVacancies = [...report.vacancies].sort((a, b) =>
    vacancySortAsc ? a.daysOpen - b.daysOpen : b.daysOpen - a.daysOpen,
  );
  const sortedUnits = [...report.units].sort((a, b) =>
    unitSortAsc ? a.daysVacant - b.daysVacant : b.daysVacant - a.daysVacant,
  );

  return (
    <div style={{ display: 'grid', gap: '1.5rem' }}>
      {/* Totals strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(10.5rem, 1fr))',
          gap: '0.75rem',
        }}
      >
        {[
          { label: 'Units', value: String(totals.units) },
          { label: 'Avg days vacant', value: formatReportDays(totals.averageDaysVacant) },
          { label: 'Vacancies', value: String(totals.vacancies) },
          { label: 'Median days to let', value: formatReportDays(totals.medianDaysToLet) },
          { label: 'Enquiries', value: String(totals.funnel.enquiries) },
          {
            label: 'Viewings (attended)',
            value: `${totals.funnel.viewingsBooked} (${totals.funnel.viewingsAttended})`,
          },
          {
            label: 'Applied → Converted',
            value: `${totals.funnel.applied} → ${totals.funnel.converted}`,
          },
        ].map((card) => (
          <div
            key={card.label}
            style={{
              background: 'var(--card)',
              border: '1px solid var(--border)',
              borderRadius: '0.65rem',
              padding: '0.85rem 1rem',
            }}
          >
            <div className="ad__muted" style={{ fontSize: '0.78rem' }}>
              {card.label}
            </div>
            <div style={{ fontSize: '1.2rem', fontWeight: 700, marginTop: '0.2rem' }}>
              {card.value}
            </div>
          </div>
        ))}
      </div>

      {/* Sources bar list */}
      <section
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: '0.75rem',
          padding: '1rem 1.25rem',
          display: 'grid',
          gap: '0.65rem',
        }}
      >
        <h2 className="ad__h2" style={{ margin: 0 }}>
          Where applicants came from
        </h2>
        {sourceRows.length === 0 ? (
          <p className="ad__muted" style={{ margin: 0 }}>
            No enquiries recorded for vacancies in this period.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '0.5rem' }}>
            {sourceRows.map((row) => (
              <div key={row.source} style={{ display: 'grid', gap: '0.2rem' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '0.88rem',
                  }}
                >
                  <span>{row.label}</span>
                  <span>
                    <strong>{row.count}</strong> ({row.sharePct}%)
                  </span>
                </div>
                <div
                  style={{
                    height: '0.45rem',
                    borderRadius: '999px',
                    background: 'var(--secondary)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(100, row.sharePct)}%`,
                      height: '100%',
                      background: 'var(--primary)',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Per-vacancy table */}
      <div>
        <h2 className="ad__h2 rp__subhead">Vacancies in period</h2>
        {sortedVacancies.length === 0 ? (
          <div className="ad__tablewrap">
            <EmptyState
              title="No vacancies in this period"
              detail="Vacancies that were open at any point between these dates appear here."
            />
          </div>
        ) : (
          <div className="ad__tablewrap">
            <table className="ad__table rp__table">
              <thead>
                <tr>
                  <th scope="col">Vacancy</th>
                  <th scope="col">Status</th>
                  <th scope="col">Opened / Closed</th>
                  <th scope="col" className="num">
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={onToggleVacancySort}
                    >
                      Days open {vacancySortAsc ? '↑' : '↓'}
                    </button>
                  </th>
                  <th scope="col" className="num">
                    Days to let
                  </th>
                  <th scope="col" className="num">
                    Enquiries
                  </th>
                  <th scope="col" className="num">
                    Viewings (attended)
                  </th>
                  <th scope="col" className="num">
                    Applied
                  </th>
                  <th scope="col" className="num">
                    Approved
                  </th>
                  <th scope="col" className="num">
                    Converted
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedVacancies.map((v) => (
                  <tr key={v.id}>
                    <th scope="row">
                      <Link className="ad__link" to={`/app/vacancies/${v.id}`}>
                        {v.title}
                      </Link>
                      <span className="ad__sub">
                        Unit {v.unit.number} · {v.property.name}
                      </span>
                    </th>
                    <td>
                      <Badge table={VACANCY_STATUS} value={v.status} />
                      {v.closeReason ? (
                        <span className="ad__sub">{VACANCY_CLOSE_REASON[v.closeReason]}</span>
                      ) : null}
                    </td>
                    <td>
                      {formatDay(v.opened)}
                      <span className="ad__sub">
                        {v.closed ? `Closed ${formatDay(v.closed)}` : 'Still open'}
                      </span>
                    </td>
                    <td className="num">{v.daysOpen}</td>
                    <td className="num">{v.daysToLet ?? '—'}</td>
                    <td className="num">{v.funnel.enquiries}</td>
                    <td className="num">
                      {v.funnel.viewingsBooked} ({v.funnel.viewingsAttended})
                    </td>
                    <td className="num">{v.funnel.applied}</td>
                    <td className="num">{v.funnel.approved}</td>
                    <td className="num">{v.funnel.converted}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total ({totals.vacancies})</th>
                  <td />
                  <td />
                  <td />
                  <th className="num">
                    {totals.medianDaysToLet !== null ? `Median ${totals.medianDaysToLet}` : '—'}
                  </th>
                  <th className="num">{totals.funnel.enquiries}</th>
                  <th className="num">
                    {totals.funnel.viewingsBooked} ({totals.funnel.viewingsAttended})
                  </th>
                  <th className="num">{totals.funnel.applied}</th>
                  <th className="num">{totals.funnel.approved}</th>
                  <th className="num">{totals.funnel.converted}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Per-unit table */}
      <div>
        <h2 className="ad__h2 rp__subhead">Days vacant per unit</h2>
        {sortedUnits.length === 0 ? (
          <div className="ad__tablewrap">
            <EmptyState title="No units in scope" detail="Add units to your properties to track vacancy days." />
          </div>
        ) : (
          <div className="ad__tablewrap">
            <table className="ad__table rp__table">
              <thead>
                <tr>
                  <th scope="col">Unit</th>
                  <th scope="col">Property</th>
                  <th scope="col" className="num">
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={onToggleUnitSort}
                    >
                      Days vacant {unitSortAsc ? '↑' : '↓'}
                    </button>
                  </th>
                  <th scope="col">Vacant now</th>
                </tr>
              </thead>
              <tbody>
                {sortedUnits.map((u) => (
                  <tr key={u.unit.id}>
                    <th scope="row">
                      <Link className="ad__link" to={`/app/units/${u.unit.id}`}>
                        Unit {u.unit.number}
                      </Link>
                    </th>
                    <td>
                      {u.property.name}
                      <span className="ad__sub code">{u.property.code}</span>
                    </td>
                    <td className="num">{u.daysVacant}</td>
                    <td>{u.vacantNow ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Average ({totals.units} units)</th>
                  <td />
                  <th className="num">{totals.averageDaysVacant}</th>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
