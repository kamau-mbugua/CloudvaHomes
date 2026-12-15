import '../../../core/dates.dart';

/// Pure gate rules mirrored from `frontend/src/features/gate/rules.ts`,
/// `walkInRules.ts`, and `gateSettingsRules.ts`. No Flutter imports.

const qrPassPrefix = 'KODIHQ-PASS:';
const defaultVisitorPhotoDays = 30;

const _guardOnlyAllowed = {'gate:record', 'gate:view', 'properties:view'};

/// True when a staff session only holds Guard permissions (so login lands on `/staff/gate`).
bool isGuardOnlyPermissions(Iterable<String> permissions) {
  final list = permissions.toList(growable: false);
  if (list.isEmpty || !list.contains('gate:record')) return false;
  return list.every(_guardOnlyAllowed.contains);
}

/// Strips the `KODIHQ-PASS:` prefix and surrounding spaces from a scanned QR value.
String extractQrToken(String raw) {
  final trimmed = raw.trim();
  return trimmed.startsWith(qrPassPrefix)
      ? trimmed.substring(qrPassPrefix.length).trim()
      : trimmed;
}

/// Heading, detail and tone (`valid` or `invalid`) for a `POST /gate/check` verdict.
({String tone, String heading, String detail}) gateResultCard(
  String verdict, {
  String? scheduleLabel,
}) {
  final hasSchedule = scheduleLabel != null && scheduleLabel.isNotEmpty;
  return switch (verdict) {
    'VALID' => (
      tone: 'valid',
      heading: 'Valid pass',
      detail:
          'Check the visitor’s ID against the name below, then let them in.',
    ),
    'NOT_YET' => (
      tone: 'invalid',
      heading: 'Not valid yet',
      detail: 'This pass starts on a future date.',
    ),
    'EXPIRED' => (
      tone: 'invalid',
      heading: 'Pass expired',
      detail: 'The dates on this pass have passed.',
    ),
    'NOT_TODAY' => (
      tone: 'invalid',
      heading: 'Not valid today',
      detail: hasSchedule
          ? 'This repeating pass is only valid $scheduleLabel.'
          : 'This repeating pass is not valid on this day of the week.',
    ),
    'OUTSIDE_HOURS' => (
      tone: 'invalid',
      heading: 'Outside allowed hours',
      detail: hasSchedule
          ? 'Allowed hours: $scheduleLabel.'
          : 'This repeating pass is outside its allowed hours.',
    ),
    'USED_UP' => (
      tone: 'invalid',
      heading: 'No entries left',
      detail: 'Every allowed entry on this pass has been used.',
    ),
    'CANCELLED' => (
      tone: 'invalid',
      heading: 'Pass cancelled',
      detail: 'This pass was cancelled and cannot be used.',
    ),
    'RESIDENT_LEFT' => (
      tone: 'invalid',
      heading: 'Resident moved out',
      detail: 'The resident who made this pass no longer lives here.',
    ),
    _ => (
      tone: 'invalid',
      heading: 'Pass not found',
      detail: 'No visitor pass matches that code for this property.',
    ),
  };
}

/// Formats remaining seconds as "M:SS" (e.g. 125 -> "2:05", negative -> "0:00").
String formatCountdown(int seconds) {
  final safe = seconds < 0 ? 0 : seconds;
  final mins = safe ~/ 60;
  final secs = safe % 60;
  return '$mins:${secs.toString().padLeft(2, '0')}';
}

/// Card tone (`pending`, `approved`, `rejected`, `neutral`) and wording for a walk-in on
/// the guard's gate screen.
({String tone, String heading, String detail}) walkInCardState({
  required String status,
  String? decidedBy,
  required int noticesSent,
  required int secondsUntilGuardCanDecide,
  String? entryEventId,
}) {
  final hasDecider = decidedBy != null && decidedBy.isNotEmpty;
  if (entryEventId != null && entryEventId.isNotEmpty) {
    return (
      tone: 'neutral',
      heading: 'Already inside',
      detail: hasDecider ? 'Approved by $decidedBy.' : 'Checked in.',
    );
  }
  switch (status) {
    case 'APPROVED':
      return (
        tone: 'approved',
        heading: 'Let in',
        detail: hasDecider
            ? 'Approved by $decidedBy. Tap "Let in" to record entry.'
            : 'Approved by the resident. Tap "Let in" to record entry.',
      );
    case 'GUARD_ADMITTED':
      return (
        tone: 'approved',
        heading: 'Let in (guard decision)',
        detail: 'Tap "Let in" to record entry.',
      );
    case 'REJECTED':
      return (
        tone: 'rejected',
        heading: 'Turned away by the resident',
        detail: hasDecider
            ? '$decidedBy turned this visitor away.'
            : 'Do not let in.',
      );
    case 'GUARD_REFUSED':
      return (
        tone: 'rejected',
        heading: 'Turned away by the guard',
        detail: 'Do not let in.',
      );
    default:
      if (noticesSent == 0) {
        return (
          tone: 'pending',
          heading: 'No resident in this unit',
          detail: 'You can decide straight away.',
        );
      }
      if (secondsUntilGuardCanDecide > 0) {
        return (
          tone: 'pending',
          heading: 'Waiting for resident',
          detail:
              'Guard can decide in ${formatCountdown(secondsUntilGuardCanDecide)}.',
        );
      }
      return (
        tone: 'pending',
        heading: 'No answer from resident',
        detail: 'You can decide now: let them in or turn them away.',
      );
  }
}

/// Exact visitor photo notice shown to the visitor before the guard takes a photo.
String visitorPhotoNoticeText(int days) =>
    "The guard may take a photo of you. It is shown only to the resident you're visiting and the estate's staff, and deleted after $days days. You can ask not to have a photo taken.";

/// Schedule or valid-dates row on a checked pass card.
({String label, String value}) gatePassScheduleField({
  required String kind,
  String? repeatLabel,
  required String validFrom,
  required String validTo,
}) {
  if (kind == 'REPEATING' && repeatLabel != null && repeatLabel.isNotEmpty) {
    return (
      label: 'Schedule',
      value: '$repeatLabel · until ${formatDay(validTo)}',
    );
  }
  final dates = validFrom == validTo
      ? formatDay(validFrom)
      : '${formatDay(validFrom)} – ${formatDay(validTo)}';
  return (
    label: kind == 'REPEATING' ? 'Schedule' : 'Valid dates',
    value: dates,
  );
}

/// Entries-used row on a checked pass card.
({String label, String value}) gatePassEntriesField({
  required String kind,
  required int entriesUsed,
  int? entriesUsedToday,
  required int maxEntries,
}) {
  if (kind == 'REPEATING') {
    return (
      label: 'Entries today',
      value: '${entriesUsedToday ?? 0} of $maxEntries today',
    );
  }
  return (label: 'Entries', value: '$entriesUsed of $maxEntries used');
}
