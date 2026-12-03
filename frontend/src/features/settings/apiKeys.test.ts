import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api/client';
import type { PermissionGroup, Session } from '../../lib/auth/types';
import { settingsErrorMessage } from './api';
import { ApiKeysScopeFieldsets, ApiKeysSection } from './ApiKeysSection';
import {
  allOfferedScopeKeys,
  buildUpdateApiKeyPayload,
  defaultSelectedScopes,
  describeApiKeyScopes,
  formatAuditActorLabel,
  formatKeyPrefix,
  isActiveOrgOwner,
  publicApiDocsUrl,
  readScopeKeys,
  validateApiKeyForm,
} from './apiKeysRules';

const SAMPLE_GROUPS: PermissionGroup[] = [
  {
    group: 'portfolio',
    label: 'Properties & units',
    permissions: [
      { key: 'properties:view', label: 'View properties', access: 'read' },
      { key: 'units:view', label: 'View units', access: 'read' },
    ],
  },
  {
    group: 'tenants',
    label: 'Tenants',
    permissions: [
      { key: 'tenants:view', label: 'View tenants', access: 'read' },
      { key: 'tenancies:view', label: 'View tenancies (move-in / move-out)', access: 'read' },
    ],
  },
  {
    group: 'billing',
    label: 'Billing',
    permissions: [{ key: 'invoices:view', label: 'View invoices', access: 'read' }],
  },
  {
    group: 'money',
    label: 'Money',
    permissions: [
      { key: 'payments:view', label: 'View payments', access: 'read' },
      { key: 'payments:create', label: 'Add payments', access: 'write' },
    ],
  },
  {
    group: 'vacancies',
    label: 'Vacancies',
    permissions: [{ key: 'vacancies:view', label: 'View vacancies', access: 'read' }],
  },
  {
    group: 'maintenance',
    label: 'Maintenance',
    permissions: [
      { key: 'maintenance:view', label: 'View maintenance requests', access: 'read' },
      { key: 'maintenance:create', label: 'Add maintenance requests', access: 'write' },
    ],
  },
];

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    user: {
      id: 'user-1',
      firstName: 'Grace',
      lastName: 'Wanjiku',
      email: 'grace@example.com',
      phone: '+254712345678',
      isPlatformAdmin: false,
    },
    organizations: [
      { id: 'org-1', name: 'Kilimani Homes', kind: 'LANDLORD', roleName: 'Owner', isOwner: true },
      { id: 'org-2', name: 'Rift Agency', kind: 'AGENCY', roleName: 'Manager', isOwner: false },
    ],
    invitations: [],
    activeOrganization: { id: 'org-1', name: 'Kilimani Homes', kind: 'LANDLORD' },
    activePropertyId: null,
    properties: [],
    activeTenantId: null,
    activeLandlordId: null,
    permissions: ['settings:view', 'settings:update'],
    ownerOf: [],
    tenantOf: [],
    ...overrides,
  };
}

describe('API keys owner visibility', () => {
  it('shows the API keys section only when the signed-in person is an owner of the active organisation', () => {
    expect(isActiveOrgOwner(makeSession())).toBe(true);

    // Manager in org-2 (even though they are an Owner in org-1)
    expect(
      isActiveOrgOwner(
        makeSession({
          activeOrganization: { id: 'org-2', name: 'Rift Agency', kind: 'AGENCY' },
        }),
      ),
    ).toBe(false);

    // Non-owner staff with settings:update in org-1
    expect(
      isActiveOrgOwner(
        makeSession({
          organizations: [
            { id: 'org-1', name: 'Kilimani Homes', kind: 'LANDLORD', roleName: 'Manager', isOwner: false },
          ],
        }),
      ),
    ).toBe(false);

    expect(isActiveOrgOwner(makeSession({ activeOrganization: null }))).toBe(false);
    expect(isActiveOrgOwner(null)).toBe(false);

    // Non-owner renders nothing at all
    expect(renderToStaticMarkup(createElement(ApiKeysSection, { isOwner: false }))).toBe('');
  });
});

describe('API keys scope grouping, write-scope defaults, and labels', () => {
  it('ticks read scopes by default while leaving write scopes unticked and labelled "Can make changes"', () => {
    const defaults = defaultSelectedScopes(SAMPLE_GROUPS);
    const readOnlyKeys = readScopeKeys(SAMPLE_GROUPS);
    const allKeys = allOfferedScopeKeys(SAMPLE_GROUPS);

    expect(allKeys).toHaveLength(10);
    expect(readOnlyKeys).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'vacancies:view',
      'maintenance:view',
    ]);
    expect([...defaults]).toEqual(readOnlyKeys);
    expect(defaults.has('payments:create')).toBe(false);
    expect(defaults.has('maintenance:create')).toBe(false);

    const html = renderToStaticMarkup(
      createElement(ApiKeysScopeFieldsets, {
        groups: SAMPLE_GROUPS,
        selected: defaults,
        onChange: () => {},
      }),
    );

    for (const group of SAMPLE_GROUPS) {
      expect(html).toContain(group.label.replace(/&/g, '&amp;'));
      for (const perm of group.permissions) {
        expect(html).toContain(perm.label.replace(/&/g, '&amp;'));
      }
    }
    // Both write scopes show the "Can make changes" badge
    expect((html.match(/Can make changes/g) ?? []).length).toBe(2);

    // 4 pure-read group checkboxes (portfolio, tenants, billing, vacancies) + 8 read scope checkboxes = 12 checked;
    // Money & Maintenance groups have 1 read ticked + 1 write unticked (indeterminate, not checked).
    const checkedCount = (html.match(/checked=""/g) ?? []).length;
    expect(checkedCount).toBe(12);
  });

  it('summarises read-only vs write-capable keys, validates form fields, and omits scopes on rename-only edits', () => {
    const readOnlyKeys = readScopeKeys(SAMPLE_GROUPS);
    expect(describeApiKeyScopes(readOnlyKeys, SAMPLE_GROUPS)).toBe('All read scopes (8)');
    expect(describeApiKeyScopes([...readOnlyKeys, 'payments:create'], SAMPLE_GROUPS)).toBe(
      'All read scopes (8) · Can make changes: Add payments',
    );
    expect(describeApiKeyScopes(['properties:view', 'maintenance:create'], SAMPLE_GROUPS)).toBe(
      'View properties · Can make changes: Add maintenance requests',
    );
    expect(describeApiKeyScopes(['payments:create'], SAMPLE_GROUPS)).toBe(
      'Can make changes: Add payments',
    );
    expect(formatKeyPrefix('khq_abcd1234')).toBe('khq_abcd1234…');

    expect(validateApiKeyForm('  ', new Set(readOnlyKeys))).toEqual({ name: 'Give the API key a name.' });
    expect(validateApiKeyForm('Sync', new Set())).toEqual({ scopes: 'Select at least one scope.' });
    expect(validateApiKeyForm('Sync', new Set(['payments:create']))).toEqual({});

    const existing = { name: 'Old name', scopes: ['properties:view', 'payments:create'] };
    expect(
      buildUpdateApiKeyPayload(
        existing,
        'New name',
        new Set(['payments:create', 'properties:view']),
        SAMPLE_GROUPS,
      ),
    ).toEqual({ name: 'New name' });

    expect(
      buildUpdateApiKeyPayload(
        existing,
        'New name',
        new Set(['payments:create', 'tenants:view']),
        SAMPLE_GROUPS,
      ),
    ).toEqual({ name: 'New name', scopes: ['tenants:view', 'payments:create'] });

    expect(publicApiDocsUrl(undefined)).toBe('/api/public/v1/docs');
    expect(publicApiDocsUrl('/api/v1')).toBe('/api/public/v1/docs');
    expect(publicApiDocsUrl('https://api.kodihq.co.ke/api/v1')).toBe(
      'https://api.kodihq.co.ke/api/public/v1/docs',
    );
  });
});

describe('audit log actor label for API keys', () => {
  it('formats key-authored audit rows with creator name, key name, and prefix, and leaves human/system rows unchanged', () => {
    expect(
      formatAuditActorLabel({
        actorId: 'u-1',
        actor: { id: 'u-1', name: 'Olive Owner' },
        apiKey: { id: 'k-1', name: 'Accounting sync', prefix: 'khq_abcd1234' },
      }),
    ).toBe('Olive Owner · via API key Accounting sync (khq_abcd1234…)');

    expect(
      formatAuditActorLabel({
        actorId: 'u-1',
        actor: { id: 'u-1', name: 'Olive Owner' },
        apiKey: null,
      }),
    ).toBe('Olive Owner');

    expect(
      formatAuditActorLabel({
        actorId: null,
        actor: null,
        apiKey: null,
      }),
    ).toBe('System');
  });
});

describe('settingsErrorMessage with the API key codes', () => {
  const err = (code: string) => new ApiError({ status: 403, code, message: code });

  it('keeps the generic message for PERMISSION_DENIED (other settings pages use it)', () => {
    expect(settingsErrorMessage(err('PERMISSION_DENIED'))).toBe(
      'Your role does not allow this change.',
    );
  });

  it('explains OWNER_ONLY', () => {
    expect(settingsErrorMessage(err('OWNER_ONLY'))).toBe(
      'Only an organisation owner can manage API keys.',
    );
  });
});

describe('defaultSelectedScopes with opt-in read scopes (defaultOn: false)', () => {
  it('leaves out defaultOn: false scopes and keeps read scopes that omit defaultOn or set defaultOn: true', () => {
    const agencyGroups: PermissionGroup[] = [
      {
        group: 'landlords',
        label: 'Landlords (agencies)',
        permissions: [
          { key: 'remittances:view', label: 'View remittances', access: 'read', defaultOn: false },
        ],
      },
      ...SAMPLE_GROUPS,
      {
        group: 'applicants',
        label: 'Applicants & viewings',
        permissions: [
          {
            key: 'applicants:view',
            label: 'View enquiries, applicants and viewings',
            access: 'read',
            defaultOn: false,
          },
        ],
      },
    ];

    const defaults = defaultSelectedScopes(agencyGroups);
    expect([...defaults]).toEqual(readScopeKeys(SAMPLE_GROUPS));
    expect(defaults.has('applicants:view')).toBe(false);
    expect(defaults.has('remittances:view')).toBe(false);
    expect(defaults.has('payments:create')).toBe(false);

    const html = renderToStaticMarkup(
      createElement(ApiKeysScopeFieldsets, {
        groups: agencyGroups,
        selected: defaults,
        onChange: () => {},
      }),
    );
    expect(html).toContain('View enquiries, applicants and viewings');
    expect(html).toContain('View remittances');
  });

  it('keeps "All read scopes" for keys made before opt-in scopes existed and names opt-in scopes', () => {
    const withOptIn: PermissionGroup[] = [
      ...SAMPLE_GROUPS,
      {
        group: 'applicants',
        label: 'Applicants & viewings',
        permissions: [
          {
            key: 'applicants:view',
            label: 'View enquiries, applicants and viewings',
            access: 'read',
            defaultOn: false,
          },
        ],
      },
    ];
    const standard = readScopeKeys(SAMPLE_GROUPS);

    // A key made with the default scopes, before applicants:view existed.
    expect(describeApiKeyScopes(standard, withOptIn)).toBe('All read scopes (8)');
    expect(describeApiKeyScopes([...standard, 'payments:create'], withOptIn)).toBe(
      'All read scopes (8) · Can make changes: Add payments',
    );
    // The opt-in scope is always named, because it carries personal data.
    expect(describeApiKeyScopes([...standard, 'applicants:view'], withOptIn)).toBe(
      'All read scopes (8), View enquiries, applicants and viewings',
    );
    expect(describeApiKeyScopes(['properties:view', 'applicants:view'], withOptIn)).toBe(
      'View properties, View enquiries, applicants and viewings',
    );
  });
});
