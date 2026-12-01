import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { usePropertyOptions } from '../portfolio/api';
import { Badge } from '../portfolio/ui';
import { vacancyKeys } from '../vacancies/api';
import type { VacancyListItem } from '../vacancies/types';
import { AddApplicantSheet } from './AddApplicantSheet';
import { applicantErrorMessage, applicantKeys } from './api';
import { APPLICANT_SOURCE, APPLICANT_STATUS, nextViewingText } from './rules';
import type { ApplicantListItem } from './types';

type TabKey = 'ENQUIRY' | 'VIEWING' | 'CLOSED' | '';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'ENQUIRY', label: 'Enquiry' },
  { key: 'VIEWING', label: 'Viewing' },
  { key: 'CLOSED', label: 'Closed' },
  { key: '', label: 'All' },
];

export function ApplicantsPage() {
  const canUpdate = useCan('applicants:update');
  const canSeeVacancies = useCan('vacancies:view');
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);

  const rawStatus = params.get('status');
  const tab: TabKey =
    rawStatus === 'VIEWING' || rawStatus === 'CLOSED' || rawStatus === 'ALL'
      ? rawStatus === 'ALL'
        ? ''
        : rawStatus
      : rawStatus === 'ENQUIRY'
        ? 'ENQUIRY'
        : params.get('vacancyId')
          ? ''
          : 'ENQUIRY';

  const propertyId = params.get('propertyId') ?? '';
  const vacancyId = params.get('vacancyId') ?? '';
  const [q, setQ] = useState('');

  const properties = usePropertyOptions();
  const vacancies = useQuery({
    queryKey: vacancyKeys.list({ propertyId }),
    queryFn: () =>
      api.get<PageEnvelope<VacancyListItem>>('/vacancies', {
        ...(propertyId ? { propertyId } : {}),
        pageSize: 100,
      }),
    enabled: canSeeVacancies,
  });

  const filters: Record<string, string> = {};
  if (tab) filters.status = tab;
  if (propertyId) filters.propertyId = propertyId;
  if (vacancyId) filters.vacancyId = vacancyId;
  if (q.trim()) filters.q = q.trim();

  const listQuery = useQuery({
    queryKey: applicantKeys.list(filters),
    queryFn: () =>
      api.get<PageEnvelope<ApplicantListItem>>('/applicants', { ...filters, pageSize: 100 }),
  });

  const updateParam = (key: string, value: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!value) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  };

  const rows = listQuery.data?.data ?? [];

  return (
    <div className="pg pf__page">
      <div className="pf__head">
        <div>
          <h1>Applicants</h1>
          <p>Enquiries and prospective tenants across your advertised vacancies.</p>
        </div>
        {canUpdate ? (
          <div className="sl__headactions">
            <button
              type="button"
              className="nx-btn nx-btn--primary"
              onClick={() => setAdding(true)}
            >
              Add applicant
            </button>
          </div>
        ) : null}
      </div>

      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Applicant stages">
          {TABS.map((t) => {
            const selected = tab === t.key;
            return (
              <button
                key={t.key || 'ALL'}
                type="button"
                role="tab"
                aria-selected={selected}
                className="pf__tab"
                onClick={() => updateParam('status', t.key || 'ALL')}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="ad__filters pg-gap">
        <input
          className="ad__search"
          type="search"
          placeholder="Search name or phone…"
          aria-label="Search applicants"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className="ad__select"
          aria-label="Property filter"
          value={propertyId}
          onChange={(e) => {
            updateParam('propertyId', e.target.value);
            if (vacancyId) updateParam('vacancyId', '');
          }}
        >
          <option value="">All properties</option>
          {(properties.data?.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        {canSeeVacancies ? (
          <select
            className="ad__select"
            aria-label="Vacancy filter"
            value={vacancyId}
            onChange={(e) => updateParam('vacancyId', e.target.value)}
          >
            <option value="">All vacancies</option>
            {(vacancies.data?.data ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.title} (Unit {v.unit.number})
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {listQuery.isPending ? (
        <TableSkeleton />
      ) : listQuery.isError ? (
        <p className="ad__error" role="alert">
          {applicantErrorMessage(listQuery.error)}
        </p>
      ) : rows.length === 0 ? (
        <EmptyState
          title="No applicants found"
          detail="Enquiries from your public site and walk-ins added by staff appear here."
          action={
            canUpdate ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                onClick={() => setAdding(true)}
              >
                Add applicant
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="nx-table-wrap">
          <table className="nx-table">
            <thead>
              <tr>
                <th>Applicant</th>
                <th>Vacancy</th>
                <th>Source</th>
                <th>Stage</th>
                <th>Next viewing</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link className="ad__link" to={`/app/applicants/${a.id}`}>
                      <strong>{a.name}</strong>
                    </Link>
                    <div className="ad__sub code">{a.phone}</div>
                  </td>
                  <td>
                    <div>{a.vacancy.title}</div>
                    <div className="ad__sub">
                      Unit {a.unit.number} · {a.property.name}
                    </div>
                  </td>
                  <td>{APPLICANT_SOURCE[a.source]}</td>
                  <td>
                    <Badge table={APPLICANT_STATUS} value={a.status} />
                  </td>
                  <td>{nextViewingText(a.nextViewing)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <Link className="nx-btn nx-btn--sm" to={`/app/applicants/${a.id}`}>
                      Open
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adding ? (
        <AddApplicantSheet defaultVacancyId={vacancyId} onClose={() => setAdding(false)} />
      ) : null}
    </div>
  );
}
