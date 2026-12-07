/**
 * Identity shapes from the phase 1 API contract (docs/plans/2026-10-27-phase-1-identity.md).
 */

export type PlatformRole = 'SUPERADMIN' | 'SALESPERSON';

export type Place = 'STAFF' | 'TENANT' | 'OWNER' | 'PLATFORM';

export interface SessionUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  isPlatformAdmin: boolean;
  platformRole?: PlatformRole | null;
  mustChangePassword?: boolean;
  /** False for people who only sign in with one-time codes: they can set a first password. */
  hasPassword?: boolean;
  defaultOrgId?: string | null;
  defaultPropertyId?: string | null;
  defaultTenantId?: string | null;
  defaultLandlordId?: string | null;
  defaultPlace?: Place | null;
  defaultHomeId?: string | null;
}

export type TwoFactorChallengeMethod = 'AUTHENTICATOR' | 'CODE';

export interface AdminTwoFactorChallenge {
  requiresTwoFactor: true;
  challengeToken: string;
  expiresAt: string;
  channel: 'EMAIL' | 'SMS';
  destinationMasked: string;
  method?: TwoFactorChallengeMethod;
  fallbackAvailable?: boolean;
  rememberAvailable?: boolean;
}

export type TwoFactorRequiredBy = 'NONE' | 'ORGANISATION' | 'KODIHQ';

export interface TrustedBrowser {
  id: string;
  device: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

export interface TwoFactorStatus {
  available: boolean;
  authenticator: { enabledAt: string } | null;
  recoveryCodesLeft: number;
  required: TwoFactorRequiredBy;
  trustedDevices: TrustedBrowser[];
}

export interface AuthenticatorSetup {
  secret: string;
  otpauthUrl: string;
  expiresAt: string;
}

export type OrgKind = 'LANDLORD' | 'AGENCY' | 'HOST';

export interface OrganizationMembership {
  id: string;
  name: string;
  kind: OrgKind;
  roleName: string;
  isOwner: boolean;
}

export interface SessionInvitation {
  membershipId: string;
  organization: { id: string; name: string; kind: OrgKind };
  roleName: string;
}

/**
 * Where an organisation stands with its KodiHQ bill (phase 8). GRACE: overdue, nothing is
 * blocked yet. SUSPENDED: read-only for staff until paid (tenants can still pay rent).
 * CLOSED: closed by KodiHQ.
 */
export type OrgStatus = 'TRIAL' | 'ACTIVE' | 'GRACE' | 'SUSPENDED' | 'CLOSED';

export interface ActiveOrganization {
  id: string;
  name: string;
  kind: OrgKind;
  /** Phase 8, for the billing banner. Absent from older servers; read as ACTIVE. */
  status?: OrgStatus;
}

/**
 * A landlord profile the signed-in person owns (phase 6b): they can open the read-only
 * owner portal (`/owner`) for it. One person may be a landlord of several agencies, and
 * may also be staff somewhere.
 */
export interface OwnerOf {
  landlordId: string;
  name: string;
  organization: { id: string; name: string };
}

/**
 * A tenant record the signed-in person is linked to (phase 7): they can open the tenant
 * portal (`/tenant`) for it. One person may rent from several organisations, and may also
 * be staff or a landlord somewhere.
 */
export interface TenantUnit {
  tenancyId: string;
  kind?: 'OCCUPANCY' | 'OWNERSHIP';
  unitId?: string;
  unitNumber: string;
  propertyId?: string;
  propertyName: string;
  visitorPassesEnabled?: boolean;
}

export interface TenantOf {
  tenantId: string;
  name: string;
  organization: { id: string; name: string };
  units?: TenantUnit[];
}

export interface SessionProperty {
  id: string;
  code: string;
  name: string;
}

/** The session object as the API returns it (login, OTP verify, refresh, switch-org, …). */
export interface SessionPayload {
  accessToken?: string;
  accessTokenExpiresAt?: string;
  /** Only for `client: "mobile"`; the web never asks for it. */
  refreshToken?: string;
  user: SessionUser;
  organizations: OrganizationMembership[];
  invitations?: SessionInvitation[];
  activeOrganization: ActiveOrganization | null;
  activePropertyId?: string | null;
  properties?: SessionProperty[];
  activeTenantId?: string | null;
  activeLandlordId?: string | null;
  permissions: string[];
  /** Phase 6b. Absent from older servers; read as none. */
  ownerOf?: OwnerOf[];
  /** Phase 7. Absent from older servers; read as none. */
  tenantOf?: TenantOf[];
  /** Phase 14: true when the user had tenant tenancies and all of them are now archived. */
  hasArchivedTenancies?: boolean;
}

/** What the app keeps in state: the session minus its credentials (those stay in the client). */
export interface Session {
  user: SessionUser;
  organizations: OrganizationMembership[];
  invitations: SessionInvitation[];
  activeOrganization: ActiveOrganization | null;
  activePropertyId: string | null;
  properties: SessionProperty[];
  activeTenantId: string | null;
  activeLandlordId: string | null;
  permissions: string[];
  ownerOf: OwnerOf[];
  tenantOf: TenantOf[];
  hasArchivedTenancies?: boolean;
}

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

export interface AuthState {
  status: AuthStatus;
  session: Session | null;
}

// ---------------------------------------------------------------- settings resources

export type MemberStatus = 'INVITED' | 'ACTIVE' | 'INACTIVE';

export interface Member {
  userId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  status: MemberStatus;
  role: { id: string; name: string };
  propertyIds: string[];
  lastLoginAt: string | null;
  invitedAt: string | null;
}

export interface Role {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  systemKey: 'OWNER' | 'MANAGER' | 'ACCOUNTANT' | 'CARETAKER' | 'GUARD' | null;
  permissions: string[];
  memberCount: number;
}

export interface PermissionGroup {
  group: string;
  label: string;
  permissions: { key: string; label: string; access?: 'read' | 'write'; defaultOn?: boolean }[];
}

export interface Organization {
  id: string;
  name: string;
  kind: OrgKind;
  phone: string | null;
  email: string | null;
  kraPin: string | null;
  status: string;
  settings: Record<string, unknown>;
  /** Days from issue to due date on new invoices, 0–60 (phase 3; default 7). */
  invoiceDueDays?: number;
  /** Minimum notice to vacate in days (phase 14). */
  noticeDays?: number;
  /** Phase 14: when on, the person who approves a deposit settlement can't record its refund. */
  depositRefundSecondApprover?: boolean;
  /** Phase 26: who needs a second code after a password sign-in. */
  staffTwoFactor?: 'OFF' | 'MONEY_ROLES' | 'ALL_STAFF';
  /** Organisation-level instructions printed on tenant invoice PDFs. */
  invoiceInstructions?: string | null;
  /** Organisation-level instructions printed on tenant payment receipt PDFs. */
  receiptInstructions?: string | null;
  /** Phase 7: SMS rent reminders. Absent from older servers; read as the defaults (off). */
  reminders?: ReminderSettings;
  /** Phase 13: late fees, plus (agencies) agreements that don't say who keeps them. */
  lateFees?: import('../../features/settings/lateFees').LateFeeView;
  /** Phase 18, slice 4: withholding tax on vendor bills (off by default). */
  withholdingTax?: { enabled: boolean; rateBps: number };
  /** Phase 18, slice 5: maintenance response target hours per priority & tenant visibility. */
  responseTargets?: {
    hours: { URGENT: number; HIGH: number; MEDIUM: number; LOW: number };
    showToTenants: boolean;
  };
  /** Phase 27, slice 5: gate walk-in wait, export reason requirement, and privacy policy URL. */
  gate?: import('../../features/gate/types').GateSettings;
  /** Phase 17, slice 2: electronic lease signing setting. */
  leases?: import('../../features/settings/leaseSettingsRules').LeaseSettings;
}

/** `Organization.reminders` (phase 7). */
export interface ReminderSettings {
  enabled: boolean;
  /** Days before the due date to remind, 0–14; 0 = no "due soon" reminder. */
  daysBefore: number;
  /** Days after the due date to remind, up to 5 values of 1–90. */
  overdueDays: number[];
}

export interface InvitationPreview {
  organizationName: string;
  inviterName: string | null;
  firstName: string | null;
  email: string | null;
  phone: string | null;
  hasPassword: boolean;
}

/**
 * The contract names the query (`entity, actorId, from, to`) but not the row; this follows
 * the AuditLog model in docs/specs §5.5, with an optional resolved `actor`.
 */
export interface AuditEntry {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  actorId: string | null;
  actor?: { id: string; firstName?: string; lastName?: string; name?: string } | null;
  apiKey?: { id: string; name: string; prefix: string } | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
}
