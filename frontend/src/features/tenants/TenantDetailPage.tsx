import { useState } from 'react';
import { useDocumentTitle } from '../../lib/pageTitle';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { ConfirmDelete } from '../../components/ConfirmDelete';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton, TableSkeleton } from '../../components/Loading';
import { fetchIdNumber, keys, portfolioErrorMessage } from '../portfolio/api';
import { partyName } from '../portfolio/estate';
import { TENANT_STATUS, personName } from '../portfolio/labels';
import type { Tenancy, Tenant } from '../portfolio/types';
import { Badge, Breadcrumbs, Fact, RevealId } from '../portfolio/ui';
import { TenantInvoices } from '../billing/InvoicesSection';
import { DepositPanel } from '../payments/DepositPanel';
import { TenantMoneyTiles, TenantPayments, TenantStatement } from '../payments/TenantMoney';
import { MoveInSheet } from './MoveInSheet';
import { TenancyTable } from './TenancyTable';
import { TenantPortalPanel } from './TenantPortalPanel';
import { TenantSheet } from './TenantSheet';
import { tenantPrimaryAction } from './actionLayout';
import { MoreMenu } from '../../components/MoreMenu';

export interface TenancyContentsInsuranceView {
  insurerName: string;
  policyNumber: string;
  coverStart: string;
  coverEnd: string;
  status: 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
}

export function TenancyContentsInsuranceLine({
  policy,
  unitLabel,
}: {
  policy: TenancyContentsInsuranceView;
  unitLabel?: string;
}) {
  const statusTag =
    policy.status === 'EXPIRED' ? ' · Expired' : policy.status === 'CANCELLED' ? ' · Cancelled' : '';
  return (
    <p className="ad__sub" style={{ marginTop: '0.5rem' }}>
      Contents insurance{unitLabel ? ` (${unitLabel})` : ''}: {policy.insurerName} · policy{' '}
      {policy.policyNumber} · {formatDay(policy.coverStart)} to {formatDay(policy.coverEnd)}
      {statusTag}
    </p>
  );
}

function TenancyContentsInsuranceLines({
  tenancies,
}: {
  tenancies: { id: string; unitLabel: string }[];
}) {
  const queries = useQueries({
    queries: tenancies.map((t) => ({
      queryKey: ['tenancy', t.id, 'detail'],
      queryFn: () =>
        api
          .get<DataEnvelope<Tenancy & { contentsInsurance?: TenancyContentsInsuranceView | null }>>(
            `/tenancies/${encodeURIComponent(t.id)}`,
          )
          .then((r) => ({ unitLabel: t.unitLabel, policy: r.data.contentsInsurance ?? null })),
    })),
  });

  const items = queries
    .map((q) => q.data)
    .filter(
      (d): d is { unitLabel: string; policy: TenancyContentsInsuranceView } =>
        Boolean(d && d.policy),
    );
  if (items.length === 0) return null;

  return (
    <div>
      {items.map((item) => (
        <TenancyContentsInsuranceLine
          key={`${item.unitLabel}-${item.policy.policyNumber}`}
          policy={item.policy}
          unitLabel={tenancies.length > 1 ? item.unitLabel : undefined}
        />
      ))}
    </div>
  );
}

/**
 * One tenant: balance, credit and deposit tiles (with "Record payment" and "Apply
 * credit"), profile, masked ID number (the full number only on "Show", which is audited),
 * every tenancy they have had with the notice and move-out actions, deposits, invoices
 * and payments, then tenant-portal access, reminders and the messages sent to them. The
 * Statement tab (`?tab=statement`) is their running account.
 */
export function TenantDetailPage() {
  const { tenantId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('tenants:update');
  const canDelete = useCan('tenants:delete');
  const canMoveIn = useCan('tenancies:create');
  const canSeeTenancies = useCan('tenancies:view');
  const canSeePayments = useCan('payments:view');
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  type TenantTab = 'overview' | 'invoices' | 'payments' | 'statement' | 'portal';
  const tab: TenantTab =
    rawTab === 'invoices'
      ? 'invoices'
      : rawTab === 'payments' && canSeePayments
        ? 'payments'
        : rawTab === 'statement' && canSeePayments
          ? 'statement'
          : rawTab === 'portal'
            ? 'portal'
            : 'overview';
  const [editing, setEditing] = useState(false);
  const [movingIn, setMovingIn] = useState(false);

  const tenant = useQuery({
    queryKey: [...keys.tenants, tenantId],
    queryFn: () => api.get<DataEnvelope<Tenant>>(`/tenants/${tenantId}`).then((r) => r.data),
  });
  const tenancies = useQuery({
    queryKey: [...keys.tenancies, { tenantId }],
    queryFn: () => api.get<PageEnvelope<Tenancy>>('/tenancies', { tenantId, pageSize: 50 }),
    enabled: canSeeTenancies,
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/tenants/${tenantId}`),
    onSuccess: async () => {
      toast.saved(`${tenant.data ? personName(tenant.data) : 'The tenant'} was deleted.`);
      await queryClient.invalidateQueries({ queryKey: keys.tenants });
      navigate('/app/tenants', { replace: true });
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  useDocumentTitle(tenant.data ? partyName(tenant.data) : undefined);
  if (tenant.isPending) return <CardSkeleton count={3} />;
  if (tenant.isError) {
    return (
      <div className="ph">
        <EmptyState title="Tenant not available" detail={portfolioErrorMessage(tenant.error)}
          action={<Link className="nx-btn nx-btn--sm" to="/app/tenants">Back to tenants</Link>} />
      </div>
    );
  }

  const t = tenant.data;
  const rows = tenancies.data?.data ?? [];
  // A deposit panel for every occupancy tenancy still running, or ended with money still held.
  const deposits = rows.filter(
    (r) => r.kind !== 'OWNERSHIP' && (r.status !== 'ENDED' || r.depositHeld > 0),
  );

  return (
    <div className="pg pf__page">
      <Breadcrumbs trail={[{ label: 'Tenants', to: '/app/tenants' }, { label: partyName(t) }]} />

      <div className="pf__head">
        <div>
          <h1>{partyName(t)} <Badge table={TENANT_STATUS} value={t.status} /></h1>
          <p>
            {t.companyName ? <>Attn: {personName(t)} · </> : null}
            <span className="code">{t.code}</span> · <span className="num">{t.phone}</span>{t.email ? ` · ${t.email}` : ''}
          </p>
        </div>
        <div className="sl__headactions">
          {/* A current tenant's main action is "Record payment" (money tiles below); moving
              them into a second unit is rare, so it waits in More. */}
          {canMoveIn && tenantPrimaryAction(t.status) === 'moveIn'
            ? <button type="button" className="nx-btn nx-btn--primary" onClick={() => setMovingIn(true)}>Move in</button>
            : null}
          {canUpdate ? <button type="button" className="nx-btn" onClick={() => setEditing(true)}>Edit</button> : null}
          {canMoveIn && tenantPrimaryAction(t.status) === 'recordPayment' ? (
            <MoreMenu size="md" ariaLabel={`More actions for ${personName(t)}`}
              items={[{ label: 'Move into another unit', onSelect: () => setMovingIn(true) }]} />
          ) : null}
          {canDelete && t.status === 'PROSPECT' ? (
            <ConfirmDelete size="md" what={personName(t)}
              consequence="Only someone who has never had a tenancy can be deleted. This cannot be undone."
              busy={remove.isPending} onConfirm={() => remove.mutate()} />
          ) : null}
        </div>
      </div>

      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Tenant">
          {(
            [
              { id: 'overview', label: 'Overview', show: true },
              { id: 'invoices', label: 'Invoices', show: true },
              { id: 'payments', label: 'Payments', show: canSeePayments },
              { id: 'statement', label: 'Statement', show: canSeePayments },
              { id: 'portal', label: 'Portal & reminders', show: true },
            ] as const
          )
            .filter((item) => item.show)
            .map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className="pf__tab"
                onClick={() =>
                  setParams(
                    (p) => {
                      const next = new URLSearchParams(p);
                      if (item.id === 'overview') next.delete('tab');
                      else next.set('tab', item.id);
                      return next;
                    },
                    { replace: true },
                  )
                }
              >
                {item.label}
              </button>
            ))}
        </div>
      </div>

      {tab === 'statement' ? <TenantStatement tenant={t} /> : null}
      {tab === 'invoices' ? <TenantInvoices tenantId={t.id} currentTenancy={rows.find((r) => r.status === 'ACTIVE' || r.status === 'NOTICE')} /> : null}
      {tab === 'payments' ? <TenantPayments tenantId={t.id} /> : null}
      {tab === 'portal' ? <TenantPortalPanel tenant={t} /> : null}

      {tab === 'overview' ? (
        <>
          <TenantMoneyTiles tenant={t} tenancies={canSeeTenancies && tenancies.isSuccess ? rows : undefined} />

          <section className="fm__section">
            <h2>Profile</h2>
            <dl className="pf__facts">
              {t.companyName ? <Fact label="Company">{t.companyName}</Fact> : null}
              <Fact label="Phone"><span className="num">{t.phone}</span></Fact>
              <Fact label="Email">{t.email}</Fact>
              <Fact label="ID number">
                <RevealId masked={t.idNumberMasked}
                  load={() => fetchIdNumber('tenants', t.id)} />
              </Fact>
              <Fact label="KRA PIN">{t.kraPin}</Fact>
              <Fact label="Emergency contact">
                {t.emergencyContactName || t.emergencyContactPhone
                  ? <>{t.emergencyContactName}{t.emergencyContactPhone ? <span className="ad__sub num">{t.emergencyContactPhone}</span> : null}</>
                  : null}
              </Fact>
              <Fact label="Registered">{formatDateTime(t.createdAt)}</Fact>
              {t.notes ? <Fact label="Notes" wide>{t.notes}</Fact> : null}
            </dl>
          </section>

          {canSeeTenancies ? (
            <section className="fm__section">
              <div className="pf__sectionhead"><h2>Tenancies</h2></div>
              {tenancies.isError ? <p className="ad__error" role="alert">{portfolioErrorMessage(tenancies.error)}</p>
                : tenancies.isPending ? <TableSkeleton rows={2} />
                  : rows.length === 0 ? <p className="ad__muted">No tenancies yet.{canMoveIn ? ' Use “Move in” to give them a unit.' : ''}</p>
                    : <>
                        <TenancyTable rows={rows} showTenant={false} />
                        <TenancyContentsInsuranceLines
                          tenancies={rows
                            .filter((r) => r.kind !== 'OWNERSHIP' && r.status !== 'ENDED')
                            .map((r) => ({ id: r.id, unitLabel: `${r.unit.property.name} ${r.unit.number}` }))}
                        />
                      </>}
            </section>
          ) : null}

          {canSeePayments && deposits.length > 0 ? (
            <section className="fm__section">
              <div className="pf__sectionhead"><h2>Deposits</h2></div>
              <div className="py__deposits">
                {deposits.map((r) => (
                  <DepositPanel key={r.id} who={personName(t)} owed={t.balance ?? null}
                    tenancy={{ id: r.id, status: r.status, label: `${r.unit.number}, ${r.unit.property.name}` }} />
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {editing ? <TenantSheet tenant={t} onClose={() => setEditing(false)} /> : null}
      {movingIn ? <MoveInSheet tenant={t} onClose={() => setMovingIn(false)} /> : null}
    </div>
  );
}
