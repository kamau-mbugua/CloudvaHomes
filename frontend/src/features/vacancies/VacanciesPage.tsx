import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { EmptyState } from '../../components/EmptyState';
import { Pager } from '../../components/Pager';
import { TableSkeleton } from '../../components/Loading';
import { usePropertyOptions } from '../portfolio/api';
import { Badge } from '../portfolio/ui';
import { vacancyErrorMessage, vacancyKeys } from './api';
import { daysOpenText, VACANCY_CLOSE_REASON, VACANCY_STATUS } from './rules';
import type { VacancyListItem, VacancyStatus } from './types';

const PAGE_SIZE = 25;

export function VacanciesPage() {
  const canUpdate = useCan('vacancies:update');
  const properties = usePropertyOptions();
  const [status, setStatus] = useState<'' | VacancyStatus>('');
  const [propertyId, setPropertyId] = useState('');
  const [page, setPage] = useState(1);

  const filters: Record<string, string> = {};
  if (status) filters.status = status;
  if (propertyId) filters.propertyId = propertyId;

  const listQuery = useQuery({
    queryKey: vacancyKeys.list({ ...filters, page }),
    queryFn: () =>
      api.get<PageEnvelope<VacancyListItem>>('/vacancies', { ...filters, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="pg pf__page">
      <div className="pf__head">
        <div>
          <h1>Vacancies</h1>
          <p>Vacant and soon-vacant units advertised on your public site.</p>
        </div>
        {canUpdate ? (
          <div className="sl__headactions">
            <Link to="/app/vacancies/new" className="nx-btn nx-btn--primary">
              New vacancy
            </Link>
          </div>
        ) : null}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
        <select
          className="au__input"
          style={{ width: 'auto', minWidth: '10rem' }}
          aria-label="Status filter"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as '' | VacancyStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="PUBLISHED">Published</option>
          <option value="CLOSED">Closed</option>
        </select>

        <select
          className="au__input"
          style={{ width: 'auto', minWidth: '12rem' }}
          aria-label="Property filter"
          value={propertyId}
          onChange={(e) => {
            setPropertyId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All properties</option>
          {(properties.data?.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {listQuery.isPending ? (
        <TableSkeleton />
      ) : listQuery.isError ? (
        <p className="ad__error" role="alert">
          {vacancyErrorMessage(listQuery.error)}
        </p>
      ) : listQuery.data.data.length === 0 ? (
        <EmptyState
          title="No vacancies found"
          detail={
            status || propertyId
              ? 'Try clearing the status or property filter.'
              : 'Create a vacancy for an empty or soon-to-be-empty unit to share it online.'
          }
          action={
            canUpdate && !status && !propertyId ? (
              <Link to="/app/vacancies/new" className="nx-btn nx-btn--primary nx-btn--sm">
                New vacancy
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Unit</th>
                <th>Listing</th>
                <th>Rent</th>
                <th>Available from</th>
                <th>Status</th>
                <th>Days open</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {listQuery.data.data.map((v) => (
                <tr key={v.id}>
                  <td>
                    <Link to={`/app/units/${v.unit.id}`} style={{ fontWeight: 600 }}>
                      {v.unit.number}
                    </Link>
                    <div className="ad__muted" style={{ fontSize: '0.8rem' }}>
                      {v.property.name}
                    </div>
                  </td>
                  <td>
                    <Link to={`/app/vacancies/${v.id}`} style={{ fontWeight: 600 }}>
                      {v.title}
                    </Link>
                    {v.bedrooms !== null ? (
                      <div className="ad__muted" style={{ fontSize: '0.8rem' }}>
                        {v.bedrooms === 0 ? 'Studio' : `${v.bedrooms} bed`}
                        {v.bathrooms !== null ? ` · ${v.bathrooms} bath` : ''}
                        {v.furnished ? ' · Furnished' : ''}
                      </div>
                    ) : null}
                  </td>
                  <td>{formatKES(v.rentAmount)}</td>
                  <td>{formatDay(v.availableFrom)}</td>
                  <td>
                    <Badge table={VACANCY_STATUS} value={v.status} />
                    {v.status === 'CLOSED' && v.closeReason ? (
                      <div className="ad__muted" style={{ fontSize: '0.75rem', marginTop: '0.15rem' }}>
                        {VACANCY_CLOSE_REASON[v.closeReason]}
                      </div>
                    ) : null}
                  </td>
                  <td className="ad__muted">{daysOpenText(v.daysOpen, v.status)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <Link to={`/app/vacancies/${v.id}`} className="nx-btn nx-btn--sm">
                      {canUpdate && v.status !== 'CLOSED' ? 'Edit' : 'View'}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager meta={listQuery.data?.meta} onPage={setPage} />
    </div>
  );
}
