export type VisitorPassState = 'UPCOMING' | 'VALID' | 'USED_UP' | 'EXPIRED' | 'CANCELLED';
export type GateVerdict = 'VALID' | 'NOT_YET' | 'EXPIRED' | 'USED_UP' | 'CANCELLED' | 'NOT_FOUND';

export interface ResidentVisitorPass {
  id: string;
  property: { id: string; name: string };
  unit: { id: string; number: string };
  visitorName: string;
  visitorPhone: string;
  validFrom: string;
  validTo: string;
  maxEntries: number;
  entriesUsed: number;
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
      state: VisitorPassState;
      propertyName: string;
      unitNumber: string;
      visitorName: string;
      validFrom: string;
      validTo: string;
      entriesLeft: number;
      entriesUsed: number;
      maxEntries: number;
      code: string;
      qrContent: string;
      organizationName: string;
    };

export interface GateCheckPass {
  id: string;
  visitorName: string;
  visitorPhoneMasked: string;
  unitNumber: string;
  residentFirstName: string;
  validFrom: string;
  validTo: string;
  entriesUsed: number;
  maxEntries: number;
  entriesLeft: number;
}

export interface GateCheckResult {
  verdict: GateVerdict;
  pass: GateCheckPass | null;
}

export interface GateInsideItem {
  entryId: string;
  visitorPassId: string;
  visitorName: string;
  unitNumber: string;
  residentFirstName: string;
  plate: string | null;
  enteredAt: string;
}

export interface StaffVisitorPass {
  id: string;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string };
  resident: { id: string; name: string };
  visitorName: string;
  visitorPhone: string;
  validFrom: string;
  validTo: string;
  maxEntries: number;
  entriesUsed: number;
  entriesLeft: number;
  status: 'ACTIVE' | 'CANCELLED';
  state: VisitorPassState;
  canCancel: boolean;
  cancelledAt: string | null;
  createdAt: string;
}

export interface StaffGateEvent {
  id: string;
  kind: 'ENTRY' | 'EXIT';
  entryEventId: string | null;
  plate: string | null;
  at: string;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string };
  visitorPassId: string;
  visitorName: string;
  visitorPhone: string;
  residentName: string;
  recordedBy: { id: string; name: string };
}
