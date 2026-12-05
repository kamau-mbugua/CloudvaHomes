import type { ReactNode } from 'react';
import {
  BellIcon, CashIcon, ChartIcon, FolderIcon, HomeIcon, InvoiceIcon, PersonIcon, ReceiptIcon, WrenchIcon,
} from '../../app/icons';
import { hasCurrentOwnership, type TenancyKind } from '../portfolio/estate';

export interface TenantMenuItem {
  to: string;
  label: string;
  end?: boolean;
  icon: ReactNode;
}

const FUND_STATEMENTS_ITEM: TenantMenuItem = {
  to: '/tenant/funds',
  label: 'Fund statements',
  icon: <ChartIcon />,
};

const VISITORS_ITEM: TenantMenuItem = {
  to: '/tenant/visitors',
  label: 'Visitors',
  icon: <PersonIcon />,
};

/** The tenant menu, in the order the design fixes. */
export const TENANT_MENU: TenantMenuItem[] = [
  { to: '/tenant', label: 'Dashboard', end: true, icon: <HomeIcon /> },
  { to: '/tenant/invoices', label: 'Invoices', icon: <InvoiceIcon /> },
  { to: '/tenant/statement', label: 'Statement', icon: <ReceiptIcon /> },
  { to: '/tenant/payments', label: 'Payments', icon: <CashIcon /> },
  { to: '/tenant/requests', label: 'Maintenance', icon: <WrenchIcon /> },
  { to: '/tenant/documents', label: 'Documents', icon: <FolderIcon /> },
  { to: '/tenant/notices', label: 'Notices', icon: <BellIcon /> },
  { to: '/tenant/profile', label: 'My profile', icon: <PersonIcon /> },
];

/**
 * Adds "Fund statements" right after "Statement" only when the account currently owns at least
 * one estate or sectional unit (`OWNERSHIP` in `ACTIVE` or `NOTICE`).
 */
export function tenantMenuFor(
  tenancies?: readonly { kind?: TenancyKind | string | null; status?: string | null }[] | null,
  options?: { visitorPassesEnabled?: boolean },
): TenantMenuItem[] {
  let items = TENANT_MENU;
  if (hasCurrentOwnership(tenancies)) {
    const idx = items.findIndex((m) => m.to === '/tenant/statement');
    items =
      idx === -1
        ? [...items, FUND_STATEMENTS_ITEM]
        : [...items.slice(0, idx + 1), FUND_STATEMENTS_ITEM, ...items.slice(idx + 1)];
  }
  if (options?.visitorPassesEnabled) {
    const idx = items.findIndex((m) => m.to === '/tenant/requests');
    items =
      idx === -1
        ? [...items, VISITORS_ITEM]
        : [...items.slice(0, idx + 1), VISITORS_ITEM, ...items.slice(idx + 1)];
  }
  return items;
}
