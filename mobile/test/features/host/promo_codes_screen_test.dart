import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/navigation.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/features/host/host_routes.dart';
import 'package:hodi/features/host/host_setup.dart';

import '../../staff/helpers.dart';

Session _hostSession(Set<String> permissions) => Session(
  accessToken: 'token',
  user: SessionUser(
    id: 'u1',
    firstName: 'Wanjiku',
    lastName: 'Host',
    email: 'host@example.invalid',
    phone: '+254700000001',
  ),
  organizations: [
    OrgMembership(
      id: 'o1',
      name: 'Cozy Stays',
      roleName: 'Owner',
      kind: 'HOST',
    ),
  ],
  activeOrganization: ActiveOrg(
    id: 'o1',
    name: 'Cozy Stays',
    kind: 'HOST',
    status: 'ACTIVE',
  ),
  properties: [SessionProperty(id: 'p1', code: 'P001', name: 'Ocean View')],
  permissions: permissions,
  tenantOf: const [],
  ownerOf: const [],
);

void main() {
  testWidgets(
    '16. Host More shows Promo codes with listings:view and opens /host/promo-codes; hidden without listings:view',
    (tester) async {
      phoneSize(tester);
      final adapter = FakeAdapter({
        'GET /host/promo-codes': (_) => {'data': <Object?>[]},
      });
      final router = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: '/host/more',
        routes: hostRoutes(),
      );
      addTearDown(router.dispose);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(fakeApi(adapter)),
            sessionProvider.overrideWith(
              () => FakeSession(
                _hostSession(const {'listings:view', 'site:view'}),
              ),
            ),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Promo codes'), findsOneWidget);
      expect(
        find.text('Discount codes guests enter on your booking site'),
        findsOneWidget,
      );
      // Right after Booking site.
      expect(
        tester.getTopLeft(find.text('Booking site')).dy,
        lessThan(tester.getTopLeft(find.text('Promo codes')).dy),
      );

      await tester.tap(find.text('Promo codes'));
      await tester.pumpAndSettle();
      expect(find.byType(PromoCodesScreen), findsOneWidget);
      expect(adapter.sent('GET', '/host/promo-codes'), hasLength(1));

      // Without listings:view -> no Promo codes row.
      await tester.pumpWidget(const SizedBox());
      await tester.pumpAndSettle();
      final router2 = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: '/host/more',
        routes: hostRoutes(),
      );
      addTearDown(router2.dispose);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(fakeApi(adapter)),
            sessionProvider.overrideWith(
              () => FakeSession(_hostSession(const {'site:view'})),
            ),
          ],
          child: MaterialApp.router(routerConfig: router2),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Promo codes'), findsNothing);
    },
  );

  testWidgets(
    '17. PromoCodesScreen shows active and paused codes with every line',
    (tester) async {
      phoneSize(tester);
      final adapter = FakeAdapter({
        'GET /host/promo-codes': (_) => {
          'data': [
            {
              'id': 'pc1',
              'code': 'KARIBU10',
              'kind': 'PERCENT',
              'percentBps': 1000,
              'amountOff': null,
              'listingTitle': null,
              'validFrom': '2026-12-01',
              'validTo': '2026-12-31',
              'minNights': 3,
              'maxUses': 20,
              'active': true,
              'usesInHand': 5,
            },
            {
              'id': 'pc2',
              'code': 'SAVE1K',
              'kind': 'FIXED',
              'percentBps': null,
              'amountOff': '100000',
              'listingTitle': 'Quiet 1BR retreat',
              'validFrom': null,
              'validTo': null,
              'minNights': null,
              'maxUses': null,
              'active': false,
              'usesInHand': 2,
            },
          ],
        },
      });

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(fakeApi(adapter)),
            sessionProvider.overrideWith(
              () => FakeSession(_hostSession(const {'listings:view'})),
            ),
          ],
          child: const MaterialApp(home: PromoCodesScreen()),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('KARIBU10'), findsOneWidget);
      expect(find.text('10% off · 3+ nights'), findsOneWidget);
      expect(find.text('All listings'), findsOneWidget);
      expect(find.text('1 Dec 2026 to 31 Dec 2026'), findsOneWidget);
      expect(find.text('5 of 20 used'), findsOneWidget);

      expect(find.text('SAVE1K'), findsOneWidget);
      expect(find.text('Paused'), findsOneWidget);
      // The chip is on the paused code's card, not the active one's.
      expect(
        find.descendant(
          of: find.ancestor(
            of: find.text('SAVE1K'),
            matching: find.byType(Row),
          ),
          matching: find.text('Paused'),
        ),
        findsOneWidget,
      );
      expect(find.text('KES 1,000 off'), findsOneWidget);
      expect(find.text('Quiet 1BR retreat'), findsOneWidget);
      expect(find.text('Any date'), findsOneWidget);
      expect(find.text('2 used'), findsOneWidget);

      expect(
        find.text('Add or change promo codes on KodiHQ on the web.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    '18. Empty state with foot, failed load with retry, and pull-to-refresh',
    (tester) async {
      phoneSize(tester);
      var fail = true;
      final adapter = FakeAdapter({
        'GET /host/promo-codes': (_) {
          if (fail) {
            return Reply(500, {
              'error': {
                'code': 'SERVER',
                'message': 'Could not load promo codes.',
              },
            });
          }
          return {'data': <Object?>[]};
        },
      });

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(fakeApi(adapter)),
            sessionProvider.overrideWith(
              () => FakeSession(_hostSession(const {'listings:view'})),
            ),
          ],
          child: const MaterialApp(home: PromoCodesScreen()),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Could not load promo codes.'), findsOneWidget);
      expect(adapter.sent('GET', '/host/promo-codes'), hasLength(1));

      fail = false;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();

      expect(adapter.sent('GET', '/host/promo-codes'), hasLength(2));
      expect(find.text('No promo codes yet'), findsOneWidget);
      expect(
        find.text(
          'Create a code like KARIBU10 for guests to enter on your booking site.',
        ),
        findsOneWidget,
      );
      expect(
        find.text('Add or change promo codes on KodiHQ on the web.'),
        findsOneWidget,
      );

      await tester.fling(
        find.byType(ListView).first,
        const Offset(0, 400),
        1000,
      );
      await tester.pumpAndSettle();
      expect(adapter.sent('GET', '/host/promo-codes'), hasLength(3));
    },
  );
}
