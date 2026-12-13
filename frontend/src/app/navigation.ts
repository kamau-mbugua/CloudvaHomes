/**
 * The org app's (`/app`) navigation model — pure data and pure functions, no React and no
 * router, so the matching rules can be tested without mounting anything.
 *
 * One model drives the sidebar, the command palette, the routes and the top-bar title, so
 * the four can never disagree about what exists or where it lives.
 *
 * Structure follows docs/specs §6.3. `phase` is the delivery phase (§9) that builds the
 * screen; until then every entry routes to a placeholder that says so. `permission`
 * decides who sees the entry (`filterNav`) and who may open the page (`RequirePermission`).
 * `orgKinds` on a group limits it to some kinds of organisation: a landlord's own
 * organisation has no landlords to manage, so that whole group is for agencies only.
 */

import type { OrgKind } from '../lib/auth/types';

export type GroupId =
  | 'dashboard'
  | 'stays'
  | 'landlords'
  | 'properties'
  | 'tenants'
  | 'billing'
  | 'money'
  | 'expenses'
  | 'reports'
  | 'accounting'
  | 'settings'
  // The platform admin area (`/admin`, phase 8 & 11).
  | 'admin-overview'
  | 'admin-organizations'
  | 'admin-people'
  | 'admin-billing'
  | 'admin-reports'
  | 'admin-platform'
  | 'admin-plans'
  | 'admin-invoices'
  | 'admin-settings';

/** Live counts the menu can show beside an entry, keyed by what they count. */
export type NavBadge = 'unmatchedInbound';

export interface NavEntry {
  label: string;
  to: string;
  /** Delivery phase that builds this screen, e.g. "2" or "6b". */
  phase: string;
  /** One line shown under the title and in the command palette. */
  hint: string;
  /** The same line for host organisations, when the shared page means something else to them. */
  hostHint?: string;
  /** The title host organisations see, when the shared page has another name for them. */
  hostLabel?: string;
  /**
   * The permission needed to see this page (`resource:action`). Absent = anyone signed in
   * to an organisation (the dashboard), unless `anyPermission` is set. Hiding is a courtesy;
   * the API enforces it.
   */
  permission?: string;
  /** Visible when the caller holds at least one of these permissions (e.g. `/app/approvals`). */
  anyPermission?: readonly string[];
  /** Present when only these kinds of organisation have this entry. Absent = inherits group. */
  orgKinds?: OrgKind[];
  /**
   * Match only this exact path, never its children. For `/app`, which is a prefix of
   * every other page and would otherwise light up for any unknown address.
   */
  exact?: boolean;
  /** A live count shown beside the entry (e.g. M-Pesa transactions waiting to be matched). */
  badge?: NavBadge;
}

export interface NavGroup {
  id: GroupId;
  label: string;
  /** Present when only these kinds of organisation have this group. Absent = every kind. */
  orgKinds?: OrgKind[];
  /** Present when the group is itself a page (Dashboard, Expenses, Reports). */
  entry?: NavEntry;
  children: NavEntry[];
}

export const APP_ROOT = '/app';

/** The title for a page, in the words that fit this kind of organisation. */
export function labelFor(entry: NavEntry, kind: OrgKind | null | undefined): string {
  return kind === 'HOST' && entry.hostLabel ? entry.hostLabel : entry.label;
}

/** The subtitle for a page, in the words that fit this kind of organisation. */
export function hintFor(entry: NavEntry, kind: OrgKind | undefined): string {
  return kind === 'HOST' && entry.hostHint ? entry.hostHint : entry.hint;
}

export const ORG_NAV: NavGroup[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    entry: { label: 'Dashboard', to: '/app', phase: '6', hint: 'Collections, arrears and occupancy at a glance', hostHint: 'Arrivals, departures and what needs doing today', exact: true },
    children: [],
  },
  {
    id: 'stays',
    label: 'Short stays',
    orgKinds: ['HOST'],
    children: [
      { label: 'Calendar', to: '/app/calendar', permission: 'bookings:view', phase: 'stays', hint: 'Nightly availability, stays and blocked dates across units' },
      { label: 'Bookings', to: '/app/bookings', permission: 'bookings:view', phase: 'stays', hint: 'Upcoming, current and past guest stays and requests' },
      { label: 'Listings', to: '/app/listings', permission: 'listings:view', phase: 'stays', hint: 'Nightly units, photos, pricing and house rules' },
      { label: 'Guests', to: '/app/guests', permission: 'guests:view', phase: 'stays', hint: 'People who have booked or stayed at your properties' },
      { label: 'Cleaning', to: '/app/cleaning', permission: 'cleaning:view', phase: 'stays', hint: 'Turnover cleaning tasks after guests check out' },
    ],
  },
  {
    id: 'landlords',
    label: 'Landlords',
    orgKinds: ['AGENCY'],
    children: [
      { label: 'Landlords', to: '/app/landlords', permission: 'landlords:view', phase: '2', hint: 'Property owners your agency manages for' },
      { label: 'Agreements', to: '/app/agreements', permission: 'agreements:view', phase: '6b', hint: 'Management terms: commission and remittance day' },
      { label: 'Owner statements', to: '/app/owner-statements', permission: 'landlords:view', phase: '6b', hint: 'What was collected and paid out per landlord' },
      { label: 'Remittances', to: '/app/remittances', permission: 'remittances:view', phase: '6b', hint: 'Payouts of net collections to landlords' },
    ],
  },
  {
    id: 'properties',
    label: 'Properties',
    children: [
      { label: 'Properties', to: '/app/properties', permission: 'properties:view', phase: '2', hint: 'Buildings and compounds' },
      { label: 'Units', to: '/app/units', permission: 'units:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '2', hint: 'Rentable spaces in each property' },
      { label: 'Vacancies', to: '/app/vacancies', permission: 'vacancies:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '15', hint: 'Vacant and soon-vacant units advertised on your public site' },
      { label: 'Applicants', to: '/app/applicants', permission: 'applicants:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '15', hint: 'Enquiries and prospective tenants for vacant units' },
      { label: 'Viewings', to: '/app/viewings', permission: 'applicants:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '15', hint: 'Scheduled unit viewings by day' },
      { label: 'Unit setup', to: '/app/unit-categories', permission: 'unit-categories:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '2', hint: 'Categories, types and features, e.g. Executive · 2 Bedroom · Balcony' },
      { label: 'Maintenance', to: '/app/maintenance', permission: 'maintenance:view', phase: '12', hint: 'Tenant repair requests and unit maintenance' },
      { label: 'Vendors', to: '/app/vendors', permission: 'maintenance:view', phase: '18', hint: 'Plumbers, electricians and others you send maintenance jobs to' },
      { label: 'Visitors', to: '/app/visitors', permission: 'gate:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '27', hint: 'Pre-registered visitor passes and gate entry/exit log' },
    ],
  },
  {
    id: 'tenants',
    label: 'Tenants',
    orgKinds: ['LANDLORD', 'AGENCY'],
    children: [
      { label: 'Tenants', to: '/app/tenants', permission: 'tenants:view', phase: '2', hint: 'People renting your units' },
      { label: 'Tenancies', to: '/app/tenancies', permission: 'tenancies:view', phase: '2', hint: 'Move-ins, move-outs and occupancy history' },
      { label: 'Messages', to: '/app/messages', permission: 'tenants:view', phase: '13', hint: 'Notices to tenants by SMS, email and the tenant app' },
    ],
  },
  {
    id: 'billing',
    label: 'Billing',
    orgKinds: ['LANDLORD', 'AGENCY'],
    children: [
      { label: 'Invoices', to: '/app/invoices', permission: 'invoices:view', phase: '3', hint: 'Rent and charges billed to tenants' },
      { label: 'Invoice run', to: '/app/invoices/run', permission: 'invoices:view', phase: '3', hint: 'Generate this period’s invoices' },
      { label: 'Meter readings', to: '/app/meter-readings', permission: 'meters:view', phase: '3', hint: 'Water and power readings for metered charges' },
      { label: 'Charges', to: '/app/charges', permission: 'charges:view', phase: '3', hint: 'Recurring and move-in charge types' },
    ],
  },
  {
    id: 'money',
    label: 'Money',
    children: [
      { label: 'Payments', to: '/app/payments', permission: 'payments:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '4', hint: 'Money received and how it was allocated' },
      { label: 'Approvals', to: '/app/approvals', anyPermission: ['remittances:approve', 'remittances:pay', 'payments:refund', 'work-orders:approve', 'accounting:manage'], phase: '26', hint: 'Remittances, deposit refunds, work orders and unlock requests waiting for you to approve or pay' },
      { label: 'Receipts', to: '/app/receipts', permission: 'payments:view', orgKinds: ['LANDLORD', 'AGENCY'], phase: '4', hint: 'Every rent receipt: preview, send to the tenant again, download' },
      { label: 'Receipts', to: '/app/stay-receipts', permission: 'stay-payments:view', orgKinds: ['HOST'], phase: 'stays', hint: 'Every guest receipt: preview, send to the guest again, download' },
      { label: 'Reconciliation', to: '/app/reconciliation', permission: 'reconciliation:view', phase: '5', hint: 'Match M-Pesa and bank transactions to tenants', hostHint: 'M-Pesa and bank payments not yet matched to a booking', badge: 'unmatchedInbound' },
      { label: 'Payment channels', to: '/app/payment-channels', permission: 'channels:view', phase: '4', hint: 'Paybills, tills, bank accounts and cash' },
    ],
  },
  {
    id: 'expenses',
    label: 'Expenses',
    entry: { label: 'Expenses', to: '/app/expenses', permission: 'expenses:view', phase: '6', hint: 'Recurring and one-off property expenses' },
    children: [],
  },
  {
    id: 'reports',
    label: 'Reports',
    entry: { label: 'Reports', to: '/app/reports', permission: 'reports:view', phase: '6', hint: 'Property P&L, arrears, aging and occupancy', hostHint: 'Income, occupancy, expenses and profit per unit' },
    children: [],
  },
  {
    id: 'accounting',
    label: 'Accounting',
    entry: { label: 'Accounting', to: '/app/accounting', permission: 'accounting:view', phase: '24', hint: 'Chart of accounts, monthly journal and trial balance' },
    children: [],
  },
  {
    id: 'settings',
    label: 'Settings',
    children: [
      { label: 'Organisation', to: '/app/settings/organization', permission: 'settings:view', phase: '1', hint: 'Name, contacts and defaults' },
      { label: 'Public site', hostLabel: 'Booking site', to: '/app/settings/site', permission: 'site:view', phase: '15', hint: 'Your public web address, contacts, branding and legal pages', hostHint: 'Your guest booking web address, rules and branding' },
      { label: 'Users', to: '/app/settings/users', permission: 'users:view', phase: '1', hint: 'Who can sign in to this organisation' },
      { label: 'Roles', to: '/app/settings/roles', permission: 'roles:view', phase: '1', hint: 'Named sets of permissions' },
      { label: 'Audit log', to: '/app/settings/audit', permission: 'audit:view', phase: '1', hint: 'Who changed what, and when' },
      { label: 'Plan & billing', to: '/app/settings/plan', permission: 'settings:view', phase: '8', hint: 'Your KodiHQ plan and invoices' },
      { label: 'SMS', to: '/app/settings/sms', permission: 'sms:view', phase: 'sms', hint: 'SMS units, usage and how your messages are sent' },
      { label: 'Payouts', to: '/app/settings/payouts', permission: 'settings:view', phase: '10', hint: 'The M-Pesa B2C account that pays landlords' },
    ],
  },
];

/** "/app/invoices/run/" → ["app", "invoices", "run"]. Empty segments are dropped. */
export function segments(path: string): string[] {
  return path.split('?')[0].split('#')[0].split('/').filter(Boolean);
}

/**
 * How well an entry matches a path: the number of leading path segments they share when
 * the entry's path is a whole-segment prefix of the address, otherwise -1.
 *
 * Whole segments, not characters: `/app/unit` must not match `/app/units`.
 */
export function matchScore(entry: Pick<NavEntry, 'to' | 'exact'>, path: string): number {
  const want = segments(entry.to);
  const have = segments(path);

  if (want.length > have.length) return -1;
  if (entry.exact && want.length !== have.length) return -1;

  for (let i = 0; i < want.length; i += 1) {
    if (want[i] !== have[i]) return -1;
  }

  const qIdx = entry.to.indexOf('?');
  if (qIdx >= 0) {
    if (want.length !== have.length) return -1;
    const pIdx = path.indexOf('?');
    if (pIdx < 0) return -1;
    const wantParams = new URLSearchParams(entry.to.slice(qIdx + 1));
    const haveParams = new URLSearchParams(path.slice(pIdx + 1).split('#')[0]);
    for (const [k, v] of wantParams.entries()) {
      if (haveParams.get(k) !== v) return -1;
    }
    return want.length + 0.5;
  }

  return want.length;
}

export interface NavMatch {
  group: NavGroup;
  entry: NavEntry;
}

/**
 * The single entry that best describes `path`: the longest path-segment prefix wins, and
 * ties go to whichever was declared first.
 *
 * One winner decides both which group opens and which line is highlighted, so two entries
 * can never be lit at once — `/app/invoices/run` lights "Invoice run", not also "Invoices".
 */
export function bestEntry(groups: NavGroup[], path: string): NavMatch | null {
  let best: NavMatch | null = null;
  let bestScore = -1;

  for (const group of groups) {
    for (const entry of entriesOf(group)) {
      const score = matchScore(entry, path);
      if (score > bestScore) {
        bestScore = score;
        best = { group, entry };
      }
    }
  }

  return best;
}

/** A group's own page (if any) followed by its children. */
export function entriesOf(group: NavGroup): NavEntry[] {
  return group.entry ? [group.entry, ...group.children] : group.children;
}

export interface Destination extends NavEntry {
  groupLabel: string;
  /** The group's `orgKinds`, carried so a route can refuse the wrong kind of organisation. */
  orgKinds?: OrgKind[];
}

/** Every page, flattened in menu order — for routes and the command palette. */
export function destinations(groups: NavGroup[]): Destination[] {
  return groups.flatMap((group) =>
    entriesOf(group).map((entry) => ({
      ...entry,
      groupLabel: group.label,
      orgKinds: entry.orgKinds ?? group.orgKinds,
    })),
  );
}

/** Case-insensitive filter over label, group and hint, for the command palette. */
export function searchDestinations(all: Destination[], term: string): Destination[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return all;

  return all.filter((d) =>
    d.label.toLowerCase().includes(needle)
    || d.groupLabel.toLowerCase().includes(needle)
    || d.hint.toLowerCase().includes(needle));
}

/** Whether an organisation of `kind` has this group or entry at all. Unknown kind = only unrestricted ones. */
export function availableTo(item: Pick<NavGroup | NavEntry, 'orgKinds'>, kind: OrgKind | null | undefined): boolean {
  if (!item.orgKinds) return true;
  return Boolean(kind && item.orgKinds.includes(kind));
}

/**
 * The navigation a person may see: groups their kind of organisation has, entries whose
 * permission and orgKind they hold, and only the groups left with something in them. A group
 * that is itself a page keeps its children only if its own page is visible too.
 */
export function filterNav(groups: NavGroup[], permissions: Iterable<string>, orgKind?: OrgKind | null): NavGroup[] {
  const held = new Set(permissions);
  const allowed = (entry: NavEntry) =>
    availableTo(entry, orgKind)
    && (!entry.permission || held.has(entry.permission))
    && (!entry.anyPermission || entry.anyPermission.some((p) => held.has(p)));
  const named = (entry: NavEntry): NavEntry =>
    entry.hostLabel ? { ...entry, label: labelFor(entry, orgKind) } : entry;

  return groups.flatMap((group) => {
    if (!availableTo(group, orgKind)) return [];
    if (group.entry && !allowed(group.entry)) return [];
    const children = group.children.filter(allowed).map(named);
    if (!group.entry && children.length === 0) return [];
    return [{ ...group, ...(group.entry ? { entry: named(group.entry) } : {}), children }];
  });
}

/** The count to show beside an entry, or 0 when it has none (or nothing is waiting). */
export function badgeCount(entry: Pick<NavEntry, 'badge'>, counts: Partial<Record<NavBadge, number>>): number {
  const count = entry.badge ? counts[entry.badge] : undefined;
  return typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
}

/** What a group shows while it is closed: the sum of its entries' counts. */
export function groupBadgeCount(group: NavGroup, counts: Partial<Record<NavBadge, number>>): number {
  return entriesOf(group).reduce((sum, entry) => sum + badgeCount(entry, counts), 0);
}

/** "7", "99+", or null for nothing to show. */
export function countText(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? '99+' : String(count);
}

/**
 * The platform admin area (`/admin`, phase 8): its own shell and menu, for platform admins
 * only (`RequireAdmin`). No permissions — being a platform admin is the permission.
 */
export const ADMIN_ROOT = '/admin';

export const ADMIN_NAV: NavGroup[] = [
  {
    id: 'admin-overview',
    label: 'Overview',
    entry: { label: 'Overview', to: '/admin', phase: '8', hint: 'Organisations, units billed, money owed to KodiHQ and SMS', exact: true },
    children: [],
  },
  {
    id: 'admin-organizations',
    label: 'Organisations',
    children: [
      { label: 'All organisations', to: '/admin/organizations', phase: '8', hint: 'Every organisation on KodiHQ: status, plan and price' },
      { label: 'Active', to: '/admin/organizations?status=ACTIVE', phase: '8', hint: 'Organisations in good standing' },
      { label: 'Trial', to: '/admin/organizations?status=TRIAL', phase: '8', hint: 'Organisations currently in their free trial' },
      { label: 'Suspended', to: '/admin/organizations?status=SUSPENDED', phase: '8', hint: 'Organisations in read-only mode for unpaid KodiHQ bills' },
      { label: 'Add an organisation', to: '/admin/organizations/new', phase: '11', hint: 'Onboard a landlord, agency or host and invite its owner' },
    ],
  },
  {
    id: 'admin-people',
    label: 'People',
    children: [
      { label: 'All people', to: '/admin/users', phase: 'people', hint: 'Customers’ accounts: search, edit, reset passwords, sign out, disable' },
      { label: 'Business users', to: '/admin/users?filter=business', phase: 'people', hint: 'Staff of landlords, agencies and hosts, with their organisations and roles' },
      { label: 'Tenants', to: '/admin/users?filter=tenants', phase: 'people', hint: 'Tenants who sign in to the tenant portal' },
      { label: 'Deleted accounts', to: '/admin/users?filter=deleted', phase: 'people', hint: 'Closed accounts in their 30-day grace period: restore or erase' },
    ],
  },
  {
    id: 'admin-billing',
    label: 'Billing',
    children: [
      { label: 'Plans', to: '/admin/plans', phase: '8', hint: 'Prices per let unit, minimums and trial days' },
      { label: 'Invoices', to: '/admin/invoices', phase: '8', hint: 'KodiHQ’s monthly invoices to organisations' },
      { label: 'Overdue invoices', to: '/admin/invoices?status=OVERDUE', phase: '11', hint: 'Unpaid KodiHQ invoices past their due date' },
      { label: 'Payments', to: '/admin/payments', phase: '11', hint: 'Payments received from organisations and manual receipts' },
    ],
  },
  {
    id: 'admin-reports',
    label: 'Reports',
    children: [
      { label: 'Collections', to: '/admin/reports/collections', phase: '11', hint: 'Every KodiHQ payment received in the selected period' },
      { label: 'Aged receivables', to: '/admin/reports/aged-receivables', phase: '11', hint: 'Unpaid KodiHQ invoices grouped by 30/60/90+ day aging buckets' },
      { label: 'Organisation activity', to: '/admin/reports/activity', phase: '11', hint: 'Properties, units, tenants and recent activity per organisation' },
      { label: 'Status & plan changes', to: '/admin/reports/subscription-changes', phase: '11', hint: 'Status transitions, plan changes and price overrides' },
      { label: 'Onboarding funnel', to: '/admin/reports/onboarding', phase: '11', hint: 'New organisations and setup milestones completed' },
      { label: 'Invoices report', to: '/admin/reports/invoices', phase: '11', hint: 'All KodiHQ invoices issued in the period with status totals' },
      { label: 'Plan performance', to: '/admin/reports/plans', phase: '11', hint: 'Organisations, let units, MRR and collections per plan' },
      { label: 'Reconciliation', to: '/admin/reports/reconciliation', phase: '11', hint: 'Unallocated payment credits and M-Pesa STK requests' },
      { label: 'Price vs plan', to: '/admin/reports/price-variance', phase: '11', hint: 'Custom organisation pricing compared against standard plan rates' },
      { label: 'Salesperson performance', to: '/admin/reports/salespeople', phase: '11', hint: 'Book size, MRR, collections and overdue balance per salesperson' },
      { label: 'SMS', to: '/admin/reports/sms', phase: 'sms', hint: 'SMS units per organisation each month, and every SMS sent with its status' },
      { label: 'Audit log', to: '/admin/reports/audit', phase: '11', hint: 'Platform-wide audit trail of administrative and organisation actions' },
    ],
  },
  {
    id: 'admin-platform',
    label: 'Platform',
    children: [
      { label: 'Administrators & salespeople', to: '/admin/admins', phase: '11', hint: 'Manage superadmins, salespeople and organisation assignments' },
      { label: 'Partners', to: '/admin/partners', phase: '23', hint: 'Licensed financial partners and rent-advance referrals' },
      { label: 'Reported reviews', to: '/admin/reviews', phase: '22', hint: 'Guest reviews reported by hosts for KodiHQ review' },
      { label: 'Email', to: '/admin/email', phase: '11', hint: 'SMTP setup, email templates, owner broadcasts and outbound email logs' },
      { label: 'Email templates', to: '/admin/email?tab=templates', phase: '11', hint: 'Customise welcome, invoice, verification and portal email templates' },
      { label: 'Settings', to: '/admin/settings', phase: '8', hint: 'Billing rules, Admin 2FA, M-Pesa, SMS, signup and app version floor' },
      { label: 'My account', to: '/admin/account', phase: '8', hint: 'Your name and password' },
    ],
  },
];

export const SUPERADMIN_ONLY_PATHS = new Set<string>([
  '/admin/users?filter=deleted',
  '/admin/plans',
  '/admin/admins',
  '/admin/partners',
  '/admin/reviews',
  '/admin/email',
  '/admin/email?tab=templates',
  '/admin/settings',
]);

/** Filters `ADMIN_NAV` for a salesperson vs superadmin. */
export function filterAdminNav(groups: NavGroup[], superAdmin: boolean): NavGroup[] {
  if (superAdmin) return groups;
  return groups.flatMap((group) => {
    if (group.id === 'admin-reports') return [];
    const children = group.children.filter(
      (c) => !SUPERADMIN_ONLY_PATHS.has(c.to) && !c.to.startsWith('/admin/reports/'),
    );
    if (!group.entry && children.length === 0) return [];
    return [{ ...group, children }];
  });
}

/** The account page inside the admin area, for admins with no organisation. */
export const ADMIN_ACCOUNT_ENTRY: NavEntry = {
  label: 'My account',
  to: '/admin/account',
  phase: '8',
  hint: 'Your name and password',
};

/**
 * Pages that exist but are not in the menu — reached from the account menu. Kept here so
 * the top bar can title them the same way.
 */
export const ACCOUNT_ENTRY: NavEntry = {
  label: 'My account',
  to: '/app/account',
  phase: '1',
  hint: 'Your name and password',
};
