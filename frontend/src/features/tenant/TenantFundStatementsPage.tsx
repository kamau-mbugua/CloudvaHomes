import { useState } from 'react';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton } from '../../components/Loading';
import { formatFundBalance, fundKindLabel } from '../portfolio/estate';
import {
  downloadTenantFundStatement,
  tenantErrorMessage,
  useTenantFundStatement,
  useTenantFunds,
} from './api';
import { useTenantContext } from './tenantContext';
import type { PortalFund } from './types';

export function TenantFundStatementsPage() {
  const { accounts, overview, scope } = useTenantContext();
  const today = todayInNairobi();
  const startOfYear = `${today.slice(0, 4)}-01-01`;
  const [from, setFrom] = useState(startOfYear);
  const [to, setTo] = useState(today);

  // Accounts that currently own at least one unit (or narrowed to the selected home's account).
  const ownerTenantIds = new Set(
    overview.tenancies
      .filter((t) => t.kind === 'OWNERSHIP' && (t.status === 'ACTIVE' || t.status === 'NOTICE'))
      .filter((t) => scope.kind === 'all' || t.id === scope.tenancyId)
      .map((t) => t.tenantId),
  );
  const selectedPropertyId =
    scope.kind === 'home'
      ? (() => {
          const home = overview.tenancies.find((t) => t.id === scope.tenancyId);
          return home && typeof home.property === 'object' ? home.property.id : undefined;
        })()
      : undefined;

  const ownerAccounts = accounts.filter((a) => ownerTenantIds.has(a.tenantId));
  const rangeError = from && to && from > to ? 'The start date must be on or before the end date.' : null;
  const range = { from: from || undefined, to: to || undefined };

  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Fund statements</h1>
      <p className="ad__muted" style={{ marginTop: -8 }}>
        Shared operating, sinking, reserve and special-levy funds for the estate(s) you own in.
        Owner contributions are shown as monthly totals; expenses and adjustments are itemised.
      </p>

      {ownerAccounts.length === 0 ? (
        <div className="ph">
          <EmptyState
            title="No estate funds available"
            detail="Fund statements are shown for properties where you currently own a unit."
          />
        </div>
      ) : (
        <>
          <div className="tp__range">
            <label className="tp__date">
              <span>From</span>
              <input
                type="date"
                aria-label="Statement from"
                max={to || today}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label className="tp__date">
              <span>To</span>
              <input
                type="date"
                aria-label="Statement to"
                min={from || undefined}
                max={today}
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <div className="tp__rangeactions">
              {from !== startOfYear || to !== today ? (
                <button
                  type="button"
                  className="nx-btn"
                  onClick={() => {
                    setFrom(startOfYear);
                    setTo(today);
                  }}
                >
                  This year
                </button>
              ) : null}
            </div>
          </div>

          {rangeError ? (
            <p className="ad__error" role="alert">
              {rangeError}
            </p>
          ) : (
            ownerAccounts.map((acc) => (
              <OwnerAccountFundsSection
                key={acc.tenantId}
                tenantId={acc.tenantId}
                orgName={acc.organization.name}
                showHeading={ownerAccounts.length > 1}
                propertyFilterId={selectedPropertyId}
                range={range}
              />
            ))
          )}
        </>
      )}
    </div>
  );
}

function OwnerAccountFundsSection({
  tenantId,
  orgName,
  showHeading,
  propertyFilterId,
  range,
}: {
  tenantId: string;
  orgName: string;
  showHeading: boolean;
  propertyFilterId?: string;
  range: { from?: string; to?: string };
}) {
  const fundsQuery = useTenantFunds(tenantId);
  const [pickedId, setPickedId] = useState<string>('');

  if (fundsQuery.isPending) return <CardSkeleton count={2} />;
  if (fundsQuery.isError) {
    return (
      <p className="ad__error" role="alert">
        {tenantErrorMessage(fundsQuery.error, orgName)}
      </p>
    );
  }

  const allFunds = (fundsQuery.data ?? []).filter(
    (f) => !propertyFilterId || f.propertyId === propertyFilterId,
  );
  if (allFunds.length === 0) {
    return (
      <div className="ph">
        <EmptyState
          title="No funds set up yet"
          detail={`${orgName} has not set up any shared estate funds for this property yet.`}
        />
      </div>
    );
  }

  const activeFund: PortalFund = allFunds.find((f) => f.id === pickedId) ?? allFunds[0]!;

  return (
    <section className="tps__section" aria-label={orgName}>
      {showHeading ? <h2 className="ad__h2">{orgName}</h2> : null}

      <div className="ag__cards">
        {allFunds.map((f) => {
          const bal = formatFundBalance(f.balance);
          const selected = f.id === activeFund.id;
          return (
            <article
              key={f.id}
              className="ag__card"
              style={selected ? { borderColor: 'var(--brand-primary, #002b4d)' } : undefined}
            >
              <div className="tp__cardhead">
                <div>
                  <h3>
                    {f.name}{' '}
                    <span className="ad__badge ad__badge--info">{fundKindLabel(f.kind)}</span>
                  </h3>
                  <span className="ad__sub">{f.property.name}</span>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span className="ad__stat__label">Balance</span>
                  <div className={`ad__stat__value ${bal.className}`}>{bal.text}</div>
                </div>
              </div>
              {allFunds.length > 1 ? (
                <div className="ag__cardactions">
                  <button
                    type="button"
                    className={`nx-btn nx-btn--sm ${selected ? 'nx-btn--primary' : ''}`}
                    onClick={() => setPickedId(f.id)}
                  >
                    {selected ? 'Viewing statement' : 'View statement'}
                  </button>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      <FundStatementDetailCard
        tenantId={tenantId}
        orgName={orgName}
        fund={activeFund}
        range={range}
      />
    </section>
  );
}

function FundStatementDetailCard({
  tenantId,
  orgName,
  fund,
  range,
}: {
  tenantId: string;
  orgName: string;
  fund: PortalFund;
  range: { from?: string; to?: string };
}) {
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);
  const stmt = useTenantFundStatement(tenantId, fund.id, range);

  const onDownload = async () => {
    setDownloading(true);
    try {
      await downloadTenantFundStatement(tenantId, fund.id, fund.name, range);
    } catch (error) {
      toast.failed(tenantErrorMessage(error, orgName));
    } finally {
      setDownloading(false);
    }
  };

  if (stmt.isPending) return <CardSkeleton count={1} />;
  if (stmt.isError) {
    return (
      <p className="ad__error" role="alert">
        {tenantErrorMessage(stmt.error, orgName)}
      </p>
    );
  }
  const s = stmt.data;

  return (
    <section className="ag__card" style={{ marginTop: 12 }}>
      <div className="tp__cardhead">
        <div>
          <h3>
            {s.fund.name} · {s.property.name}
          </h3>
          <span className="ad__sub">
            {formatDay(s.from)} to {formatDay(s.to)}
          </span>
        </div>
        <button
          type="button"
          className="nx-btn nx-btn--sm"
          disabled={downloading}
          onClick={() => void onDownload()}
        >
          {downloading ? 'Preparing…' : 'Download PDF'}
        </button>
      </div>

      <dl className="tp__facts">
        <div>
          <dt>Opening</dt>
          <dd className="num">{formatKES(s.openingBalance)}</dd>
        </div>
        <div>
          <dt>Contributions</dt>
          <dd className="num">{formatKES(s.totals.contributions)}</dd>
        </div>
        <div>
          <dt>Expenses</dt>
          <dd className="num">{formatKES(s.totals.expenses)}</dd>
        </div>
        {s.totals.adjustments !== 0 ? (
          <div>
            <dt>Adjustments</dt>
            <dd className="num">{formatKES(s.totals.adjustments)}</dd>
          </div>
        ) : null}
        <div>
          <dt>Closing</dt>
          <dd className="num">
            <strong>{formatKES(s.closingBalance)}</strong>
          </dd>
        </div>
      </dl>

      <ul className="ag__lines" style={{ marginTop: 12 }}>
        <li className="ag__line ag__line--edge">
          <span>Opening · {formatDay(s.from)}</span>
          <span className="num">{formatKES(s.openingBalance)}</span>
        </li>
        {s.entries.length === 0 ? (
          <li className="ag__line ad__muted">No fund entries in this period.</li>
        ) : (
          s.entries.map((e, idx) => (
            <li key={`${e.date}-${e.kind}-${idx}`} className="ag__line">
              <span className="ag__linelabel">
                {e.description}
                <span className="ad__sub">{formatDay(e.date)}</span>
              </span>
              <span className={`num ${e.amount < 0 ? 'py__neg' : ''}`}>
                {formatKES(e.amount)}
              </span>
            </li>
          ))
        )}
        <li className="ag__line ag__line--edge">
          <span>Closing · {formatDay(s.to)}</span>
          <span className="num">
            <strong>{formatKES(s.closingBalance)}</strong>
          </span>
        </li>
      </ul>
    </section>
  );
}
