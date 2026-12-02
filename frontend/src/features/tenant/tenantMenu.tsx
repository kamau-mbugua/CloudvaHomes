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
): TenantMenuItem[] {
  if (!hasCurrentOwnership(tenancies)) return TENANT_MENU;
  const idx = TENANT_MENU.findIndex((m) => m.to === '/tenant/statement');
  if (idx === -1) return [...TENANT_MENU, FUND_STATEMENTS_ITEM];
  return [
    ...TENANT_MENU.slice(0, idx + 1),
    FUND_STATEMENTS_ITEM,
    ...TENANT_MENU.slice(idx + 1),
  ];
}
