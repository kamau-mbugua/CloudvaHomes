import 'package:intl/intl.dart';

import '../../core/dates.dart';
import '../../core/money.dart';
import 'host_models.dart' show SeasonRule, SpecialPrice, hostMinorToInt;
import 'host_setup.dart' show CalendarFeed, PromoCode;

const _seasonMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/// Monday-first display order; value matches JS `getUTCDay()` (0=Sun..6=Sat).
const _checkInWeekdays = <({int value, String short})>[
  (value: 1, short: 'Mon'),
  (value: 2, short: 'Tue'),
  (value: 3, short: 'Wed'),
  (value: 4, short: 'Thu'),
  (value: 5, short: 'Fri'),
  (value: 6, short: 'Sat'),
  (value: 0, short: 'Sun'),
];

final _mmDdRe = RegExp(r'^(\d{2})-(\d{2})$');
final _wholeShillingsFmt = NumberFormat('#,##0');

/// Display label for an external calendar channel.
String calendarChannelLabel(String channel) => switch (channel) {
  'AIRBNB' => 'Airbnb',
  'BOOKING_COM' => 'Booking.com',
  'VRBO' => 'Vrbo',
  _ => 'Other',
};

/// Appends `skip={feedId}` (URL-encoded) to an export calendar URL so the channel doesn't
/// re-import its own bookings.
String channelExportUrl(String baseUrl, String feedId) {
  final sep = baseUrl.contains('?') ? '&' : '?';
  return '$baseUrl${sep}skip=${Uri.encodeQueryComponent(feedId)}';
}

/// Sync summary line for an imported calendar feed.
String feedSyncLine(CalendarFeed f) {
  final synced = (f.lastSyncAt?.trim().isNotEmpty ?? false)
      ? 'Last synced ${formatTimestamp(f.lastSyncAt)}'
      : 'Not synced yet';
  return '$synced · ${f.eventCount} dates blocked';
}

/// Error line for an imported calendar feed, or null when there is no error.
String? feedErrorLine(CalendarFeed f) {
  final err = f.lastError?.trim() ?? '';
  if (err.isEmpty) return null;
  if (f.failingSince?.trim().isNotEmpty ?? false) {
    return '$err · Failing since ${formatTimestamp(f.failingSince)}';
  }
  return err;
}

/// Formats `MM-DD` (e.g. `"12-24"` -> `"24 Dec"`). Returns [mmDd] unchanged if invalid.
String formatSeasonDay(String mmDd) {
  final m = _mmDdRe.firstMatch(mmDd);
  if (m == null) return mmDd;
  final month = int.tryParse(m.group(1)!);
  final day = int.tryParse(m.group(2)!);
  if (month == null || month < 1 || month > 12) return mmDd;
  if (day == null || day < 1 || day > 31) return mmDd;
  return '$day ${_seasonMonths[month - 1]}';
}

/// Formats a yearly season rule matching the web's `formatSeasonSummary`.
String formatSeasonSummary(SeasonRule s) {
  final range = '${formatSeasonDay(s.fromDay)} to ${formatSeasonDay(s.toDay)}';
  final details = <String>[];
  if (s.nightlyPrice != null) {
    details.add(formatKes(s.nightlyPrice!));
  } else if (s.adjustBps != null) {
    final pct = (s.adjustBps! / 100).round();
    details.add(pct > 0 ? '+$pct%' : '$pct%');
  }
  if (s.minNights != null) {
    details.add('min ${s.minNights} ${s.minNights == 1 ? 'night' : 'nights'}');
  }
  if (s.maxNights != null) {
    details.add('max ${s.maxNights} ${s.maxNights == 1 ? 'night' : 'nights'}');
  }
  if (s.checkInDays.isNotEmpty) {
    final days = [
      for (final w in _checkInWeekdays)
        if (s.checkInDays.contains(w.value)) w.short,
    ];
    if (days.isNotEmpty) {
      details.add('check-in ${days.join('/')}');
    }
  }
  return details.isNotEmpty
      ? '${s.name} ($range): ${details.join(', ')}'
      : '${s.name} ($range)';
}

/// Formats one special date price row.
String specialPriceLine(SpecialPrice p) {
  final base =
      '${formatDay(p.fromDate)} to ${formatDay(p.toDate)}: '
      '${formatKes(hostMinorToInt(p.nightlyPrice))}';
  final label = p.label?.trim() ?? '';
  return label.isEmpty ? base : '$base ($label)';
}

/// Formats a promo code's discount ("10% off", "12.5% off", "KES 1,000 off", or "—").
String formatPromoDiscount(PromoCode p) {
  if (p.kind == 'PERCENT' && p.percentBps != null) {
    final bps = p.percentBps!;
    if (bps % 100 == 0) return '${bps ~/ 100}% off';
    final pct = (bps / 100)
        .toStringAsFixed(2)
        .replaceFirst(RegExp(r'0+$'), '')
        .replaceFirst(RegExp(r'\.$'), '');
    return '$pct% off';
  }
  if (p.amountOff != null) {
    final shillings = (p.amountOff! / 100).round();
    return 'KES ${_wholeShillingsFmt.format(shillings)} off';
  }
  return '—';
}

/// Formats a promo code's usage ("{usesInHand} of {maxUses} used" or "{usesInHand} used").
String formatPromoUses(PromoCode p) => p.maxUses != null
    ? '${p.usesInHand} of ${p.maxUses} used'
    : '${p.usesInHand} used';

/// Formats a promo code's valid date window.
String promoDatesLine(PromoCode p) {
  final hasFrom = p.validFrom?.trim().isNotEmpty ?? false;
  final hasTo = p.validTo?.trim().isNotEmpty ?? false;
  if (hasFrom && hasTo) {
    return '${formatDay(p.validFrom)} to ${formatDay(p.validTo)}';
  }
  if (hasFrom) return 'From ${formatDay(p.validFrom)}';
  if (hasTo) return 'Until ${formatDay(p.validTo)}';
  return 'Any date';
}
