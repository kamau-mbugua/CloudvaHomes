export type ApplicantSource =
  | 'WEBSITE'
  | 'WHATSAPP'
  | 'FACEBOOK'
  | 'WALK_IN'
  | 'PHONE'
  | 'REFERRAL'
  | 'OTHER';

export type ApplicantStatus =
  | 'ENQUIRY'
  | 'VIEWING'
  | 'APPLIED'
  | 'APPROVED'
  | 'CONVERTED'
  | 'REJECTED'
  | 'WITHDRAWN';

export type ViewingStatus = 'BOOKED' | 'ATTENDED' | 'NO_SHOW' | 'CANCELLED';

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

export interface ApplicantDetail extends ApplicantListItem {
  updatedAt: string;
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
