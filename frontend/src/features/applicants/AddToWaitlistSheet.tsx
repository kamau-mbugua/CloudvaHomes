import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { parseAmount } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import { usePropertyOptions } from '../portfolio/api';
import { vacancyKeys } from '../vacancies/api';
import { applicantErrorMessage } from './api';
import { APPLICANT_SOURCE } from './rules';
import type { ApplicantSource, WaitlistEntryItem } from './types';

const SOURCES: ApplicantSource[] = [
  'WALK_IN',
  'PHONE',
  'WHATSAPP',
  'FACEBOOK',
  'REFERRAL',
  'WEBSITE',
  'WAITLIST',
  'EMBED',
  'OTHER',
];

export interface AddToWaitlistDefaults {
  name?: string;
  phone?: string;
  propertyId?: string;
  minBedrooms?: number | null;
  maxRentMinor?: number | null;
  source?: ApplicantSource;
}

export function AddToWaitlistSheet({
  defaults,
  onClose,
}: {
  defaults?: AddToWaitlistDefaults;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const properties = usePropertyOptions();

  const [name, setName] = useState(defaults?.name ?? '');
  const [phone, setPhone] = useState(defaults?.phone ?? '');
  const [propertyId, setPropertyId] = useState(defaults?.propertyId ?? '');
  const [minBedrooms, setMinBedrooms] = useState<string>(
    defaults?.minBedrooms !== null && defaults?.minBedrooms !== undefined
      ? String(Math.min(10, Math.max(0, defaults.minBedrooms)))
      : '',
  );
  const [maxRentMajor, setMaxRentMajor] = useState<string>(
    defaults?.maxRentMinor ? String(defaults.maxRentMinor / 100) : '',
  );
  const [source, setSource] = useState<ApplicantSource>(defaults?.source ?? 'WALK_IN');
  const [theyAsked, setTheyAsked] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const addMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<DataEnvelope<WaitlistEntryItem>>('/waitlist', body),
    onSuccess: async () => {
      toast.saved('Added to waitlist and confirmation SMS sent.');
      await queryClient.invalidateQueries({ queryKey: ['waitlist'] });
      await queryClient.invalidateQueries({ queryKey: vacancyKeys.all });
      onClose();
    },
    onError: (err) => setLocalError(applicantErrorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (name.trim().length < 2) {
      setLocalError('Enter the person’s name (at least 2 characters).');
      return;
    }
    if (!phone.trim()) {
      setLocalError('Enter a phone number.');
      return;
    }
    let maxRentMinor: number | null = null;
    if (maxRentMajor.trim()) {
      const parsed = parseAmount(maxRentMajor);
      if (!parsed.ok || parsed.minor <= 0) {
        setLocalError(parsed.ok ? 'Maximum rent must be above zero.' : parsed.error);
        return;
      }
      maxRentMinor = parsed.minor;
    }
    if (!theyAsked) {
      setLocalError('Confirm that this person asked to be told when a matching home is free.');
      return;
    }

    addMutation.mutate({
      name: name.trim(),
      phone: phone.trim(),
      propertyId: propertyId || null,
      minBedrooms: minBedrooms === '' ? null : Number(minBedrooms),
      maxRent: maxRentMinor,
      source,
      theyAsked: true,
    });
  };

  return (
    <Sheet
      title="Add to waitlist"
      busy={addMutation.isPending}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nx-btn"
            disabled={addMutation.isPending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="add-waitlist-form"
            className="nx-btn nx-btn--primary"
            disabled={addMutation.isPending}
          >
            {addMutation.isPending ? 'Adding…' : 'Add & send SMS'}
          </button>
        </>
      }
    >
      <form id="add-waitlist-form" onSubmit={submit} className="nx-sheet__body fm__grid">
        {localError ? (
          <p className="ad__error fm__wide" role="alert" style={{ margin: 0 }}>
            {localError}
          </p>
        ) : null}

        <label className="fm__field">
          <span>Name</span>
          <input
            className="au__input"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>

        <label className="fm__field">
          <span>Phone number</span>
          <input
            className="au__input"
            type="tel"
            maxLength={30}
            placeholder="0712 345 678"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
        </label>

        <label className="fm__field">
          <span>Property (optional)</span>
          <select
            className="au__input"
            value={propertyId}
            onChange={(e) => setPropertyId(e.target.value)}
          >
            <option value="">Any property</option>
            {(properties.data?.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="fm__field">
          <span>Minimum bedrooms (optional)</span>
          <select
            className="au__input"
            value={minBedrooms}
            onChange={(e) => setMinBedrooms(e.target.value)}
          >
            <option value="">Any bedrooms</option>
            <option value={0}>Studio (0+)</option>
            <option value={1}>1+ bedroom</option>
            <option value={2}>2+ bedrooms</option>
            <option value={3}>3+ bedrooms</option>
            <option value={4}>4+ bedrooms</option>
            <option value={5}>5+ bedrooms</option>
          </select>
        </label>

        <label className="fm__field">
          <span>Maximum monthly rent (KES, optional)</span>
          <input
            className="au__input"
            type="text"
            inputMode="numeric"
            placeholder="e.g. 35000"
            value={maxRentMajor}
            onChange={(e) => setMaxRentMajor(e.target.value)}
          />
        </label>

        <label className="fm__field">
          <span>How they asked</span>
          <select
            className="au__input"
            value={source}
            onChange={(e) => setSource(e.target.value as ApplicantSource)}
          >
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {APPLICANT_SOURCE[s]}
              </option>
            ))}
          </select>
        </label>

        <label
          className="fm__wide"
          style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.88rem' }}
        >
          <input
            type="checkbox"
            checked={theyAsked}
            onChange={(e) => setTheyAsked(e.target.checked)}
            style={{ marginTop: '0.2rem' }}
          />
          <span>
            This person asked us to text them when a matching home is free (for the next 90 days).
          </span>
        </label>
      </form>
    </Sheet>
  );
}
