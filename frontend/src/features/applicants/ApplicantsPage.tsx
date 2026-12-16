import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { usePropertyOptions } from '../portfolio/api';
import { Badge } from '../portfolio/ui';
import { vacancyKeys } from '../vacancies/api';
import type { VacancyListItem } from '../vacancies/types';
import { AddApplicantSheet } from './AddApplicantSheet';
import { AddToWaitlistSheet } from './AddToWaitlistSheet';
import { applicantErrorMessage, applicantKeys } from './api';
import {
  APPLICANT_SOURCE,
  APPLICANT_STATUS,
  applicantRetentionText,
  formatWaitlistCriteria,
  nextViewingText,
  WAITLIST_STATUS,
} from './rules';
import type { ApplicantListItem, WaitlistEntryItem, WaitlistStatus } from './types';

type TabKey = 'ENQUIRY' | 'VIEWING' | 'APPLIED' | 'APPROVED' | 'CLOSED' | 'WAITLIST' | '';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'ENQUIRY', label: 'Enquiry' },
  { key: 'VIEWING', label: 'Viewing' },
  { key: 'APPLIED', label: 'Applied' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'CLOSED', label: 'Closed' },
  { key: '', label: 'All' },
  { key: 'WAITLIST', label: 'Waitlist' },
];

const PAGE_SIZE = 25;

export function ApplicantsPage() {
  const canUpdate = useCan('applicants:update');
  const canSeeVacancies = useCan('vacancies:view');
  const queryClient = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [addingWaitlist, setAddingWaitlist] = useState(false);
  const [waitlistStatus, setWaitlistStatus] = useState<WaitlistStatus>('ACTIVE');

  const rawStatus = params.get('status');
  const tab: TabKey =
    rawStatus === 'VIEWING' ||
    rawStatus === 'APPLIED' ||
    rawStatus === 'APPROVED' ||
    rawStatus === 'CLOSED' ||
    rawStatus === 'WAITLIST' ||
    rawStatus === 'ALL'
      ? rawStatus === 'ALL'
        ? ''
        : rawStatus
      : rawStatus === 'ENQUIRY'
        ? 'ENQUIRY'
        : params.get('vacancyId')
          ? ''
          : 'ENQUIRY';

  const isWaitlistTab = tab === 'WAITLIST';
  const propertyId = params.get('propertyId') ?? '';
  const vacancyId = params.get('vacancyId') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [q, setQ] = useState('');

  const properties = usePropertyOptions();
  const vacancies = useQuery({
    queryKey: vacancyKeys.list({ propertyId }),
    queryFn: () =>
      api.get<PageEnvelope<VacancyListItem>>('/vacancies', {
        ...(propertyId ? { propertyId } : {}),
        pageSize: 100,
      }),
    enabled: canSeeVacancies && !isWaitlistTab,
  });

  const filters: Record<string, string> = {};
  if (tab && !isWaitlistTab) filters.status = tab;
  if (propertyId) filters.propertyId = propertyId;
  if (vacancyId) filters.vacancyId = vacancyId;
  if (q.trim()) filters.q = q.trim();

  const listQuery = useQuery({
    queryKey: applicantKeys.list({ ...filters, page: String(page) }),
    queryFn: () =>
      api.get<PageEnvelope<ApplicantListItem>>('/applicants', { ...filters, page, pageSize: PAGE_SIZE }),
    enabled: !isWaitlistTab,
    placeholderData: keepPreviousData,
  });

  const waitlistFilters: Record<string, string> = { status: waitlistStatus };
  if (propertyId) waitlistFilters.propertyId = propertyId;

  const waitlistQuery = useQuery({
    queryKey: applicantKeys.waitlist({ ...waitlistFilters, page: String(page) }),
    queryFn: () =>
      api.get<PageEnvelope<WaitlistEntryItem>>('/waitlist', {
        ...waitlistFilters,
        page,
        pageSize: PAGE_SIZE,
      }),
    enabled: isWaitlistTab,
    placeholderData: keepPreviousData,
  });

  const removeWaitlistMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/waitlist/${id}`),
    onSuccess: async () => {
      toast.saved('Removed from waitlist.');
      await queryClient.invalidateQueries({ queryKey: ['waitlist'] });
      await queryClient.invalidateQueries({ queryKey: vacancyKeys.all });
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const updateParam = (key: string, value: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!value) next.delete(key);
        else next.set(key, value);
        if (key !== 'page') next.delete('page');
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
          <p>Enquiries, viewings, applications and prospective tenants across your vacancies.</p>
        </div>
        {canUpdate ? (
          <div className="sl__headactions">
            {isWaitlistTab ? (
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                onClick={() => setAddingWaitlist(true)}
              >
                Add to waitlist
              </button>
            ) : (
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                onClick={() => setAdding(true)}
              >
                Add applicant
              </button>
            )}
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

      <div className="ad__filters">
        {isWaitlistTab ? (
          <select
            className="ad__select"
            aria-label="Waitlist status"
            value={waitlistStatus}
            onChange={(e) => {
              setWaitlistStatus(e.target.value as WaitlistStatus);
              updateParam('page', '');
            }}
          >
            <option value="ACTIVE">Active</option>
            <option value="REMOVED">Removed</option>
          </select>
        ) : (
          <input
            className="ad__search"
            type="search"
            placeholder="Search by name or phone…"
            aria-label="Search applicants"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              updateParam('page', '');
            }}
          />
        )}
        <select
          className="ad__select"
          aria-label="Filter by property"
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

        {canSeeVacancies && !isWaitlistTab ? (
          <select
            className="ad__select"
            aria-label="Filter by vacancy"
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

      {isWaitlistTab ? (
        waitlistQuery.isPending ? (
          <TableSkeleton rows={5} />
        ) : waitlistQuery.isError ? (
          <EmptyState
            title="Could not load waitlist"
            detail={applicantErrorMessage(waitlistQuery.error)}
          />
        ) : (waitlistQuery.data?.data ?? []).length === 0 ? (
          <EmptyState
            title="No waitlist entries"
            detail="People who ask to be notified when a matching home frees up appear here."
          />
        ) : (
          <div className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Criteria</th>
                  <th>Source</th>
                  <th>Joined / Expires</th>
                  <th>Last texted</th>
                  <th>Status</th>
                  {canUpdate ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {(waitlistQuery.data?.data ?? []).map((w) => (
                  <tr key={w.id}>
                    <td>
                      <strong>{w.name}</strong>
                      <span className="ad__sub code">{w.phone}</span>
                    </td>
                    <td>{formatWaitlistCriteria(w)}</td>
                    <td>{APPLICANT_SOURCE[w.source]}</td>
                    <td>
                      {formatDay(w.createdAt.slice(0, 10))}
                      <span className="ad__sub">Expires {formatDay(w.expiresAt.slice(0, 10))}</span>
                    </td>
                    <td>
                      {w.lastNotifiedAt ? formatDay(w.lastNotifiedAt.slice(0, 10)) : 'Never'}
                    </td>
                    <td>
                      <Badge table={WAITLIST_STATUS} value={w.status} />
                    </td>
                    {canUpdate ? (
                      <td className="num">
                        {w.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={removeWaitlistMutation.isPending}
                            onClick={() => removeWaitlistMutation.mutate(w.id)}
                          >
                            Remove
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : listQuery.isPending ? (
        <TableSkeleton rows={5} />
      ) : listQuery.isError ? (
        <EmptyState
          title="Could not load applicants"
          detail={applicantErrorMessage(listQuery.error)}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No applicants in this view"
          detail="People who enquire on your public site or are added by staff will appear here."
        />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Applicant</th>
                <th>Vacancy</th>
                <th>Source</th>
                <th>Next viewing</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const retention = applicantRetentionText(r);
                return (
                  <tr key={r.id}>
                    <td>
                      <Link className="ad__link" to={`/app/applicants/${r.id}`}>
                        <strong>{r.name}</strong>
                      </Link>
                      <span className="ad__sub code">{r.phone}</span>
                    </td>
                    <td>
                      <strong>{r.vacancy.title}</strong>
                      <span className="ad__sub">
                        Unit {r.unit.number} · {r.property.name}
                      </span>
                    </td>
                    <td>{APPLICANT_SOURCE[r.source]}</td>
                    <td>{nextViewingText(r.nextViewing)}</td>
                    <td>
                      <Badge table={APPLICANT_STATUS} value={r.status} />
                      {retention ? <span className="ad__sub">{retention}</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        meta={isWaitlistTab ? waitlistQuery.data?.meta : listQuery.data?.meta}
        onPage={(next) => updateParam('page', String(next))}
      />

      {adding ? <AddApplicantSheet onClose={() => setAdding(false)} /> : null}
      {addingWaitlist ? <AddToWaitlistSheet onClose={() => setAddingWaitlist(false)} /> : null}
    </div>
  );
}
