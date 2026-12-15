import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hodi/core/api/api_client.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/dates.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/features/host/listing_editor_screen.dart';

import '../../staff/helpers.dart';

class _HoldableAdapter implements HttpClientAdapter {
  _HoldableAdapter(this.handler);

  final Object? Function(RequestOptions request) handler;
  final requests = <RequestOptions>[];
  final _holds = <String, Completer<void>>{};

  Completer<void> hold(String key) {
    final c = Completer<void>();
    _holds[key] = c;
    return c;
  }

  List<RequestOptions> sent(String method, String path) => [
    for (final r in requests)
      if (r.method == method && _path(r) == path) r,
  ];

  static String _path(RequestOptions r) =>
      r.uri.path.replaceFirst('/api/v1', '');

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final key = '${options.method} ${_path(options)}';
    final gate = _holds.remove(key);
    if (gate != null) await gate.future;
    final res = handler(options);
    final reply = res is Reply ? res : Reply(200, res);
    return ResponseBody.fromString(
      jsonEncode(reply.body),
      reply.status,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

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

Map<String, Object?> _listingJson({
  List<Map<String, Object?>> specialPrices = const [],
  List<Map<String, Object?>> seasons = const [],
}) => {
  'id': 'l1',
  'unitId': 'u-l1',
  'unit': {'id': 'u-l1', 'number': '401'},
  'property': {'id': 'p1', 'code': 'P001', 'name': 'Ocean View'},
  'title': 'Quiet 1BR retreat',
  'bedrooms': 1,
  'bathrooms': 1,
  'maxGuests': 2,
  'amenities': ['Wi-Fi'],
  'nightlyPrice': '500000',
  'weekendPrice': '550000',
  'cleaningFee': '50000',
  'minNights': 1,
  'maxNights': null,
  'checkInFrom': '14:00',
  'checkOutBy': null,
  'published': true,
  'photos': <Object?>[],
  'specialPrices': specialPrices,
  'seasons': seasons,
};

Map<String, Object?> _feedJson({
  required String id,
  required String channel,
  String? label,
  required String urlHost,
  String? lastSyncAt,
  String? lastError,
  String? failingSince,
  String? pausedAt,
  int eventCount = 0,
}) => {
  'id': id,
  'channel': channel,
  'label': label,
  'urlHost': urlHost,
  'lastSyncAt': lastSyncAt,
  'lastError': lastError,
  'failingSince': failingSince,
  'pausedAt': pausedAt,
  'eventCount': eventCount,
};

const _icalUrl = 'https://api.kodihq.co.ke/api/v1/public/ical/tok-123.ics';

Future<GoRouter> _pumpEditor(
  WidgetTester tester,
  HttpClientAdapter adapter, {
  String? listingId = 'l1',
  Set<String> permissions = const {'listings:view', 'listings:update'},
}) async {
  phoneSize(tester);
  await tester.pumpWidget(const SizedBox());
  await tester.pumpAndSettle();

  final dio = Dio(BaseOptions(baseUrl: 'https://test.invalid/api/v1'))
    ..httpClientAdapter = adapter;
  final api = ApiClient(
    baseUrl: 'https://test.invalid/api/v1',
    dio: dio,
    enableLogging: false,
  );
  final router = GoRouter(
    initialLocation: '/editor',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => const Scaffold(body: Text('Host home')),
      ),
      GoRoute(
        path: '/editor',
        builder: (_, _) => ListingEditorScreen(listingId: listingId),
      ),
    ],
  );
  addTearDown(router.dispose);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        sessionProvider.overrideWith(
          () => FakeSession(_hostSession(permissions)),
        ),
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  return router;
}

Finder _mainList() => find
    .descendant(of: find.byType(ListView), matching: find.byType(Scrollable))
    .first;

Future<void> _scrollTo(WidgetTester tester, Finder finder) async {
  await tester.scrollUntilVisible(finder, 250, scrollable: _mainList());
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    '7. With listings:update, all four cards show in order after Live and before Reviews, with synced and failing/paused feeds',
    (tester) async {
      const syncedAt = '2026-12-10T09:00:00.000Z';
      const failingAt = '2026-12-03T08:00:00.000Z';

      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {
          'data': _listingJson(
            specialPrices: [
              {
                'id': 'sp1',
                'fromDate': '2026-12-24',
                'toDate': '2026-12-26',
                'nightlyPrice': '850000',
                'label': 'Christmas',
              },
            ],
            seasons: [
              {
                'id': 's1',
                'name': 'High',
                'fromDay': '07-01',
                'toDay': '08-31',
                'adjustBps': 2000,
              },
            ],
          ),
        },
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/ical': (_) => {
          'data': {'url': _icalUrl},
        },
        'GET /host/listings/l1/calendar-feeds': (_) => {
          'data': [
            _feedJson(
              id: 'f1',
              channel: 'AIRBNB',
              label: 'Main',
              urlHost: 'airbnb.com',
              lastSyncAt: syncedAt,
              eventCount: 5,
            ),
            _feedJson(
              id: 'f2',
              channel: 'BOOKING_COM',
              urlHost: 'booking.com',
              lastError: 'HTTP 403',
              failingSince: failingAt,
              pausedAt: '2026-12-10T08:00:00.000Z',
              eventCount: 0,
            ),
            // Failing but not paused: no paused text.
            _feedJson(
              id: 'f3',
              channel: 'VRBO',
              urlHost: 'vrbo.com',
              lastError: 'Timed out',
              eventCount: 1,
            ),
          ],
        },
        'GET /host/listings/l1/reviews': (_) => {
          'data': {'count': 0, 'average': null, 'items': <Object?>[]},
        },
      });

      await _pumpEditor(tester, adapter);

      // Verify order by scrolling through the list and checking each card appears after the previous.
      await _scrollTo(tester, find.text('Calendar link (Airbnb, Booking.com)'));
      expect(find.text(_icalUrl), findsOneWidget);
      expect(
        find.text('To make a new link, use KodiHQ on the web.'),
        findsOneWidget,
      );

      await _scrollTo(tester, find.text('Calendars from other sites'));
      expect(
        find.text('Last synced ${formatTimestamp(syncedAt)} · 5 dates blocked'),
        findsOneWidget,
      );
      expect(find.text('Airbnb — Main (airbnb.com)'), findsOneWidget);
      expect(find.text('Copy link for Airbnb'), findsOneWidget);
      await _scrollTo(
        tester,
        find.text(
          "Paste this into Airbnb instead of the plain link, so Airbnb doesn't get its own bookings back.",
        ),
      );
      await _scrollTo(
        tester,
        find.textContaining('KodiHQ stopped checking this calendar'),
      );
      expect(find.text('Booking.com (booking.com)'), findsOneWidget);
      expect(
        find.text('HTTP 403 · Failing since ${formatTimestamp(failingAt)}'),
        findsOneWidget,
      );
      expect(
        find.text(
          'KodiHQ stopped checking this calendar after 7 days of errors. '
          'Fix the link on the web, or tap Sync now to try again.',
        ),
        findsOneWidget,
      );
      await _scrollTo(tester, find.text('Vrbo (vrbo.com)'));
      expect(find.text('Timed out'), findsOneWidget);
      expect(
        find.textContaining('KodiHQ stopped checking this calendar'),
        findsOneWidget,
      );

      await _scrollTo(tester, find.text('Special date prices (1)'));
      expect(
        find.text('24 Dec 2026 to 26 Dec 2026: KES 8,500.00 (Christmas)'),
        findsOneWidget,
      );

      await _scrollTo(tester, find.text('Seasons (1)'));
      expect(find.text('High (1 Jul to 31 Aug): +20%'), findsOneWidget);

      await _scrollTo(tester, find.text('Reviews'));
      expect(find.text('No reviews yet'), findsOneWidget);
    },
  );

  testWidgets(
    '8 & 9. Copy link and Copy link for Airbnb write to clipboard and show messages',
    (tester) async {
      final copied = <String>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'Clipboard.setData') {
              final args = call.arguments as Map;
              copied.add(args['text'] as String);
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null),
      );

      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/ical': (_) => {
          'data': {'url': _icalUrl},
        },
        'GET /host/listings/l1/calendar-feeds': (_) => {
          'data': [
            _feedJson(
              id: 'feed-ab',
              channel: 'AIRBNB',
              urlHost: 'airbnb.com',
              eventCount: 2,
            ),
          ],
        },
        'GET /host/listings/l1/reviews': (_) => {
          'data': {'count': 0, 'average': null, 'items': <Object?>[]},
        },
      });

      await _pumpEditor(tester, adapter);

      await _scrollTo(tester, find.text('Copy link'));
      await tester.tap(find.text('Copy link'));
      await tester.pumpAndSettle();
      expect(copied, [_icalUrl]);
      expect(find.text('Calendar link copied.'), findsOneWidget);

      await _scrollTo(tester, find.text('Copy link for Airbnb'));
      await tester.tap(find.text('Copy link for Airbnb'));
      await tester.pumpAndSettle();
      expect(copied.last, '$_icalUrl?skip=feed-ab');
      expect(find.text('Calendar link for Airbnb copied.'), findsOneWidget);
    },
  );

  testWidgets(
    '10 & 11. Sync now holds with Syncing… and disables others, handles 200 ok:true, 200 ok:false, and 429',
    (tester) async {
      var feedGets = 0;
      Object? syncReply = {
        'data': {
          'feed': _feedJson(id: 'f1', channel: 'AIRBNB', urlHost: 'airbnb.com'),
          'sync': {'ok': true, 'error': null},
        },
      };

      final adapter = _HoldableAdapter((req) {
        final path = _HoldableAdapter._path(req);
        if (path == '/host/listings/l1') return {'data': _listingJson()};
        if (path == '/host/site') {
          return {
            'data': {'address': 'https://makini.kodihq.co.ke'},
          };
        }
        if (path == '/host/listings/l1/ical') {
          return {
            'data': {'url': _icalUrl},
          };
        }
        if (path == '/host/listings/l1/calendar-feeds') {
          feedGets++;
          return {
            'data': [
              _feedJson(id: 'f1', channel: 'AIRBNB', urlHost: 'airbnb.com'),
              _feedJson(
                id: 'f2',
                channel: 'BOOKING_COM',
                urlHost: 'booking.com',
              ),
            ],
          };
        }
        if (path == '/host/listings/l1/reviews') {
          return {
            'data': {'count': 0, 'average': null, 'items': <Object?>[]},
          };
        }
        if (path == '/host/calendar-feeds/f1/sync') return syncReply;
        return Reply(404, {
          'error': {'code': 'NOT_FOUND', 'message': 'Not found'},
        });
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.byKey(const Key('feed-sync-f2')));
      await tester.ensureVisible(find.byKey(const Key('feed-sync-f1')));
      await tester.pumpAndSettle();
      expect(feedGets, 1);

      // Hold first sync: f1 shows Syncing…, both f1 and f2 are disabled.
      final hold = adapter.hold('POST /host/calendar-feeds/f1/sync');
      await tester.tap(find.byKey(const Key('feed-sync-f1')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      expect(find.text('Syncing…'), findsOneWidget);
      expect(
        tester
            .widget<OutlinedButton>(find.byKey(const Key('feed-sync-f1')))
            .onPressed,
        isNull,
      );
      expect(
        tester
            .widget<OutlinedButton>(find.byKey(const Key('feed-sync-f2')))
            .onPressed,
        isNull,
      );

      hold.complete();
      await tester.pumpAndSettle();
      expect(find.text('Calendar synced.'), findsOneWidget);
      expect(feedGets, 2);

      // Plan review change 1: 200 with sync.ok: false shows error and reloads feeds.
      syncReply = {
        'data': {
          'feed': _feedJson(id: 'f1', channel: 'AIRBNB', urlHost: 'airbnb.com'),
          'sync': {'ok': false, 'error': 'Remote server timed out'},
        },
      };
      await tester.tap(find.byKey(const Key('feed-sync-f1')));
      await tester.pumpAndSettle();
      expect(
        find.text("Couldn't sync: Remote server timed out"),
        findsOneWidget,
      );
      expect(feedGets, 3);

      // 200 with sync.ok: false and no reason.
      syncReply = {
        'data': {
          'feed': _feedJson(id: 'f1', channel: 'AIRBNB', urlHost: 'airbnb.com'),
          'sync': {'ok': false, 'error': null},
        },
      };
      await tester.tap(find.byKey(const Key('feed-sync-f1')));
      await tester.pumpAndSettle();
      expect(find.text("Couldn't sync this calendar."), findsOneWidget);
      expect(feedGets, 4);

      // 429 rate-limit error shows server message and reloads feeds.
      syncReply = Reply(429, {
        'error': {
          'code': 'RATE_LIMITED',
          'message': 'Wait a minute before syncing this calendar again.',
        },
      });
      await tester.tap(find.byKey(const Key('feed-sync-f1')));
      await tester.pumpAndSettle();
      expect(
        find.text('Wait a minute before syncing this calendar again.'),
        findsOneWidget,
      );
      expect(feedGets, 5);
    },
  );

  testWidgets(
    'Calendar link: Copy link disabled while loading; a failed load shows the message and Retry loads again',
    (tester) async {
      var failLink = true;
      final adapter = _HoldableAdapter((req) {
        final path = _HoldableAdapter._path(req);
        if (path == '/host/listings/l1') return {'data': _listingJson()};
        if (path == '/host/site') {
          return {
            'data': {'address': 'https://makini.kodihq.co.ke'},
          };
        }
        if (path == '/host/listings/l1/ical') {
          if (failLink) {
            return Reply(500, {
              'error': {'code': 'SERVER', 'message': 'Link unavailable.'},
            });
          }
          return {
            'data': {'url': _icalUrl},
          };
        }
        if (path == '/host/listings/l1/calendar-feeds') {
          return {'data': <Object?>[]};
        }
        if (path == '/host/listings/l1/reviews') {
          return {
            'data': {'count': 0, 'average': null, 'items': <Object?>[]},
          };
        }
        return Reply(404, {
          'error': {'code': 'NOT_FOUND', 'message': 'Not found'},
        });
      });
      final hold = adapter.hold('GET /host/listings/l1/ical');

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.text('Copy link'));
      expect(find.text('Loading…'), findsOneWidget);
      expect(
        tester
            .widget<OutlinedButton>(
              find.ancestor(
                of: find.text('Copy link'),
                matching: find.byType(OutlinedButton),
              ),
            )
            .onPressed,
        isNull,
      );

      hold.complete();
      await tester.pumpAndSettle();
      expect(find.text('Link unavailable.'), findsOneWidget);
      expect(find.text('Copy link'), findsNothing);

      failLink = false;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(adapter.sent('GET', '/host/listings/l1/ical'), hasLength(2));
      expect(find.text(_icalUrl), findsOneWidget);
      expect(find.text('Link unavailable.'), findsNothing);
    },
  );

  testWidgets(
    '12. Sync finishing after user leaves the screen still shows message without error',
    (tester) async {
      final adapter = _HoldableAdapter((req) {
        final path = _HoldableAdapter._path(req);
        if (path == '/host/listings/l1') return {'data': _listingJson()};
        if (path == '/host/site') {
          return {
            'data': {'address': 'https://makini.kodihq.co.ke'},
          };
        }
        if (path == '/host/listings/l1/ical') {
          return {
            'data': {'url': _icalUrl},
          };
        }
        if (path == '/host/listings/l1/calendar-feeds') {
          return {
            'data': [
              _feedJson(id: 'f1', channel: 'AIRBNB', urlHost: 'airbnb.com'),
            ],
          };
        }
        if (path == '/host/listings/l1/reviews') {
          return {
            'data': {'count': 0, 'average': null, 'items': <Object?>[]},
          };
        }
        if (path == '/host/calendar-feeds/f1/sync') {
          return {
            'data': {
              'feed': _feedJson(
                id: 'f1',
                channel: 'AIRBNB',
                urlHost: 'airbnb.com',
              ),
              'sync': {'ok': true, 'error': null},
            },
          };
        }
        return Reply(404, {
          'error': {'code': 'NOT_FOUND', 'message': 'Not found'},
        });
      });

      final router = await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.byKey(const Key('feed-sync-f1')));

      final hold = adapter.hold('POST /host/calendar-feeds/f1/sync');
      await tester.tap(find.byKey(const Key('feed-sync-f1')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      // Leave the editor screen while sync is in flight.
      router.go('/');
      await tester.pumpAndSettle();
      expect(find.text('Host home'), findsOneWidget);

      hold.complete();
      await tester.pumpAndSettle();
      expect(find.text('Calendar synced.'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    '13. With only listings:view: no Calendar link card, no /ical request, no Sync now or Copy link for, feeds/prices/seasons show',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {
          'data': _listingJson(
            specialPrices: [
              {
                'id': 'sp1',
                'fromDate': '2026-12-24',
                'toDate': '2026-12-26',
                'nightlyPrice': '850000',
              },
            ],
            seasons: [
              {
                'id': 's1',
                'name': 'High',
                'fromDay': '07-01',
                'toDay': '08-31',
                'adjustBps': 2000,
              },
            ],
          ),
        },
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/calendar-feeds': (_) => {
          'data': [
            _feedJson(id: 'f1', channel: 'AIRBNB', urlHost: 'airbnb.com'),
          ],
        },
        'GET /host/listings/l1/reviews': (_) => {
          'data': {'count': 0, 'average': null, 'items': <Object?>[]},
        },
      });

      await _pumpEditor(tester, adapter, permissions: const {'listings:view'});

      await _scrollTo(tester, find.text('Seasons (1)'));
      expect(find.text('Calendar link (Airbnb, Booking.com)'), findsNothing);
      expect(adapter.sent('GET', '/host/listings/l1/ical'), isEmpty);
      expect(find.text('Calendars from other sites'), findsOneWidget);
      expect(find.text('Sync now'), findsNothing);
      expect(find.textContaining('Copy link for'), findsNothing);
      expect(find.text('Special date prices (1)'), findsOneWidget);
      expect(find.text('Seasons (1)'), findsOneWidget);
    },
  );

  testWidgets(
    '14. New listing shows none of the four cards and makes no /ical or /calendar-feeds requests',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
      });

      await _pumpEditor(tester, adapter, listingId: 'new');
      await tester.drag(_mainList(), const Offset(0, -3000));
      await tester.pumpAndSettle();

      expect(find.text('Calendar link (Airbnb, Booking.com)'), findsNothing);
      expect(find.text('Calendars from other sites'), findsNothing);
      expect(find.textContaining('Special date prices'), findsNothing);
      expect(find.textContaining('Seasons ('), findsNothing);
      expect(
        adapter.requests.where(
          (r) =>
              r.uri.path.contains('/ical') ||
              r.uri.path.contains('/calendar-feeds'),
        ),
        isEmpty,
      );
    },
  );

  testWidgets(
    '15. Empty feeds, prices and seasons show empty lines; failed feed load shows message and Retry reloads',
    (tester) async {
      var failFeeds = true;
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/ical': (_) => {
          'data': {'url': _icalUrl},
        },
        'GET /host/listings/l1/calendar-feeds': (_) {
          if (failFeeds) {
            return Reply(500, {
              'error': {
                'code': 'SERVER',
                'message': 'Could not load calendar feeds.',
              },
            });
          }
          return {'data': <Object?>[]};
        },
        'GET /host/listings/l1/reviews': (_) => {
          'data': {'count': 0, 'average': null, 'items': <Object?>[]},
        },
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.text('Could not load calendar feeds.'));
      expect(find.text('Could not load calendar feeds.'), findsOneWidget);

      failFeeds = false;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();

      expect(find.text('No calendars from other sites yet.'), findsOneWidget);
      await _scrollTo(tester, find.text('No yearly seasons set.'));
      expect(find.text('No special date prices set.'), findsOneWidget);
      expect(find.text('No yearly seasons set.'), findsOneWidget);
    },
  );
}
