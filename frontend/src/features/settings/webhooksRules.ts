import type { Organization } from '../../lib/auth/types';
import { samePermissions } from './permissionMatrix';

export type WebhookEndpointStatus = 'ACTIVE' | 'DISABLED';
export type WebhookDisabledReason = 'FAILING' | 'OWNER' | null;
export type WebhookDeliveryStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface WebhookEventOption {
  type: string;
  label: string;
  description: string;
}

export interface WebhookLastDeliverySummary {
  id: string;
  status: WebhookDeliveryStatus;
  statusCode: number | null;
  at: string;
}

export interface WebhookEndpointItem {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  secretPrefix: string;
  status: WebhookEndpointStatus;
  disabledReason: WebhookDisabledReason;
  disabledAt: string | null;
  consecutiveFailures: number;
  failingSince: string | null;
  lastSuccessAt: string | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
  lastDelivery: WebhookLastDeliverySummary | null;
}

export interface IssuedWebhookEndpoint extends WebhookEndpointItem {
  secret: string;
}

export interface WebhookDeliveryItem {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  lastResponseExcerpt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookTestResult {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
  durationMs: number;
  deliveryId: string;
}

const ALL_WEBHOOK_EVENTS: readonly (WebhookEventOption & {
  kinds: readonly Organization['kind'][];
})[] = [
  {
    type: 'payment.received',
    label: 'Payment received',
    description: 'A tenant payment is recorded (manual, API, M-Pesa or bank).',
    kinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'invoice.issued',
    label: 'Invoice issued',
    description: 'A rent, move-in, utility, levy or settlement invoice is issued.',
    kinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'tenancy.started',
    label: 'Tenancy started',
    description: 'A tenant moves into a unit or a unit ownership starts.',
    kinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'tenancy.notice',
    label: 'Tenancy notice given',
    description: 'A tenancy enters notice to vacate.',
    kinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'booking.confirmed',
    label: 'Booking confirmed',
    description: 'A short-stay booking moves to confirmed.',
    kinds: ['HOST'],
  },
  {
    type: 'maintenance.created',
    label: 'Maintenance request opened',
    description: 'A maintenance request is opened by staff, a tenant or the API.',
    kinds: ['LANDLORD', 'AGENCY', 'HOST'],
  },
];

const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'] as const;

function looksLikeIpv4(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

/** Client-side mirror of `GET /webhook-endpoints/events` per organisation kind. */
export function webhookEventOptionsForKind(kind: Organization['kind']): WebhookEventOption[] {
  return ALL_WEBHOOK_EVENTS.filter((e) => e.kinds.includes(kind)).map(
    ({ type, label, description }) => ({ type, label, description }),
  );
}

/** Client-side check for a webhook URL matching the backend's registration rules. */
export function validateWebhookUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Enter the HTTPS URL that will receive webhook events.';
  if (trimmed.length > 2048) return 'Keep the URL to 2,048 characters or fewer.';

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Enter a valid HTTPS URL, e.g. https://hooks.example.com/kodihq.';
  }

  if (parsed.protocol !== 'https:') {
    return 'Webhook URLs must start with https://.';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'Remove the username and password from the URL.';
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    return 'Webhook URLs must use the default HTTPS port (443).';
  }

  const rawHost = parsed.hostname;
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '').toLowerCase();

  if (!normalizedHost) {
    return 'Enter a valid public domain name.';
  }
  if (rawHost.startsWith('[') || normalizedHost.includes(':') || looksLikeIpv4(normalizedHost)) {
    return 'Use a domain name rather than an IP address.';
  }
  if (
    normalizedHost === 'localhost' ||
    BLOCKED_HOST_SUFFIXES.some((s) => normalizedHost.endsWith(s))
  ) {
    return 'Local and internal hostnames cannot receive webhooks.';
  }
  if (!normalizedHost.includes('.')) {
    return 'Use a full public domain name, e.g. hooks.example.com.';
  }

  return null;
}

export function validateWebhookForm(input: {
  url: string;
  description: string;
  selectedEvents: ReadonlySet<string>;
}): { url?: string; description?: string; events?: string } {
  const errors: { url?: string; description?: string; events?: string } = {};
  const urlErr = validateWebhookUrl(input.url);
  if (urlErr) errors.url = urlErr;
  if (input.description.trim().length > 120) {
    errors.description = 'Keep the description to 120 characters or fewer.';
  }
  if (input.selectedEvents.size === 0) {
    errors.events = 'Select at least one event.';
  }
  return errors;
}

export function buildUpdateWebhookPayload(
  existing: Pick<WebhookEndpointItem, 'url' | 'description' | 'events'>,
  nextUrl: string,
  nextDescription: string,
  selectedEvents: ReadonlySet<string>,
  options: readonly WebhookEventOption[],
): { url?: string; description?: string | null; events?: string[] } {
  const normalizedUrl = new URL(nextUrl.trim()).toString();
  const ordered = options.map((o) => o.type).filter((t) => selectedEvents.has(t));
  const finalEvents = ordered.length > 0 ? ordered : [...selectedEvents];
  const cleanDesc = nextDescription.trim() || null;

  const payload: { url?: string; description?: string | null; events?: string[] } = {};
  if (normalizedUrl !== existing.url) {
    payload.url = normalizedUrl;
  }
  if ((existing.description ?? null) !== cleanDesc) {
    payload.description = cleanDesc;
  }
  if (!samePermissions(existing.events, finalEvents)) {
    payload.events = finalEvents;
  }
  return payload;
}

export function describeWebhookEvents(
  events: readonly string[],
  options: readonly WebhookEventOption[],
): string {
  if (events.length === 0) return 'None';
  if (options.length > 0 && samePermissions(events, options.map((o) => o.type))) {
    return `All events (${options.length})`;
  }
  const map = new Map(options.map((o) => [o.type, o.label]));
  return events.map((e) => map.get(e) ?? e).join(', ');
}

export function endpointStatusLabel(
  endpoint: Pick<WebhookEndpointItem, 'status' | 'disabledReason'>,
): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  if (endpoint.status === 'ACTIVE') {
    return { label: 'Active', tone: 'ok' };
  }
  if (endpoint.disabledReason === 'FAILING') {
    return { label: 'Disabled (failing)', tone: 'warn' };
  }
  return { label: 'Disabled', tone: 'muted' };
}

export function deliveryStatusLabel(status: WebhookDeliveryStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'muted';
} {
  switch (status) {
    case 'SUCCEEDED':
      return { label: 'Delivered', tone: 'ok' };
    case 'FAILED':
      return { label: 'Failed', tone: 'warn' };
    case 'PENDING':
      return { label: 'Pending', tone: 'muted' };
  }
}
