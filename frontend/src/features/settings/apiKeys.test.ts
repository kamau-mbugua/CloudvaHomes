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
  formatKeyPrefix,
  isActiveOrgOwner,
  publicApiDocsUrl,
  validateApiKeyForm,
} from './apiKeysRules';

const SAMPLE_GROUPS: PermissionGroup[] = [
  {
    group: 'portfolio',
    label: 'Properties & units',
    permissions: [
      { key: 'properties:view', label: 'View properties' },
      { key: 'units:view', label: 'View units' },
    ],
  },
  {
    group: 'tenants',
    label: 'Tenants',
    permissions: [
      { key: 'tenants:view', label: 'View tenants' },
      { key: 'tenancies:view', label: 'View tenancies (move-in / move-out)' },
    ],
  },
  {
    group: 'billing',
    label: 'Billing',
    permissions: [{ key: 'invoices:view', label: 'View invoices' }],
  },
  {
    group: 'money',
    label: 'Money',
    permissions: [{ key: 'payments:view', label: 'View payments' }],
  },
  {
    group: 'vacancies',
    label: 'Vacancies',
    permissions: [{ key: 'vacancies:view', label: 'View vacancies' }],
  },
  {
    group: 'maintenance',
    label: 'Maintenance',
    permissions: [{ key: 'maintenance:view', label: 'View maintenance requests' }],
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

describe('API keys scope grouping and default scopes', () => {
  it('ticks every offered scope across all groups by default and renders group headings and scope labels', () => {
    const defaults = defaultSelectedScopes(SAMPLE_GROUPS);
    const allKeys = allOfferedScopeKeys(SAMPLE_GROUPS);

    expect(allKeys).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'vacancies:view',
      'maintenance:view',
    ]);
    expect([...defaults]).toEqual(allKeys);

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
    // 6 group checkboxes + 8 individual scope checkboxes = 14 checked boxes.
    const checkedCount = (html.match(/checked=""/g) ?? []).length;
    expect(checkedCount).toBe(14);
  });

  it('describes full vs partial scope selections, validates form fields, and omits scopes on rename-only edits', () => {
    const allKeys = allOfferedScopeKeys(SAMPLE_GROUPS);
    expect(describeApiKeyScopes(allKeys, SAMPLE_GROUPS)).toBe('All read scopes (8)');
    expect(describeApiKeyScopes(['properties:view', 'payments:view'], SAMPLE_GROUPS)).toBe(
      'View properties, View payments',
    );
    expect(formatKeyPrefix('khq_abcd1234')).toBe('khq_abcd1234…');

    expect(validateApiKeyForm('  ', new Set(allKeys))).toEqual({ name: 'Give the API key a name.' });
    expect(validateApiKeyForm('Sync', new Set())).toEqual({ scopes: 'Select at least one scope.' });
    expect(validateApiKeyForm('Sync', new Set(['properties:view']))).toEqual({});

    const existing = { name: 'Old name', scopes: ['properties:view', 'payments:view'] };
    expect(
      buildUpdateApiKeyPayload(
        existing,
        'New name',
        new Set(['payments:view', 'properties:view']),
        SAMPLE_GROUPS,
      ),
    ).toEqual({ name: 'New name' });

    expect(
      buildUpdateApiKeyPayload(
        existing,
        'New name',
        new Set(['payments:view', 'tenants:view']),
        SAMPLE_GROUPS,
      ),
    ).toEqual({ name: 'New name', scopes: ['tenants:view', 'payments:view'] });

    expect(publicApiDocsUrl(undefined)).toBe('/api/public/v1/docs');
    expect(publicApiDocsUrl('/api/v1')).toBe('/api/public/v1/docs');
    expect(publicApiDocsUrl('https://api.kodihq.co.ke/api/v1')).toBe(
      'https://api.kodihq.co.ke/api/public/v1/docs',
    );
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
