import { useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { PASSWORD_RULES_HINT, newPasswordErrors } from '../../lib/auth/passwordPolicy';
import { reloadSessionDetails, updateSessionDetails } from '../../lib/auth/session';
import type { SessionPayload } from '../../lib/auth/types';
import { useSession } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { settingsErrorMessage } from '../settings/api';
import { DevicesSection } from './Devices';
import { DeleteAccountSection } from './DeleteAccount';
import { TwoFactorSection } from './TwoFactorSection';

/**
 * `/app/account` — your own name and password. Email and phone are how you sign in, so
 * they are shown but changed by an organisation owner (or support), not here. The third tab
 * deletes the account.
 */
export function AccountPage() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const mustChange = Boolean(session.user.mustChangePassword);
  const asked = params.get('tab');
  const tab = mustChange || asked === 'password' ? 'password' : asked === 'delete' ? 'delete' : asked === 'devices' ? 'devices' : 'profile';

  const setTab = (next: 'profile' | 'password' | 'devices' | 'delete') => {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === 'profile') p.delete('tab');
        else p.set('tab', next);
        return p;
      },
      { replace: true },
    );
  };

  return (
    <div className="fm fm--single pg-narrow">
      <div className="fm__main">
        <div className="pf__tabsrow">
          <div className="pf__tabs" role="tablist" aria-label="Account sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'profile'}
              className="pf__tab"
              onClick={() => setTab('profile')}
            >
              Your details
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'password'}
              className="pf__tab"
              onClick={() => setTab('password')}
            >
              Password
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'devices'}
              className="pf__tab"
              onClick={() => setTab('devices')}
            >
              Devices
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'delete'}
              className="pf__tab"
              onClick={() => setTab('delete')}
            >
              Delete account
            </button>
          </div>
        </div>

        {tab === 'profile' ? (
          <ProfileSection />
        ) : tab === 'password' ? (
          <>
            <PasswordSection />
            <TwoFactorSection />
          </>
        ) : tab === 'devices' ? (
          <DevicesSection />
        ) : (
          <DeleteAccountSection />
        )}
      </div>
    </div>
  );
}

export function ProfileSection() {
  const session = useSession();
  const toast = useToast();
  const [firstName, setFirstName] = useState(session.user.firstName);
  const [lastName, setLastName] = useState(session.user.lastName);
  const [errors, setErrors] = useState<{ firstName?: string; lastName?: string }>({});

  const dirty = firstName.trim() !== session.user.firstName || lastName.trim() !== session.user.lastName;

  const save = useMutation({
    mutationFn: async () => {
      await api.patch('/me', { firstName: firstName.trim(), lastName: lastName.trim() });
      // The response shape of PATCH /me is not pinned down; GET /me is the session.
      const me = await api.get<DataEnvelope<SessionPayload>>('/me');
      updateSessionDetails(me.data);
    },
    onSuccess: () => {
      setErrors({});
      toast.saved('Your name was saved.');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'VALIDATION_FAILED') setErrors(error.fieldErrors);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: typeof errors = {};
    if (!firstName.trim()) found.firstName = 'Required.';
    if (!lastName.trim()) found.lastName = 'Required.';
    setErrors(found);
    if (Object.keys(found).length === 0) save.mutate();
  };

  return (
    <form className="fm__section" onSubmit={submit} noValidate>
      <h2>Your details</h2>
      <p>How you appear to others in this organisation and in the audit log.</p>

      <div className="fm__grid">
        <div className={`fld ${errors.firstName ? 'is-bad' : ''}`}>
          <label htmlFor="me-first">First name</label>
          <input id="me-first" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)}
            disabled={save.isPending} aria-invalid={Boolean(errors.firstName)} />
          {errors.firstName ? <span className="fld__err">{errors.firstName}</span> : null}
        </div>
        <div className={`fld ${errors.lastName ? 'is-bad' : ''}`}>
          <label htmlFor="me-last">Last name</label>
          <input id="me-last" autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)}
            disabled={save.isPending} aria-invalid={Boolean(errors.lastName)} />
          {errors.lastName ? <span className="fld__err">{errors.lastName}</span> : null}
        </div>
        <div className="fld">
          <label htmlFor="me-email">Email</label>
          <input id="me-email" value={session.user.email ?? '—'} disabled readOnly />
        </div>
        <div className="fld">
          <label htmlFor="me-phone">Phone</label>
          <input id="me-phone" className="num" value={session.user.phone ?? '—'} disabled readOnly />
        </div>
      </div>

      {save.isError && !(save.error instanceof ApiError && save.error.code === 'VALIDATION_FAILED')
        ? <p className="ad__error pg-gap" role="alert">{settingsErrorMessage(save.error)}</p> : null}

      <div className="pg-actions pg-gap">
        <button type="submit" className="nx-btn nx-btn--primary" disabled={!dirty || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save name'}
        </button>
      </div>
    </form>
  );
}

type PwField = 'currentPassword' | 'password' | 'confirm';

export function PasswordSection() {
  const session = useSession();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Partial<Record<PwField, string>>>({});
  const mustChange = Boolean(session.user.mustChangePassword);
  // Code-only sign-ins set a first password: no current one to give; the server asks for a
  // one-time code instead (the StepUpProvider prompt).
  const hasPassword = session.user.hasPassword !== false;

  const change = useMutation({
    mutationFn: () =>
      api.post('/me/password', hasPassword ? { currentPassword: current, newPassword: password } : { newPassword: password }),
    onSuccess: async () => {
      setCurrent('');
      setPassword('');
      setConfirm('');
      setErrors({});
      await reloadSessionDetails();
      toast.saved(hasPassword ? 'Password changed. Your other devices have been signed out.' : 'Password set.');
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.code === 'VALIDATION_FAILED') {
        const f = error.fieldErrors;
        setErrors({ currentPassword: f.currentPassword, password: f.newPassword ?? f.password });
      } else if (error.code === 'INVALID_CREDENTIALS') {
        setErrors({ currentPassword: 'That is not your current password.' });
      }
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: Partial<Record<PwField, string>> = { ...newPasswordErrors(password, confirm) };
    if (hasPassword && !current) found.currentPassword = 'Enter your current password.';
    else if (current === password && !found.password) found.password = 'Choose a password different from the current one.';
    setErrors(found);
    if (Object.keys(found).length === 0) change.mutate();
  };

  const pw = (name: PwField, id: string, label: string, value: string, set: (v: string) => void, autoComplete: string, hint?: string) => (
    <div className={`fld ${errors[name] ? 'is-bad' : ''}`}>
      <label htmlFor={id}>{label}</label>
      <input id={id} type="password" autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)}
        disabled={change.isPending} aria-invalid={Boolean(errors[name])} />
      {errors[name] ? <span className="fld__err">{errors[name]}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );

  const handled = change.error instanceof ApiError && ['VALIDATION_FAILED', 'INVALID_CREDENTIALS'].includes(change.error.code);

  return (
    <form className="fm__section" onSubmit={submit} noValidate>
      <h2>{hasPassword ? 'Password' : 'Set a password'}</h2>
      <p>
        {hasPassword
          ? 'Changing it signs you out everywhere else.'
          : 'You sign in with one-time codes now. Set a password to also sign in with it; we’ll send a code to confirm it’s you.'}
      </p>
      {mustChange ? (
        <p className="ad__error" role="status">
          You signed in with a temporary system-generated password. Please set a new personal password to continue.
        </p>
      ) : null}

      <div className="fm__grid">
        {hasPassword ? (
          <div className="fm__wide pg-half">{pw('currentPassword', 'me-current', 'Current password', current, setCurrent, 'current-password')}</div>
        ) : null}
        {pw('password', 'me-new', 'New password', password, setPassword, 'new-password', PASSWORD_RULES_HINT)}
        {pw('confirm', 'me-confirm', 'New password again', confirm, setConfirm, 'new-password')}
      </div>

      {change.isError && !handled ? <p className="ad__error pg-gap" role="alert">{settingsErrorMessage(change.error)}</p> : null}

      <div className="pg-actions pg-gap">
        <button type="submit" className="nx-btn nx-btn--primary" disabled={change.isPending || (hasPassword && !current) || !password}>
          {change.isPending ? 'Saving…' : hasPassword ? 'Change password' : 'Set password'}
        </button>
      </div>
    </form>
  );
}
