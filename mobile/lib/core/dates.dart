import 'package:intl/intl.dart';

/// The API's dates are `YYYY-MM-DD` (Nairobi calendar days) and timestamps are ISO-8601.
DateTime? parseDay(String? s) => s == null ? null : DateTime.tryParse(s);

/// "2026-10-28" → "28 Oct 2026".
String formatDay(String? day) {
  final d = parseDay(day);
  return d == null ? '—' : DateFormat('d MMM yyyy').format(d);
}

/// ISO timestamp → "28 Oct 2026, 14:05" in the device's time zone.
String formatTimestamp(String? iso) {
  final d = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  return d == null ? '—' : DateFormat('d MMM yyyy, HH:mm').format(d);
}

/// "2026-10" → "Oct 2026".
String formatPeriod(String? period) {
  final d = period == null ? null : DateTime.tryParse('$period-01');
  return d == null ? '—' : DateFormat('MMM yyyy').format(d);
}

/// DateTime → "2026-10-28".
String toDay(DateTime d) => DateFormat('yyyy-MM-dd').format(d);

/// "2026-10" → "Oct" (chart axis labels).
String formatPeriodShort(String? period) {
  final d = period == null ? null : DateTime.tryParse('$period-01');
  return d == null ? '—' : DateFormat('MMM').format(d);
}

/// Today in Nairobi (UTC+3, no daylight saving) as "YYYY-MM-DD".
String todayIso([DateTime? now]) =>
    toDay((now ?? DateTime.now()).toUtc().add(const Duration(hours: 3)));

/// ISO-8601 timestamp → Nairobi calendar day formatted as "26 Nov 2026".
String formatNairobiDay(String? iso) {
  if (iso == null || iso.isEmpty) return '—';
  final parsed = DateTime.tryParse(iso);
  if (parsed == null) return formatDay(iso);
  return formatDay(todayIso(parsed));
}

/// "2026-11" + 1 → "2026-12".
String shiftPeriod(String period, int months) {
  final parts = period.split('-');
  if (parts.length != 2) return period;
  final y = int.tryParse(parts[0]);
  final m = int.tryParse(parts[1]);
  if (y == null || m == null) return period;
  final total = y * 12 + (m - 1) + months;
  final ny = total ~/ 12;
  final nm = (total % 12) + 1;
  return '$ny-${nm.toString().padLeft(2, '0')}';
}
