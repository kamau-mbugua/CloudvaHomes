import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hodi/core/config.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/core/web_pages.dart';
import 'package:hodi/core/widgets/notifications_sheet.dart';

import '../staff/helpers.dart';

void main() {
  Future<void> pumpSheetHost(
    WidgetTester tester, {
    required FakeAdapter adapter,
    required Future<bool> Function(Uri) opener,
    required List<String> navigatedRoutes,
  }) async {
    tester.view.physicalSize = const Size(900, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();

    final router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (context, _) => Scaffold(
            body: Center(
              child: FilledButton(
                onPressed: () => NotificationsSheet.show(context),
                child: const Text('Open notifications'),
              ),
            ),
          ),
        ),
        GoRoute(
          path: '/other',
          builder: (_, _) {
            navigatedRoutes.add('/other');
            return const Scaffold(body: Text('Other'));
          },
        ),
      ],
    );
    addTearDown(router.dispose);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(fakeApi(adapter)),
          openWebPageProvider.overrideWithValue(opener),
        ],
        child: MaterialApp.router(
          theme: hodiTheme(Brightness.light).copyWith(
            bottomSheetTheme: const BottomSheetThemeData(
              constraints: BoxConstraints(maxWidth: 900),
            ),
          ),
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Map<String, Object?> notifResponse(String actionUrl) => {
    'data': [
      {
        'id': 'n1',
        'kind': 'TENANCY',
        'title': 'Renewal offer ready',
        'body': 'Review your lease renewal offer.',
        'createdAt': '2026-12-15T10:00:00.000Z',
        'actionUrl': actionUrl,
        'readAt': null,
      },
    ],
    'meta': {'unreadCount': 1},
  };

  testWidgets(
    '3. Tapping a /o/abc notification marks it read, closes sheet, opens webPageUrl without changing route',
    (tester) async {
      final opened = <Uri>[];
      final routes = <String>[];
      final adapter = FakeAdapter({
        'GET /notifications': (_) => notifResponse('/o/abc'),
        'POST /notifications/n1/read': (_) => {
          'data': {'ok': true},
        },
      });

      await pumpSheetHost(
        tester,
        adapter: adapter,
        opener: (uri) async {
          opened.add(uri);
          return true;
        },
        navigatedRoutes: routes,
      );

      await tester.tap(find.text('Open notifications'));
      await tester.pumpAndSettle();
      expect(find.text('Renewal offer ready'), findsOneWidget);

      await tester.tap(find.text('Renewal offer ready'));
      await tester.pumpAndSettle();

      expect(adapter.sent('POST', '/notifications/n1/read'), hasLength(1));
      expect(find.text('Renewal offer ready'), findsNothing);
      expect(opened, [Uri.parse('${AppConfig.webUrl}/o/abc')]);
      expect(routes, isEmpty);
      expect(find.text('Open notifications'), findsOneWidget);
    },
  );

  testWidgets(
    '4. Failed web open from notifications sheet shows failure SnackBar',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /notifications': (_) => notifResponse('/l/tok123'),
        'POST /notifications/n1/read': (_) => {
          'data': {'ok': true},
        },
      });

      await pumpSheetHost(
        tester,
        adapter: adapter,
        opener: (_) async => false,
        navigatedRoutes: <String>[],
      );

      await tester.tap(find.text('Open notifications'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Renewal offer ready'));
      await tester.pumpAndSettle();

      expect(find.text('Couldn’t open the page. Try again.'), findsOneWidget);
    },
  );
}
