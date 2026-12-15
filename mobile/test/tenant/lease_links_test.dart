import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/core/web_pages.dart';
import 'package:hodi/features/tenant/home_scope.dart';
import 'package:hodi/features/tenant/tenant_api.dart' show homeScopeProvider;
import 'package:hodi/features/tenant/tenant_dashboard_screen.dart';

import '../helpers/app_harness.dart';
import '../helpers/fake_http.dart';
import 'home_switcher_test.dart' show tenancy;
import 'tenant_dashboard_test.dart' show account;

Map<String, Object?> _sessionJson(List<({String id, String org})> accounts) {
  final s = sessionJson(staff: false, tenant: true);
  s['tenantOf'] = [
    for (final a in accounts)
      {
        'tenantId': a.id,
        'name': 'Tom T',
        'organization': {'id': 'org-${a.id}', 'name': a.org},
      },
  ];
  return s;
}

Map<String, Object?> _overview({
  required List<Map<String, Object?>> tenancies,
  required List<Map<String, Object?>> accounts,
}) => {
  'data': {
    'balance': 1600000,
    'credit': 0,
    'depositHeld': 500000,
    'homes': tenancies.length,
    'tenancies': tenancies,
    'openInvoices': <Object?>[],
    'accounts': accounts,
  },
};

Map<String, Object?> _offerJson({
  String id = 'off1',
  String tenancyId = 'ty1',
  String unitNumber = 'G1',
  String propertyName = 'Ivory Breeze',
  String currentLeaseEndDate = '2026-12-31',
  String newLeaseEndDate = '2027-12-31',
  String offerUrl = 'https://app.kodihq.co.ke/o/off-tok-1',
}) => {
  'id': id,
  'tenancyId': tenancyId,
  'status': 'SENT',
  'unitNumber': unitNumber,
  'propertyName': propertyName,
  'currentLeaseEndDate': currentLeaseEndDate,
  'newLeaseEndDate': newLeaseEndDate,
  'offerUrl': offerUrl,
};

Map<String, Object?> _signingJson({
  String id = 'sig1',
  String tenancyId = 'ty1',
  String kind = 'LEASE',
  String? title,
  String unitNumber = 'G1',
  String propertyName = 'Ivory Breeze',
  String expiresAt = '2026-12-20T10:00:00.000Z',
  String signUrl = 'https://app.kodihq.co.ke/l/sig-tok-1',
}) => {
  'id': id,
  'tenancyId': tenancyId,
  'kind': kind,
  'title': title,
  'unitNumber': unitNumber,
  'propertyName': propertyName,
  'expiresAt': expiresAt,
  'signUrl': signUrl,
};

Future<void> _pumpDashboard(
  WidgetTester tester, {
  required FakeAdapter adapter,
  required List<({String id, String org})> accounts,
  Future<bool> Function(Uri)? opener,
  HomeScope? initialScope,
}) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pumpAndSettle();

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(fakeClient(adapter)),
        sessionProvider.overrideWith(
          () => FixedSession(Session.fromJson(_sessionJson(accounts))),
        ),
        if (opener != null) openWebPageProvider.overrideWithValue(opener),
        if (initialScope != null)
          homeScopeProvider.overrideWithValue(initialScope),
      ],
      child: MaterialApp(
        theme: hodiTheme(Brightness.light),
        home: const Scaffold(body: TenantDashboardScreen()),
      ),
    ),
  );
  await settle(tester);
}

void main() {
  testWidgets(
    '5 & 6. Offer and signing cards show with exact wording, offer first above hero, and buttons open exact URLs',
    (tester) async {
      final opened = <Uri>[];
      final adapter = FakeAdapter(
        (c) => switch (c.path) {
          '/tenant/accounts/overview' => (
            200,
            _overview(
              tenancies: [tenancy('ty1', 't1', 'G1', 'Ivory Breeze')],
              accounts: [account('t1', 'Ivory Breeze', 1600000)],
            ),
          ),
          '/tenant/accounts/t1/renewal-offers' => (
            200,
            {
              'data': [_offerJson()],
            },
          ),
          '/tenant/accounts/t1/signature-requests' => (
            200,
            {
              'data': [_signingJson()],
            },
          ),
          '/tenant/accounts/overview/monthly' => (200, {'data': []}),
          '/tenant/accounts/overview/activity' => (200, {'data': []}),
          _ when c.path.endsWith('/requests') => (
            200,
            {
              'data': [],
              'meta': {'page': 1, 'totalPages': 1},
            },
          ),
          _ => (404, errorBody('NOT_FOUND', 'no')),
        },
      );

      await _pumpDashboard(
        tester,
        adapter: adapter,
        accounts: const [(id: 't1', org: 'Ivory Breeze')],
        opener: (uri) async {
          opened.add(uri);
          return true;
        },
      );

      expect(find.text('Your lease renewal offer'), findsOneWidget);
      expect(
        find.text(
          'Unit G1 · Ivory Breeze · Renew to 31 Dec 2027 · Reply by 31 Dec 2026',
        ),
        findsOneWidget,
      );
      expect(find.text('You have a lease to sign'), findsOneWidget);
      expect(
        find.text('Unit G1 · Ivory Breeze · Sign by 20 Dec 2026'),
        findsOneWidget,
      );

      // Offer is above signing, and both are above the hero.
      final offerY = tester
          .getTopLeft(find.text('Your lease renewal offer'))
          .dy;
      final signY = tester.getTopLeft(find.text('You have a lease to sign')).dy;
      final heroY = tester.getTopLeft(find.textContaining('KES 16,000')).dy;
      expect(offerY, lessThan(signY));
      expect(signY, lessThan(heroY));

      await tester.tap(find.text('Review offer'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Review & sign'));
      await tester.pumpAndSettle();
      expect(opened, [
        Uri.parse('https://app.kodihq.co.ke/o/off-tok-1'),
        Uri.parse('https://app.kodihq.co.ke/l/sig-tok-1'),
      ]);
    },
  );

  testWidgets('7 & 8. Addendum title / fallback and Nairobi day for Sign by', (
    tester,
  ) async {
    final adapter = FakeAdapter(
      (c) => switch (c.path) {
        '/tenant/accounts/overview' => (
          200,
          _overview(
            tenancies: [tenancy('ty1', 't1', 'G1', 'Ivory Breeze')],
            accounts: [account('t1', 'Ivory Breeze', 0)],
          ),
        ),
        '/tenant/accounts/t1/renewal-offers' => (200, {'data': []}),
        '/tenant/accounts/t1/signature-requests' => (
          200,
          {
            'data': [
              _signingJson(
                id: 'sig-add-1',
                kind: 'ADDENDUM',
                title: 'Parking Bay C4',
                expiresAt: '2026-12-20T22:30:00.000Z',
              ),
              _signingJson(
                id: 'sig-add-2',
                kind: 'ADDENDUM',
                title: null,
                expiresAt: '2026-12-20T22:30:00.000Z',
              ),
            ],
          },
        ),
        '/tenant/accounts/overview/monthly' => (200, {'data': []}),
        '/tenant/accounts/overview/activity' => (200, {'data': []}),
        _ when c.path.endsWith('/requests') => (
          200,
          {
            'data': [],
            'meta': {'page': 1, 'totalPages': 1},
          },
        ),
        _ => (404, errorBody('NOT_FOUND', 'no')),
      },
    );

    await _pumpDashboard(
      tester,
      adapter: adapter,
      accounts: const [(id: 't1', org: 'Ivory Breeze')],
    );

    expect(
      find.text('You have a lease addendum to sign: Parking Bay C4'),
      findsOneWidget,
    );
    expect(
      find.text('You have a lease addendum to sign: Lease Addendum'),
      findsOneWidget,
    );
    // 2026-12-20T22:30:00.000Z is 21 Dec 2026 in Nairobi (UTC+3).
    expect(
      find.text('Unit G1 · Ivory Breeze · Sign by 21 Dec 2026'),
      findsNWidgets(2),
    );
  });

  testWidgets(
    '9a. Two homes on one account with OneHome on second: only second home shows, account asked once per list',
    (tester) async {
      final adapter = FakeAdapter(
        (c) => switch (c.path) {
          '/tenant/accounts/overview' => (
            200,
            _overview(
              tenancies: [
                tenancy('ty1', 't1', 'G1', 'Ivory Breeze'),
                tenancy('ty2', 't1', 'G2', 'Ivory Breeze'),
              ],
              accounts: [account('t1', 'Ivory Breeze', 0)],
            ),
          ),
          '/tenant/accounts/t1/renewal-offers' => (
            200,
            {
              'data': [
                _offerJson(id: 'off1', tenancyId: 'ty1', unitNumber: 'G1'),
                _offerJson(id: 'off2', tenancyId: 'ty2', unitNumber: 'G2'),
              ],
            },
          ),
          '/tenant/accounts/t1/signature-requests' => (
            200,
            {
              'data': [
                _signingJson(id: 'sig1', tenancyId: 'ty1', unitNumber: 'G1'),
                _signingJson(id: 'sig2', tenancyId: 'ty2', unitNumber: 'G2'),
              ],
            },
          ),
          '/tenant/accounts/overview/monthly' => (200, {'data': []}),
          '/tenant/accounts/overview/activity' => (200, {'data': []}),
          _ when c.path.endsWith('/requests') => (
            200,
            {
              'data': [],
              'meta': {'page': 1, 'totalPages': 1},
            },
          ),
          _ => (404, errorBody('NOT_FOUND', 'no')),
        },
      );

      await _pumpDashboard(
        tester,
        adapter: adapter,
        accounts: const [(id: 't1', org: 'Ivory Breeze')],
        initialScope: const OneHome('t1', 'ty2'),
      );

      expect(find.textContaining('Unit G2 · Ivory Breeze'), findsNWidgets(2));
      expect(find.textContaining('Unit G1 · Ivory Breeze'), findsNothing);
      expect(
        adapter.calls.where(
          (c) => c.path == '/tenant/accounts/t1/renewal-offers',
        ),
        hasLength(1),
      );
      expect(
        adapter.calls.where(
          (c) => c.path == '/tenant/accounts/t1/signature-requests',
        ),
        hasLength(1),
      );
    },
  );

  testWidgets(
    '9b. Two homes on two accounts with AllHomes: both accounts show, each asked once per list',
    (tester) async {
      final adapter = FakeAdapter(
        (c) => switch (c.path) {
          '/tenant/accounts/overview' => (
            200,
            _overview(
              tenancies: [
                tenancy('ty1', 't1', 'G1', 'Ivory Breeze'),
                tenancy('ty2', 't2', 'S2', 'Ruaka Estates'),
              ],
              accounts: [
                account('t1', 'Ivory Breeze', 0),
                account('t2', 'Ruaka Estates', 0),
              ],
            ),
          ),
          '/tenant/accounts/t1/renewal-offers' => (
            200,
            {
              'data': [
                _offerJson(
                  id: 'off1',
                  tenancyId: 'ty1',
                  unitNumber: 'G1',
                  propertyName: 'Ivory Breeze',
                ),
              ],
            },
          ),
          '/tenant/accounts/t1/signature-requests' => (200, {'data': []}),
          '/tenant/accounts/t2/renewal-offers' => (200, {'data': []}),
          '/tenant/accounts/t2/signature-requests' => (
            200,
            {
              'data': [
                _signingJson(
                  id: 'sig2',
                  tenancyId: 'ty2',
                  unitNumber: 'S2',
                  propertyName: 'Ruaka Estates',
                ),
              ],
            },
          ),
          '/tenant/accounts/overview/monthly' => (200, {'data': []}),
          '/tenant/accounts/overview/activity' => (200, {'data': []}),
          _ when c.path.endsWith('/requests') => (
            200,
            {
              'data': [],
              'meta': {'page': 1, 'totalPages': 1},
            },
          ),
          _ => (404, errorBody('NOT_FOUND', 'no')),
        },
      );

      await _pumpDashboard(
        tester,
        adapter: adapter,
        accounts: const [
          (id: 't1', org: 'Ivory Breeze'),
          (id: 't2', org: 'Ruaka Estates'),
        ],
      );

      expect(find.textContaining('Unit G1 · Ivory Breeze'), findsOneWidget);
      expect(find.textContaining('Unit S2 · Ruaka Estates'), findsOneWidget);
      for (final p in const [
        '/tenant/accounts/t1/renewal-offers',
        '/tenant/accounts/t1/signature-requests',
        '/tenant/accounts/t2/renewal-offers',
        '/tenant/accounts/t2/signature-requests',
      ]) {
        expect(
          adapter.calls.where((c) => c.path == p),
          hasLength(1),
          reason: p,
        );
      }
    },
  );

  testWidgets(
    '10. When one account fails with 500, the other account cards still show with no error',
    (tester) async {
      final adapter = FakeAdapter(
        (c) => switch (c.path) {
          '/tenant/accounts/overview' => (
            200,
            _overview(
              tenancies: [
                tenancy('ty1', 't1', 'G1', 'Ivory Breeze'),
                tenancy('ty2', 't2', 'S2', 'Ruaka Estates'),
              ],
              accounts: [
                account('t1', 'Ivory Breeze', 0),
                account('t2', 'Ruaka Estates', 0),
              ],
            ),
          ),
          '/tenant/accounts/t1/renewal-offers' => (
            500,
            errorBody('SERVER_ERROR', 'Boom'),
          ),
          '/tenant/accounts/t1/signature-requests' => (
            500,
            errorBody('SERVER_ERROR', 'Boom'),
          ),
          '/tenant/accounts/t2/renewal-offers' => (200, {'data': []}),
          '/tenant/accounts/t2/signature-requests' => (
            200,
            {
              'data': [
                _signingJson(
                  id: 'sig2',
                  tenancyId: 'ty2',
                  unitNumber: 'S2',
                  propertyName: 'Ruaka Estates',
                ),
              ],
            },
          ),
          '/tenant/accounts/overview/monthly' => (200, {'data': []}),
          '/tenant/accounts/overview/activity' => (200, {'data': []}),
          _ when c.path.endsWith('/requests') => (
            200,
            {
              'data': [],
              'meta': {'page': 1, 'totalPages': 1},
            },
          ),
          _ => (404, errorBody('NOT_FOUND', 'no')),
        },
      );

      await _pumpDashboard(
        tester,
        adapter: adapter,
        accounts: const [
          (id: 't1', org: 'Ivory Breeze'),
          (id: 't2', org: 'Ruaka Estates'),
        ],
      );

      expect(find.text('You have a lease to sign'), findsOneWidget);
      expect(find.textContaining('Unit S2 · Ruaka Estates'), findsOneWidget);
      expect(find.text('Boom'), findsNothing);
    },
  );

  testWidgets('11. Pull-to-refresh asks for both lists exactly once more', (
    tester,
  ) async {
    final adapter = FakeAdapter(
      (c) => switch (c.path) {
        '/tenant/accounts/overview' => (
          200,
          _overview(
            tenancies: [tenancy('ty1', 't1', 'G1', 'Ivory Breeze')],
            accounts: [account('t1', 'Ivory Breeze', 0)],
          ),
        ),
        '/tenant/accounts/t1/renewal-offers' => (
          200,
          {
            'data': [_offerJson()],
          },
        ),
        '/tenant/accounts/t1/signature-requests' => (
          200,
          {
            'data': [_signingJson()],
          },
        ),
        '/tenant/accounts/overview/monthly' => (200, {'data': []}),
        '/tenant/accounts/overview/activity' => (200, {'data': []}),
        _ when c.path.endsWith('/requests') => (
          200,
          {
            'data': [],
            'meta': {'page': 1, 'totalPages': 1},
          },
        ),
        _ => (404, errorBody('NOT_FOUND', 'no')),
      },
    );

    await _pumpDashboard(
      tester,
      adapter: adapter,
      accounts: const [(id: 't1', org: 'Ivory Breeze')],
    );

    expect(
      adapter.calls.where(
        (c) => c.path == '/tenant/accounts/t1/renewal-offers',
      ),
      hasLength(1),
    );
    expect(
      adapter.calls.where(
        (c) => c.path == '/tenant/accounts/t1/signature-requests',
      ),
      hasLength(1),
    );

    await tester.fling(find.byType(ListView).first, const Offset(0, 400), 1000);
    await tester.pumpAndSettle();

    // Plan review change 3: exact count — each list asked once more (total 2).
    expect(
      adapter.calls.where(
        (c) => c.path == '/tenant/accounts/t1/renewal-offers',
      ),
      hasLength(2),
    );
    expect(
      adapter.calls.where(
        (c) => c.path == '/tenant/accounts/t1/signature-requests',
      ),
      hasLength(2),
    );
  });

  testWidgets(
    'Only active homes in scope are asked, each account once; broken items are dropped; a card that fails to open says so',
    (tester) async {
      FakeAdapter build() => FakeAdapter(
        (c) => switch (c.path) {
          '/tenant/accounts/overview' => (
            200,
            _overview(
              tenancies: [
                tenancy('ty1', 't1', 'G1', 'Ivory Breeze'),
                tenancy('ty1b', 't1', 'G2', 'Ivory Breeze'),
                tenancy('ty2', 't2', 'S2', 'Ruaka Estates'),
                {
                  ...tenancy('ty3', 't3', 'P3', 'Pine Court'),
                  'status': 'ENDED',
                },
              ],
              accounts: [
                account('t1', 'Ivory Breeze', 0),
                account('t2', 'Ruaka Estates', 0),
                account('t3', 'Pine Court', 0),
              ],
            ),
          ),
          '/tenant/accounts/t1/renewal-offers' => (
            200,
            {
              'data': [_offerJson(id: '')],
            },
          ),
          '/tenant/accounts/t1/signature-requests' => (
            200,
            {
              'data': [_signingJson(signUrl: '')],
            },
          ),
          '/tenant/accounts/t2/renewal-offers' => (
            200,
            {
              'data': [
                _offerJson(
                  id: 'off2',
                  tenancyId: 'ty2',
                  unitNumber: 'S2',
                  propertyName: 'Ruaka Estates',
                ),
              ],
            },
          ),
          '/tenant/accounts/t2/signature-requests' => (200, {'data': []}),
          '/tenant/accounts/t3/renewal-offers' => (200, {'data': []}),
          '/tenant/accounts/t3/signature-requests' => (200, {'data': []}),
          '/tenant/accounts/overview/monthly' => (200, {'data': []}),
          '/tenant/accounts/overview/activity' => (200, {'data': []}),
          _ when c.path.endsWith('/requests') => (
            200,
            {
              'data': [],
              'meta': {'page': 1, 'totalPages': 1},
            },
          ),
          _ => (404, errorBody('NOT_FOUND', 'no')),
        },
      );
      int asked(FakeAdapter a, String account, String list) => a.calls
          .where((c) => c.path == '/tenant/accounts/$account/$list')
          .length;
      const accounts = [
        (id: 't1', org: 'Ivory Breeze'),
        (id: 't2', org: 'Ruaka Estates'),
        (id: 't3', org: 'Pine Court'),
      ];

      final all = build();
      await _pumpDashboard(
        tester,
        adapter: all,
        accounts: accounts,
        opener: (_) async => false,
      );
      for (final list in const ['renewal-offers', 'signature-requests']) {
        expect(asked(all, 't1', list), 1, reason: 't1 $list');
        expect(asked(all, 't2', list), 1, reason: 't2 $list');
        expect(asked(all, 't3', list), 0, reason: 't3 $list');
      }
      expect(find.text('You have a lease to sign'), findsNothing);
      expect(find.text('Your lease renewal offer'), findsOneWidget);
      expect(find.textContaining('Unit S2 · Ruaka Estates'), findsOneWidget);

      await tester.tap(find.text('Review offer'));
      await tester.pumpAndSettle();
      expect(find.text('Couldn’t open the page. Try again.'), findsOneWidget);

      final one = build();
      await _pumpDashboard(
        tester,
        adapter: one,
        accounts: accounts,
        initialScope: const OneHome('t2', 'ty2'),
      );
      expect(asked(one, 't1', 'renewal-offers'), 0);
      expect(asked(one, 't1', 'signature-requests'), 0);
      expect(asked(one, 't2', 'renewal-offers'), 1);
      expect(find.text('Your lease renewal offer'), findsOneWidget);
    },
  );
}
