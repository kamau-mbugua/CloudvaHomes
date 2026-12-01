export type ApplicantSource =
  | 'WEBSITE'
  | 'WHATSAPP'
  | 'FACEBOOK'
  | 'WAITLIST'
  | 'EMBED'
  | 'WALK_IN'
  | 'PHONE'
  | 'REFERRAL'
  | 'OTHER';

export type WaitlistStatus = 'ACTIVE' | 'REMOVED';

export type ApplicantStatus =
  | 'ENQUIRY'
  | 'VIEWING'
  | 'APPLIED'
  | 'APPROVED'
  | 'CONVERTED'
  | 'REJECTED'
  | 'WITHDRAWN';

export type ViewingStatus = 'BOOKED' | 'ATTENDED' | 'NO_SHOW' | 'CANCELLED';

export type IncomeRange =
  | 'UNDER_20K'
  | 'FROM_20K_TO_50K'
  | 'FROM_50K_TO_100K'
  | 'FROM_100K_TO_250K'
  | 'OVER_250K';

export type ApplicantDocumentKind = 'ID_DOCUMENT' | 'PAYSLIP' | 'BANK_STATEMENT' | 'OTHER';

export interface ViewingSlot {
  id?: string;
  weekday: number;
  startTime: string;
  endTime: string;
  slotMinutes: number;
  capacity: number;
}

export interface PropertyViewingSlots {
  slots: ViewingSlot[];
  nextTimes: string[];
}

export interface NextViewingSummary {
  id: string;
  startsAt: string;
  status: ViewingStatus;
}

export interface ApplicantListItem {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  moveInDate: string | null;
  message: string | null;
  source: ApplicantSource;
  status: ApplicantStatus;
  tenancyId?: string | null;
  convertedAt?: string | null;
  closedAt: string | null;
  closeReason: string | null;
  createdAt: string;
  vacancy: { id: string; title: string; status: string };
  unit: { id: string; number: string };
  property: { id: string; name: string };
  nextViewing: NextViewingSummary | null;
}

export interface ApplicantViewing {
  id: string;
  startsAt: string;
  status: ViewingStatus;
  cancelReason: string | null;
  createdAt: string;
}

export interface ApplicantNote {
  id: string;
  body: string;
  createdAt: string;
  author: {
    id: string;
    firstName: string;
    lastName: string;
    name: string;
  } | null;
}

export interface ApplicantDocumentItem {
  id: string;
  kind: ApplicantDocumentKind;
  uploadId: string;
  createdAt: string;
}

export interface ApplicantInviteLink {
  link: string;
  shortLink: string;
  expiresAt: string;
}

export interface ApplicantDetail extends Omit<ApplicantListItem, 'vacancy'> {
  updatedAt: string;
  invitedAt: string | null;
  applyTokenExpiresAt: string | null;
  firstName: string | null;
  lastName: string | null;
  idNumberHint: string | null;
  idNumberMasked: string | null;
  employer: string | null;
  occupation: string | null;
  incomeRange: IncomeRange | null;
  currentLandlordName: string | null;
  currentLandlordPhone: string | null;
  occupants: number | null;
  appliedAt: string | null;
  consentAt: string | null;
  approvedAt: string | null;
  approvedBy: {
    id: string;
    firstName: string;
    lastName: string;
    name: string;
  } | null;
  tenancyId: string | null;
  tenancyEndDate: string | null;
  tenancyStatus: 'ACTIVE' | 'NOTICE' | 'ENDED' | null;
  convertedAt: string | null;
  vacancy: {
    id: string;
    title: string;
    status: string;
    rentAmount: number;
    bedrooms?: number | null;
    availableFrom: string;
  };
  documents: ApplicantDocumentItem[];
  viewings: ApplicantViewing[];
  notes: ApplicantNote[];
}

export interface ViewingItem {
  id: string;
  startsAt: string;
  status: ViewingStatus;
  cancelReason: string | null;
  applicant: {
    id: string;
    name: string;
    phone: string;
    status: ApplicantStatus;
  };
  vacancy: { id: string; title: string };
  unit: { id: string; number: string };
  property: { id: string; name: string };
}

export interface WaitlistEntryItem {
  id: string;
  name: string;
  phone: string;
  propertyId: string | null;
  property: { id: string; code: string; name: string } | null;
  minBedrooms: number | null;
  maxRent: number | null;
  status: WaitlistStatus;
  source: ApplicantSource;
  consentAt: string;
  expiresAt: string;
  lastNotifiedAt: string | null;
  createdAt: string;
}
