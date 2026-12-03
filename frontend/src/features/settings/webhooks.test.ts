import { describe, expect, it } from 'vitest';
import {
  buildUpdateWebhookPayload,
  deliveryStatusLabel,
  describeWebhookEvents,
  endpointStatusLabel,
  validateWebhookForm,
  validateWebhookUrl,
  webhookEventOptionsForKind,
} from './webhooksRules';

describe('webhooksRules', () => {
  describe('validateWebhookUrl', () => {
    it('accepts valid public https URLs on port 443', () => {
      expect(validateWebhookUrl('https://hooks.example.com/kodihq')).toBeNull();
      expect(validateWebhookUrl('https://hooks.example.co.ke:443/v1/events?env=prod')).toBeNull();
    });

    it('rejects empty, over-long, http, custom port, credentials, IPs and local hosts', () => {
      expect(validateWebhookUrl('   ')).toMatch(/HTTPS URL/i);
      expect(validateWebhookUrl(`https://hooks.example.com/${'a'.repeat(2050)}`)).toMatch(/2,048/);
      expect(validateWebhookUrl('http://hooks.example.com/kodihq')).toMatch(/https:\/\//i);
      expect(validateWebhookUrl('https://hooks.example.com:8443/kodihq')).toMatch(/443/);
      expect(validateWebhookUrl('https://user:pass@hooks.example.com/kodihq')).toMatch(
        /username and password/i,
      );
      expect(validateWebhookUrl('https://127.0.0.1/kodihq')).toMatch(/IP address/i);
      expect(validateWebhookUrl('https://[::1]/kodihq')).toMatch(/IP address/i);
      expect(validateWebhookUrl('https://localhost/kodihq')).toMatch(/Local and internal/i);
      expect(validateWebhookUrl('https://erp.internal/kodihq')).toMatch(/Local and internal/i);
      expect(validateWebhookUrl('https://nas.local/kodihq')).toMatch(/Local and internal/i);
      expect(validateWebhookUrl('https://box.home.arpa/kodihq')).toMatch(/Local and internal/i);
    });
  });

  describe('webhookEventOptionsForKind', () => {
    it('offers rental & maintenance events (without booking.confirmed) to LANDLORD and AGENCY', () => {
      const landlordTypes = webhookEventOptionsForKind('LANDLORD').map((e) => e.type);
      const agencyTypes = webhookEventOptionsForKind('AGENCY').map((e) => e.type);
      const expected = [
        'payment.received',
        'invoice.issued',
        'tenancy.started',
        'tenancy.notice',
        'maintenance.created',
      ];
      expect(landlordTypes).toEqual(expected);
      expect(agencyTypes).toEqual(expected);
      expect(landlordTypes).not.toContain('booking.confirmed');
    });

    it('offers booking.confirmed and maintenance.created to HOST organisations', () => {
      const hostTypes = webhookEventOptionsForKind('HOST').map((e) => e.type);
      expect(hostTypes).toEqual(['booking.confirmed', 'maintenance.created']);
    });
  });

  describe('status and event labels + update payload', () => {
    it('maps delivery and endpoint statuses to clear labels and tones', () => {
      expect(deliveryStatusLabel('SUCCEEDED')).toEqual({ label: 'Delivered', tone: 'ok' });
      expect(deliveryStatusLabel('FAILED')).toEqual({ label: 'Failed', tone: 'warn' });
      expect(deliveryStatusLabel('PENDING')).toEqual({ label: 'Pending', tone: 'muted' });

      expect(endpointStatusLabel({ status: 'ACTIVE', disabledReason: null })).toEqual({
        label: 'Active',
        tone: 'ok',
      });
      expect(endpointStatusLabel({ status: 'DISABLED', disabledReason: 'FAILING' })).toEqual({
        label: 'Disabled (failing)',
        tone: 'warn',
      });
      expect(endpointStatusLabel({ status: 'DISABLED', disabledReason: 'OWNER' })).toEqual({
        label: 'Disabled',
        tone: 'muted',
      });
    });

    it('omits unchanged url on PATCH so events-only edits do not trigger step-up', () => {
      const options = webhookEventOptionsForKind('LANDLORD');
      const existing = {
        url: 'https://hooks.example.com/kodihq',
        description: 'Accounting',
        events: ['payment.received'],
      };
      const payload = buildUpdateWebhookPayload(
        existing,
        'https://hooks.example.com/kodihq',
        'Accounting',
        new Set(['payment.received', 'invoice.issued']),
        options,
      );
      expect(payload).toEqual({
        events: ['payment.received', 'invoice.issued'],
      });
      expect('url' in payload).toBe(false);

      expect(
        describeWebhookEvents(
          options.map((o) => o.type),
          options,
        ),
      ).toBe('All events (5)');
      expect(validateWebhookForm({ url: existing.url, description: '', selectedEvents: new Set() }))
        .toEqual({ events: 'Select at least one event.' });
    });
  });
});
