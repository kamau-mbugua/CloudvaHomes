import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/notifications/push_service.dart';
import 'package:hodi/features/staff/more/viewings_screen.dart';

import 'helpers.dart';

void main() {
  test(
    '15a. push actionUrl /app/viewings and /app/applicants/... route to /staff/more/viewings',
    () {
      for (final url in const [
        '/app/viewings',
        '/app/viewings?propertyId=p1',
        '/app/applicants',
        '/app/applicants/app-123',
      ]) {
        final r = mobileRouteForActionUrl(url);
        expect(r?.route, '/staff/more/viewings', reason: url);
        expect(r?.mode, AppMode.staff, reason: url);
      }
    },
  );

  testWidgets(
    '15b. Viewings screen lists viewings, shows Attended / No-show only after startsAt, and posts outcome',
    (tester) async {
      // Fixed "now": 2026-12-09 11:00 Nairobi (08:00Z).
      // Viewing 1 at 10:00 Nairobi (07:00Z) -> started -> Attended & No-show shown.
      // Viewing 2 at 14:00 Nairobi (11:00Z) -> future -> Attended & No-show hidden.
      final now = DateTime.parse('2026-12-09T08:00:00.000Z');
      var v1Status = 'BOOKED';

      final adapter = FakeAdapter({
        'GET /viewings': (req) => page([
          {
            'id': 'v-past',
            'startsAt': '2026-12-09T07:00:00.000Z',
            'status': v1Status,
            'cancelReason': null,
            'applicant': {
              'id': 'a-1',
              'name': 'Wanjiku Mwangi',
              'phone': '+254712111222',
              'status': 'VIEWING',
            },
            'vacancy': {'id': 'vac-1', 'title': 'Sunny 2BR'},
            'unit': {'id': 'u-1', 'number': 'B2'},
            'property': {'id': 'p-1', 'name': 'Sunrise Courts'},
          },
          {
            'id': 'v-future',
            'startsAt': '2026-12-09T11:00:00.000Z',
            'status': 'BOOKED',
            'cancelReason': null,
            'applicant': {
              'id': 'a-2',
              'name': 'Brian Otieno',
              'phone': '+254722333444',
              'status': 'VIEWING',
            },
            'vacancy': {'id': 'vac-1', 'title': 'Sunny 2BR'},
            'unit': {'id': 'u-1', 'number': 'B2'},
            'property': {'id': 'p-1', 'name': 'Sunrise Courts'},
          },
        ]),
        'POST /viewings/v-past/attended': (req) {
          v1Status = 'ATTENDED';
          return {
            'data': {'id': 'v-past', 'status': 'ATTENDED'},
          };
        },
      });

      await pumpScreen(
        tester,
        StaffViewingsScreen(clock: () => now),
        adapter: adapter,
        permissions: {'applicants:view', 'applicants:update'},
      );

      expect(find.text('Wanjiku Mwangi'), findsOneWidget);
      expect(find.text('Brian Otieno'), findsOneWidget);
      expect(find.text('10:00'), findsOneWidget);
      expect(find.text('14:00'), findsOneWidget);
      expect(find.text('Unit B2 · Sunrise Courts'), findsNWidgets(2));
      expect(find.text('Call'), findsNWidgets(2));
      expect(find.text('WhatsApp'), findsNWidgets(2));

      // Only the started viewing (10:00) has Attended / No-show buttons; the 14:00 one does not!
      expect(find.text('Attended'), findsOneWidget);
      expect(find.text('No-show'), findsOneWidget);

      await tester.tap(find.text('Attended'));
      await tester.pumpAndSettle();

      expect(adapter.sent('POST', '/viewings/v-past/attended'), hasLength(1));
      // Once v-past becomes ATTENDED, neither card has an active Attended button!
      expect(find.text('No-show'), findsNothing);
    },
  );
}
