import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_error.dart';
import '../../core/auth/session.dart';
import '../../core/auth/session_controller.dart';
import '../../core/config.dart';
import '../../core/money.dart';
import '../../core/offline/cached_data.dart';
import '../../core/providers.dart';
import '../../core/widgets/stk_sheet.dart';
import 'staff_models.dart';
import 'inspections.dart';
import 'tenants/lease_status.dart' show StaffRenewalOffer, StaffSigningRequest;

/// Every staff-mode call, with the exact paths the web app uses. Unpaged endpoints never
/// get `pageSize` (the server answers 422).
class StaffApi {
  StaffApi(this._api);
  final ApiClient _api;

  static const pageSize = 20;

  Json _data(Json body) => body['data'] as Json;
  List<Json> _rows(Json body) => [
    for (final r in (body['data'] as List? ?? const []))
      if (r is Json) r,
  ];

  // ── today (caretaker operational tasks)
  Future<Json> todayJson({String? propertyId}) async => _data(
    await _api.get('/reports/today', query: {'propertyId': ?propertyId}),
  );

  Future<TodayList> today({String? propertyId}) async =>
      TodayList.fromJson(await todayJson(propertyId: propertyId));

  // ── dashboard
  Future<Dashboard> dashboard({String? propertyId}) async {
    try {
      final res = await _api.get(
        '/reports/dashboard',
        query: {'propertyId': ?propertyId},
      );
      return Dashboard.fromJson(_data(res));
    } on ApiError catch (e) {
      // Fallback if the server hasn't deployed ?propertyId= on /reports/dashboard yet.
      if (propertyId != null && e.status == 422) {
        final period = nairobiPeriod();
        final results = await Future.wait([
          reportPl(period, propertyId: propertyId),
          reportArrears(propertyId: propertyId),
          reportOccupancy(propertyId: propertyId),
        ]);
        final pnl = results[0];
        final arr = results[1];
        final occ = results[2];
        final pnlTotals = pnl['totals'] as Json? ?? const {};
        final invObj = pnlTotals['invoiced'];
        final inv = invObj is Map
            ? centsFrom(invObj['total'])
            : centsFrom(invObj);
        final col = centsFrom(pnlTotals['collected']);
        final expObj = pnlTotals['expenses'];
        final exp = expObj is Map
            ? centsFrom(expObj['total'])
            : centsFrom(expObj);
        final net = centsFrom(pnlTotals['net']);
        final arrTotals = arr['totals'] as Json? ?? const {};
        final arrearsOverdue =
            centsFrom(arrTotals['total']) - centsFrom(arrTotals['current']);
        final occTotals = occ['totals'] as Json? ?? const {};
        final arrRows = (arr['rows'] as List? ?? const []).whereType<Json>();
        return Dashboard(
          period: period,
          propertyId: propertyId,
          asOf: arr['asOf'] as String?,
          invoiced: inv,
          collected: col,
          collectionRate: inv > 0 ? (col / inv).clamp(0.0, 1.0) : null,
          expenses: exp,
          net: net,
          arrears: arrearsOverdue > 0 ? arrearsOverdue : 0,
          units: (occTotals['units'] as num?)?.toInt() ?? 0,
          occupied: (occTotals['occupied'] as num?)?.toInt() ?? 0,
          notice: (occTotals['notice'] as num?)?.toInt() ?? 0,
          vacant: (occTotals['vacant'] as num?)?.toInt() ?? 0,
          unavailable: (occTotals['unavailable'] as num?)?.toInt() ?? 0,
          occupancyRate: (occTotals['rate'] as num?)?.toDouble(),
          unmatchedMpesa: null,
          topOverdue: [
            for (final r in arrRows.take(5))
              if ((centsFrom(r['total']) - centsFrom(r['current'])) > 0)
                (
                  tenant: TenantRef.fromJson(r['tenant'] as Json),
                  overdue: centsFrom(r['total']) - centsFrom(r['current']),
                  oldestDueDate: r['oldestDueDate'] as String?,
                ),
          ],
        );
      }
      rethrow;
    }
  }

  // ── properties (for pickers; paged, 100 is the most per page)
  Future<List<Json>> propertyRows() async => _rows(
    await _api.get('/properties', query: {'status': 'ACTIVE', 'pageSize': 100}),
  );

  Future<List<PropertyOption>> properties() async => [
    for (final r in await propertyRows()) PropertyOption.fromJson(r),
  ];

  // ── units
  Future<({List<Json> rows, bool hasMore})> unitPageRaw({
    required int page,
    String? q,
    String? propertyId,
    String? occupancy,
  }) async {
    final body = await _api.get(
      '/units',
      query: {
        'page': page,
        'pageSize': pageSize,
        'q': q,
        'propertyId': propertyId,
        'occupancy': occupancy,
      },
    );
    final meta = body['meta'] as Map<String, dynamic>? ?? const {};
    final p = (meta['page'] as num?)?.toInt() ?? 0;
    final pages = (meta['pages'] as num?)?.toInt() ?? 0;
    return (rows: _rows(body), hasMore: p < pages);
  }

  Future<Page<UnitRow>> units({
    required int page,
    String? q,
    String? propertyId,
    String? occupancy,
  }) async => Page.from(
    await _api.get(
      '/units',
      query: {
        'page': page,
        'pageSize': pageSize,
        'q': q,
        'propertyId': propertyId,
        'occupancy': occupancy,
      },
    ),
    UnitRow.fromJson,
  );

  Future<Json> unitJson(String id) async => _data(await _api.get('/units/$id'));

  Future<UnitRow> unit(String id) async => UnitRow.fromJson(await unitJson(id));

  Future<Tenancy> tenancy(String id) async =>
      Tenancy.fromJson(_data(await _api.get('/tenancies/$id')));

  // ── tenants
  Future<Page<Tenant>> tenants({required int page, String? q}) async =>
      Page.from(
        await _api.get(
          '/tenants',
          query: {'page': page, 'pageSize': pageSize, 'q': q},
        ),
        Tenant.fromJson,
      );

  Future<Tenant> tenant(String id) async =>
      Tenant.fromJson(_data(await _api.get('/tenants/$id')));

  Future<List<OpenInvoice>> openInvoices(String tenantId) async => [
    for (final r in _rows(await _api.get('/tenants/$tenantId/open-invoices')))
      OpenInvoice.fromJson(r),
  ];

  Future<Statement> statement(String tenantId) async =>
      Statement.fromJson(_data(await _api.get('/tenants/$tenantId/statement')));

  Future<SentMessage> remind(String tenantId) async => SentMessage.fromJson(
    _data(await _api.post('/tenants/$tenantId/reminder')),
  );

  // ── payments
  Future<Page<Payment>> payments({
    required int page,
    String? q,
    String? tenantId,
    int size = pageSize,
  }) async => Page.from(
    await _api.get(
      '/payments',
      query: {'page': page, 'pageSize': size, 'q': q, 'tenantId': tenantId},
    ),
    Payment.fromJson,
  );

  Future<Payment> payment(String id) async =>
      Payment.fromJson(_data(await _api.get('/payments/$id')));

  /// Records money received. Never retried automatically; the caller keeps [key] for a
  /// deliberate resubmit of the same payment.
  Future<Payment> recordPayment(Json body, String key) async =>
      Payment.fromJson(
        _data(
          await _api.post(
            '/payments',
            body: body,
            headers: {'Idempotency-Key': key},
          ),
        ),
      );

  Future<List<Channel>> activeChannels() async => [
    for (final r in _rows(
      await _api.get('/payment-channels', query: {'status': 'ACTIVE'}),
    ))
      Channel.fromJson(r),
  ];

  Future<StkStatus> stkPush({
    required String tenantId,
    required String channelId,
    required int amount,
    String? phone,
    required String key,
  }) async => StkStatus.fromJson(
    _data(
      await _api.post(
        '/stk-requests',
        body: {
          'tenantId': tenantId,
          'channelId': channelId,
          'amount': amount,
          'phone': ?phone,
        },
        headers: {'Idempotency-Key': key},
      ),
    ),
  );

  Future<StkStatus> stkStatus(String id) async =>
      StkStatus.fromJson(_data(await _api.get('/stk-requests/$id')));

  // ── invoices
  Future<Page<Invoice>> invoices({
    required int page,
    String? q,
    String? status,
    bool overdue = false,
    String? tenantId,
  }) async => Page.from(
    await _api.get(
      '/invoices',
      query: {
        'page': page,
        'pageSize': pageSize,
        'q': q,
        'status': status,
        'overdue': overdue ? 'true' : null,
        'tenantId': tenantId,
      },
    ),
    Invoice.fromJson,
  );

  Future<InvoiceDetail> invoice(String id) async =>
      InvoiceDetail.fromJson(_data(await _api.get('/invoices/$id')));

  // ── M-Pesa reconciliation
  Future<Page<Inbound>> inbound({
    required int page,
    String status = 'UNMATCHED',
  }) async => Page.from(
    await _api.get(
      '/inbound-transactions',
      query: {'page': page, 'pageSize': pageSize, 'status': status},
    ),
    Inbound.fromJson,
  );

  Future<Inbound> inboundOne(String id) async =>
      Inbound.fromJson(_data(await _api.get('/inbound-transactions/$id')));

  /// Records a payment from the transaction (oldest invoices first).
  Future<Inbound> assignInbound(String id, String tenantId) async =>
      Inbound.fromJson(
        _data(
          await _api.post(
            '/inbound-transactions/$id/assign',
            body: {'tenantId': tenantId},
          ),
        ),
      );

  /// Hosts: records the whole amount on a stay booking.
  Future<Inbound> assignInboundToBooking(String id, String bookingId) async =>
      Inbound.fromJson(
        _data(
          await _api.post(
            '/inbound-transactions/$id/assign',
            body: {'bookingId': bookingId},
          ),
        ),
      );

  Future<void> ignoreInbound(String id, String reason) =>
      _api.post('/inbound-transactions/$id/ignore', body: {'reason': reason});

  // ── meters (unpaged)
  Future<List<Json>> meterRows(String propertyId) async =>
      _rows(await _api.get('/meters', query: {'propertyId': propertyId}));

  Future<List<Meter>> meters(String propertyId) async => [
    for (final r in await meterRows(propertyId)) Meter.fromJson(r),
  ];

  Future<List<Json>> sheetRows({
    required String propertyId,
    required String chargeTypeId,
    required String period,
  }) async => _rows(
    await _api.get(
      '/meter-readings/sheet',
      query: {
        'propertyId': propertyId,
        'chargeTypeId': chargeTypeId,
        'period': period,
      },
    ),
  );

  Future<List<SheetRow>> readingSheet({
    required String propertyId,
    required String chargeTypeId,
    required String period,
  }) async => [
    for (final r in await sheetRows(
      propertyId: propertyId,
      chargeTypeId: chargeTypeId,
      period: period,
    ))
      SheetRow.fromJson(r),
  ];

  Future<void> saveReading({
    required String period,
    required String meterId,
    required String current,
    String? note,
    String? photoUploadId,
    bool ocrUsed = false,
    bool ocrEdited = false,
  }) => _api.put(
    '/meter-readings',
    body: {
      'period': period,
      'readings': [
        {
          'meterId': meterId,
          'current': current,
          'note': ?note,
          'photoUploadId': ?photoUploadId,
          if (ocrUsed) 'ocrUsed': true,
          if (ocrEdited) 'ocrEdited': true,
        },
      ],
    },
  );

  // ── inspections (phase 13)
  Future<List<Inspection>> inspections(String tenancyId) async {
    final body = await _api.get('/tenancies/$tenancyId/inspections');
    return [
      for (final i in body['data'] as List) Inspection.fromJson(i as Json),
    ];
  }

  Future<Inspection> saveInspection(
    String tenancyId,
    String kind,
    Json body,
  ) async => Inspection.fromJson(
    _data(
      await _api.put('/tenancies/$tenancyId/inspections/$kind', body: body),
    ),
  );

  Future<List<String>> inspectionAreas(String tenancyId, String kind) async {
    final data = _data(
      await _api.get(
        '/tenancies/$tenancyId/inspections/areas',
        query: {'kind': kind},
      ),
    );
    return [for (final a in data['areas'] as List? ?? const []) a as String];
  }

  Future<({String sentTo, int expiresInMinutes})> sendInspectionSignCode(
    String tenancyId,
    String kind,
  ) async {
    final data = _data(
      await _api.post('/tenancies/$tenancyId/inspections/$kind/sign/code'),
    );
    return (
      sentTo: data['sentTo'] as String,
      expiresInMinutes: (data['expiresInMinutes'] as num?)?.toInt() ?? 10,
    );
  }

  Future<Inspection> signInspection(
    String tenancyId,
    String kind,
    Json body,
  ) async => Inspection.fromJson(
    _data(
      await _api.post(
        '/tenancies/$tenancyId/inspections/$kind/sign',
        body: body,
      ),
    ),
  );

  // ── expenses
  Future<Page<Expense>> expenses({required int page, String? q}) async =>
      Page.from(
        await _api.get(
          '/expenses',
          query: {'page': page, 'pageSize': pageSize, 'q': q},
        ),
        Expense.fromJson,
      );

  Future<Expense> createExpense(Json body) async =>
      Expense.fromJson(_data(await _api.post('/expenses', body: body)));

  // ── uploads: `POST /uploads` (multipart `file` + `purpose`) → `{id}`, then the id goes
  // on the expense (`receiptUploadId`) or the reading (`photoUploadId`).
  Future<String> upload(String purpose, Uint8List jpeg) async {
    final body = await _api.upload(
      '/uploads',
      () => FormData.fromMap({
        'purpose': purpose,
        'file': MultipartFile.fromBytes(
          jpeg,
          filename: 'photo.jpg',
          contentType: DioMediaType('image', 'jpeg'),
        ),
      }),
    );
    return _data(body)['id'] as String;
  }

  // ── properties & units CRUD
  Future<Json> createProperty(Json body) async =>
      _data(await _api.post('/properties', body: body));

  Future<Json> updateProperty(String id, Json body) async =>
      _data(await _api.patch('/properties/$id', body: body));

  Future<UnitRow> createUnit(Json body) async =>
      UnitRow.fromJson(_data(await _api.post('/units', body: body)));

  Future<UnitRow> updateUnit(String id, Json body) async =>
      UnitRow.fromJson(_data(await _api.patch('/units/$id', body: body)));

  // ── tenants & tenancies CRUD / lifecycle
  Future<Tenant> createTenant(Json body) async =>
      Tenant.fromJson(_data(await _api.post('/tenants', body: body)));

  Future<Tenant> updateTenant(String id, Json body) async =>
      Tenant.fromJson(_data(await _api.patch('/tenants/$id', body: body)));

  Future<Tenancy> createTenancy(Json body) async =>
      Tenancy.fromJson(_data(await _api.post('/tenancies', body: body)));

  Future<Tenancy> giveNotice(String tenancyId, Json body) async =>
      Tenancy.fromJson(
        _data(await _api.post('/tenancies/$tenancyId/notice', body: body)),
      );

  Future<void> withdrawNotice(String tenancyId) =>
      _api.delete('/tenancies/$tenancyId/notice');

  Future<Tenancy> endTenancy(String tenancyId, Json body) async =>
      Tenancy.fromJson(
        _data(await _api.post('/tenancies/$tenancyId/move-out', body: body)),
      );

  Future<Json> settleDeposit(String tenancyId, Json body) async => _data(
    await _api.post('/tenancies/$tenancyId/deposit/settle', body: body),
  );

  // ── billing & invoices actions
  Future<Json> runInvoices(Json body) async =>
      _data(await _api.post('/invoices/run', body: body));

  Future<Invoice> createInvoice(Json body) async =>
      Invoice.fromJson(_data(await _api.post('/invoices', body: body)));

  Future<Json> createCreditNote(String invoiceId, Json body) async =>
      _data(await _api.post('/invoices/$invoiceId/credit-notes', body: body));

  Future<Invoice> voidInvoice(String invoiceId, String reason) async =>
      Invoice.fromJson(
        _data(
          await _api.post(
            '/invoices/$invoiceId/void',
            body: {'reason': reason},
          ),
        ),
      );

  Future<Meter> createMeter(Json body) async =>
      Meter.fromJson(_data(await _api.post('/meters', body: body)));

  Future<List<Json>> chargeTypes() async =>
      _rows(await _api.get('/charge-types'));

  /// A property's active charges (garbage, security…), for picking on a one-off invoice.
  Future<List<Json>> propertyCharges(String propertyId) async => _rows(
    await _api.get(
      '/charge-types',
      query: {'propertyId': propertyId, 'status': 'ACTIVE'},
    ),
  );

  Future<Json> createChargeType(Json body) async =>
      _data(await _api.post('/charge-types', body: body));

  Future<List<Json>> moveInCharges() async =>
      _rows(await _api.get('/move-in-charges'));

  Future<Json> createMoveInCharge(Json body) async =>
      _data(await _api.post('/move-in-charges', body: body));

  // ── expenses actions
  Future<Expense> voidExpense(String id, String reason) async =>
      Expense.fromJson(
        _data(await _api.post('/expenses/$id/void', body: {'reason': reason})),
      );

  Future<List<Json>> recurringExpenses() async =>
      _rows(await _api.get('/recurring-expenses'));

  Future<Json> createRecurringExpense(Json body) async =>
      _data(await _api.post('/recurring-expenses', body: body));

  // ── maintenance requests
  Future<Page<Json>> maintenanceRequests({
    required int page,
    String? status,
    String? q,
  }) async => Page.from(
    await _api.get(
      '/maintenance-requests',
      query: {'page': page, 'pageSize': pageSize, 'status': status, 'q': q},
    ),
    (r) => r,
  );

  Future<Json> createMaintenanceRequest(Json body) async =>
      _data(await _api.post('/maintenance-requests', body: body));

  Future<Json> updateMaintenanceRequest(String id, Json body) async =>
      _data(await _api.patch('/maintenance-requests/$id', body: body));

  Future<Json> convertMaintenanceToExpense(String id, Json body) async =>
      _data(await _api.post('/maintenance-requests/$id/expense', body: body));

  Future<List<Json>> vendors() async =>
      _rows(await _api.get('/vendors', query: {'pageSize': 100}));

  Future<Json> assignMaintenanceVendor(
    String id,
    String? vendorId, {
    bool notify = true,
  }) async => _data(
    await _api.post(
      '/maintenance-requests/$id/assign',
      body: {'vendorId': vendorId, 'notify': notify},
    ),
  );

  /// A photo on a maintenance request (the tenant's or the vendor's).
  Future<Uint8List> maintenancePhoto(String id, String uploadId) =>
      _api.bytes('/maintenance-requests/$id/photos/$uploadId');

  Future<String> maintenanceVendorLink(String id) async =>
      _data(await _api.get('/maintenance-requests/$id/vendor-link'))['url']
          as String;

  Future<String> rotateMaintenanceVendorLink(String id) async =>
      _data(
            await _api.post('/maintenance-requests/$id/vendor-link/rotate'),
          )['url']
          as String;

  // ── reports, channels, agency, users & roles
  Future<Json> reportPl(String period, {String? propertyId}) async => _data(
    await _api.get(
      '/reports/property-pnl',
      query: {'from': period, 'to': period, 'propertyId': ?propertyId},
    ),
  );

  Future<Json> reportArrears({String? propertyId}) async => _data(
    await _api.get('/reports/arrears', query: {'propertyId': ?propertyId}),
  );

  Future<Json> reportOccupancy({String? propertyId}) async => _data(
    await _api.get('/reports/occupancy', query: {'propertyId': ?propertyId}),
  );

  Future<List<Channel>> allChannels() async => [
    for (final r in _rows(await _api.get('/payment-channels')))
      Channel.fromJson(r),
  ];

  Future<Channel> createChannel(Json body, {String? stepUpToken}) async =>
      Channel.fromJson(
        _data(
          await _api.post(
            '/payment-channels',
            body: body,
            headers: stepUpToken == null ? null : {'X-Step-Up': stepUpToken},
          ),
        ),
      );

  Future<List<Json>> landlords() async =>
      _rows(await _api.get('/landlords', query: {'pageSize': 100}));

  Future<Json> createLandlord(Json body) async =>
      _data(await _api.post('/landlords', body: body));

  Future<List<Json>> remittances() async =>
      _rows(await _api.get('/remittances', query: {'pageSize': 50}));

  Future<List<Json>> users() async =>
      _rows(await _api.get('/users', query: {'pageSize': 100}));

  Future<Json> inviteUser(Json body) async =>
      _data(await _api.post('/users/invitations', body: body));

  Future<List<Json>> roles() async => _rows(await _api.get('/roles'));

  // ── unit viewings (phase 15, slice 2 — online only)
  Future<List<Json>> viewings({
    required String from,
    required String to,
    String? propertyId,
  }) async => _rows(
    await _api.get(
      '/viewings',
      query: {
        'from': from,
        'to': to,
        'pageSize': 100,
        if (propertyId != null && propertyId.isNotEmpty)
          'propertyId': propertyId,
      },
    ),
  );

  Future<Json> markViewingAttended(String id) async =>
      _data(await _api.post('/viewings/$id/attended', body: const {}));

  Future<Json> markViewingNoShow(String id) async =>
      _data(await _api.post('/viewings/$id/no-show', body: const {}));

  // ── lease signing & renewal offers (phase 17)
  Future<List<StaffSigningRequest>> signingRequests(String tenancyId) async => [
    for (final r in _rows(
      await _api.get('/tenancies/$tenancyId/signature-requests'),
    ))
      StaffSigningRequest.fromJson(r),
  ];

  Future<List<StaffRenewalOffer>> renewalOffers(String tenancyId) async => [
    for (final r in _rows(
      await _api.get('/tenancies/$tenancyId/renewal-offers'),
    ))
      StaffRenewalOffer.fromJson(r),
  ];

  Future<bool> resendSigning(String tenancyId, String requestId) async {
    final res = await _api.post(
      '/tenancies/$tenancyId/signature-requests/$requestId/resend',
      body: const <String, Object?>{},
    );
    return _data(res)['smsSent'] == true;
  }
}

final staffApiProvider = Provider(
  (ref) => StaffApi(ref.watch(apiClientProvider)),
);

/// The web app's origin: maps `dapi.kodihq.co.ke` -> `dev.kodihq.co.ke` and
/// `api.kodihq.co.ke` -> `app.kodihq.co.ke`, or strips `/api/v1` for custom origins.
/// The same names on kodihub.co.ke (the address until November 2026) still
/// answer, so an API URL on that domain keeps its own web names.
String webOrigin([String? apiUrl]) {
  final raw = apiUrl ?? AppConfig.apiUrl;
  final trimmed = raw.replaceFirst(RegExp(r'/+$'), '');
  final origin = trimmed.endsWith('/api/v1')
      ? trimmed.substring(0, trimmed.length - '/api/v1'.length)
      : trimmed;
  return switch (origin) {
    'https://dapi.kodihq.co.ke' => AppConfig.devWebUrl,
    'https://api.kodihq.co.ke' => AppConfig.prodWebUrl,
    'https://dapi.kodihub.co.ke' => 'https://dev.kodihub.co.ke',
    'https://api.kodihub.co.ke' => 'https://app.kodihub.co.ke',
    _ => origin,
  };
}

/// "2026-10" in Nairobi (UTC+3, no daylight saving), the month the server bills.
String nairobiPeriod([DateTime? now]) {
  final d = (now ?? DateTime.now()).toUtc().add(const Duration(hours: 3));
  return '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}';
}

/// Today in Nairobi as a DateTime at midnight.
DateTime nairobiToday([DateTime? now]) {
  final d = (now ?? DateTime.now()).toUtc().add(const Duration(hours: 3));
  return DateTime(d.year, d.month, d.day);
}

// ───────────────────────────────────────────── providers (one per screen read)

final dashboardProvider = FutureProvider.autoDispose((ref) {
  final activePropertyId = ref.watch(
    sessionProvider.select((s) => s.valueOrNull?.activePropertyId),
  );
  return ref.watch(staffApiProvider).dashboard(propertyId: activePropertyId);
});

final todayProvider = FutureProvider.autoDispose<Cached<TodayList>>((ref) {
  final activePropertyId = ref.watch(
    sessionProvider.select((s) => s.valueOrNull?.activePropertyId),
  );
  final api = ref.watch(staffApiProvider);
  return fetchObjectOrCached(
    ref,
    cacheKey: 'today|${activePropertyId ?? 'all'}',
    fetch: () => api.todayJson(propertyId: activePropertyId),
    parse: TodayList.fromJson,
  );
});

List<PropertyOption> mergeSessionProperties(
  List<SessionProperty> sessionProps,
  List<PropertyOption> fetched,
) {
  if (sessionProps.isEmpty) return fetched;
  final byId = {for (final p in fetched) p.id: p};
  final sessionIds = {for (final sp in sessionProps) sp.id};
  return [
    for (final sp in sessionProps)
      byId[sp.id] ??
          PropertyOption(
            id: sp.id,
            code: sp.code,
            name: sp.name,
            unitCount: sp.unitCount,
            occupiedCount: sp.occupiedCount,
            vacantCount: (sp.unitCount - sp.occupiedCount).clamp(
              0,
              sp.unitCount,
            ),
          ),
    for (final p in fetched)
      if (!sessionIds.contains(p.id)) p,
  ];
}

final propertiesProvider = FutureProvider.autoDispose((ref) async {
  final sessionProps = ref.watch(
    sessionProvider.select((s) => s.valueOrNull?.properties ?? const []),
  );
  final fetched = await ref.watch(staffApiProvider).properties();
  return mergeSessionProperties(sessionProps, fetched);
});

final unitProvider = FutureProvider.autoDispose.family<Cached<UnitRow>, String>(
  (ref, id) {
    final api = ref.watch(staffApiProvider);
    return fetchObjectOrCached(
      ref,
      cacheKey: 'unit|$id',
      fetch: () => api.unitJson(id),
      parse: UnitRow.fromJson,
    );
  },
);

final tenancyProvider = FutureProvider.autoDispose.family<Tenancy, String>(
  (ref, id) => ref.watch(staffApiProvider).tenancy(id),
);

final tenantProvider = FutureProvider.autoDispose.family<Tenant, String>(
  (ref, id) => ref.watch(staffApiProvider).tenant(id),
);

final openInvoicesProvider = FutureProvider.autoDispose
    .family<List<OpenInvoice>, String>(
      (ref, id) => ref.watch(staffApiProvider).openInvoices(id),
    );

final statementProvider = FutureProvider.autoDispose.family<Statement, String>(
  (ref, id) => ref.watch(staffApiProvider).statement(id),
);

final tenantPaymentsProvider = FutureProvider.autoDispose
    .family<List<Payment>, String>(
      (ref, id) async =>
          (await ref
                  .watch(staffApiProvider)
                  .payments(page: 1, tenantId: id, size: 5))
              .rows,
    );

final paymentProvider = FutureProvider.autoDispose.family<Payment, String>(
  (ref, id) => ref.watch(staffApiProvider).payment(id),
);

final invoiceProvider = FutureProvider.autoDispose
    .family<InvoiceDetail, String>(
      (ref, id) => ref.watch(staffApiProvider).invoice(id),
    );

final inboundProvider = FutureProvider.autoDispose.family<Inbound, String>(
  (ref, id) => ref.watch(staffApiProvider).inboundOne(id),
);

final channelsProvider = FutureProvider.autoDispose(
  (ref) => ref.watch(staffApiProvider).activeChannels(),
);

/// Active vendors (the server's default), for assigning jobs.
final vendorsProvider = FutureProvider.autoDispose(
  (ref) => ref.watch(staffApiProvider).vendors(),
);

final maintenancePhotoProvider = FutureProvider.autoDispose
    .family<Uint8List, ({String requestId, String uploadId})>(
      (ref, k) =>
          ref.watch(staffApiProvider).maintenancePhoto(k.requestId, k.uploadId),
    );

final metersProvider = FutureProvider.autoDispose.family<List<Meter>, String>(
  (ref, propertyId) => ref.watch(staffApiProvider).meters(propertyId),
);

/// Bumped after every write that changes a paged list, so `PagedList`s keyed on it reload.
final listsVersionProvider = StateProvider<int>((ref) => 0);

/// After money moves (a payment recorded, an M-Pesa transaction assigned): every read that
/// shows a balance, an invoice status or a payment.
void invalidateAfterPayment(WidgetRef ref, {String? tenantId}) {
  if (tenantId != null) {
    ref.invalidate(tenantProvider(tenantId));
    ref.invalidate(openInvoicesProvider(tenantId));
    ref.invalidate(statementProvider(tenantId));
    ref.invalidate(tenantPaymentsProvider(tenantId));
  } else {
    ref.invalidate(tenantProvider);
    ref.invalidate(openInvoicesProvider);
    ref.invalidate(statementProvider);
    ref.invalidate(tenantPaymentsProvider);
  }
  ref.invalidate(invoiceProvider);
  ref.invalidate(dashboardProvider);
  ref.read(listsVersionProvider.notifier).state++;
}
