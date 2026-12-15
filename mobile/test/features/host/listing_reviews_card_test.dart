import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hodi/core/api/api_client.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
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

Map<String, Object?> _listingJson() => {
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
  'specialPrices': <Object?>[],
};

Map<String, Object?> _reviewJson({
  String id = 'rev1',
  String bookingId = 'b1',
  String bookingCode = 'BK26110001',
  String guestFirstName = 'Amina',
  String month = '2026-11',
  int cleanliness = 5,
  int accuracy = 5,
  int location = 4,
  int value = 5,
  double overall = 4.8,
  String? comment = 'Lovely quiet place.',
  String? hostReply,
  String moderationState = 'NONE',
  String? reportReason,
  String? reportedAt,
  String? decisionNote,
}) => {
  'id': id,
  'bookingId': bookingId,
  'bookingCode': bookingCode,
  'guestFirstName': guestFirstName,
  'month': month,
  'cleanliness': cleanliness,
  'accuracy': accuracy,
  'location': location,
  'value': value,
  'overall': overall,
  'comment': comment,
  'hostReply': hostReply,
  'moderationState': moderationState,
  'reportReason': reportReason,
  'reportedAt': reportedAt,
  'decisionNote': decisionNote,
};

Future<void> _pumpEditor(
  WidgetTester tester,
  HttpClientAdapter adapter, {
  String? listingId = 'l1',
  Set<String> permissions = const {'listings:view', 'listings:update'},
  List<String>? pushedLocations,
}) async {
  phoneSize(tester);
  // Unmount any previous tree so ProviderScope and ListingEditorScreen start fresh.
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
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => ListingEditorScreen(listingId: listingId),
      ),
      GoRoute(
        path: '/host/bookings/:id',
        builder: (_, state) {
          final id = state.pathParameters['id']!;
          pushedLocations?.add('/host/bookings/$id');
          return Scaffold(body: Text('Opened booking $id'));
        },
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
}

Finder _mainList() => find
    .descendant(of: find.byType(ListView), matching: find.byType(Scrollable))
    .first;

Future<void> _scrollTo(WidgetTester tester, Finder finder) async {
  await tester.scrollUntilVisible(finder, 300, scrollable: _mainList());
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    '13. The card: existing listings only, summary, review details, booking navigation, load error retry',
    (tester) async {
      // New listing -> no Reviews card.
      final newAdapter = FakeAdapter({
        'GET /properties': (_) => {
          'data': [
            {'id': 'p1', 'code': 'P001', 'name': 'Ocean View'},
          ],
        },
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
      });
      await _pumpEditor(tester, newAdapter, listingId: 'new');
      await tester.drag(_mainList(), const Offset(0, -2000));
      await tester.pumpAndSettle();
      expect(find.text('Reviews'), findsNothing);
      expect(
        newAdapter.requests.where((r) => r.uri.path.endsWith('/reviews')),
        isEmpty,
      );

      // Existing listing: error first, then retry loads reviews.
      var reviewGets = 0;
      final pushed = <String>[];
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/reviews': (_) {
          reviewGets++;
          if (reviewGets == 1) {
            return Reply(500, {
              'error': {'code': 'SERVER', 'message': 'Server busy'},
            });
          }
          return {
            'data': {
              'count': 1,
              'average': 4.8,
              'items': [_reviewJson()],
            },
          };
        },
      });
      await _pumpEditor(tester, adapter, pushedLocations: pushed);
      await _scrollTo(tester, find.text('Try again'));
      expect(find.text("Couldn't load reviews."), findsOneWidget);

      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(reviewGets, 2);

      await _scrollTo(tester, find.text('Lovely quiet place.'));
      expect(find.text('★ 4.8 · 1 review'), findsOneWidget);
      expect(find.text('Amina · Nov 2026 ·'), findsOneWidget);
      expect(find.text('BK26110001'), findsOneWidget);
      expect(find.text('★ 4.8'), findsOneWidget);
      expect(
        find.text('Cleanliness 5/5 · Accuracy 5/5 · Location 4/5 · Value 5/5'),
        findsOneWidget,
      );

      await tester.tap(find.text('BK26110001'));
      await tester.pumpAndSettle();
      expect(pushed, ['/host/bookings/b1']);
      expect(find.text('Opened booking b1'), findsOneWidget);
    },
  );

  testWidgets(
    '14. Moderation: each state line, removed has no buttons, Report only for NONE, no buttons without listings:update',
    (tester) async {
      final reviews = [
        _reviewJson(
          id: 'r-none',
          bookingCode: 'BK1',
          guestFirstName: 'Amina',
          moderationState: 'NONE',
        ),
        _reviewJson(
          id: 'r-rep',
          bookingCode: 'BK2',
          guestFirstName: 'Benson',
          moderationState: 'REPORTED',
          reportedAt: '2026-11-26T10:00:00.000Z',
          reportReason: 'OFFENSIVE',
        ),
        _reviewJson(
          id: 'r-kept',
          bookingCode: 'BK3',
          guestFirstName: 'Clara',
          moderationState: 'KEPT',
          decisionNote: 'No rule broken.',
        ),
        _reviewJson(
          id: 'r-rem',
          bookingCode: 'BK4',
          guestFirstName: 'David',
          moderationState: 'REMOVED',
          decisionNote: 'Shared phone number.',
        ),
      ];
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/reviews': (_) => {
          'data': {'count': 3, 'average': 4.8, 'items': reviews},
        },
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(
        tester,
        find.text('Removed by KodiHQ: Shared phone number.'),
      );
      expect(
        find.text(
          'Reported to KodiHQ on 26 Nov 2026: Abusive, hateful or threatening',
        ),
        findsOneWidget,
      );
      expect(
        find.text('KodiHQ kept this review: No rule broken.'),
        findsOneWidget,
      );
      // Reply shows on NONE, REPORTED, KEPT (3), not on REMOVED.
      expect(find.text('Reply'), findsNWidgets(3));
      // Report to KodiHQ shows only on NONE (1).
      expect(find.text('Report to KodiHQ'), findsOneWidget);

      // Without listings:update -> no Reply or Report buttons.
      await _pumpEditor(tester, adapter, permissions: const {'listings:view'});
      await _scrollTo(
        tester,
        find.text('Removed by KodiHQ: Shared phone number.'),
      );
      expect(find.text('Reply'), findsNothing);
      expect(find.text('Report to KodiHQ'), findsNothing);
    },
  );

  testWidgets(
    '15. Reply: Reply and Edit reply, Save reply disabled when blank, sends trimmed text, closes and reloads',
    (tester) async {
      String? savedReply;
      var reviewGets = 0;
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/reviews': (_) {
          reviewGets++;
          return {
            'data': {
              'count': 1,
              'average': 4.8,
              'items': [_reviewJson(hostReply: savedReply)],
            },
          };
        },
        'PUT /host/reviews/rev1/reply': (req) {
          final body = req.data as Map;
          savedReply = body['text'] as String;
          return {
            'data': {'ok': true},
          };
        },
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.text('Reply'));
      await tester.tap(find.text('Reply'));
      await tester.pumpAndSettle();

      // Blank -> Save reply disabled.
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Save reply'),
            )
            .onPressed,
        isNull,
      );

      await tester.enterText(
        find.byKey(const Key('review-reply-input')),
        '  Thank you Amina!  ',
      );
      await tester.pump();
      await tester.tap(find.text('Save reply'));
      await tester.pumpAndSettle();

      expect(adapter.sent('PUT', '/host/reviews/rev1/reply').single.data, {
        'text': 'Thank you Amina!',
      });
      expect(find.text('Reply saved.'), findsOneWidget);
      expect(find.byKey(const Key('review-reply-input')), findsNothing);
      expect(reviewGets, 2);

      // Edit reply is pre-filled with current reply.
      await _scrollTo(tester, find.text('Edit reply'));
      expect(find.text('Your reply'), findsOneWidget);
      expect(find.text('Thank you Amina!'), findsOneWidget);
      await tester.tap(find.text('Edit reply'));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('review-reply-input')))
            .controller!
            .text,
        'Thank you Amina!',
      );
    },
  );

  testWidgets(
    '16. Report: default reason, OTHER requires note and changes hint, sends {reason, note} with blank as null, reloads',
    (tester) async {
      var reported = false;
      var reviewGets = 0;
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/reviews': (_) {
          reviewGets++;
          return {
            'data': {
              'count': 1,
              'average': 4.8,
              'items': [
                _reviewJson(
                  moderationState: reported ? 'REPORTED' : 'NONE',
                  reportReason: reported ? 'NOT_A_GUEST' : null,
                  reportedAt: reported ? '2026-12-01T09:00:00.000Z' : null,
                ),
              ],
            },
          };
        },
        'POST /host/reviews/rev1/report': (_) {
          reported = true;
          return {
            'data': {'ok': true},
          };
        },
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.text('Report to KodiHQ'));
      await tester.tap(find.text('Report to KodiHQ'));
      await tester.pumpAndSettle();

      // Default reason NOT_A_GUEST allows sending with blank note.
      expect(find.text('Optional note for KodiHQ…'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Send report'),
            )
            .onPressed,
        isNotNull,
      );

      // Select OTHER -> hint changes and Send report disabled until note entered.
      await tester.tap(find.text('Something else'));
      await tester.pumpAndSettle();
      expect(
        find.text('Explain why you are reporting this review (required)…'),
        findsOneWidget,
      );
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Send report'),
            )
            .onPressed,
        isNull,
      );

      // Switch back to default reason and send with blank note -> note: null.
      await tester.tap(find.text('Not written by a real guest'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('review-report-note')), '  ');
      await tester.pump();
      await tester.tap(find.text('Send report'));
      await tester.pumpAndSettle();

      expect(adapter.sent('POST', '/host/reviews/rev1/report').single.data, {
        'reason': 'NOT_A_GUEST',
        'note': null,
      });
      expect(find.text('Reported to KodiHQ.'), findsOneWidget);
      expect(reviewGets, 2);
    },
  );

  testWidgets(
    '17. Refused: 409 keeps sheet open, shows message, and reloads reviews',
    (tester) async {
      var reviewGets = 0;
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/reviews': (_) {
          reviewGets++;
          return {
            'data': {
              'count': 1,
              'average': 4.8,
              'items': [_reviewJson()],
            },
          };
        },
        'PUT /host/reviews/rev1/reply': (_) => Reply(409, {
          'error': {
            'code': 'REVIEW_REMOVED',
            'message': 'Cannot reply to a review removed by KodiHQ.',
          },
        }),
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.text('Reply'));
      await tester.tap(find.text('Reply'));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('review-reply-input')),
        'Thanks!',
      );
      await tester.pump();
      await tester.tap(find.text('Save reply'));
      await tester.pumpAndSettle();

      // Sheet stays open, error shown, reviews reloaded.
      expect(find.byKey(const Key('review-reply-input')), findsOneWidget);
      expect(
        find.text('Cannot reply to a review removed by KodiHQ.'),
        findsOneWidget,
      );
      expect(reviewGets, 2);
    },
  );

  testWidgets(
    '18. Busy and swiped away: buttons disabled while held; swiped away still reloads and shows message on success, no exception on 409',
    (tester) async {
      var reviewGets = 0;
      var failWith409 = false;
      final adapter = _HoldableAdapter((req) {
        final path = _HoldableAdapter._path(req);
        if (path == '/host/listings/l1') return {'data': _listingJson()};
        if (path == '/host/site') {
          return {
            'data': {'address': 'https://makini.kodihq.co.ke'},
          };
        }
        if (path == '/host/listings/l1/reviews') {
          reviewGets++;
          return {
            'data': {
              'count': 1,
              'average': 4.8,
              'items': [_reviewJson()],
            },
          };
        }
        if (path == '/host/reviews/rev1/reply') {
          if (failWith409) {
            return Reply(409, {
              'error': {
                'code': 'REVIEW_REMOVED',
                'message': 'Cannot reply to a review removed by KodiHQ.',
              },
            });
          }
          return {
            'data': {'ok': true},
          };
        }
        return Reply(404, {
          'error': {'code': 'NOT_FOUND', 'message': 'Not found'},
        });
      });

      await _pumpEditor(tester, adapter);

      // Part 1: hold reply request -> buttons disabled -> swipe sheet away -> complete -> reload + SnackBar.
      final holdSuccess = adapter.hold('PUT /host/reviews/rev1/reply');
      await _scrollTo(tester, find.text('Reply'));
      expect(reviewGets, 1);
      await tester.tap(find.text('Reply'));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('review-reply-input')),
        'Glad you enjoyed!',
      );
      await tester.pump();
      await tester.tap(find.text('Save reply'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      expect(find.text('Saving…'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Saving…'))
            .onPressed,
        isNull,
      );
      expect(
        tester
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, 'Cancel'),
            )
            .onPressed,
        isNull,
      );

      // Swipe / dismiss the modal sheet while the request is still in flight.
      await tester.tapAt(const Offset(10, 10));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('review-reply-input')), findsNothing);

      holdSuccess.complete();
      await tester.pumpAndSettle();

      expect(reviewGets, 2);
      expect(find.text('Reply saved.'), findsOneWidget);
      expect(tester.takeException(), isNull);

      // Part 2: swipe away mid-request when server returns 409 -> reloads, no exception.
      failWith409 = true;
      final hold409 = adapter.hold('PUT /host/reviews/rev1/reply');
      await _scrollTo(tester, find.text('Reply'));
      await tester.tap(find.text('Reply'));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('review-reply-input')),
        'Another reply',
      );
      await tester.pump();
      await tester.tap(find.text('Save reply'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      await tester.tapAt(const Offset(10, 10));
      await tester.pumpAndSettle();

      hold409.complete();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pumpAndSettle();

      expect(reviewGets, 3);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'A refused report keeps the sheet open, reloads the reviews, and the fields have their limits',
    (tester) async {
      var reviewGets = 0;
      final adapter = FakeAdapter({
        'GET /host/listings/l1': (_) => {'data': _listingJson()},
        'GET /host/site': (_) => {
          'data': {'address': 'https://makini.kodihq.co.ke'},
        },
        'GET /host/listings/l1/reviews': (_) {
          reviewGets++;
          return {
            'data': {
              'count': 1,
              'average': 4.8,
              'items': [_reviewJson()],
            },
          };
        },
        'POST /host/reviews/rev1/report': (_) => Reply(409, {
          'error': {
            'code': 'ALREADY_REPORTED',
            'message': 'This review has already been reported.',
          },
        }),
      });

      await _pumpEditor(tester, adapter);
      await _scrollTo(tester, find.text('Reply'));
      await tester.tap(find.text('Reply'));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('review-reply-input')))
            .maxLength,
        1000,
      );
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Report to KodiHQ'));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('review-report-note')))
            .maxLength,
        500,
      );
      await tester.tap(find.text('Send report'));
      await tester.pumpAndSettle();

      expect(find.text('Send report'), findsOneWidget);
      expect(
        find.text('This review has already been reported.'),
        findsOneWidget,
      );
      expect(reviewGets, 2);
    },
  );
}
