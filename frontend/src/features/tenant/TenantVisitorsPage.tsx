import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import type { TenantOf } from '../../lib/auth/types';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { PrivateFilePreview } from '../uploads/ui';
import { Field } from '../portfolio/ui';
import { passStateMeta, validateResidentPassForm, WEEKDAY_OPTIONS } from '../gate/rules';
import type { ResidentVisitorPass, ResidentWalkInItem } from '../gate/types';
import { isAtGateNow, walkInAnswerWording } from '../gate/walkInRules';
import { useScopedAccounts } from './tenantContext';

export function TenantVisitorsPage() {
  const sections = useScopedAccounts().filter((sec) =>
    sec.account.units?.some((u) => u.visitorPassesEnabled),
  );

  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Visitors</h1>
      {sections.length === 0 ? (
        <div className="ph">
          <EmptyState
            title="Visitor passes are not enabled"
            detail="Your property does not currently use gate visitor passes."
          />
        </div>
      ) : (
        sections.map((sec) => (
          <ResidentPassesSection
            key={sec.account.tenantId}
            account={sec.account}
            heading={sec.heading}
          />
        ))
      )}
    </div>
  );
}

function ResidentPassesSection({ account, heading }: { account: TenantOf; heading: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [creating, setCreating] = useState(false);

  const key = ['tenant-visitor-passes', account.tenantId] as const;
  const walkInKey = ['tenant-walk-ins', account.tenantId] as const;
  const list = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<PageEnvelope<ResidentVisitorPass>>(
        `/tenant/accounts/${encodeURIComponent(account.tenantId)}/visitor-passes`,
        { pageSize: 50 },
      ),
  });

  const walkInsQuery = useQuery({
    queryKey: walkInKey,
    refetchInterval: 10_000,
    queryFn: () =>
      api.get<PageEnvelope<ResidentWalkInItem>>(
        `/tenant/accounts/${encodeURIComponent(account.tenantId)}/walk-ins`,
        { pageSize: 20 },
      ),
  });

  const answerWalkIn = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approve' | 'reject' }) =>
      api.post(
        `/tenant/accounts/${encodeURIComponent(account.tenantId)}/walk-ins/${encodeURIComponent(id)}/${decision}`,
        {},
      ),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: walkInKey });
      toast.saved(
        vars.decision === 'approve'
          ? 'Approved — the guard has been notified.'
          : 'Turned away — the guard has been notified.',
      );
    },
    onError: (err) => {
      void qc.invalidateQueries({ queryKey: walkInKey });
      toast.failed(errorMessage(err));
    },
  });

  const cancel = useMutation({
    mutationFn: (passId: string) =>
      api.post(
        `/tenant/accounts/${encodeURIComponent(account.tenantId)}/visitor-passes/${encodeURIComponent(passId)}/cancel`,
        {},
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: key });
      toast.saved('Visitor pass cancelled.');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const resend = useMutation({
    mutationFn: (passId: string) =>
      api
        .post<DataEnvelope<ResidentVisitorPass>>(
          `/tenant/accounts/${encodeURIComponent(account.tenantId)}/visitor-passes/${encodeURIComponent(passId)}/resend`,
          {},
        )
        .then((r) => r.data),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: key });
      toast.saved(res.smsSent ? 'SMS resent to your visitor.' : 'Could not send SMS; copy the code instead.');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const copyText = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.saved(`${label} copied.`);
    } catch {
      toast.failed(`Copy failed: ${value}`);
    }
  };

  const rows = list.data?.data ?? [];
  const walkInsToday = todayInNairobi();
  const walkIns = (walkInsQuery.data?.data ?? []).filter((w) => isAtGateNow(w, walkInsToday));

  return (
    <section className="tps__section" aria-label={heading ? account.organization.name : undefined}>
      {walkInsQuery.isError ? (
        <p className="ad__error" role="alert" style={{ marginTop: 0 }}>
          Couldn’t check for visitors waiting at the gate. {errorMessage(walkInsQuery.error)}
        </p>
      ) : null}
      {walkIns.length > 0 ? (
        <div style={{ marginBottom: '1rem', display: 'grid', gap: '0.6rem' }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>At the gate now</h3>
          {walkIns.map((w) => {
            const wording = walkInAnswerWording({
              status: w.status,
              closed: w.closed,
              statusLabel: w.statusLabel,
            });
            return (
              <div
                key={w.id}
                className="ag__card"
                style={{ padding: '0.85rem', display: 'grid', gap: '0.45rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{w.visitorName}</strong>
                  <span className="ad__sub">{formatDateTime(w.askedAt)}</span>
                </div>
                <div className="ad__sub">
                  {w.property.name} · Unit {w.unit.number}
                  {w.plate ? ` · ${w.plate}` : ''}
                  {w.reason ? ` · ${w.reason}` : ''}
                </div>
                <div className="ad__sub" style={{ fontWeight: 600 }}>
                  {wording.message}
                </div>
                {wording.canAnswer && w.hasPhoto ? (
                  <PrivateFilePreview
                    path={`/tenant/accounts/${encodeURIComponent(account.tenantId)}/walk-ins/${encodeURIComponent(w.id)}/photo`}
                    alt={`Photo of ${w.visitorName}`}
                  />
                ) : null}
                {wording.canAnswer ? (
                  <div className="bl__headbtns">
                    <button
                      type="button"
                      className="nx-btn nx-btn--primary nx-btn--sm"
                      disabled={answerWalkIn.isPending}
                      onClick={() => answerWalkIn.mutate({ id: w.id, decision: 'approve' })}
                    >
                      Let in
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={answerWalkIn.isPending}
                      onClick={() => answerWalkIn.mutate({ id: w.id, decision: 'reject' })}
                    >
                      Turn away
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="tp__cardhead">
        {heading ? <h2 className="ad__h2">{account.organization.name}</h2> : <span />}
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => setCreating(true)}>
          Invite visitor
        </button>
      </div>

      {list.isPending ? <CardSkeleton count={2} /> : null}
      {list.isError ? (
        <p className="ad__error" role="alert">
          {errorMessage(list.error)}
        </p>
      ) : null}

      {!list.isPending && !list.isError && rows.length === 0 ? (
        <div className="ph">
          <EmptyState
            title="No visitor passes yet"
            detail="Create a pass to send your visitor a 6-digit gate code and QR pass by SMS."
          />
        </div>
      ) : null}

      {rows.length > 0 ? (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          {rows.map((p) => {
            const meta = passStateMeta(p.state);
            return (
              <div key={p.id} className="ag__card" style={{ padding: '0.9rem', display: 'grid', gap: '0.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <strong>{p.visitorName}</strong>
                    <div className="ad__sub">
                      {p.property.name} · Unit {p.unit.number} · {p.visitorPhone}
                    </div>
                  </div>
                  <span className={meta.badgeClass}>{meta.label}</span>
                </div>

                <div className="ad__sub">
                  {p.kind === 'REPEATING' && p.repeat
                    ? `${p.repeat.label} · until ${formatDay(p.validTo)} · ${p.entriesUsedToday ?? 0} of ${p.maxEntries} today`
                    : `${
                        p.validFrom === p.validTo
                          ? formatDay(p.validFrom)
                          : `${formatDay(p.validFrom)} – ${formatDay(p.validTo)}`
                      } · Entries ${p.entriesUsed} / ${p.maxEntries}`}{' '}
                  · Code <strong className="code">{p.code}</strong>
                </div>

                <div className="bl__headbtns">
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => void copyText('Gate code', p.code)}
                  >
                    Copy code
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => void copyText('Pass link', p.passUrl)}
                  >
                    Copy link
                  </button>
                  {p.canResend ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={resend.isPending}
                      onClick={() => resend.mutate(p.id)}
                    >
                      Resend SMS
                    </button>
                  ) : null}
                  {p.canCancel ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={cancel.isPending}
                      onClick={() => cancel.mutate(p.id)}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {creating ? (
        <CreateVisitorPassSheet
          account={account}
          onClose={() => setCreating(false)}
          onCreated={() => void qc.invalidateQueries({ queryKey: key })}
        />
      ) : null}
    </section>
  );
}

function CreateVisitorPassSheet({
  account,
  onClose,
  onCreated,
}: {
  account: TenantOf;
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  const today = todayInNairobi();
  const eligibleUnits = (account.units ?? []).filter((u) => u.visitorPassesEnabled && u.unitId);

  const [unitId, setUnitId] = useState(eligibleUnits.length === 1 ? (eligibleUnits[0]!.unitId ?? '') : '');
  const [visitorName, setVisitorName] = useState('');
  const [visitorPhone, setVisitorPhone] = useState('');
  const [validFrom, setValidFrom] = useState(today);
  const [validTo, setValidTo] = useState(today);
  const [maxEntries, setMaxEntries] = useState('1');
  const [isRepeating, setIsRepeating] = useState(false);
  const [repeatDays, setRepeatDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [repeatFrom, setRepeatFrom] = useState('07:00');
  const [repeatTo, setRepeatTo] = useState('18:00');
  const [endAtMidnight, setEndAtMidnight] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const toggleDay = (day: number) => {
    setRepeatDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  };

  const repeatPayload = isRepeating
    ? { days: repeatDays, from: repeatFrom, to: endAtMidnight ? '24:00' : repeatTo }
    : undefined;

  const create = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<ResidentVisitorPass>>(
          `/tenant/accounts/${encodeURIComponent(account.tenantId)}/visitor-passes`,
          {
            ...(unitId ? { unitId } : {}),
            visitorName: visitorName.trim(),
            visitorPhone: visitorPhone.trim(),
            validFrom,
            validTo,
            maxEntries: Number(maxEntries),
            ...(repeatPayload ? { repeat: repeatPayload } : {}),
          },
        )
        .then((r) => r.data),
    onSuccess: (res) => {
      onCreated();
      toast.saved(
        res.smsSent
          ? `Pass created (code ${res.code}) and texted to ${res.visitorName}.`
          : `Pass created (code ${res.code}). SMS could not be sent — share the code or link.`,
      );
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const check = validateResidentPassForm(
      {
        visitorName,
        visitorPhone,
        validFrom,
        validTo,
        maxEntries: Number(maxEntries),
        unitId,
        requiresUnitSelection: eligibleUnits.length > 1,
        repeat: repeatPayload ?? null,
      },
      today,
    );
    if (!check.ok) {
      setFormError(check.error);
      return;
    }
    setFormError(null);
    create.mutate();
  };

  return (
    <Sheet title="Invite a visitor" onClose={onClose}>
      <form className="sheet-form" onSubmit={submit}>
        <div className="fm__grid">
          {eligibleUnits.length > 1 ? (
            <Field id="vp-unit" label="Unit" wide>
              <select
                id="vp-unit"
                value={unitId}
                onChange={(e) => setUnitId(e.target.value)}
                required
              >
                <option value="">Select unit…</option>
                {eligibleUnits.map((u) => (
                  <option key={u.unitId} value={u.unitId}>
                    {u.propertyName} · Unit {u.unitNumber}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <Field id="vp-name" label="Visitor name" wide>
            <input
              id="vp-name"
              className="nx-input"
              type="text"
              placeholder="e.g. Peter Mwangi"
              value={visitorName}
              onChange={(e) => setVisitorName(e.target.value)}
              required
            />
          </Field>

          <Field id="vp-phone" label="Visitor phone" wide>
            <input
              id="vp-phone"
              className="nx-input"
              type="tel"
              placeholder="0712 345 678"
              value={visitorPhone}
              onChange={(e) => setVisitorPhone(e.target.value)}
              required
            />
          </Field>

          <p className="ad__sub fm__wide">
            Your visitor&apos;s name and phone are shared with the gate and the estate office.
          </p>

          <Field id="vp-from" label="Valid from">
            <input
              id="vp-from"
              className="nx-input"
              type="date"
              value={validFrom}
              onChange={(e) => {
                setValidFrom(e.target.value);
                if (e.target.value > validTo) setValidTo(e.target.value);
              }}
              required
            />
          </Field>

          <Field id="vp-to" label={isRepeating ? 'End date (up to 90 days)' : 'Valid to'}>
            <input
              id="vp-to"
              className="nx-input"
              type="date"
              value={validTo}
              onChange={(e) => setValidTo(e.target.value)}
              required
            />
          </Field>

          <Field
            id="vp-entries"
            label={isRepeating ? 'Entries per day (1–10)' : 'Allowed entries (1–10)'}
          >
            <input
              id="vp-entries"
              className="nx-input num"
              type="number"
              min={1}
              max={10}
              value={maxEntries}
              onChange={(e) => setMaxEntries(e.target.value)}
              required
            />
          </Field>

          <div className="fld fm__wide">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isRepeating}
                onChange={(e) => setIsRepeating(e.target.checked)}
              />
              <span>Repeats on certain days</span>
            </label>
          </div>

          {isRepeating ? (
            <>
              <div className="fld fm__wide">
                <span className="fld__label">Days of the week</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.25rem' }}>
                  {WEEKDAY_OPTIONS.map((opt) => {
                    const active = repeatDays.includes(opt.day);
                    return (
                      <button
                        key={opt.day}
                        type="button"
                        className={`nx-btn nx-btn--sm ${active ? 'nx-btn--primary' : ''}`}
                        aria-pressed={active}
                        onClick={() => toggleDay(opt.day)}
                      >
                        {opt.short}
                      </button>
                    );
                  })}
                </div>
              </div>

              <Field id="vp-rep-from" label="From time">
                <input
                  id="vp-rep-from"
                  className="nx-input"
                  type="time"
                  value={repeatFrom}
                  onChange={(e) => setRepeatFrom(e.target.value)}
                  required
                />
              </Field>

              <Field id="vp-rep-to" label="To time">
                <input
                  id="vp-rep-to"
                  className="nx-input"
                  type="time"
                  value={repeatTo}
                  disabled={endAtMidnight}
                  onChange={(e) => setRepeatTo(e.target.value)}
                  required={!endAtMidnight}
                />
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    marginTop: '0.35rem',
                    fontSize: '0.85rem',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={endAtMidnight}
                    onChange={(e) => setEndAtMidnight(e.target.checked)}
                  />
                  <span>Midnight (24:00)</span>
                </label>
              </Field>
            </>
          ) : null}
        </div>

        {formError ? (
          <p className="ad__error" role="alert">
            {formError}
          </p>
        ) : null}
        {create.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(create.error)}
          </p>
        ) : null}

        <div className="nx-sheet__actions">
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={create.isPending}>
            {create.isPending ? 'Creating…' : 'Create & send SMS'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
