import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDateTime } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { PrivateFilePreview } from '../uploads/ui';
import type { PublicWalkInView } from './types';
import { walkInAnswerWording } from './walkInRules';

/**
 * Public walk-in answer page (`/a/:token`, no sign-in).
 * Resident taps "Let in" or "Turn away" from their SMS link. Never shows the visitor's phone.
 */
export function WalkInAnswerPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['public-walk-in', token] as const;

  const query = useQuery({
    queryKey: key,
    enabled: Boolean(token),
    retry: false,
    queryFn: () =>
      api
        .get<DataEnvelope<PublicWalkInView>>(`/public/walk-ins/${encodeURIComponent(token)}`)
        .then((r) => r.data),
  });

  const answer = useMutation({
    mutationFn: (decision: 'approve' | 'reject') =>
      api
        .post<DataEnvelope<PublicWalkInView>>(
          `/public/walk-ins/${encodeURIComponent(token)}/${decision}`,
          {},
        )
        .then((r) => r.data),
    onSuccess: (updated) => {
      qc.setQueryData(key, updated);
      toast.saved(
        updated.status === 'APPROVED'
          ? 'Approved — the guard has been notified.'
          : 'Turned away — the guard has been notified.',
      );
    },
    onError: (err) => {
      void qc.invalidateQueries({ queryKey: key });
      toast.failed(errorMessage(err));
    },
  });

  const walkIn = query.data;
  const wording = walkIn
    ? walkInAnswerWording({
        status: walkIn.status,
        closed: walkIn.closed,
        statusLabel: walkIn.statusLabel,
      })
    : null;

  return (
    <main style={{ maxWidth: 440, margin: '0 auto', padding: '1.5rem 1rem' }}>
      <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
        <strong style={{ fontSize: '1.1rem' }}>KodiHQ Gate</strong>
      </div>

      {query.isPending ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          Loading visitor request…
        </div>
      ) : null}

      {query.isError ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          <p className="ad__error" role="alert" style={{ margin: 0 }}>
            {errorMessage(query.error)}
          </p>
        </div>
      ) : null}

      {walkIn && wording ? (
        <div className="ag__card" style={{ padding: '1.25rem', display: 'grid', gap: '1rem' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.2rem' }}>{walkIn.visitorName}</h1>
            <span className="ad__sub">
              {walkIn.propertyName} · Unit {walkIn.unitNumber}
            </span>
          </div>

          <dl className="tp__facts" style={{ margin: 0 }}>
            <div>
              <dt>Arrived</dt>
              <dd>{formatDateTime(walkIn.askedAt)}</dd>
            </div>
            {walkIn.plate ? (
              <div>
                <dt>Vehicle plate</dt>
                <dd>{walkIn.plate}</dd>
              </div>
            ) : null}
            {walkIn.reason ? (
              <div>
                <dt>Reason</dt>
                <dd>{walkIn.reason}</dd>
              </div>
            ) : null}
          </dl>

          <p
            style={{
              margin: 0,
              fontWeight: 600,
              color:
                wording.tone === 'approved'
                  ? '#15803d'
                  : wording.tone === 'rejected'
                    ? '#b91c1c'
                    : undefined,
            }}
          >
            {wording.message}
          </p>

          {wording.canAnswer && walkIn.hasPhoto ? (
            <PrivateFilePreview
              path={`/public/walk-ins/${encodeURIComponent(token)}/photo`}
              alt={`Photo of ${walkIn.visitorName}`}
            />
          ) : null}

          {wording.canAnswer ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                disabled={answer.isPending}
                onClick={() => answer.mutate('approve')}
              >
                {answer.isPending ? 'Saving…' : 'Let in'}
              </button>
              <button
                type="button"
                className="nx-btn"
                disabled={answer.isPending}
                onClick={() => answer.mutate('reject')}
              >
                Turn away
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
