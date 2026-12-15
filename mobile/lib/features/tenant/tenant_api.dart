import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/auth/session_controller.dart';
import '../../core/money.dart';
import '../../core/providers.dart';
import '../../core/widgets/stk_sheet.dart';
import 'home_scope.dart';
import 'lease_links.dart' show TenantRenewalOffer, TenantSigningItem;
import 'repair_rules.dart';

export '../../core/auth/session_controller.dart' show sessionProvider;

/// Tenant portal (`/tenant/accounts/:id/*`, phase 7). Only the signed-in tenant's records.

class TenantOverview {
  TenantOverview({
    required this.tenantId,
    required this.code,
    required this.firstName,
    required this.phone,
    required this.orgName,
    required this.orgPhone,
    required this.orgEmail,
    required this.owed,
    required this.credit,
    required this.depositHeld,
    required this.homes,
    required this.openInvoices,
    required this.howToPay,
    required this.canPayInApp,
  });

  final String tenantId;
  final String code;
  final String firstName;
  final String? phone;
  final String orgName;
  final String? orgPhone;
  final String? orgEmail;

  /// What they owe now; 0 when they're in credit (the API's balance goes negative then).
  final int owed;
  final int credit;
  final int depositHeld;
  final List<Home> homes;
  final List<InvoiceRow> openInvoices;
  final List<PayWay> howToPay;
  final bool canPayInApp;

  factory TenantOverview.fromJson(Map<String, dynamic> j) {
    final t = j['tenant'] as Map<String, dynamic>;
    final org = j['organization'] as Map<String, dynamic>;
    final balance = centsFrom(j['balance']);
    final tenantId = t['id'] as String;
    final orgName = org['name'] as String;
    return TenantOverview(
      tenantId: tenantId,
      code: t['code'] as String,
      firstName: t['firstName'] as String? ?? '',
      phone: t['phone'] as String?,
      orgName: orgName,
      orgPhone: org['phone'] as String?,
      orgEmail: org['email'] as String?,
      owed: balance > 0 ? balance : 0,
      credit: centsFrom(j['credit']),
      depositHeld: centsFrom(j['depositHeld']),
      homes: [
        for (final h in j['tenancies'] as List? ?? const [])
          Home.fromJson(
            h as Map<String, dynamic>,
            tenantId: tenantId,
            orgName: orgName,
          ),
      ],
      openInvoices: [
        for (final i in j['openInvoices'] as List? ?? const [])
          InvoiceRow.fromJson(i as Map<String, dynamic>),
      ],
      howToPay: [
        for (final w in j['howToPay'] as List? ?? const [])
          PayWay.fromJson(w as Map<String, dynamic>),
      ],
      canPayInApp: j['canPayInApp'] == true,
    );
  }
}

/// `GET /tenant/accounts/overview`: every home across every landlord account.
class ConsolidatedOverview {
  ConsolidatedOverview({
    required this.owed,
    required this.credit,
    required this.depositHeld,
    required this.homes,
    required this.accounts,
  });
  final int owed;
  final int credit;
  final int depositHeld;
  final List<Home> homes;
  final List<TenantOverview> accounts;

  factory ConsolidatedOverview.fromJson(Map<String, dynamic> j) {
    final balance = centsFrom(j['balance']);
    return ConsolidatedOverview(
      owed: balance > 0 ? balance : 0,
      credit: centsFrom(j['credit']),
      depositHeld: centsFrom(j['depositHeld']),
      homes: [
        for (final h in j['tenancies'] as List? ?? const [])
          Home.fromJson(h as Map<String, dynamic>),
      ],
      accounts: [
        for (final a in j['accounts'] as List? ?? const [])
          TenantOverview.fromJson(a as Map<String, dynamic>),
      ],
    );
  }
}

class Home {
  Home({
    this.id = '',
    this.tenantId = '',
    this.orgName = '',
    required this.unit,
    required this.property,
    required this.rent,
    this.depositHeld = 0,
    required this.billingDay,
    required this.status,
    required this.startDate,
    this.endDate,
    this.hasSignedLease = false,
    this.due = 0,
    this.overdue = 0,
    this.daysLate = 0,
    this.nextDueDate,
    this.leaseEndDate,
    this.noticeSource,
    this.noticeEndsOn,
  });
  final String id;
  final String tenantId;
  final String orgName;
  final String unit;
  final String property;
  final int rent;
  final int depositHeld;
  final int billingDay;
  final String status;
  final String startDate;
  final String? endDate;
  final bool hasSignedLease;

  /// Tenant portal redesign: what this home owes, the overdue part, days late, next due.
  final int due;
  final int overdue;
  final int daysLate;
  final String? nextDueDate;
  final String? leaseEndDate;

  /// Phase 14: who gave notice, and the end of a short notice's rent in lieu.
  final String? noticeSource;
  final String? noticeEndsOn;

  String get key => id.isNotEmpty ? id : '$tenantId:$unit:$property';

  factory Home.fromJson(
    Map<String, dynamic> j, {
    String tenantId = '',
    String orgName = '',
  }) => Home(
    id: j['id'] as String? ?? '',
    tenantId: j['tenantId'] as String? ?? tenantId,
    orgName: j['orgName'] as String? ?? orgName,
    unit: _name(j['unit'], 'number'),
    property: _name(j['property'], 'name'),
    rent: centsFrom(j['rentAmount']),
    depositHeld: centsFrom(j['depositHeld']),
    billingDay: (j['billingDay'] as num?)?.toInt() ?? 1,
    status: j['status'] as String? ?? 'ACTIVE',
    startDate: j['startDate'] as String,
    endDate: j['endDate'] as String?,
    hasSignedLease: j['hasSignedLease'] == true,
    due: centsFrom(j['due']),
    overdue: centsFrom(j['overdue']),
    daysLate: (j['daysLate'] as num?)?.toInt() ?? 0,
    nextDueDate: j['nextDueDate'] as String?,
    leaseEndDate: j['leaseEndDate'] as String?,
    noticeSource: j['noticeSource'] as String?,
    noticeEndsOn: j['noticeEndsOn'] as String?,
  );
}

/// What giving notice to move out on a date means (phase 14).
class NoticePreview {
  NoticePreview({
    required this.noticeDays,
    required this.earliestMoveOut,
    required this.shortNotice,
    this.noticeEndsOn,
    required this.rentInLieu,
  });
  final int noticeDays;
  final String earliestMoveOut;
  final bool shortNotice;
  final String? noticeEndsOn;
  final int rentInLieu;

  factory NoticePreview.fromJson(Map<String, dynamic> j) => NoticePreview(
    noticeDays: (j['noticeDays'] as num).toInt(),
    earliestMoveOut: j['earliestMoveOut'] as String,
    shortNotice: j['shortNotice'] == true,
    noticeEndsOn: j['noticeEndsOn'] as String?,
    rentInLieu: centsFrom(j['rentInLieu']),
  );
}

String _name(Object? v, String field) =>
    v is Map ? (v[field] as String? ?? '') : (v as String? ?? '');

/// A paybill (account = tenant code), a till, or a bank account (reference = tenant code).
class PayWay {
  PayWay({
    required this.kind,
    required this.name,
    this.shortcode,
    this.bankName,
    this.accountNumber,
    this.accountName,
    this.accountRef,
  });
  final String kind;
  final String name;
  final String? shortcode;
  final String? bankName;
  final String? accountNumber;
  final String? accountName;
  final String? accountRef;

  factory PayWay.fromJson(Map<String, dynamic> j) => PayWay(
    kind: j['kind'] as String,
    name: j['name'] as String,
    shortcode: j['shortcode'] as String?,
    bankName: j['bankName'] as String?,
    accountNumber: j['accountNumber'] as String?,
    accountName: j['accountName'] as String?,
    accountRef: j['accountRef'] as String?,
  );
}

class InvoiceRow {
  InvoiceRow({
    required this.id,
    required this.number,
    required this.period,
    required this.status,
    required this.dueDate,
    required this.total,
    required this.balance,
    required this.overdue,
    this.unit,
  });
  final String id;
  final String number;
  final String period;
  final String status;
  final String dueDate;
  final int total;
  final int balance;
  final bool overdue;
  final String? unit;

  factory InvoiceRow.fromJson(Map<String, dynamic> j) => InvoiceRow(
    id: j['id'] as String,
    number: j['number'] as String,
    period: j['period'] as String? ?? '',
    status: j['status'] as String? ?? 'ISSUED',
    dueDate: j['dueDate'] as String,
    total: centsFrom(j['total']),
    balance: centsFrom(j['balance']),
    overdue: j['overdue'] == true,
    unit: j['unit'] == null ? null : _name(j['unit'], 'number'),
  );
}

class InvoiceDetail {
  InvoiceDetail({
    required this.row,
    required this.issueDate,
    required this.amountPaid,
    required this.credited,
    required this.lines,
    required this.payments,
  });
  final InvoiceRow row;
  final String issueDate;
  final int amountPaid;
  final int credited;
  final List<({String description, int amount})> lines;
  final List<({String? id, String number, String receivedAt, int amount})>
  payments;

  factory InvoiceDetail.fromJson(Map<String, dynamic> j) => InvoiceDetail(
    row: InvoiceRow.fromJson(j),
    issueDate: j['issueDate'] as String? ?? '',
    amountPaid: centsFrom(j['amountPaid']),
    credited: centsFrom(j['creditedAmount']),
    lines: [
      for (final l in j['lines'] as List? ?? const [])
        (
          description: (l as Map)['description'] as String,
          amount: centsFrom(l['amount']),
        ),
    ],
    payments: [
      for (final p in j['payments'] as List? ?? const [])
        (
          id: (p as Map)['id'] as String?,
          number: p['number'] as String,
          receivedAt: p['receivedAt'] as String,
          amount: centsFrom(p['amount']),
        ),
    ],
  );
}

class PaymentRow {
  PaymentRow({
    required this.id,
    required this.number,
    required this.amount,
    required this.method,
    required this.receivedAt,
    this.reference,
    this.channel,
    this.reversal = false,
  });
  final String id;
  final String number;
  final int amount;
  final String method;
  final String receivedAt;
  final String? reference;
  final String? channel;
  final bool reversal;

  factory PaymentRow.fromJson(Map<String, dynamic> j) => PaymentRow(
    id: j['id'] as String,
    number: j['number'] as String,
    amount: centsFrom(j['amount']),
    method: j['method'] as String,
    receivedAt: j['receivedAt'] as String,
    reference: j['reference'] as String?,
    channel: (j['channel'] as Map?)?['name'] as String?,
    reversal: j['reversesId'] != null,
  );
}

class Statement {
  Statement({
    required this.from,
    required this.to,
    required this.opening,
    required this.closing,
    required this.entries,
  });
  final String from;
  final String to;
  final int opening;
  final int closing;
  final List<StatementEntry> entries;

  factory Statement.fromJson(Map<String, dynamic> j) => Statement(
    from: j['from'] as String,
    to: j['to'] as String,
    opening: centsFrom(j['openingBalance']),
    closing: centsFrom(j['closingBalance']),
    entries: [
      for (final e in j['entries'] as List? ?? const [])
        StatementEntry.fromJson(e as Map<String, dynamic>),
    ],
  );
}

class StatementEntry {
  StatementEntry({
    required this.date,
    required this.reference,
    required this.description,
    required this.debit,
    required this.credit,
    required this.balance,
  });
  final String date;
  final String reference;
  final String description;
  final int debit;
  final int credit;
  final int balance;

  factory StatementEntry.fromJson(Map<String, dynamic> j) => StatementEntry(
    date: j['date'] as String,
    reference: j['reference'] as String? ?? '',
    description: j['description'] as String? ?? '',
    debit: centsFrom(j['debit']),
    credit: centsFrom(j['credit']),
    balance: centsFrom(j['balance']),
  );
}

class TenantRepairRating {
  const TenantRepairRating({
    required this.stars,
    this.comment,
    required this.ratedAt,
  });

  final int stars;
  final String? comment;
  final String ratedAt;

  factory TenantRepairRating.fromJson(Map<String, dynamic> j) =>
      TenantRepairRating(
        stars: (j['stars'] as num?)?.toInt() ?? 0,
        comment: j['comment'] as String?,
        ratedAt: j['ratedAt'] as String? ?? '',
      );
}

class TenantMaintenanceRequest {
  TenantMaintenanceRequest({
    required this.id,
    required this.number,
    required this.title,
    required this.description,
    required this.category,
    required this.priority,
    required this.status,
    required this.createdAt,
    this.unitNumber,
    this.propertyName,
    this.resolutionNote,
    this.resolvedAt,
    this.stage = 'REPORTED',
    this.vendorName,
    this.targetAt,
    this.late = false,
    this.rating,
    this.canRate = false,
  });

  final String id;
  final String number;
  final String title;
  final String description;
  final String category;
  final String priority;
  final String status;
  final String createdAt;
  final String? unitNumber;
  final String? propertyName;
  final String? resolutionNote;
  final String? resolvedAt;
  final String stage;
  final String? vendorName;
  final String? targetAt;
  final bool late;
  final TenantRepairRating? rating;
  final bool canRate;

  factory TenantMaintenanceRequest.fromJson(Map<String, dynamic> j) =>
      TenantMaintenanceRequest(
        id: j['id'] as String,
        number: j['number'] as String? ?? '',
        title: j['title'] as String? ?? '',
        description: j['description'] as String? ?? '',
        category: j['category'] as String? ?? 'OTHER',
        priority: j['priority'] as String? ?? 'MEDIUM',
        status: j['status'] as String? ?? 'OPEN',
        createdAt: j['createdAt'] as String? ?? '',
        unitNumber: (j['unit'] as Map?)?['number'] as String?,
        propertyName: (j['property'] as Map?)?['name'] as String?,
        resolutionNote: j['resolutionNote'] as String?,
        resolvedAt: j['resolvedAt'] as String?,
        stage: j['stage'] as String? ?? 'REPORTED',
        vendorName: j['vendorName'] as String?,
        targetAt: j['targetAt'] as String?,
        late: j['late'] == true,
        rating: j['rating'] is Map<String, dynamic>
            ? TenantRepairRating.fromJson(j['rating'] as Map<String, dynamic>)
            : null,
        canRate: j['canRate'] == true,
      );
}

/// A page of a list plus whether there's more.

/// Billed vs paid for one month (`/tenant/accounts/overview/monthly`).
class MonthlyPoint {
  const MonthlyPoint(this.period, this.invoiced, this.paid);
  final String period;
  final int invoiced;
  final int paid;
  factory MonthlyPoint.fromJson(Map<String, dynamic> j) => MonthlyPoint(
    j['period'] as String,
    centsFrom(j['invoiced']),
    centsFrom(j['paid']),
  );
}

/// One event in the activity feed (`/tenant/accounts/overview/activity`).
class ActivityItem {
  const ActivityItem({
    required this.kind,
    required this.at,
    required this.title,
    required this.amount,
    required this.orgName,
    required this.link,
  });
  final String kind;
  final String at;
  final String title;
  final int? amount;
  final String orgName;
  final String link;
  factory ActivityItem.fromJson(Map<String, dynamic> j) => ActivityItem(
    kind: j['kind'] as String,
    at: j['at'] as String,
    title: j['title'] as String,
    amount: j['amount'] == null ? null : centsFrom(j['amount']),
    orgName: j['orgName'] as String? ?? '',
    link: j['link'] as String? ?? '/tenant',
  );
}

/// A tenant notice (`/tenant/notices`).
class TenantNotice {
  const TenantNotice({
    required this.id,
    this.kind = '',
    required this.title,
    required this.body,
    required this.createdAt,
    this.orgName,
    this.actionUrl,
    this.read = false,
    required this.tenantId,
  });
  final String id;

  /// What it's about (INVOICE_ISSUED, PAYMENT_RECEIVED, REMINDER_OVERDUE, BROADCAST…).
  final String kind;
  final String title;
  final String body;
  final String createdAt;
  final String? orgName;
  final String? actionUrl;
  final bool read;
  final String tenantId;
  factory TenantNotice.fromJson(Map<String, dynamic> j) => TenantNotice(
    id: j['id'] as String,
    kind: j['kind'] as String? ?? '',
    title: j['title'] as String? ?? '',
    body: j['body'] as String? ?? '',
    createdAt: j['createdAt'] as String? ?? '',
    orgName: j['orgName'] as String?,
    actionUrl: j['actionUrl'] as String?,
    read: j['readAt'] != null,
    tenantId: j['tenantId'] as String? ?? '',
  );
}

/// A move-in / move-out inspection as the tenant sees it.
class TenantInspection {
  const TenantInspection({
    required this.kind,
    required this.inspectedOn,
    required this.acknowledged,
    this.signedAt,
  });
  final String kind;
  final String inspectedOn;
  final bool acknowledged;
  final String? signedAt;

  bool get signed => signedAt != null && signedAt!.isNotEmpty;

  factory TenantInspection.fromJson(Map<String, dynamic> j) {
    final sig = j['signature'];
    final signedAt = sig is Map<String, dynamic>
        ? sig['signedAt'] as String?
        : null;
    return TenantInspection(
      kind: j['kind'] as String,
      inspectedOn: j['inspectedOn'] as String? ?? '',
      acknowledged: j['tenantAcknowledgedAt'] != null || signedAt != null,
      signedAt: signedAt,
    );
  }
}

/// Phase 14: one line kept from the deposit, as the tenant sees it.
class DepositStatementLine {
  const DepositStatementLine({
    required this.id,
    required this.kind,
    required this.reason,
    required this.amount,
    this.invoiceNumber,
    this.inspectionArea,
    this.photoUploadId,
  });
  final String id;
  final String kind;
  final String reason;
  final int amount;
  final String? invoiceNumber;
  final String? inspectionArea;
  final String? photoUploadId;

  factory DepositStatementLine.fromJson(Map<String, dynamic> j) =>
      DepositStatementLine(
        id: j['id'] as String,
        kind: j['kind'] as String,
        reason: j['reason'] as String? ?? '',
        amount: (j['amount'] as num?)?.toInt() ?? 0,
        invoiceNumber: j['invoiceNumber'] as String?,
        inspectionArea: j['inspectionArea'] as String?,
        photoUploadId: j['photoUploadId'] as String?,
      );
}

/// Phase 14: the deposit statement after move-out (only sent ones reach the tenant).
class DepositStatement {
  const DepositStatement({
    required this.id,
    required this.status,
    required this.sentAt,
    this.respondedAt,
    this.note,
    required this.lines,
    required this.held,
    required this.deductionsTotal,
    required this.refundDue,
    required this.stillOwed,
    this.refundPaidAt,
    this.refundReference,
  });
  final String id;
  final String status;

  /// The version the tenant answers to.
  final String sentAt;
  final String? respondedAt;
  final String? note;
  final List<DepositStatementLine> lines;
  final int held;
  final int deductionsTotal;
  final int refundDue;
  final int stillOwed;
  final String? refundPaidAt;
  final String? refundReference;

  bool get awaitingAnswer => status == 'SENT_TO_TENANT';

  factory DepositStatement.fromJson(Map<String, dynamic> j) => DepositStatement(
    id: j['id'] as String,
    status: j['status'] as String,
    sentAt: j['sentAt'] as String? ?? '',
    respondedAt: j['respondedAt'] as String?,
    note: j['note'] as String?,
    lines: [
      for (final d in (j['deductions'] as List? ?? const []))
        DepositStatementLine.fromJson(d as Map<String, dynamic>),
    ],
    held: (j['held'] as num?)?.toInt() ?? 0,
    deductionsTotal: (j['deductionsTotal'] as num?)?.toInt() ?? 0,
    refundDue: (j['refundDue'] as num?)?.toInt() ?? 0,
    stillOwed: (j['stillOwed'] as num?)?.toInt() ?? 0,
    refundPaidAt: j['refundPaidAt'] as String?,
    refundReference: j['refundReference'] as String?,
  );
}

class Page<T> {
  Page(this.rows, {required this.page, required this.pages});
  final List<T> rows;
  final int page;
  final int pages;
  bool get hasMore => page < pages;
}

class TenantApi {
  TenantApi(this._api);
  final ApiClient _api;

  String _base(String id) => '/tenant/accounts/${Uri.encodeComponent(id)}';
  String base(String id) => _base(id);

  Future<TenantOverview> overview(String id) async => TenantOverview.fromJson(
    (await _api.get(_base(id)))['data'] as Map<String, dynamic>,
  );

  Future<ConsolidatedOverview> allHomes() async =>
      ConsolidatedOverview.fromJson(
        (await _api.get('/tenant/accounts/overview'))['data']
            as Map<String, dynamic>,
      );

  Future<TenantOverview> consolidatedOverview(List<String> ids) async {
    if (ids.length == 1) return overview(ids.first);
    final list = await Future.wait([for (final id in ids) overview(id)]);
    final first = list.first;
    return TenantOverview(
      tenantId: first.tenantId,
      code: first.code,
      firstName: first.firstName,
      phone: first.phone,
      orgName: list.map((e) => e.orgName).toSet().length == 1
          ? first.orgName
          : '${list.length} accounts',
      orgPhone: first.orgPhone,
      orgEmail: first.orgEmail,
      owed: list.fold<int>(0, (s, e) => s + e.owed),
      credit: list.fold<int>(0, (s, e) => s + e.credit),
      depositHeld: list.fold<int>(0, (s, e) => s + e.depositHeld),
      homes: [for (final e in list) ...e.homes],
      openInvoices: [for (final e in list) ...e.openInvoices],
      howToPay: first.howToPay,
      canPayInApp: list.any((e) => e.canPayInApp),
    );
  }

  Future<List<MonthlyPoint>> monthly({
    int months = 6,
    String? tenancyId,
  }) async {
    final res = await _api.get(
      '/tenant/accounts/overview/monthly',
      query: {'months': months, 'tenancyId': ?tenancyId},
    );
    return [
      for (final r in res['data'] as List)
        MonthlyPoint.fromJson(r as Map<String, dynamic>),
    ];
  }

  Future<List<ActivityItem>> activity({
    int limit = 8,
    String? tenancyId,
  }) async {
    final res = await _api.get(
      '/tenant/accounts/overview/activity',
      query: {'limit': limit, 'tenancyId': ?tenancyId},
    );
    return [
      for (final r in res['data'] as List)
        ActivityItem.fromJson(r as Map<String, dynamic>),
    ];
  }

  Future<Page<TenantNotice>> notices({int page = 1, String? tenantId}) => _page(
    '/tenant/notices',
    {'page': page, 'tenantId': ?tenantId},
    TenantNotice.fromJson,
  );

  String noticePath(String id, String tenancyId) =>
      '${_base(id)}/tenancies/${Uri.encodeComponent(tenancyId)}/notice';

  Future<NoticePreview> noticePreview(
    String id,
    String tenancyId,
    String moveOutDate,
  ) async => NoticePreview.fromJson(
    (await _api.get(
          noticePath(id, tenancyId),
          query: {'moveOutDate': moveOutDate},
        ))['data']
        as Map<String, dynamic>,
  );

  Future<void> giveNotice(
    String id,
    String tenancyId, {
    required String moveOutDate,
    String? reason,
    String? forwardingPhone,
  }) => _api.post(
    noticePath(id, tenancyId),
    body: {
      'moveOutDate': moveOutDate,
      if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
      if (forwardingPhone != null && forwardingPhone.trim().isNotEmpty)
        'forwardingPhone': forwardingPhone.trim(),
    },
  );

  String inspectionsPath(String id, String tenancyId) =>
      '${_base(id)}/tenancies/${Uri.encodeComponent(tenancyId)}/inspections';

  Future<List<TenantInspection>> inspections(
    String id,
    String tenancyId,
  ) async {
    final res = await _api.get(inspectionsPath(id, tenancyId));
    return [
      for (final r in res['data'] as List)
        TenantInspection.fromJson(r as Map<String, dynamic>),
    ];
  }

  Future<void> acknowledgeInspection(
    String id,
    String tenancyId,
    String kind,
  ) => _api.post('${inspectionsPath(id, tenancyId)}/$kind/acknowledge');

  String depositStatementPath(String id, String tenancyId) =>
      '${_base(id)}/tenancies/${Uri.encodeComponent(tenancyId)}/deposit-settlement';

  /// Phase 14: null until the landlord sends a statement.
  Future<DepositStatement?> depositStatement(
    String id,
    String tenancyId,
  ) async {
    final data = (await _api.get(depositStatementPath(id, tenancyId)))['data'];
    return data is Map<String, dynamic>
        ? DepositStatement.fromJson(data)
        : null;
  }

  Future<void> agreeDepositStatement(
    String id,
    String tenancyId,
    String sentAt,
  ) => _api.post(
    '${depositStatementPath(id, tenancyId)}/agree',
    body: {'sentAt': sentAt},
  );

  Future<void> disputeDepositStatement(
    String id,
    String tenancyId,
    String sentAt,
    String reason,
  ) => _api.post(
    '${depositStatementPath(id, tenancyId)}/dispute',
    body: {'sentAt': sentAt, 'reason': reason.trim()},
  );

  Future<Page<T>> _page<T>(
    String path,
    Map<String, Object?> query,
    T Function(Map<String, dynamic>) parse,
  ) async {
    final res = await _api.get(path, query: query);
    final meta = res['meta'] as Map<String, dynamic>? ?? const {};
    return Page(
      [for (final r in res['data'] as List) parse(r as Map<String, dynamic>)],
      page: (meta['page'] as num?)?.toInt() ?? 1,
      pages: (meta['pages'] as num?)?.toInt() ?? 1,
    );
  }

  Future<Page<InvoiceRow>> invoices(
    String id, {
    int page = 1,
    String? tenancyId,
  }) => _page('${_base(id)}/invoices', {
    'page': page,
    'pageSize': 25,
    'tenancyId': ?tenancyId,
  }, InvoiceRow.fromJson);

  Future<InvoiceDetail> invoice(String id, String invoiceId) async =>
      InvoiceDetail.fromJson(
        (await _api.get(
              '${_base(id)}/invoices/${Uri.encodeComponent(invoiceId)}',
            ))['data']
            as Map<String, dynamic>,
      );

  Future<Page<PaymentRow>> payments(String id, {int page = 1}) => _page(
    '${_base(id)}/payments',
    {'page': page, 'pageSize': 25},
    PaymentRow.fromJson,
  );

  Future<Statement> statement(String id, {String? from, String? to}) async =>
      Statement.fromJson(
        (await _api.get(
              '${_base(id)}/statement',
              query: {'from': from, 'to': to},
            ))['data']
            as Map<String, dynamic>,
      );

  Future<StkStatus> pay(
    String id,
    int amount,
    String? phone,
    String key,
  ) async => StkStatus.fromJson(
    (await _api.post(
          '${_base(id)}/pay',
          body: {'amount': amount, 'phone': ?phone},
          headers: {'Idempotency-Key': key},
        ))['data']
        as Map<String, dynamic>,
  );

  Future<StkStatus> payStatus(String id, String stkId) async =>
      StkStatus.fromJson(
        (await _api.get(
              '${_base(id)}/pay/${Uri.encodeComponent(stkId)}',
            ))['data']
            as Map<String, dynamic>,
      );

  Future<Page<TenantMaintenanceRequest>> requests(String id, {int page = 1}) =>
      _page('${_base(id)}/requests', {
        'page': page,
        'pageSize': 25,
      }, TenantMaintenanceRequest.fromJson);

  Future<TenantMaintenanceRequest> createRequest(
    String id,
    Map<String, dynamic> body,
  ) async => TenantMaintenanceRequest.fromJson(
    (await _api.post('${_base(id)}/requests', body: body))['data']
        as Map<String, dynamic>,
  );

  Future<void> rateRequest(
    String tenantId,
    String requestId, {
    required int stars,
    String? comment,
  }) async {
    await _api.post(
      '${_base(tenantId)}/requests/${Uri.encodeComponent(requestId)}/rating',
      body: tenantRatingBody(stars: stars, comment: comment),
    );
  }

  Future<String> uploadPhoto(String id, Uint8List jpeg) async {
    final res = await _api.upload(
      '${_base(id)}/uploads',
      () => FormData.fromMap({
        'file': MultipartFile.fromBytes(
          jpeg,
          filename: 'maintenance.jpg',
          contentType: DioMediaType('image', 'jpeg'),
        ),
      }),
    );
    return (res['data'] as Map<String, dynamic>)['id'] as String;
  }

  Future<Page<ResidentVisitorPass>> visitorPasses(
    String id, {
    int page = 1,
    int pageSize = 50,
  }) => _page('${_base(id)}/visitor-passes', {
    'page': page,
    'pageSize': pageSize,
  }, ResidentVisitorPass.fromJson);

  Future<ResidentVisitorPass> createVisitorPass(
    String id,
    Map<String, Object?> body,
  ) async => ResidentVisitorPass.fromJson(
    (await _api.post('${_base(id)}/visitor-passes', body: body))['data']
        as Map<String, dynamic>,
  );

  Future<void> cancelVisitorPass(String id, String passId) async {
    await _api.post(
      '${_base(id)}/visitor-passes/${Uri.encodeComponent(passId)}/cancel',
      body: const <String, Object?>{},
    );
  }

  Future<ResidentVisitorPass> resendVisitorPass(
    String id,
    String passId,
  ) async => ResidentVisitorPass.fromJson(
    (await _api.post(
          '${_base(id)}/visitor-passes/${Uri.encodeComponent(passId)}/resend',
          body: const <String, Object?>{},
        ))['data']
        as Map<String, dynamic>,
  );

  Future<Page<ResidentWalkIn>> walkIns(
    String id, {
    int page = 1,
    int pageSize = 20,
  }) => _page('${_base(id)}/walk-ins', {
    'page': page,
    'pageSize': pageSize,
  }, ResidentWalkIn.fromJson);

  Future<void> approveWalkIn(String id, String walkInId) async {
    await _api.post(
      '${_base(id)}/walk-ins/${Uri.encodeComponent(walkInId)}/approve',
      body: const <String, Object?>{},
    );
  }

  Future<void> rejectWalkIn(String id, String walkInId) async {
    await _api.post(
      '${_base(id)}/walk-ins/${Uri.encodeComponent(walkInId)}/reject',
      body: const <String, Object?>{},
    );
  }

  Future<Uint8List> walkInPhoto(String id, String walkInId) => _api.bytes(
    '${_base(id)}/walk-ins/${Uri.encodeComponent(walkInId)}/photo',
  );

  Future<List<TenantSigningItem>> signatureRequests(String id) async {
    final res = await _api.get('${_base(id)}/signature-requests');
    final out = <TenantSigningItem>[];
    for (final raw in (res['data'] as List? ?? const [])) {
      if (raw is Map<String, dynamic>) {
        final item = TenantSigningItem.tryFromJson(raw);
        if (item != null) out.add(item);
      }
    }
    return out;
  }

  Future<List<TenantRenewalOffer>> renewalOffers(String id) async {
    final res = await _api.get('${_base(id)}/renewal-offers');
    final out = <TenantRenewalOffer>[];
    for (final raw in (res['data'] as List? ?? const [])) {
      if (raw is Map<String, dynamic>) {
        final item = TenantRenewalOffer.tryFromJson(raw);
        if (item != null) out.add(item);
      }
    }
    return out;
  }
}

class RepeatScheduleView {
  const RepeatScheduleView({
    required this.days,
    required this.from,
    required this.to,
    required this.label,
  });

  final List<int> days;
  final String from;
  final String to;
  final String label;

  factory RepeatScheduleView.fromJson(Map<String, dynamic> j) =>
      RepeatScheduleView(
        days: [
          for (final d in (j['days'] as List? ?? const []))
            if (d is num) d.toInt(),
        ],
        from: j['from'] as String? ?? '',
        to: j['to'] as String? ?? '',
        label: j['label'] as String? ?? '',
      );
}

class ResidentVisitorPass {
  const ResidentVisitorPass({
    required this.id,
    required this.kind,
    this.repeat,
    required this.propertyId,
    required this.propertyName,
    required this.unitId,
    required this.unitNumber,
    required this.visitorName,
    required this.visitorPhone,
    required this.validFrom,
    required this.validTo,
    required this.maxEntries,
    required this.entriesUsed,
    this.entriesUsedToday,
    required this.entriesLeft,
    required this.resendCount,
    required this.status,
    required this.state,
    required this.code,
    required this.passUrl,
    required this.canCancel,
    required this.canResend,
    this.cancelledAt,
    required this.createdAt,
    this.smsSent,
  });

  final String id;
  final String kind;
  final RepeatScheduleView? repeat;
  final String propertyId;
  final String propertyName;
  final String unitId;
  final String unitNumber;
  final String visitorName;
  final String visitorPhone;
  final String validFrom;
  final String validTo;
  final int maxEntries;
  final int entriesUsed;
  final int? entriesUsedToday;
  final int entriesLeft;
  final int resendCount;
  final String status;
  final String state;
  final String code;
  final String passUrl;
  final bool canCancel;
  final bool canResend;
  final String? cancelledAt;
  final String createdAt;
  final bool? smsSent;

  factory ResidentVisitorPass.fromJson(Map<String, dynamic> j) {
    final prop = j['property'] as Map<String, dynamic>? ?? const {};
    final unit = j['unit'] as Map<String, dynamic>? ?? const {};
    final rep = j['repeat'];
    return ResidentVisitorPass(
      id: j['id'] as String? ?? '',
      kind: j['kind'] as String? ?? 'ONE_OFF',
      repeat: rep is Map<String, dynamic>
          ? RepeatScheduleView.fromJson(rep)
          : null,
      propertyId: prop['id'] as String? ?? '',
      propertyName: prop['name'] as String? ?? '',
      unitId: unit['id'] as String? ?? '',
      unitNumber: unit['number'] as String? ?? '',
      visitorName: j['visitorName'] as String? ?? '',
      visitorPhone: j['visitorPhone'] as String? ?? '',
      validFrom: j['validFrom'] as String? ?? '',
      validTo: j['validTo'] as String? ?? '',
      maxEntries: (j['maxEntries'] as num?)?.toInt() ?? 1,
      entriesUsed: (j['entriesUsed'] as num?)?.toInt() ?? 0,
      entriesUsedToday: (j['entriesUsedToday'] as num?)?.toInt(),
      entriesLeft: (j['entriesLeft'] as num?)?.toInt() ?? 0,
      resendCount: (j['resendCount'] as num?)?.toInt() ?? 0,
      status: j['status'] as String? ?? 'ACTIVE',
      state: j['state'] as String? ?? 'VALID',
      code: j['code'] as String? ?? '',
      passUrl: j['passUrl'] as String? ?? '',
      canCancel: j['canCancel'] == true,
      canResend: j['canResend'] == true,
      cancelledAt: j['cancelledAt'] as String?,
      createdAt: j['createdAt'] as String? ?? '',
      smsSent: j['smsSent'] is bool ? j['smsSent'] as bool : null,
    );
  }
}

class ResidentWalkIn {
  const ResidentWalkIn({
    required this.id,
    required this.propertyId,
    required this.propertyName,
    required this.unitId,
    required this.unitNumber,
    required this.visitorName,
    this.visitorPhone,
    this.plate,
    this.reason,
    required this.status,
    required this.closed,
    required this.canAnswer,
    required this.hasPhoto,
    required this.statusLabel,
    this.decidedAt,
    required this.askedAt,
    required this.createdAt,
  });

  final String id;
  final String propertyId;
  final String propertyName;
  final String unitId;
  final String unitNumber;
  final String visitorName;
  final String? visitorPhone;
  final String? plate;
  final String? reason;
  final String status;
  final bool closed;
  final bool canAnswer;
  final bool hasPhoto;
  final String statusLabel;
  final String? decidedAt;
  final String askedAt;
  final String createdAt;

  factory ResidentWalkIn.fromJson(Map<String, dynamic> j) {
    final prop = j['property'] as Map<String, dynamic>? ?? const {};
    final unit = j['unit'] as Map<String, dynamic>? ?? const {};
    return ResidentWalkIn(
      id: j['id'] as String? ?? '',
      propertyId: prop['id'] as String? ?? '',
      propertyName: prop['name'] as String? ?? '',
      unitId: unit['id'] as String? ?? '',
      unitNumber: unit['number'] as String? ?? '',
      visitorName: j['visitorName'] as String? ?? '',
      visitorPhone: j['visitorPhone'] as String?,
      plate: j['plate'] as String?,
      reason: j['reason'] as String?,
      status: j['status'] as String? ?? 'PENDING',
      closed: j['closed'] == true,
      canAnswer: j['canAnswer'] == true,
      hasPhoto: j['hasPhoto'] == true,
      statusLabel: j['statusLabel'] as String? ?? '',
      decidedAt: j['decidedAt'] as String?,
      askedAt: j['askedAt'] as String? ?? '',
      createdAt: j['createdAt'] as String? ?? '',
    );
  }
}

final tenantApiProvider = Provider(
  (ref) => TenantApi(ref.watch(apiClientProvider)),
);

/// The tenant account being shown; null = follow session.activeTenantId (or consolidated on Home).
final chosenTenantProvider = StateProvider<String?>((ref) => null);

/// Selected unit/tenancy key on Tenant Home; null = Consolidated across all units.
final selectedTenantHomeKeyProvider = StateProvider<String?>((ref) => null);

/// Every home across every landlord account (tenant portal redesign).
final allHomesProvider = FutureProvider.autoDispose<ConsolidatedOverview>(
  (ref) => ref.watch(tenantApiProvider).allHomes(),
);

/// The home switcher's choice, checked against the homes there are now.
final homeScopeProvider = Provider<HomeScope>((ref) {
  final all = ref.watch(allHomesProvider).valueOrNull;
  if (all == null) return const AllHomes();
  final options = homeOptions(all.homes);
  final raw = ref.watch(homeScopeRawProvider);
  if (raw != null) return resolveScope(raw, options);
  final defaultHomeId = ref
      .watch(sessionProvider)
      .valueOrNull
      ?.user
      .defaultHomeId;
  if (defaultHomeId != null) {
    final match = options
        .where((o) => o.tenancyId == defaultHomeId)
        .firstOrNull;
    if (match != null) return OneHome(match.tenantId, match.tenancyId);
  }
  return const AllHomes();
});

final currentTenantIdProvider = Provider<String?>((ref) {
  final session = ref.watch(sessionProvider).valueOrNull;
  final accounts = session?.tenantOf ?? const [];
  if (accounts.isEmpty) return null;
  final scope = ref.watch(homeScopeProvider);
  if (scope is OneHome && accounts.any((a) => a.tenantId == scope.tenantId)) {
    return scope.tenantId;
  }
  final chosen = ref.watch(chosenTenantProvider) ?? session?.activeTenantId;
  return accounts.any((a) => a.tenantId == chosen)
      ? chosen
      : accounts.first.tenantId;
});

final tenantOverviewProvider = FutureProvider.autoDispose<TenantOverview>((
  ref,
) {
  final session = ref.watch(sessionProvider).valueOrNull;
  final accounts = session?.tenantOf ?? const [];
  if (accounts.isEmpty) throw StateError('No tenant account');
  final api = ref.watch(tenantApiProvider);
  if (accounts.length > 1) {
    return api.consolidatedOverview([for (final a in accounts) a.tenantId]);
  }
  return api.overview(accounts.first.tenantId);
});

final tenantInvoiceProvider = FutureProvider.autoDispose
    .family<InvoiceDetail, String>((ref, invoiceId) {
      final id = ref.watch(currentTenantIdProvider)!;
      return ref.watch(tenantApiProvider).invoice(id, invoiceId);
    });

final tenantStatementProvider = FutureProvider.autoDispose
    .family<Statement, ({String? from, String? to})>((ref, range) {
      final id = ref.watch(currentTenantIdProvider)!;
      return ref
          .watch(tenantApiProvider)
          .statement(id, from: range.from, to: range.to);
    });
