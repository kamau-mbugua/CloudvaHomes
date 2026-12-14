import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/dates.dart';
import 'package:hodi/features/host/booking_detail_screen.dart';

import '../../staff/helpers.dart';

Map<String, Object?> _bookingJson({
  String id = 'b-1',
  String code = 'B00042',
  String guestName = 'Amina Hassan',
  List<Map<String, Object?>> conflicts = const [],
}) {
  final today = todayIso();
  return {
    'id': id,
    'code': code,
    'status': 'CONFIRMED',
    'source': 'DIRECT',
    'checkIn': today,
    'checkOut': '2099-12-31',
    'nights': 2,
    'guests': 2,
    'cleaningDone': true,
    'listing': {'id': 'l-1', 'title': 'Kilimani Studio'},
    'unit': {'id': 'u-1', 'number': 'A1'},
    'property': {'id': 'p-1', 'code': 'P01', 'name': 'Kilimani House'},
    'guest': {
      'id': 'g-1',
      'name': guestName,
      'phone': '+254722000111',
      'email': 'amina@example.invalid',
    },
    'total': '1600000',
    'amountPaid': '1600000',
    'amountRefunded': '0',
    'owed': '0',
    'lines': const <Object?>[],
    'payments': const <Object?>[],
    'activity': const <Object?>[],
    'calendarConflicts': conflicts,
  };
}

void main() {
  testWidgets(
    '7. booking detail shows conflict banner and Not a double booking with bookings:update, calling dismiss',
    (tester) async {
      var dismissed = false;
      final adapter = FakeAdapter({
        'GET /host/bookings/b-1': (_) => {
          'data': _bookingJson(
            conflicts: dismissed
                ? const []
                : const [
                    {
                      'id': 'ev-1',
                      'channel': 'AIRBNB',
                      'checkIn': '2027-01-12',
                      'checkOut': '2027-01-15',
                    },
                  ],
          ),
        },
        'POST /host/calendar-conflicts/ev-1/dismiss': (_) {
          dismissed = true;
          return {
            'data': {'ok': true},
          };
        },
      });

      await pumpScreen(
        tester,
        const BookingDetailScreen(bookingId: 'b-1'),
        adapter: adapter,
        permissions: const {'bookings:view', 'bookings:update'},
        orgKind: 'HOST',
      );

      expect(
        find.text(
          'Possible double booking: Airbnb has this unit booked 12 → 15 Jan. '
          'Check both bookings and cancel one where it was made. '
          "If it's this same stay, tap Not a double booking.",
        ),
        findsOneWidget,
      );
      expect(find.text('Not a double booking'), findsOneWidget);

      await tester.tap(find.text('Not a double booking'));
      await tester.pumpAndSettle();

      expect(
        adapter.sent('POST', '/host/calendar-conflicts/ev-1/dismiss'),
        hasLength(1),
      );
      expect(find.text('Not a double booking'), findsNothing);
    },
  );

  testWidgets(
    '7. booking detail hides Not a double booking button without bookings:update',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /host/bookings/b-1': (_) => {
          'data': _bookingJson(
            conflicts: const [
              {
                'id': 'ev-1',
                'channel': 'BOOKING_COM',
                'checkIn': '2027-01-12',
                'checkOut': '2027-01-15',
              },
            ],
          ),
        },
      });

      await pumpScreen(
        tester,
        const BookingDetailScreen(bookingId: 'b-1'),
        adapter: adapter,
        permissions: const {'bookings:view'},
        orgKind: 'HOST',
      );

      expect(
        find.textContaining(
          'Possible double booking: Booking.com has this unit booked',
        ),
        findsOneWidget,
      );
      expect(find.text('Not a double booking'), findsNothing);
    },
  );

  testWidgets(
    '8. booking detail no-show dialog: Cancel sends nothing, Mark no-show sends once',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /host/bookings/b-1': (_) => {'data': _bookingJson()},
        'POST /host/bookings/b-1/no-show': (_) => {'data': _bookingJson()},
      });

      await pumpScreen(
        tester,
        const BookingDetailScreen(bookingId: 'b-1'),
        adapter: adapter,
        permissions: const {'bookings:view', 'bookings:update'},
        orgKind: 'HOST',
      );

      // Open overflow menu and tap Mark no-show.
      await tester.tap(find.byTooltip('More actions'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Mark no-show'));
      await tester.pumpAndSettle();

      expect(find.text('Mark Amina Hassan as a no-show?'), findsOneWidget);
      expect(
        find.text(
          "B00042 closes and its nights become free to book. This can't be undone.",
        ),
        findsOneWidget,
      );

      // Cancel sends nothing.
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(adapter.sent('POST', '/host/bookings/b-1/no-show'), isEmpty);

      // Confirm sends no-show once.
      await tester.tap(find.byTooltip('More actions'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Mark no-show'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Mark no-show'));
      await tester.pumpAndSettle();
      expect(adapter.sent('POST', '/host/bookings/b-1/no-show'), hasLength(1));
    },
  );
}
