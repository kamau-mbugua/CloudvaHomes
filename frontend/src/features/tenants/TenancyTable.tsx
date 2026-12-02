import { Link } from 'react-router-dom';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { formatQuotaShare, isOwnershipTenancy, ownerBadgeFor, partyNameWithContact } from '../portfolio/estate';
import { TENANCY_STATUS } from '../portfolio/labels';
import type { Tenancy } from '../portfolio/types';
import { Badge } from '../portfolio/ui';
import { TenancyActions } from './TenancyActions';
import { todayInNairobi } from '../../lib/dates';
import { leaseEndText, noticePeriodText, pendingChangeText } from './leaseTerms';

/**
 * Tenancies as a table — the tenancies list, a unit's history and a tenant's history.
 * The column naming the page's own subject is dropped (a unit page needs no unit column).
 */
export function TenancyTable({
  rows,
  showTenant = true,
  showUnit = true,
}: {
  rows: Tenancy[];
  showTenant?: boolean;
  showUnit?: boolean;
}) {
  const canSeeApplicants = useCan('applicants:view');
  return (
    <div className="ad__tablewrap">
      <table className="ad__table">
        <thead>
          <tr>
            {showTenant ? <th>Tenant</th> : null}
            {showUnit ? <th>Unit</th> : null}
            <th className="num">Rent</th>
            <th>Dates</th>
            <th className="num">Deposit held</th>
            <th>Status</th>
            <th className="ad__rowactions"><span className="nx-sr">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const isOwner = isOwnershipTenancy(t);
            const ownerBadge = ownerBadgeFor(t.kind);
            return (
              <tr key={t.id}>
                {showTenant ? (
                  <td>
                    <Link className="ad__link" to={`/app/tenants/${t.tenant.id}`}><strong>{partyNameWithContact(t.tenant)}</strong></Link>
                    <span className="ad__sub code">{t.tenant.code} · {t.tenant.phone}</span>
                  </td>
                ) : null}
                {showUnit ? (
                  <td>
                    <Link className="ad__link" to={`/app/units/${t.unit.id}`}><strong>{t.unit.number}</strong></Link>
                    <span className="ad__sub">{t.unit.property.name}</span>
                  </td>
                ) : null}
                <td className="num">
                  {isOwner ? (
                    <>
                      <span className="ad__muted">—</span>
                      <span className="ad__sub">Share {formatQuotaShare(t.quotaBps)} · day {t.billingDay}</span>
                    </>
                  ) : (
                    <>
                      {formatKES(t.rentAmount)}
                      <span className="ad__sub">Due day {t.billingDay}</span>
                      {(t.rentChanges ?? []).slice(0, 1).map((c) => (
                        <span key={c.id} className="ad__sub ls__change">{pendingChangeText(c)}</span>
                      ))}
                    </>
                  )}
                </td>
                <td>
                  {formatDay(t.startDate)} – {t.endDate ? formatDay(t.endDate) : 'now'}
                  {!isOwner && t.status === 'NOTICE' && t.endDate ? (
                    <span className="ad__sub">Leaving {formatDay(t.endDate)}{t.noticeSource === 'TENANT' ? ' · notice from the tenant' : ''}</span>
                  ) : null}
                  {!isOwner && t.noticeEndsOn && t.status !== 'ACTIVE' ? (
                    <span className="ad__sub ls__soon">Short notice: rent until {formatDay(t.noticeEndsOn)}</span>
                  ) : null}
                  {!isOwner && t.forwardingPhone && t.status !== 'ACTIVE' ? <span className="ad__sub">Reach them on {t.forwardingPhone}</span> : null}
                  {!isOwner && t.status === 'ENDED' && t.moveOutReason ? <span className="ad__sub">{t.moveOutReason}</span> : null}
                  {!isOwner && t.status === 'ENDED' && t.finalBillInvoiceId ? (
                    <span className="ad__sub">
                      Final bill:{' '}
                      <Link className="ad__link" to={`/app/invoices/${t.finalBillInvoiceId}`}>
                        {t.finalBillInvoiceNumber ?? 'View invoice'}
                      </Link>
                    </span>
                  ) : !isOwner && t.status === 'ENDED' && t.finalBillSkippedReason && t.finalBillSkippedReason !== 'No metered charges' ? (
                    <span className="ad__sub">Final bill skipped: {t.finalBillSkippedReason}</span>
                  ) : null}
                  {!isOwner && t.status !== 'ENDED' ? (
                    <span className="ad__sub">Notice period: {noticePeriodText(t.noticeDays, t.orgNoticeDays)}</span>
                  ) : null}
                  {!isOwner && t.status !== 'ENDED' ? <LeaseEnd leaseEndDate={t.leaseEndDate} /> : null}
                  {!isOwner && t.applicantId && canSeeApplicants ? (
                    <span className="ad__sub">
                      <Link className="ad__link" to={`/app/applicants/${t.applicantId}`}>
                        From application
                      </Link>
                    </span>
                  ) : null}
                </td>
                <td className="num">{isOwner ? <span className="ad__muted">—</span> : formatKES(t.depositHeld)}</td>
                <td>
                  {ownerBadge ? (
                    <>
                      <span className={`ad__badge ${ownerBadge.tone}`}>{ownerBadge.label}</span>{' '}
                    </>
                  ) : null}
                  <Badge table={TENANCY_STATUS} value={t.status} />
                </td>
                <td className="ad__rowactions"><div><TenancyActions tenancy={t} /></div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LeaseEnd({ leaseEndDate }: { leaseEndDate?: string | null }) {
  if (!leaseEndDate) return null;
  const end = leaseEndText(leaseEndDate, todayInNairobi());
  return <span className={`ad__sub${end.soon ? ' ls__soon' : ''}`}>{end.text}</span>;
}
