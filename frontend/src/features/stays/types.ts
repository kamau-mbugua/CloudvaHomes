import type { StayLocation } from './location';
export type PaymentTerms =
  | { kind: 'FULL_UPFRONT' }
  | { kind: 'DEPOSIT'; depositPercent: number; balanceDueDaysBefore: number }
  | { kind: 'ON_ARRIVAL' };

export type CancellationRules =
  | { kind: 'FLEXIBLE' }
  | { kind: 'MODERATE' }
  | { kind: 'STRICT' }
  | {
      kind: 'CUSTOM';
      fullRefundDays: number;
      partialRefundDays: number;
      partialPercent: number;
    };

export interface StayRules {
  bookingMode: 'INSTANT' | 'REQUEST';
  payment: PaymentTerms;
  cancellation: CancellationRules;
}

/**
 * Rules as the API stores and returns them (backend rules/terms.ts StayRules). The forms use
 * the nested StayRules above; convert with toApiRules / fromApiRules in ./api.
 */
export interface ApiStayRules {
  bookingMode: 'INSTANT' | 'REQUEST';
  payWhen: 'FULL' | 'DEPOSIT' | 'ON_ARRIVAL';
  depositPercent?: number | null;
  depositFixed?: string | null;
  balanceDue?: 'BEFORE_CHECKIN' | 'ON_ARRIVAL';
  balanceDaysBefore?: number;
  cancellation: 'FLEXIBLE' | 'MODERATE' | 'STRICT' | 'CUSTOM';
  customFullRefundDays?: number | null;
  customLatePercent?: number | null;
}

/** What guests can use to pay this host (from GET /host/site). */
export interface GuestPayments {
  paybill: boolean;
  mpesaPrompt: boolean;
}

export interface HostSite {
  kind?: 'HOST' | 'LANDLORD' | 'AGENCY';
  slug: string | null;
  published: boolean;
  businessName: string;
  about: string | null;
  logoUploadId: string | null;
  logoUrl: string | null;
  contactPhone: string | null;
  whatsappPhone: string | null;
  rules: ApiStayRules;
  houseRules: string | null;
  checkInTime: string;
  checkOutTime: string;
  guestRegistration?: boolean;
  guestIdPhotos?: boolean;
  selfCheckIn?: boolean;
  guestReviews?: boolean;
  address: string | null;
  guestPayments?: GuestPayments;
  theme?: { preset: string; brandColor: string | null };
  legal?: Partial<Record<'terms' | 'termsOfUse' | 'privacy', HostLegalPage>>;
  embedOrigins?: string[];
}

export interface HostLegalPage {
  text: string;
  /** True when the site shows the starter template (the host has not written their own). */
  isDefault: boolean;
  starter: string;
}

export interface SlugCheckResult {
  available: boolean;
  problem: string | null;
}

export interface ReviewCategoryAverages {
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
}

export type ReviewReportReason =
  | 'NOT_A_GUEST'
  | 'OFFENSIVE'
  | 'PERSONAL_INFO'
  | 'UNRELATED'
  | 'OTHER';

export const REVIEW_REPORT_REASON_LABELS: Record<ReviewReportReason, string> = {
  NOT_A_GUEST: 'Not written by a real guest',
  OFFENSIVE: 'Abusive, hateful or threatening',
  PERSONAL_INFO: "Shares someone's private information",
  UNRELATED: 'Not about the stay, or spam',
  OTHER: 'Something else',
};

export type ReviewModerationState = 'NONE' | 'REPORTED' | 'KEPT' | 'REMOVED';

export interface HostListingReview {
  id: string;
  bookingId: string;
  bookingCode: string;
  guestFirstName: string;
  month: string;
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
  overall: number;
  comment: string | null;
  hostReply: string | null;
  hostRepliedAt: string | null;
  moderationState: ReviewModerationState;
  reportReason?: ReviewReportReason | null;
  reportNote?: string | null;
  reportedAt?: string | null;
  decision?: 'KEPT' | 'REMOVED' | null;
  decisionNote?: string | null;
  decidedAt?: string | null;
  createdAt: string;
}

export interface HostListingReviewsResponse {
  count: number;
  average: number | null;
  categories: ReviewCategoryAverages | null;
  items: HostListingReview[];
}

export interface ListingPhoto {
  id: string;
  uploadId: string;
  position: number;
  caption: string | null;
  url: string;
}

export interface SpecialPrice {
  id: string;
  fromDate: string;
  toDate: string;
  nightlyPrice: string;
  label: string | null;
}

export interface SeasonRule {
  id: string;
  name: string;
  fromDay: string;
  toDay: string;
  nightlyPrice: string | null;
  adjustBps: number | null;
  minNights: number | null;
  maxNights: number | null;
  checkInDays: number[];
}

export interface Listing {
  id: string;
  unitId: string;
  propertyId: string;
  unit: { id: string; number: string; floor: number };
  property: {
    id: string;
    code: string;
    name: string;
    location: string | null;
    county: string | null;
  };
  title: string;
  description: string | null;
  area: string | null;
  /** Picked on the map; guests see the exact pin. */
  location: (StayLocation & { mapUrl: string }) | null;
  bedrooms: number;
  bathrooms: number;
  maxGuests: number;
  amenities: string[];
  nightlyPrice: string;
  weekendPrice: string | null;
  cleaningFee: string;
  weeklyDiscountBps: number | null;
  /** Phase 21: 28+ nights discount; extra-guest fee per night above guestsIncluded. */
  monthlyDiscountBps?: number | null;
  lastMinuteDays: number | null;
  lastMinuteBps: number | null;
  earlyBirdDays: number | null;
  earlyBirdBps: number | null;
  extraGuestFee?: string;
  guestsIncluded?: number | null;
  minNights: number;
  maxNights?: number | null;
  fillGapNights: boolean;
  checkInInstructions: string | null;
  /** Phase 22: house manual, and whether a door code is set (the code itself is fetched on request). */
  houseManual?: string | null;
  hasAccessCode?: boolean;
  rulesOverride: Partial<ApiStayRules> | null;
  published: boolean;
  coverPhotoId: string | null;
  coverUploadId: string | null;
  coverUrl: string | null;
  photos: ListingPhoto[];
  specialPrices: SpecialPrice[];
  seasons: SeasonRule[];
  createdAt: string;
  updatedAt: string;
}

export type BookingStatus =
  | 'REQUESTED'
  | 'HELD'
  | 'CONFIRMED'
  | 'CHECKED_IN'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'NO_SHOW';

export type BookingKind = 'STAY' | 'BLOCK' | 'EXTERNAL';

export type CalendarChannel = 'AIRBNB' | 'BOOKING_COM' | 'VRBO' | 'OTHER';

export const CALENDAR_CHANNEL_LABELS: Record<CalendarChannel, string> = {
  AIRBNB: 'Airbnb',
  BOOKING_COM: 'Booking.com',
  VRBO: 'Vrbo',
  OTHER: 'Other',
};

export interface CalendarFeed {
  id: string;
  listingId: string;
  channel: CalendarChannel;
  label: string | null;
  urlHost: string;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  failingSince: string | null;
  pausedAt: string | null;
  eventCount: number;
  skippedCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface CalendarConflict {
  id: string;
  channel: CalendarChannel;
  checkIn: string;
  checkOut: string;
}

export type BookingSource = 'GUEST' | 'HOST';

export type StayPaymentMethod = 'CASH' | 'BANK_ACCOUNT' | 'MPESA_PAYBILL' | 'MPESA_TILL';

export interface QuoteLine {
  kind:
    | 'NIGHT'
    | 'DISCOUNT'
    | 'LAST_MINUTE'
    | 'EARLY_BIRD'
    | 'CLEANING'
    | 'EXTRA_GUESTS'
    | 'PROMO'
    | 'ADJUSTMENT';
  date?: string;
  label: string;
  amount: string;
}

export type PromoCodeKind = 'PERCENT' | 'AMOUNT';

export interface PromoCode {
  id: string;
  code: string;
  kind: PromoCodeKind;
  percentBps: number | null;
  amountOff: string | null;
  listingId: string | null;
  listingTitle: string | null;
  validFrom: string | null;
  validTo: string | null;
  minNights: number | null;
  maxUses: number | null;
  active: boolean;
  usesInHand: number;
  createdAt: string;
  updatedAt: string;
}

export interface BookingQuoteResponse {
  quote: {
    nights: number;
    lines: QuoteLine[];
    total: string;
  };
  rules: ApiStayRules;
  dueNow: string;
  balanceDueOn: string | null;
  available: boolean;
  problems: string[];
}

export interface StayPaymentItem {
  id: string;
  number: string;
  kind: 'PAYMENT' | 'REFUND';
  method: StayPaymentMethod;
  channelId: string | null;
  amount: string;
  reference: string | null;
  receivedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface Booking {
  id: string;
  code: string;
  kind: BookingKind;
  status: BookingStatus;
  source: BookingSource;
  unitId: string;
  propertyId: string;
  listingId: string;
  unit: { id: string; number: string };
  property: { id: string; code: string; name: string };
  listing: { id: string; title: string };
  checkIn: string;
  checkOut: string;
  guests: number;
  holdExpiresAt: string | null;
  requestExpiresAt: string | null;
  balanceDueOn: string | null;
  rules: ApiStayRules;
  guestNote: string | null;
  hostNote: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  createdAt: string;
  updatedAt: string;
  guest: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
  } | null;
  total?: string;
  dueNow?: string;
  amountPaid?: string;
  amountRefunded?: string;
  /** What the guest still owes (after payments, refunds and any write-off). */
  owed?: string;
  /** A balance the host gave up on (guest left without paying). */
  writeOff?: { amount: string; at: string | null; reason: string | null } | null;
  lines?: QuoteLine[];
  payments?: StayPaymentItem[];
  registration?: StaffRegistrationView | null;
  calendarConflicts?: CalendarConflict[];
}

export type GuestIdDocument = 'NATIONAL_ID' | 'PASSPORT' | 'OTHER';

export interface StaffRegistrationPerson {
  id: string;
  position: number;
  name: string;
  document: GuestIdDocument | null;
  nationality: string | null;
  idNumber: string | null;
  hasPhoto: boolean;
}

export interface StaffRegistrationView {
  completedAt: string | null;
  arrivalTime: string | null;
  carPlate: string | null;
  rulesAcceptedAt: string | null;
  people: StaffRegistrationPerson[];
}

export interface CalendarUnit {
  unitId: string;
  listingId: string;
  unitNumber: string;
  title: string;
  property: { id: string; code: string; name: string };
}

export interface CalendarItem {
  id: string;
  unitId: string;
  listingId: string;
  kind: BookingKind;
  status: BookingStatus;
  checkIn: string;
  checkOut: string;
  guestName: string | null;
  hostNote: string | null;
  channel?: CalendarChannel | null;
  code: string;
}

export interface CalendarResponse {
  units: CalendarUnit[];
  items: CalendarItem[];
}
