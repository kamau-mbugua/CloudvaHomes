import '../../core/dates.dart';

/// Ordered report reasons shown when a host reports a guest review to KodiHQ.
const List<({String value, String label})> reviewReportReasons = [
  (value: 'NOT_A_GUEST', label: 'Not written by a real guest'),
  (value: 'OFFENSIVE', label: 'Abusive, hateful or threatening'),
  (value: 'PERSONAL_INFO', label: "Shares someone's private information"),
  (value: 'UNRELATED', label: 'Not about the stay, or spam'),
  (value: 'OTHER', label: 'Something else'),
];

String reviewReportReasonLabel(String? value) {
  if (value == null || value.isEmpty) return '—';
  for (final r in reviewReportReasons) {
    if (r.value == value) return r.label;
  }
  return value;
}

/// Summary line under the "Reviews" heading on a listing.
String reviewSummary(int count, double? average) {
  if (count <= 0) return 'No reviews yet';
  final label = count == 1 ? '1 review' : '$count reviews';
  if (average == null) return label;
  return '★ ${average.toStringAsFixed(1)} · $label';
}

/// Moderation line shown under a guest review, or null when `state` is `NONE`.
String? reviewModerationLine({
  required String state,
  String? reportedAt,
  String? reportReason,
  String? decisionNote,
}) {
  switch (state) {
    case 'REPORTED':
      final day = formatNairobiDay(reportedAt);
      final reason = reviewReportReasonLabel(reportReason);
      return 'Reported to KodiHQ on $day: $reason';
    case 'KEPT':
      final note = decisionNote?.trim() ?? '';
      return note.isEmpty
          ? 'KodiHQ kept this review.'
          : 'KodiHQ kept this review: $note';
    case 'REMOVED':
      final note = decisionNote?.trim() ?? '';
      return note.isEmpty ? 'Removed by KodiHQ.' : 'Removed by KodiHQ: $note';
    default:
      return null;
  }
}

bool reportNoteRequired(String reason) => reason == 'OTHER';

Map<String, Object?> reportBody(String reason, String note) {
  final trimmed = note.trim();
  return {'reason': reason, 'note': trimmed.isEmpty ? null : trimmed};
}

Map<String, Object?> replyBody(String text) => {'text': text.trim()};

/// Summary line for the pre-arrival form on a booking.
String registrationSummary({
  String? completedAt,
  String? arrivalTime,
  String? carPlate,
}) {
  final buf = StringBuffer(
    (completedAt?.trim().isNotEmpty ?? false) ? 'Done' : 'Not yet complete',
  );
  if (arrivalTime?.trim().isNotEmpty ?? false) {
    buf.write(' · Arrival ${arrivalTime!.trim()}');
  }
  if (carPlate?.trim().isNotEmpty ?? false) {
    buf.write(' · Car ${carPlate!.trim()}');
  }
  return buf.toString();
}

String idDocumentLabel(String? document) => switch (document) {
  'NATIONAL_ID' => 'National ID',
  'PASSPORT' => 'Passport',
  'OTHER' => 'Other',
  _ => '—',
};

String personIdLine({String? document, String? nationality, String? idNumber}) {
  final doc = idDocumentLabel(document);
  final nat = (nationality?.trim().isNotEmpty ?? false)
      ? nationality!.trim()
      : '—';
  final num = (idNumber?.trim().isNotEmpty ?? false) ? idNumber!.trim() : '—';
  return '$doc · $nat · $num';
}

String earlierRatingsText(double average, int count) =>
    'Earlier stays: ★ ${average.toStringAsFixed(1)} from $count '
    '${count == 1 ? 'rating' : 'ratings'}';

Map<String, Object?> guestRatingBody(int stars, String note) {
  final trimmed = note.trim();
  return {'stars': stars, 'note': trimmed.isEmpty ? null : trimmed};
}
