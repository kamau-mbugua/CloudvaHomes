import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { saveBlob } from '../../lib/files';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { portfolioErrorMessage } from '../portfolio/api';
import { partyNameWithContact } from '../portfolio/estate';
import type { UnitStatement } from '../tenant/types';
import { Field } from '../portfolio/ui';

export function UnitStatementSheet({
  tenancyId,
  title,
  onClose,
}: {
  tenancyId: string;
  title?: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const today = todayInNairobi();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [downloading, setDownloading] = useState(false);

  const rangeError = from && to && from > to ? 'Start date must be on or before end date.' : null;
  const query = { ...(from ? { from } : {}), ...(to ? { to } : {}) };

  const stmt = useQuery({
    queryKey: ['tenancy-unit-statement', tenancyId, query],
    queryFn: () =>
      api
        .get<DataEnvelope<UnitStatement>>(`/tenancies/${tenancyId}/statement`, query)
        .then((r) => r.data),
    enabled: !rangeError,
  });

  const downloadPdf = async () => {
    setDownloading(true);
    try {
      const blob = await api.blob(`/tenancies/${tenancyId}/statement/pdf`, query);
      const unitNum = stmt.data?.unit.number ?? 'unit';
      saveBlob(blob, `unit-statement-${unitNum}.pdf`, 'application/pdf');
    } catch (error) {
      toast.failed(portfolioErrorMessage(error));
    } finally {
      setDownloading(false);
    }
  };

  const s = stmt.data;

  return (
    <Sheet
      title={
        s
          ? `Unit statement — ${s.property.name} ${s.unit.number}`
          : (title ?? 'Unit statement')
      }
      wide
      busy={downloading}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nx-btn"
            disabled={!s || downloading || Boolean(rangeError)}
            onClick={() => void downloadPdf()}
          >
            {downloading ? 'Preparing PDF…' : 'Download PDF'}
          </button>
          <button type="button" className="nx-btn nx-btn--primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="sheet-form">
        {s ? (
          <p className="ad__muted" style={{ marginTop: 0 }}>
            <strong>{partyNameWithContact(s.tenant)}</strong> ({s.tenant.code}) · Invoices, credit
            notes and payment allocations for unit <strong>{s.unit.number}</strong>.
          </p>
        ) : null}

        <div className="fm__grid sheet-grid">
          <Field id="us-from" label="From" optional>
            <input
              id="us-from"
              type="date"
              max={to || today}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field id="us-to" label="To" optional>
            <input
              id="us-to"
              type="date"
              min={from || undefined}
              max={today}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
        </div>

        {rangeError ? (
          <p className="ad__error" role="alert">
            {rangeError}
          </p>
        ) : stmt.isError ? (
          <p className="ad__error" role="alert">
            {portfolioErrorMessage(stmt.error)}
          </p>
        ) : stmt.isPending || !s ? (
          <TableSkeleton />
        ) : (
          <div className="ad__tablewrap" style={{ marginTop: 12 }}>
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Reference</th>
                  <th>Description</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                  <th className="num">Balance</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{formatDay(s.from)}</td>
                  <td>—</td>
                  <td>
                    <strong>Opening balance</strong>
                  </td>
                  <td className="num">—</td>
                  <td className="num">—</td>
                  <td className="num">
                    <strong>{formatKES(s.openingBalance)}</strong>
                  </td>
                </tr>
                {s.entries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="ad__muted">
                      No entries in this period.
                    </td>
                  </tr>
                ) : (
                  s.entries.map((e, i) => (
                    <tr key={`${e.type}-${e.reference}-${i}`}>
                      <td>{formatDay(e.date)}</td>
                      <td className="code">{e.reference}</td>
                      <td>{e.description}</td>
                      <td className="num">{e.debit ? formatKES(e.debit) : '—'}</td>
                      <td className="num">{e.credit ? formatKES(e.credit) : '—'}</td>
                      <td className="num">{formatKES(e.balance)}</td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr>
                  <td>{formatDay(s.to)}</td>
                  <th colSpan={4}>Closing balance</th>
                  <th className="num">{formatKES(s.closingBalance)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </Sheet>
  );
}
