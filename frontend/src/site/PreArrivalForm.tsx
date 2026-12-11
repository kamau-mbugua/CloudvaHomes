import { useState, type FormEvent } from 'react';
import {
  publicSiteApi,
  type PublicGuestIdDocument,
  type PublicRegistrationView,
} from './api';

const DOC_LABEL: Record<PublicGuestIdDocument, string> = {
  NATIONAL_ID: 'National ID',
  PASSPORT: 'Passport',
  OTHER: 'Other',
};

interface DraftPerson {
  name: string;
  document: PublicGuestIdDocument;
  nationality: string;
  idNumber: string;
  photoUploadId: string | null;
  hasPhoto: boolean;
  /** A number is saved for this guest; the page only shows it masked. */
  hasSavedId: boolean;
}

function initialPeople(reg: PublicRegistrationView, guestCount: number): DraftPerson[] {
  const count = Math.max(1, guestCount);
  const rows: DraftPerson[] = [];
  for (let i = 0; i < count; i++) {
    const saved = reg.people[i];
    rows.push({
      name: saved?.name ?? (i === 0 ? reg.leadGuestName : ''),
      document: saved?.document ?? 'NATIONAL_ID',
      nationality: saved?.nationality ?? 'KE',
      idNumber: '',
      photoUploadId: saved?.photoUploadId ?? null,
      hasPhoto: Boolean(saved?.hasPhoto),
      hasSavedId: Boolean(saved?.idNumber),
    });
  }
  return rows;
}

export function PreArrivalReadOnlyView({
  registration,
}: {
  registration: PublicRegistrationView;
}) {
  return (
    <section className="site-card-section">
      <h2>Arrival details</h2>
      <p className="site-muted">
        {registration.completedAt ? 'Submitted.' : 'Arrival details can no longer be edited.'}
      </p>
      {registration.arrivalTime ? (
        <p>
          <strong>Arrival time:</strong> {registration.arrivalTime}
        </p>
      ) : null}
      {registration.carPlate ? (
        <p>
          <strong>Car plate:</strong> {registration.carPlate}
        </p>
      ) : null}
      {registration.people.length > 0 ? (
        <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
          {registration.people.map((p) => (
            <div key={p.id || p.position}>
              <strong>{p.name}</strong>
              {p.idNumber ? (
                <span className="site-muted">
                  {' '}
                  · {p.document ? DOC_LABEL[p.document] : 'ID'}
                  {p.nationality ? ` (${p.nationality})` : ''} · {p.idNumber}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function PreArrivalSection({
  token,
  guestCount,
  registration,
  onSaved,
}: {
  token: string;
  guestCount: number;
  registration: PublicRegistrationView;
  onSaved?: () => void;
}) {
  const [people, setPeople] = useState<DraftPerson[]>(() =>
    initialPeople(registration, guestCount),
  );
  const [arrivalTime, setArrivalTime] = useState(registration.arrivalTime ?? '');
  const [carPlate, setCarPlate] = useState(registration.carPlate ?? '');
  const [rulesAccepted, setRulesAccepted] = useState(Boolean(registration.rulesAcceptedAt));
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  if (!registration.editable) {
    return <PreArrivalReadOnlyView registration={registration} />;
  }

  const updatePerson = (idx: number, patch: Partial<DraftPerson>) => {
    setPeople((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const handlePhoto = async (idx: number, file: File | undefined) => {
    if (!file) return;
    setErr(null);
    setUploadingIdx(idx);
    try {
      const uploaded = await publicSiteApi.uploadBookingRegistrationPhoto(token, file);
      updatePerson(idx, { photoUploadId: uploaded.id, hasPhoto: true });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not upload photo');
    } finally {
      setUploadingIdx(null);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setSavedMsg(null);
    setSaving(true);
    try {
      await publicSiteApi.saveBookingRegistration(token, {
        arrivalTime: arrivalTime.trim() || null,
        carPlate: carPlate.trim() || null,
        rulesAccepted,
        people: people.map((p) => {
          const trimmedId = p.idNumber.trim();
          const keepIdNumber = !trimmedId && p.hasSavedId;
          const hasId = Boolean(trimmedId) || keepIdNumber;
          return {
            name: p.name.trim(),
            document: hasId ? p.document : null,
            nationality: hasId ? p.nationality.trim().toUpperCase() || 'KE' : null,
            idNumber: trimmedId || null,
            keepIdNumber,
            photoUploadId: hasId ? p.photoUploadId : null,
          };
        }),
      });
      setSavedMsg('Arrival details saved.');
      onSaved?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save arrival details');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="site-card-section">
      <h2>Arrival details</h2>
      <p className="site-muted">{registration.privacyNotice}</p>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12, marginTop: 10 }}>
        {people.map((person, idx) => (
          <div
            key={idx}
            style={{
              border: '1px solid var(--border, #e5e7eb)',
              borderRadius: 8,
              padding: 12,
              display: 'grid',
              gap: 8,
            }}
          >
            <strong>{idx === 0 ? 'Guest 1 (lead guest)' : `Guest ${idx + 1}`}</strong>
            <label style={{ display: 'grid', gap: 4 }}>
              <span>Full name</span>
              <input
                type="text"
                className="site-input"
                value={person.name}
                required
                onChange={(e) => updatePerson(idx, { name: e.target.value })}
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px 1fr', gap: 8 }}>
              <label style={{ display: 'grid', gap: 4 }}>
                <span>Document</span>
                <select
                  className="site-input"
                  value={person.document}
                  onChange={(e) =>
                    updatePerson(idx, { document: e.target.value as PublicGuestIdDocument })
                  }
                >
                  <option value="NATIONAL_ID">National ID</option>
                  <option value="PASSPORT">Passport</option>
                  <option value="OTHER">Other</option>
                </select>
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span>Country</span>
                <input
                  type="text"
                  className="site-input"
                  maxLength={2}
                  value={person.nationality}
                  onChange={(e) =>
                    updatePerson(idx, { nationality: e.target.value.toUpperCase() })
                  }
                />
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span>{idx === 0 ? 'ID / passport number' : 'ID / passport (optional)'}</span>
                <input
                  type="text"
                  className="site-input"
                  value={person.idNumber}
                  required={idx === 0 && !person.hasSavedId}
                  placeholder={registration.people[idx]?.idNumber ?? ''}
                  onChange={(e) => updatePerson(idx, { idNumber: e.target.value })}
                />
              </label>
            </div>
            {registration.guestIdPhotos ? (
              <label style={{ display: 'grid', gap: 4 }}>
                <span>
                  ID photo{person.hasPhoto ? ' (uploaded)' : ''}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={uploadingIdx === idx}
                  onChange={(e) => void handlePhoto(idx, e.target.files?.[0])}
                />
              </label>
            ) : null}
          </div>
        ))}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span>Arrival time (HH:MM)</span>
            <input
              type="time"
              className="site-input"
              required
              value={arrivalTime}
              onChange={(e) => setArrivalTime(e.target.value)}
            />
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span>Car plate (optional)</span>
            <input
              type="text"
              className="site-input"
              maxLength={12}
              placeholder="KDA 123A"
              value={carPlate}
              onChange={(e) => setCarPlate(e.target.value)}
            />
          </label>
        </div>

        {registration.houseRules ? (
          <div style={{ display: 'grid', gap: 6 }}>
            <div
              className="site-muted"
              style={{
                whiteSpace: 'pre-line',
                padding: 10,
                borderRadius: 6,
                background: 'var(--bg-subtle, #f9fafb)',
              }}
            >
              {registration.houseRules}
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={rulesAccepted}
                onChange={(e) => setRulesAccepted(e.target.checked)}
              />
              <span>I agree to the house rules</span>
            </label>
          </div>
        ) : null}

        {err ? (
          <p className="site-error" role="alert">
            {err}
          </p>
        ) : null}
        {savedMsg ? <p className="site-muted">{savedMsg}</p> : null}

        <div>
          <button
            type="submit"
            className="site-btn site-btn--primary"
            disabled={saving || uploadingIdx !== null}
          >
            {saving ? 'Saving…' : 'Save arrival details'}
          </button>
        </div>
      </form>
    </section>
  );
}
