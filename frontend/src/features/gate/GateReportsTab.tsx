import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import type { Organization } from '../../lib/auth/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { saveBlob } from '../../lib/files';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import type { GateDailyReportResponse, GateInsideAtResponse } from './types';
import {
  currentNairobiTimeHHMM,
  gateDailyCsvFilename,
  gateInsideAtCsvFilename,
  gateLogCsvFilename,
  gateReportSourceLabel,
  lastNDaysRange,
  validateGateReportRange,
  validateInsideAtInput,
} from './gateReportsRules';
import {
  exportErrorMessage,
  MAX_EXPORT_REASON_LENGTH,
  validateExportReason,
} from './gateSettingsRules';

interface PropertyOption {
  id: string;
  code: string;
  name: string;
}

export function GateReportsTab({ propertyId }: { propertyId: string }) {
  const toast = useToast();
  const canViewSettings = useCan('settings:view');
  const today = todayInNairobi();
  const defaultRange = lastNDaysRange(today, 7);

  const orgQuery = useQuery({
    queryKey: ['organization'],
    enabled: canViewSettings,
    queryFn: () => api.get<DataEnvelope<Organization>>('/organization').then((r) => r.data),
  });
  const exportReasonRequired = orgQuery.data?.gate?.exportReasonRequired ?? false;
  const retentionLine =
    canViewSettings && orgQuery.data?.gate
      ? orgQuery.data.gate.logRetentionMonths === null
        ? 'Gate records are kept until you change this in Settings.'
        : `Gate records are kept for ${orgQuery.data.gate.logRetentionMonths} months.`
      : null;
  const [exportReason, setExportReason] = useState('');

  const propertiesQuery = useQuery({
    queryKey: ['gate-report-properties'],
    queryFn: () =>
      api.get<PageEnvelope<PropertyOption>>('/properties', { pageSize: 100 }).then((r) => r.data),
  });
  const properties = propertiesQuery.data ?? [];
  const propertyCodeById = new Map(properties.map((p) => [p.id, p.code]));

  // ── A. Inside at ──
  const [insidePropId, setInsidePropId] = useState(propertyId);
  const [insideDate, setInsideDate] = useState(today);
  const [insideTime, setInsideTime] = useState(() => currentNairobiTimeHHMM());
  const [insideSubmitted, setInsideSubmitted] = useState<{ propertyId: string; at: string } | null>(
    null,
  );
  const [insideError, setInsideError] = useState<string | null>(null);
  const [downloadingInside, setDownloadingInside] = useState(false);

  const effectiveInsidePropId = insidePropId || propertyId;

  const insideQuery = useQuery({
    queryKey: ['gate-report-inside-at', insideSubmitted?.propertyId, insideSubmitted?.at],
    enabled: Boolean(insideSubmitted),
    queryFn: () =>
      api
        .get<DataEnvelope<GateInsideAtResponse>>('/gate/reports/inside-at', {
          propertyId: insideSubmitted!.propertyId,
          at: insideSubmitted!.at,
        })
        .then((r) => r.data),
  });

  const runInsideAt = () => {
    const check = validateInsideAtInput(effectiveInsidePropId, insideDate, insideTime);
    if (!check.ok) {
      setInsideError(check.error);
      return;
    }
    setInsideError(null);
    setInsideSubmitted({ propertyId: effectiveInsidePropId, at: check.at });
  };

  const downloadInsideCsv = async () => {
    const check = validateInsideAtInput(effectiveInsidePropId, insideDate, insideTime);
    if (!check.ok) {
      setInsideError(check.error);
      return;
    }
    const reasonCheck = validateExportReason(exportReason, exportReasonRequired);
    if (!reasonCheck.ok) {
      setInsideError(reasonCheck.error);
      return;
    }
    setInsideError(null);
    setDownloadingInside(true);
    try {
      const blob = await api.blob('/gate/reports/inside-at', {
        propertyId: effectiveInsidePropId,
        at: check.at,
        format: 'csv',
        ...(reasonCheck.reason ? { reason: reasonCheck.reason } : {}),
      });
      saveBlob(
        blob,
        gateInsideAtCsvFilename(insideDate, propertyCodeById.get(effectiveInsidePropId)),
        'text/csv',
      );
    } catch (err) {
      const msg = exportErrorMessage(err);
      setInsideError(msg);
      toast.failed(msg);
    } finally {
      setDownloadingInside(false);
    }
  };

  // ── B. Daily counts ──
  const [dailyFrom, setDailyFrom] = useState(defaultRange.from);
  const [dailyTo, setDailyTo] = useState(defaultRange.to);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [downloadingDaily, setDownloadingDaily] = useState(false);

  const dailyRangeCheck = validateGateReportRange(dailyFrom, dailyTo);

  const dailyQuery = useQuery({
    queryKey: ['gate-report-daily', dailyFrom, dailyTo, propertyId],
    enabled: dailyRangeCheck.ok,
    queryFn: () =>
      api
        .get<DataEnvelope<GateDailyReportResponse>>('/gate/reports/daily', {
          from: dailyFrom,
          to: dailyTo,
          propertyId: propertyId || undefined,
        })
        .then((r) => r.data),
  });

  const downloadDailyCsv = async () => {
    const check = validateGateReportRange(dailyFrom, dailyTo);
    if (!check.ok) {
      setDailyError(check.error);
      return;
    }
    const reasonCheck = validateExportReason(exportReason, exportReasonRequired);
    if (!reasonCheck.ok) {
      setDailyError(reasonCheck.error);
      return;
    }
    setDailyError(null);
    setDownloadingDaily(true);
    try {
      const blob = await api.blob('/gate/reports/daily', {
        from: dailyFrom,
        to: dailyTo,
        propertyId: propertyId || undefined,
        format: 'csv',
        ...(reasonCheck.reason ? { reason: reasonCheck.reason } : {}),
      });
      saveBlob(
        blob,
        gateDailyCsvFilename(dailyFrom, dailyTo, propertyId ? propertyCodeById.get(propertyId) : null),
        'text/csv',
      );
    } catch (err) {
      const msg = exportErrorMessage(err);
      setDailyError(msg);
      toast.failed(msg);
    } finally {
      setDownloadingDaily(false);
    }
  };

  // ── C. Gate log CSV export ──
  const [logFrom, setLogFrom] = useState(defaultRange.from);
  const [logTo, setLogTo] = useState(defaultRange.to);
  const [logError, setLogError] = useState<string | null>(null);
  const [downloadingLog, setDownloadingLog] = useState(false);

  const downloadLogCsv = async () => {
    const check = validateGateReportRange(logFrom, logTo);
    if (!check.ok) {
      setLogError(check.error);
      return;
    }
    const reasonCheck = validateExportReason(exportReason, exportReasonRequired);
    if (!reasonCheck.ok) {
      setLogError(reasonCheck.error);
      return;
    }
    setLogError(null);
    setDownloadingLog(true);
    try {
      const blob = await api.blob('/gate/reports/log', {
        from: logFrom,
        to: logTo,
        propertyId: propertyId || undefined,
        ...(reasonCheck.reason ? { reason: reasonCheck.reason } : {}),
      });
      saveBlob(
        blob,
        gateLogCsvFilename(logFrom, logTo, propertyId ? propertyCodeById.get(propertyId) : null),
        'text/csv',
      );
    } catch (err) {
      const msg = exportErrorMessage(err);
      setLogError(msg);
      toast.failed(msg);
    } finally {
      setDownloadingLog(false);
    }
  };

  const insideData = insideQuery.data;
  const dailyData = dailyQuery.data;

  return (
    <div style={{ display: 'grid', gap: '1.5rem' }}>
      {retentionLine ? (
        <p className="ad__sub" style={{ margin: 0 }}>
          {retentionLine}
        </p>
      ) : null}

      {/* Export reason (always shown; marked required when setting is on) */}
      <section className="ag__card" style={{ padding: '0.85rem 1rem', display: 'grid', gap: '0.35rem' }}>
        <label htmlFor="gate-export-reason" style={{ fontWeight: 600, fontSize: '0.9rem' }}>
          Reason for CSV export {exportReasonRequired ? '(required)' : '(optional)'}
        </label>
        <input
          id="gate-export-reason"
          type="text"
          className="nx-input"
          maxLength={MAX_EXPORT_REASON_LENGTH}
          required={exportReasonRequired}
          placeholder="e.g. Estate committee review or incident check"
          value={exportReason}
          onChange={(e) => {
            setExportReason(e.target.value);
            setInsideError(null);
            setDailyError(null);
            setLogError(null);
          }}
        />
      </section>

      {/* Section A: Inside at */}
      <section className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Who was inside at a moment</h2>
          <p className="ad__sub" style={{ margin: '0.2rem 0 0' }}>
            Pick a property and a Nairobi date and time to see visitors who had entered within the
            prior 24 hours and had not yet left.
          </p>
        </div>

        <div className="ad__filters" style={{ flexWrap: 'wrap' }}>
          <select
            className="ad__select"
            aria-label="Property for inside-at report"
            value={effectiveInsidePropId}
            onChange={(e) => setInsidePropId(e.target.value)}
          >
            <option value="">Select property…</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <input
            type="date"
            className="nx-input"
            aria-label="Inside-at date"
            value={insideDate}
            onChange={(e) => setInsideDate(e.target.value)}
          />
          <input
            type="time"
            className="nx-input"
            aria-label="Inside-at time (Nairobi)"
            value={insideTime}
            onChange={(e) => setInsideTime(e.target.value)}
          />
          <button type="button" className="nx-btn nx-btn--primary" onClick={runInsideAt}>
            Show visitors
          </button>
          <button
            type="button"
            className="nx-btn"
            disabled={downloadingInside}
            onClick={() => void downloadInsideCsv()}
          >
            {downloadingInside ? 'Downloading…' : 'Download CSV'}
          </button>
        </div>

        {insideError ? (
          <p className="ad__error" role="alert">
            {insideError}
          </p>
        ) : null}
        {insideQuery.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(insideQuery.error)}
          </p>
        ) : null}
        {insideQuery.isPending && insideSubmitted ? <TableSkeleton /> : null}

        {insideData ? (
          <>
            {insideData.notMarkedOutOlder > 0 ? (
              <p className="ad__sub" role="status" style={{ margin: 0 }}>
                {insideData.notMarkedOutOlder}{' '}
                {insideData.notMarkedOutOlder === 1 ? 'older entry was' : 'older entries were'}{' '}
                never marked out (more than 24 hours before this time).
              </p>
            ) : null}

            {insideData.rows.length === 0 ? (
              <EmptyState
                title="No visitors inside at that time"
                detail="No entries within the prior 24 hours were still inside at the chosen moment."
              />
            ) : (
              <div className="ad__tablewrap">
                <table className="ad__table">
                  <thead>
                    <tr>
                      <th>Entered at</th>
                      <th>Left at</th>
                      <th>Visitor</th>
                      <th>Unit</th>
                      <th>Plate</th>
                      <th>Source</th>
                      <th>Resident</th>
                      <th>Recorded by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {insideData.rows.map((r) => (
                      <tr key={r.entryId}>
                        <td>{formatDateTime(r.enteredAt)}</td>
                        <td>{r.leftAt ? formatDateTime(r.leftAt) : <span className="ad__muted">—</span>}</td>
                        <td>
                          <strong>{r.visitorName}</strong>
                          {r.visitorPhone ? <span className="ad__sub">{r.visitorPhone}</span> : null}
                        </td>
                        <td>Unit {r.unitNumber}</td>
                        <td>{r.plate ?? <span className="ad__muted">—</span>}</td>
                        <td>{gateReportSourceLabel(r.source)}</td>
                        <td>{r.residentName || <span className="ad__muted">—</span>}</td>
                        <td>{r.recordedByName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </section>

      {/* Section B: Daily counts */}
      <section className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Daily counts</h2>
          <p className="ad__sub" style={{ margin: '0.2rem 0 0' }}>
            Entries by pass type and walk-ins, exits, and refused walk-ins per Nairobi day (up to 92
            days). Uses the property filter above.
          </p>
        </div>

        <div className="ad__filters" style={{ flexWrap: 'wrap' }}>
          <input
            type="date"
            className="nx-input"
            aria-label="Daily counts from"
            value={dailyFrom}
            onChange={(e) => setDailyFrom(e.target.value)}
          />
          <input
            type="date"
            className="nx-input"
            aria-label="Daily counts to"
            value={dailyTo}
            onChange={(e) => setDailyTo(e.target.value)}
          />
          <button
            type="button"
            className="nx-btn"
            disabled={downloadingDaily}
            onClick={() => void downloadDailyCsv()}
          >
            {downloadingDaily ? 'Downloading…' : 'Download CSV'}
          </button>
        </div>

        {!dailyRangeCheck.ok ? (
          <p className="ad__error" role="alert">
            {dailyRangeCheck.error}
          </p>
        ) : null}
        {dailyError ? (
          <p className="ad__error" role="alert">
            {dailyError}
          </p>
        ) : null}
        {dailyQuery.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(dailyQuery.error)}
          </p>
        ) : null}
        {dailyQuery.isPending && dailyRangeCheck.ok ? <TableSkeleton /> : null}

        {dailyData ? (
          dailyData.rows.length === 0 ? (
            <EmptyState
              title="No properties with visitor passes enabled"
              detail="Switch on visitor passes on a property or pick a specific property above."
            />
          ) : (
            <div className="ad__tablewrap">
              <table className="ad__table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Property</th>
                    <th className="num">Entries</th>
                    <th className="num">One-off</th>
                    <th className="num">Repeating</th>
                    <th className="num">Walk-in entries</th>
                    <th className="num">Exits</th>
                    <th className="num">Walk-ins</th>
                    <th className="num">Turned away</th>
                  </tr>
                </thead>
                <tbody>
                  {dailyData.rows.map((r) => (
                    <tr key={`${r.date}:${r.propertyId}`}>
                      <td>{formatDay(r.date)}</td>
                      <td>{r.propertyName}</td>
                      <td className="num">{r.entriesTotal}</td>
                      <td className="num">{r.entriesOneOff}</td>
                      <td className="num">{r.entriesRepeating}</td>
                      <td className="num">{r.entriesWalkIn}</td>
                      <td className="num">{r.exits}</td>
                      <td className="num">{r.walkInsRecorded}</td>
                      <td className="num">{r.walkInsRefused}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={2}>Total</th>
                    <th className="num">{dailyData.totals.entriesTotal}</th>
                    <th className="num">{dailyData.totals.entriesOneOff}</th>
                    <th className="num">{dailyData.totals.entriesRepeating}</th>
                    <th className="num">{dailyData.totals.entriesWalkIn}</th>
                    <th className="num">{dailyData.totals.exits}</th>
                    <th className="num">{dailyData.totals.walkInsRecorded}</th>
                    <th className="num">{dailyData.totals.walkInsRefused}</th>
                  </tr>
                </tfoot>
              </table>
            </div>
          )
        ) : null}
      </section>

      {/* Section C: Gate log CSV export */}
      <section className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Gate log export (CSV)</h2>
          <p className="ad__sub" style={{ margin: '0.2rem 0 0' }}>
            Download every entry and exit in chronological order (up to 92 days and 50,000 rows).
            Uses the property filter above.
          </p>
        </div>

        <div className="ad__filters" style={{ flexWrap: 'wrap' }}>
          <input
            type="date"
            className="nx-input"
            aria-label="Gate log export from"
            value={logFrom}
            onChange={(e) => setLogFrom(e.target.value)}
          />
          <input
            type="date"
            className="nx-input"
            aria-label="Gate log export to"
            value={logTo}
            onChange={(e) => setLogTo(e.target.value)}
          />
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            disabled={downloadingLog}
            onClick={() => void downloadLogCsv()}
          >
            {downloadingLog ? 'Downloading…' : 'Download CSV'}
          </button>
        </div>

        {logError ? (
          <p className="ad__error" role="alert">
            {logError}
          </p>
        ) : null}
      </section>
    </div>
  );
}
