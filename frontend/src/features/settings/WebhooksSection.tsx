import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, STEP_UP_REQUIRED, api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { formatDateTime } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { Sheet } from '../../components/Sheet';
import { keys, settingsErrorMessage } from './api';
import { formatKeyPrefix, publicApiDocsUrl } from './apiKeysRules';
import { samePermissions, toggleOne } from './permissionMatrix';
import {
  buildUpdateWebhookPayload,
  deliveryStatusLabel,
  describeWebhookEvents,
  endpointStatusLabel,
  validateWebhookForm,
  type IssuedWebhookEndpoint,
  type WebhookDeliveryItem,
  type WebhookDeliveryStatus,
  type WebhookEndpointItem,
  type WebhookEventOption,
  type WebhookTestResult,
} from './webhooksRules';

function isStepUpCancelled(error: unknown): boolean {
  return error instanceof ApiError && error.code === STEP_UP_REQUIRED;
}

function badgeClass(tone: 'ok' | 'warn' | 'muted'): string {
  if (tone === 'ok') return 'ad__badge ad__badge--ok';
  if (tone === 'warn') return 'ad__badge ad__badge--warn';
  return 'ad__badge ad__badge--off';
}

export function WebhooksSection({ isOwner }: { isOwner: boolean }) {
  if (!isOwner) return null;
  return <OwnerWebhooksPanel />;
}

function OwnerWebhooksPanel() {
  const queryClient = useQueryClient();
  const toast = useToast();

  const endpointsQuery = useQuery({
    queryKey: keys.webhooks,
    queryFn: () =>
      api.get<DataEnvelope<WebhookEndpointItem[]>>('/webhook-endpoints').then((r) => r.data),
  });

  const eventsQuery = useQuery({
    queryKey: keys.webhookEvents,
    queryFn: () =>
      api.get<DataEnvelope<WebhookEventOption[]>>('/webhook-endpoints/events').then((r) => r.data),
    staleTime: Infinity,
  });

  const [formTarget, setFormTarget] = useState<'create' | WebhookEndpointItem | null>(null);
  const [rotatingEndpoint, setRotatingEndpoint] = useState<WebhookEndpointItem | null>(null);
  const [deletingEndpoint, setDeletingEndpoint] = useState<WebhookEndpointItem | null>(null);
  const [togglingEndpoint, setTogglingEndpoint] = useState<{
    endpoint: WebhookEndpointItem;
    action: 'enable' | 'disable';
  } | null>(null);
  const [logEndpoint, setLogEndpoint] = useState<WebhookEndpointItem | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<{ url: string; secret: string } | null>(
    null,
  );
  const [testResults, setTestResults] = useState<Record<string, WebhookTestResult>>({});

  const rotateMutation = useMutation({
    mutationFn: (item: WebhookEndpointItem) =>
      api.post<DataEnvelope<IssuedWebhookEndpoint>>(`/webhook-endpoints/${item.id}/rotate-secret`, {}),
    onSuccess: async (res) => {
      setRotatingEndpoint(null);
      setRevealedSecret({ url: res.data.url, secret: res.data.secret });
      toast.saved('Rotated webhook signing secret.');
      await queryClient.invalidateQueries({ queryKey: keys.webhooks });
    },
    onError: (err) => {
      setRotatingEndpoint(null);
      if (!isStepUpCancelled(err)) toast.failed(settingsErrorMessage(err));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (item: WebhookEndpointItem) => api.delete(`/webhook-endpoints/${item.id}`),
    onSuccess: async (_res, item) => {
      setDeletingEndpoint(null);
      toast.saved(`Deleted webhook endpoint ${item.url}.`);
      await queryClient.invalidateQueries({ queryKey: keys.webhooks });
    },
    onError: (err) => {
      setDeletingEndpoint(null);
      if (!isStepUpCancelled(err)) toast.failed(settingsErrorMessage(err));
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({
      endpoint,
      action,
    }: {
      endpoint: WebhookEndpointItem;
      action: 'enable' | 'disable';
    }) =>
      api.post<DataEnvelope<WebhookEndpointItem>>(
        `/webhook-endpoints/${endpoint.id}/${action}`,
        {},
      ),
    onSuccess: async (_res, vars) => {
      setTogglingEndpoint(null);
      toast.saved(
        vars.action === 'enable' ? 'Webhook endpoint enabled.' : 'Webhook endpoint disabled.',
      );
      await queryClient.invalidateQueries({ queryKey: keys.webhooks });
    },
    onError: (err) => {
      setTogglingEndpoint(null);
      if (!isStepUpCancelled(err)) toast.failed(settingsErrorMessage(err));
    },
  });

  const testMutation = useMutation({
    mutationFn: (item: WebhookEndpointItem) =>
      api.post<DataEnvelope<WebhookTestResult>>(`/webhook-endpoints/${item.id}/test`, {}),
    onSuccess: async (res, item) => {
      setTestResults((prev) => ({ ...prev, [item.id]: res.data }));
      await queryClient.invalidateQueries({ queryKey: keys.webhooks });
    },
    onError: (err) => {
      toast.failed(settingsErrorMessage(err));
    },
  });

  const docsHref = publicApiDocsUrl(import.meta.env.VITE_API_BASE_URL);
  const items = endpointsQuery.data ?? [];
  const eventOptions = eventsQuery.data ?? [];

  return (
    <section className="fm__section" aria-label="Webhooks">
      <div className="pm__head">
        <div>
          <h2>Webhooks</h2>
          <p>
            Send signed HTTPS event notifications to your accounting or property tools as changes
            happen.{' '}
            <a href={docsHref} target="_blank" rel="noreferrer">
              Webhook documentation
            </a>
          </p>
        </div>
        <button
          type="button"
          className="nx-btn nx-btn--primary nx-btn--sm"
          disabled={eventsQuery.isPending || items.length >= 10}
          onClick={() => setFormTarget('create')}
        >
          Add endpoint
        </button>
      </div>

      {items.length >= 10 ? (
        <p className="hint">
          This organisation has reached the 10-endpoint limit. Delete an unused endpoint before
          adding another.
        </p>
      ) : null}

      {endpointsQuery.isError ? (
        <p className="ad__error" role="alert">
          {settingsErrorMessage(endpointsQuery.error)}
        </p>
      ) : endpointsQuery.isPending ? (
        <p className="ad__muted">Loading webhook endpoints…</p>
      ) : items.length === 0 ? (
        <p className="ad__muted">No webhook endpoints yet.</p>
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Secret</th>
                <th>Events</th>
                <th>Status</th>
                <th>Last delivery</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const statusBadge = endpointStatusLabel(item);
                const lastBadge = item.lastDelivery
                  ? deliveryStatusLabel(item.lastDelivery.status)
                  : null;
                const testResult = testResults[item.id];

                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.url}</strong>
                      {item.description ? (
                        <div className="ad__muted">{item.description}</div>
                      ) : null}
                      {testResult ? (
                        <div className="hint" role="status">
                          {testResult.ok
                            ? `Test ping delivered (HTTP ${testResult.statusCode}, ${testResult.durationMs} ms).`
                            : `Test ping failed (${testResult.error ?? `HTTP ${testResult.statusCode ?? 'error'}`}, ${testResult.durationMs} ms).`}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <code>{formatKeyPrefix(item.secretPrefix)}</code>
                    </td>
                    <td>{describeWebhookEvents(item.events, eventOptions)}</td>
                    <td>
                      <span className={badgeClass(statusBadge.tone)}>{statusBadge.label}</span>
                    </td>
                    <td>
                      {item.lastDelivery && lastBadge ? (
                        <>
                          <span className={badgeClass(lastBadge.tone)}>{lastBadge.label}</span>{' '}
                          <span className="ad__muted">{formatDateTime(item.lastDelivery.at)}</span>
                        </>
                      ) : (
                        'Never'
                      )}
                    </td>
                    <td className="num">
                      <div style={{ display: 'inline-flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          onClick={() => setLogEndpoint(item)}
                        >
                          Deliveries
                        </button>
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          disabled={testMutation.isPending}
                          onClick={() => testMutation.mutate(item)}
                        >
                          Send test event
                        </button>
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          disabled={eventsQuery.isPending}
                          onClick={() => setFormTarget(item)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          disabled={rotateMutation.isPending}
                          onClick={() => setRotatingEndpoint(item)}
                        >
                          Rotate secret
                        </button>
                        {item.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={toggleMutation.isPending}
                            onClick={() =>
                              setTogglingEndpoint({ endpoint: item, action: 'disable' })
                            }
                          >
                            Disable
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={toggleMutation.isPending}
                            onClick={() =>
                              setTogglingEndpoint({ endpoint: item, action: 'enable' })
                            }
                          >
                            Enable
                          </button>
                        )}
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm nx-btn--danger"
                          disabled={deleteMutation.isPending}
                          onClick={() => setDeletingEndpoint(item)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {formTarget !== null && eventOptions.length > 0 ? (
        <WebhookFormDialog
          key={formTarget === 'create' ? 'create' : formTarget.id}
          existing={formTarget === 'create' ? null : formTarget}
          eventOptions={eventOptions}
          onClose={() => setFormTarget(null)}
          onCreated={(issued) => {
            setFormTarget(null);
            setRevealedSecret({ url: issued.url, secret: issued.secret });
          }}
          onUpdated={() => setFormTarget(null)}
        />
      ) : null}

      {rotatingEndpoint ? (
        <ConfirmDialog
          verb="Rotate secret"
          what={`webhook endpoint ${rotatingEndpoint.url}`}
          consequence="The new signing secret takes effect from the next delivery attempt. Update your receiver promptly."
          busy={rotateMutation.isPending}
          onClose={() => setRotatingEndpoint(null)}
          onConfirm={() => rotateMutation.mutate(rotatingEndpoint)}
        />
      ) : null}

      {togglingEndpoint ? (
        <ConfirmDialog
          verb={togglingEndpoint.action === 'enable' ? 'Enable' : 'Disable'}
          what={`webhook endpoint ${togglingEndpoint.endpoint.url}`}
          consequence={
            togglingEndpoint.action === 'enable'
              ? 'New events matching its subscriptions will resume sending to this URL.'
              : 'New events will stop queueing deliveries to this URL until you enable it again.'
          }
          busy={toggleMutation.isPending}
          onClose={() => setTogglingEndpoint(null)}
          onConfirm={() => toggleMutation.mutate(togglingEndpoint)}
        />
      ) : null}

      {deletingEndpoint ? (
        <ConfirmDialog
          verb="Delete"
          what={`webhook endpoint ${deletingEndpoint.url}`}
          consequence="This endpoint and its delivery history will be removed permanently."
          busy={deleteMutation.isPending}
          onClose={() => setDeletingEndpoint(null)}
          onConfirm={() => deleteMutation.mutate(deletingEndpoint)}
        />
      ) : null}

      {logEndpoint ? (
        <WebhookDeliveriesDialog
          endpoint={items.find((i) => i.id === logEndpoint.id) ?? logEndpoint}
          onClose={() => setLogEndpoint(null)}
        />
      ) : null}

      {revealedSecret ? (
        <WebhookSecretDialog
          url={revealedSecret.url}
          secret={revealedSecret.secret}
          onClose={() => setRevealedSecret(null)}
        />
      ) : null}
    </section>
  );
}

function WebhookFormDialog({
  existing,
  eventOptions,
  onClose,
  onCreated,
  onUpdated,
}: {
  existing: WebhookEndpointItem | null;
  eventOptions: readonly WebhookEventOption[];
  onClose: () => void;
  onCreated: (issued: IssuedWebhookEndpoint) => void;
  onUpdated: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [url, setUrl] = useState(existing?.url ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [selectedEvents, setSelectedEvents] = useState<Set<string>>(() =>
    existing ? new Set(existing.events) : new Set(eventOptions.map((o) => o.type)),
  );
  const [errors, setErrors] = useState<{ url?: string; description?: string; events?: string }>({});

  const allTypes = eventOptions.map((o) => o.type);
  const dirty = existing
    ? url.trim() !== existing.url ||
      (description.trim() || null) !== (existing.description ?? null) ||
      !samePermissions(selectedEvents, existing.events)
    : true;

  const save = useMutation({
    mutationFn: async () => {
      if (!existing) {
        const ordered = allTypes.filter((t) => selectedEvents.has(t));
        const res = await api.post<DataEnvelope<IssuedWebhookEndpoint>>('/webhook-endpoints', {
          url: url.trim(),
          description: description.trim() || null,
          events: ordered,
        });
        return { kind: 'created' as const, issued: res.data };
      }
      const payload = buildUpdateWebhookPayload(
        existing,
        url,
        description,
        selectedEvents,
        eventOptions,
      );
      const res = await api.patch<DataEnvelope<WebhookEndpointItem>>(
        `/webhook-endpoints/${existing.id}`,
        payload,
      );
      return { kind: 'updated' as const, updated: res.data };
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: keys.webhooks });
      if (result.kind === 'created') {
        toast.saved('Webhook endpoint added.');
        onCreated(result.issued);
      } else {
        toast.saved('Webhook endpoint updated.');
        onUpdated();
      }
    },
    onError: (err) => {
      if (isStepUpCancelled(err)) return;
      if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') {
        setErrors(err.fieldErrors);
        return;
      }
      toast.failed(settingsErrorMessage(err));
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const check = validateWebhookForm({ url, description, selectedEvents });
    setErrors(check);
    if (Object.keys(check).length > 0) return;
    save.mutate();
  };

  return (
    <Sheet
      title={existing ? 'Edit webhook endpoint' : 'Add webhook endpoint'}
      wide
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" disabled={save.isPending} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="webhook-endpoint-form"
            className="nx-btn nx-btn--primary"
            disabled={!dirty || save.isPending}
          >
            {save.isPending ? 'Saving…' : existing ? 'Save changes' : 'Add endpoint'}
          </button>
        </>
      }
    >
      <form id="webhook-endpoint-form" onSubmit={submit} noValidate className="sheet-form">
        <div className={`fld ${errors.url ? 'is-bad' : ''}`}>
          <label htmlFor="webhook-url">HTTPS URL</label>
          <input
            id="webhook-url"
            type="url"
            value={url}
            maxLength={2048}
            autoComplete="off"
            placeholder="https://hooks.example.com/kodihq"
            disabled={save.isPending}
            aria-invalid={Boolean(errors.url)}
            onChange={(e) => {
              setUrl(e.target.value);
              setErrors((prev) => ({ ...prev, url: undefined }));
            }}
          />
          {errors.url ? (
            <span className="fld__err" role="alert">
              {errors.url}
            </span>
          ) : null}
        </div>

        <div className={`fld ${errors.description ? 'is-bad' : ''}`}>
          <label htmlFor="webhook-description">Description (optional)</label>
          <input
            id="webhook-description"
            value={description}
            maxLength={120}
            autoComplete="off"
            placeholder="e.g. ERP payment & invoice sync"
            disabled={save.isPending}
            aria-invalid={Boolean(errors.description)}
            onChange={(e) => {
              setDescription(e.target.value);
              setErrors((prev) => ({ ...prev, description: undefined }));
            }}
          />
          {errors.description ? (
            <span className="fld__err" role="alert">
              {errors.description}
            </span>
          ) : null}
        </div>

        <div>
          <div className="pm__head">
            <div>
              <strong>Events</strong>
              <p className="pm__count">
                <span className="num">{selectedEvents.size}</span> of{' '}
                <span className="num">{allTypes.length}</span> selected
              </p>
            </div>
            {!save.isPending ? (
              <div className="pm__bulk">
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => {
                    setSelectedEvents(new Set(allTypes));
                    setErrors((prev) => ({ ...prev, events: undefined }));
                  }}
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => setSelectedEvents(new Set())}
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>
          {errors.events ? (
            <p className="fld__err" role="alert">
              {errors.events}
            </p>
          ) : null}

          <fieldset className="pm__group" disabled={save.isPending}>
            <legend className="nx-sr">Events to send</legend>
            <div className="pm__items">
              {eventOptions.map((ev) => (
                <label key={ev.type} className="fld__check pm__item">
                  <input
                    type="checkbox"
                    checked={selectedEvents.has(ev.type)}
                    onChange={() => {
                      setSelectedEvents((prev) => toggleOne(prev, ev.type));
                      setErrors((prev) => ({ ...prev, events: undefined }));
                    }}
                  />
                  <span>
                    <strong>{ev.label}</strong> <code>({ev.type})</code>
                    <div className="ad__muted">{ev.description}</div>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </form>
    </Sheet>
  );
}

function WebhookDeliveriesDialog({
  endpoint,
  onClose,
}: {
  endpoint: WebhookEndpointItem;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState<'' | WebhookDeliveryStatus>('');
  const [page, setPage] = useState(1);

  const logQuery = useQuery({
    queryKey: keys.webhookDeliveries(endpoint.id, statusFilter || undefined, page),
    queryFn: () => {
      const qs = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (statusFilter) qs.set('status', statusFilter);
      return api.get<PageEnvelope<WebhookDeliveryItem>>(
        `/webhook-endpoints/${endpoint.id}/deliveries?${qs.toString()}`,
      );
    },
  });

  const resendMutation = useMutation({
    mutationFn: (delivery: WebhookDeliveryItem) =>
      api.post<DataEnvelope<WebhookDeliveryItem>>(
        `/webhook-endpoints/${endpoint.id}/deliveries/${delivery.id}/resend`,
        {},
      ),
    onSuccess: async () => {
      toast.saved('Queued a new delivery attempt.');
      await queryClient.invalidateQueries({ queryKey: ['webhook-endpoints', endpoint.id] });
      await queryClient.invalidateQueries({ queryKey: keys.webhooks });
    },
    onError: (err) => toast.failed(settingsErrorMessage(err)),
  });

  const deliveries = logQuery.data?.data ?? [];
  const meta = logQuery.data?.meta;

  return (
    <Sheet
      title={`Deliveries · ${endpoint.url}`}
      wide
      onClose={onClose}
      footer={
        <button type="button" className="nx-btn nx-btn--primary" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="sheet-form">
        <div className="fld">
          <label htmlFor="webhook-delivery-status">Filter by status</label>
          <select
            id="webhook-delivery-status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as '' | WebhookDeliveryStatus);
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            <option value="PENDING">Pending</option>
            <option value="SUCCEEDED">Delivered</option>
            <option value="FAILED">Failed</option>
          </select>
        </div>

        {logQuery.isError ? (
          <p className="ad__error" role="alert">
            {settingsErrorMessage(logQuery.error)}
          </p>
        ) : logQuery.isPending ? (
          <p className="ad__muted">Loading deliveries…</p>
        ) : deliveries.length === 0 ? (
          <p className="ad__muted">No deliveries match this filter.</p>
        ) : (
          <div className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>HTTP / Error</th>
                  <th>Queued</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {deliveries.map((d) => {
                  const badge = deliveryStatusLabel(d.status);
                  return (
                    <tr key={d.id}>
                      <td>
                        <code>{d.eventType}</code>
                        <div className="ad__muted">
                          <code>{d.eventId}</code>
                        </div>
                      </td>
                      <td>
                        <span className={badgeClass(badge.tone)}>{badge.label}</span>
                      </td>
                      <td className="num">{d.attempts}</td>
                      <td>
                        {d.lastStatusCode ? <code>HTTP {d.lastStatusCode}</code> : null}
                        {d.lastError ? <div className="ad__muted">{d.lastError}</div> : null}
                      </td>
                      <td>{formatDateTime(d.createdAt)}</td>
                      <td className="num">
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          disabled={endpoint.status !== 'ACTIVE' || resendMutation.isPending}
                          onClick={() => resendMutation.mutate(d)}
                        >
                          Resend
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {meta && meta.pages > 1 ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <span className="ad__muted">
              Page {meta.page} of {meta.pages}
            </span>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={page >= meta.pages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function WebhookSecretDialog({
  url,
  secret,
  onClose,
}: {
  url: string;
  secret: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      toast.saved('Webhook signing secret copied to clipboard.');
    } catch {
      toast.failed('Could not copy automatically — select and copy the secret manually.');
    }
  };

  return (
    <Sheet
      title={`Signing secret for ${url}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={() => void copySecret()}>
            {copied ? 'Copied' : 'Copy secret'}
          </button>
          <button type="button" className="nx-btn nx-btn--primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="sheet-form">
        <p className="ad__callout ad__callout--warn" role="status">
          Copy this signing secret now and store it safely. <strong>You won’t see this again.</strong>
        </p>
        <div className="fld">
          <label htmlFor="revealed-webhook-secret">Signing secret</label>
          <input
            id="revealed-webhook-secret"
            readOnly
            value={secret}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      </div>
    </Sheet>
  );
}
