import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { PasswordSection, ProfileSection } from '../account/AccountPage';
import { DeleteAccountSection } from '../account/DeleteAccount';
import { TenantProfileConsents } from './PartnerOffers';
import { DevicesSection } from '../account/Devices';
import {
  downloadPaymentCertificate,
  downloadTenantAddendumPdf,
  downloadTenantEstateDocument,
  downloadTenantLeasePdf,
  downloadTenantSignedLease,
  tenantErrorMessage,
  useTenantCompletedAddenda,
  useTenantEstateDocuments,
  useTenantNotices,
} from './api';
import {
  estateDocumentCategoryLabel,
  formatQuotaShare,
  isOwnershipTenancy,
  partyName,
} from '../portfolio/estate';
import { personName } from '../portfolio/labels';
import { homeText, movedOutReadOnlyLabel, noticeLink } from './rules';
import { useTenantContext } from './tenantContext';
import { TenantInspections } from './TenantInspections';
import type { ConsolidatedTenancy } from './types';

/**
 * Documents, Notices and My profile (tenant portal redesign). Documents and Notices follow
 * the home switcher; My profile is about the person.
 */

export function TenantDocumentsPage() {
  const { overview, scope } = useTenantContext();
  const homes = overview.tenancies.filter((t) => scope.kind === 'all' || t.id === scope.tenancyId);
  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Documents</h1>
      {homes.length === 0 ? <div className="ph"><EmptyState title="No current home" detail="Documents for the homes you rent show here." /></div> : null}
      {homes.map((t) => <HomeDocuments key={t.id} home={t} />)}
    </div>
  );
}

function HomeDocuments({ home }: { home: ConsolidatedTenancy }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const isOwner = isOwnershipTenancy(home);
  const canReadEstateDocs = isOwner && home.status !== 'ENDED';
  const propertyId = typeof home.property === 'object' ? (home.property.id ?? '') : '';
  const estateDocs = useTenantEstateDocuments(home.tenantId, canReadEstateDocs);
  const addenda = useTenantCompletedAddenda(home.tenantId, home.id, !isOwner);
  const sharedDocs = (estateDocs.data ?? []).filter(
    (d) => !propertyId || d.property.id === propertyId,
  );
  const run = async (what: string, job: () => Promise<void>) => {
    setBusy(what);
    try {
      await job();
    } catch (e) {
      toast.failed(tenantErrorMessage(e, home.orgName));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="ag__card" aria-label={homeText(home)}>
      <div className="tp__cardhead">
        <h3>
          {homeText(home)}
          {isOwner ? <> <span className="ad__badge ad__badge--info">Owner</span></> : null}
        </h3>
        <span className="ad__sub">
          {home.status === 'ENDED'
            ? `${home.orgName} · ${isOwner ? `Ended ${formatDay(home.endDate ?? home.startDate)}` : movedOutReadOnlyLabel(home.endDate)}`
            : home.orgName}
        </span>
      </div>
      <dl className="tp__facts">
        <div><dt>Since</dt><dd>{formatDay(home.startDate)}</dd></div>
        {isOwner && home.quotaBps != null ? <div><dt>Share</dt><dd>{formatQuotaShare(home.quotaBps)}</dd></div> : null}
        {!isOwner && home.leaseEndDate ? <div><dt>Lease ends</dt><dd>{formatDay(home.leaseEndDate)}</dd></div> : null}
      </dl>
      {isOwner ? (
        <>
          <p className="ad__muted">
            Service charge invoices and statements are under{' '}
            <Link to="/tenant/invoices">Invoices</Link>, <Link to="/tenant/statement">Statement</Link>
            {canReadEstateDocs ? (
              <>
                {' '}and <Link to="/tenant/funds">Fund statements</Link>
              </>
            ) : null}
            .
          </p>
          {canReadEstateDocs ? (
            estateDocs.isError ? (
              <p className="ad__error" role="alert">
                {tenantErrorMessage(estateDocs.error, home.orgName)}
              </p>
            ) : estateDocs.isPending ? (
              <CardSkeleton count={1} />
            ) : sharedDocs.length > 0 ? (
              <ul className="tp__rows">
                {sharedDocs.map((doc) => (
                  <li key={doc.id} className="tp__row tp__row--static">
                    <span className="tp__rowmain">
                      <strong>{doc.title}</strong>
                      <span className="ad__sub">
                        {estateDocumentCategoryLabel(doc.category)} · {formatDay(doc.createdAt.slice(0, 10))}
                      </span>
                    </span>
                    <span className="tp__rowamt">
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`doc-${doc.id}`, () =>
                            downloadTenantEstateDocument(home.tenantId, doc),
                          )
                        }
                      >
                        {busy === `doc-${doc.id}` ? 'Opening…' : 'Open'}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ad__muted">No estate documents have been shared yet.</p>
            )
          ) : null}
        </>
      ) : (
        <>
          <div className="bl__headbtns pg-push">
            <button type="button" className="nx-btn nx-btn--sm" disabled={busy !== null} onClick={() => void run('lease', () => downloadTenantLeasePdf(home.tenantId, home))}>
              {busy === 'lease' ? 'Preparing…' : 'Lease agreement PDF'}
            </button>
            {home.hasSignedLease ? (
              <button type="button" className="nx-btn nx-btn--sm" disabled={busy !== null} onClick={() => void run('signed', () => downloadTenantSignedLease(home.tenantId, home))}>
                {busy === 'signed' ? 'Preparing…' : 'Signed lease copy'}
              </button>
            ) : null}
            <button type="button" className="nx-btn nx-btn--sm" disabled={busy !== null}
              title="Your rent payment record for the last 12 months, with a code anyone can check"
              onClick={() => void run('cert', () => downloadPaymentCertificate(home.tenantId, home.tenantCode))}>
              {busy === 'cert' ? 'Preparing…' : 'Payment history certificate'}
            </button>
          </div>
          {addenda.data && addenda.data.length > 0 ? (
            <div style={{ marginTop: '0.75rem', display: 'grid', gap: '0.35rem' }}>
              <h4 className="ad__sub" style={{ margin: 0 }}>Lease addenda</h4>
              <ul className="tp__rows">
                {addenda.data.map((a) => (
                  <li key={a.id} className="tp__row">
                    <div>
                      <strong>{a.title}</strong>
                      <div className="ad__sub">
                        {[
                          a.effectiveDate ? `Takes effect ${formatDay(a.effectiveDate)}` : null,
                          a.mode === 'PAPER' && a.signedUploadedAt
                            ? `Signed copy uploaded ${formatDay(todayInNairobi(new Date(a.signedUploadedAt)))}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Signed addendum'}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(`addendum-${a.id}`, () =>
                          downloadTenantAddendumPdf(home.tenantId, home.id, a),
                        )
                      }
                    >
                      {busy === `addendum-${a.id}` ? 'Downloading…' : 'Download'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <TenantInspections tenantId={home.tenantId} tenancyId={home.id} />
        </>
      )}
    </section>
  );
}

export function TenantNoticesPage() {
  const { scope } = useTenantContext();
  const [page, setPage] = useState(1);
  const list = useTenantNotices(page, scope.kind === 'home' ? scope.tenantId : undefined);
  const rows = list.data?.rows ?? [];
  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Notices</h1>
      {list.isError ? <p className="ad__error" role="alert">{tenantErrorMessage(list.error)}</p>
        : list.isPending ? <CardSkeleton count={2} />
          : rows.length === 0 ? <div className="ph"><EmptyState title="No notices yet" detail="Messages from your landlord or agency show here." /></div>
            : (
              <ul className="tp__rows tp__rows--card">
                {rows.map((n) => {
                  const to = noticeLink(n.actionUrl);
                  const body = (
                    <span className="tp__rowmain">
                      <strong>{n.title}{n.readAt ? null : <span className="ad__badge ad__badge--warn tpn__new">New</span>}</strong>
                      <span className="ad__sub">{[n.orgName, formatDay(n.createdAt.slice(0, 10))].filter(Boolean).join(' · ')}</span>
                      <span className="ad__sub tpn__body">{n.body}</span>
                    </span>
                  );
                  return <li key={n.id}>{to ? <Link className="tp__row" to={to}>{body}</Link> : <div className="tp__row tp__row--static">{body}</div>}</li>;
                })}
              </ul>
            )}
      <Pager meta={list.data?.meta} onPage={setPage} />
    </div>
  );
}

export function TenantProfilePage() {
  const { accounts, overview } = useTenantContext();
  return (
    <div className="ow__stack">
      <h1 className="ow__h1">My profile</h1>
      <section className="ag__card"><ProfileSection /></section>
      <p className="ad__muted">
        To change your phone number or email, ask {accounts.length === 1 ? accounts[0]!.organization.name : 'your landlord or agency'} —
        they use them to reach you and you sign in with them.
      </p>
      <section className="ag__card"><PasswordSection /></section>
      <section className="ag__card">
        <h3>You rent from</h3>
        <ul className="tp__rows">
          {accounts.map((a) => {
            const ov = overview.accounts.find((x) => x.tenant.id === a.tenantId)?.tenant;
            const displayName = ov ? partyName(ov) : a.name;
            return (
              <li key={a.tenantId} className="tp__row tp__row--static">
                <span className="tp__rowmain">
                  <strong>{a.organization.name}</strong>
                  <span className="ad__sub">
                    Account {displayName}
                    {ov?.companyName ? ` · Attn: ${personName(ov)}` : ''}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      <TenantProfileConsents accountIds={accounts.map((a) => a.tenantId)} />
      <section className="ag__card"><DevicesSection /></section>
      <section className="ag__card"><DeleteAccountSection /></section>
    </div>
  );
}
