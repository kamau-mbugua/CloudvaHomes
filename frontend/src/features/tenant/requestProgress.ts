export type TenantRequestStage =
  | 'REPORTED'
  | 'ARRANGED'
  | 'IN_PROGRESS'
  | 'CHECKING'
  | 'RESOLVED'
  | 'CANCELLED';

export const TENANT_PROGRESS_STEPS = [
  { key: 'REPORTED', label: 'Reported' },
  { key: 'ARRANGED', label: 'Arranged' },
  { key: 'IN_PROGRESS', label: 'Under way' },
  { key: 'CHECKING', label: 'Being checked' },
  { key: 'RESOLVED', label: 'Resolved' },
] as const;

export const TENANT_STAGE_LABELS: Record<TenantRequestStage, string> = {
  REPORTED: 'Reported',
  ARRANGED: 'Arranged',
  IN_PROGRESS: 'Under way',
  CHECKING: 'Being checked',
  RESOLVED: 'Resolved',
  CANCELLED: 'Cancelled',
};

export interface TenantStageDisplay {
  label: string;
  isCancelled: boolean;
  activeIndex: number;
  steps: typeof TENANT_PROGRESS_STEPS;
}

export function tenantStageDisplay(stage: TenantRequestStage): TenantStageDisplay {
  const isCancelled = stage === 'CANCELLED';
  const activeIndex = isCancelled
    ? -1
    : TENANT_PROGRESS_STEPS.findIndex((s) => s.key === stage);
  return {
    label: TENANT_STAGE_LABELS[stage] ?? stage,
    isCancelled,
    activeIndex,
    steps: TENANT_PROGRESS_STEPS,
  };
}

export function tenantRatingDisplay(req: {
  canRate?: boolean;
  rating?: { stars: number; comment: string | null; ratedAt: string } | null;
}): { showRateButton: boolean; showSavedRating: boolean } {
  const hasRating = Boolean(req.rating);
  return {
    showRateButton: Boolean(req.canRate) && !hasRating,
    showSavedRating: hasRating,
  };
}
