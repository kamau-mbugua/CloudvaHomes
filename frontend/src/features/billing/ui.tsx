import { Link } from 'react-router-dom';
import { SortHeader, type TableSort } from '../../components/SortHeader';
import { formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { formatPeriod, isPeriod, shiftPeriod } from '../../lib/periods';
import { useCan } from '../../lib/auth/useAuth';
import { portfolioErrorMessage, usePropertyOptions } from '../portfolio/api';
import { partyNameWithContact } from '../portfolio/estate';
import { Badge } from '../portfolio/ui';
import { INVOICE_KIND, INVOICE_STATUS, OVERDUE } from './labels';
import type { Invoice } from './types';

/** Pieces the billing screens share: status badges, a month stepper, a property picker, an invoice table. */

/** The status badge, plus "Overdue" when the balance is past its due date. */
export function InvoiceBadges({ invoice }: { invoice: Pick<Invoice, 'status' | 'overdue'> }) {
  return (
    <span className="bl__badges">
      <Badge table={INVOICE_STATUS} value={invoice.status} />
      {invoice.overdue && invoice.status !== 'VOID' ? <span className={`ad__badge ${OVERDUE.tone}`}>{OVERDUE.label}</span> : null}
    </span>
  );
}

/**
 * ‹ Oct 2026 › — a month stepper rather than `<input type="month">`, which Safari and
 * Firefox on desktop show as a bare text box.
 */
export function MonthPicker({
  value,
  onChange,
  max,
  label = 'Month',
}: {
  value: string;
  onChange: (period: string) => void;
  /** Latest selectable month, e.g. the current one. */
  max?: string;
  label?: string;
}) {
  const valid = isPeriod(value);
  const atMax = Boolean(max && valid && value >= max);
  return (
    <div className="bl__month" role="group" aria-label={label}>
      <button type="button" className="nx-btn nx-btn--sm" aria-label="Previous month" disabled={!valid}
        onClick={() => onChange(shiftPeriod(value, -1))}>‹</button>
      <span className="bl__monthlabel" aria-live="polite">{formatPeriod(value, true)}</span>
      <button type="button" className="nx-btn nx-btn--sm" aria-label="Next month" disabled={!valid || atMax}
        onClick={() => onChange(shiftPeriod(value, 1))}>›</button>
    </div>
  );
}

/** The property picker every per-property billing screen starts with. */
export function PropertySelect({
  value,
  onChange,
  id = 'bl-property',
  allowAll = false,
  className = 'ad__select',
}: {
  value: string;
  onChange: (propertyId: string) => void;
  id?: string;
  allowAll?: boolean;
  className?: string;
}) {
  const canSee = useCan('properties:view');
  const properties = usePropertyOptions(canSee);
  if (!canSee) return null;
  const rows = properties.data?.data ?? [];
  return (
    <select id={id} className={className} aria-label="Property" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">
        {properties.isPending
          ? 'Loading…'
          : allowAll
            ? 'All properties'
            : properties.isSuccess && rows.length === 0
              ? 'No properties yet. Add one under Properties.'
              : 'Choose a property…'}
      </option>
      {rows.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}
      {properties.isError ? <option disabled>{portfolioErrorMessage(properties.error)}</option> : null}
    </select>
  );
}

/** Invoices as a table — the invoices list and the tenant and unit pages. */
export function InvoicesTable({
  rows,
  showTenant = true,
  showUnit = true,
  sort,
}: {
  rows: Invoice[];
  showTenant?: boolean;
  showUnit?: boolean;
  /** Present on the invoices list: the Invoice (issue date), Due and Total headers sort it. */
  sort?: TableSort;
}) {
  return (
    <div className="ad__tablewrap">
      <table className="ad__table bl__invoices">
        <thead>
          <tr>
            {sort ? <SortHeader field="issueDate" label="Invoice" sort={sort} /> : <th>Invoice</th>}
            {showTenant ? <th>Tenant</th> : null}
            {showUnit ? <th>Unit</th> : null}
            <th>Period</th>
            {sort ? <SortHeader field="dueDate" label="Due" sort={sort} /> : <th>Due</th>}
            {sort ? <SortHeader field="total" label="Total" sort={sort} className="num" /> : <th className="num">Total</th>}
            <th className="num">Balance</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((inv) => (
            <tr key={inv.id} className={inv.status === 'VOID' ? 'bl__void' : undefined}>
              <td>
                <Link className="ad__link" to={`/app/invoices/${inv.id}`}><strong className="code">{inv.number}</strong></Link>
                <span className="ad__sub">{INVOICE_KIND[inv.kind]?.label ?? inv.kind} · {formatDay(inv.issueDate)}</span>
              </td>
              {showTenant ? (
                <td>
                  {partyNameWithContact(inv.tenant)}
                  <span className="ad__sub code">{inv.tenant.code} · {inv.tenant.phone}</span>
                </td>
              ) : null}
              {showUnit ? (
                <td>
                  {inv.unit.number}
                  <span className="ad__sub">{inv.property.name}</span>
                </td>
              ) : null}
              <td>{formatPeriod(inv.period)}</td>
              <td>{formatDay(inv.dueDate)}</td>
              <td className="num">{formatKES(inv.total)}</td>
              <td className={`num ${inv.overdue && inv.status !== 'VOID' ? 'ad__owed' : ''}`}>{formatKES(inv.balance)}</td>
              <td><InvoiceBadges invoice={inv} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
