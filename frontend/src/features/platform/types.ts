/**
 * Platform billing shapes from the phase 8 API contract
 * (docs/plans/2026-10-28-phase-8-platform-billing.md). Money is integer minor units (KES
 * cents); days are `YYYY-MM-DD`; periods `YYYY-MM`; timestamps ISO instants.
 *
 * Fields the contract does not spell out are optional here and read defensively.
 */

import type { InvoiceStatus } from '../billing/types';
import type { StkState } from '../mpesa/types';
import type { OrgKind, OrgStatus } from '../../lib/auth/types';

export type { OrgStatus };

export type PlatformPaymentMethod = 'MPESA' | 'BANK' | 'CHEQUE' | 'OTHER';
export type PlatformPaymentSource = 'STK' | 'C2B' | 'MANUAL';

/** The price an organisation pays: its override where set, else its plan's. */
export interface EffectivePrice {
  pricePerUnit: number;
  minimumMonthly: number;
  /** True when either figure is the organisation's own (an override). */
  custom: boolean;
}

export interface PlanRef {
  id?: string;
  name: string;
  pricePerUnit: number;
  minimumMonthly: number;
}

/** The plan as the admin's organisation endpoints name it: no prices (those are on the plan). */
export interface OrgPlanRef {
  id: string;
  name: string;
  pricePerUnit?: number;
  minimumMonthly?: number;
}

// ---------------------------------------------------------------- organisation side

/** `GET /billing`. */
export interface BillingSummary {
  status: OrgStatus;
  plan: PlanRef | null;
  price: EffectivePrice;
  trialEndsAt: string | null;
  noSuspendUntil: string | null;
  billingRef: string;
  /** What is owed on KodiHQ invoices now. */
  balance: number;
  /** Paid in advance, used by the next invoice. */
  credit: number;
  /** The oldest unpaid overdue amount and the due date it has been owed since. */
  overdue: { amount: number; since: string } | null;
  payTo: { paybill: string; accountRef: string } | null;
  canPayInApp: boolean;
}

export interface PlatformInvoice {
  id: string;
  number: string;
  period: string;
  occupiedUnits: number;
  rate: number;
  minimum: number;
  total: number;
  amountPaid: number;
  balance: number;
  issueDate: string;
  dueDate: string;
  status: InvoiceStatus;
  overdue: boolean;
  voidReason?: string | null;
  orgId?: string;
  createdAt?: string;
  /** Which organisation it bills. */
  organization?: { id: string; name: string; billingRef?: string } | null;
}

export interface PlatformPayment {
  id: string;
  amount: number;
  method: PlatformPaymentMethod;
  /** Absent on the payments listed under an invoice. */
  source?: PlatformPaymentSource;
  reference: string;
  receivedAt: string;
  payerName?: string | null;
  note?: string | null;
  /** Not yet used by an invoice (held as credit). */
  unallocated?: number;
  organization?: { id: string; name: string; billingRef?: string } | null;
}

/** `GET /billing/invoices/:id`: the invoice plus what paid it. */
export interface PlatformInvoiceDetail extends PlatformInvoice {
  payments: PlatformPayment[];
}

/** `POST /billing/pay` (202) and `GET /billing/pay/:id`. Only `id` and `state` are fixed. */
export interface PlatformStk {
  id: string;
  state: StkState;
  amount: number;
  phone: string;
  accountRef?: string | null;
  resultDesc?: string | null;
  mpesaReceipt?: string | null;
  paymentId?: string | null;
  createdAt?: string;
  completedAt?: string | null;
}

// ---------------------------------------------------------------- platform admin

export interface PlatformStats {
  organizations: Record<OrgStatus, number>;
  occupiedUnits: number;
  /** The month `lastMonthBilled` is for, `YYYY-MM`. */
  lastMonth?: string;
  lastMonthBilled: number;
  outstanding: number;
  collectedThisMonth: number;
  openReviewReports?: number;
}

export interface Plan {
  id: string;
  name: string;
  description: string | null;
  pricePerUnit: number;
  minimumMonthly: number;
  trialDays: number;
  isDefault: boolean;
  active: boolean;
  organizationCount: number;
  createdAt?: string;
}

export interface PlatformOwner {
  id?: string;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
}

/** A row of `GET /platform/organizations` and the body of `GET /platform/organizations/:id`. */
export interface PlatformOrganization {
  id: string;
  name: string;
  kind: OrgKind;
  phone?: string | null;
  email?: string | null;
  kraPin?: string | null;
  status: OrgStatus;
  billingRef: string;
  plan: OrgPlanRef | null;
  price: EffectivePrice;
  /** The organisation's own figures; null = the plan's. Derived from `price` if a server leaves them out. */
  priceOverride?: number | null;
  minimumOverride?: number | null;
  trialEndsAt: string | null;
  noSuspendUntil: string | null;
  balance: number;
  overdue?: { amount: number; since: string } | null;
  credit?: number;
  occupiedUnits: number;
  owner: PlatformOwner | null;
  onboardedById?: string | null;
  onboardedBy?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  } | null;
  financialProducts?: string[];
  createdAt?: string;
}

export interface LandingHeroStat {
  label: string;
  value: string;
}

export interface LandingHowStepItem {
  step: string;
  title: string;
  description: string;
}

export interface LandingFeatureItem {
  tag: string;
  title: string;
  description: string;
}

export interface LandingPortalItem {
  kicker?: string;
  title: string;
  description: string;
  badges?: string[];
}

export interface LandingFaqItem {
  question: string;
  answer: string;
}

export interface LandingPageContent {
  topBarText?: string;
  brandName: string;
  pageTitle: string;
  metaDescription: string;
  signInLabel: string;
  registerLabel: string;
  heroBadge: string;
  heroTitle: string;
  heroSubtitle: string;
  heroPrimaryCta: string;
  heroSecondaryCta: string;
  heroStatsTitle: string;
  heroStats: LandingHeroStat[];
  howTitle?: string;
  howSubtitle?: string;
  howSteps?: LandingHowStepItem[];
  featuresTitle: string;
  featuresSubtitle: string;
  features: LandingFeatureItem[];
  reconTitle?: string;
  reconSubtitle?: string;
  portalsTitle: string;
  portalsSubtitle: string;
  portals: LandingPortalItem[];
  mobileTitle?: string;
  mobileSubtitle?: string;
  googlePlayUrl?: string | null;
  appStoreUrl?: string | null;
  agenciesTitle?: string;
  agenciesSubtitle?: string;
  hostsTitle?: string;
  hostsSubtitle?: string;
  pricingBadge: string;
  pricingTitle: string;
  pricingSubtitle: string;
  pricingNote: string;
  defaultSliderUnits: number;
  fallbackRatePerUnit: number;
  fallbackMinimumMonthly: number;
  faqTitle?: string;
  faqs?: LandingFaqItem[];
  ctaTitle?: string;
  ctaSubtitle?: string;
  contactEmail: string | null;
  contactPhone: string | null;
  footerCopyright: string;
  footerTagline: string;
}

export interface PlatformSettings {
  /** Google Maps browser key (Maps JavaScript + Places): listing locations and maps. */
  googleMapsKey?: string | null;
  /** Phase 13: MRI rate, basis points. */
  mriRateBps?: number;
  dueDays: number;
  suspendAfterDays: number;
  defaultPlanId: string | null;
  /** KodiHQ's paybill shortcode. */
  paybill: string | null;
  daraja: {
    configured: boolean;
    environment: 'SANDBOX' | 'PRODUCTION' | null;
    /** Whether the passkey (needed for payment prompts) is saved. */
    passkey?: boolean;
    callbackUrls: { stk: string; c2bConfirm: string; c2bValidate: string } | null;
  };
  requireAdminTwoFactor?: boolean;
  adminTwoFactorChannel?: 'EMAIL' | 'SMS';
  sms?: {
    configured: boolean;
    username: string | null;
    senderId: string | null;
    apiKeySet?: boolean;
    apiKey?: boolean;
    source?: 'database' | 'env' | 'log';
    provider?: 'AFRICASTALKING' | 'TEXTSMS' | 'HOSTPINNACLE';
    textsms?: { partnerId: string | null; senderId: string | null; apiKeySet: boolean };
    hostpinnacle?: { userId: string | null; senderId: string | null; apiKeySet: boolean; passwordSet: boolean };
    /** Cents per unit. */
    unitPrice?: string;
    bundles?: number[];
    minUnits?: number;
    freeUnits?: number;
  };
  allowPublicSignup?: boolean;
  minAppVersionCode?: number;
  minAppVersionName?: string;
  appUpdateMessage?: string | null;
  appStoreUrl?: string | null;
  maintenanceMode?: boolean;
  maintenanceMessage?: string | null;
  invoiceInstructions?: string | null;
  receiptInstructions?: string | null;
  landingPage?: LandingPageContent;
  updatedAt?: string;
}

export interface PlatformOperator {
  id: string;
  email: string | null;
  phone: string | null;
  firstName: string;
  lastName: string;
  status: 'ACTIVE' | 'DISABLED' | 'LOCKED' | 'INVITED';
  role: 'SUPERADMIN' | 'SALESPERSON';
  platformRole?: 'SUPERADMIN' | 'SALESPERSON';
  mustChangePassword?: boolean;
  invitationDelivered?: boolean;
  organizationsCount: number;
  activeOrganizationsCount?: number;
  organizationCount?: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface UnassignedOrganization {
  id: string;
  name: string;
  billingRef: string;
  status: OrgStatus;
  createdAt: string;
}

export interface PlatformEmailSettings {
  configured?: boolean;
  source: 'database' | 'env' | 'log' | 'environment' | 'none';
  host: string | null;
  port: number;
  username: string | null;
  user?: string | null;
  passwordSet: boolean;
  encryption: 'tls' | 'ssl' | 'none';
  fromEmail: string | null;
  fromName: string | null;
  allowlist: string | null;
  updatedAt?: string;
}

export interface PlatformEmailLog {
  id: string;
  to: string;
  recipient?: string;
  subject: string;
  kind: string | null;
  template?: string | null;
  status: 'SENT' | 'FAILED';
  error: string | null;
  triggeredBy?: { id: string; firstName: string; lastName: string; email: string | null } | null;
  /** The text was kept (emails logged before that can't be opened). */
  canOpen?: boolean;
  /** A code, invitation link or temporary password is hidden in it. */
  hasSecret?: boolean;
  createdAt: string;
}

/** `GET /platform/email/logs/:id`: the email as sent, with any secret blanked out. */
export interface PlatformEmailLogDetail extends PlatformEmailLog {
  text: string | null;
  secret: { label: string; hidden: true } | null;
}

/** `POST /platform/email/logs/:id/reveal`: the hidden value, after a reason (audited). */
export interface PlatformEmailSecret {
  label: string;
  secret: string;
}

export interface PlatformEmailTemplateVariable {
  key: string;
  description: string;
  sample: string;
}

export interface PlatformEmailTemplate {
  key: string;
  name: string;
  category: string;
  description: string;
  subject: string;
  body: string;
  defaultSubject: string;
  defaultBody: string;
  customized: boolean;
  updatedAt: string | null;
  variables: PlatformEmailTemplateVariable[];
  samplePreview?: {
    subject: string;
    text: string;
    html: string;
  };
}

export interface RateLimitLock {
  key: string;
  count: number;
  windowStart: string;
  expiresAt: string;
}

// ---------------------------------------------------------------- people (customers' accounts)

export type UserFilter = 'all' | 'business' | 'tenants' | 'owners' | 'disabled' | 'deleted';

export interface DeletedAccountInfo {
  deletedAt: string;
  /** The email and phone it had, kept for the grace period; null once erased. */
  email: string | null;
  phone: string | null;
  reason: string | null;
  /** When the purge job erases it; null once erased. */
  purgeOn: string | null;
  purgedAt: string | null;
}

export interface PlatformUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  status: 'ACTIVE' | 'DISABLED';
  hasPassword: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  isTenant: boolean;
  isOwner: boolean;
  /** List rows only: current staff memberships (invited or active). */
  organizations?: { id: string; name: string; role: string; status: 'INVITED' | 'ACTIVE' | 'INACTIVE' }[];
  deleted: DeletedAccountInfo | null;
}

export interface PlatformUserDetail extends PlatformUser {
  /** False for a salesperson when the person also belongs to organisations outside their book. */
  canManage: boolean;
  activeSessions: number;
  memberships: {
    id: string;
    status: 'INVITED' | 'ACTIVE' | 'INACTIVE';
    invitedAt: string | null;
    joinedAt: string | null;
    role: { name: string; isOwner: boolean };
    organization: { id: string; name: string; kind: OrgKind; status: OrgStatus };
  }[];
  tenants: { id: string; code: string; name: string; organization: { id: string; name: string } }[];
  landlords: { id: string; name: string; organization: { id: string; name: string } }[];
}

export interface OrgMember {
  id: string;
  status: 'INVITED' | 'ACTIVE' | 'INACTIVE';
  invitedAt: string | null;
  joinedAt: string | null;
  role: { name: string; isOwner: boolean };
  user: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    status: 'ACTIVE' | 'DISABLED';
    lastLoginAt: string | null;
    deleted: boolean;
  };
}
