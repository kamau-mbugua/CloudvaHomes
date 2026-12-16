import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import type { VacancyListItem } from '../vacancies/types';
import { vacancyKeys } from '../vacancies/api';
import { applicantErrorMessage, applicantKeys } from './api';
import { APPLICANT_SOURCE } from './rules';
import type { ApplicantDetail, ApplicantSource } from './types';

const SOURCES: ApplicantSource[] = [
  'WALK_IN',
  'PHONE',
  'WHATSAPP',
  'FACEBOOK',
  'REFERRAL',
  'WEBSITE',
  'OTHER',
];

export function AddApplicantSheet({
  defaultVacancyId = '',
  onClose,
}: {
  defaultVacancyId?: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();

  const vacancies = useQuery({
    queryKey: vacancyKeys.list({ openOnly: true }),
    queryFn: () => api.get<PageEnvelope<VacancyListItem>>('/vacancies', { pageSize: 100 }),
  });

  const openVacancies = (vacancies.data?.data ?? []).filter(
    (v) => v.status === 'DRAFT' || v.status === 'PUBLISHED',
  );

  const [vacancyId, setVacancyId] = useState(defaultVacancyId);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [source, setSource] = useState<ApplicantSource>('WALK_IN');
  const [moveInDate, setMoveInDate] = useState('');
  const [message, setMessage] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedVacancyId = vacancyId || openVacancies[0]?.id || '';

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<DataEnvelope<ApplicantDetail>>('/applicants', body),
    onSuccess: async (res) => {
      toast.saved('Applicant added.');
      await queryClient.invalidateQueries({ queryKey: applicantKeys.all });
      await queryClient.invalidateQueries({ queryKey: vacancyKeys.all });
      onClose();
      navigate(`/app/applicants/${res.data.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'APPLICANT_EXISTS') {
        const existingId = err.fieldErrors.applicantId;
        toast.failed('This person already has an open record for that vacancy.');
        if (existingId) {
          onClose();
          navigate(`/app/applicants/${existingId}`);
          return;
        }
      }
      setLocalError(applicantErrorMessage(err));
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!selectedVacancyId) {
      setLocalError('Choose an open vacancy.');
      return;
    }
    if (name.trim().length < 2) {
      setLocalError('Enter the applicant’s name.');
      return;
    }
    if (!phone.trim()) {
      setLocalError('Enter a Kenyan phone number.');
      return;
    }

    createMutation.mutate({
      vacancyId: selectedVacancyId,
      name: name.trim(),
      phone: phone.trim(),
      ...(email.trim() ? { email: email.trim() } : {}),
      source,
      ...(moveInDate ? { moveInDate } : {}),
      ...(message.trim() ? { message: message.trim() } : {}),
    });
  };

  return (
    <Sheet
      title="Add applicant"
      busy={createMutation.isPending}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nx-btn"
            disabled={createMutation.isPending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="add-applicant-form"
            className="nx-btn nx-btn--primary"
            disabled={createMutation.isPending || openVacancies.length === 0}
          >
            {createMutation.isPending ? 'Saving…' : 'Save applicant'}
          </button>
        </>
      }
    >
      <form id="add-applicant-form" className="fm__grid sheet-grid" onSubmit={submit}>
        {localError ? (
          <p className="ad__error fm__wide" role="alert">
            {localError}
          </p>
        ) : null}

        {openVacancies.length === 0 && !vacancies.isPending ? (
          <p className="ad__muted fm__wide">
            There are no open vacancies yet. Create a vacancy first under Properties → Vacancies.
          </p>
        ) : null}

        <label className="fld fm__wide">
          <span className="fld__label">Vacancy</span>
          <select
            className="au__input"
            value={selectedVacancyId}
            onChange={(e) => setVacancyId(e.target.value)}
            required
          >
            {openVacancies.map((v) => (
              <option key={v.id} value={v.id}>
                {v.title} (Unit {v.unit.number} · {v.property.name})
              </option>
            ))}
          </select>
        </label>

        <label className="fld">
          <span>Full name</span>
          <input
            className="au__input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            required
          />
        </label>

        <label className="fld">
          <span>Phone number</span>
          <input
            className="au__input"
            type="tel"
            placeholder="0712 345 678"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
        </label>

        <label className="fld">
          <span>How they reached out</span>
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

        <label className="fld">
          <span>Preferred move-in date (optional)</span>
          <input
            className="au__input"
            type="date"
            value={moveInDate}
            onChange={(e) => setMoveInDate(e.target.value)}
          />
        </label>

        <label className="fld fm__wide">
          <span className="fld__label">Email (optional)</span>
          <input
            className="au__input"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>

        <label className="fld fm__wide">
          <span className="fld__label">Notes / message (optional)</span>
          <textarea
            className="au__input"
            rows={3}
            maxLength={1000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </label>
      </form>
    </Sheet>
  );
}
