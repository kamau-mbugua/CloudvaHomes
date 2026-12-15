// Pure tenant maintenance progress and rating rules. No Flutter imports.
// Mirrors `frontend/src/features/tenant/requestProgress.ts` and `TenantPortal.tsx`.

const tenantProgressSteps = <({String key, String label})>[
  (key: 'REPORTED', label: 'Reported'),
  (key: 'ARRANGED', label: 'Arranged'),
  (key: 'IN_PROGRESS', label: 'Under way'),
  (key: 'CHECKING', label: 'Being checked'),
  (key: 'RESOLVED', label: 'Resolved'),
];

String tenantStageLabel(String stage) => switch (stage) {
  'REPORTED' => 'Reported',
  'ARRANGED' => 'Arranged',
  'IN_PROGRESS' => 'Under way',
  'CHECKING' => 'Being checked',
  'RESOLVED' => 'Resolved',
  'CANCELLED' => 'Cancelled',
  _ => stage,
};

/// Returns `'good'`, `'warn'`, `'bad'` or `'neutral'`.
String tenantStageTone(String stage) => switch (stage) {
  'REPORTED' => 'bad',
  'ARRANGED' || 'IN_PROGRESS' || 'CHECKING' => 'warn',
  'RESOLVED' => 'good',
  _ => 'neutral',
};

({String label, bool isCancelled, int activeIndex}) tenantStageDisplay(
  String stage,
) {
  final isCancelled = stage == 'CANCELLED';
  final activeIndex = isCancelled
      ? -1
      : tenantProgressSteps.indexWhere((s) => s.key == stage);
  return (
    label: tenantStageLabel(stage),
    isCancelled: isCancelled,
    activeIndex: activeIndex,
  );
}

({bool showRateButton, bool showSavedRating}) tenantRatingDisplay({
  required bool canRate,
  required bool hasRating,
}) => (showRateButton: canRate && !hasRating, showSavedRating: hasRating);

bool showRepairTarget({required String stage, String? targetAt}) =>
    targetAt != null &&
    targetAt.isNotEmpty &&
    stage != 'RESOLVED' &&
    stage != 'CANCELLED';

Map<String, Object?> tenantRatingBody({required int stars, String? comment}) {
  final trimmed = comment?.trim() ?? '';
  return {'stars': stars, if (trimmed.isNotEmpty) 'comment': trimmed};
}
