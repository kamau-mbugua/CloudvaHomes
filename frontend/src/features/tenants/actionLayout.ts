import type { TenancyKind, TenancyStatus, TenantStatus } from '../portfolio/types';

/**
 * Which tenancy actions are buttons and which go in the "More" menu. At most two buttons —
 * the next step in the tenancy's life — so the row stays readable; everything else, and
 * delete last, lives in the menu.
 */

export type TenancyAction =
  | 'notice'
  | 'changeNotice'
  | 'withdrawNotice'
  | 'waiveShortNotice'
  | 'noticePeriod'
  | 'moveOut'
  | 'finalBill'
  | 'unitStatement'
  | 'leasePdf'
  | 'attachLease'
  | 'moveInInvoice'
  | 'inspectIn'
  | 'inspectOut'
  | 'renew'
  | 'rentChange'
  | 'delete';

export interface ActionPermissions {
  view: boolean;
  update: boolean;
  delete: boolean;
  invoice: boolean;
  invoiceView?: boolean;
}

export function tenancyActionLayout(
  status: TenancyStatus,
  can: ActionPermissions,
  opts: {
    kind?: TenancyKind;
    hasSignedLease?: boolean;
    pendingRentChanges?: number;
    shortNotice?: boolean;
    finalBillDone?: boolean;
  } = {},
): { buttons: TenancyAction[]; menu: TenancyAction[] } {
  if (opts.kind === 'OWNERSHIP') {
    const ownerButtons: TenancyAction[] = [];
    if (can.view && can.invoiceView) ownerButtons.push('unitStatement');
    if (can.invoice && status === 'ENDED' && !opts.finalBillDone) ownerButtons.push('finalBill');
    return { buttons: ownerButtons, menu: can.delete ? ['delete'] : [] };
  }
  const live = status === 'ACTIVE' || status === 'NOTICE';
  const buttons: TenancyAction[] = [];
  const menu: TenancyAction[] = [];

  if (can.update && status === 'ACTIVE') buttons.push('notice', 'moveOut');
  if (can.update && status === 'NOTICE') {
    buttons.push('moveOut', 'changeNotice');
    menu.push('withdrawNotice');
  }
  if (can.invoice && status === 'ENDED' && !opts.finalBillDone) {
    buttons.push('finalBill');
  }
  if (can.view && can.invoiceView) menu.push('unitStatement');
  // Short notice (phase 14): rent in lieu runs on, even after move-out, until waived.
  if (can.update && status !== 'ACTIVE' && opts.shortNotice) menu.push('waiveShortNotice');
  if (can.view) menu.push('leasePdf');
  if (can.update || (can.view && opts.hasSignedLease)) menu.push('attachLease');
  // Inspections: move-in any time; move-out once the tenant is leaving or has left.
  if (can.view) menu.push('inspectIn');
  if (can.view && status !== 'ACTIVE') menu.push('inspectOut');
  // Renewing or re-pricing is for tenants who are staying; under notice, only to cancel a
  // change scheduled earlier.
  if (can.update && status === 'ACTIVE') menu.push('renew', 'rentChange');
  if (can.update && status === 'NOTICE' && (opts.pendingRentChanges ?? 0) > 0) menu.push('rentChange');
  if (can.update && live) menu.push('noticePeriod');
  if (can.invoice && live) menu.push('moveInInvoice');
  if (can.delete) menu.push('delete');

  return { buttons, menu };
}

/** The main button on a tenant's page: take their money if they live here, else move them in. */
export function tenantPrimaryAction(status: TenantStatus): 'recordPayment' | 'moveIn' {
  return status === 'CURRENT' ? 'recordPayment' : 'moveIn';
}
