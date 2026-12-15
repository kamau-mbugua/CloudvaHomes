import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/api/api_client.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/dates.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/widgets/common.dart';
import 'package:hodi/features/staff/tenants/lease_status.dart';
import 'package:hodi/features/staff/tenants/tenants_screens.dart';

import 'helpers.dart';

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

Map<String, Object?> _signingJson({
  String id = 'sr1',
  String kind = 'LEASE',
  String status = 'VIEWED',
  String sentAt = '2026-12-01T08:00:00.000Z',
  String? viewedAt = '2026-12-01T09:00:00.000Z',
  String? signedAt,
  String? countersignedAt,
  String? declinedAt,
  String? declineReason,
  String? cancelledAt,
  String expiresAt = '2026-12-15T08:00:00.000Z',
  String? sentByName = 'Grace Manager',
  String? countersignedByName,
  String? sentTo = '+2547•••010',
  String? signedName,
}) => {
  'id': id,
  'kind': kind,
  'status': status,
  'sentAt': sentAt,
  'viewedAt': viewedAt,
  'signedAt': signedAt,
  'countersignedAt': countersignedAt,
  'declinedAt': declinedAt,
  'declineReason': declineReason,
  'cancelledAt': cancelledAt,
  'expiresAt': expiresAt,
  'sentBy': sentByName == null ? null : {'id': 'u1', 'name': sentByName},
  'countersignedBy': countersignedByName == null
      ? null
      : {'id': 'u2', 'name': countersignedByName},
  'sentTo': sentTo,
  'signature': signedName == null ? null : {'typedName': signedName},
};

Map<String, Object?> _offerJson({
  String id = 'ro1',
  String status = 'SIGNING',
  String sentAt = '2026-12-02T10:00:00.000Z',
  String newLeaseEndDate = '2027-12-31',
  int? newRent = 2800000,
  String? effectivePeriod = '2027-01',
  String? talkRequestedAt = '2026-12-03T11:00:00.000Z',
  String? talkNote = 'Can we discuss parking?',
  String? declinedAt,
  String? declineReason,
  String? signingStatus = 'VIEWED',
}) => {
  'id': id,
  'status': status,
  'sentAt': sentAt,
  'newLeaseEndDate': newLeaseEndDate,
  'newRent': newRent,
  'effectivePeriod': effectivePeriod,
  'talkRequestedAt': talkRequestedAt,
  'talkNote': talkNote,
  'declinedAt': declinedAt,
  'declineReason': declineReason,
  'signatureRequest': signingStatus == null
      ? null
      : {'id': 'sr2', 'status': signingStatus},
};

Future<void> _pumpTenantDetail(
  WidgetTester tester,
  HttpClientAdapter adapter, {
  required Set<String> permissions,
  bool openLeaseTab = true,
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

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        sessionProvider.overrideWith(
          () => FakeSession(staffSession(permissions)),
        ),
      ],
      child: const MaterialApp(home: TenantDetailScreen(tenantId: 't1')),
    ),
  );
  await tester.pumpAndSettle();

  if (openLeaseTab && permissions.contains('payments:view')) {
    await tester.tap(find.text('Lease'));
    await tester.pumpAndSettle();
  }
}

void main() {
  test(
    '2. Pure lease status rules: labels, tones, kinds, rent lines, fallbacks',
    () {
      expect(signingStatusLabel('SENT'), 'Sent');
      expect(signingStatusLabel('VIEWED'), 'Opened');
      expect(signingStatusLabel('SIGNED'), 'Waiting for counter-signature');
      expect(signingStatusLabel('COMPLETED'), 'Signed');
      expect(signingStatusLabel('DECLINED'), 'Declined');
      expect(signingStatusLabel('EXPIRED'), 'Expired');
      expect(signingStatusLabel('CANCELLED'), 'Cancelled');
      expect(signingStatusLabel('FUTURE_STATE'), 'FUTURE_STATE');

      expect(signingStatusTone('COMPLETED'), Tone.good);
      expect(signingStatusTone('SIGNED'), Tone.warn);
      expect(signingStatusTone('SENT'), Tone.info);
      expect(signingStatusTone('VIEWED'), Tone.info);
      expect(signingStatusTone('DECLINED'), Tone.bad);
      expect(signingStatusTone('EXPIRED'), Tone.neutral);
      expect(signingStatusTone('CANCELLED'), Tone.neutral);
      expect(signingStatusTone('UNKNOWN'), Tone.neutral);

      expect(offerStatusLabel('SENT'), 'Sent');
      expect(offerStatusLabel('VIEWED'), 'Opened');
      expect(offerStatusLabel('SIGNING'), 'Accepted, signing');
      expect(offerStatusLabel('ACCEPTED'), 'Accepted');
      expect(offerStatusLabel('DECLINED'), 'Declined');
      expect(offerStatusLabel('WITHDRAWN'), 'Withdrawn');
      expect(offerStatusLabel('EXPIRED'), 'Expired');
      expect(offerStatusLabel('FUTURE_OFFER'), 'FUTURE_OFFER');

      expect(offerStatusTone('ACCEPTED'), Tone.good);
      expect(offerStatusTone('SIGNING'), Tone.warn);
      expect(offerStatusTone('SENT'), Tone.info);
      expect(offerStatusTone('VIEWED'), Tone.info);
      expect(offerStatusTone('DECLINED'), Tone.bad);
      expect(offerStatusTone('WITHDRAWN'), Tone.neutral);
      expect(offerStatusTone('EXPIRED'), Tone.neutral);
      expect(offerStatusTone('UNKNOWN'), Tone.neutral);

      expect(signingKindLabel('RENEWAL'), 'Renewal');
      expect(signingKindLabel('LEASE'), 'Lease');
      expect(signingKindLabel('OTHER'), 'Lease');

      expect(
        offerRentLine(2800000, '2027-01'),
        'Rent KES 28,000.00 from Jan 2027',
      );
      expect(offerRentLine(null, '2027-01'), 'Rent unchanged');
      expect(offerRentLine(2800000, null), 'Rent unchanged');
      expect(offerRentLine(2800000, '  '), 'Rent unchanged');

      expect(isOpenSigning('SENT'), isTrue);
      expect(isOpenSigning('VIEWED'), isTrue);
      expect(isOpenSigning('SIGNED'), isFalse);
      expect(isOpenSigning('COMPLETED'), isFalse);
    },
  );

  testWidgets(
    '12. Lease tab shows Lease card with every request and offer line, and pull-to-refresh reloads both lists',
    (tester) async {
      final req = _signingJson(
        id: 'sr-full',
        kind: 'RENEWAL',
        status: 'VIEWED',
        sentAt: '2026-12-01T08:00:00.000Z',
        viewedAt: '2026-12-01T09:00:00.000Z',
        signedAt: '2026-12-02T09:00:00.000Z',
        signedName: 'Amina Wanjiku',
        countersignedAt: '2026-12-03T09:00:00.000Z',
        countersignedByName: 'Peter Owner',
        declinedAt: '2026-12-04T09:00:00.000Z',
        declineReason: 'Wrong rent',
        expiresAt: '2026-12-15T08:00:00.000Z',
      );
      final offer = _offerJson(
        declinedAt: '2026-12-05T10:00:00.000Z',
        declineReason: 'Moving out',
      );

      final adapter = FakeAdapter({
        'GET /tenants/t1': (_) => {'data': tenantJson()},
        'GET /tenants/t1/statement': (_) => {
          'data': {'entries': <Object?>[], 'balance': 0},
        },
        'GET /tenancies/ty1/signature-requests': (_) => {
          'data': [req],
        },
        'GET /tenancies/ty1/renewal-offers': (_) => {
          'data': [offer],
        },
      });

      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {'tenants:view', 'payments:view', 'tenancies:view'},
      );

      expect(find.text('Lease, Unit A1, Test Court'), findsOneWidget);
      expect(
        find.text(
          'Renewal · Sent ${formatTimestamp('2026-12-01T08:00:00.000Z')}',
        ),
        findsOneWidget,
      );
      expect(find.text('Opened'), findsOneWidget);
      expect(find.text('Sent by Grace Manager to +2547•••010'), findsOneWidget);
      expect(
        find.text('Expires ${formatTimestamp('2026-12-15T08:00:00.000Z')}'),
        findsOneWidget,
      );
      expect(
        find.text('Opened ${formatTimestamp('2026-12-01T09:00:00.000Z')}'),
        findsOneWidget,
      );
      expect(
        find.text(
          'Signed by Amina Wanjiku on ${formatTimestamp('2026-12-02T09:00:00.000Z')}',
        ),
        findsOneWidget,
      );
      expect(
        find.text(
          'Counter-signed by Peter Owner on ${formatTimestamp('2026-12-03T09:00:00.000Z')}',
        ),
        findsOneWidget,
      );
      expect(
        find.text(
          'Declined ${formatTimestamp('2026-12-04T09:00:00.000Z')} — "Wrong rent"',
        ),
        findsOneWidget,
      );

      await tester.scrollUntilVisible(
        find.text('Signing: Opened'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        find.text(
          'Renewal offer · Sent ${formatTimestamp('2026-12-02T10:00:00.000Z')}',
        ),
        findsOneWidget,
      );
      expect(find.text('Accepted, signing'), findsOneWidget);
      expect(
        find.text('New end 31 Dec 2027 · Rent KES 28,000.00 from Jan 2027'),
        findsOneWidget,
      );
      expect(
        find.text(
          'Talk requested ${formatTimestamp('2026-12-03T11:00:00.000Z')} — "Can we discuss parking?"',
        ),
        findsOneWidget,
      );
      expect(find.text('Signing: Opened'), findsOneWidget);
      expect(
        find.text(
          'Declined ${formatTimestamp('2026-12-05T10:00:00.000Z')} — "Moving out"',
        ),
        findsOneWidget,
      );

      // Plan review change 2: pull-to-refresh reloads both lists.
      expect(
        adapter.sent('GET', '/tenancies/ty1/signature-requests'),
        hasLength(1),
      );
      expect(
        adapter.sent('GET', '/tenancies/ty1/renewal-offers'),
        hasLength(1),
      );

      await tester.drag(find.byType(ListView).first, const Offset(0, 600));
      await tester.pumpAndSettle();
      await tester.fling(
        find.byType(ListView).first,
        const Offset(0, 400),
        1000,
      );
      await tester.pumpAndSettle();

      expect(
        adapter.sent('GET', '/tenancies/ty1/signature-requests'),
        hasLength(2),
      );
      expect(
        adapter.sent('GET', '/tenancies/ty1/renewal-offers'),
        hasLength(2),
      );
    },
  );

  testWidgets(
    '13. Without tenancies:view, no Lease card and neither list is requested',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /tenants/t1': (_) => {'data': tenantJson()},
      });

      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {'tenants:view'},
        openLeaseTab: false,
      );

      expect(find.text('Lease, Unit A1, Test Court'), findsNothing);
      expect(adapter.sent('GET', '/tenancies/ty1/signature-requests'), isEmpty);
      expect(adapter.sent('GET', '/tenancies/ty1/renewal-offers'), isEmpty);
    },
  );

  testWidgets(
    '14 & 17. Resend SMS and Counter-sign note gating on status and tenancies:update',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /tenants/t1': (_) => {'data': tenantJson()},
        'GET /tenancies/ty1/signature-requests': (_) => {
          'data': [
            _signingJson(id: 'sr-sent', status: 'SENT', viewedAt: null),
            _signingJson(id: 'sr-viewed', status: 'VIEWED'),
            _signingJson(
              id: 'sr-signed',
              status: 'SIGNED',
              signedAt: '2026-12-02T09:00:00.000Z',
              signedName: 'Amina Wanjiku',
            ),
          ],
        },
        'GET /tenancies/ty1/renewal-offers': (_) => {'data': <Object?>[]},
      });

      // With tenancies:update -> Resend SMS on SENT & VIEWED only; counter-sign note on SIGNED.
      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {
          'tenants:view',
          'tenancies:view',
          'tenancies:update',
        },
        openLeaseTab: false,
      );

      expect(find.byKey(const Key('resend-signing-sr-sent')), findsOneWidget);
      expect(find.byKey(const Key('resend-signing-sr-viewed')), findsOneWidget);
      expect(find.byKey(const Key('resend-signing-sr-signed')), findsNothing);
      await tester.scrollUntilVisible(
        find.text('Counter-sign this lease on the web.'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Counter-sign this lease on the web.'), findsOneWidget);

      // Without tenancies:update -> neither Resend SMS nor counter-sign note.
      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {'tenants:view', 'tenancies:view'},
        openLeaseTab: false,
      );
      expect(find.text('Resend SMS'), findsNothing);
      expect(find.text('Counter-sign this lease on the web.'), findsNothing);
    },
  );

  testWidgets(
    '15. Resend sends POST /resend, shows Resending… while held, handles smsSent true and false, reloads card',
    (tester) async {
      var smsSentReply = true;
      final adapter = _HoldableAdapter((req) {
        final path = _HoldableAdapter._path(req);
        if (path == '/tenants/t1') return {'data': tenantJson()};
        if (path == '/tenancies/ty1/signature-requests') {
          return {
            'data': [_signingJson(id: 'sr1', status: 'SENT', viewedAt: null)],
          };
        }
        if (path == '/tenancies/ty1/renewal-offers') {
          return {'data': <Object?>[]};
        }
        if (path == '/tenancies/ty1/signature-requests/sr1/resend') {
          return {
            'data': {'id': 'sr1', 'smsSent': smsSentReply},
          };
        }
        return Reply(404, {
          'error': {'code': 'NOT_FOUND', 'message': 'Not found'},
        });
      });

      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {
          'tenants:view',
          'tenancies:view',
          'tenancies:update',
        },
        openLeaseTab: false,
      );

      final hold = adapter.hold(
        'POST /tenancies/ty1/signature-requests/sr1/resend',
      );
      final btn = find.byKey(const Key('resend-signing-sr1'));
      await tester.scrollUntilVisible(
        btn,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(btn);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      expect(find.text('Resending…'), findsOneWidget);
      expect(tester.widget<OutlinedButton>(btn).onPressed, isNull);

      hold.complete();
      await tester.pumpAndSettle();

      expect(find.text('Signing link resent by SMS.'), findsOneWidget);
      expect(
        adapter.sent('GET', '/tenancies/ty1/signature-requests'),
        hasLength(2),
      );

      // smsSent: false -> failure wording + reload.
      smsSentReply = false;
      await tester.tap(btn);
      await tester.pumpAndSettle();
      expect(find.text('Could not send SMS. Try again later.'), findsOneWidget);
      expect(
        adapter.sent('GET', '/tenancies/ty1/signature-requests'),
        hasLength(3),
      );
    },
  );

  testWidgets(
    '16. Resend refused with 429 shows server message and reloads card',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /tenants/t1': (_) => {'data': tenantJson()},
        'GET /tenancies/ty1/signature-requests': (_) => {
          'data': [_signingJson(id: 'sr1', status: 'SENT', viewedAt: null)],
        },
        'GET /tenancies/ty1/renewal-offers': (_) => {'data': <Object?>[]},
        'POST /tenancies/ty1/signature-requests/sr1/resend': (_) => Reply(429, {
          'error': {
            'code': 'RATE_LIMITED',
            'message': 'Too many resends. Try again in an hour.',
          },
        }),
      });

      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {
          'tenants:view',
          'tenancies:view',
          'tenancies:update',
        },
        openLeaseTab: false,
      );

      final btn = find.byKey(const Key('resend-signing-sr1'));
      await tester.scrollUntilVisible(
        btn,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(btn);
      await tester.pumpAndSettle();

      expect(
        find.text('Too many resends. Try again in an hour.'),
        findsOneWidget,
      );
      expect(
        adapter.sent('GET', '/tenancies/ty1/signature-requests'),
        hasLength(2),
      );
    },
  );

  testWidgets(
    '18. Empty lists show both empty lines; failed load shows message and Retry reloads',
    (tester) async {
      var fail = true;
      final adapter = FakeAdapter({
        'GET /tenants/t1': (_) => {'data': tenantJson()},
        'GET /tenancies/ty1/signature-requests': (_) {
          if (fail) {
            return Reply(500, {
              'error': {'code': 'SERVER', 'message': 'Could not load leases.'},
            });
          }
          return {'data': <Object?>[]};
        },
        'GET /tenancies/ty1/renewal-offers': (_) => {'data': <Object?>[]},
      });

      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {'tenants:view', 'tenancies:view'},
        openLeaseTab: false,
      );

      await tester.scrollUntilVisible(
        find.text('Retry'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Could not load leases.'), findsOneWidget);

      fail = false;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();

      expect(
        find.text('No signing requests sent for this tenancy yet.'),
        findsOneWidget,
      );
      expect(
        find.text('No renewal offers sent for this tenancy yet.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'A closed request hides Expires and names Staff when the sender has no name; a finished offer hides its signing line',
    (tester) async {
      final adapter = FakeAdapter({
        'GET /tenants/t1': (_) => {'data': tenantJson()},
        'GET /tenancies/ty1/signature-requests': (_) => {
          'data': [
            _signingJson(
              status: 'COMPLETED',
              sentByName: '',
              signedAt: '2026-12-02T09:00:00.000Z',
              signedName: 'Tom Tenant',
            ),
          ],
        },
        'GET /tenancies/ty1/renewal-offers': (_) => {
          'data': [
            _offerJson(
              status: 'ACCEPTED',
              talkRequestedAt: null,
              signingStatus: 'COMPLETED',
            ),
          ],
        },
      });

      await _pumpTenantDetail(
        tester,
        adapter,
        permissions: const {'tenants:view', 'tenancies:view'},
        openLeaseTab: false,
      );
      await tester.scrollUntilVisible(
        find.textContaining('New end'),
        200,
        scrollable: find.byType(Scrollable).first,
      );

      expect(find.text('Sent by Staff to +2547•••010'), findsOneWidget);
      expect(find.textContaining('Expires'), findsNothing);
      expect(find.textContaining('Signing:'), findsNothing);
    },
  );
}
