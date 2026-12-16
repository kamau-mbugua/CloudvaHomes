import { useQuery } from '@tanstack/react-query';
import { getAllPages } from '../../lib/api/allPages';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import type {
  CatalogueItem,
  EstateDocument,
  Fund,
  Landlord,
  LevyStatus,
  LevySummary,
  Property,
  Unit,
} from './types';

/**
 * Query keys, shared reads and error messages for the portfolio screens (properties,
 * units, unit setup, tenants, tenancies, landlords).
 *
 * Keys start with the resource, so `invalidateQueries({ queryKey: keys.units })` refreshes
 * every list, filter and detail of it. A change that moves occupancy (a move-in, notice,
 * move-out) touches units, properties, tenants and tenancies at once — see `afterTenancyChange`.
 */
export const keys = {
  landlords: ['landlords'] as const,
  properties: ['properties'] as const,
  units: ['units'] as const,
  tenants: ['tenants'] as const,
  tenancies: ['tenancies'] as const,
  funds: ['funds'] as const,
  levies: ['levies'] as const,
  estateDocuments: ['estate-documents'] as const,
  catalogue: (kind: CatalogueKind) => ['catalogue', kind] as const,
};

/** Every key a tenancy change can make stale. */
export const OCCUPANCY_KEYS = [keys.units, keys.properties, keys.tenants, keys.tenancies];

export type CatalogueKind = 'unit-categories' | 'unit-types' | 'unit-features';

/** Options lists are "the first 100" — enough for a picker; the contract's page size cap. */
export const OPTIONS_PAGE_SIZE = 100;

export function useCatalogue(kind: CatalogueKind, enabled = true) {
  return useQuery({
    queryKey: keys.catalogue(kind),
    queryFn: () => api.get<DataEnvelope<CatalogueItem[]>>(`/${kind}`).then((r) => r.data),
    enabled,
    staleTime: 60_000,
  });
}

/** Properties for pickers and filters (`GET /properties?pageSize=100`). */
export function usePropertyOptions(enabled = true) {
  return useQuery({
    queryKey: [...keys.properties, 'options'],
    queryFn: () => api.get<PageEnvelope<Property>>('/properties', { pageSize: OPTIONS_PAGE_SIZE }),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Every property, landlord or unit — not just the first 100 — for CSV imports, which match
 * the names in the file against what already exists. Pickers keep the *Options hooks.
 */
export function useAllProperties(enabled = true) {
  return useQuery({
    queryKey: [...keys.properties, 'all'],
    queryFn: () => getAllPages<Property>('/properties'),
    enabled,
    staleTime: 30_000,
  });
}

export function useAllLandlords(enabled = true) {
  return useQuery({
    queryKey: [...keys.landlords, 'all'],
    queryFn: () => getAllPages<Landlord>('/landlords'),
    enabled,
    staleTime: 30_000,
  });
}

export function useAllUnits(enabled = true) {
  return useQuery({
    queryKey: [...keys.units, 'all'],
    queryFn: () => getAllPages<Unit>('/units'),
    enabled,
    staleTime: 30_000,
  });
}

/** Landlords for the property sheet's picker and the properties filter (agencies only). */
export function useLandlordOptions(enabled = true) {
  return useQuery({
    queryKey: [...keys.landlords, 'options'],
    queryFn: () => api.get<PageEnvelope<Landlord>>('/landlords', { pageSize: OPTIONS_PAGE_SIZE }),
    enabled,
    staleTime: 30_000,
  });
}

/** Active (or all) funds for an estate or sectional property (`GET /funds?propertyId=`). */
export function usePropertyFunds(
  propertyId: string,
  opts: { enabled?: boolean; status?: 'ACTIVE' | 'INACTIVE' } = {},
) {
  const { enabled = true, status } = opts;
  return useQuery({
    queryKey: [...keys.funds, { propertyId, status }],
    queryFn: () =>
      api
        .get<DataEnvelope<Fund[]>>('/funds', { propertyId, ...(status ? { status } : {}) })
        .then((r) => r.data),
    enabled: enabled && Boolean(propertyId),
    staleTime: 20_000,
  });
}

/** Special levies for an estate or sectional property (`GET /levies?propertyId=`). */
export function usePropertyLevies(
  propertyId: string,
  opts: { enabled?: boolean; status?: LevyStatus } = {},
) {
  const { enabled = true, status } = opts;
  return useQuery({
    queryKey: [...keys.levies, { propertyId, status }],
    queryFn: () =>
      api
        .get<DataEnvelope<LevySummary[]>>('/levies', { propertyId, ...(status ? { status } : {}) })
        .then((r) => r.data),
    enabled: enabled && Boolean(propertyId),
    staleTime: 20_000,
  });
}

/** Shared documents for an estate or sectional property (`GET /estate-documents?propertyId=`). */
export function useEstateDocuments(propertyId: string, enabled = true) {
  return useQuery({
    queryKey: [...keys.estateDocuments, { propertyId }],
    queryFn: () =>
      api
        .get<DataEnvelope<EstateDocument[]>>('/estate-documents', { propertyId })
        .then((r) => r.data),
    enabled: enabled && Boolean(propertyId),
    staleTime: 20_000,
  });
}

/**
 * The full ID number for a tenant or landlord (`GET /tenants/:id/id-number`, audited
 * server-side). The contract shows `{ idNumber }`; accepted with or without the usual
 * `data` envelope.
 */
export async function fetchIdNumber(
  resource: 'tenants' | 'landlords' | 'applicants',
  id: string,
): Promise<string> {
  const body = await api.get<{ data?: { idNumber?: string }; idNumber?: string }>(`/${resource}/${id}/id-number`);
  const value = body.data?.idNumber ?? body.idNumber;
  if (!value) throw new Error('No ID number was returned.');
  return value;
}

/** A tenant code ("T00012") or landlord code inside a server message, to name the clash. */
function codeIn(message: string): string | null {
  return /\b[TL]\d{4,}\b/.exec(message)?.[0] ?? null;
}

/**
 * Plain-English messages for the portfolio error codes. The server's own message is the
 * fallback, so a new code still reads sensibly.
 */
export function portfolioErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'AGENCY_ONLY':
        return 'Landlords are only kept by agencies. This organisation is a landlord’s own.';
      case 'CODE_TAKEN':
        return 'Another property already uses this code. Choose a different one.';
      case 'NUMBER_TAKEN':
        return 'That unit number is already used in this property.';
      case 'PHONE_TAKEN': {
        const code = codeIn(error.message);
        return code ? `Another tenant (${code}) already uses this phone number.` : 'Another tenant already uses this phone number.';
      }
      case 'ID_NUMBER_TAKEN': {
        const code = codeIn(error.message);
        return code ? `This ID number is already on file for ${code}.` : 'This ID number is already on file for someone else.';
      }
      case 'NAME_TAKEN':
        return 'That name is already used. Choose a different one.';
      case 'IN_USE':
        return 'Units still use this. Change those units first, then delete it.';
      case 'LANDLORD_HAS_PROPERTIES':
        return 'This landlord still has properties. Move or delete them first, or mark the landlord inactive instead.';
      case 'PROPERTY_HAS_UNITS':
        return 'This property still has units. Delete them first, or mark the property inactive instead.';
      case 'UNIT_HAS_HISTORY':
        return 'This unit has tenancy history, so it cannot be deleted. Mark it inactive instead.';
      case 'TENANT_HAS_HISTORY':
        return 'This tenant has tenancy history, so they cannot be deleted.';
      case 'UNIT_OCCUPIED':
        return 'This unit has a current tenant. Move them out first.';
      case 'UNIT_INACTIVE':
        return 'This unit is inactive. Make it active before moving someone in.';
      case 'TENANCY_INVOICED':
        return 'This tenancy has invoices, so it can’t be deleted. To end it, use Move out.';
      case 'TENANCY_ENDED':
        return 'This tenancy has already ended and cannot be changed.';
      case 'PROPERTY_HAS_OWNERS':
        return 'This property still has current unit owners. End those ownerships before changing it to Rental.';
      case 'PROPERTY_HAS_OWNER_CHARGES':
        return 'This property still has charges billed to owners. Change or remove those charges before switching to Rental.';
      case 'PROPERTY_HAS_FUNDS':
        return 'This property still has active funds. Archive those funds before switching to Rental.';
      case 'FUND_IN_USE':
        return 'This fund is still used by a current budget, an active charge type, or an open special levy.';
      case 'FUND_ARCHIVED':
        return 'This fund is archived and cannot be changed.';
      case 'LEVY_NOT_DRAFT':
        return 'Only draft levies can be edited or deleted.';
      case 'LEVY_ALREADY_ISSUED':
        return 'This levy has already been issued or cancelled.';
      case 'LEVY_NOT_ISSUED':
        return 'Only an issued levy can be cancelled.';
      case 'LEVY_CHARGE':
        return 'This charge belongs to a special levy and is managed from the property’s Funds & levies tab.';
      case 'UNIT_HAS_OWNER':
        return 'This unit already has a current owner. End the current ownership first.';
      case 'OWNERSHIP_TENANCY':
        return 'That action only applies to tenants living in a unit, not to unit ownership.';
      case 'PERMISSION_DENIED':
        return 'Your role does not allow this change.';
      case 'NOT_FOUND':
        return 'It no longer exists, or you do not have access to it.';
      default:
        return error.requestId && error.status >= 500 ? `${error.message} (ref ${error.requestId})` : error.message;
    }
  }
  return 'Something went wrong. Try again.';
}
