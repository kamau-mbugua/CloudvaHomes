import { ApiError } from '../../lib/api/client';

export const vacancyKeys = {
  all: ['vacancies'] as const,
  list: (filters: Record<string, unknown>) => ['vacancies', 'list', filters] as const,
  detail: (id: string) => ['vacancies', 'detail', id] as const,
  share: (id: string) => ['vacancies', 'share', id] as const,
  waitlistMatches: (id: string) => ['vacancies', 'waitlist-matches', id] as const,
};

export function vacancyErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'UNIT_OCCUPIED':
        return 'Someone already lives in this unit. Give notice or move them out before advertising it.';
      case 'UNIT_INACTIVE':
        return 'This unit is marked unavailable. Activate it first.';
      case 'VACANCY_OPEN':
        return 'This unit already has an open vacancy.';
      case 'VACANCY_CLOSED':
        return 'This vacancy is closed and can no longer be changed.';
      case 'SITE_NOT_PUBLISHED':
        return error.message || 'Publish your public site first, in Settings → Public site.';
      case 'VACANCY_NOT_PUBLISHED':
        return 'Publish this vacancy before sharing it.';
      case 'HOST_ORG_NO_VACANCIES':
        return "Short-stay hosts don't have vacancies.";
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
