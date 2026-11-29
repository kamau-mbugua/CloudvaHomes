import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/features/staff/more/inspection_queue.dart';
import 'package:hodi/features/staff/tenants/inspection_screen.dart';
import 'package:hodi/features/staff/tenants/inspection_sign_screen.dart';
import 'package:hodi/features/tenant/tenant_more_pages.dart';

import '../helpers/app_harness.dart' show settle, tapAndWait;
import '../helpers/fake_http.dart' show errorBody, sessionJson;
import 'helpers.dart';

const _staffPerms = {'tenancies:view', 'tenancies:update'};

Map<String, Object?> _savedInspectionJson({
  Map<String, Object?>? signature,
  String updatedAt = '2026-11-26T08:00:00.000Z',
}) => {
  'id': 'insp-1',
  'tenancyId': 'ty1',
  'kind': 'MOVE_IN',
  'inspectedOn': '2026-11-26',
  'items': [
    {'area': 'Kitchen', 'condition': 'GOOD', 'photoUploadIds': <String>[]},
    {
      'area': 'Floors',
      'condition': 'FAIR',
      'note': 'Minor scuff',
      'photoUploadIds': <String>[],
    },
  ],
  'notes': 'All keys present',
  'inspectorName': 'Caretaker Joe',
  'tenantAcknowledgedAt': signature != null ? '2026-11-26T09:00:00.000Z' : null,
  'signature': signature,
  'updatedAt': updatedAt,
};

Map<String, Object?> _signatureSummaryJson() => {
  'typedName': 'Ivy Tenant',
  'signedAt': '2026-11-26T09:00:00.000Z',
  'sentTo': '+2547•••••801',
  'hasDrawing': false,
  'witnessedBy': 'Staff User',
};

Session _tenantSession() =>
    Session.fromJson(sessionJson(staff: false, tenant: true));

Future<Directory> _tempDir(WidgetTester tester, String prefix) async {
  final dir = await tester.runAsync(
    () => Directory.systemTemp.createTemp(prefix),
  );
  addTearDown(() => tester.runAsync(() => dir!.delete(recursive: true)));
  return dir!;
}

Future<void> _pumpStaff(
  WidgetTester tester,
  Widget home, {
  required FakeAdapter adapter,
  required InspectionQueue queue,
  Set<String> perms = _staffPerms,
  List<PendingInspection>? pending,
}) async {
  phoneSize(tester);
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        ...overridesFor(adapter, perms),
        inspectionQueueProvider.overrideWith((_) async => queue),
        // The queue reads real files, which never finish under the widget-test clock; give
        // the screen its waiting list directly when a test needs one.
        if (pending != null)
          pendingInspectionsProvider.overrideWith((_) async => pending),
      ],
      child: MaterialApp(theme: hodiTheme(Brightness.light), home: home),
    ),
  );
  await settle(tester);
}

void main() {
  testWidgets(
    '15. sign button shows only for saved unsigned inspection with tenancies:update, and hides when signed, queued, or view-only',
    (tester) async {
      final dir = await _tempDir(tester, 'insp_sign_btn_');
      final queue = InspectionQueue(dir);
      var signed = false;
      final adapter = FakeAdapter({
        'GET /tenancies/ty1/inspections': (_) => {
          'data': [
            _savedInspectionJson(
              signature: signed ? _signatureSummaryJson() : null,
            ),
          ],
        },
      });

      // 1) Saved, unsigned, with tenancies:update -> button shows.
      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
      );
      expect(find.byKey(const Key('inspection-sign-button')), findsOneWidget);
      expect(find.byKey(const Key('inspection-signed')), findsNothing);

      // 2) Without tenancies:update -> button hidden.
      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
        perms: const {'tenancies:view'},
      );
      expect(find.byKey(const Key('inspection-sign-button')), findsNothing);

      // 3) Waiting in offline queue -> message shows and button hidden.
      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
        pending: [
          PendingInspection(
            tenancyId: 'ty1',
            kind: 'MOVE_IN',
            inspectedOn: '2026-11-26',
            items: [PendingInspectionItem(area: 'Kitchen', condition: 'GOOD')],
            savedAt: DateTime.utc(2026, 11, 26),
            owner: 'u1|o1',
          ),
        ],
      );
      expect(find.byKey(const Key('inspection-sign-button')), findsNothing);
      expect(
        find.text('Upload the inspection before the tenant signs.'),
        findsOneWidget,
      );

      // 4) Already signed -> inspection-signed shows and button hidden.
      signed = true;
      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
      );
      expect(find.byKey(const Key('inspection-sign-button')), findsNothing);
      expect(find.byKey(const Key('inspection-signed')), findsOneWidget);
      expect(find.text('Signed by Ivy Tenant on 26 Nov 2026'), findsOneWidget);
    },
  );

  testWidgets(
    '16. signing flow: consent, typed name, Send code (masked phone), code, Sign -> POST /sign and refreshed signed state',
    (tester) async {
      final dir = await _tempDir(tester, 'insp_sign_flow_');
      final queue = InspectionQueue(dir);
      var signed = false;
      Map<String, dynamic>? signBody;

      final adapter = FakeAdapter({
        'GET /tenancies/ty1/inspections': (_) => {
          'data': [
            _savedInspectionJson(
              signature: signed ? _signatureSummaryJson() : null,
            ),
          ],
        },
        'POST /tenancies/ty1/inspections/MOVE_IN/sign/code': (_) => Reply(202, {
          'data': {'sentTo': '+2547•••••801', 'expiresInMinutes': 10},
        }),
        'POST /tenancies/ty1/inspections/MOVE_IN/sign': (req) {
          signBody =
              (req.data is String ? jsonDecode(req.data as String) : req.data)
                  as Map<String, dynamic>;
          signed = true;
          return {
            'data': _savedInspectionJson(signature: _signatureSummaryJson()),
          };
        },
      });

      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
      );

      await tester.tap(find.byKey(const Key('inspection-sign-button')));
      await settle(tester);

      expect(find.text('Kitchen'), findsOneWidget);
      expect(find.text('Minor scuff'), findsOneWidget);

      await tester.tap(find.byKey(const Key('sign-consent')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('sign-typed-name')),
        'Ivy Tenant',
      );

      await tester.scrollUntilVisible(
        find.byKey(const Key('sign-send-code')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tapAndWait(
        tester,
        find.byKey(const Key('sign-send-code')),
        () => adapter
            .sent('POST', '/tenancies/ty1/inspections/MOVE_IN/sign/code')
            .isNotEmpty,
      );
      await settle(tester);

      expect(find.text('Code sent to +2547•••••801'), findsOneWidget);

      await tester.enterText(find.byKey(const Key('sign-code')), '654321');
      await tester.scrollUntilVisible(
        find.byKey(const Key('sign-submit')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tapAndWait(
        tester,
        find.byKey(const Key('sign-submit')),
        () => find.byType(InspectionSignScreen).evaluate().isEmpty,
      );
      await settle(tester);

      expect(
        adapter.sent('POST', '/tenancies/ty1/inspections/MOVE_IN/sign'),
        hasLength(1),
      );
      expect(signBody, {
        'code': '654321',
        'typedName': 'Ivy Tenant',
        'consent': true,
        'baseVersion': '2026-11-26T08:00:00.000Z',
      });
      expect(find.byKey(const Key('inspection-signed')), findsOneWidget);
      expect(find.text('Signed by Ivy Tenant on 26 Nov 2026'), findsOneWidget);
    },
  );

  testWidgets(
    '17 & 18. 422 on code shows inline without onAuthLost; network error shows Signing needs a connection and queues nothing',
    (tester) async {
      final dir = await _tempDir(tester, 'insp_sign_errors_');
      final queue = InspectionQueue(dir);
      var authLostCount = 0;
      var failWithNetwork = false;

      final adapter = FakeAdapter({
        'GET /tenancies/ty1/inspections': (_) => {
          'data': [_savedInspectionJson()],
        },
        'POST /tenancies/ty1/inspections/MOVE_IN/sign': (_) => failWithNetwork
            ? DropConnection()
            : Reply(
                422,
                errorBody('VALIDATION_FAILED', 'Invalid input', [
                  {
                    'field': 'code',
                    'message':
                        'That code is wrong or has expired. Request a new one.',
                  },
                ]),
              ),
      });

      final api = fakeApi(adapter)
        ..accessToken = 'token'
        ..onAuthLost = () => authLostCount++;

      phoneSize(tester);
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(api),
            sessionProvider.overrideWith(
              () => FakeSession(staffSession(_staffPerms)),
            ),
            inspectionQueueProvider.overrideWith((_) async => queue),
          ],
          child: MaterialApp(
            theme: hodiTheme(Brightness.light),
            home: const InspectionScreen(
              tenancyId: 'ty1',
              kind: 'MOVE_IN',
              title: 'A1 · Ivy Tenant',
            ),
          ),
        ),
      );
      await settle(tester);

      await tester.tap(find.byKey(const Key('inspection-sign-button')));
      await settle(tester);

      await tester.tap(find.byKey(const Key('sign-consent')));
      await tester.enterText(
        find.byKey(const Key('sign-typed-name')),
        'Ivy Tenant',
      );
      await tester.scrollUntilVisible(
        find.byKey(const Key('sign-submit')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.enterText(find.byKey(const Key('sign-code')), '000000');

      // 17. 422 on code -> error under code field, caretaker stays signed in, onAuthLost not called.
      await tapAndWait(
        tester,
        find.byKey(const Key('sign-submit')),
        () => adapter
            .sent('POST', '/tenancies/ty1/inspections/MOVE_IN/sign')
            .isNotEmpty,
      );
      await settle(tester);

      expect(
        find.text('That code is wrong or has expired. Request a new one.'),
        findsOneWidget,
      );
      expect(authLostCount, 0);
      expect(find.byType(InspectionSignScreen), findsOneWidget);

      // 18. Network error -> "Signing needs a connection." and nothing queued.
      failWithNetwork = true;
      await tester.enterText(find.byKey(const Key('sign-code')), '111111');
      await tapAndWait(
        tester,
        find.byKey(const Key('sign-submit')),
        () =>
            adapter
                .sent('POST', '/tenancies/ty1/inspections/MOVE_IN/sign')
                .length ==
            2,
      );
      await settle(tester);

      expect(find.text('Signing needs a connection.'), findsOneWidget);
      final pending = await tester.runAsync(queue.pending);
      expect(pending, isEmpty);
    },
  );

  testWidgets(
    '19. signature pad: drawing then Clear omits drawnSignature; drawing sends valid base64 PNG',
    (tester) async {
      final dir = await _tempDir(tester, 'insp_sign_pad_');
      final queue = InspectionQueue(dir);
      final payloads = <Map<String, dynamic>>[];

      final adapter = FakeAdapter({
        'GET /tenancies/ty1/inspections': (_) => {
          'data': [_savedInspectionJson()],
        },
        'POST /tenancies/ty1/inspections/MOVE_IN/sign': (req) {
          final body =
              (req.data is String ? jsonDecode(req.data as String) : req.data)
                  as Map<String, dynamic>;
          payloads.add(body);
          return {
            'data': _savedInspectionJson(signature: _signatureSummaryJson()),
          };
        },
      });

      // Case A: Draw -> Clear -> Sign omits drawnSignature.
      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
      );
      await tester.tap(find.byKey(const Key('inspection-sign-button')));
      await settle(tester);

      await tester.tap(find.byKey(const Key('sign-consent')));
      await tester.enterText(
        find.byKey(const Key('sign-typed-name')),
        'Ivy Tenant',
      );
      await tester.scrollUntilVisible(
        find.byKey(const Key('signature-pad')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.drag(
        find.byKey(const Key('signature-pad')),
        const Offset(80, 20),
      );
      await tester.pump();
      await tester.tap(find.widgetWithText(TextButton, 'Clear'));
      await tester.pump();

      await tester.scrollUntilVisible(
        find.byKey(const Key('sign-submit')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.enterText(find.byKey(const Key('sign-code')), '123456');
      await tapAndWait(
        tester,
        find.byKey(const Key('sign-submit')),
        () => payloads.length == 1,
      );
      await settle(tester);

      expect(payloads.first.containsKey('drawnSignature'), isFalse);

      // Case B: Draw -> Sign sends base64 PNG.
      await _pumpStaff(
        tester,
        const InspectionScreen(
          tenancyId: 'ty1',
          kind: 'MOVE_IN',
          title: 'A1 · Ivy Tenant',
        ),
        adapter: adapter,
        queue: queue,
      );
      await tester.tap(find.byKey(const Key('inspection-sign-button')));
      await settle(tester);

      await tester.tap(find.byKey(const Key('sign-consent')));
      await tester.enterText(
        find.byKey(const Key('sign-typed-name')),
        'Ivy Tenant',
      );
      await tester.scrollUntilVisible(
        find.byKey(const Key('signature-pad')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.drag(
        find.byKey(const Key('signature-pad')),
        const Offset(90, 25),
      );
      await tester.pump();

      await tester.scrollUntilVisible(
        find.byKey(const Key('sign-submit')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.enterText(find.byKey(const Key('sign-code')), '654321');
      await tapAndWait(
        tester,
        find.byKey(const Key('sign-submit')),
        () => payloads.length == 2,
      );
      await settle(tester);

      final b64 = payloads[1]['drawnSignature'] as String?;
      expect(b64, isNotNull);
      final bytes = base64Decode(b64!);
      expect(
        bytes.sublist(0, 8),
        Uint8List.fromList([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
      );
    },
  );

  testWidgets(
    '20. tenant mode: signed inspection shows You signed this on ... and no acknowledge button',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /tenant/accounts/overview': (_) => {
          'data': {
            'balance': 0,
            'credit': 0,
            'depositHeld': 2500000,
            'tenancies': [
              {
                'id': 'ty1',
                'tenantId': 't1',
                'orgName': 'Test Org',
                'unit': {'number': 'A1'},
                'property': {'name': 'Makini Court'},
                'rentAmount': 2500000,
                'depositHeld': 2500000,
                'billingDay': 1,
                'status': 'ACTIVE',
                'startDate': '2026-11-01',
              },
            ],
            'accounts': const <Object?>[],
          },
        },
        'GET /tenant/accounts/t1/tenancies/ty1/inspections': (_) => {
          'data': [_savedInspectionJson(signature: _signatureSummaryJson())],
        },
        'GET /tenant/accounts/t1/tenancies/ty1/lease/pdf': (_) =>
            DropConnection(),
        'GET /tenant/accounts/t1/payment-certificate/pdf': (_) =>
            DropConnection(),
        'GET /tenant/accounts/t1/tenancies/ty1/inspections/MOVE_IN/pdf': (_) =>
            DropConnection(),
      });

      phoneSize(tester);
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(fakeApi(adapter)),
            sessionProvider.overrideWith(() => FakeSession(_tenantSession())),
          ],
          child: MaterialApp(
            theme: hodiTheme(Brightness.light),
            home: const TenantDocumentsScreen(),
          ),
        ),
      );
      await settle(tester);

      expect(find.text('You signed this on 26 Nov 2026'), findsOneWidget);

      await tester.tap(find.text('Move-in inspection'));
      await settle(tester);

      expect(find.text('You signed this on 26 Nov 2026'), findsOneWidget);
      expect(find.byKey(const Key('doc-checked')), findsNothing);
      expect(find.text('I’ve checked this'), findsNothing);
    },
  );
}
