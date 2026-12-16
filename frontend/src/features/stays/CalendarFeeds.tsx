import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { copyText } from '../../lib/clipboard';
import { formatDateTime } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { unwrap } from '../payments/rules';
import { staysErrorMessage, staysKeys } from './api';
import { channelExportUrl } from './calendar';
import {
  CALENDAR_CHANNEL_LABELS,
  type CalendarChannel,
  type CalendarFeed,
} from './types';

const CHANNELS = Object.entries(CALENDAR_CHANNEL_LABELS) as Array<[CalendarChannel, string]>;

export function CalendarFeedsView({
  feeds,
  canEdit,
  exportUrl,
  busy = false,
  onCreate,
  onUpdate,
  onRemove,
  onSyncNow,
  onCopyChannelLink,
}: {
  feeds: CalendarFeed[];
  canEdit: boolean;
  exportUrl?: string | null;
  busy?: boolean;
  onCreate?: (payload: {
    channel: CalendarChannel;
    url: string;
    label: string | null;
  }) => Promise<unknown>;
  onUpdate?: (
    id: string,
    payload: { channel: CalendarChannel; label: string | null; url?: string },
  ) => Promise<unknown>;
  onRemove?: (id: string) => Promise<unknown>;
  onSyncNow?: (id: string) => Promise<unknown>;
  onCopyChannelLink?: (feed: CalendarFeed, url: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [channel, setChannel] = useState<CalendarChannel>('AIRBNB');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');

  const [editing, setEditing] = useState<CalendarFeed | null>(null);
  const [editChannel, setEditChannel] = useState<CalendarChannel>('AIRBNB');
  const [editLabel, setEditLabel] = useState('');
  const [editUrl, setEditUrl] = useState('');

  const [removing, setRemoving] = useState<CalendarFeed | null>(null);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!onCreate || !url.trim()) return;
    await onCreate({ channel, url: url.trim(), label: label.trim() || null });
    setAdding(false);
    setUrl('');
    setLabel('');
  }

  async function handleUpdate(e: FormEvent) {
    e.preventDefault();
    if (!onUpdate || !editing) return;
    await onUpdate(editing.id, {
      channel: editChannel,
      label: editLabel.trim() || null,
      ...(editUrl.trim() ? { url: editUrl.trim() } : {}),
    });
    setEditing(null);
    setEditUrl('');
  }

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '0.95rem' }}>Calendars from other sites</h3>
          <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            Paste the calendar (iCal) link from Airbnb, Booking.com or another site. KodiHQ checks
            it every 15 minutes and blocks those dates here.
          </p>
        </div>
        {canEdit && !adding ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={busy}
            onClick={() => {
              setEditing(null);
              setChannel('AIRBNB');
              setUrl('');
              setLabel('');
              setAdding(true);
            }}
          >
            Add a calendar
          </button>
        ) : null}
      </div>

      {canEdit && adding ? (
        <form
          onSubmit={(e) => void handleCreate(e)}
          style={{
            display: 'grid',
            gap: 8,
            padding: '0.75rem',
            border: '1px solid var(--border)',
            borderRadius: '0.5rem',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
            <label className="au__field">
              <span className="au__labelrow">Channel</span>
              <select
                className="au__input"
                value={channel}
                onChange={(e) => setChannel(e.target.value as CalendarChannel)}
              >
                {CHANNELS.map(([val, text]) => (
                  <option key={val} value={val}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <label className="au__field">
              <span className="au__labelrow">Label (optional)</span>
              <input
                className="au__input"
                type="text"
                maxLength={60}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Main Airbnb listing"
              />
            </label>
          </div>
          <label className="au__field">
            <span className="au__labelrow">Calendar link (https://)</span>
            <input
              className="au__input"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.airbnb.com/calendar/ical/..."
            />
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="nx-btn nx-btn--primary nx-btn--sm" disabled={busy || !url.trim()}>
              {busy ? 'Saving…' : 'Save & sync'}
            </button>
            <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {feeds.length === 0 ? (
        <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          No external calendars added yet.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          {feeds.map((f) => {
            const channelName = CALENDAR_CHANNEL_LABELS[f.channel];
            return (
              <div
                key={f.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: '0.5rem',
                  padding: '0.75rem',
                  display: 'grid',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <strong>
                      {channelName}
                      {f.label ? ` — ${f.label}` : ''}
                    </strong>{' '}
                    <span className="ad__muted" style={{ fontSize: '0.85rem' }}>
                      ({f.urlHost})
                    </span>
                  </div>
                  {canEdit ? (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={busy}
                        onClick={() => void onSyncNow?.(f.id)}
                      >
                        Sync now
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={busy}
                        onClick={() => {
                          setAdding(false);
                          setEditing(f);
                          setEditChannel(f.channel);
                          setEditLabel(f.label ?? '');
                          setEditUrl('');
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={busy}
                        onClick={() => setRemoving(f)}
                      >
                        Remove
                      </button>
                    </div>
                  ) : null}
                </div>

                <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                  {f.lastSyncAt ? `Last synced ${formatDateTime(f.lastSyncAt)}` : 'Not synced yet'} ·{' '}
                  {f.eventCount} dates blocked
                </div>

                {canEdit && exportUrl ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={busy}
                      onClick={() => onCopyChannelLink?.(f, channelExportUrl(exportUrl, f.id))}
                    >
                      Copy link for {channelName}
                    </button>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Paste this into {channelName} instead of the plain link, so {channelName}{' '}
                      doesn&apos;t get its own bookings back.
                    </span>
                  </div>
                ) : null}

                {f.lastError ? (
                  <p className="ad__error" role="alert" style={{ margin: 0, fontSize: '0.85rem' }}>
                    {f.lastError}
                    {f.failingSince ? ` · Failing since ${formatDateTime(f.failingSince)}` : ''}
                  </p>
                ) : null}

                {f.pausedAt ? (
                  <p className="ad__error" role="alert" style={{ margin: 0, fontSize: '0.85rem' }}>
                    KodiHQ stopped checking this calendar after 7 days of errors. Fix the link with
                    Edit, or tap Sync now to try again.
                  </p>
                ) : null}

                {canEdit && editing?.id === f.id ? (
                  <form onSubmit={(e) => void handleUpdate(e)} style={{ display: 'grid', gap: 8, marginTop: 4 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
                      <label className="au__field">
                        <span className="au__labelrow">Channel</span>
                        <select
                          className="au__input"
                          value={editChannel}
                          onChange={(e) => setEditChannel(e.target.value as CalendarChannel)}
                        >
                          {CHANNELS.map(([val, text]) => (
                            <option key={val} value={val}>
                              {text}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="au__field">
                        <span className="au__labelrow">Label (optional)</span>
                        <input
                          className="au__input"
                          type="text"
                          maxLength={60}
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="au__field">
                      <span className="au__labelrow">New calendar link (leave blank to keep current)</span>
                      <input
                        className="au__input"
                        type="url"
                        value={editUrl}
                        onChange={(e) => setEditUrl(e.target.value)}
                        placeholder="https://..."
                      />
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="submit" className="nx-btn nx-btn--primary nx-btn--sm" disabled={busy}>
                        {busy ? 'Saving…' : 'Save changes'}
                      </button>
                      <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {removing ? (
        <ConfirmDialog
          verb="Remove"
          what="this calendar"
          consequence="Remove this calendar? Dates it blocked will be free to book here."
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const id = removing.id;
            setRemoving(null);
            void onRemove?.(id);
          }}
        />
      ) : null}
    </div>
  );
}

export function CalendarFeeds({ listingId, canEdit }: { listingId: string; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = [...staysKeys.listing(listingId), 'calendar-feeds'] as const;

  const feedsQuery = useQuery({
    queryKey,
    queryFn: () => api.get<DataEnvelope<CalendarFeed[]>>(`/host/listings/${listingId}/calendar-feeds`),
  });

  const exportLinkQuery = useQuery({
    queryKey: ['stays', 'listing-ical', listingId],
    queryFn: () =>
      api
        .get<unknown>(`/host/listings/${encodeURIComponent(listingId)}/ical`)
        .then((b) => unwrap<{ url: string }>(b).url),
    enabled: canEdit,
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey });
    await queryClient.invalidateQueries({ queryKey: staysKeys.calendar });
  };

  const createMutation = useMutation({
    mutationFn: (payload: { channel: CalendarChannel; url: string; label: string | null }) =>
      api.post(`/host/listings/${listingId}/calendar-feeds`, payload),
    onSuccess: async () => {
      await invalidate();
      toast.saved('Calendar added.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: { channel: CalendarChannel; label: string | null; url?: string };
    }) => api.patch(`/host/calendar-feeds/${id}`, payload),
    onSuccess: async () => {
      await invalidate();
      toast.saved('Calendar updated.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/host/calendar-feeds/${id}`),
    onSuccess: async () => {
      await invalidate();
      toast.saved('Calendar removed.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const syncMutation = useMutation({
    mutationFn: (id: string) => api.post(`/host/calendar-feeds/${id}/sync`, {}),
    onSuccess: async () => {
      await invalidate();
      toast.saved('Calendar synced.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  if (feedsQuery.isPending) {
    return (
      <div style={{ display: 'grid', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: '0.95rem' }}>Calendars from other sites</h3>
        <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>Loading calendars…</p>
      </div>
    );
  }

  if (feedsQuery.isError) {
    return (
      <div style={{ display: 'grid', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: '0.95rem' }}>Calendars from other sites</h3>
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          Couldn’t load your linked calendars. {staysErrorMessage(feedsQuery.error)}
        </p>
      </div>
    );
  }

  return (
    <CalendarFeedsView
      feeds={feedsQuery.data?.data ?? []}
      canEdit={canEdit}
      exportUrl={exportLinkQuery.data ?? null}
      busy={
        createMutation.isPending ||
        updateMutation.isPending ||
        removeMutation.isPending ||
        syncMutation.isPending
      }
      onCreate={(payload) => createMutation.mutateAsync(payload)}
      onUpdate={(id, payload) => updateMutation.mutateAsync({ id, payload })}
      onRemove={(id) => removeMutation.mutateAsync(id)}
      onSyncNow={(id) => syncMutation.mutateAsync(id)}
      onCopyChannelLink={(feed, url) => {
        void copyText(url)
          .then(() =>
            toast.saved(`Calendar link for ${CALENDAR_CHANNEL_LABELS[feed.channel]} copied.`),
          )
          .catch(() =>
            toast.failed('Couldn’t copy. Select the link and copy it yourself.'),
          );
      }}
    />
  );
}
