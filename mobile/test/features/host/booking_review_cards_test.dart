import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/api/api_client.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/features/host/booking_detail_screen.dart';

import '../../staff/helpers.dart';

// Valid 1x1 transparent PNG so Image.memory decodes cleanly in widget tests.
final _pngBytes = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
);

class _RawBytesReply {
  _RawBytesReply(this.bytes);
  final Uint8List bytes;
}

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
    if (res is _RawBytesReply) {
      return ResponseBody.fromBytes(
        res.bytes,
        200,
        headers: {
          Headers.contentTypeHeader: ['image/png'],
        },
      );
    }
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

Map<String, Object?> _bookingJson({
  String status = 'COMPLETED',
  bool includeRegistrationKey = false,
  Object? registration,
}) => {
  'id': 'b1',
  'code': 'BK26120001',
  'status': status,
  'source': 'SITE',
  'checkIn': '2026-12-01',
  'checkOut': '2026-12-04',
  'nights': 3,
  'guests': 2,
  'cleaningDone': true,
  'listing': {'id': 'l1', 'title': 'Sea Breeze Studio'},
  'unit': {'id': 'u1', 'number': 'A1'},
  'property': {'id': 'p1', 'code': 'P001', 'name': 'Ocean View'},
  'guest': {
    'id': 'g1',
    'name': 'Jane Guest',
    'phone': '+254711222333',
    'email': 'jane@example.invalid',
  },
  if (includeRegistrationKey) 'registration': registration,
};

Map<String, Object?> _maskedReg() => {
  'completedAt': '2026-12-01T08:00:00.000Z',
  'arrivalTime': '15:00',
  'carPlate': 'KDA 123A',
  'rulesAcceptedAt': '2026-12-01T08:00:00.000Z',
  'people': [
    {
      'id': 'p1',
      'name': 'Jane Guest',
      'document': 'NATIONAL_ID',
      'nationality': 'Kenyan',
      'idNumber': '•••••5678',
      'hasPhoto': true,
    },
    {
      'id': 'p2',
      'name': 'John Guest',
      'document': 'PASSPORT',
      'nationality': null,
      'idNumber': '•••••9999',
      'hasPhoto': false,
    },
  ],
};

Map<String, Object?> _fullReg() => {
  'completedAt': '2026-12-01T08:00:00.000Z',
  'arrivalTime': '15:00',
  'carPlate': 'KDA 123A',
  'rulesAcceptedAt': '2026-12-01T08:00:00.000Z',
  'people': [
    {
      'id': 'p1',
      'name': 'Jane Guest',
      'document': 'NATIONAL_ID',
      'nationality': 'Kenyan',
      'idNumber': '12345678',
      'hasPhoto': true,
    },
    {
      'id': 'p2',
      'name': 'John Guest',
      'document': 'PASSPORT',
      'nationality': null,
      'idNumber': 'A0099999',
      'hasPhoto': false,
    },
  ],
};

Future<ProviderContainer> _pumpBooking(
  WidgetTester tester,
  HttpClientAdapter adapter, {
  required Set<String> permissions,
}) async {
  phoneSize(tester);
  // Unmount any previous tree so Riverpod disposes its autoDispose providers cleanly.
  await tester.pumpWidget(const SizedBox());
  await tester.pumpAndSettle();
  final dio = Dio(BaseOptions(baseUrl: 'https://test.invalid/api/v1'))
    ..httpClientAdapter = adapter;
  final api = ApiClient(
    baseUrl: 'https://test.invalid/api/v1',
    dio: dio,
    enableLogging: false,
  );

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        sessionProvider.overrideWith(
          () => FakeSession(_hostSession(permissions)),
        ),
      ],
      child: const MaterialApp(home: BookingDetailScreen(bookingId: 'b1')),
    ),
  );
  await tester.pumpAndSettle();
  return ProviderScope.containerOf(
    tester.element(find.byType(BookingDetailScreen)),
  );
}

Future<void> _scrollTo(WidgetTester tester, Finder finder) async {
  await tester.scrollUntilVisible(
    finder,
    250,
    scrollable: find.byType(Scrollable).first,
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('6. Arrival details visibility: omitted, null, and filled in', (
    tester,
  ) async {
    // Omitted registration key -> no Arrival details card.
    await _pumpBooking(
      tester,
      FakeAdapter({
        'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
      }),
      permissions: const {'bookings:view'},
    );
    expect(find.text('Arrival details'), findsNothing);

    // Registration key present as null -> "Not yet filled in."
    await _pumpBooking(
      tester,
      FakeAdapter({
        'GET /host/bookings/b1': (_) => {
          'data': _bookingJson(
            includeRegistrationKey: true,
            registration: null,
          ),
        },
      }),
      permissions: const {'bookings:view'},
    );
    expect(find.text('Arrival details'), findsOneWidget);
    expect(find.text('Not yet filled in.'), findsOneWidget);

    // Filled in -> summary and each person's line.
    await _pumpBooking(
      tester,
      FakeAdapter({
        'GET /host/bookings/b1': (_) => {
          'data': _bookingJson(
            includeRegistrationKey: true,
            registration: _maskedReg(),
          ),
        },
      }),
      permissions: const {'bookings:view'},
    );
    expect(find.text('Arrival details'), findsOneWidget);
    expect(find.text('Done · Arrival 15:00 · Car KDA 123A'), findsOneWidget);
    expect(find.text('National ID · Kenyan · •••••5678'), findsOneWidget);
    expect(find.text('Passport · — · •••••9999'), findsOneWidget);
  });

  testWidgets(
    '7. Full ID numbers: gated on guests:update, calls ?ids=full, survives booking reload',
    (tester) async {
      // Without guests:update -> no Show ID numbers or View photo buttons.
      await _pumpBooking(
        tester,
        FakeAdapter({
          'GET /host/bookings/b1': (_) => {
            'data': _bookingJson(
              includeRegistrationKey: true,
              registration: _maskedReg(),
            ),
          },
          'GET /host/bookings/b1/guest-rating': (_) => {
            'data': {'canRate': false, 'rating': null, 'earlier': null},
          },
        }),
        permissions: const {'bookings:view', 'guests:view'},
      );
      expect(find.text('Show ID numbers'), findsNothing);
      expect(find.text('View photo'), findsNothing);

      // With guests:update -> fetches ?ids=full, hides button, survives reload.
      var bookingGets = 0;
      final adapter = FakeAdapter({
        'GET /host/bookings/b1': (_) {
          bookingGets++;
          return {
            'data': _bookingJson(
              includeRegistrationKey: true,
              registration: _maskedReg(),
            ),
          };
        },
        'GET /host/bookings/b1/registration': (_) => {'data': _fullReg()},
        'GET /host/bookings/b1/guest-rating': (_) => {
          'data': {'canRate': false, 'rating': null, 'earlier': null},
        },
      });
      final container = await _pumpBooking(
        tester,
        adapter,
        permissions: const {'bookings:view', 'guests:view', 'guests:update'},
      );

      expect(find.text('Show ID numbers'), findsOneWidget);
      expect(find.text('View photo'), findsOneWidget);

      await tester.tap(find.text('Show ID numbers'));
      await tester.pumpAndSettle();

      final fullReq = adapter.sent('GET', '/host/bookings/b1/registration');
      expect(fullReq, hasLength(1));
      expect(fullReq.single.uri.queryParameters['ids'], 'full');
      expect(find.text('National ID · Kenyan · 12345678'), findsOneWidget);
      expect(find.text('Passport · — · A0099999'), findsOneWidget);
      expect(find.text('Show ID numbers'), findsNothing);

      // Reload booking -> server returns masked numbers again, but full numbers stay shown.
      container.invalidate(hostBookingDetailProvider('b1'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pumpAndSettle();
      expect(bookingGets, 2);
      expect(find.text('National ID · Kenyan · 12345678'), findsOneWidget);
      expect(find.text('Show ID numbers'), findsNothing);
    },
  );

  testWidgets(
    '8. ID photo: disables button while loading, opens full screen, closes, shows error on failure',
    (tester) async {
      var failNext = false;
      final adapter = _HoldableAdapter((req) {
        final path = _HoldableAdapter._path(req);
        if (path == '/host/bookings/b1') {
          return {
            'data': _bookingJson(
              includeRegistrationKey: true,
              registration: _maskedReg(),
            ),
          };
        }
        if (path == '/host/bookings/b1/guest-rating') {
          return {
            'data': {'canRate': false, 'rating': null, 'earlier': null},
          };
        }
        if (path == '/host/bookings/b1/registration/photos/p1') {
          if (failNext) {
            return Reply(404, {
              'error': {
                'code': 'NOT_FOUND',
                'message': 'ID photo has been purged.',
              },
            });
          }
          return _RawBytesReply(_pngBytes);
        }
        return Reply(404, {
          'error': {'code': 'NOT_FOUND', 'message': 'Not found'},
        });
      });

      final hold = adapter.hold('GET /host/bookings/b1/registration/photos/p1');
      await _pumpBooking(
        tester,
        adapter,
        permissions: const {'bookings:view', 'guests:view', 'guests:update'},
      );

      final photoBtn = find.byKey(const Key('view-photo-p1'));
      await tester.tap(photoBtn);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      // Plan review change 3: button is disabled while photo request is held open.
      expect(tester.widget<OutlinedButton>(photoBtn).onPressed, isNull);
      await tester.tap(photoBtn, warnIfMissed: false);
      await tester.pump();
      expect(
        adapter.sent('GET', '/host/bookings/b1/registration/photos/p1'),
        hasLength(1),
      );

      hold.complete();
      await tester.pumpAndSettle();

      // Full-screen viewer is shown with InteractiveViewer and Close button.
      expect(find.byType(InteractiveViewer), findsOneWidget);
      await tester.tap(find.byTooltip('Close'));
      await tester.pumpAndSettle();

      // Returned to booking screen.
      expect(find.text('Arrival details'), findsOneWidget);
      expect(find.byType(InteractiveViewer), findsNothing);

      // Failed fetch shows the error.
      failNext = true;
      await tester.tap(photoBtn);
      await tester.pumpAndSettle();
      expect(find.text('ID photo has been purged.'), findsOneWidget);
    },
  );

  testWidgets(
    '9. Rate this guest visibility: hidden when canRate false or no guests:view; read-only with guests:view; earlier stays',
    (tester) async {
      // Without guests:view -> never fetches or shows.
      final noPermAdapter = FakeAdapter({
        'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
      });
      await _pumpBooking(
        tester,
        noPermAdapter,
        permissions: const {'bookings:view'},
      );
      expect(find.text('Rate this guest'), findsNothing);
      expect(
        noPermAdapter.sent('GET', '/host/bookings/b1/guest-rating'),
        isEmpty,
      );

      // canRate false -> hidden.
      await _pumpBooking(
        tester,
        FakeAdapter({
          'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
          'GET /host/bookings/b1/guest-rating': (_) => {
            'data': {'canRate': false, 'rating': null, 'earlier': null},
          },
        }),
        permissions: const {'bookings:view', 'guests:view'},
      );
      expect(find.text('Rate this guest'), findsNothing);

      // guests:view alone, no rating yet.
      await _pumpBooking(
        tester,
        FakeAdapter({
          'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
          'GET /host/bookings/b1/guest-rating': (_) => {
            'data': {
              'canRate': true,
              'rating': null,
              'earlier': {'average': 4.5, 'count': 2},
            },
          },
        }),
        permissions: const {'bookings:view', 'guests:view'},
      );
      await _scrollTo(tester, find.text('Rate this guest'));
      expect(find.text('Earlier stays: ★ 4.5 from 2 ratings'), findsOneWidget);
      expect(find.text('No rating recorded yet.'), findsOneWidget);
      expect(find.text('Save'), findsNothing);

      // guests:view alone, saved rating.
      await _pumpBooking(
        tester,
        FakeAdapter({
          'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
          'GET /host/bookings/b1/guest-rating': (_) => {
            'data': {
              'canRate': true,
              'rating': {
                'stars': 5,
                'note': 'Very tidy guest.',
                'ratedBy': {'name': 'Wanjiku Host'},
                'updatedAt': '2026-12-04T10:00:00.000Z',
              },
              'earlier': null,
            },
          },
        }),
        permissions: const {'bookings:view', 'guests:view'},
      );
      await _scrollTo(tester, find.text('Rate this guest'));
      expect(find.text('★ 5 / 5'), findsOneWidget);
      expect(find.text('Very tidy guest.'), findsOneWidget);
      expect(find.text('Rated by Wanjiku Host'), findsOneWidget);
    },
  );

  testWidgets(
    '10. Saving a rating: Save disabled until star chosen, sends trimmed note and null for blank, preserves typed note on booking reload',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
        'GET /host/bookings/b1/guest-rating': (_) => {
          'data': {'canRate': true, 'rating': null, 'earlier': null},
        },
        'PUT /host/bookings/b1/guest-rating': (req) {
          final body =
              (req.data is String ? jsonDecode(req.data as String) : req.data)
                  as Map;
          return {
            'data': {
              'canRate': true,
              'rating': {
                'stars': body['stars'],
                'note': body['note'],
                'ratedBy': {'name': 'Wanjiku Host'},
                'updatedAt': '2026-12-04T12:00:00.000Z',
              },
              'earlier': null,
              'suggestDoNotAccept': false,
            },
          };
        },
      });
      final container = await _pumpBooking(
        tester,
        adapter,
        permissions: const {'bookings:view', 'guests:view', 'guests:update'},
      );

      await _scrollTo(tester, find.text('Save'));
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Save'))
            .onPressed,
        isNull,
      );

      // Type a note, reload booking (Plan review change 2): typed note must not be wiped.
      await tester.enterText(
        find.byKey(const Key('guest-rating-note')),
        '  trimmed  ',
      );
      await tester.pump();
      container.invalidate(hostBookingDetailProvider('b1'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('guest-rating-note')))
            .controller!
            .text,
        '  trimmed  ',
      );

      await tester.tap(find.text('★ 4'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();

      final puts = adapter.sent('PUT', '/host/bookings/b1/guest-rating');
      expect(puts, hasLength(1));
      expect(puts.first.data, {'stars': 4, 'note': 'trimmed'});
      expect(find.text('Guest rating saved.'), findsOneWidget);

      // Blank note sends note: null.
      await tester.enterText(find.byKey(const Key('guest-rating-note')), '   ');
      await tester.pump();
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      final puts2 = adapter.sent('PUT', '/host/bookings/b1/guest-rating');
      expect(puts2, hasLength(2));
      expect(puts2.last.data, {'stars': 4, 'note': null});
    },
  );

  testWidgets(
    '11. The offer: stays after settle, Mark Review before booking sends {doNotAccept: true} and reloads without returning, Not now hides, absent without flag',
    (tester) async {
      var bookingGets = 0;
      var ratingGets = 0;
      var suggest = true;
      final adapter = FakeAdapter({
        'GET /host/bookings/b1': (_) {
          bookingGets++;
          return {'data': _bookingJson()};
        },
        'GET /host/bookings/b1/guest-rating': (_) {
          ratingGets++;
          return {
            'data': {'canRate': true, 'rating': null, 'earlier': null},
          };
        },
        'PUT /host/bookings/b1/guest-rating': (req) {
          final body =
              (req.data is String ? jsonDecode(req.data as String) : req.data)
                  as Map;
          return {
            'data': {
              'canRate': true,
              'rating': {
                'stars': body['stars'],
                'note': body['note'],
                'ratedBy': {'name': 'Wanjiku Host'},
                'updatedAt': '2026-12-04T12:00:00.000Z',
              },
              'earlier': null,
              'suggestDoNotAccept': suggest,
            },
          };
        },
        'PATCH /host/guests/g1': (_) => {
          'data': {'id': 'g1', 'doNotAccept': true},
        },
      });
      await _pumpBooking(
        tester,
        adapter,
        permissions: const {'bookings:view', 'guests:view', 'guests:update'},
      );
      expect(bookingGets, 1);
      expect(ratingGets, 1);

      await _scrollTo(tester, find.text('Save'));
      await tester.tap(find.text('★ 2'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();

      // Plan review change 1: offer stays visible after settle, and rating GET was NOT re-called.
      expect(ratingGets, 1);
      await _scrollTo(tester, find.text('Mark Review before booking'));
      expect(
        find.textContaining('Mark Jane Guest “Review before booking”?'),
        findsOneWidget,
      );

      // "Not now" hides the offer.
      await tester.tap(find.text('Not now'));
      await tester.pumpAndSettle();
      expect(find.text('Mark Review before booking'), findsNothing);

      // Save again with suggestDoNotAccept -> tap "Mark Review before booking".
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      await _scrollTo(tester, find.text('Mark Review before booking'));
      await tester.tap(find.text('Mark Review before booking'));
      await tester.pumpAndSettle();

      final patch = adapter.sent('PATCH', '/host/guests/g1').single;
      expect(patch.data, {'doNotAccept': true});
      expect(
        find.text('Jane Guest marked Review before booking.'),
        findsOneWidget,
      );
      expect(bookingGets, 2);
      // Booking reload did not bring the offer back.
      expect(find.text('Mark Review before booking'), findsNothing);

      // Without suggestDoNotAccept -> no offer.
      suggest = false;
      await tester.tap(find.text('★ 5'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(find.text('Mark Review before booking'), findsNothing);
    },
  );

  testWidgets('12. Refused rating: 409 CANNOT_RATE_YET shows server message', (
    tester,
  ) async {
    final adapter = FakeAdapter({
      'GET /host/bookings/b1': (_) => {'data': _bookingJson()},
      'GET /host/bookings/b1/guest-rating': (_) => {
        'data': {'canRate': true, 'rating': null, 'earlier': null},
      },
      'PUT /host/bookings/b1/guest-rating': (_) => Reply(409, {
        'error': {
          'code': 'CANNOT_RATE_YET',
          'message':
              'You can only rate a guest after a completed stay or a no-show.',
        },
      }),
    });
    await _pumpBooking(
      tester,
      adapter,
      permissions: const {'bookings:view', 'guests:view', 'guests:update'},
    );

    await _scrollTo(tester, find.text('Save'));
    await tester.tap(find.text('★ 3'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();

    expect(
      find.text(
        'You can only rate a guest after a completed stay or a no-show.',
      ),
      findsOneWidget,
    );
  });

  testWidgets(
    'A failed "Show ID numbers" shows the error and keeps the masked numbers; the rating note has its limit',
    (tester) async {
      await _pumpBooking(
        tester,
        FakeAdapter({
          'GET /host/bookings/b1': (_) => {
            'data': _bookingJson(
              includeRegistrationKey: true,
              registration: _maskedReg(),
            ),
          },
          'GET /host/bookings/b1/registration': (_) => Reply(403, {
            'error': {
              'code': 'FORBIDDEN',
              'message': 'You do not have permission to see full ID numbers.',
            },
          }),
          'GET /host/bookings/b1/guest-rating': (_) => {
            'data': {'canRate': true, 'rating': null, 'earlier': null},
          },
        }),
        permissions: const {'bookings:view', 'guests:view', 'guests:update'},
      );
      await _scrollTo(tester, find.text('Show ID numbers'));
      await tester.tap(find.text('Show ID numbers'));
      await tester.pumpAndSettle();
      expect(
        find.text('You do not have permission to see full ID numbers.'),
        findsOneWidget,
      );
      expect(find.text('Show ID numbers'), findsOneWidget);

      await _scrollTo(tester, find.byKey(const Key('guest-rating-note')));
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('guest-rating-note')))
            .maxLength,
        1000,
      );
    },
  );
}
