import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_client.dart';
import '../../../core/money.dart';
import '../../../core/providers.dart';
import '../staff_models.dart';

String? _s(Object? v) => v is String ? v : null;
int _i(Object? v) =>
    v is num ? v.toInt() : (v is String ? int.tryParse(v) ?? 0 : 0);
int? _ni(Object? v) =>
    v is num ? v.toInt() : (v is String ? int.tryParse(v) : null);
int? _centsOrNull(Object? v) => v == null ? null : centsFrom(v);
List<String> _strings(Object? v) => [
  if (v is List)
    for (final e in v)
      if (e is String) e,
];

class WorkOrderVendor {
  WorkOrderVendor({required this.id, required this.name, required this.phone});

  final String id;
  final String name;
  final String phone;

  factory WorkOrderVendor.fromJson(Json j) => WorkOrderVendor(
    id: _s(j['id']) ?? '',
    name: _s(j['name']) ?? '',
    phone: _s(j['phone']) ?? '',
  );
}

class WorkOrderQuoteLine {
  WorkOrderQuoteLine({
    this.id,
    required this.position,
    required this.description,
    required this.quantity,
    required this.unitAmount,
    required this.amount,
  });

  final String? id;
  final int position;
  final String description;
  final String quantity;
  final int unitAmount;
  final int amount;

  factory WorkOrderQuoteLine.fromJson(Json j) => WorkOrderQuoteLine(
    id: _s(j['id']),
    position: _i(j['position']),
    description: _s(j['description']) ?? '',
    quantity: j['quantity']?.toString() ?? '',
    unitAmount: centsFrom(j['unitAmount']),
    amount: centsFrom(j['amount']),
  );
}

class WorkOrderUpdate {
  WorkOrderUpdate({
    required this.id,
    required this.actor,
    this.userName,
    this.fromStatus,
    this.toStatus,
    this.note,
    required this.photoUploadIds,
    required this.createdAt,
  });

  final String id;
  final String actor;
  final String? userName;
  final String? fromStatus;
  final String? toStatus;
  final String? note;
  final List<String> photoUploadIds;
  final String createdAt;

  factory WorkOrderUpdate.fromJson(Json j) {
    final user = j['user'] is Json ? j['user'] as Json : null;
    return WorkOrderUpdate(
      id: _s(j['id']) ?? '',
      actor: _s(j['actor']) ?? 'STAFF',
      userName: _s(user?['name']),
      fromStatus: _s(j['fromStatus']),
      toStatus: _s(j['toStatus']),
      note: _s(j['note']),
      photoUploadIds: _strings(j['photoUploadIds']),
      createdAt: _s(j['createdAt']) ?? '',
    );
  }
}

class WorkOrderLandlordApproval {
  WorkOrderLandlordApproval({
    required this.status,
    this.amount,
    this.requestedAt,
    this.decidedAt,
    this.decisionNote,
  });

  final String status;
  final int? amount;
  final String? requestedAt;
  final String? decidedAt;
  final String? decisionNote;

  factory WorkOrderLandlordApproval.fromJson(Json j) =>
      WorkOrderLandlordApproval(
        status: _s(j['status']) ?? '',
        amount: _centsOrNull(j['amount']),
        requestedAt: _s(j['requestedAt']),
        decidedAt: _s(j['decidedAt']),
        decisionNote: _s(j['decisionNote']),
      );
}

class WorkOrder {
  WorkOrder({
    required this.id,
    required this.number,
    required this.maintenanceRequestId,
    required this.status,
    this.instructions,
    required this.quoteRequired,
    this.agreedAmount,
    this.quoteTotal,
    this.quoteNote,
    this.quotedAt,
    required this.quotePhotoUploadIds,
    this.approvedAmount,
    this.doneNote,
    this.cancelReason,
    required this.vendor,
    required this.quoteLines,
    required this.updates,
    this.landlordApproval,
    required this.hasLink,
    this.vendorRating,
    this.vendorRatingNote,
    required this.vendorNotified,
    required this.canSend,
    required this.canApproveQuote,
    required this.canRejectQuote,
    required this.canVerify,
    required this.canSendBack,
    required this.canCancel,
    required this.canManageLink,
    required this.canRateVendor,
    required this.needsApprover,
    required this.needsLandlordApproval,
    required this.canRecordLandlordApproval,
  });

  final String id;
  final String number;
  final String maintenanceRequestId;
  final String status;
  final String? instructions;
  final bool quoteRequired;
  final int? agreedAmount;
  final int? quoteTotal;
  final String? quoteNote;
  final String? quotedAt;
  final List<String> quotePhotoUploadIds;
  final int? approvedAmount;
  final String? doneNote;
  final String? cancelReason;
  final WorkOrderVendor vendor;
  final List<WorkOrderQuoteLine> quoteLines;
  final List<WorkOrderUpdate> updates;
  final WorkOrderLandlordApproval? landlordApproval;
  final bool hasLink;
  final int? vendorRating;
  final String? vendorRatingNote;
  final bool vendorNotified;
  final bool canSend;
  final bool canApproveQuote;
  final bool canRejectQuote;
  final bool canVerify;
  final bool canSendBack;
  final bool canCancel;
  final bool canManageLink;
  final bool canRateVendor;
  final bool needsApprover;
  final bool needsLandlordApproval;
  final bool canRecordLandlordApproval;

  factory WorkOrder.fromJson(Json j) => WorkOrder(
    id: _s(j['id']) ?? '',
    number: _s(j['number']) ?? '',
    maintenanceRequestId: _s(j['maintenanceRequestId']) ?? '',
    status: _s(j['status']) ?? 'DRAFT',
    instructions: _s(j['instructions']),
    quoteRequired: j['quoteRequired'] != false,
    agreedAmount: _centsOrNull(j['agreedAmount']),
    quoteTotal: _centsOrNull(j['quoteTotal']),
    quoteNote: _s(j['quoteNote']),
    quotedAt: _s(j['quotedAt']),
    quotePhotoUploadIds: _strings(j['quotePhotoUploadIds']),
    approvedAmount: _centsOrNull(j['approvedAmount']),
    doneNote: _s(j['doneNote']),
    cancelReason: _s(j['cancelReason']),
    vendor: j['vendor'] is Json
        ? WorkOrderVendor.fromJson(j['vendor'] as Json)
        : WorkOrderVendor(id: '', name: '', phone: ''),
    quoteLines: [
      for (final l in j['quoteLines'] as List? ?? const [])
        if (l is Json) WorkOrderQuoteLine.fromJson(l),
    ],
    updates: [
      for (final u in j['updates'] as List? ?? const [])
        if (u is Json) WorkOrderUpdate.fromJson(u),
    ],
    landlordApproval: j['landlordApproval'] is Json
        ? WorkOrderLandlordApproval.fromJson(j['landlordApproval'] as Json)
        : null,
    hasLink: j['hasLink'] == true,
    vendorRating: _ni(j['vendorRating']),
    vendorRatingNote: _s(j['vendorRatingNote']),
    vendorNotified: j['vendorNotified'] == true,
    canSend: j['canSend'] == true,
    canApproveQuote: j['canApproveQuote'] == true,
    canRejectQuote: j['canRejectQuote'] == true,
    canVerify: j['canVerify'] == true,
    canSendBack: j['canSendBack'] == true,
    canCancel: j['canCancel'] == true,
    canManageLink: j['canManageLink'] == true,
    canRateVendor: j['canRateVendor'] == true,
    needsApprover: j['needsApprover'] == true,
    needsLandlordApproval: j['needsLandlordApproval'] == true,
    canRecordLandlordApproval: j['canRecordLandlordApproval'] == true,
  );
}

/// Live-only work order API calls. Nothing here touches the offline cache.
class WorkOrderApi {
  WorkOrderApi(this._api);
  final ApiClient _api;

  Json _data(Json body) =>
      body['data'] is Json ? body['data'] as Json : const {};

  List<Json> _rows(Json body) => [
    for (final r in body['data'] as List? ?? const [])
      if (r is Json) r,
  ];

  Future<List<WorkOrder>> listForRequest(String requestId) async => [
    for (final r in _rows(
      await _api.get(
        '/maintenance-requests/${Uri.encodeComponent(requestId)}/work-orders',
      ),
    ))
      WorkOrder.fromJson(r),
  ];

  Future<WorkOrder> create(
    String requestId, {
    required String vendorId,
    required bool quoteRequired,
    required bool send,
    String? instructions,
    int? agreedAmount,
  }) async {
    final trimmedInstructions = instructions?.trim() ?? '';
    return WorkOrder.fromJson(
      _data(
        await _api.post(
          '/maintenance-requests/${Uri.encodeComponent(requestId)}/work-orders',
          body: {
            'vendorId': vendorId,
            'quoteRequired': quoteRequired,
            'send': send,
            if (trimmedInstructions.isNotEmpty)
              'instructions': trimmedInstructions,
            if (!quoteRequired && agreedAmount != null)
              'agreedAmount': agreedAmount,
          },
        ),
      ),
    );
  }

  Future<WorkOrder> get(String id) async => WorkOrder.fromJson(
    _data(await _api.get('/work-orders/${Uri.encodeComponent(id)}')),
  );

  Future<WorkOrder> send(String id) async => WorkOrder.fromJson(
    _data(
      await _api.post(
        '/work-orders/${Uri.encodeComponent(id)}/send',
        body: const {},
      ),
    ),
  );

  Future<WorkOrder> requestLandlordApproval(String id) async =>
      WorkOrder.fromJson(
        _data(
          await _api.post(
            '/work-orders/${Uri.encodeComponent(id)}/request-landlord-approval',
            body: const {},
          ),
        ),
      );

  Future<WorkOrder> approveQuote(String id, {required int quoteTotal}) async =>
      WorkOrder.fromJson(
        _data(
          await _api.post(
            '/work-orders/${Uri.encodeComponent(id)}/approve-quote',
            body: {'quoteTotal': quoteTotal},
          ),
        ),
      );

  Future<WorkOrder> recordLandlordApproval(
    String id, {
    required String decision,
    required String note,
  }) async => WorkOrder.fromJson(
    _data(
      await _api.post(
        '/work-orders/${Uri.encodeComponent(id)}/landlord-approval',
        body: {'decision': decision, 'note': note.trim()},
      ),
    ),
  );

  Future<WorkOrder> rejectQuote(String id, {required String note}) async =>
      WorkOrder.fromJson(
        _data(
          await _api.post(
            '/work-orders/${Uri.encodeComponent(id)}/reject-quote',
            body: {'note': note.trim()},
          ),
        ),
      );

  Future<WorkOrder> sendBack(String id, {required String note}) async =>
      WorkOrder.fromJson(
        _data(
          await _api.post(
            '/work-orders/${Uri.encodeComponent(id)}/send-back',
            body: {'note': note.trim()},
          ),
        ),
      );

  Future<WorkOrder> cancel(String id, {required String reason}) async =>
      WorkOrder.fromJson(
        _data(
          await _api.post(
            '/work-orders/${Uri.encodeComponent(id)}/cancel',
            body: {'reason': reason.trim()},
          ),
        ),
      );

  Future<WorkOrder> verify(
    String id, {
    String? note,
    int? vendorRating,
    String? vendorRatingNote,
  }) async {
    final trimmedNote = note?.trim() ?? '';
    final trimmedRatingNote = vendorRatingNote?.trim() ?? '';
    return WorkOrder.fromJson(
      _data(
        await _api.post(
          '/work-orders/${Uri.encodeComponent(id)}/verify',
          body: {
            if (trimmedNote.isNotEmpty) 'note': trimmedNote,
            'vendorRating': ?vendorRating,
            if (vendorRating != null && trimmedRatingNote.isNotEmpty)
              'vendorRatingNote': trimmedRatingNote,
          },
        ),
      ),
    );
  }

  Future<WorkOrder> rateVendor(
    String id, {
    required int stars,
    String? note,
  }) async {
    final trimmedNote = note?.trim() ?? '';
    return WorkOrder.fromJson(
      _data(
        await _api.put(
          '/work-orders/${Uri.encodeComponent(id)}/rating',
          body: {
            'stars': stars,
            'note': trimmedNote.isEmpty ? null : trimmedNote,
          },
        ),
      ),
    );
  }

  Future<String> getLink(String id) async {
    final data = _data(
      await _api.get('/work-orders/${Uri.encodeComponent(id)}/link'),
    );
    return _s(data['url']) ?? '';
  }

  Future<String> rotateLink(String id) async {
    final data = _data(
      await _api.post(
        '/work-orders/${Uri.encodeComponent(id)}/link/rotate',
        body: const {},
      ),
    );
    return _s(data['url']) ?? '';
  }

  Future<Uint8List> photoBytes(String id, String uploadId) => _api.bytes(
    '/work-orders/${Uri.encodeComponent(id)}/photos/${Uri.encodeComponent(uploadId)}',
  );
}

final workOrderApiProvider = Provider(
  (ref) => WorkOrderApi(ref.watch(apiClientProvider)),
);
