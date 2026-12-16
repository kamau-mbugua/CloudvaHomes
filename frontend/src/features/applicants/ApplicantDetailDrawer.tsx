import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { copyText } from '../../lib/clipboard';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { fetchIdNumber } from '../portfolio/api';
import type { Tenancy } from '../portfolio/types';
import { Badge, Fact, RevealId } from '../portfolio/ui';
import { vacancyKeys } from '../vacancies/api';
import { applicantErrorMessage, applicantKeys, openUploadInNewTab } from './api';
import { AddToWaitlistSheet } from './AddToWaitlistSheet';
import { MakeTenantSheet } from './MakeTenantSheet';
import {
  APPLICANT_SOURCE,
  APPLICANT_STATUS,
  applicantRetentionText,
  documentKindLabel,
  formatNairobiViewingTime,
  groupViewingTimesByDay,
  hasViewingStarted,
  incomeRangeLabel,
  isApplicantClosed,
  nairobiDateTimeToIso,
  VIEWING_STATUS,
} from './rules';
import type { ApplicantDetail, ApplicantInviteLink, PropertyViewingSlots } from './types';

const HALF_HOUR_OPTIONS = Array.from({ length: 28 }, (_, i) => {
  const totalMin = 7 * 60 + i * 30; // 07:00 to 20:30
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
});

const sectionStyle = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: '0.75rem',
  padding: '1rem',
  display: 'grid',
  gap: '0.75rem',
} as const;

export function ApplicantDetailDrawer() {
  const { applicantId = '' } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('applicants:update');
  const canCreateTenancy = useCan('tenancies:create');

  const [copiedPhone, setCopiedPhone] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [freshInvite, setFreshInvite] = useState<ApplicantInviteLink | null>(null);
  const [openingDocId, setOpeningDocId] = useState<string | null>(null);
  const [makingTenant, setMakingTenant] = useState(false);
  const [convertedTenancy, setConvertedTenancy] = useState<Tenancy | null>(null);
  const [noteBody, setNoteBody] = useState('');
  const [bookingOpen, setBookingOpen] = useState(false);
  const [customDay, setCustomDay] = useState(() => todayInNairobi());
  const [customTime, setCustomTime] = useState('10:00');
  const [cancellingViewingId, setCancellingViewingId] = useState<string | null>(null);
  const [cancelViewingReason, setCancelViewingReason] = useState('');
  const [closingKind, setClosingKind] = useState<'REJECTED' | 'WITHDRAWN' | null>(null);
  const [closeReason, setCloseReason] = useState('');
  const [addingToWaitlist, setAddingToWaitlist] = useState(false);

  const detail = useQuery({
    queryKey: applicantKeys.detail(applicantId),
    queryFn: () =>
      api.get<DataEnvelope<ApplicantDetail>>(`/applicants/${applicantId}`).then((r) => r.data),
    enabled: Boolean(applicantId),
  });

  const hasValidInviteOnServer = Boolean(
    detail.data &&
      (detail.data.status === 'ENQUIRY' || detail.data.status === 'VIEWING') &&
      detail.data.vacancy.status !== 'CLOSED' &&
      detail.data.applyTokenExpiresAt,
  );

  const inviteLinkQuery = useQuery({
    queryKey: applicantKeys.inviteLink(applicantId),
    queryFn: () =>
      api
        .get<DataEnvelope<ApplicantInviteLink>>(`/applicants/${applicantId}/invite-link`)
        .then((r) => r.data),
    enabled: Boolean(applicantId) && canUpdate && hasValidInviteOnServer,
    retry: false,
  });

  const propertyId = detail.data?.property.id ?? '';
  const slotsQuery = useQuery({
    queryKey: applicantKeys.slots(propertyId),
    queryFn: () =>
      api
        .get<DataEnvelope<PropertyViewingSlots>>(`/properties/${propertyId}/viewing-slots`)
        .then((r) => r.data),
    enabled: Boolean(propertyId) && bookingOpen,
  });

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: applicantKeys.all });
    await queryClient.invalidateQueries({ queryKey: applicantKeys.detail(applicantId) });
    await queryClient.invalidateQueries({ queryKey: applicantKeys.inviteLink(applicantId) });
    await queryClient.invalidateQueries({ queryKey: ['viewings'] });
    await queryClient.invalidateQueries({ queryKey: vacancyKeys.all });
  };

  const inviteMutation = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<ApplicantInviteLink>>(`/applicants/${applicantId}/invite`, {})
        .then((r) => r.data),
    onSuccess: async (res) => {
      setFreshInvite(res);
      toast.saved('Application link sent by SMS.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const approveMutation = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<ApplicantDetail>>(`/applicants/${applicantId}/approve`, {}),
    onSuccess: async () => {
      toast.saved('Application approved.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const addNoteMutation = useMutation({
    mutationFn: (body: string) =>
      api.post<DataEnvelope<ApplicantDetail>>(`/applicants/${applicantId}/notes`, { body }),
    onSuccess: async () => {
      setNoteBody('');
      toast.saved('Note added.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const bookViewingMutation = useMutation({
    mutationFn: (startsAt: string) =>
      api.post<DataEnvelope<ApplicantDetail>>(`/applicants/${applicantId}/viewings`, { startsAt }),
    onSuccess: async () => {
      setBookingOpen(false);
      toast.saved('Viewing booked and confirmation sent.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const viewingOutcomeMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'attended' | 'no-show' }) =>
      api.post(`/viewings/${id}/${action}`, {}),
    onSuccess: async (_, vars) => {
      toast.saved(vars.action === 'attended' ? 'Marked attended.' : 'Marked no-show.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const cancelViewingMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api.post(`/viewings/${id}/cancel`, reason.trim() ? { reason: reason.trim() } : {}),
    onSuccess: async () => {
      setCancellingViewingId(null);
      setCancelViewingReason('');
      toast.saved('Viewing cancelled.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const closeApplicantMutation = useMutation({
    mutationFn: ({ kind, reason }: { kind: 'REJECTED' | 'WITHDRAWN'; reason: string }) =>
      api.post(
        `/applicants/${applicantId}/${kind === 'REJECTED' ? 'reject' : 'withdraw'}`,
        reason.trim() ? { reason: reason.trim() } : {},
      ),
    onSuccess: async (_, vars) => {
      setClosingKind(null);
      setCloseReason('');
      toast.saved(vars.kind === 'REJECTED' ? 'Applicant rejected.' : 'Applicant withdrawn.');
      await invalidateAll();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  if (detail.isPending) return <CardSkeleton count={2} />;
  if (detail.isError || !detail.data) {
    return (
      <EmptyState
        title="Applicant not found"
        detail={applicantErrorMessage(detail.error)}
        action={
          <Link to="/app/applicants" className="nx-btn nx-btn--sm">
            Back to applicants
          </Link>
        }
      />
    );
  }

  const a = detail.data;
  const closed = isApplicantClosed(a.status);
  const canEdit = canUpdate && !closed;
  const canInvite =
    canUpdate &&
    (a.status === 'ENQUIRY' || a.status === 'VIEWING') &&
    a.vacancy.status !== 'CLOSED';
  const activeInvite = freshInvite ?? inviteLinkQuery.data ?? null;
  const hasApplication =
    Boolean(a.appliedAt) ||
    a.documents.length > 0 ||
    a.status === 'APPLIED' ||
    a.status === 'APPROVED' ||
    a.status === 'CONVERTED';
  const retentionText = applicantRetentionText(a);
  const waDigits = a.phone.replace(/\D+/g, '');
  const today = todayInNairobi();
  const suggestedDays = groupViewingTimesByDay(slotsQuery.data?.nextTimes ?? [], today);

  const handleCopyPhone = async () => {
    try {
      await copyText(a.phone);
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 2000);
    } catch {
      toast.failed('Could not copy phone number.');
    }
  };

  const handleCopyInviteLink = async (link: string) => {
    try {
      await copyText(link);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      toast.failed('Could not copy application link.');
    }
  };

  const handleOpenDocument = async (docId: string, uploadId: string) => {
    setOpeningDocId(docId);
    try {
      await openUploadInNewTab(uploadId);
    } catch (err) {
      toast.failed(applicantErrorMessage(err));
    } finally {
      setOpeningDocId(null);
    }
  };

  const submitCustomViewing = (e: FormEvent) => {
    e.preventDefault();
    const iso = nairobiDateTimeToIso(customDay, customTime);
    if (!iso) {
      toast.failed('Choose a valid date and time.');
      return;
    }
    bookViewingMutation.mutate(iso);
  };

  return (
    <div style={{ display: 'grid', gap: '1rem', padding: '0.25rem 0' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '0.75rem',
        }}
      >
        <div>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {a.name}
            <Badge table={APPLICANT_STATUS} value={a.status} />
          </h2>
          <p className="ad__muted" style={{ margin: '0.25rem 0 0', fontSize: '0.88rem' }}>
            <span className="code">{a.phone}</span>
            {a.email ? ` · ${a.email}` : ''} · {APPLICANT_SOURCE[a.source]}
            {retentionText ? ` · ${retentionText}` : ''}
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
          <a href={`tel:${a.phone}`} className="nx-btn nx-btn--sm nx-btn--primary">
            Call
          </a>
          {waDigits ? (
            <a
              href={`https://wa.me/${waDigits}`}
              target="_blank"
              rel="noreferrer"
              className="nx-btn nx-btn--sm"
            >
              WhatsApp ↗
            </a>
          ) : null}
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => void handleCopyPhone()}>
            {copiedPhone ? 'Copied ✓' : 'Copy phone'}
          </button>
          {canUpdate ? (
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={() => setAddingToWaitlist(true)}
            >
              Add to waitlist
            </button>
          ) : null}
        </div>
      </div>

      {/* Decision / Conversion banner & primary actions */}
      {(a.status === 'APPLIED' && canUpdate && a.vacancy.status !== 'CLOSED') ||
      (a.status === 'APPROVED' && (canUpdate || canCreateTenancy)) ||
      a.status === 'CONVERTED' ? (
        <section style={sectionStyle}>
          {a.status === 'APPLIED' && canUpdate && a.vacancy.status !== 'CLOSED' ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
              }}
            >
              <div>
                <strong>Application ready for review</strong>
                <div className="ad__muted" style={{ fontSize: '0.84rem' }}>
                  Check the ID and supporting documents below, then approve or reject.
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={approveMutation.isPending}
                  onClick={() => approveMutation.mutate()}
                >
                  {approveMutation.isPending ? 'Approving…' : 'Approve'}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => {
                    setClosingKind('REJECTED');
                    setCloseReason('');
                  }}
                >
                  Reject
                </button>
              </div>
            </div>
          ) : null}

          {a.status === 'APPROVED' ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
              }}
            >
              <div>
                <strong>Application approved</strong>
                <div className="ad__muted" style={{ fontSize: '0.84rem' }}>
                  {a.approvedAt ? `Approved ${formatDateTime(a.approvedAt)}` : 'Approved'}
                  {a.approvedBy ? ` by ${a.approvedBy.name}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {canUpdate && canCreateTenancy ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm nx-btn--primary"
                    onClick={() => setMakingTenant(true)}
                  >
                    Make tenant
                  </button>
                ) : null}
                {canUpdate ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => {
                      setClosingKind('REJECTED');
                      setCloseReason('');
                    }}
                  >
                    Reject
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {a.status === 'CONVERTED' ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
              }}
            >
              <div>
                <strong>Converted to tenant</strong>
                <div className="ad__muted" style={{ fontSize: '0.84rem' }}>
                  {a.convertedAt ? `Converted ${formatDateTime(a.convertedAt)}` : 'Converted'}
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {convertedTenancy ? (
                  <Link
                    className="nx-btn nx-btn--sm nx-btn--primary"
                    to={`/app/tenants/${convertedTenancy.tenant.id}`}
                  >
                    View tenant
                  </Link>
                ) : null}
                {a.tenancyId ? (
                  <Link className="nx-btn nx-btn--sm" to={`/app/units/${a.unit.id}`}>
                    View unit & tenancy
                  </Link>
                ) : (
                  <Link className="nx-btn nx-btn--sm" to="/app/tenancies">
                    View tenancies
                  </Link>
                )}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Invite to apply */}
      {canInvite || a.invitedAt ? (
        <section style={sectionStyle}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Invite to apply</h3>
              <p className="ad__muted" style={{ margin: '0.2rem 0 0', fontSize: '0.84rem' }}>
                {activeInvite
                  ? `Link valid until ${formatDateTime(activeInvite.expiresAt)}.`
                  : a.invitedAt
                    ? `Last invited ${formatDateTime(a.invitedAt)}.`
                    : 'Send a one-time link by SMS so the applicant can fill out the form and attach their ID and payslip.'}
              </p>
            </div>
            {canInvite ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                disabled={inviteMutation.isPending}
                onClick={() => inviteMutation.mutate()}
              >
                {inviteMutation.isPending
                  ? 'Sending…'
                  : activeInvite || a.invitedAt
                    ? 'Send again'
                    : 'Invite to apply'}
              </button>
            ) : null}
          </div>

          {activeInvite && canInvite ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '0.5rem',
                alignItems: 'center',
                padding: '0.6rem 0.75rem',
                border: '1px solid var(--border)',
                borderRadius: '0.5rem',
                background: 'var(--secondary)',
              }}
            >
              <code
                style={{
                  flex: '1 1 14rem',
                  fontSize: '0.8rem',
                  wordBreak: 'break-all',
                }}
              >
                {activeInvite.link}
              </code>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => void handleCopyInviteLink(activeInvite.link)}
              >
                {copiedInvite ? 'Copied ✓' : 'Copy link'}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      <section style={sectionStyle}>
        <dl className="pf__facts">
          <Fact label="Vacancy">
            <Link className="ad__link" to={`/app/vacancies/${a.vacancy.id}`}>
              {a.vacancy.title}
            </Link>
          </Fact>
          <Fact label="Unit">
            Unit {a.unit.number} · {a.property.name}
          </Fact>
          <Fact label="Preferred move-in">{a.moveInDate ? formatDay(a.moveInDate) : '—'}</Fact>
          <Fact label="Enquired">{formatDateTime(a.createdAt)}</Fact>
          {a.message ? (
            <Fact label="Enquiry message" wide>
              {a.message}
            </Fact>
          ) : null}
          {closed && a.closeReason ? (
            <Fact label="Reason closed" wide>
              {a.closeReason}
            </Fact>
          ) : null}
          {retentionText ? <Fact label="Data retention">{retentionText}</Fact> : null}
        </dl>
      </section>

      {/* Application section */}
      {hasApplication ? (
        <section style={sectionStyle}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>Application</h3>
          <dl className="pf__facts">
            <Fact label="Applicant name">
              {a.firstName && a.lastName ? `${a.firstName} ${a.lastName}` : a.name}
            </Fact>
            <Fact label="ID / Passport">
              <RevealId
                masked={a.idNumberMasked}
                load={() => fetchIdNumber('applicants', a.id)}
              />
            </Fact>
            <Fact label="Monthly income">
              {a.incomeRange ? incomeRangeLabel(a.incomeRange) : '—'}
            </Fact>
            <Fact label="Occupants">{a.occupants !== null ? String(a.occupants) : '—'}</Fact>
            <Fact label="Employer">{a.employer || '—'}</Fact>
            <Fact label="Occupation">{a.occupation || '—'}</Fact>
            <Fact label="Current landlord">
              {a.currentLandlordName || a.currentLandlordPhone
                ? [a.currentLandlordName, a.currentLandlordPhone].filter(Boolean).join(' · ')
                : '—'}
            </Fact>
            <Fact label="Consent given">
              {a.consentAt ? formatDateTime(a.consentAt) : '—'}
            </Fact>
          </dl>

          <div style={{ display: 'grid', gap: '0.4rem' }}>
            <strong style={{ fontSize: '0.88rem' }}>Documents ({a.documents.length})</strong>
            {a.documents.length === 0 ? (
              <p className="ad__muted" style={{ margin: 0, fontSize: '0.86rem' }}>
                No documents attached.
              </p>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {a.documents.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={openingDocId === doc.id}
                    onClick={() => void handleOpenDocument(doc.id, doc.uploadId)}
                  >
                    {openingDocId === doc.id
                      ? 'Opening…'
                      : `${documentKindLabel(doc.kind)} ↗`}
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : null}

      <section style={sectionStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <h3 style={{ margin: 0, fontSize: '1rem' }}>Viewings</h3>
          {canEdit && a.vacancy.status !== 'CLOSED' ? (
            <button
              type="button"
              className="nx-btn nx-btn--sm nx-btn--primary"
              onClick={() => setBookingOpen((v) => !v)}
            >
              {bookingOpen ? 'Close picker' : a.nextViewing ? 'Rebook viewing' : 'Book viewing'}
            </button>
          ) : null}
        </div>

        {bookingOpen && canEdit ? (
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: '0.5rem',
              padding: '0.85rem',
              background: 'var(--secondary)',
              display: 'grid',
              gap: '0.75rem',
            }}
          >
            {suggestedDays.length > 0 ? (
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                <strong style={{ fontSize: '0.85rem' }}>Suggested property viewing slots</strong>
                {suggestedDays.slice(0, 5).map((group) => (
                  <div key={group.day} style={{ display: 'grid', gap: '0.25rem' }}>
                    <span className="ad__muted" style={{ fontSize: '0.8rem' }}>
                      {group.dayLabel}
                    </span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                      {group.times.map((t) => (
                        <button
                          key={t.iso}
                          type="button"
                          className="nx-btn nx-btn--sm"
                          disabled={bookViewingMutation.isPending}
                          onClick={() => bookViewingMutation.mutate(t.iso)}
                        >
                          {t.timeLabel}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <form
              onSubmit={submitCustomViewing}
              style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'flex-end' }}
            >
              <label className="fld" style={{ minWidth: '9.5rem' }}>
                <span>Or pick any date</span>
                <input
                  className="au__input"
                  type="date"
                  min={today}
                  value={customDay}
                  onChange={(e) => setCustomDay(e.target.value)}
                />
              </label>
              <label className="fld" style={{ minWidth: '7rem' }}>
                <span>Time (Nairobi)</span>
                <select
                  className="au__input"
                  value={customTime}
                  onChange={(e) => setCustomTime(e.target.value)}
                >
                  {HALF_HOUR_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                className="nx-btn nx-btn--sm nx-btn--primary"
                disabled={bookViewingMutation.isPending}
              >
                {bookViewingMutation.isPending ? 'Booking…' : 'Confirm time'}
              </button>
            </form>
          </div>
        ) : null}

        {a.viewings.length === 0 ? (
          <p className="ad__muted" style={{ margin: 0 }}>
            No viewings booked yet.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '0.5rem' }}>
            {a.viewings.map((v) => {
              const started = hasViewingStarted(v.startsAt);
              return (
                <div
                  key={v.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.6rem 0.75rem',
                    border: '1px solid var(--border)',
                    borderRadius: '0.5rem',
                  }}
                >
                  <div>
                    <strong>{formatNairobiViewingTime(v.startsAt)}</strong>{' '}
                    <Badge table={VIEWING_STATUS} value={v.status} />
                    {v.cancelReason ? (
                      <div className="ad__muted" style={{ fontSize: '0.8rem' }}>
                        {v.cancelReason}
                      </div>
                    ) : null}
                  </div>
                  {canUpdate && v.status === 'BOOKED' ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                      {started ? (
                        <>
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm nx-btn--primary"
                            disabled={viewingOutcomeMutation.isPending}
                            onClick={() =>
                              viewingOutcomeMutation.mutate({ id: v.id, action: 'attended' })
                            }
                          >
                            Attended
                          </button>
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={viewingOutcomeMutation.isPending}
                            onClick={() =>
                              viewingOutcomeMutation.mutate({ id: v.id, action: 'no-show' })
                            }
                          >
                            No-show
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        onClick={() => {
                          setCancellingViewingId(v.id);
                          setCancelViewingReason('');
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section style={sectionStyle}>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Notes</h3>
        {canEdit ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (noteBody.trim()) addNoteMutation.mutate(noteBody.trim());
            }}
            style={{ display: 'grid', gap: '0.5rem' }}
          >
            <textarea
              className="au__input"
              rows={2}
              maxLength={2000}
              placeholder="Add a note after speaking with or meeting the applicant…"
              value={noteBody}
              onChange={(e) => setNoteBody(e.target.value)}
            />
            <div>
              <button
                type="submit"
                className="nx-btn nx-btn--sm"
                disabled={!noteBody.trim() || addNoteMutation.isPending}
              >
                {addNoteMutation.isPending ? 'Adding…' : 'Add note'}
              </button>
            </div>
          </form>
        ) : null}

        {a.notes.length === 0 ? (
          <p className="ad__muted" style={{ margin: 0 }}>
            No notes yet.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '0.5rem' }}>
            {a.notes.map((n) => (
              <div
                key={n.id}
                style={{
                  padding: '0.6rem 0.75rem',
                  border: '1px solid var(--border)',
                  borderRadius: '0.5rem',
                  fontSize: '0.9rem',
                }}
              >
                <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
                <div className="ad__muted" style={{ fontSize: '0.78rem', marginTop: '0.25rem' }}>
                  {n.author ? n.author.name : 'Applicant (online enquiry)'} ·{' '}
                  {formatDateTime(n.createdAt)}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {canEdit ? (
        <section style={sectionStyle}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={() => {
                setClosingKind('WITHDRAWN');
                setCloseReason('');
              }}
            >
              Mark withdrawn
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={() => {
                setClosingKind('REJECTED');
                setCloseReason('');
              }}
            >
              Reject applicant
            </button>
          </div>
        </section>
      ) : null}

      {makingTenant ? (
        <MakeTenantSheet
          applicant={a}
          onConverted={(tenancy) => setConvertedTenancy(tenancy)}
          onClose={() => setMakingTenant(false)}
        />
      ) : null}

      {cancellingViewingId ? (
        <Sheet
          title="Cancel viewing"
          busy={cancelViewingMutation.isPending}
          onClose={() => setCancellingViewingId(null)}
          footer={
            <>
              <button
                type="button"
                className="nx-btn"
                disabled={cancelViewingMutation.isPending}
                onClick={() => setCancellingViewingId(null)}
              >
                Keep viewing
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                disabled={cancelViewingMutation.isPending}
                onClick={() =>
                  cancelViewingMutation.mutate({
                    id: cancellingViewingId,
                    reason: cancelViewingReason,
                  })
                }
              >
                {cancelViewingMutation.isPending ? 'Cancelling…' : 'Cancel viewing & text applicant'}
              </button>
            </>
          }
        >
          <div className="fm__grid sheet-grid">
            <p className="ad__muted fm__wide" style={{ margin: 0 }}>
              The applicant will receive an SMS letting them know the viewing was cancelled.
            </p>
            <label className="fld fm__wide">
              <span className="fld__label">Reason (optional, included in SMS)</span>
              <input
                className="au__input"
                maxLength={200}
                placeholder="e.g. Caretaker unavailable at that hour"
                value={cancelViewingReason}
                onChange={(e) => setCancelViewingReason(e.target.value)}
              />
            </label>
          </div>
        </Sheet>
      ) : null}

      {closingKind ? (
        <Sheet
          title={closingKind === 'REJECTED' ? 'Reject this applicant?' : 'Withdraw this applicant?'}
          busy={closeApplicantMutation.isPending}
          onClose={() => setClosingKind(null)}
          footer={
            <>
              <button
                type="button"
                className="nx-btn"
                disabled={closeApplicantMutation.isPending}
                onClick={() => setClosingKind(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                disabled={closeApplicantMutation.isPending}
                onClick={() =>
                  closeApplicantMutation.mutate({ kind: closingKind, reason: closeReason })
                }
              >
                {closeApplicantMutation.isPending
                  ? 'Saving…'
                  : closingKind === 'REJECTED'
                    ? 'Reject applicant'
                    : 'Mark withdrawn'}
              </button>
            </>
          }
        >
          <div className="fm__grid sheet-grid">
            <p className="ad__muted fm__wide" style={{ margin: 0 }}>
              Any booked viewing will be cancelled. No automatic SMS is sent when closing an
              applicant.
            </p>
            <label className="fld fm__wide">
              <span className="fld__label">Reason (optional, internal only)</span>
              <input
                className="au__input"
                maxLength={200}
                value={closeReason}
                onChange={(e) => setCloseReason(e.target.value)}
              />
            </label>
          </div>
        </Sheet>
      ) : null}
      {addingToWaitlist ? (
        <AddToWaitlistSheet
          defaults={{
            name: a.name,
            phone: a.phone,
            propertyId: a.property.id,
            minBedrooms: a.vacancy.bedrooms ?? null,
            maxRentMinor: a.vacancy.rentAmount,
            source: a.source,
          }}
          onClose={() => setAddingToWaitlist(false)}
        />
      ) : null}
    </div>
  );
}
