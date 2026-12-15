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
import 'package:hodi/core/navigation.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/core/widgets/account_sheet.dart';
import 'package:hodi/features/staff/gate/gate_api.dart';
import 'package:hodi/features/staff/gate/gate_screen.dart';
import 'package:hodi/features/staff/gate/qr_scan_page.dart';
import 'package:hodi/features/staff/more/more_screen.dart';
import 'package:hodi/features/staff/staff_routes.dart';

import '../helpers/fake_http.dart';

/// Valid 1x1 transparent PNG bytes so `Image.memory` decodes cleanly in widget tests.
final _png1x1 = Uint8List.fromList(const [
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, //
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, //
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, //
  0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, //
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, //
  0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
]);

class _GateAdapter implements HttpClientAdapter {
  _GateAdapter(this.respond);

  final (int, Object?) Function(Call call) respond;
  final calls = <Call>[];

  /// Return a future to hold that request open until it completes.
  Future<void>? Function(Call call)? hold;

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final call = Call(o.method, o.path, o.queryParameters, o.headers, o.data);
    calls.add(call);
    final held = hold?.call(call);
    if (held != null) await held;
    final (status, body) = respond(call);
    if (body is Uint8List) {
      return ResponseBody.fromBytes(
        body,
        status,
        headers: {
          Headers.contentTypeHeader: ['image/png'],
        },
      );
    }
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

ApiClient _client(_GateAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'http://api.test/api/v1'))
    ..httpClientAdapter = adapter;
  return ApiClient(baseUrl: 'http://api.test/api/v1', dio: dio);
}

class _MemoryGatePropertyStore implements GatePropertyStore {
  final values = <String, String>{};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async {
    values[key] = value;
  }
}

class _FixedSession extends SessionController {
  _FixedSession(this._session);
  final Session _session;

  @override
  Future<Session?> build() async => _session;
}

Session _staffSession(
  List<String> permissions, {
  String orgName = 'Acacia Estates',
}) {
  final raw = sessionJson(staff: true, tenant: false);
  raw['permissions'] = permissions;
  (raw['activeOrganization'] as Map<String, Object?>)['name'] = orgName;
  return Session.fromJson(raw);
}

const _guardPerms = ['gate:record', 'gate:view', 'properties:view'];
const _caretakerPerms = [
  'gate:record',
  'gate:view',
  'properties:view',
  'units:view',
];

Map<String, Object?> _propJson(String id, String name, {bool enabled = true}) =>
    {'id': id, 'name': name, 'visitorPassesEnabled': enabled};

Map<String, Object?> _passCheckJson({
  String verdict = 'VALID',
  bool includePass = true,
  String kind = 'ONE_OFF',
  int entriesUsed = 0,
  int maxEntries = 2,
}) => {
  'verdict': verdict,
  'pass': includePass
      ? {
          'id': 'pass-1',
          'kind': kind,
          'repeat': null,
          'visitorName': 'Jane Wanjiku',
          'visitorPhoneMasked': '+2547••••678',
          'unitNumber': 'A1',
          'residentFirstName': 'Tom',
          'validFrom': '2026-12-15',
          'validTo': '2026-12-15',
          'entriesUsed': entriesUsed,
          'entriesUsedToday': null,
          'maxEntries': maxEntries,
          'entriesLeft': maxEntries - entriesUsed,
        }
      : null,
};

Map<String, Object?> _insideJson({
  String entryId = 'ev-1',
  String source = 'PASS',
  String visitorName = 'Jane Wanjiku',
  String unitNumber = 'A1',
  String? residentFirstName = 'Tom',
  String? plate = 'KDA 123A',
  String enteredAt = '2026-12-15T08:00:00.000Z',
}) => {
  'entryId': entryId,
  'source': source,
  'visitorPassId': source == 'PASS' ? 'pass-1' : null,
  'walkInId': source == 'WALK_IN' ? 'wi-1' : null,
  'visitorName': visitorName,
  'unitNumber': unitNumber,
  'residentFirstName': residentFirstName,
  'plate': plate,
  'enteredAt': enteredAt,
};

Map<String, Object?> _walkInJson({
  String id = 'wi-1',
  String propertyId = 'p1',
  String unitId = 'u1',
  String unitNumber = 'A1',
  String visitorName = 'Peter Courier',
  String? plate,
  String? reason,
  String status = 'PENDING',
  String? decidedBy,
  String? entryEventId,
  int noticesSent = 1,
  int secondsUntilGuardCanDecide = 125,
  bool canGuardDecide = false,
  bool canEnter = false,
  bool hasPhoto = false,
  String? photoUploadId,
}) => {
  'id': id,
  'propertyId': propertyId,
  'unit': {'id': unitId, 'number': unitNumber},
  'visitorName': visitorName,
  'plate': plate,
  'reason': reason,
  'status': status,
  'statusLabel': status,
  'decidedBy': decidedBy,
  'decidedAt': null,
  'askedAt': '2026-12-15T08:00:00.000Z',
  'entryEventId': entryEventId,
  'noticesSent': noticesSent,
  'secondsUntilGuardCanDecide': secondsUntilGuardCanDecide,
  'canGuardDecide': canGuardDecide,
  'canEnter': canEnter,
  'hasPhoto': hasPhoto,
  'photoUploadId': photoUploadId,
  'createdAt': '2026-12-15T08:00:00.000Z',
};

Future<void> tapAndWait(
  WidgetTester tester,
  Finder finder,
  bool Function() until,
) async {
  await tester.ensureVisible(finder);
  await tester.pump();
  await tester.tap(finder);
  for (var i = 0; i < 12; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pump(const Duration(milliseconds: 50));
    if (until()) break;
  }
}

Future<void> _flush(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _pumpGate(
  WidgetTester tester, {
  required _GateAdapter adapter,
  List<String> permissions = _guardPerms,
  GatePropertyStore? store,
  QrScannerFn? scanner,
  WalkInCameraFn? camera,
}) async {
  tester.view.physicalSize = const Size(420, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        apiClientProvider.overrideWithValue(_client(adapter)),
        sessionProvider.overrideWith(
          () => _FixedSession(_staffSession(permissions)),
        ),
        gatePropertyStoreProvider.overrideWithValue(
          store ?? _MemoryGatePropertyStore(),
        ),
        if (scanner != null) qrScannerProvider.overrideWithValue(scanner),
        if (camera != null) walkInCameraProvider.overrideWithValue(camera),
      ],
      child: MaterialApp(
        theme: hodiTheme(Brightness.light),
        home: const GateScreen(),
      ),
    ),
  );
  await _flush(tester);
}

void main() {
  testWidgets(
    '7. More tab: Gate shows with gate:record, hides without it, and opens /staff/gate',
    (tester) async {
      tester.view.physicalSize = const Size(420, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': []});
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        return (200, {'data': []});
      });

      // Without gate:record: no Gate item.
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => _FixedSession(_staffSession(const ['units:view'])),
            ),
          ],
          child: MaterialApp(
            theme: hodiTheme(Brightness.light),
            home: const MoreScreen(),
          ),
        ),
      );
      await _flush(tester);
      expect(find.text('Gate'), findsNothing);

      // With gate:record: shows Gate and opens /staff/gate.
      final router = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: '/staff/more',
        routes: staffRoutes(),
      );
      addTearDown(router.dispose);

      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => _FixedSession(_staffSession(_caretakerPerms)),
            ),
            gatePropertyStoreProvider.overrideWithValue(
              _MemoryGatePropertyStore(),
            ),
          ],
          child: MaterialApp.router(
            theme: hodiTheme(Brightness.light),
            routerConfig: router,
          ),
        ),
      );
      await _flush(tester);

      expect(find.text('Gate'), findsOneWidget);
      await tester.tap(find.text('Gate'));
      await _flush(tester);
      expect(find.text('6-digit gate code'), findsOneWidget);
    },
  );

  testWidgets(
    '8. Properties: none enabled, single property without picker, and two properties switching reloads and clears result',
    (tester) async {
      // None with passes enabled.
      final emptyAdapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia', enabled: false)],
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });
      await _pumpGate(tester, adapter: emptyAdapter);
      expect(find.text('Visitor passes are not switched on'), findsOneWidget);
      expect(
        emptyAdapter.calls.where((c) => c.path.startsWith('/gate')),
        isEmpty,
      );

      // Single property enabled: label, no picker.
      final singleAdapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': []});
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });
      await _pumpGate(tester, adapter: singleAdapter);
      expect(find.text('Property: Acacia'), findsOneWidget);
      expect(find.text('Gate property'), findsNothing);

      // Two properties: changing picker reloads Inside now and clears shown result.
      final store = _MemoryGatePropertyStore();
      final twoAdapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia'), _propJson('p2', 'Baobab')],
            },
          );
        }
        if (call.path == '/gate/inside') {
          final pid = call.query['propertyId'];
          return (
            200,
            {
              'data': [
                _insideJson(
                  entryId: 'ev-$pid',
                  visitorName: pid == 'p2'
                      ? 'Baobab Visitor'
                      : 'Acacia Visitor',
                ),
              ],
            },
          );
        }
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        if (call.method == 'POST' && call.path == '/gate/check') {
          return (200, {'data': _passCheckJson()});
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpGate(tester, adapter: twoAdapter, store: store);
      expect(find.text('Gate property'), findsOneWidget);
      expect(find.text('Acacia Visitor'), findsOneWidget);

      // Show a check result first.
      await tester.enterText(
        find.byKey(const Key('gate-code-input')),
        '123456',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Check'),
        () => twoAdapter.calls.any((c) => c.path == '/gate/check'),
      );
      await _flush(tester);
      expect(find.text('Valid pass'), findsOneWidget);

      // Switch property to Baobab.
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Baobab').last);
      await _flush(tester);

      expect(find.text('Valid pass'), findsNothing);
      expect(find.text('Baobab Visitor'), findsOneWidget);
      expect(
        twoAdapter.calls.where(
          (c) => c.path == '/gate/inside' && c.query['propertyId'] == 'p2',
        ),
        isNotEmpty,
      );
      expect(store.values.values, contains('p2'));

      // Opening again picks the saved property straight away.
      twoAdapter.calls.clear();
      await _pumpGate(tester, adapter: twoAdapter, store: store);
      expect(find.text('Baobab Visitor'), findsOneWidget);
      expect(
        twoAdapter.calls
            .where((c) => c.path == '/gate/inside')
            .map((c) => c.query['propertyId']),
        ['p2'],
      );
    },
  );

  testWidgets(
    '9. Checking a code: 6-digit gate, VALID card & Let in (with/without plate), USED_UP, and 429',
    (tester) async {
      var checkMode = 'VALID';
      var insideCalls = 0;
      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') {
          insideCalls++;
          return (200, {'data': []});
        }
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        if (call.method == 'POST' && call.path == '/gate/check') {
          if (checkMode == '429') {
            return (
              429,
              errorBody('RATE_LIMITED', 'Too many wrong codes. Wait a minute.'),
            );
          }
          if (checkMode == 'USED_UP') {
            return (
              200,
              {'data': _passCheckJson(verdict: 'USED_UP', entriesUsed: 2)},
            );
          }
          return (200, {'data': _passCheckJson()});
        }
        if (call.method == 'POST' && call.path == '/gate/passes/pass-1/entry') {
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpGate(tester, adapter: adapter);

      // Check disabled until 6 digits.
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Check'))
            .onPressed,
        isNull,
      );
      await tester.enterText(find.byKey(const Key('gate-code-input')), '12345');
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Check'))
            .onPressed,
        isNull,
      );
      await tester.enterText(
        find.byKey(const Key('gate-code-input')),
        '123456',
      );
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Check'))
            .onPressed,
        isNotNull,
      );

      // VALID result shows masked phone and fields.
      await tapAndWait(
        tester,
        find.text('Check'),
        () => adapter.calls.where((c) => c.path == '/gate/check').length == 1,
      );
      await _flush(tester);
      expect(find.text('Valid pass'), findsOneWidget);
      expect(find.text('Jane Wanjiku (+2547••••678)'), findsOneWidget);
      expect(find.text('Unit A1 · Tom'), findsOneWidget);
      expect(find.text('0 of 2 used'), findsOneWidget);

      // Let in with plate.
      final insideBefore = insideCalls;
      await tester.enterText(
        find.byKey(const Key('gate-plate-input')),
        '  KDA 123A  ',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Let in'),
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/passes/pass-1/entry')
                .length ==
            1,
      );
      await _flush(tester);
      final firstEntry = adapter.calls.firstWhere(
        (c) => c.path == '/gate/passes/pass-1/entry',
      );
      expect((firstEntry.body as Map)['plate'], 'KDA 123A');
      expect(find.text('Visitor checked in.'), findsOneWidget);
      expect(find.text('Valid pass'), findsNothing);
      expect(insideCalls, greaterThan(insideBefore));

      // Check again and Let in WITHOUT plate -> no plate key in body.
      await tester.enterText(
        find.byKey(const Key('gate-code-input')),
        '654321',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Check'),
        () => adapter.calls.where((c) => c.path == '/gate/check').length == 2,
      );
      await _flush(tester);
      await tapAndWait(
        tester,
        find.text('Let in'),
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/passes/pass-1/entry')
                .length ==
            2,
      );
      await _flush(tester);
      final secondEntry = adapter.calls.lastWhere(
        (c) => c.path == '/gate/passes/pass-1/entry',
      );
      expect((secondEntry.body as Map).containsKey('plate'), isFalse);

      // USED_UP shows "No entries left" with no "Let in".
      checkMode = 'USED_UP';
      await tester.enterText(
        find.byKey(const Key('gate-code-input')),
        '111111',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Check'),
        () => adapter.calls.where((c) => c.path == '/gate/check').length == 3,
      );
      await _flush(tester);
      expect(find.text('No entries left'), findsOneWidget);
      expect(find.text('Let in'), findsNothing);

      // 429 shows server message.
      checkMode = '429';
      await tester.enterText(
        find.byKey(const Key('gate-code-input')),
        '222222',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Check'),
        () => adapter.calls.where((c) => c.path == '/gate/check').length == 4,
      );
      await _flush(tester);
      expect(find.text('Too many wrong codes. Wait a minute.'), findsOneWidget);
    },
  );

  testWidgets(
    '10. Scanning: KODIHQ-PASS:tok123 posts qrToken; null sends nothing',
    (tester) async {
      String? nextScan = 'KODIHQ-PASS:tok123';
      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': []});
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        if (call.method == 'POST' && call.path == '/gate/check') {
          return (200, {'data': _passCheckJson()});
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpGate(tester, adapter: adapter, scanner: (_) async => nextScan);

      await tapAndWait(
        tester,
        find.text('Scan QR pass'),
        () => adapter.calls.where((c) => c.path == '/gate/check').length == 1,
      );
      await _flush(tester);
      final checkCall = adapter.calls.firstWhere(
        (c) => c.path == '/gate/check',
      );
      expect(checkCall.body, {'propertyId': 'p1', 'qrToken': 'tok123'});

      // Returning null sends nothing.
      nextScan = null;
      await tester.tap(find.text('Scan QR pass'));
      await _flush(tester);
      expect(adapter.calls.where((c) => c.path == '/gate/check'), hasLength(1));

      // A QR code with only the prefix sends nothing either.
      nextScan = 'KODIHQ-PASS:  ';
      await tester.tap(find.text('Scan QR pass'));
      await _flush(tester);
      expect(adapter.calls.where((c) => c.path == '/gate/check'), hasLength(1));
    },
  );

  testWidgets(
    '11. Walk-ins: form validation/body/noticesSent messages, cards (countdown, decide, entry), and decide error',
    (tester) async {
      var noticesToReturn = 1;
      var decideShouldFail = false;
      var walkIns = <Map<String, Object?>>[
        _walkInJson(
          id: 'wi-wait',
          visitorName: 'Waiting Guest',
          reason: 'Parcel',
          plate: 'KDA 1A',
          status: 'PENDING',
          secondsUntilGuardCanDecide: 125,
          canGuardDecide: false,
          canEnter: false,
        ),
        _walkInJson(
          id: 'wi-inside',
          visitorName: 'Inside Guest',
          status: 'APPROVED',
          entryEventId: 'ev-9',
          secondsUntilGuardCanDecide: 0,
        ),
        _walkInJson(
          id: 'wi-decide',
          visitorName: 'Decide Guest',
          status: 'PENDING',
          secondsUntilGuardCanDecide: 0,
          canGuardDecide: true,
          canEnter: false,
        ),
        _walkInJson(
          id: 'wi-enter',
          visitorName: 'Approved Guest',
          status: 'APPROVED',
          decidedBy: 'Tom',
          secondsUntilGuardCanDecide: 0,
          canGuardDecide: false,
          canEnter: true,
        ),
      ];
      var insideCalls = 0;
      var walkInLoads = 0;

      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') {
          insideCalls++;
          return (200, {'data': []});
        }
        if (call.path == '/gate/units') {
          return (
            200,
            {
              'data': [
                {'id': 'u1', 'number': 'A1', 'hasResidents': true},
                {'id': 'u2', 'number': 'A2', 'hasResidents': false},
              ],
            },
          );
        }
        if (call.path == '/gate/walk-ins' && call.method == 'GET') {
          walkInLoads++;
          return (
            200,
            {
              'data': walkIns,
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        if (call.path == '/gate/walk-ins' && call.method == 'POST') {
          final body = call.body as Map;
          return (
            200,
            {
              'data': _walkInJson(
                id: 'wi-new',
                unitId: body['unitId'] as String,
                unitNumber: body['unitId'] == 'u2' ? 'A2' : 'A1',
                visitorName: body['visitorName'] as String,
                noticesSent: noticesToReturn,
              ),
            },
          );
        }
        if (call.path == '/gate/walk-ins/wi-decide/decide') {
          if (decideShouldFail) {
            return (
              409,
              errorBody('WALK_IN_DECIDED', 'Resident already answered.'),
            );
          }
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        if (call.path == '/gate/walk-ins/wi-enter/entry') {
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpGate(tester, adapter: adapter);
      await tester.tap(find.text('Walk-in'));
      await _flush(tester);

      // Ask resident disabled until unit + name >= 2 chars.
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Ask resident'),
            )
            .onPressed,
        isNull,
      );

      // A name without a unit is not enough.
      await tester.enterText(
        find.byKey(const Key('walkin-name-input')),
        'Samuel Ochieng',
      );
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Ask resident'),
            )
            .onPressed,
        isNull,
      );

      // Pick Unit A1; a one-letter name is not enough either.
      await tester.tap(find.byKey(const Key('walkin-unit-select')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Unit A1').last);
      await tester.pump();
      await tester.enterText(find.byKey(const Key('walkin-name-input')), ' S ');
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Ask resident'),
            )
            .onPressed,
        isNull,
      );

      // Type a padded name; leave optional fields empty.
      await tester.enterText(
        find.byKey(const Key('walkin-name-input')),
        '  Samuel Ochieng  ',
      );
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Ask resident'),
            )
            .onPressed,
        isNotNull,
      );

      // noticesSent > 0 message & trimmed body without empty optional fields.
      await tapAndWait(
        tester,
        find.text('Ask resident'),
        () =>
            adapter.calls
                .where((c) => c.method == 'POST' && c.path == '/gate/walk-ins')
                .length ==
            1,
      );
      await _flush(tester);
      final postBody =
          adapter.calls
                  .firstWhere(
                    (c) => c.method == 'POST' && c.path == '/gate/walk-ins',
                  )
                  .body
              as Map;
      expect(postBody, {
        'propertyId': 'p1',
        'unitId': 'u1',
        'visitorName': 'Samuel Ochieng',
      });
      expect(find.text('Resident asked about Samuel Ochieng.'), findsOneWidget);

      // noticesSent == 0 message for vacant unit.
      noticesToReturn = 0;
      await tester.ensureVisible(find.byKey(const Key('walkin-unit-select')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('walkin-unit-select')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Unit A2 (vacant)').last);
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('walkin-name-input')),
        'Empty Unit Visitor',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Ask resident'),
        () =>
            adapter.calls
                .where((c) => c.method == 'POST' && c.path == '/gate/walk-ins')
                .length ==
            2,
      );
      await _flush(tester);
      expect(
        find.text('Walk-in recorded for empty Unit A2. You can decide now.'),
        findsOneWidget,
      );

      // Card 1: pending countdown, with the reason and plate.
      expect(
        find.text('Guard can decide in 2:05. · Parcel · KDA 1A'),
        findsOneWidget,
      );
      // A walk-in who is already inside has no card.
      expect(find.text('Inside Guest · Unit A1'), findsNothing);

      // Card 2: canGuardDecide -> Let in (admit: true) and Turn away (admit: false).
      await tester.scrollUntilVisible(
        find.text('Decide Guest · Unit A1'),
        150,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      final decideLetIn = find.text('Let in').first;
      var loadsBefore = walkInLoads;
      final release = Completer<void>();
      adapter.hold = (c) =>
          c.path == '/gate/walk-ins/wi-decide/decide' ? release.future : null;
      await tapAndWait(
        tester,
        decideLetIn,
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/walk-ins/wi-decide/decide')
                .length ==
            1,
      );
      // Both buttons on that card are disabled while the answer is sent.
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Let in').first,
            )
            .onPressed,
        isNull,
      );
      expect(
        tester
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, 'Turn away'),
            )
            .onPressed,
        isNull,
      );
      adapter.hold = null;
      release.complete();
      await _flush(tester);
      expect(
        adapter.calls
            .firstWhere((c) => c.path == '/gate/walk-ins/wi-decide/decide')
            .body,
        {'admit': true},
      );
      expect(walkInLoads, greaterThan(loadsBefore));

      await tapAndWait(
        tester,
        find.text('Turn away'),
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/walk-ins/wi-decide/decide')
                .length ==
            2,
      );
      await _flush(tester);
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/gate/walk-ins/wi-decide/decide')
            .body,
        {'admit': false},
      );

      // Failed decide shows server message and reloads the walk-ins.
      decideShouldFail = true;
      loadsBefore = walkInLoads;
      await tapAndWait(
        tester,
        find.text('Turn away'),
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/walk-ins/wi-decide/decide')
                .length ==
            3,
      );
      await _flush(tester);
      expect(find.text('Resident already answered.'), findsOneWidget);
      expect(walkInLoads, greaterThan(loadsBefore));

      // Card 3: canEnter -> Let in posts entry and reloads Inside now.
      final insideBefore = insideCalls;
      await tester.scrollUntilVisible(
        find.text('Approved Guest · Unit A1'),
        150,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Let in').last,
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/walk-ins/wi-enter/entry')
                .length ==
            1,
      );
      await _flush(tester);
      expect(find.text('Walk-in visitor checked in.'), findsOneWidget);
      expect(insideCalls, greaterThan(insideBefore));
    },
  );

  testWidgets(
    '12. Walk-in photos: hidden when off, notice with days when on, upload only on save, Remove skips upload, card photo fetched once across reloads',
    (tester) async {
      var photosEnabled = false;
      var photoDays = 14;
      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': []});
        if (call.path == '/gate/units') {
          return (
            200,
            {
              'data': [
                {'id': 'u1', 'number': 'A1', 'hasResidents': true},
              ],
            },
          );
        }
        if (call.path == '/gate/walk-ins' && call.method == 'GET') {
          return (
            200,
            {
              'data': [
                if (photosEnabled)
                  _walkInJson(
                    id: 'wi-photo',
                    visitorName: 'Photo Visitor',
                    status: 'PENDING',
                    secondsUntilGuardCanDecide: 90,
                    hasPhoto: true,
                    photoUploadId: 'up-card-1',
                  ),
              ],
              'meta': {
                'visitorPhotos': photosEnabled,
                'visitorPhotoDays': photoDays,
              },
            },
          );
        }
        if (call.method == 'GET' && call.path == '/uploads/up-card-1/content') {
          return (200, _png1x1);
        }
        if (call.method == 'POST' && call.path == '/uploads') {
          return (
            200,
            {
              'data': {'id': 'up-new-99'},
            },
          );
        }
        if (call.method == 'POST' && call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': _walkInJson(
                id: 'wi-saved',
                visitorName: (call.body as Map)['visitorName'] as String,
                noticesSent: 1,
              ),
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      // Off: no notice, no photo button.
      await _pumpGate(tester, adapter: adapter, camera: (_) async => _png1x1);
      await tester.tap(find.text('Walk-in'));
      await _flush(tester);
      expect(find.text('Take photo (optional)'), findsNothing);
      expect(find.textContaining('The guard may take a photo'), findsNothing);

      // On with 14 days: notice shows, photo fetched once across 5s reload.
      photosEnabled = true;
      await _pumpGate(tester, adapter: adapter, camera: (_) async => _png1x1);
      await tester.tap(find.text('Walk-in'));
      await _flush(tester);

      expect(find.textContaining('deleted after 14 days'), findsOneWidget);
      expect(
        adapter.calls.where((c) => c.path == '/uploads/up-card-1/content'),
        hasLength(1),
      );

      // Advance 5s so walk-ins poll runs; card photo must NOT be fetched again.
      final walkInGetsBefore = adapter.calls
          .where((c) => c.method == 'GET' && c.path == '/gate/walk-ins')
          .length;
      await tester.pump(const Duration(seconds: 5));
      await _flush(tester);
      expect(
        adapter.calls
            .where((c) => c.method == 'GET' && c.path == '/gate/walk-ins')
            .length,
        greaterThan(walkInGetsBefore),
      );
      expect(
        adapter.calls.where((c) => c.path == '/uploads/up-card-1/content'),
        hasLength(1),
      );

      // Take photo -> NOT uploaded yet!
      await tester.tap(find.text('Take photo (optional)'));
      await _flush(tester);
      expect(find.text('Remove'), findsOneWidget);
      expect(adapter.calls.where((c) => c.path == '/uploads'), isEmpty);

      // Remove -> save -> no upload and no photoUploadId.
      await tester.tap(find.text('Remove'));
      await tester.pump();
      await tester.tap(find.byKey(const Key('walkin-unit-select')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Unit A1').last);
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('walkin-name-input')),
        'No Photo Guest',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Ask resident'),
        () =>
            adapter.calls
                .where((c) => c.method == 'POST' && c.path == '/gate/walk-ins')
                .length ==
            1,
      );
      await _flush(tester);
      expect(adapter.calls.where((c) => c.path == '/uploads'), isEmpty);
      expect(
        (adapter.calls
                    .firstWhere(
                      (c) => c.method == 'POST' && c.path == '/gate/walk-ins',
                    )
                    .body
                as Map)
            .containsKey('photoUploadId'),
        isFalse,
      );

      // Take photo -> Ask resident -> uploaded on save, id sent as photoUploadId.
      await tester.tap(find.text('Take photo (optional)'));
      await _flush(tester);
      await tester.enterText(
        find.byKey(const Key('walkin-name-input')),
        'With Photo Guest',
      );
      await tester.pump();
      await tapAndWait(
        tester,
        find.text('Ask resident'),
        () =>
            adapter.calls
                .where((c) => c.method == 'POST' && c.path == '/gate/walk-ins')
                .length ==
            2,
      );
      await _flush(tester);
      expect(adapter.calls.where((c) => c.path == '/uploads'), hasLength(1));
      final secondPost =
          adapter.calls
                  .lastWhere(
                    (c) => c.method == 'POST' && c.path == '/gate/walk-ins',
                  )
                  .body
              as Map;
      expect(secondPost['photoUploadId'], 'up-new-99');
    },
  );

  testWidgets(
    '13. Reloading: 5s timer polls while pending walk-in exists, stops when none pending and on close',
    (tester) async {
      var hasPending = true;
      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': []});
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [
                if (hasPending)
                  _walkInJson(
                    id: 'wi-1',
                    status: 'PENDING',
                    secondsUntilGuardCanDecide: 60,
                  )
                else
                  _walkInJson(
                    id: 'wi-1',
                    status: 'APPROVED',
                    secondsUntilGuardCanDecide: 0,
                  ),
              ],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpGate(tester, adapter: adapter);
      final initialCount = adapter.calls
          .where((c) => c.path == '/gate/walk-ins')
          .length;
      expect(initialCount, 1);

      // Pending walk-in -> reloads after 5 seconds.
      await tester.pump(const Duration(seconds: 5));
      await _flush(tester);
      final afterFirstTick = adapter.calls
          .where((c) => c.path == '/gate/walk-ins')
          .length;
      expect(afterFirstTick, 2);

      // Next poll returns APPROVED (no pending walk-ins) -> timer stops.
      hasPending = false;
      await tester.pump(const Duration(seconds: 5));
      await _flush(tester);
      final afterStop = adapter.calls
          .where((c) => c.path == '/gate/walk-ins')
          .length;
      expect(afterStop, 3);

      await tester.pump(const Duration(seconds: 10));
      await _flush(tester);
      expect(
        adapter.calls.where((c) => c.path == '/gate/walk-ins').length,
        afterStop,
      );

      // Re-open with pending walk-in, then close screen -> no more polls.
      hasPending = true;
      await _pumpGate(tester, adapter: adapter);
      final beforeClose = adapter.calls
          .where((c) => c.path == '/gate/walk-ins')
          .length;
      await tester.pumpWidget(const MaterialApp(home: SizedBox.shrink()));
      await tester.pump(const Duration(seconds: 10));
      await _flush(tester);
      expect(
        adapter.calls.where((c) => c.path == '/gate/walk-ins').length,
        beforeClose,
      );
    },
  );

  testWidgets(
    '14. Inside now: shows rows, Walk-in badge, Left posts exit and reloads, and empty state',
    (tester) async {
      var inside = <Map<String, Object?>>[
        _insideJson(
          entryId: 'ev-1',
          source: 'WALK_IN',
          visitorName: 'Grace Mutua',
          unitNumber: 'B4',
          residentFirstName: 'Alex',
          plate: 'KDB 456Z',
        ),
        _insideJson(entryId: 'ev-2', visitorName: 'Pass Visitor'),
      ];

      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': inside});
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        if (call.method == 'POST' && call.path == '/gate/events/ev-1/exit') {
          inside = [
            for (final r in inside)
              if (r['entryId'] != 'ev-1') r,
          ];
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpGate(tester, adapter: adapter);

      expect(find.text('Inside now (2)'), findsOneWidget);
      expect(find.text('Grace Mutua'), findsOneWidget);
      expect(find.text('Pass Visitor'), findsOneWidget);
      // "Walk-in" appears on the mode button and on the walk-in row only.
      expect(find.text('Walk-in'), findsNWidgets(2));
      expect(find.textContaining('Unit B4 · Alex · KDB 456Z'), findsOneWidget);

      final release = Completer<void>();
      adapter.hold = (c) =>
          c.path == '/gate/events/ev-1/exit' ? release.future : null;
      await tapAndWait(
        tester,
        find.text('Left').first,
        () =>
            adapter.calls
                .where((c) => c.path == '/gate/events/ev-1/exit')
                .length ==
            1,
      );
      // That row's "Left" is disabled while the exit is sent.
      expect(
        tester
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, 'Left').first,
            )
            .onPressed,
        isNull,
      );
      adapter.hold = null;
      release.complete();
      await _flush(tester);
      expect(
        adapter.calls.where((c) => c.path == '/gate/events/ev-1/exit'),
        hasLength(1),
      );
      expect(find.text('Visitor marked out.'), findsOneWidget);
      expect(find.text('Inside now (1)'), findsOneWidget);
      expect(find.text('Grace Mutua'), findsNothing);

      // Empty list.
      inside = [];
      await tester.tap(find.text('Refresh'));
      await _flush(tester);
      expect(find.text('Inside now (0)'), findsOneWidget);
      expect(find.text('No visitors currently inside.'), findsOneWidget);
    },
  );

  testWidgets(
    '15. Guard-only app bar shows AccountButton with Sign out and Delete account; caretaker sees neither',
    (tester) async {
      final adapter = _GateAdapter((call) {
        if (call.path == '/properties') {
          return (
            200,
            {
              'data': [_propJson('p1', 'Acacia')],
            },
          );
        }
        if (call.path == '/gate/inside') return (200, {'data': []});
        if (call.path == '/gate/walk-ins') {
          return (
            200,
            {
              'data': [],
              'meta': {'visitorPhotos': false, 'visitorPhotoDays': 30},
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      // Guard-only session: AccountButton shown, opens sheet with Sign out & Delete account.
      await _pumpGate(tester, adapter: adapter, permissions: _guardPerms);
      expect(find.byType(AccountButton), findsOneWidget);
      await tester.tap(find.byType(AccountButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await tester.scrollUntilVisible(
        find.text('Delete account'),
        150,
        scrollable: find.byType(Scrollable).last,
      );
      expect(find.text('Sign out'), findsOneWidget);
      expect(find.text('Delete account'), findsOneWidget);

      // Caretaker session: no AccountButton, no Sign out / Delete account.
      await _pumpGate(tester, adapter: adapter, permissions: _caretakerPerms);
      expect(find.byType(AccountButton), findsNothing);
      expect(find.text('Sign out'), findsNothing);
      expect(find.text('Delete account'), findsNothing);
    },
  );
}
