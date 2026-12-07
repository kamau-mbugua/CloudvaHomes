export type VisitorPassKind = 'ONE_OFF' | 'REPEATING';
export type VisitorPassState = 'UPCOMING' | 'VALID' | 'USED_UP' | 'EXPIRED' | 'CANCELLED';
export type GateVerdict =
  | 'VALID'
  | 'NOT_YET'
  | 'EXPIRED'
  | 'NOT_TODAY'
  | 'OUTSIDE_HOURS'
  | 'USED_UP'
  | 'CANCELLED'
  | 'RESIDENT_LEFT'
  | 'NOT_FOUND';
export type WalkInStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'GUARD_ADMITTED'
  | 'GUARD_REFUSED';

export interface RepeatScheduleView {
  days: number[];
  from: string;
  to: string;
  label: string;
}

export interface UnitResidentOption {
  id: string;
  fullName: string;
}

export interface ResidentVisitorPass {
  id: string;
  kind: VisitorPassKind;
  repeat: RepeatScheduleView | null;
  property: { id: string; name: string };
  unit: { id: string; number: string };
  visitorName: string;
  visitorPhone: string;
  validFrom: string;
  validTo: string;
  maxEntries: number;
  entriesUsed: number;
  entriesUsedToday: number | null;
  entriesLeft: number;
  resendCount: number;
  status: 'ACTIVE' | 'CANCELLED';
  state: VisitorPassState;
  code: string;
  passUrl: string;
  canCancel: boolean;
  canResend: boolean;
  cancelledAt: string | null;
  createdAt: string;
  smsSent?: boolean;
}

export type PublicVisitorPass =
  | {
      valid: false;
      message: string;
    }
  | {
      valid: true;
      kind: VisitorPassKind;
      repeat: RepeatScheduleView | null;
      state: VisitorPassState;
      propertyName: string;
      unitNumber: string;
      visitorName: string;
      validFrom: string;
      validTo: string;
      entriesLeft: number;
      entriesUsed: number;
      entriesUsedToday: number | null;
      maxEntries: number;
      code: string;
      qrContent: string;
      organizationName: string;
      privacyPolicyUrl: string | null;
    };

export interface GateCheckPass {
  id: string;
  kind: VisitorPassKind;
  repeat: RepeatScheduleView | null;
  visitorName: string;
  visitorPhoneMasked: string;
  unitNumber: string;
  residentFirstName: string;
  validFrom: string;
  validTo: string;
  entriesUsed: number;
  entriesUsedToday: number | null;
  maxEntries: number;
  entriesLeft: number;
}

export interface GateCheckResult {
  verdict: GateVerdict;
  pass: GateCheckPass | null;
}

export interface GateInsideItem {
  entryId: string;
  source: 'PASS' | 'WALK_IN';
  visitorPassId: string | null;
  walkInId: string | null;
  visitorName: string;
  unitNumber: string;
  residentFirstName: string | null;
  plate: string | null;
  enteredAt: string;
}

export interface StaffVisitorPass {
  id: string;
  kind: VisitorPassKind;
  repeat: RepeatScheduleView | null;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string };
  resident: { id: string; name: string };
  visitorName: string;
  visitorPhone: string;
  validFrom: string;
  validTo: string;
  maxEntries: number;
  entriesUsed: number;
  entriesUsedToday: number | null;
  entriesLeft: number;
  status: 'ACTIVE' | 'CANCELLED';
  state: VisitorPassState;
  canCancel: boolean;
  cancelledAt: string | null;
  createdAt: string;
  smsSent?: boolean;
}

export interface StaffGateEvent {
  id: string;
  source: 'PASS' | 'WALK_IN';
  kind: 'ENTRY' | 'EXIT';
  entryEventId: string | null;
  plate: string | null;
  at: string;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string };
  visitorPassId: string | null;
  walkInId: string | null;
  visitorName: string;
  visitorPhone: string | null;
  residentName: string | null;
  recordedBy: { id: string; name: string };
}

export interface GateUnitOption {
  id: string;
  number: string;
  hasResidents: boolean;
}

export interface GateWalkInItem {
  id: string;
  propertyId: string;
  unit: { id: string; number: string };
  visitorName: string;
  plate: string | null;
  reason: string | null;
  status: WalkInStatus;
  statusLabel: string;
  decidedBy: string | null;
  decidedAt: string | null;
  askedAt: string;
  entryEventId: string | null;
  noticesSent: number;
  secondsUntilGuardCanDecide: number;
  canGuardDecide: boolean;
  canEnter: boolean;
  hasPhoto: boolean;
  photoUploadId: string | null;
  createdAt: string;
}

export interface GateWalkInsResponse {
  data: GateWalkInItem[];
  meta: {
    visitorPhotos: boolean;
    visitorPhotoDays: number;
  };
}

export interface ResidentWalkInItem {
  id: string;
  property: { id: string; name: string };
  unit: { id: string; number: string };
  visitorName: string;
  visitorPhone: string | null;
  plate: string | null;
  reason: string | null;
  status: WalkInStatus;
  closed: boolean;
  canAnswer: boolean;
  hasPhoto: boolean;
  statusLabel: string;
  decidedAt: string | null;
  askedAt: string;
  createdAt: string;
}

export interface PublicWalkInView {
  id: string;
  propertyName: string;
  unitNumber: string;
  visitorName: string;
  plate: string | null;
  reason: string | null;
  status: WalkInStatus;
  closed: boolean;
  canAnswer: boolean;
  hasPhoto: boolean;
  statusLabel: string;
  decidedAt: string | null;
  askedAt: string;
}

export interface StaffWalkInItem {
  id: string;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string };
  visitorName: string;
  visitorPhone: string | null;
  plate: string | null;
  reason: string | null;
  status: WalkInStatus;
  closed: boolean;
  statusLabel: string;
  decisionChannel: 'PORTAL' | 'SMS_LINK' | 'GUARD' | null;
  decidedByName: string | null;
  decidedAt: string | null;
  askedAt: string;
  entryEventId: string | null;
  hasPhoto: boolean;
  photoUploadId: string | null;
  recordedBy: { id: string; name: string };
  createdAt: string;
}

export type GateReportSource = 'ONE_OFF_PASS' | 'REPEATING_PASS' | 'WALK_IN';

export interface GateInsideAtRow {
  entryId: string;
  enteredAt: string;
  leftAt: string | null;
  visitorName: string;
  visitorPhone: string | null;
  plate: string | null;
  unitNumber: string;
  source: GateReportSource;
  residentName: string;
  recordedByName: string;
}

export interface GateInsideAtResponse {
  property: { id: string; code: string; name: string };
  at: string;
  rows: GateInsideAtRow[];
  notMarkedOutOlder: number;
}

export interface GateDailyCounts {
  entriesTotal: number;
  entriesOneOff: number;
  entriesRepeating: number;
  entriesWalkIn: number;
  exits: number;
  walkInsRecorded: number;
  walkInsRefused: number;
}

export interface GateDailyReportRow extends GateDailyCounts {
  date: string;
  propertyId: string;
  propertyCode: string;
  propertyName: string;
}

export interface GateDailyReportResponse {
  from: string;
  to: string;
  rows: GateDailyReportRow[];
  totals: GateDailyCounts;
}

export interface GateSettings {
  walkInGuardWaitMinutes: number;
  exportReasonRequired: boolean;
  privacyPolicyUrl: string | null;
  logRetentionMonths: number | null;
  arrearsPausesNewPasses: boolean;
  pausedPassesMessage: string | null;
  visitorPhotos: boolean;
  visitorPhotoDays: number;
}
