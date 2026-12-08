import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { PageMeta } from '../../lib/api/types';
import { saveBlob } from '../../lib/files';
import type { InvoiceDetail, Invoice } from '../billing/types';
import { mpesaErrorMessage } from '../mpesa/api';
import { unwrap, unwrapList } from '../payments/rules';
import type { Payment, Statement } from '../payments/types';
import type { Upload } from '../uploads/api';
import type {
  ActivityItem,
  ConsolidatedOverview,
  MonthlyPoint,
  PortalEstateDocument,
  PortalFund,
  PortalFundStatement,
  TenantNotice,
  TenantOverview,
  UnitStatement,
} from './types';

/**
 * Reads, PDF downloads and error messages for the tenant portal. Only
 * `/api/v1/tenant/accounts/:id/*` is called; every key starts with `tenant-portal` and the
 * account, so a payment refreshes everything of that account at once.
 */

export const keys = {
  all: ['tenant-portal'] as const,
  account: (tenantId: string) => ['tenant-portal', tenantId] as const,
};

/** One home's inspections as the Documents page lists them. */
export const tenantInspectionsKey = (tenantId: string, tenancyId: string) =>
  ['tenant', tenantId, 'inspections', tenancyId] as const;

/** The dashboard's to-do view of the same inspections (another shape, so its own key —
 * nested under the list's key so refreshing the list refreshes it too). */
export const inspectionTodoKey = (tenantId: string, tenancyId: string) =>
  [...tenantInspectionsKey(tenantId, tenancyId), 'todo'] as const;

const base = (tenantId: string) => `/tenant/accounts/${encodeURIComponent(tenantId)}`;

export function useTenantOverview(tenantId: string) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'overview'],
    queryFn: () => api.get<unknown>(base(tenantId)).then((body) => unwrap<TenantOverview>(body)),
  });
}

/** Every home across every landlord/agency (tenant portal redesign). */
export function useConsolidatedOverview() {
  return useQuery({
    queryKey: [...keys.all, 'overview'],
    queryFn: () => api.get<unknown>('/tenant/accounts/overview').then((body) => unwrap<ConsolidatedOverview>(body)),
  });
}

/** Billed vs paid per month, for all homes or one. */
export function useTenantMonthly(months: 6 | 12, tenancyId?: string) {
  return useQuery({
    queryKey: [...keys.all, 'monthly', months, tenancyId ?? null],
    queryFn: () => api.get<unknown>('/tenant/accounts/overview/monthly', { months, tenancyId }).then((body) => unwrapList<MonthlyPoint>(body)),
  });
}

/** Latest payments, invoices, rent changes and notices, for all homes or one. */
export function useTenantActivity(limit: number, tenancyId?: string) {
  return useQuery({
    queryKey: [...keys.all, 'activity', limit, tenancyId ?? null],
    queryFn: () => api.get<unknown>('/tenant/accounts/overview/activity', { limit, tenancyId }).then((body) => unwrapList<ActivityItem>(body)),
  });
}

/** The tenant's notices, paged; `tenantId` narrows to one landlord account. */
export function useTenantNotices(page: number, tenantId?: string) {
  return useQuery({
    queryKey: [...keys.all, 'notices', page, tenantId ?? null],
    queryFn: () => api.get<unknown>('/tenant/notices', { page: page > 1 ? page : undefined, tenantId }).then((body) => readPage<TenantNotice>(body)),
    placeholderData: keepPreviousData,
  });
}

/** `{ data, meta }` from a paged list; a bare array reads as one page. */
function readPage<T>(body: unknown): { rows: T[]; meta: PageMeta | undefined } {
  const meta = body && typeof body === 'object' && 'meta' in body ? (body as { meta?: PageMeta }).meta : undefined;
  return { rows: unwrapList<T>(body), meta };
}

/** Paged (the contract gives `?status&page`). */
export function useTenantInvoices(tenantId: string, filter: { status?: string; page?: number; tenancyId?: string }) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'invoices', filter],
    queryFn: () => api.get<unknown>(`${base(tenantId)}/invoices`, { status: filter.status, tenancyId: filter.tenancyId, page: filter.page && filter.page > 1 ? filter.page : undefined })
      .then((body) => readPage<Invoice>(body)),
    placeholderData: keepPreviousData,
  });
}

export function useTenantInvoice(tenantId: string, invoiceId: string) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'invoices', 'detail', invoiceId],
    queryFn: () => api.get<unknown>(`${base(tenantId)}/invoices/${encodeURIComponent(invoiceId)}`).then((body) => unwrap<InvoiceDetail>(body)),
  });
}

export function useTenantStatement(tenantId: string, range: { from?: string; to?: string }, enabled = true) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'statement', range],
    queryFn: () => api.get<unknown>(`${base(tenantId)}/statement`, range).then((body) => unwrap<Statement>(body)),
    enabled,
  });
}

export function useTenantUnitStatement(
  tenantId: string,
  tenancyId: string,
  range: { from?: string; to?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'unit-statement', tenancyId, range],
    queryFn: () =>
      api
        .get<unknown>(`${base(tenantId)}/tenancies/${encodeURIComponent(tenancyId)}/statement`, range)
        .then((body) => unwrap<UnitStatement>(body)),
    enabled: enabled && Boolean(tenantId) && Boolean(tenancyId),
  });
}

export function useTenantFunds(tenantId: string, enabled = true) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'funds'],
    queryFn: () =>
      api.get<unknown>(`${base(tenantId)}/funds`).then((body) => unwrapList<PortalFund>(body)),
    enabled: enabled && Boolean(tenantId),
  });
}

export function useTenantFundStatement(
  tenantId: string,
  fundId: string,
  range: { from?: string; to?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'fund-statement', fundId, range],
    queryFn: () =>
      api
        .get<unknown>(`${base(tenantId)}/funds/${encodeURIComponent(fundId)}/statement`, range)
        .then((body) => unwrap<PortalFundStatement>(body)),
    enabled: enabled && Boolean(tenantId) && Boolean(fundId),
  });
}

export function useTenantEstateDocuments(tenantId: string, enabled = true) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'documents'],
    queryFn: () =>
      api
        .get<unknown>(`${base(tenantId)}/documents`)
        .then((body) => unwrapList<PortalEstateDocument>(body)),
    enabled: enabled && Boolean(tenantId),
  });
}

/** Paged; only `page` is sent (the server's default page size). */
export function useTenantPayments(tenantId: string, page = 1) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'payments', { page }],
    queryFn: () => api.get<unknown>(`${base(tenantId)}/payments`, { page: page > 1 ? page : undefined }).then((body) => readPage<Payment>(body)),
    placeholderData: keepPreviousData,
  });
}

import type { TenantRequestStage } from './requestProgress';

export interface TenantMaintenanceRequestItem {
  id: string;
  number: string;
  title: string;
  description: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CANCELLED';
  createdAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
  property: { id: string; name: string };
  unit: { id: string; number: string };
  photoUploadIds: string[];
  stage: TenantRequestStage;
  vendorName: string | null;
  targetAt: string | null;
  late: boolean | null;
  rating: { stars: number; comment: string | null; ratedAt: string } | null;
  canRate: boolean;
}

export function useTenantRequests(tenantId: string, page = 1) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'requests', { page }],
    queryFn: () =>
      api
        .get<unknown>(`${base(tenantId)}/requests`, { page: page > 1 ? page : undefined })
        .then((body) => readPage<TenantMaintenanceRequestItem>(body)),
    placeholderData: keepPreviousData,
  });
}

export async function uploadTenantPhoto(tenantId: string, file: File): Promise<Upload> {
  const body = await api.upload<unknown>(`${base(tenantId)}/uploads`, { file });
  return unwrap<Upload>(body);
}

export async function createTenantRequest(
  tenantId: string,
  dto: {
    unitId?: string;
    category?: string;
    priority?: string;
    title: string;
    description: string;
    photoUploadIds?: string[];
  },
): Promise<TenantMaintenanceRequestItem> {
  const body = await api.post<unknown>(`${base(tenantId)}/requests`, dto);
  return unwrap<TenantMaintenanceRequestItem>(body);
}

export async function rateTenantRequest(
  tenantId: string,
  requestId: string,
  dto: { stars: number; comment?: string },
): Promise<TenantMaintenanceRequestItem> {
  const body = await api.post<unknown>(
    `${base(tenantId)}/requests/${encodeURIComponent(requestId)}/rating`,
    dto,
  );
  return unwrap<TenantMaintenanceRequestItem>(body);
}

export async function downloadTenantInvoice(tenantId: string, invoice: { id: string; number: string }): Promise<void> {
  saveBlob(await api.blob(`${base(tenantId)}/invoices/${encodeURIComponent(invoice.id)}/pdf`), `${invoice.number || 'invoice'}.pdf`, 'application/pdf');
}

export async function downloadTenantReceipt(tenantId: string, payment: { id: string; number: string }): Promise<void> {
  saveBlob(await api.blob(`${base(tenantId)}/payments/${encodeURIComponent(payment.id)}/receipt`), `${payment.number || 'receipt'}.pdf`, 'application/pdf');
}

export async function downloadTenantStatement(tenantId: string, code: string | undefined, range: { from?: string; to?: string }): Promise<void> {
  const blob = await api.blob(`${base(tenantId)}/statement/pdf`, range);
  const span = range.from || range.to ? `-${range.from ?? 'start'}-to-${range.to ?? 'today'}` : '';
  saveBlob(blob, `Statement-${code || 'tenant'}${span}.pdf`, 'application/pdf');
}

export async function downloadTenantUnitStatement(
  tenantId: string,
  tenancyId: string,
  unitNumber: string | undefined,
  range: { from?: string; to?: string },
): Promise<void> {
  const blob = await api.blob(
    `${base(tenantId)}/tenancies/${encodeURIComponent(tenancyId)}/statement/pdf`,
    range,
  );
  const span = range.from || range.to ? `-${range.from ?? 'start'}-to-${range.to ?? 'today'}` : '';
  saveBlob(blob, `Unit-statement-${unitNumber || 'unit'}${span}.pdf`, 'application/pdf');
}

export async function downloadTenantFundStatement(
  tenantId: string,
  fundId: string,
  fundName: string,
  range: { from?: string; to?: string },
): Promise<void> {
  const blob = await api.blob(
    `${base(tenantId)}/funds/${encodeURIComponent(fundId)}/statement/pdf`,
    range,
  );
  const safeName = fundName.replace(/[^A-Za-z0-9_-]+/g, '-');
  saveBlob(blob, `Fund-statement-${safeName || 'fund'}.pdf`, 'application/pdf');
}

export async function downloadTenantEstateDocument(
  tenantId: string,
  doc: { id: string; title: string; contentType: string },
): Promise<void> {
  const blob = await api.blob(`${base(tenantId)}/documents/${encodeURIComponent(doc.id)}/file`);
  const ext =
    doc.contentType === 'application/pdf'
      ? 'pdf'
      : doc.contentType === 'image/png'
        ? 'png'
        : doc.contentType === 'image/webp'
          ? 'webp'
          : 'jpg';
  const safeTitle = doc.title.replace(/[^A-Za-z0-9_-]+/g, '-');
  saveBlob(blob, `${safeTitle || 'document'}.${ext}`, blob.type || doc.contentType);
}

/** Phase 23: a payment history certificate (last 12 months) with a code anyone can check. */
export async function downloadPaymentCertificate(tenantId: string, code: string | undefined): Promise<void> {
  const blob = await api.blob(`${base(tenantId)}/payment-certificate/pdf`, { months: 12 });
  saveBlob(blob, `Payment-history-${code || 'tenant'}.pdf`, 'application/pdf');
}

export async function downloadTenantLeasePdf(
  tenantId: string,
  tenancy: { id: string },
): Promise<void> {
  const blob = await api.blob(
    `${base(tenantId)}/tenancies/${encodeURIComponent(tenancy.id)}/lease/pdf`,
  );
  saveBlob(blob, `Lease-${tenancy.id.slice(0, 8)}.pdf`, 'application/pdf');
}

export async function downloadTenantSignedLease(
  tenantId: string,
  tenancy: { id: string },
): Promise<void> {
  const blob = await api.blob(
    `${base(tenantId)}/tenancies/${encodeURIComponent(tenancy.id)}/lease-document`,
  );
  const ext = blob.type === 'application/pdf' ? 'pdf' : 'jpg';
  saveBlob(blob, `Signed-Lease-${tenancy.id.slice(0, 8)}.${ext}`, blob.type);
}

export interface TenantCompletedAddendum {
  id: string;
  mode?: 'E_SIGN' | 'PAPER';
  title: string;
  effectiveDate: string | null;
  countersignedAt: string | null;
  signedUploadedAt?: string | null;
}

export function useTenantCompletedAddenda(tenantId: string, tenancyId: string, enabled = true) {
  return useQuery({
    queryKey: [...keys.account(tenantId), 'addenda', tenancyId],
    enabled: Boolean(tenantId && tenancyId && enabled),
    queryFn: () =>
      api
        .get<unknown>(
          `${base(tenantId)}/tenancies/${encodeURIComponent(tenancyId)}/addenda`,
        )
        .then((body) => unwrap<TenantCompletedAddendum[]>(body)),
  });
}

export async function downloadTenantAddendumPdf(
  tenantId: string,
  tenancyId: string,
  addendum: { id: string; title: string },
): Promise<void> {
  const blob = await api.blob(
    `${base(tenantId)}/tenancies/${encodeURIComponent(tenancyId)}/addenda/${encodeURIComponent(addendum.id)}/pdf`,
  );
  const slug = addendum.title.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || addendum.id.slice(0, 8);
  const ext =
    blob.type === 'application/pdf'
      ? 'pdf'
      : blob.type === 'image/png'
        ? 'png'
        : blob.type === 'image/webp'
          ? 'webp'
          : 'jpg';
  saveBlob(blob, `Signed-Addendum-${slug}.${ext}`, blob.type || 'application/pdf');
}

export const payPath = (tenantId: string) => `${base(tenantId)}/pay`;
export const payStatusPath = (tenantId: string, stkId: string) => `${base(tenantId)}/pay/${encodeURIComponent(stkId)}`;

/**
 * The tenant portal's wording. Written for a tenant, not for staff: no "check the Daraja
 * keys", and a 404 means "not yours" rather than "deleted".
 */
export function tenantErrorMessage(error: unknown, orgName = 'your landlord'): string {
  if (error instanceof ApiError) {
    if (error.code === 'TENANCY_ARCHIVED') {
      return (
        error.message ||
        `This home was archived 12 months after you moved out. Contact ${orgName} for your records.`
      );
    }
    if (error.status === 404 || error.code === 'NOT_FOUND') {
      return `We couldn’t find this for your account. If you think it should be here, contact ${orgName}.`;
    }
    switch (error.code) {
      case 'NO_MPESA':
        return `${orgName} hasn’t set up paying in the app for your home yet. Pay with M-Pesa using the paybill details under “How to pay”.`;
      case 'NOTHING_DUE':
        return 'You don’t owe anything right now.';
      case 'DARAJA_NOT_CONFIGURED':
      case 'DARAJA_ERROR':
        return 'M-Pesa couldn’t send the prompt just now. Try again in a minute, or pay with the paybill details under “How to pay”.';
      case 'IDEMPOTENCY_MISMATCH':
        return 'This payment was already started with different details. Close this and start again.';
      case 'PERMISSION_DENIED':
      case 'FORBIDDEN':
        return `Your account can’t open this. If you think it should, contact ${orgName}.`;
      default:
        return mpesaErrorMessage(error);
    }
  }
  return mpesaErrorMessage(error);
}
