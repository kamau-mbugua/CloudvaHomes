import '../../core/dates.dart';

/// Weekday options (ISO Monday = 1 .. Sunday = 7), matching `WEEKDAY_OPTIONS` on the web.
const visitorWeekdayOptions = <({int day, String short, String label})>[
  (day: 1, short: 'Mon', label: 'Monday'),
  (day: 2, short: 'Tue', label: 'Tuesday'),
  (day: 3, short: 'Wed', label: 'Wednesday'),
  (day: 4, short: 'Thu', label: 'Thursday'),
  (day: 5, short: 'Fri', label: 'Friday'),
  (day: 6, short: 'Sat', label: 'Saturday'),
  (day: 7, short: 'Sun', label: 'Sunday'),
];

/// Badge label and tone (`good | warn | neutral | bad`) for a visitor pass state.
({String label, String tone}) passStateMeta(String state) => switch (state) {
  'VALID' => (label: 'Valid', tone: 'good'),
  'UPCOMING' => (label: 'Upcoming', tone: 'warn'),
  'USED_UP' => (label: 'Used up', tone: 'neutral'),
  'EXPIRED' => (label: 'Expired', tone: 'neutral'),
  'CANCELLED' => (label: 'Cancelled', tone: 'bad'),
  _ => (label: state, tone: 'neutral'),
};

/// Summary line for a resident visitor pass (before ` · Code {code}`), matching the web.
String formatPassLine({
  required String kind,
  required String validFrom,
  required String validTo,
  required int maxEntries,
  required int entriesUsed,
  int? entriesUsedToday,
  String? repeatLabel,
  required String code,
}) {
  final prefix = kind == 'REPEATING' && repeatLabel != null
      ? '$repeatLabel · until ${formatDay(validTo)} · ${entriesUsedToday ?? 0} of $maxEntries today'
      : '${validFrom == validTo ? formatDay(validFrom) : '${formatDay(validFrom)} – ${formatDay(validTo)}'} · Entries $entriesUsed / $maxEntries';
  return '$prefix · Code $code';
}

String _alreadyMessage(String statusLabel) {
  if (statusLabel.isEmpty) return 'Already decided.';
  return 'Already ${statusLabel[0].toLowerCase()}${statusLabel.substring(1)}.';
}

/// Wording shown on a resident's walk-in card, matching `walkInAnswerWording` on the web.
({bool canAnswer, String tone, String message}) walkInAnswerWording({
  required String status,
  required bool closed,
  required String statusLabel,
}) {
  if (status == 'PENDING' && !closed) {
    return (
      canAnswer: true,
      tone: 'open',
      message: 'This visitor is waiting at the gate. Let them in?',
    );
  }
  if (status == 'PENDING' && closed) {
    return (
      canAnswer: false,
      tone: 'closed',
      message: 'This request has closed.',
    );
  }
  if (status == 'APPROVED' || status == 'GUARD_ADMITTED') {
    return (
      canAnswer: false,
      tone: 'approved',
      message: _alreadyMessage(statusLabel),
    );
  }
  return (
    canAnswer: false,
    tone: 'rejected',
    message: _alreadyMessage(statusLabel),
  );
}

/// Whether a walk-in belongs under "At the gate now": still answerable, or asked on
/// [today] (a Nairobi `YYYY-MM-DD`). Mirrors `isAtGateNow` on the web.
bool isAtGateNow({
  required bool canAnswer,
  required String askedAt,
  required String today,
}) {
  if (canAnswer) return true;
  final parsed = DateTime.tryParse(askedAt);
  if (parsed == null) return false;
  return todayIso(parsed) == today;
}

/// Parses `HH:MM` into minutes since midnight; allows `24:00` (1440) only when [allowMidnightEnd] is true.
int? parseTimeMinute(String raw, {required bool allowMidnightEnd}) {
  final m = RegExp(r'^(\d{2}):(\d{2})$').firstMatch(raw.trim());
  if (m == null) return null;
  final hh = int.parse(m.group(1)!);
  final mm = int.parse(m.group(2)!);
  if (allowMidnightEnd && hh == 24 && mm == 0) return 1440;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

int? _dayDiff(String a, String b) {
  final da = DateTime.tryParse(a);
  final db = DateTime.tryParse(b);
  if (da == null || db == null) return null;
  final utcA = DateTime.utc(da.year, da.month, da.day);
  final utcB = DateTime.utc(db.year, db.month, db.day);
  return utcB.difference(utcA).inDays;
}

class RepeatFormInput {
  const RepeatFormInput({
    required this.days,
    required this.from,
    required this.to,
  });

  final List<int> days;
  final String from;
  final String to;
}

class ResidentPassFormInput {
  const ResidentPassFormInput({
    required this.visitorName,
    required this.visitorPhone,
    required this.validFrom,
    required this.validTo,
    required this.maxEntries,
    required this.unitId,
    required this.requiresUnitSelection,
    this.repeat,
  });

  final String visitorName;
  final String visitorPhone;
  final String validFrom;
  final String validTo;
  final int maxEntries;
  final String unitId;
  final bool requiresUnitSelection;
  final RepeatFormInput? repeat;
}

/// Validates repeating schedule inputs; returns null when valid, or the exact error message.
String? validateRepeatForm(RepeatFormInput repeat) {
  if (repeat.days.isEmpty) {
    return 'Pick at least one day of the week.';
  }
  if (repeat.days.toSet().length != repeat.days.length) {
    return 'Days cannot be duplicated.';
  }
  for (final d in repeat.days) {
    if (d < 1 || d > 7) {
      return 'Days must be Monday to Sunday.';
    }
  }
  final start = parseTimeMinute(repeat.from, allowMidnightEnd: false);
  if (start == null) {
    return 'Enter a valid start time (HH:MM).';
  }
  final end = parseTimeMinute(repeat.to, allowMidnightEnd: true);
  if (end == null) {
    return 'Enter a valid end time (HH:MM or 24:00).';
  }
  if (end <= start) {
    return 'End time must be after start time.';
  }
  if (end - start < 30) {
    return 'Time window must be at least 30 minutes.';
  }
  return null;
}

/// Validates the resident visitor-pass form in the exact web order; returns null when valid.
String? validateResidentPassForm(ResidentPassFormInput form, String today) {
  if (form.requiresUnitSelection && form.unitId.isEmpty) {
    return 'Select which unit this visitor is visiting.';
  }
  final name = form.visitorName.trim();
  if (name.length < 2 || name.length > 80) {
    return 'Enter the visitor’s name (2–80 characters).';
  }
  final phone = form.visitorPhone.trim();
  if (phone.length < 7) {
    return 'Enter a valid phone number.';
  }
  if (form.validFrom.isEmpty || form.validTo.isEmpty) {
    return 'Choose start and end dates.';
  }
  final lead = _dayDiff(today, form.validFrom);
  if (lead == null || lead < 0 || lead > 30) {
    return 'Start date must be from today up to 30 days ahead.';
  }
  final span = _dayDiff(form.validFrom, form.validTo);
  if (span == null || span < 0) {
    return 'End date must be on or after the start date.';
  }
  final maxSpan = form.repeat != null ? 90 : 7;
  if (span > maxSpan) {
    return form.repeat != null
        ? 'A repeating pass can cover at most 90 days.'
        : 'A pass can cover at most 7 days.';
  }
  if (form.maxEntries < 1 || form.maxEntries > 10) {
    return 'Allowed entries must be between 1 and 10.';
  }
  if (form.repeat != null) {
    return validateRepeatForm(form.repeat!);
  }
  return null;
}
