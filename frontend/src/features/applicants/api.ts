import { ApiError, api } from '../../lib/api/client';

export const applicantKeys = {
  all: ['applicants'] as const,
  list: (filters: Record<string, unknown>) => ['applicants', 'list', filters] as const,
  detail: (id: string) => ['applicants', 'detail', id] as const,
  inviteLink: (id: string) => ['applicants', 'invite-link', id] as const,
  viewings: (filters: Record<string, unknown>) => ['viewings', 'list', filters] as const,
  slots: (propertyId: string) => ['viewing-slots', propertyId] as const,
  waitlist: (filters: Record<string, unknown>) => ['waitlist', 'list', filters] as const,
};

export async function openUploadInNewTab(uploadId: string): Promise<void> {
  const win = window.open('about:blank', '_blank', 'noopener,noreferrer');
  try {
    const blob = await api.blob(`/uploads/${encodeURIComponent(uploadId)}/content`);
    const url = URL.createObjectURL(blob);
    if (win) {
      win.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch (err) {
    if (win) win.close();
    throw err;
  }
}

export function applicantErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'APPLICANT_EXISTS':
        return 'This person already has an open enquiry for this vacancy.';
      case 'APPLICANT_CLOSED':
        return 'This applicant is closed and can no longer be changed.';
      case 'APPLICANT_ALREADY_APPLIED':
        return 'This applicant has already submitted their application.';
      case 'APPLICANT_NOT_APPLIED':
        return 'Only a submitted application can be approved.';
      case 'APPLICANT_NOT_APPROVED':
        return 'Approve the application first before converting into a tenant.';
      case 'VACANCY_CLOSED':
        return 'This vacancy is closed.';
      case 'SITE_NOT_PUBLISHED':
        return 'Set up and publish your public site before sending application links.';
      case 'UNIT_OCCUPIED':
        return 'Someone still lives in this unit. Record their move-out before moving the new tenant in.';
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
      case 'WAITLIST_EXISTS':
        return 'This phone number is already on your active waitlist.';
      case 'VALIDATION_FAILED':
      case 'VALIDATION_ERROR': {
        const first = Object.values(error.fieldErrors)[0];
        return first || error.message;
      }
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}
