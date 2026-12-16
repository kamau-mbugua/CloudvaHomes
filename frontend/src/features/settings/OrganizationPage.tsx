import { useState } from 'react';
import type { FormEvent, InputHTMLAttributes } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { updateSessionDetails } from '../../lib/auth/session';
import type { Organization, SessionPayload } from '../../lib/auth/types';
import { useCan, useSession } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { CardSkeleton } from '../../components/Loading';
import { checkDueDays, checkNoticeDays } from '../billing/rules';
import { type OrgSettingsTab, orgSettingsTabs } from '../payments/audience';
import { keys, settingsErrorMessage } from './api';
import { ApiKeysSection } from './ApiKeysSection';
import { isActiveOrgOwner } from './apiKeysRules';
import { ApprovalsSection } from './ApprovalsSection';
import {
  LEASE_E_SIGN_HINT,
  LEASE_E_SIGN_PAUSE_WARNING,
  readLeaseSettings,
  validateLeaseSettingsForm,
} from './leaseSettingsRules';
import { LeaseTemplatesSection } from './LeaseTemplatesSection';
import { PartnerOffersSection } from './PartnerOffersSection';
import { WebhooksSection } from './WebhooksSection';
import { checkReminders, describeReminders, overdueDaysText, readReminders } from './reminders';
import { LateFeesPanel } from './LateFeesPanel';
import {
  DEFAULT_GATE_SETTINGS,
  DEFAULT_PAUSED_PASSES_MESSAGE,
  LOG_RETENTION_OPTIONS,
  parseRetentionSelectValue,
  retentionShortenWarning,
  retentionToSelectValue,
  validateGateSettingsForm,
  VISITOR_PHOTO_DAY_OPTIONS,
} from '../gate/gateSettingsRules';
import type { GateSettings } from '../gate/types';

/**
 * Settings → Organisation: the active organisation's name and contacts, plus — for landlords
 * and agencies — billing defaults (how many days after issue an invoice falls due), SMS rent
 * reminders and late fees. Hosts see only the details. Payment methods live in Money → Payment
 * channels. Everyone with `settings:view` sees this page; `settings:update` can edit.
 */

type Field =
  | 'name'
  | 'phone'
  | 'email'
  | 'kraPin'
  | 'invoiceDueDays'
  | 'noticeDays'
  | 'invoiceInstructions'
  | 'receiptInstructions'
  | 'daysBefore'
  | 'overdueDays';

const KIND_LABEL: Record<string, string> = {
  LANDLORD: 'Landlord — manages its own properties',
  AGENCY: 'Agency — manages properties for landlords',
  HOST: 'Host — short stays with its own booking site',
};

export function OrganizationPage() {
  const [params] = useSearchParams();
  const query = useQuery({
    queryKey: keys.organization,
    queryFn: () => api.get<DataEnvelope<Organization>>('/organization').then((r) => r.data),
  });

  // Payment methods used to be a tab here; they live in Money → Payment channels now.
  if (params.get('tab') === 'payments') return <Navigate to="/app/payment-channels" replace />;

  if (query.isPending) return <CardSkeleton count={3} />;
  if (query.isError) return <p className="ad__error" role="alert">{settingsErrorMessage(query.error)}</p>;

  // Keyed by id so switching organisation starts the form afresh.
  return <OrganizationForm key={query.data.id} org={query.data} />;
}

function OrganizationForm({ org }: { org: Organization }) {
  const session = useSession();
  const isOwner = isActiveOrgOwner(session);
  const queryClient = useQueryClient();
  const toast = useToast();
  const canEdit = useCan('settings:update');
  const canSeeChannels = useCan('channels:view');
  const [params, setParams] = useSearchParams();
  const tabs = orgSettingsTabs(org.kind);
  const rawTab = params.get('tab');
  const tab: OrgSettingsTab = tabs.find((t) => t.key === rawTab)?.key ?? 'details';

  const setTab = (next: OrgSettingsTab) => {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === 'details') p.delete('tab');
        else p.set('tab', next);
        return p;
      },
      { replace: true },
    );
  };

  const savedReminders = readReminders(org.reminders);
  const initial: Record<Field, string> = {
    name: org.name,
    phone: org.phone ?? '',
    email: org.email ?? '',
    kraPin: org.kraPin ?? '',
    invoiceDueDays: String(org.invoiceDueDays ?? 7),
    noticeDays: String(org.noticeDays ?? 30),
    invoiceInstructions: org.invoiceInstructions ?? '',
    receiptInstructions: org.receiptInstructions ?? '',
    daysBefore: String(savedReminders.daysBefore),
    overdueDays: overdueDaysText(savedReminders.overdueDays),
  };
  const [values, setValues] = useState(initial);
  const [remindersOn, setRemindersOn] = useState(savedReminders.enabled);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});

  const dirty =
    remindersOn !== savedReminders.enabled ||
    (Object.keys(initial) as Field[]).some((k) => values[k] !== initial[k]);
  const checkedReminders = checkReminders({ enabled: remindersOn, daysBefore: values.daysBefore, overdueDays: values.overdueDays });

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch<DataEnvelope<Organization>>('/organization', body),
    onSuccess: async () => {
      setErrors({});
      toast.saved('Organisation details saved.');
      await queryClient.invalidateQueries({ queryKey: keys.organization });
      // The sidebar shows the organisation's name from the session.
      try {
        const me = await api.get<DataEnvelope<SessionPayload>>('/me');
        updateSessionDetails(me.data);
      } catch {
        // The name catches up on the next refresh.
      }
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'VALIDATION_FAILED') {
        // Reminder fields come back as `reminders.daysBefore` / `reminders.overdueDays[2]`.
        const found: Partial<Record<Field, string>> = {};
        for (const [field, message] of Object.entries(error.fieldErrors)) {
          const key = field.replace(/^reminders\./, '').replace(/\[\d+\]$/, '') as Field;
          if (!(key in found)) found[key] = message;
        }
        setErrors(found);
        if (found.name || found.phone || found.email || found.kraPin) setTab('details');
        else if (found.invoiceDueDays || found.invoiceInstructions || found.receiptInstructions) setTab('billing');
        else if (found.daysBefore || found.overdueDays) setTab('reminders');
      }
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: Partial<Record<Field, string>> = {};
    if (!values.name.trim()) found.name = 'The organisation needs a name.';
    const dueDays = checkDueDays(values.invoiceDueDays);
    if (!dueDays.ok) found.invoiceDueDays = dueDays.error;
    const notice = checkNoticeDays(values.noticeDays);
    if (!notice.ok) found.noticeDays = notice.error;
    if (values.invoiceInstructions.trim().length > 1000) {
      found.invoiceInstructions = 'Keep invoice instructions to 1,000 characters.';
    }
    if (values.receiptInstructions.trim().length > 1000) {
      found.receiptInstructions = 'Keep receipt instructions to 1,000 characters.';
    }
    if (!checkedReminders.ok) Object.assign(found, checkedReminders.errors);
    setErrors(found);
    if (Object.keys(found).length > 0 || !dueDays.ok || !checkedReminders.ok) {
      if (found.name || found.phone || found.email || found.kraPin) setTab('details');
      else if (found.invoiceDueDays || found.noticeDays || found.invoiceInstructions || found.receiptInstructions) setTab('billing');
      else if (found.daysBefore || found.overdueDays) setTab('reminders');
      return;
    }

    const patchBody: Record<string, unknown> = {
      name: values.name.trim(),
      // Required on an organisation (docs/specs §5.5), so never sent as null.
      phone: values.phone.trim(),
      email: values.email.trim(),
      kraPin: values.kraPin.trim().toUpperCase() || null,
      invoiceDueDays: dueDays.days,
      ...(notice.ok ? { noticeDays: notice.days } : {}),
      // The whole object, every time (the contract's PATCH takes it whole).
      reminders: checkedReminders.reminders,
    };
    if (
      org.invoiceInstructions !== undefined ||
      values.invoiceInstructions !== initial.invoiceInstructions
    ) {
      patchBody.invoiceInstructions = values.invoiceInstructions.trim() || null;
    }
    if (
      org.receiptInstructions !== undefined ||
      values.receiptInstructions !== initial.receiptInstructions
    ) {
      patchBody.receiptInstructions = values.receiptInstructions.trim() || null;
    }
    save.mutate(patchBody);
  };

  const field = (name: Field, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className={`fld ${errors[name] ? 'is-bad' : ''}`}>
      <label htmlFor={`org-${name}`}>{label}</label>
      <input
        id={`org-${name}`}
        value={values[name]}
        onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
        disabled={!canEdit || save.isPending}
        aria-invalid={Boolean(errors[name])}
        {...props}
      />
      {errors[name] ? <span className="fld__err">{errors[name]}</span> : null}
    </div>
  );

  const showServerError = save.isError && !(save.error instanceof ApiError && save.error.code === 'VALIDATION_FAILED');

  return (
    <>
      <form className="fm fm--single pg-narrow" onSubmit={submit} noValidate>
        <div className="fm__main">
          {tabs.length > 1 ? (
          <div className="pf__tabsrow">
            <div className="pf__tabs" role="tablist" aria-label="Organisation settings sections">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  className="pf__tab"
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          ) : null}

          {tab === 'details' ? (
            <section className="fm__section">
              <h2>Organisation details</h2>
              <p>
                {org.kind === 'HOST'
                  ? 'Your organisation’s name and contacts on KodiHQ.'
                  : 'Shown on invoices, receipts and messages to tenants.'}
              </p>
              {canSeeChannels ? (
                <p className="ad__muted">
                  Paybills, tills, bank accounts and cash are set up in{' '}
                  <Link to="/app/payment-channels" className="ad__link">Money → Payment channels</Link>.
                </p>
              ) : null}

              <div className="fm__grid">
                <div className="fm__wide">{field('name', 'Name', { autoComplete: 'organization', required: true })}</div>
                {field('phone', 'Phone', { type: 'tel', inputMode: 'tel', autoComplete: 'tel', placeholder: '0712 345 678' })}
                {field('email', 'Email', { type: 'email', autoComplete: 'email', placeholder: 'office@example.com' })}
                {field('kraPin', 'KRA PIN', { placeholder: 'P051234567X', autoCapitalize: 'characters', spellCheck: false })}
                <div className="fld">
                  <label htmlFor="org-kind">Type</label>
                  <input id="org-kind" value={KIND_LABEL[org.kind] ?? org.kind} disabled readOnly />
                  <span className="hint">Set when KodiHQ created the organisation.</span>
                </div>
              </div>
            </section>
          ) : null}

          {tab === 'billing' ? (
            <section className="fm__section">
              <h2>Billing &amp; document instructions</h2>
              <p>
                Configure when new invoices fall due and the custom instructions or terms printed on
                your organisation’s invoice and payment receipt PDFs (alongside system-wide notices).
              </p>
              <div className="fm__grid">
                <div className="fld-days">
                  {field('invoiceDueDays', 'Invoice due after (days)', { inputMode: 'numeric', autoComplete: 'off', maxLength: 2 })}
                  <span className="hint">0 to 60. 0 means due on the day it is issued.</span>
                </div>
                <div className="fld-days">
                  {field('noticeDays', 'Notice to vacate (days)', { inputMode: 'numeric', autoComplete: 'off', maxLength: 3 })}
                  <span className="hint">Tenants who move out sooner pay rent until the notice period ends, unless you waive it.</span>
                </div>
                <div className={`fld fm__wide ${errors.invoiceInstructions ? 'is-bad' : ''}`}>
                  <label htmlFor="org-invoiceInstructions">Invoice instructions (optional)</label>
                  <textarea
                    id="org-invoiceInstructions"
                    rows={3}
                    maxLength={1000}
                    value={values.invoiceInstructions}
                    onChange={(e) => setValues((v) => ({ ...v, invoiceInstructions: e.target.value }))}
                    disabled={!canEdit || save.isPending}
                    placeholder="e.g. Quote your tenant account code as the payment reference. Late payments after the 5th attract a 5% penalty."
                  />
                  {errors.invoiceInstructions ? (
                    <span className="fld__err">{errors.invoiceInstructions}</span>
                  ) : (
                    <span className="hint">
                      Printed in the Instructions &amp; Terms section of every tenant invoice PDF.
                    </span>
                  )}
                </div>
                <div className={`fld fm__wide ${errors.receiptInstructions ? 'is-bad' : ''}`}>
                  <label htmlFor="org-receiptInstructions">Receipt instructions (optional)</label>
                  <textarea
                    id="org-receiptInstructions"
                    rows={3}
                    maxLength={1000}
                    value={values.receiptInstructions}
                    onChange={(e) => setValues((v) => ({ ...v, receiptInstructions: e.target.value }))}
                    disabled={!canEdit || save.isPending}
                    placeholder="e.g. Thank you for your payment. Please retain this receipt for your records and contact management within 48 hours for any queries."
                  />
                  {errors.receiptInstructions ? (
                    <span className="fld__err">{errors.receiptInstructions}</span>
                  ) : (
                    <span className="hint">
                      Printed in the Instructions &amp; Terms section of every payment receipt PDF.
                    </span>
                  )}
                </div>
              </div>
            </section>
          ) : null}

          {tab === 'reminders' ? (
            <section className="fm__section">
              <h2>Rent reminders</h2>
              <p>An SMS and detailed email (with their account statement PDF attached) to tenants who owe, before rent is due and when it is overdue. Each SMS costs a message credit; tenants who asked not to get reminders are skipped (untick it on their page).</p>
              <label className="tm__toggle">
                <input type="checkbox" checked={remindersOn} disabled={!canEdit || save.isPending} onChange={(e) => setRemindersOn(e.target.checked)} />
                <span>
                  <strong>Send automatic reminders</strong>
                  <span className="ad__muted">{checkedReminders.ok ? describeReminders(checkedReminders.reminders) : 'Fix the days below.'}</span>
                </span>
              </label>
              <div className="fm__grid">
                <div className="fld-days">
                  {field('daysBefore', 'Days before the due date', { inputMode: 'numeric', autoComplete: 'off', maxLength: 2 })}
                  <span className="hint">0 to 14. 0 means no reminder before the due date.</span>
                </div>
                <div>
                  {field('overdueDays', 'Days after the due date', { inputMode: 'numeric', autoComplete: 'off', placeholder: '3, 10' })}
                  <span className="hint">Up to five, separated by commas, each 1 to 90. Blank means no overdue reminders.</span>
                </div>
              </div>
              <p className="hint">Sent at 9:00, at most one message per tenant a day, adding up everything due or overdue. e.g. “Hi Tom, KES 20,500.00 is due on 5 Nov 2026. Pay to paybill 522522, account T00001.”</p>
            </section>
          ) : null}

          {tab === 'late-fees' ? <LateFeesPanel org={org} canEdit={canEdit} /> : null}

          {showServerError ? <p className="ad__error" role="alert">{settingsErrorMessage(save.error)}</p> : null}

          {tab !== 'late-fees' ? (
            canEdit ? (
              <div className="pg-actions">
                <button type="button" className="nx-btn" disabled={!dirty || save.isPending}
                  onClick={() => { setValues(initial); setRemindersOn(savedReminders.enabled); setErrors({}); save.reset(); }}>
                  Discard changes
                </button>
                <button type="submit" className="nx-btn nx-btn--primary" disabled={!dirty || save.isPending}>
                  {save.isPending ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            ) : (
              <p className="ad__muted">Your role can view these details but not change them.</p>
            )
          ) : null}
        </div>
      </form>
      {tab === 'details' ? (
        <div className="fm fm--single pg-narrow">
          <div className="fm__main">
            <ApprovalsSection org={org} canEdit={canEdit} />
            <ResponseTargetsSection org={org} canEdit={canEdit} />
            {org.kind !== 'HOST' ? <WithholdingTaxSection org={org} canEdit={canEdit} /> : null}
            {org.kind !== 'HOST' ? <LeaseSettingsSection org={org} canEdit={canEdit} /> : null}
            {org.kind !== 'HOST' ? <LeaseTemplatesSection canEdit={canEdit} /> : null}
            {org.kind !== 'HOST' ? <GateSettingsSection org={org} canEdit={canEdit} /> : null}
            {org.kind !== 'HOST' ? <PartnerOffersSection isOwner={isOwner} orgKind={org.kind} /> : null}
            <StaffTwoFactorSection org={org} canEdit={canEdit} />
            <ApiKeysSection isOwner={isOwner} />
            <WebhooksSection isOwner={isOwner} />
          </div>
        </div>
      ) : null}
    </>
  );
}

const TWO_FACTOR_OPTIONS: { value: NonNullable<Organization['staffTwoFactor']>; label: string; hint: string }[] = [
  { value: 'OFF', label: 'Off', hint: 'A password is enough.' },
  {
    value: 'MONEY_ROLES',
    label: 'Staff who handle money',
    hint: 'Owners and anyone who can refund payments, change payment channels or pay out remittances.',
  },
  { value: 'ALL_STAFF', label: 'All staff', hint: 'Everyone on your team.' },
];

/**
 * Phase 26: who must enter a one-time code (SMS, or email without a phone) after signing in
 * with a password. Saved on its own, and changing it asks you to confirm with a code.
 */
function StaffTwoFactorSection({ org, canEdit }: { org: Organization; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const current = org.staffTwoFactor ?? 'OFF';
  const save = useMutation({
    mutationFn: (value: string) => api.patch<DataEnvelope<Organization>>('/organization', { staffTwoFactor: value }),
    onSuccess: async () => {
      toast.saved('Two-step sign-in updated.');
      await queryClient.invalidateQueries({ queryKey: keys.organization });
    },
    onError: (error) => toast.failed(settingsErrorMessage(error)),
  });
  return (
    <section className="fm__section" aria-label="Two-step sign-in">
      <h2>Two-step sign-in</h2>
      <p>
        After a password, ask for a one-time code sent to their phone (or email). Signing in with a code alone already
        proves it’s them.
      </p>
      <fieldset className="tf__options" disabled={!canEdit || save.isPending}>
        <legend className="nx-sr">Who needs a code</legend>
        {TWO_FACTOR_OPTIONS.map((o) => (
          <label key={o.value} className={`tf__option${current === o.value ? ' is-on' : ''}`}>
            <input type="radio" name="staff-2fa" value={o.value} checked={current === o.value}
              onChange={() => save.mutate(o.value)} />
            <span>
              <strong>{o.label}</strong>
              <span className="tf__hint">{o.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {!canEdit ? <p className="ad__muted">Your role can see this setting but not change it.</p> : null}
    </section>
  );
}

/**
 * Phase 18, slice 4: withholding tax on vendor bills (off by default).
 * Changing enabled or rate asks for a step-up code.
 */
function WithholdingTaxSection({ org, canEdit }: { org: Organization; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const saved = org.withholdingTax ?? { enabled: false, rateBps: 300 };
  const [enabled, setEnabled] = useState(saved.enabled);
  const [rateText, setRateText] = useState(String(saved.rateBps / 100));
  const [rateError, setRateError] = useState<string | null>(null);

  const parsedRateBps = Math.round(Number(rateText) * 100);
  const rateValid =
    rateText.trim() !== '' &&
    Number.isFinite(parsedRateBps) &&
    parsedRateBps >= 1 &&
    parsedRateBps <= 3000;
  const dirty = enabled !== saved.enabled || (rateValid && parsedRateBps !== saved.rateBps);

  const save = useMutation({
    mutationFn: (body: { enabled: boolean; rateBps: number }) =>
      api.patch<DataEnvelope<Organization>>('/organization', { withholdingTax: body }),
    onSuccess: async () => {
      setRateError(null);
      toast.saved('Withholding tax settings updated.');
      await queryClient.invalidateQueries({ queryKey: keys.organization });
    },
    onError: (error) => toast.failed(settingsErrorMessage(error)),
  });

  const submit = () => {
    if (!rateValid) {
      setRateError('Enter a rate between 0.01% and 30%.');
      return;
    }
    setRateError(null);
    save.mutate({ enabled, rateBps: parsedRateBps });
  };

  return (
    <section className="fm__section" aria-label="Withholding tax">
      <h2>Withholding tax</h2>
      <p>
        Ask your accountant whether withholding tax applies to your vendors and at what rate.
        KodiHQ works out the amounts and lists them for you; it doesn’t file or pay anything to KRA.
      </p>
      <label className="tm__toggle">
        <input
          type="checkbox"
          checked={enabled}
          disabled={!canEdit || save.isPending}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span>
          <strong>Calculate withholding tax on new vendor bills</strong>
          <span className="ad__muted">Off by default. Existing bills are not changed.</span>
        </span>
      </label>
      <div className="fm__grid" style={{ marginTop: '0.75rem' }}>
        <div className={`fld ${rateError ? 'is-bad' : ''}`}>
          <label htmlFor="wht-rate">Withholding rate (%)</label>
          <input
            id="wht-rate"
            inputMode="decimal"
            value={rateText}
            disabled={!canEdit || save.isPending}
            aria-invalid={Boolean(rateError)}
            onChange={(e) => {
              setRateText(e.target.value);
              setRateError(null);
            }}
          />
          {rateError ? (
            <span className="fld__err" role="alert">{rateError}</span>
          ) : (
            <span className="hint">Between 0.01% and 30% (e.g. 3 or 5).</span>
          )}
        </div>
      </div>
      {canEdit && dirty ? (
        <div className="pg-actions" style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={save.isPending}
            onClick={() => {
              setEnabled(saved.enabled);
              setRateText(String(saved.rateBps / 100));
              setRateError(null);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={save.isPending}
            onClick={submit}
          >
            {save.isPending ? 'Saving…' : 'Save withholding tax'}
          </button>
        </div>
      ) : null}
      {!canEdit ? <p className="ad__muted">Your role can see this setting but not change it.</p> : null}
    </section>
  );
}

const DEFAULT_RESPONSE_HOURS = { URGENT: 24, HIGH: 72, MEDIUM: 168, LOW: 336 };

/** Phase 18, slice 5: maintenance response target hours per priority & tenant visibility. */
function ResponseTargetsSection({ org, canEdit }: { org: Organization; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const saved = org.responseTargets ?? {
    hours: DEFAULT_RESPONSE_HOURS,
    showToTenants: false,
  };
  const [urgent, setUrgent] = useState(String(saved.hours.URGENT));
  const [high, setHigh] = useState(String(saved.hours.HIGH));
  const [medium, setMedium] = useState(String(saved.hours.MEDIUM));
  const [low, setLow] = useState(String(saved.hours.LOW));
  const [showToTenants, setShowToTenants] = useState(saved.showToTenants);
  const [err, setErr] = useState<string | null>(null);

  const parseHours = () => {
    const vals = {
      URGENT: Number(urgent.trim()),
      HIGH: Number(high.trim()),
      MEDIUM: Number(medium.trim()),
      LOW: Number(low.trim()),
    };
    for (const [k, v] of Object.entries(vals)) {
      if (!Number.isInteger(v) || v < 1 || v > 2160) {
        return { ok: false as const, error: `${k} hours must be a whole number between 1 and 2160.` };
      }
    }
    if (vals.HIGH < vals.URGENT || vals.MEDIUM < vals.HIGH || vals.LOW < vals.MEDIUM) {
      return {
        ok: false as const,
        error: 'Hours must not decrease from Urgent to Low (Urgent ≤ High ≤ Medium ≤ Low).',
      };
    }
    return { ok: true as const, hours: vals };
  };

  const dirty =
    urgent.trim() !== String(saved.hours.URGENT)
    || high.trim() !== String(saved.hours.HIGH)
    || medium.trim() !== String(saved.hours.MEDIUM)
    || low.trim() !== String(saved.hours.LOW)
    || showToTenants !== saved.showToTenants;

  const save = useMutation({
    mutationFn: (body: {
      hours: { URGENT: number; HIGH: number; MEDIUM: number; LOW: number };
      showToTenants: boolean;
    }) => api.patch<DataEnvelope<Organization>>('/organization', { responseTargets: body }),
    onSuccess: async () => {
      setErr(null);
      toast.saved('Maintenance response targets updated.');
      await queryClient.invalidateQueries({ queryKey: keys.organization });
    },
    onError: (error) => toast.failed(settingsErrorMessage(error)),
  });

  const submit = () => {
    const parsed = parseHours();
    if (!parsed.ok) {
      setErr(parsed.error);
      return;
    }
    setErr(null);
    save.mutate({ hours: parsed.hours, showToTenants });
  };

  return (
    <section className="fm__section" aria-label="Maintenance response targets">
      <h2>Maintenance response targets</h2>
      <p>
        Set how many hours each priority should be resolved in before it is marked late.
      </p>
      <div className="fm__grid">
        <div className="fld">
          <label htmlFor="sla-urgent">Urgent (hours)</label>
          <input
            id="sla-urgent"
            inputMode="numeric"
            value={urgent}
            disabled={!canEdit || save.isPending}
            onChange={(e) => { setUrgent(e.target.value); setErr(null); }}
          />
        </div>
        <div className="fld">
          <label htmlFor="sla-high">High (hours)</label>
          <input
            id="sla-high"
            inputMode="numeric"
            value={high}
            disabled={!canEdit || save.isPending}
            onChange={(e) => { setHigh(e.target.value); setErr(null); }}
          />
        </div>
        <div className="fld">
          <label htmlFor="sla-medium">Medium (hours)</label>
          <input
            id="sla-medium"
            inputMode="numeric"
            value={medium}
            disabled={!canEdit || save.isPending}
            onChange={(e) => { setMedium(e.target.value); setErr(null); }}
          />
        </div>
        <div className="fld">
          <label htmlFor="sla-low">Low (hours)</label>
          <input
            id="sla-low"
            inputMode="numeric"
            value={low}
            disabled={!canEdit || save.isPending}
            onChange={(e) => { setLow(e.target.value); setErr(null); }}
          />
        </div>
      </div>
      <label className="tm__toggle" style={{ marginTop: '0.75rem' }}>
        <input
          type="checkbox"
          checked={showToTenants}
          disabled={!canEdit || save.isPending}
          onChange={(e) => setShowToTenants(e.target.checked)}
        />
        <span>
          <strong>Show target date to tenants</strong>
          <span className="ad__muted">
            Off by default. Shown in the tenant portal as “We aim to fix this by …”, not a guarantee.
          </span>
        </span>
      </label>
      {err ? <p className="ad__error" role="alert" style={{ marginTop: '0.5rem' }}>{err}</p> : null}
      {canEdit && dirty ? (
        <div className="pg-actions" style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={save.isPending}
            onClick={() => {
              setUrgent(String(saved.hours.URGENT));
              setHigh(String(saved.hours.HIGH));
              setMedium(String(saved.hours.MEDIUM));
              setLow(String(saved.hours.LOW));
              setShowToTenants(saved.showToTenants);
              setErr(null);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={save.isPending}
            onClick={submit}
          >
            {save.isPending ? 'Saving…' : 'Save response targets'}
          </button>
        </div>
      ) : null}
      {!canEdit ? <p className="ad__muted">Your role can see this setting but not change it.</p> : null}
    </section>
  );
}

/** Phase 17, slice 2: electronic lease signing toggle. */
function LeaseSettingsSection({ org, canEdit }: { org: Organization; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const saved = readLeaseSettings(org.leases);
  const [eSignEnabled, setESignEnabled] = useState(saved.eSignEnabled);
  const [err, setErr] = useState<string | null>(null);

  const dirty = eSignEnabled !== saved.eSignEnabled;

  const save = useMutation({
    mutationFn: (body: { eSignEnabled: boolean }) =>
      api.patch<DataEnvelope<Organization>>('/organization', { leases: body }),
    onSuccess: async () => {
      setErr(null);
      toast.saved('Lease settings updated.');
      await queryClient.invalidateQueries({ queryKey: keys.organization });
    },
    onError: (error) => toast.failed(settingsErrorMessage(error)),
  });

  const submit = () => {
    const check = validateLeaseSettingsForm({ eSignEnabled });
    if (!check.ok) {
      setErr(check.error);
      return;
    }
    setErr(null);
    save.mutate(check.value);
  };

  return (
    <section className="fm__section" aria-label="Leases settings">
      <h2>Leases</h2>
      <label className="fld__check">
        <input
          type="checkbox"
          checked={eSignEnabled}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setESignEnabled(e.target.checked);
            setErr(null);
          }}
        />
        <span>Let tenants sign leases electronically</span>
      </label>
      <p className="ad__sub" style={{ margin: '0.25rem 0 0' }}>
        {LEASE_E_SIGN_HINT}
      </p>
      {saved.eSignEnabled && !eSignEnabled ? (
        <p className="ad__sub" role="status" style={{ margin: '0.4rem 0 0', fontWeight: 500 }}>
          {LEASE_E_SIGN_PAUSE_WARNING}
        </p>
      ) : null}
      {err ? (
        <p className="ad__error" role="alert">
          {err}
        </p>
      ) : null}
      {canEdit && dirty ? (
        <div className="bl__headbtns" style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={save.isPending}
            onClick={() => {
              setESignEnabled(saved.eSignEnabled);
              setErr(null);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={save.isPending}
            onClick={submit}
          >
            {save.isPending ? 'Saving…' : 'Save lease settings'}
          </button>
        </div>
      ) : null}
      {!canEdit ? (
        <p className="ad__muted" style={{ marginTop: '0.5rem' }}>
          Your role can see this setting but not change it.
        </p>
      ) : null}
    </section>
  );
}

/** Phase 27, slice 5: gate walk-in guard wait, export reason requirement, and privacy policy URL. */
function GateSettingsSection({ org, canEdit }: { org: Organization; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const saved = org.gate ?? DEFAULT_GATE_SETTINGS;
  const savedRetentionValue = retentionToSelectValue(saved.logRetentionMonths);

  const [waitMinutes, setWaitMinutes] = useState(String(saved.walkInGuardWaitMinutes));
  const [exportReasonRequired, setExportReasonRequired] = useState(saved.exportReasonRequired);
  const [privacyPolicyUrl, setPrivacyPolicyUrl] = useState(saved.privacyPolicyUrl ?? '');
  const [logRetention, setLogRetention] = useState(savedRetentionValue);
  const [arrearsPausesNewPasses, setArrearsPausesNewPasses] = useState(
    saved.arrearsPausesNewPasses,
  );
  const [pausedPassesMessage, setPausedPassesMessage] = useState(saved.pausedPassesMessage ?? '');
  const [visitorPhotos, setVisitorPhotos] = useState(saved.visitorPhotos);
  const [visitorPhotoDays, setVisitorPhotoDays] = useState(String(saved.visitorPhotoDays));
  const [err, setErr] = useState<string | null>(null);

  const parsedNextRetention = parseRetentionSelectValue(logRetention);
  const shortenWarning = parsedNextRetention.ok
    ? retentionShortenWarning(saved.logRetentionMonths, parsedNextRetention.months)
    : null;

  const dirty =
    waitMinutes.trim() !== String(saved.walkInGuardWaitMinutes)
    || exportReasonRequired !== saved.exportReasonRequired
    || privacyPolicyUrl.trim() !== (saved.privacyPolicyUrl ?? '')
    || logRetention !== savedRetentionValue
    || arrearsPausesNewPasses !== saved.arrearsPausesNewPasses
    || pausedPassesMessage.trim() !== (saved.pausedPassesMessage ?? '')
    || visitorPhotos !== saved.visitorPhotos
    || visitorPhotoDays !== String(saved.visitorPhotoDays);

  const save = useMutation({
    mutationFn: (body: GateSettings) =>
      api.patch<DataEnvelope<Organization>>('/organization', { gate: body }),
    onSuccess: async () => {
      setErr(null);
      toast.saved('Gate settings updated.');
      await queryClient.invalidateQueries({ queryKey: keys.organization });
    },
    onError: (error) => toast.failed(settingsErrorMessage(error)),
  });

  const submit = () => {
    const check = validateGateSettingsForm({
      walkInGuardWaitMinutes: waitMinutes,
      exportReasonRequired,
      privacyPolicyUrl,
      logRetentionMonths: logRetention,
      arrearsPausesNewPasses,
      pausedPassesMessage,
      visitorPhotos,
      visitorPhotoDays,
    });
    if (!check.ok) {
      setErr(check.error);
      return;
    }
    setErr(null);
    save.mutate(check.value);
  };

  return (
    <section className="fm__section" aria-label="Gate settings">
      <h2>Gate</h2>
      <p>
        Configure how long guards wait before deciding a walk-in, how long gate records are kept,
        whether CSV exports ask for a reason, and an optional privacy policy link shown on visitor
        passes.
      </p>
      <div className="fm__grid">
        <div className="fld">
          <label htmlFor="gate-wait-mins">Walk-in guard wait (minutes, 1–15)</label>
          <input
            id="gate-wait-mins"
            inputMode="numeric"
            value={waitMinutes}
            disabled={!canEdit || save.isPending}
            onChange={(e) => {
              setWaitMinutes(e.target.value);
              setErr(null);
            }}
          />
        </div>
        <div className="fld">
          <label htmlFor="gate-log-retention">Keep gate records for</label>
          <select
            id="gate-log-retention"
            value={logRetention}
            disabled={!canEdit || save.isPending}
            onChange={(e) => {
              setLogRetention(e.target.value);
              setErr(null);
            }}
          >
            {LOG_RETENTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div className="fld fm__wide">
          <label htmlFor="gate-privacy-url">Privacy policy URL (https://, optional)</label>
          <input
            id="gate-privacy-url"
            type="url"
            placeholder="https://example.co.ke/privacy"
            value={privacyPolicyUrl}
            disabled={!canEdit || save.isPending}
            onChange={(e) => {
              setPrivacyPolicyUrl(e.target.value);
              setErr(null);
            }}
          />
        </div>
      </div>
      {shortenWarning ? (
        <p className="ad__sub" role="status" style={{ marginTop: '0.5rem', color: '#b45309' }}>
          {shortenWarning}
        </p>
      ) : null}
      <label className="fld__check" style={{ marginTop: '0.5rem' }}>
        <input
          type="checkbox"
          checked={exportReasonRequired}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setExportReasonRequired(e.target.checked);
            setErr(null);
          }}
        />
        <span>Require a reason before downloading gate report CSVs</span>
      </label>
      <label className="fld__check" style={{ marginTop: '0.5rem' }}>
        <input
          type="checkbox"
          checked={arrearsPausesNewPasses}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setArrearsPausesNewPasses(e.target.checked);
            setErr(null);
          }}
        />
        <span>Pause new visitor passes for residents behind on payments</span>
      </label>
      <p className="ad__sub" style={{ margin: '0.25rem 0 0.5rem' }}>
        Uses each property&apos;s arrears threshold. Passes already made, walk-ins and passes the
        office makes are not affected.
      </p>
      <div className="fld fm__wide" style={{ marginTop: '0.5rem' }}>
        <label htmlFor="gate-paused-message">Message residents see</label>
        <input
          id="gate-paused-message"
          type="text"
          placeholder={DEFAULT_PAUSED_PASSES_MESSAGE}
          value={pausedPassesMessage}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setPausedPassesMessage(e.target.value);
            setErr(null);
          }}
        />
        <span className="ad__sub">Leave blank to use the default message (max 200 characters).</span>
      </div>
      <label className="fld__check" style={{ marginTop: '0.75rem' }}>
        <input
          type="checkbox"
          checked={visitorPhotos}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setVisitorPhotos(e.target.checked);
            setErr(null);
          }}
        />
        <span>Let guards take a photo of walk-in visitors</span>
      </label>
      <p className="ad__sub" style={{ margin: '0.25rem 0 0.5rem' }}>
        Optional for each visitor. Shown only to the resident deciding and to staff who can see the
        gate log.
      </p>
      <div className="fld" style={{ maxWidth: 240 }}>
        <label htmlFor="gate-visitor-photo-days">Delete photos after</label>
        <select
          id="gate-visitor-photo-days"
          value={visitorPhotoDays}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setVisitorPhotoDays(e.target.value);
            setErr(null);
          }}
        >
          {VISITOR_PHOTO_DAY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      {err ? (
        <p className="ad__error" role="alert">
          {err}
        </p>
      ) : null}
      {canEdit && dirty ? (
        <div className="bl__headbtns" style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={save.isPending}
            onClick={() => {
              setWaitMinutes(String(saved.walkInGuardWaitMinutes));
              setExportReasonRequired(saved.exportReasonRequired);
              setPrivacyPolicyUrl(saved.privacyPolicyUrl ?? '');
              setLogRetention(savedRetentionValue);
              setArrearsPausesNewPasses(saved.arrearsPausesNewPasses);
              setPausedPassesMessage(saved.pausedPassesMessage ?? '');
              setVisitorPhotos(saved.visitorPhotos);
              setVisitorPhotoDays(String(saved.visitorPhotoDays));
              setErr(null);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={save.isPending}
            onClick={submit}
          >
            {save.isPending ? 'Saving…' : 'Save gate settings'}
          </button>
        </div>
      ) : null}
      {!canEdit ? <p className="ad__muted">Your role can see this setting but not change it.</p> : null}
    </section>
  );
}
