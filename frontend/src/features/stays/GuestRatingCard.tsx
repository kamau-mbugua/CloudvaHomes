import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useToast } from '../../lib/useToast';
import { staysErrorMessage, staysKeys } from './api';

export interface GuestRatingData {
  canRate: boolean;
  rating: {
    stars: number;
    note: string | null;
    ratedBy: { name: string } | null;
    updatedAt: string;
  } | null;
  earlier: { average: number; count: number } | null;
  suggestDoNotAccept?: boolean;
}

export function GuestRatingCardView({
  data,
  guestName,
  canUpdate,
  saving = false,
  blocking = false,
  suggestOffer = false,
  onSave,
  onMarkDoNotAccept,
  onDismissOffer,
}: {
  data: GuestRatingData;
  guestName: string;
  canUpdate: boolean;
  saving?: boolean;
  blocking?: boolean;
  suggestOffer?: boolean;
  onSave?: (stars: number, note: string | null) => Promise<unknown>;
  onMarkDoNotAccept?: () => Promise<unknown>;
  onDismissOffer?: () => void;
}) {
  const [stars, setStars] = useState<number | null>(data.rating?.stars ?? null);
  const [note, setNote] = useState(data.rating?.note ?? '');

  if (!data.canRate) return null;

  const earlierText = data.earlier
    ? `Earlier stays: ★ ${data.earlier.average.toFixed(1)} from ${data.earlier.count} ${data.earlier.count === 1 ? 'rating' : 'ratings'}`
    : null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!onSave || stars === null) return;
    await onSave(stars, note.trim() || null);
  }

  return (
    <section className="fm__section">
      <h2>Rate this guest</h2>
      <p className="ad__muted" style={{ marginTop: 0 }}>
        Only your team sees this. The guest never does.
      </p>
      {earlierText ? (
        <p style={{ margin: '0 0 0.75rem', fontWeight: 600 }}>{earlierText}</p>
      ) : null}

      {canUpdate ? (
        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '0.75rem' }}>
          <div style={{ display: 'flex', gap: '0.35rem' }} role="group" aria-label="Guest rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                aria-label={`${n} of 5 stars`}
                aria-pressed={stars === n}
                className={stars !== null && stars >= n ? 'nx-btn nx-btn--primary nx-btn--sm' : 'nx-btn nx-btn--sm'}
                onClick={() => setStars(n)}
              >
                ★ {n}
              </button>
            ))}
          </div>

          <label className="au__field">
            <span className="au__labelrow">Note (optional)</span>
            <textarea
              className="au__input"
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Private note for your team…"
            />
          </label>

          <div>
            <button
              type="submit"
              className="nx-btn nx-btn--primary nx-btn--sm"
              disabled={saving || stars === null}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      ) : data.rating ? (
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <strong>★ {data.rating.stars} / 5</strong>
          {data.rating.note ? (
            <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{data.rating.note}</p>
          ) : null}
          {data.rating.ratedBy ? (
            <span className="ad__muted" style={{ fontSize: '0.85rem' }}>
              Rated by {data.rating.ratedBy.name}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="ad__muted" style={{ margin: 0 }}>
          No rating recorded yet.
        </p>
      )}

      {suggestOffer && canUpdate ? (
        <div className="ad__callout ad__callout--warn" style={{ marginTop: '0.75rem' }}>
          <p>
            Mark {guestName} &ldquo;Do not accept&rdquo;? Staff won&apos;t be able to book them,
            and their bookings on your site will need your approval.
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="nx-btn nx-btn--primary nx-btn--sm"
              disabled={blocking}
              onClick={() => void onMarkDoNotAccept?.()}
            >
              {blocking ? 'Updating…' : 'Mark Do not accept'}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={blocking}
              onClick={() => onDismissOffer?.()}
            >
              Not now
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function GuestRatingCard({
  bookingId,
  guestId,
  guestName,
  canUpdate,
}: {
  bookingId: string;
  guestId: string;
  guestName: string;
  canUpdate: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [showOffer, setShowOffer] = useState(false);
  const queryKey = [...staysKeys.booking(bookingId), 'guest-rating'] as const;

  const ratingQuery = useQuery({
    queryKey,
    queryFn: async () => {
      const res = await api.get<DataEnvelope<GuestRatingData>>(
        `/host/bookings/${bookingId}/guest-rating`,
      );
      return res.data;
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (payload: { stars: number; note: string | null }) => {
      const res = await api.put<DataEnvelope<GuestRatingData>>(
        `/host/bookings/${bookingId}/guest-rating`,
        payload,
      );
      return res.data;
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(queryKey, saved);
      setShowOffer(Boolean(saved.suggestDoNotAccept));
      await queryClient.invalidateQueries({ queryKey: staysKeys.guests });
      toast.saved('Guest rating saved.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const blockMutation = useMutation({
    mutationFn: () => api.patch(`/host/guests/${guestId}`, { doNotAccept: true }),
    onSuccess: async () => {
      setShowOffer(false);
      await queryClient.invalidateQueries({ queryKey: staysKeys.guests });
      await queryClient.invalidateQueries({ queryKey: staysKeys.booking(bookingId) });
      toast.saved(`${guestName} marked Do not accept.`);
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  if (ratingQuery.isPending || ratingQuery.isError || !ratingQuery.data) return null;

  return (
    <GuestRatingCardView
      key={`${ratingQuery.data.rating?.updatedAt ?? 'new'}:${ratingQuery.data.rating?.stars ?? ''}`}
      data={ratingQuery.data}
      guestName={guestName}
      canUpdate={canUpdate}
      saving={saveMutation.isPending}
      blocking={blockMutation.isPending}
      suggestOffer={showOffer}
      onSave={(stars, note) => saveMutation.mutateAsync({ stars, note })}
      onMarkDoNotAccept={() => blockMutation.mutateAsync()}
      onDismissOffer={() => setShowOffer(false)}
    />
  );
}
