export type VacancyStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED';
export type VacancyCloseReason = 'TENANCY_STARTED' | 'WITHDRAWN';

export interface VacancyPhoto {
  id: string;
  uploadId: string;
  position: number;
  caption: string | null;
}

export interface MoveInCostLine {
  description: string;
  amount: number;
  refundable: boolean;
}

export interface MoveInCosts {
  lines: MoveInCostLine[];
  total: number;
}

export interface VacancyListItem {
  id: string;
  status: VacancyStatus;
  title: string;
  description: string | null;
  rentAmount: number;
  availableFrom: string;
  bedrooms: number | null;
  bathrooms: number | null;
  features: string[];
  furnished: boolean;
  publishedAt: string | null;
  closedAt: string | null;
  closeReason: VacancyCloseReason | null;
  daysOpen: number;
  coverUploadId: string | null;
  unit: { id: string; number: string };
  property: { id: string; code: string; name: string; location: string | null };
  createdAt: string;
  updatedAt: string;
}

export interface VacancyDetail extends VacancyListItem {
  photos: VacancyPhoto[];
  moveInCosts: MoveInCosts;
  openEnquiriesCount?: number;
  bookedViewingsCount?: number;
}

export interface VacancyShare {
  url: string;
  shortUrl: string;
  text: string;
  whatsappUrl: string;
  facebookUrl: string;
}
