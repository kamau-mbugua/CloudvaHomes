import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { api } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { formatDateTime } from '../../lib/dates';
import { useDocumentTitle } from '../../lib/pageTitle';
import { useListFilters } from '../portfolio/hooks';
import { portfolioErrorMessage } from '../portfolio/api';
import {
  PENDING_APPROVAL_STEP,
  formatPendingApprovalAmount,
  type PendingApprovalItem,
} from './approvalRules';

const PAGE_SIZE = 25;

export function ApprovalsPage() {
  useDocumentTitle('Approvals');
  const filters = useListFilters();
  const { page } = filters;

  const list = useQuery({
    queryKey: ['approvals', { page }],
    queryFn: () => api.get<PageEnvelope<PendingApprovalItem>>('/approvals', { page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const rows = list.data?.data ?? [];

  return (
    <div className="pg">
      {list.isError ? (
        <p className="ad__error" role="alert">{portfolioErrorMessage(list.error)}</p>
      ) : null}

      {list.isPending ? (
        <TableSkeleton />
      ) : rows.length === 0 && !list.isError ? (
        <div className="ad__tablewrap">
          <EmptyState
            title="Nothing waiting for your approval"
            detail="Remittances and deposit refunds that need you to approve or pay them will appear here."
          />
        </div>
      ) : rows.length > 0 ? (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Step</th>
                <th>Previous step</th>
                <th className="num">Amount</th>
                <th><span className="nx-sr">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                const meta = PENDING_APPROVAL_STEP[item.kind];
                const who = item.requestedBy
                  ? item.requestedBy.name
                  : item.kind === 'WORK_ORDER_APPROVE'
                    ? 'Vendor'
                    : 'Nightly run';
                return (
                  <tr key={`${item.kind}:${item.id}`}>
                    <td>
                      <Link className="ad__link" to={item.link}>
                        <strong>{item.title}</strong>
                      </Link>
                    </td>
                    <td>{meta.label}</td>
                    <td>
                      {meta.byPrefix} {who}
                      <span className="ad__sub">{formatDateTime(item.requestedAt)}</span>
                    </td>
                    <td className="num">{formatPendingApprovalAmount(item)}</td>
                    <td className="num">
                      <Link className="nx-btn nx-btn--sm" to={item.link}>
                        {meta.actionLabel}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <Pager meta={list.data?.meta} onPage={(next) => filters.setFilter({ page: String(next) })} />
    </div>
  );
}
