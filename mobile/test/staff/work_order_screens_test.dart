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
import 'package:hodi/core/navigation.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/features/staff/more/parity_screens.dart';
import 'package:hodi/features/staff/staff_routes.dart';
import 'package:hodi/features/staff/work_orders/new_work_order_screen.dart';
import 'package:hodi/features/staff/work_orders/work_order_screen.dart';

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

class _WoAdapter implements HttpClientAdapter {
  _WoAdapter(this.respond);

  final (int, Object?) Function(Call call) respond;
  final calls = <Call>[];
  final Map<String, Completer<void>> _holds = {};

  Completer<void> hold(String path) {
    final c = Completer<void>();
    _holds[path] = c;
    return c;
  }

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final call = Call(o.method, o.path, o.queryParameters, o.headers, o.data);
    calls.add(call);
    final gate = _holds.remove(o.path);
    if (gate != null) await gate.future;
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

ApiClient _client(_WoAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'http://api.test/api/v1'))
    ..httpClientAdapter = adapter;
  return ApiClient(baseUrl: 'http://api.test/api/v1', dio: dio);
}

class _FixedSession extends SessionController {
  _FixedSession(this._session);
  final Session _session;

  @override
  Future<Session?> build() async => _session;
}

Session _staffSession(List<String> permissions) {
  final raw = sessionJson(staff: true, tenant: false);
  raw['permissions'] = permissions;
  return Session.fromJson(raw);
}

Future<void> _flush(WidgetTester tester, {int rounds = 10}) async {
  for (var i = 0; i < rounds; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _clearSnackBar(WidgetTester tester) async {
  await tester.pump(const Duration(seconds: 5));
  await tester.pump(const Duration(milliseconds: 500));
}

Future<void> _tapAndFlush(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pump();
  await tester.tap(finder);
  await _flush(tester);
}

Map<String, Object?> _requestJson({
  String id = 'r1',
  String number = 'MR-001',
  String status = 'OPEN',
  String title = 'Leaking sink',
  String category = 'PLUMBING',
  int openWorkOrders = 0,
  Map<String, Object?>? vendor,
}) => {
  'id': id,
  'number': number,
  'priority': 'HIGH',
  'status': status,
  'category': category,
  'title': title,
  'description': 'Kitchen pipe dripping',
  'property': {'id': 'p1', 'name': 'Acacia'},
  'unit': {'id': 'u1', 'number': 'A1'},
  'vendor': vendor,
  'expense': null,
  'workOrders': {'total': openWorkOrders, 'open': openWorkOrders},
  'createdAt': '2026-12-15T08:00:00.000Z',
};

Map<String, Object?> _vendorJson(
  String id,
  String name, {
  String phone = '+254712345678',
  List<String> trades = const ['PLUMBING'],
}) => {
  'id': id,
  'name': name,
  'phone': phone,
  'trades': trades,
  'active': true,
};

Map<String, Object?> _woJson({
  String id = 'wo1',
  String number = 'WO-2026-0001',
  String requestId = 'r1',
  String status = 'DRAFT',
  String? instructions,
  bool quoteRequired = true,
  int? agreedAmount,
  int? quoteTotal,
  String? quoteNote,
  List<String> quotePhotoUploadIds = const [],
  int? approvedAmount,
  List<Map<String, Object?>> quoteLines = const [],
  List<Map<String, Object?>> updates = const [],
  Map<String, Object?>? landlordApproval,
  int? vendorRating,
  String? vendorRatingNote,
  bool vendorNotified = true,
  bool canSend = false,
  bool canApproveQuote = false,
  bool canRejectQuote = false,
  bool canVerify = false,
  bool canSendBack = false,
  bool canCancel = false,
  bool canManageLink = false,
  bool canRateVendor = false,
  bool needsApprover = false,
  bool needsLandlordApproval = false,
  bool canRecordLandlordApproval = false,
}) => {
  'id': id,
  'number': number,
  'maintenanceRequestId': requestId,
  'status': status,
  'instructions': instructions,
  'quoteRequired': quoteRequired,
  'agreedAmount': agreedAmount,
  'quoteTotal': quoteTotal,
  'quoteNote': quoteNote,
  'quotedAt': quoteTotal != null ? '2026-12-15T09:00:00.000Z' : null,
  'quotePhotoUploadIds': quotePhotoUploadIds,
  'approvedAmount': approvedAmount,
  'vendor': {'id': 'v1', 'name': 'Kamau Plumbers', 'phone': '+254712345678'},
  'quoteLines': quoteLines,
  'updates': updates,
  'landlordApproval': landlordApproval,
  'hasLink': true,
  'vendorRating': vendorRating,
  'vendorRatingNote': vendorRatingNote,
  'vendorNotified': vendorNotified,
  'canSend': canSend,
  'canApproveQuote': canApproveQuote,
  'canRejectQuote': canRejectQuote,
  'canVerify': canVerify,
  'canSendBack': canSendBack,
  'canCancel': canCancel,
  'canManageLink': canManageLink,
  'canRateVendor': canRateVendor,
  'needsApprover': needsApprover,
  'needsLandlordApproval': needsLandlordApproval,
  'canRecordLandlordApproval': canRecordLandlordApproval,
};

Future<void> _pumpWidget(
  WidgetTester tester,
  Widget child, {
  required _WoAdapter adapter,
  List<String> permissions = const ['maintenance:view', 'maintenance:update'],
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
      ],
      child: MaterialApp(theme: hodiTheme(Brightness.light), home: child),
    ),
  );
  await _flush(tester);
}

void main() {
  testWidgets(
    '6. Vendor picker: hidden while row has open work order, shown with only final WOs, and reloads on WORK_ORDER_OPEN',
    (tester) async {
      // 6a: row has workOrders.open = 1 and list hasn't loaded yet -> Quick assign / no picker.
      final holdAdapter = _WoAdapter((call) {
        if (call.path == '/maintenance-requests') {
          return (
            200,
            {
              'data': [_requestJson(openWorkOrders: 1)],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.path == '/vendors') {
          return (
            200,
            {
              'data': [_vendorJson('v1', 'Kamau Plumbers')],
            },
          );
        }
        if (call.path == '/maintenance-requests/r1/work-orders') {
          return (
            200,
            {
              'data': [_woJson(status: 'SENT')],
            },
          );
        }
        return (200, {'data': []});
      });
      final woHold = holdAdapter.hold('/maintenance-requests/r1/work-orders');

      await _pumpWidget(
        tester,
        const StaffMaintenanceScreen(),
        adapter: holdAdapter,
      );
      await tester.tap(find.textContaining('Leaking sink'));
      await _flush(tester, rounds: 3);

      expect(find.text('Quick assign'), findsOneWidget);
      expect(find.text('This job has work orders'), findsOneWidget);
      expect(find.text('Assign vendor'), findsNothing);
      woHold.complete();
      await _flush(tester);

      // 6b: only VERIFIED / CANCELLED work orders -> picker shows; WORK_ORDER_OPEN reloads list & hides picker.
      var listCalls = 0;
      final adapter = _WoAdapter((call) {
        if (call.path == '/maintenance-requests') {
          return (
            200,
            {
              'data': [_requestJson(openWorkOrders: 0)],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.path == '/vendors') {
          return (
            200,
            {
              'data': [_vendorJson('v1', 'Kamau Plumbers')],
            },
          );
        }
        if (call.path == '/maintenance-requests/r1/work-orders') {
          listCalls++;
          if (listCalls == 1) {
            return (
              200,
              {
                'data': [
                  _woJson(id: 'wo-done', status: 'VERIFIED'),
                  _woJson(id: 'wo-can', status: 'CANCELLED'),
                ],
              },
            );
          }
          return (
            200,
            {
              'data': [_woJson(id: 'wo-open', status: 'SENT')],
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/maintenance-requests/r1/assign') {
          return (
            409,
            errorBody('WORK_ORDER_OPEN', 'This job has an open work order.'),
          );
        }
        return (200, {'data': []});
      });

      await _pumpWidget(
        tester,
        const StaffMaintenanceScreen(),
        adapter: adapter,
      );
      await tester.tap(find.textContaining('Leaking sink'));
      await _flush(tester);

      expect(find.text('Vendor & repair link'), findsOneWidget);
      expect(find.text('Assign vendor'), findsOneWidget);

      // Pick vendor and tap Send job -> 409 WORK_ORDER_OPEN -> reloads WOs -> switches to Quick assign.
      await tester.tap(find.byType(DropdownButtonFormField<String>).first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Kamau Plumbers (+254712345678)').last);
      await tester.pump();
      await _tapAndFlush(tester, find.text('Send job'));

      expect(listCalls, 2);
      expect(find.text('Quick assign'), findsOneWidget);
      expect(find.text('This job has work orders'), findsOneWidget);
      expect(find.text('Assign vendor'), findsNothing);
    },
  );

  testWidgets(
    '7. Work orders card: rows with amount, empty text, and New work order hidden without permission or on resolved job',
    (tester) async {
      var rows = <Map<String, Object?>>[
        _woJson(
          id: 'wo1',
          number: 'WO-001',
          status: 'QUOTED',
          quoteTotal: 250000,
        ),
      ];
      var reqStatus = 'OPEN';
      final adapter = _WoAdapter((call) {
        if (call.path == '/maintenance-requests') {
          return (
            200,
            {
              'data': [_requestJson(status: reqStatus)],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.path == '/vendors') return (200, {'data': []});
        if (call.path == '/maintenance-requests/r1/work-orders') {
          return (200, {'data': rows});
        }
        return (200, {'data': []});
      });

      // With maintenance:update on OPEN job: row + New work order shown.
      await _pumpWidget(
        tester,
        const StaffMaintenanceScreen(),
        adapter: adapter,
      );
      await tester.tap(find.textContaining('Leaking sink'));
      await _flush(tester);
      expect(find.text('WO-001 · Kamau Plumbers'), findsOneWidget);
      expect(find.text('Quoted'), findsOneWidget);
      expect(find.text('KES 2,500.00'), findsOneWidget);
      expect(find.text('New work order'), findsOneWidget);

      // Empty list + without maintenance:update -> "No work orders yet." and no button.
      rows = [];
      await _pumpWidget(
        tester,
        const StaffMaintenanceScreen(),
        adapter: adapter,
        permissions: const ['maintenance:view'],
      );
      await tester.tap(find.textContaining('Leaking sink'));
      await _flush(tester);
      expect(find.text('No work orders yet.'), findsOneWidget);
      expect(find.text('New work order'), findsNothing);

      // RESOLVED job with maintenance:update -> no New work order button.
      reqStatus = 'RESOLVED';
      await _pumpWidget(
        tester,
        const StaffMaintenanceScreen(),
        adapter: adapter,
      );
      await tester.tap(find.textContaining('Leaking sink'));
      await _flush(tester);
      expect(find.text('New work order'), findsNothing);
    },
  );

  testWidgets(
    '8. New work order form: quote default, toggle clears price, validation, request bodies, all 3 messages, and failure keeps form',
    (tester) async {
      var responseMode = 'SENT_SMS';
      final adapter = _WoAdapter((call) {
        if (call.path == '/vendors') {
          return (
            200,
            {
              'data': [_vendorJson('v1', 'Kamau Plumbers')],
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/maintenance-requests/r1/work-orders') {
          if (responseMode == 'FAIL') {
            return (422, errorBody('INVALID', 'Vendor inactive.'));
          }
          if (responseMode == 'SENT_NO_SMS') {
            return (
              200,
              {
                'data': _woJson(
                  number: 'WO-002',
                  status: 'SENT',
                  vendorNotified: false,
                ),
              },
            );
          }
          if (responseMode == 'DRAFT') {
            return (200, {'data': _woJson(number: 'WO-003', status: 'DRAFT')});
          }
          return (
            200,
            {
              'data': _woJson(
                number: 'WO-001',
                status: 'SENT',
                vendorNotified: true,
              ),
            },
          );
        }
        return (200, {'data': []});
      });

      // Pump inside a host page so Navigator.pop reveals the SnackBar cleanly.
      Future<void> openForm() async {
        await _pumpWidget(
          tester,
          Builder(
            builder: (ctx) => Scaffold(
              body: ElevatedButton(
                onPressed: () => Navigator.of(ctx).push(
                  MaterialPageRoute<void>(
                    builder: (_) => const NewWorkOrderScreen(
                      requestId: 'r1',
                      category: 'PLUMBING',
                    ),
                  ),
                ),
                child: const Text('Open form'),
              ),
            ),
          ),
          adapter: adapter,
        );
        await _tapAndFlush(tester, find.text('Open form'));
      }

      // Case 1: fixed price sent now, toggle quote on clears price, then off + valid price.
      await openForm();
      expect(
        tester
            .widget<SwitchListTile>(
              find.byKey(const Key('new-wo-quote-switch')),
            )
            .value,
        isTrue,
      );
      expect(find.byKey(const Key('new-wo-price')), findsNothing);
      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('new-wo-submit')))
            .onPressed,
        isNull,
      );

      // Pick vendor.
      await tester.tap(find.byKey(const Key('new-wo-vendor')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Kamau Plumbers (+254712345678)').last);
      await tester.pump();

      // Turn off Ask for a quote -> button disabled until valid price.
      await tester.tap(find.byKey(const Key('new-wo-quote-switch')));
      await tester.pump();
      expect(find.byKey(const Key('new-wo-price')), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('new-wo-submit')))
            .onPressed,
        isNull,
      );

      // Type price, turn Ask for a quote back ON -> hides and clears price.
      await tester.enterText(find.byKey(const Key('new-wo-price')), '2500');
      await tester.pump();
      await tester.tap(find.byKey(const Key('new-wo-quote-switch')));
      await tester.pump();
      expect(find.byKey(const Key('new-wo-price')), findsNothing);
      await tester.tap(find.byKey(const Key('new-wo-quote-switch')));
      await tester.pump();
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('new-wo-price')))
            .controller!
            .text,
        '',
      );

      // Enter valid fixed price and submit -> SENT + vendorNotified: true.
      await tester.enterText(find.byKey(const Key('new-wo-price')), '2500');
      await tester.pump();
      await _tapAndFlush(tester, find.byKey(const Key('new-wo-submit')));

      final post1 =
          adapter.calls
                  .lastWhere(
                    (c) =>
                        c.method == 'POST' &&
                        c.path == '/maintenance-requests/r1/work-orders',
                  )
                  .body
              as Map;
      expect(post1, {
        'vendorId': 'v1',
        'quoteRequired': false,
        'send': true,
        'agreedAmount': 250000,
      });
      expect(
        find.text('Work order WO-001 sent to Kamau Plumbers.'),
        findsOneWidget,
      );

      // Case 2: SENT with vendorNotified: false.
      responseMode = 'SENT_NO_SMS';
      await openForm();
      await tester.tap(find.byKey(const Key('new-wo-vendor')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Kamau Plumbers (+254712345678)').last);
      await tester.pump();
      await _tapAndFlush(tester, find.byKey(const Key('new-wo-submit')));
      expect(
        find.text(
          "Work order WO-002 created. SMS couldn't be sent — share the link directly.",
        ),
        findsOneWidget,
      );

      // Case 3: Quote saved as draft, empty instructions omitted.
      responseMode = 'DRAFT';
      await openForm();
      await tester.tap(find.byKey(const Key('new-wo-vendor')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Kamau Plumbers (+254712345678)').last);
      await tester.pump();
      await tester.tap(find.byKey(const Key('new-wo-send-switch')));
      await tester.pump();
      expect(find.text('Save draft'), findsOneWidget);
      await _tapAndFlush(tester, find.byKey(const Key('new-wo-submit')));
      final post3 =
          adapter.calls
                  .lastWhere(
                    (c) =>
                        c.method == 'POST' &&
                        c.path == '/maintenance-requests/r1/work-orders',
                  )
                  .body
              as Map;
      expect(post3, {'vendorId': 'v1', 'quoteRequired': true, 'send': false});
      expect(find.text('Draft work order WO-003 saved.'), findsOneWidget);

      // Case 4: Failure shows server message and keeps form open.
      responseMode = 'FAIL';
      await openForm();
      await tester.tap(find.byKey(const Key('new-wo-vendor')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Kamau Plumbers (+254712345678)').last);
      await tester.pump();
      await _tapAndFlush(tester, find.byKey(const Key('new-wo-submit')));
      expect(find.text('Vendor inactive.'), findsOneWidget);
      expect(find.byKey(const Key('new-wo-submit')), findsOneWidget);
    },
  );

  testWidgets(
    '9. Work order primary action: SEND, ASK_LANDLORD, APPROVE_QUOTE (both messages), NEEDS_MANAGER',
    (tester) async {
      late Map<String, Object?> currentWo;
      var approveReturnsPending = false;

      final adapter = _WoAdapter((call) {
        if (call.method == 'GET' && call.path == '/work-orders/wo1') {
          return (200, {'data': currentWo});
        }
        if (call.method == 'POST' && call.path == '/work-orders/wo1/send') {
          return (200, {'data': currentWo});
        }
        if (call.method == 'POST' &&
            call.path == '/work-orders/wo1/request-landlord-approval') {
          return (200, {'data': currentWo});
        }
        if (call.method == 'POST' &&
            call.path == '/work-orders/wo1/approve-quote') {
          return (
            200,
            {
              'data': _woJson(
                status: approveReturnsPending ? 'QUOTED' : 'APPROVED',
                quoteTotal: 350000,
                landlordApproval: approveReturnsPending
                    ? {
                        'status': 'PENDING',
                        'requestedAt': '2026-12-15T10:00:00Z',
                      }
                    : null,
              ),
            },
          );
        }
        return (200, {'data': currentWo});
      });

      // SEND
      currentWo = _woJson(status: 'DRAFT', canSend: true);
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Send'));
      final sendCall = adapter.calls.lastWhere(
        (c) => c.path == '/work-orders/wo1/send',
      );
      expect(sendCall.body, const <String, Object?>{});
      expect(find.text('Sent WO-2026-0001 to Kamau Plumbers.'), findsOneWidget);

      // ASK_LANDLORD
      currentWo = _woJson(
        status: 'DRAFT',
        canSend: true,
        needsLandlordApproval: true,
      );
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Ask the landlord'));
      final askCall = adapter.calls.lastWhere(
        (c) => c.path == '/work-orders/wo1/request-landlord-approval',
      );
      expect(askCall.body, const <String, Object?>{});
      expect(
        find.text('Sent WO-2026-0001 to the landlord for approval.'),
        findsOneWidget,
      );

      // APPROVE_QUOTE -> approved directly
      currentWo = _woJson(
        status: 'QUOTED',
        quoteTotal: 350000,
        canApproveQuote: true,
      );
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Approve quote'));
      expect(
        find.text('Approve the quote of KES 3,500.00 from Kamau Plumbers?'),
        findsOneWidget,
      );
      await _tapAndFlush(
        tester,
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text('Approve quote'),
        ),
      );
      final approveCall = adapter.calls.lastWhere(
        (c) => c.path == '/work-orders/wo1/approve-quote',
      );
      expect(approveCall.body, {'quoteTotal': 350000});
      expect(find.text('Approved quote on WO-2026-0001.'), findsOneWidget);

      // APPROVE_QUOTE -> sent to landlord (PENDING)
      await _clearSnackBar(tester);
      approveReturnsPending = true;
      await _tapAndFlush(tester, find.text('Approve quote'));
      await _tapAndFlush(
        tester,
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text('Approve quote'),
        ),
      );
      expect(
        find.text('Sent WO-2026-0001 to the landlord for approval.'),
        findsOneWidget,
      );

      // NEEDS_MANAGER -> note, no button.
      currentWo = _woJson(
        status: 'QUOTED',
        quoteTotal: 350000,
        needsApprover: true,
      );
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      expect(find.text('Needs a manager to approve'), findsOneWidget);
      expect(find.text('Approve quote'), findsNothing);
    },
  );

  testWidgets(
    '10. Landlord answer: Save answer disabled without note, sends APPROVED and DECLINED',
    (tester) async {
      final wo = _woJson(
        status: 'QUOTED',
        quoteTotal: 350000,
        canRecordLandlordApproval: true,
        landlordApproval: {
          'status': 'PENDING',
          'requestedAt': '2026-12-15T09:00:00.000Z',
        },
      );
      final adapter = _WoAdapter((call) => (200, {'data': wo}));

      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );

      // APPROVED
      await _tapAndFlush(tester, find.text("Record the landlord's answer"));
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Save answer'),
            )
            .onPressed,
        isNull,
      );
      await tester.enterText(
        find.byKey(const Key('landlord-answer-note')),
        '  Approved by phone  ',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Save answer'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/landlord-approval')
            .body,
        {'decision': 'APPROVED', 'note': 'Approved by phone'},
      );
      expect(
        find.text('Recorded landlord approval on WO-2026-0001.'),
        findsOneWidget,
      );

      // DECLINED
      await _clearSnackBar(tester);
      await _tapAndFlush(tester, find.text("Record the landlord's answer"));
      await tester.tap(find.text('Declined'));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('landlord-answer-note')),
        'Too high',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Save answer'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/landlord-approval')
            .body,
        {'decision': 'DECLINED', 'note': 'Too high'},
      );
      expect(
        find.text('Recorded landlord decline on WO-2026-0001.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    '11. Reject, send back and cancel: trimmed body keys, disabled on blank or >500 cancel reason',
    (tester) async {
      final wo = _woJson(
        status: 'DONE',
        canRejectQuote: true,
        canSendBack: true,
        canCancel: true,
      );
      final adapter = _WoAdapter((call) => (200, {'data': wo}));

      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );

      // Reject quote
      await _tapAndFlush(tester, find.text('Reject quote'));
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Confirm'))
            .onPressed,
        isNull,
      );
      await tester.enterText(
        find.byKey(const Key('wo-prompt-input')),
        '  Lower labour cost  ',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Confirm'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/reject-quote')
            .body,
        {'note': 'Lower labour cost'},
      );
      expect(find.text('Quote rejected.'), findsOneWidget);

      // Send back
      await _clearSnackBar(tester);
      await _tapAndFlush(tester, find.text('Send back'));
      await tester.enterText(
        find.byKey(const Key('wo-prompt-input')),
        '  Still leaking  ',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Confirm'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/send-back')
            .body,
        {'note': 'Still leaking'},
      );
      expect(find.text('Sent back to vendor.'), findsOneWidget);

      // Cancel: >500 chars disabled, valid sends reason.
      await _clearSnackBar(tester);
      await _tapAndFlush(tester, find.text('Cancel work order'));
      await tester.enterText(
        find.byKey(const Key('wo-prompt-input')),
        'x' * 501,
      );
      await tester.pump();
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Confirm'))
            .onPressed,
        isNull,
      );
      await tester.enterText(
        find.byKey(const Key('wo-prompt-input')),
        '  Duplicate job  ',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Confirm'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/cancel')
            .body,
        {'reason': 'Duplicate job'},
      );
      expect(find.text('Work order cancelled.'), findsOneWidget);
    },
  );

  testWidgets(
    '12. Verify: empty body, full body, no rating note without stars, who-pays line (with & without amount), and failure',
    (tester) async {
      var shouldFail = false;
      var currentWo = _woJson(
        status: 'DONE',
        approvedAmount: 450000,
        canVerify: true,
      );
      final adapter = _WoAdapter((call) {
        if (call.method == 'POST' && call.path == '/work-orders/wo1/verify') {
          if (shouldFail) {
            return (403, errorBody('FORBIDDEN', 'Missing expenses:create.'));
          }
          return (200, {'data': currentWo});
        }
        return (200, {'data': currentWo});
      });

      // With approvedAmount: shows "The owner pays KES 4,500.00…" and empty form sends {}.
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Verify work'));
      expect(
        find.text(
          'The owner pays KES 4,500.00. To bill the tenant or an estate fund, or to change the amount, verify on the web.',
        ),
        findsOneWidget,
      );
      expect(find.byKey(const Key('verify-rating-note')), findsNothing);
      await _tapAndFlush(tester, find.byKey(const Key('verify-submit')));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/verify')
            .body,
        const <String, Object?>{},
      );
      expect(find.text('Verified WO-2026-0001.'), findsOneWidget);

      // With note + stars + rating note: sends all three.
      await _tapAndFlush(tester, find.text('Verify work'));
      await tester.enterText(find.byKey(const Key('verify-note')), 'All good');
      await tester.tap(find.byKey(const Key('verify-star-4')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('verify-rating-note')),
        'Prompt work',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.byKey(const Key('verify-submit')));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/verify')
            .body,
        {
          'note': 'All good',
          'vendorRating': 4,
          'vendorRatingNote': 'Prompt work',
        },
      );

      // Toggling stars back off omits vendorRating and vendorRatingNote.
      await _tapAndFlush(tester, find.text('Verify work'));
      await tester.tap(find.byKey(const Key('verify-star-4')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('verify-rating-note')),
        'Will be ignored',
      );
      await tester.pump();
      await tester.tap(find.byKey(const Key('verify-star-4')));
      await tester.pump();
      expect(find.byKey(const Key('verify-rating-note')), findsNothing);
      await _tapAndFlush(tester, find.byKey(const Key('verify-submit')));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/verify')
            .body,
        const <String, Object?>{},
      );

      // Failure shows server message and keeps sheet open.
      shouldFail = true;
      await _tapAndFlush(tester, find.text('Verify work'));
      await _tapAndFlush(tester, find.byKey(const Key('verify-submit')));
      expect(find.text('Missing expenses:create.'), findsOneWidget);
      expect(find.byKey(const Key('verify-submit')), findsOneWidget);

      // Plan review change 2: neither approvedAmount nor agreedAmount -> no "KES 0.00".
      shouldFail = false;
      currentWo = _woJson(status: 'DONE', canVerify: true);
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Verify work'));
      expect(
        find.text(
          'To bill the tenant or an estate fund, or to change the amount, verify on the web.',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('KES 0.00'), findsNothing);
    },
  );

  testWidgets(
    '13. Vendor link: Copy link copies and says so; New link confirms and Cancel sends nothing',
    (tester) async {
      String? copiedText;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'Clipboard.setData') {
              copiedText = (call.arguments as Map)['text'] as String?;
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null),
      );

      final wo = _woJson(status: 'SENT', canManageLink: true);
      final adapter = _WoAdapter((call) {
        if (call.path == '/work-orders/wo1/link') {
          return (
            200,
            {
              'data': {'url': 'https://app.kodihq.co.ke/w/tok1'},
            },
          );
        }
        if (call.path == '/work-orders/wo1/link/rotate') {
          return (
            200,
            {
              'data': {'url': 'https://app.kodihq.co.ke/w/tok2'},
            },
          );
        }
        return (200, {'data': wo});
      });

      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );

      await _tapAndFlush(tester, find.text('Copy link'));
      expect(copiedText, 'https://app.kodihq.co.ke/w/tok1');
      expect(find.text('Work order link copied.'), findsOneWidget);

      // New link -> Cancel sends nothing.
      await _tapAndFlush(tester, find.text('New link'));
      expect(find.text('The old link will stop working.'), findsOneWidget);
      await _tapAndFlush(tester, find.text('Cancel'));
      expect(
        adapter.calls.where((c) => c.path == '/work-orders/wo1/link/rotate'),
        isEmpty,
      );

      // New link -> Confirm rotates and copies.
      await _clearSnackBar(tester);
      await _tapAndFlush(tester, find.text('New link'));
      await _tapAndFlush(
        tester,
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text('New link'),
        ),
      );
      expect(copiedText, 'https://app.kodihq.co.ke/w/tok2');
      expect(
        find.text('New work order link copied. The old one no longer works.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    '14. Rating vendor: Rate shown only when canRateVendor, sends stars with and without note',
    (tester) async {
      var currentWo = _woJson(status: 'VERIFIED', canRateVendor: false);
      final adapter = _WoAdapter((call) => (200, {'data': currentWo}));

      // canRateVendor = false -> no Rate button.
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      expect(find.text('Rate'), findsNothing);

      // canRateVendor = true -> Rate with note, then without note (null).
      currentWo = _woJson(status: 'VERIFIED', canRateVendor: true);
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Rate'));
      await tester.tap(find.byKey(const Key('rate-star-4')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('rate-note')),
        '  Clean finish  ',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Save rating'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/rating')
            .body,
        {'stars': 4, 'note': 'Clean finish'},
      );
      expect(find.text('Saved vendor rating on WO-2026-0001.'), findsOneWidget);

      await _tapAndFlush(tester, find.text('Rate'));
      await tester.tap(find.byKey(const Key('rate-star-5')));
      await tester.pump();
      await _tapAndFlush(tester, find.text('Save rating'));
      expect(
        adapter.calls
            .lastWhere((c) => c.path == '/work-orders/wo1/rating')
            .body,
        {'stars': 5, 'note': null},
      );

      // A paid order shows its rating; without canRateVendor it can't be changed.
      currentWo = _woJson(
        status: 'PAID',
        vendorRating: 3,
        vendorRatingNote: 'Late but tidy',
      );
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      expect(find.text('Staff rating of vendor: 3/5'), findsOneWidget);
      expect(find.text('Late but tidy'), findsOneWidget);
      expect(find.text('Change rating'), findsNothing);
      expect(find.text('Rate'), findsNothing);
    },
  );

  testWidgets('Actions follow the server flags, and the amounts show', (
    tester,
  ) async {
    final adapter = _WoAdapter(
      (call) => (
        200,
        {
          'data': _woJson(
            status: 'APPROVED',
            canSendBack: true,
            quoteTotal: 450000,
            approvedAmount: 450000,
            quoteLines: [
              {
                'position': 1,
                'description': 'New tap',
                'quantity': '2',
                'unitAmount': 150000,
                'amount': 300000,
              },
            ],
          ),
        },
      ),
    );
    await _pumpWidget(
      tester,
      const WorkOrderScreen(workOrderId: 'wo1'),
      adapter: adapter,
    );

    expect(find.text('Quote: KES 4,500.00'), findsOneWidget);
    expect(
      find.text('New tap · 2 × KES 1,500.00 = KES 3,000.00'),
      findsOneWidget,
    );
    expect(find.text('Approved: KES 4,500.00'), findsOneWidget);

    // Only canSendBack is set, so the actions card shows with that one action.
    expect(find.text('Send back'), findsOneWidget);
    for (final label in [
      'Send',
      'Ask the landlord',
      'Approve quote',
      "Record the landlord's answer",
      'Reject quote',
      'Verify work',
      'Cancel work order',
      'Copy link',
      'New link',
    ]) {
      expect(find.text(label), findsNothing, reason: label);
    }
  });

  testWidgets(
    '15. Updates and photos: newest first with who/when/note, photo fetched once across reloads',
    (tester) async {
      final wo = _woJson(
        status: 'IN_PROGRESS',
        canSend: false,
        canCancel: true,
        updates: [
          {
            'id': 'u-old',
            'actor': 'STAFF',
            'user': {'id': 's1', 'name': 'Amina'},
            'fromStatus': 'DRAFT',
            'toStatus': 'SENT',
            'note': 'Older note',
            'photoUploadIds': <String>[],
            'createdAt': '2026-12-15T08:00:00.000Z',
          },
          {
            'id': 'u-new',
            'actor': 'VENDOR',
            'user': null,
            'fromStatus': 'SENT',
            'toStatus': 'IN_PROGRESS',
            'note': 'Newer vendor note',
            'photoUploadIds': ['ph-1'],
            'createdAt': '2026-12-15T10:00:00.000Z',
          },
        ],
      );
      final adapter = _WoAdapter((call) {
        if (call.path == '/work-orders/wo1/photos/ph-1') {
          return (200, _png1x1);
        }
        return (200, {'data': wo});
      });

      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );

      final newerY = tester.getTopLeft(find.text('Newer vendor note')).dy;
      final olderY = tester.getTopLeft(find.text('Older note')).dy;
      expect(newerY, lessThan(olderY));
      expect(find.text('Kamau Plumbers'), findsOneWidget);
      expect(find.text('Amina'), findsOneWidget);
      expect(
        adapter.calls.where((c) => c.path == '/work-orders/wo1/photos/ph-1'),
        hasLength(1),
      );

      // Pull-to-refresh reloads GET /work-orders/wo1, but photo is NOT fetched again.
      await tester.fling(find.byType(ListView), const Offset(0, 300), 1000);
      await _flush(tester);
      expect(
        adapter.calls.where((c) => c.path == '/work-orders/wo1').length,
        greaterThanOrEqualTo(2),
      );
      expect(
        adapter.calls.where((c) => c.path == '/work-orders/wo1/photos/ph-1'),
        hasLength(1),
      );
    },
  );

  testWidgets(
    '16. Busy state: while a request is held open, every action button is disabled',
    (tester) async {
      final wo = _woJson(
        status: 'DRAFT',
        canSend: true,
        canCancel: true,
        canManageLink: true,
      );
      final adapter = _WoAdapter((call) => (200, {'data': wo}));
      final hold = adapter.hold('/work-orders/wo1/send');

      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );

      await tester.tap(find.text('Send'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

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
              find.widgetWithText(OutlinedButton, 'Cancel work order'),
            )
            .onPressed,
        isNull,
      );

      hold.complete();
      await _flush(tester);
    },
  );

  testWidgets(
    '17. Routes & plan review 1 round trip: direct routes work, and pushing from open job sheet returns with sheet open & reloaded',
    (tester) async {
      tester.view.physicalSize = const Size(420, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      var woList = <Map<String, Object?>>[
        _woJson(id: 'wo1', number: 'WO-001', status: 'SENT'),
      ];
      final adapter = _WoAdapter((call) {
        if (call.path == '/maintenance-requests') {
          return (
            200,
            {
              'data': [_requestJson(openWorkOrders: 1)],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.path == '/vendors') {
          return (
            200,
            {
              'data': [_vendorJson('v1', 'Kamau Plumbers')],
            },
          );
        }
        if (call.method == 'GET' &&
            call.path == '/maintenance-requests/r1/work-orders') {
          return (200, {'data': woList});
        }
        if (call.method == 'POST' &&
            call.path == '/maintenance-requests/r1/work-orders') {
          final created = _woJson(id: 'wo2', number: 'WO-002', status: 'SENT');
          woList = [...woList, created];
          return (200, {'data': created});
        }
        if (call.method == 'GET' && call.path == '/work-orders/wo1') {
          return (200, {'data': woList.first});
        }
        return (200, {'data': []});
      });

      // 17a: direct URL /staff/more/maintenance/work-orders/new?requestId=r1
      final routerNew = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: '/staff/more/maintenance/work-orders/new?requestId=r1',
        routes: staffRoutes(),
      );
      addTearDown(routerNew.dispose);
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => _FixedSession(
                _staffSession(const ['maintenance:view', 'maintenance:update']),
              ),
            ),
          ],
          child: MaterialApp.router(
            theme: hodiTheme(Brightness.light),
            routerConfig: routerNew,
          ),
        ),
      );
      await _flush(tester);
      expect(find.text('New work order'), findsOneWidget);
      expect(find.byKey(const Key('new-wo-vendor')), findsOneWidget);

      // 17b: direct URL /staff/more/maintenance/work-orders/wo1
      final routerDetail = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: '/staff/more/maintenance/work-orders/wo1',
        routes: staffRoutes(),
      );
      addTearDown(routerDetail.dispose);
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => _FixedSession(
                _staffSession(const ['maintenance:view', 'maintenance:update']),
              ),
            ),
          ],
          child: MaterialApp.router(
            theme: hodiTheme(Brightness.light),
            routerConfig: routerDetail,
          ),
        ),
      );
      await _flush(tester);
      expect(find.text('WO-001'), findsWidgets);

      // 17c (Plan review change 1): real staffRoutes() round trip from open job sheet.
      adapter.calls.clear();
      final router = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: '/staff/more/maintenance',
        routes: staffRoutes(),
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => _FixedSession(
                _staffSession(const ['maintenance:view', 'maintenance:update']),
              ),
            ),
          ],
          child: MaterialApp.router(
            theme: hodiTheme(Brightness.light),
            routerConfig: router,
          ),
        ),
      );
      await _flush(tester);

      // Open the job sheet.
      await _tapAndFlush(tester, find.textContaining('Leaking sink'));
      expect(find.text('WO-001 · Kamau Plumbers'), findsOneWidget);
      final listGetsAfterOpen = adapter.calls
          .where(
            (c) =>
                c.method == 'GET' &&
                c.path == '/maintenance-requests/r1/work-orders',
          )
          .length;
      expect(listGetsAfterOpen, 1);

      // Tap work order row -> opens WorkOrderScreen -> tap Back -> sheet still open & reloaded.
      await _tapAndFlush(tester, find.text('WO-001 · Kamau Plumbers'));
      expect(find.text('Kamau Plumbers · +254712345678'), findsOneWidget);
      await _tapAndFlush(tester, find.byType(BackButton).last);
      await tester.pumpAndSettle();

      expect(find.text('Kamau Plumbers · +254712345678'), findsNothing);
      expect(find.text('Work orders'), findsOneWidget);
      expect(find.text('WO-001 · Kamau Plumbers'), findsOneWidget);
      final listGetsAfterDetail = adapter.calls
          .where(
            (c) =>
                c.method == 'GET' &&
                c.path == '/maintenance-requests/r1/work-orders',
          )
          .length;
      expect(listGetsAfterDetail, 2);

      // Tap "New work order" -> save -> come back -> sheet still open & shows new WO-002 row.
      await _tapAndFlush(tester, find.byKey(const Key('new-work-order-btn')));
      expect(find.byKey(const Key('new-wo-vendor')), findsOneWidget);
      await tester.tap(find.byKey(const Key('new-wo-vendor')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Kamau Plumbers (+254712345678)').last);
      await tester.pump();
      await _tapAndFlush(tester, find.byKey(const Key('new-wo-submit')));

      expect(find.text('Work orders'), findsOneWidget);
      expect(find.text('WO-002 · Kamau Plumbers'), findsOneWidget);
      final listGetsAfterCreate = adapter.calls
          .where(
            (c) =>
                c.method == 'GET' &&
                c.path == '/maintenance-requests/r1/work-orders',
          )
          .length;
      expect(listGetsAfterCreate, 3);
    },
  );

  testWidgets(
    'Cancelling "Approve quote?" sends nothing; a verified order reloads',
    (tester) async {
      var currentWo = _woJson(
        status: 'QUOTED',
        quoteTotal: 350000,
        canApproveQuote: true,
      );
      final adapter = _WoAdapter((call) => (200, {'data': currentWo}));

      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      await _tapAndFlush(tester, find.text('Approve quote'));
      await _tapAndFlush(
        tester,
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text('Cancel'),
        ),
      );
      expect(
        adapter.calls.where((c) => c.path == '/work-orders/wo1/approve-quote'),
        isEmpty,
      );

      currentWo = _woJson(status: 'DONE', canVerify: true);
      await _pumpWidget(
        tester,
        const WorkOrderScreen(workOrderId: 'wo1'),
        adapter: adapter,
      );
      int loads() => adapter.calls
          .where((c) => c.method == 'GET' && c.path == '/work-orders/wo1')
          .length;
      final before = loads();
      await _tapAndFlush(tester, find.text('Verify work'));
      await _tapAndFlush(tester, find.byKey(const Key('verify-submit')));
      expect(find.text('Verified WO-2026-0001.'), findsOneWidget);
      expect(loads(), before + 1);
    },
  );
}
