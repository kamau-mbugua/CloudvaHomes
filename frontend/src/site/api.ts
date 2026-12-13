export class PublicSiteApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: { field: string; message: string }[];

  constructor(
    status: number,
    code: string,
    message: string,
    details: { field: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'PublicSiteApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  const res = await fetch(`/api/v1/public${path}`, {
    ...init,
    headers: {
      ...(init?.body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => null)) as
    | {
        data?: T;
        error?: {
          code?: string;
          message?: string;
          details?: { field: string; message: string }[];
        };
      }
    | null;
  if (!res.ok) {
    const code = json?.error?.code ?? 'REQUEST_FAILED';
    const message = json?.error?.message ?? `Request failed (${res.status})`;
    const details = json?.error?.details ?? [];
    throw new PublicSiteApiError(res.status, code, message, details);
  }
  return (json?.data ?? (json as unknown as T)) as T;
}

export interface PublicListingSummary {
  id: string;
  title: string;
  area: string | null;
  coverUrl: string | null;
  fromPrice: string;
  maxGuests: number;
  bedrooms: number;
  bathrooms: number;
  totalPrice?: string;
  nights?: number;
}

export interface PublicSiteData {
  redirectTo?: string;
  kind?: 'HOST' | 'LANDLORD' | 'AGENCY';
  slug: string;
  businessName: string;
  about: string | null;
  logoUrl: string | null;
  contactPhone: string | null;
  whatsappPhone: string | null;
  houseRules: string | null;
  checkInTime: string;
  checkOutTime: string;
  theme?: { preset: string; brandColor: string | null };
  legalPages?: { key: string; title: string }[];
  listings: PublicListingSummary[];
  embedEnabled?: boolean;
  rentProperties?: { id: string; name: string }[];
}

export interface PublicVacancyMoveInLine {
  description: string;
  amount: number;
  refundable: boolean;
}

export interface PublicVacancy {
  id: string;
  title: string;
  description: string | null;
  rentAmount: number;
  moveInCosts: {
    lines: PublicVacancyMoveInLine[];
    total: number;
  };
  availableFrom: string;
  bedrooms: number | null;
  bathrooms: number | null;
  furnished: boolean;
  features: string[];
  coverUrl: string | null;
  photos: { id: string; url: string; caption: string | null; position: number }[];
  property: { name: string; location: string | null };
  contactPhone: string | null;
  whatsappPhone: string | null;
}

export interface PublicLegalPage {
  key: string;
  title: string;
  text: string;
  updatedAt: string | null;
}

export interface PublicListingDetail {
  id: string;
  title: string;
  description: string | null;
  area: string | null;
  /** The exact pin the host picked, with its Google Maps link. */
  location: { address: string; lat: number; lng: number; placeId: string | null; mapUrl: string } | null;
  /** Google Maps browser key for the embedded map (null: show the link only). */
  mapsKey: string | null;
  bedrooms: number;
  bathrooms: number;
  maxGuests: number;
  amenities: string[];
  nightlyPrice: string;
  weekendPrice: string | null;
  cleaningFee: string;
  weeklyDiscountBps: number;
  minNights: number;
  photoUrls: string[];
  photos: { id: string; url: string; caption: string | null; position: number }[];
  cancellationText: string;
  payWhenText: string;
  bookingMode: 'INSTANT' | 'REQUEST';
  reviews?: PublicListingReviews | null;
}

export interface PublicReviewCategories {
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
}

export interface PublicListingReviewItem {
  id: string;
  guestFirstName: string;
  month: string;
  overall: number;
  comment: string | null;
  hostReply: string | null;
  hostRepliedAt: string | null;
  removed?: boolean;
  removalReason?: string | null;
  createdAt: string;
}

export interface PublicListingReviews {
  count: number;
  average: number | null;
  categories: PublicReviewCategories | null;
  items: PublicListingReviewItem[];
}

export interface PublicQuoteLine {
  kind: string;
  label: string;
  amount: string;
}

export interface PublicQuoteResponse {
  nights: number;
  lines: PublicQuoteLine[];
  total: string;
  dueNow: string;
  balanceDueOn: string | null;
  payWhen?: 'FULL' | 'DEPOSIT' | 'ON_ARRIVAL';
  payWhenText: string;
  cancellationText: string;
  bookingMode: 'INSTANT' | 'REQUEST';
  canPayInApp: boolean;
  /** False when the dates can't be booked as chosen; `problems` says why, in plain words. */
  available: boolean;
  problems: string[];
  promo?: { code: string; applied: boolean; problem: string | null } | null;
}

export interface PublicBookingDetail {
  code: string;
  status: string;
  listing: {
    id: string;
    title: string;
    area: string | null;
  };
  dates: {
    checkIn: string;
    checkOut: string;
    nights: number;
  };
  guests: number;
  lines: PublicQuoteLine[];
  total: string;
  amountPaid: string;
  amountRefunded: string;
  owed: string;
  dueNow: string;
  balanceDueOn: string | null;
  payWhenText: string;
  cancellationText: string;
  holdExpiresAt: string | null;
  checkInInstructions: string | null;
  /** Phase 22: once confirmed; the door code only on check-in day, paid (else a note). */
  houseManual?: string | null;
  accessCode?: string | null;
  accessCodeNote?: string | null;
  registration?: PublicRegistrationView | null;
  selfCheck?: PublicSelfCheckState | null;
  review?: PublicBookingReviewState | null;
  address: string | null;
  /** Google Maps link to the place, when the host pinned it. */
  mapUrl: string | null;
  paybill: { number: string; accountRef: string } | null;
  canPayInApp: boolean;
  contact: {
    businessName: string;
    phone: string | null;
    whatsappPhone: string | null;
    checkInTime: string;
    checkOutTime: string;
  };
}

export interface PublicSelfCheckState {
  canArrive: boolean;
  canLeave: boolean;
  note: string | null;
}

export interface PublicBookingReviewGiven {
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
  overall: number;
  comment: string | null;
  guestFirstName: string;
  month: string;
  hostReply: string | null;
  hostRepliedAt: string | null;
  removed?: boolean;
  removalReason?: string | null;
  createdAt: string;
}

export type PublicBookingReviewState =
  | { canReview: true }
  | { canReview: false; given: PublicBookingReviewGiven };

export type PublicGuestIdDocument = 'NATIONAL_ID' | 'PASSPORT' | 'OTHER';

export interface PublicRegistrationPerson {
  id: string;
  position: number;
  name: string;
  document: PublicGuestIdDocument | null;
  nationality: string | null;
  idNumber: string | null;
  hasPhoto: boolean;
  photoUploadId?: string | null;
}

export interface PublicRegistrationView {
  required: boolean;
  editable: boolean;
  completedAt: string | null;
  guestIdPhotos: boolean;
  houseRules: string | null;
  privacyNotice: string;
  leadGuestName: string;
  arrivalTime: string | null;
  carPlate: string | null;
  rulesAcceptedAt: string | null;
  people: PublicRegistrationPerson[];
}

export type PublicApplicationDocumentKind =
  | 'ID_DOCUMENT'
  | 'PAYSLIP'
  | 'BANK_STATEMENT'
  | 'OTHER';

export type PublicIncomeRange =
  | 'UNDER_20K'
  | 'FROM_20K_TO_50K'
  | 'FROM_50K_TO_100K'
  | 'FROM_100K_TO_250K'
  | 'OVER_250K';

export interface PublicApplicationDocument {
  id: string;
  kind: PublicApplicationDocumentKind;
}

export interface PublicApplicationView {
  businessName: string;
  vacancy: {
    title: string;
    propertyName: string;
    rentAmount: number;
  };
  firstName: string | null;
  documents: PublicApplicationDocument[];
}

export const publicSiteApi = {
  getSite: (slug: string) => req<PublicSiteData>(`/sites/${encodeURIComponent(slug)}`),

  legal: (slug: string, doc: string) =>
    req<PublicLegalPage>(`/sites/${encodeURIComponent(slug)}/legal/${encodeURIComponent(doc)}`),

  getAvailable: (slug: string, checkIn: string, checkOut: string, guests: number) =>
    req<{ listings: PublicListingSummary[] }>(
      `/sites/${encodeURIComponent(slug)}/available?checkIn=${encodeURIComponent(checkIn)}&checkOut=${encodeURIComponent(checkOut)}&guests=${guests}`,
    ),

  getListing: (slug: string, listingId: string) =>
    req<PublicListingDetail>(
      `/sites/${encodeURIComponent(slug)}/listings/${encodeURIComponent(listingId)}`,
    ),

  getAvailability: (slug: string, listingId: string, from: string, to: string) =>
    req<{
      unavailable: string[];
      noCheckIn: string[];
      minNights: Record<string, number>;
      fillGapNights: boolean;
    }>(
      `/sites/${encodeURIComponent(slug)}/listings/${encodeURIComponent(listingId)}/availability?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),

  quote: (
    slug: string,
    listingId: string,
    body: { checkIn: string; checkOut: string; guests: number; promoCode?: string },
  ) =>
    req<PublicQuoteResponse>(
      `/sites/${encodeURIComponent(slug)}/listings/${encodeURIComponent(listingId)}/quote`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  verifyPhone: (slug: string, phone: string) =>
    req<{ sent: boolean }>(`/sites/${encodeURIComponent(slug)}/verify`, {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  createBooking: (
    slug: string,
    body: {
      listingId: string;
      checkIn: string;
      checkOut: string;
      guests: number;
      name: string;
      phone: string;
      email?: string;
      note?: string;
      code: string;
      promoCode?: string;
    },
  ) =>
    req<{ code: string; status: string; link: string }>(
      `/sites/${encodeURIComponent(slug)}/bookings`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  getBooking: (token: string) =>
    req<PublicBookingDetail>(`/bookings/${encodeURIComponent(token)}`),

  payBooking: (token: string, phone?: string) =>
    req<{ id: string; status: string }>(`/bookings/${encodeURIComponent(token)}/pay`, {
      method: 'POST',
      body: JSON.stringify(phone ? { phone } : {}),
    }),

  requestCancelCode: (token: string) =>
    req<{ sent: boolean }>(`/bookings/${encodeURIComponent(token)}/cancel/verify`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  cancelBooking: (token: string, code: string) =>
    req<{ refund: string }>(`/bookings/${encodeURIComponent(token)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  selfCheckIn: (token: string) =>
    req<{ status: string }>(`/bookings/${encodeURIComponent(token)}/check-in`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  selfCheckOut: (token: string) =>
    req<{ status: string }>(`/bookings/${encodeURIComponent(token)}/check-out`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  submitReview: (
    token: string,
    body: {
      cleanliness: number;
      accuracy: number;
      location: number;
      value: number;
      comment?: string | null;
    },
  ) =>
    req<PublicBookingReviewGiven>(`/bookings/${encodeURIComponent(token)}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listRent: (
    slug: string,
    params?: { propertyId?: string; bedrooms?: number; maxRent?: number },
  ) => {
    const qs = new URLSearchParams();
    if (params?.propertyId) qs.set('propertyId', params.propertyId);
    if (params?.bedrooms !== undefined) qs.set('bedrooms', String(params.bedrooms));
    if (params?.maxRent !== undefined) qs.set('maxRent', String(params.maxRent));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return req<{ vacancies: PublicVacancy[] }>(
      `/sites/${encodeURIComponent(slug)}/rent${suffix}`,
    );
  },

  getRent: (slug: string, id: string) =>
    req<PublicVacancy>(
      `/sites/${encodeURIComponent(slug)}/rent/${encodeURIComponent(id)}`,
    ),

  getRentViewingTimes: (slug: string, id: string) =>
    req<{ times: string[] }>(
      `/sites/${encodeURIComponent(slug)}/rent/${encodeURIComponent(id)}/viewing-times`,
    ),

  verifyRentPhone: (slug: string, id: string, phone: string) =>
    req<{ sent: boolean }>(
      `/sites/${encodeURIComponent(slug)}/rent/${encodeURIComponent(id)}/verify`,
      {
        method: 'POST',
        body: JSON.stringify({ phone }),
      },
    ),

  submitRentEnquiry: (
    slug: string,
    id: string,
    body: {
      name: string;
      phone: string;
      code: string;
      moveInDate?: string;
      message?: string;
      viewingAt?: string;
      source?: string;
    },
  ) =>
    req<{ received: boolean; viewing: { startsAt: string } | null }>(
      `/sites/${encodeURIComponent(slug)}/rent/${encodeURIComponent(id)}/enquiries`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  getApplication: (token: string) =>
    req<PublicApplicationView>(`/applications/${encodeURIComponent(token)}`),

  uploadApplicationDocument: (
    token: string,
    kind: PublicApplicationDocumentKind,
    file: File,
  ) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file, file.name);
    return req<PublicApplicationDocument>(
      `/applications/${encodeURIComponent(token)}/documents`,
      {
        method: 'POST',
        body: form,
      },
    );
  },

  deleteApplicationDocument: (token: string, documentId: string) =>
    req<void>(
      `/applications/${encodeURIComponent(token)}/documents/${encodeURIComponent(documentId)}`,
      { method: 'DELETE' },
    ),

  submitApplication: (
    token: string,
    body: {
      firstName: string;
      lastName: string;
      email?: string;
      idNumber: string;
      employer?: string;
      occupation?: string;
      incomeRange: PublicIncomeRange;
      currentLandlordName?: string;
      currentLandlordPhone?: string;
      occupants: number;
      moveInDate?: string;
      consent: boolean;
    },
  ) =>
    req<{ submitted: boolean }>(`/applications/${encodeURIComponent(token)}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  verifyWaitlistPhone: (slug: string, phone: string) =>
    req<{ sent: boolean }>(`/sites/${encodeURIComponent(slug)}/waitlist/verify`, {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  joinWaitlist: (
    slug: string,
    body: {
      name: string;
      phone: string;
      code: string;
      propertyId?: string;
      minBedrooms?: number;
      maxRent?: number;
      consent: boolean;
    },
  ) =>
    req<{ joined: boolean; expiresAt: string }>(`/sites/${encodeURIComponent(slug)}/waitlist`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  stopWaitlist: (token: string) =>
    req<{ stopped: boolean; message?: string }>(`/waitlist/${encodeURIComponent(token)}/stop`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  saveBookingRegistration: (
    token: string,
    body: {
      arrivalTime?: string | null;
      carPlate?: string | null;
      rulesAccepted?: boolean;
      people: Array<{
        name: string;
        document?: PublicGuestIdDocument | null;
        nationality?: string | null;
        idNumber?: string | null;
        keepIdNumber?: boolean;
        photoUploadId?: string | null;
      }>;
    },
  ) =>
    req<PublicRegistrationView>(`/bookings/${encodeURIComponent(token)}/registration`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  uploadBookingRegistrationPhoto: (token: string, file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return req<{ id: string; contentType: string; size: number }>(
      `/bookings/${encodeURIComponent(token)}/registration/photos`,
      {
        method: 'POST',
        body: form,
      },
    );
  },
};

/** A smaller WebP size of a public photo (the API makes 160, 480 and 1024 px). */
export function photoSrc(url: string | null, width: 160 | 480 | 1024): string | null {
  return url ? `${url}?w=${width}` : null;
}
