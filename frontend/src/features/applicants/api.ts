import { ApiError } from '../../lib/api/client';

export const applicantKeys = {
  all: ['applicants'] as const,
  list: (filters: Record<string, unknown>) => ['applicants', 'list', filters] as const,
  detail: (id: string) => ['applicants', 'detail', id] as const,
  viewings: (filters: Record<string, unknown>) => ['viewings', 'list', filters] as const,
  slots: (propertyId: string) => ['viewing-slots', propertyId] as const,
};

export function applicantErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'APPLICANT_EXISTS':
        return 'This person already has an open enquiry for this vacancy.';
      case 'APPLICANT_CLOSED':
        return 'This applicant is closed and can no longer be changed.';
      case 'VIEWING_NOT_BOOKED':
        return 'Only a booked viewing can be changed.';
      case 'VIEWING_NOT_STARTED':
        return 'You can only mark Attended or No-show once the viewing time has started.';
      case 'VIEWING_TIME_FULL':
        return 'That time has just been taken. Please pick another.';
      case 'VIEWING_TIME_INVALID':
        return 'That viewing time is not available.';
      case 'HOST_ORG_NO_APPLICANTS':
        return "Short-stay hosts don't have applicants.";
      case 'VALIDATION_FAILED': {
        const first = Object.values(error.fieldErrors)[0];
        return first || error.message;
      }
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}
