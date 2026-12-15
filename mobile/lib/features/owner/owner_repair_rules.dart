// Pure owner repair-approval rules. No Flutter imports.
// Mirrors `OwnerRepairsSection` / `OwnerPendingRepairCard` in `OwnerPortal.tsx`.

const ownerMaxNoteLength = 2000;

String ownerRepairLocation({required String propertyName, String? unitNumber}) {
  final unit = unitNumber?.trim() ?? '';
  return '$propertyName · ${unit.isNotEmpty ? 'Unit $unit' : 'Whole property'}';
}

String ownerAgencyHint(Iterable<String> agencyNames) {
  final unique = <String>{
    for (final name in agencyNames)
      if (name.trim().isNotEmpty) name.trim(),
  };
  if (unique.length == 1) {
    return '${unique.first} will tell the vendor once you approve.';
  }
  return 'The agency will tell the vendor once you approve.';
}

int _compareIsoAsc(String? a, String? b) {
  final aEmpty = a == null || a.isEmpty;
  final bEmpty = b == null || b.isEmpty;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  return a.compareTo(b);
}

int _compareIsoDesc(String? a, String? b) {
  final aEmpty = a == null || a.isEmpty;
  final bEmpty = b == null || b.isEmpty;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  return b.compareTo(a);
}

/// Filters by [selectedPropertyId] when set, sorts waiting repairs oldest-first by
/// `requestedAt`, sorts decided repairs newest-first by `decidedAt`, and caps decided
/// repairs at [decidedLimit] (default 5).
({List<T> waiting, List<T> decided}) mergeOwnerRepairs<T>({
  required Iterable<T> pending,
  required Iterable<T> decided,
  required String? Function(T item) propertyIdOf,
  required String? Function(T item) requestedAtOf,
  required String? Function(T item) decidedAtOf,
  String? selectedPropertyId,
  int decidedLimit = 5,
}) {
  final filterProp = selectedPropertyId != null && selectedPropertyId.isNotEmpty
      ? selectedPropertyId
      : null;

  final filteredWaiting = [
    for (final item in pending)
      if (filterProp == null || propertyIdOf(item) == filterProp) item,
  ]..sort((a, b) => _compareIsoAsc(requestedAtOf(a), requestedAtOf(b)));

  final filteredDecided = [
    for (final item in decided)
      if (filterProp == null || propertyIdOf(item) == filterProp) item,
  ]..sort((a, b) => _compareIsoDesc(decidedAtOf(a), decidedAtOf(b)));

  return (
    waiting: filteredWaiting,
    decided: filteredDecided.take(decidedLimit).toList(),
  );
}

Map<String, Object?> ownerDecisionBody(String? note) {
  final trimmed = note?.trim() ?? '';
  return {if (trimmed.isNotEmpty) 'note': trimmed};
}
