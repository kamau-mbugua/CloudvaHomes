import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../../core/api/api_client.dart';
import '../../../core/providers.dart';
import '../staff_api.dart';
import '../staff_models.dart';
import 'gate_rules.dart';

String? _s(Object? v) => v is String ? v : null;
int _i(Object? v) =>
    v is num ? v.toInt() : (v is String ? int.tryParse(v) ?? 0 : 0);
int? _ni(Object? v) =>
    v is num ? v.toInt() : (v is String ? int.tryParse(v) : null);

class GateProperty {
  GateProperty({
    required this.id,
    required this.name,
    required this.visitorPassesEnabled,
  });

  final String id;
  final String name;
  final bool visitorPassesEnabled;

  factory GateProperty.fromJson(Json j) => GateProperty(
    id: _s(j['id']) ?? '',
    name: _s(j['name']) ?? '',
    visitorPassesEnabled: j['visitorPassesEnabled'] == true,
  );
}

class GateRepeatSchedule {
  GateRepeatSchedule({
    required this.days,
    required this.from,
    required this.to,
    required this.label,
  });

  final List<int> days;
  final String from;
  final String to;
  final String label;

  factory GateRepeatSchedule.fromJson(Json j) => GateRepeatSchedule(
    days: [
      for (final d in j['days'] as List? ?? const [])
        if (d is num) d.toInt(),
    ],
    from: _s(j['from']) ?? '',
    to: _s(j['to']) ?? '',
    label: _s(j['label']) ?? '',
  );
}

class GateCheckPass {
  GateCheckPass({
    required this.id,
    required this.kind,
    this.repeat,
    required this.visitorName,
    required this.visitorPhoneMasked,
    required this.unitNumber,
    required this.residentFirstName,
    required this.validFrom,
    required this.validTo,
    required this.entriesUsed,
    this.entriesUsedToday,
    required this.maxEntries,
    required this.entriesLeft,
  });

  final String id;
  final String kind;
  final GateRepeatSchedule? repeat;
  final String visitorName;
  final String visitorPhoneMasked;
  final String unitNumber;
  final String residentFirstName;
  final String validFrom;
  final String validTo;
  final int entriesUsed;
  final int? entriesUsedToday;
  final int maxEntries;
  final int entriesLeft;

  factory GateCheckPass.fromJson(Json j) => GateCheckPass(
    id: _s(j['id']) ?? '',
    kind: _s(j['kind']) ?? 'ONE_OFF',
    repeat: j['repeat'] is Json
        ? GateRepeatSchedule.fromJson(j['repeat'] as Json)
        : null,
    visitorName: _s(j['visitorName']) ?? '',
    visitorPhoneMasked: _s(j['visitorPhoneMasked']) ?? '',
    unitNumber: _s(j['unitNumber']) ?? '',
    residentFirstName: _s(j['residentFirstName']) ?? '',
    validFrom: _s(j['validFrom']) ?? '',
    validTo: _s(j['validTo']) ?? '',
    entriesUsed: _i(j['entriesUsed']),
    entriesUsedToday: _ni(j['entriesUsedToday']),
    maxEntries: _i(j['maxEntries']),
    entriesLeft: _i(j['entriesLeft']),
  );
}

class GateCheckResult {
  GateCheckResult({required this.verdict, this.pass});

  final String verdict;
  final GateCheckPass? pass;

  factory GateCheckResult.fromJson(Json j) => GateCheckResult(
    verdict: _s(j['verdict']) ?? 'NOT_FOUND',
    pass: j['pass'] is Json ? GateCheckPass.fromJson(j['pass'] as Json) : null,
  );
}

class GateInsideItem {
  GateInsideItem({
    required this.entryId,
    required this.source,
    this.visitorPassId,
    this.walkInId,
    required this.visitorName,
    required this.unitNumber,
    this.residentFirstName,
    this.plate,
    required this.enteredAt,
  });

  final String entryId;
  final String source;
  final String? visitorPassId;
  final String? walkInId;
  final String visitorName;
  final String unitNumber;
  final String? residentFirstName;
  final String? plate;
  final String enteredAt;

  factory GateInsideItem.fromJson(Json j) => GateInsideItem(
    entryId: _s(j['entryId']) ?? '',
    source: _s(j['source']) ?? 'PASS',
    visitorPassId: _s(j['visitorPassId']),
    walkInId: _s(j['walkInId']),
    visitorName: _s(j['visitorName']) ?? '',
    unitNumber: _s(j['unitNumber']) ?? '',
    residentFirstName: _s(j['residentFirstName']),
    plate: _s(j['plate']),
    enteredAt: _s(j['enteredAt']) ?? '',
  );
}

class GateUnitOption {
  GateUnitOption({
    required this.id,
    required this.number,
    required this.hasResidents,
  });

  final String id;
  final String number;
  final bool hasResidents;

  factory GateUnitOption.fromJson(Json j) => GateUnitOption(
    id: _s(j['id']) ?? '',
    number: _s(j['number']) ?? '',
    hasResidents: j['hasResidents'] == true,
  );
}

class GateWalkIn {
  GateWalkIn({
    required this.id,
    required this.propertyId,
    required this.unitId,
    required this.unitNumber,
    required this.visitorName,
    this.plate,
    this.reason,
    required this.status,
    required this.statusLabel,
    this.decidedBy,
    this.decidedAt,
    required this.askedAt,
    this.entryEventId,
    required this.noticesSent,
    required this.secondsUntilGuardCanDecide,
    required this.canGuardDecide,
    required this.canEnter,
    required this.hasPhoto,
    this.photoUploadId,
    required this.createdAt,
  });

  final String id;
  final String propertyId;
  final String unitId;
  final String unitNumber;
  final String visitorName;
  final String? plate;
  final String? reason;
  final String status;
  final String statusLabel;
  final String? decidedBy;
  final String? decidedAt;
  final String askedAt;
  final String? entryEventId;
  final int noticesSent;
  final int secondsUntilGuardCanDecide;
  final bool canGuardDecide;
  final bool canEnter;
  final bool hasPhoto;
  final String? photoUploadId;
  final String createdAt;

  factory GateWalkIn.fromJson(Json j) {
    final unit = j['unit'] is Json ? j['unit'] as Json : const <Json, Object>{};
    return GateWalkIn(
      id: _s(j['id']) ?? '',
      propertyId: _s(j['propertyId']) ?? '',
      unitId: _s(unit['id']) ?? '',
      unitNumber: _s(unit['number']) ?? '',
      visitorName: _s(j['visitorName']) ?? '',
      plate: _s(j['plate']),
      reason: _s(j['reason']),
      status: _s(j['status']) ?? 'PENDING',
      statusLabel: _s(j['statusLabel']) ?? '',
      decidedBy: _s(j['decidedBy']),
      decidedAt: _s(j['decidedAt']),
      askedAt: _s(j['askedAt']) ?? '',
      entryEventId: _s(j['entryEventId']),
      noticesSent: _i(j['noticesSent']),
      secondsUntilGuardCanDecide: _i(j['secondsUntilGuardCanDecide']),
      canGuardDecide: j['canGuardDecide'] == true,
      canEnter: j['canEnter'] == true,
      hasPhoto: j['hasPhoto'] == true,
      photoUploadId: _s(j['photoUploadId']),
      createdAt: _s(j['createdAt']) ?? '',
    );
  }
}

class GateWalkInsMeta {
  GateWalkInsMeta({
    required this.visitorPhotos,
    required this.visitorPhotoDays,
  });

  final bool visitorPhotos;
  final int visitorPhotoDays;

  factory GateWalkInsMeta.fromJson(Json j) => GateWalkInsMeta(
    visitorPhotos: j['visitorPhotos'] == true,
    visitorPhotoDays: _ni(j['visitorPhotoDays']) ?? defaultVisitorPhotoDays,
  );
}

class GateWalkInsResponse {
  GateWalkInsResponse({required this.data, required this.meta});

  final List<GateWalkIn> data;
  final GateWalkInsMeta meta;

  factory GateWalkInsResponse.fromJson(Json j) => GateWalkInsResponse(
    data: [
      for (final r in j['data'] as List? ?? const [])
        if (r is Json) GateWalkIn.fromJson(r),
    ],
    meta: j['meta'] is Json
        ? GateWalkInsMeta.fromJson(j['meta'] as Json)
        : GateWalkInsMeta(
            visitorPhotos: false,
            visitorPhotoDays: defaultVisitorPhotoDays,
          ),
  );
}

/// Live-only gate API calls. Nothing here touches the offline cache.
class GateApi {
  GateApi(this._api, this._staff);
  final ApiClient _api;
  final StaffApi _staff;

  Json _data(Json body) =>
      body['data'] is Json ? body['data'] as Json : const {};

  List<Json> _rows(Json body) => [
    for (final r in body['data'] as List? ?? const [])
      if (r is Json) r,
  ];

  Future<List<GateProperty>> enabledProperties() async => [
    for (final r in await _staff.propertyRows())
      if (r['visitorPassesEnabled'] == true) GateProperty.fromJson(r),
  ];

  Future<GateCheckResult> check({
    required String propertyId,
    String? code,
    String? qrToken,
  }) async {
    final body = <JsonEntry>[
      MapEntry('propertyId', propertyId),
      if (code != null && code.isNotEmpty) MapEntry('code', code),
      if (qrToken != null && qrToken.isNotEmpty) MapEntry('qrToken', qrToken),
    ];
    return GateCheckResult.fromJson(
      _data(await _api.post('/gate/check', body: Map.fromEntries(body))),
    );
  }

  Future<void> recordPassEntry(String passId, {String? plate}) async {
    final trimmed = plate?.trim() ?? '';
    await _api.post(
      '/gate/passes/${Uri.encodeComponent(passId)}/entry',
      body: {if (trimmed.isNotEmpty) 'plate': trimmed},
    );
  }

  Future<void> recordExit(String entryId) async {
    await _api.post(
      '/gate/events/${Uri.encodeComponent(entryId)}/exit',
      body: const {},
    );
  }

  Future<List<GateInsideItem>> inside(String propertyId) async => [
    for (final r in _rows(
      await _api.get('/gate/inside', query: {'propertyId': propertyId}),
    ))
      GateInsideItem.fromJson(r),
  ];

  Future<List<GateUnitOption>> units(String propertyId) async => [
    for (final r in _rows(
      await _api.get('/gate/units', query: {'propertyId': propertyId}),
    ))
      GateUnitOption.fromJson(r),
  ];

  Future<GateWalkInsResponse> walkIns(String propertyId) async =>
      GateWalkInsResponse.fromJson(
        await _api.get('/gate/walk-ins', query: {'propertyId': propertyId}),
      );

  Future<GateWalkIn> createWalkIn({
    required String propertyId,
    required String unitId,
    required String visitorName,
    String? visitorPhone,
    String? plate,
    String? reason,
    String? photoUploadId,
  }) async {
    final phone = visitorPhone?.trim() ?? '';
    final cleanPlate = plate?.trim() ?? '';
    final cleanReason = reason?.trim() ?? '';
    final photoId = photoUploadId?.trim() ?? '';
    return GateWalkIn.fromJson(
      _data(
        await _api.post(
          '/gate/walk-ins',
          body: {
            'propertyId': propertyId,
            'unitId': unitId,
            'visitorName': visitorName.trim(),
            if (phone.isNotEmpty) 'visitorPhone': phone,
            if (cleanPlate.isNotEmpty) 'plate': cleanPlate,
            if (cleanReason.isNotEmpty) 'reason': cleanReason,
            if (photoId.isNotEmpty) 'photoUploadId': photoId,
          },
        ),
      ),
    );
  }

  Future<void> decideWalkIn(String id, {required bool admit}) async {
    await _api.post(
      '/gate/walk-ins/${Uri.encodeComponent(id)}/decide',
      body: {'admit': admit},
    );
  }

  Future<void> recordWalkInEntry(String id) async {
    await _api.post(
      '/gate/walk-ins/${Uri.encodeComponent(id)}/entry',
      body: const {},
    );
  }

  Future<Uint8List> uploadPhotoBytes(String uploadId) =>
      _api.bytes('/uploads/${Uri.encodeComponent(uploadId)}/content');
}

typedef JsonEntry = MapEntry<String, Object?>;

final gateApiProvider = Provider(
  (ref) => GateApi(ref.watch(apiClientProvider), ref.watch(staffApiProvider)),
);

/// Per-user storage for the chosen gate property (`gate.property.<userId>`).
String gatePropertyKey(String userId) => 'gate.property.$userId';

abstract class GatePropertyStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
}

class SecureGatePropertyStore implements GatePropertyStore {
  const SecureGatePropertyStore([this._storage = const FlutterSecureStorage()]);

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read(String key) async {
    try {
      return await _storage.read(key: key);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> write(String key, String value) async {
    try {
      await _storage.write(key: key, value: value);
    } catch (_) {
      // Choice applies for this run only.
    }
  }
}

final gatePropertyStoreProvider = Provider<GatePropertyStore>(
  (_) => const SecureGatePropertyStore(),
);
