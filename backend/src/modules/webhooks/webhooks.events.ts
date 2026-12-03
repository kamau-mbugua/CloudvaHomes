import type { OrgKind } from '../../generated/prisma/client.js';

export interface WebhookEventDefinition {
  type: WebhookEventType;
  label: string;
  description: string;
  orgKinds: readonly OrgKind[];
}

export const WEBHOOK_EVENT_DEFINITIONS = [
  {
    type: 'payment.received',
    label: 'Payment received',
    description: 'A tenant payment is recorded (manual, API, M-Pesa or bank).',
    orgKinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'invoice.issued',
    label: 'Invoice issued',
    description: 'A rent, move-in, utility, levy or settlement invoice is issued.',
    orgKinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'tenancy.started',
    label: 'Tenancy started',
    description: 'A tenant moves into a unit or a unit ownership starts.',
    orgKinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'tenancy.notice',
    label: 'Tenancy notice given',
    description: 'A tenancy enters notice to vacate.',
    orgKinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'booking.confirmed',
    label: 'Booking confirmed',
    description: 'A short-stay booking moves to confirmed.',
    orgKinds: ['HOST'],
  },
  {
    type: 'maintenance.created',
    label: 'Maintenance request opened',
    description: 'A maintenance request is opened by staff, a tenant or the API.',
    orgKinds: ['LANDLORD', 'AGENCY', 'HOST'],
  },
  {
    type: 'applicant.created',
    label: 'Applicant received',
    description: 'A new rental applicant or enquiry is recorded.',
    orgKinds: ['LANDLORD', 'AGENCY'],
  },
  {
    type: 'remittance.paid',
    label: 'Remittance paid',
    description: 'An agency remittance to or from a landlord is marked paid.',
    orgKinds: ['AGENCY'],
  },
] as const;

export type WebhookEventType =
  | 'payment.received'
  | 'invoice.issued'
  | 'tenancy.started'
  | 'tenancy.notice'
  | 'booking.confirmed'
  | 'maintenance.created'
  | 'applicant.created'
  | 'remittance.paid';

export const WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = WEBHOOK_EVENT_DEFINITIONS.map(
  (d) => d.type,
);

export function webhookEventsForOrgKind(kind: OrgKind) {
  return WEBHOOK_EVENT_DEFINITIONS.filter((d) =>
    (d.orgKinds as readonly string[]).includes(kind),
  ).map(({ type, label, description }) => ({ type, label, description }));
}

export function offeredWebhookEventSet(kind: OrgKind): Set<string> {
  return new Set(webhookEventsForOrgKind(kind).map((e) => e.type));
}
