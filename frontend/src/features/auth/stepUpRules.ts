export interface StepUpOptions {
  authenticator: boolean;
  codeChannel: 'SMS' | 'EMAIL' | null;
  destinationMasked: string | null;
}

export type StepUpDialogMode = 'authenticator' | 'sent-code';

/** Chooses whether the step-up dialog asks for an authenticator code first or sends a code immediately. */
export function stepUpDialogMode(options: StepUpOptions | null | undefined): StepUpDialogMode {
  return options?.authenticator === true ? 'authenticator' : 'sent-code';
}

/** Label for switching from the authenticator prompt to a sent SMS/email code, or null when no contact exists. */
export function stepUpFallbackLabel(codeChannel: StepUpOptions['codeChannel'] | undefined): string | null {
  if (codeChannel === 'SMS') return 'Send a code by SMS instead';
  if (codeChannel === 'EMAIL') return 'Send a code by email instead';
  return null;
}
