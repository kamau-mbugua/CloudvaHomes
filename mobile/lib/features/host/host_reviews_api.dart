import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';
import 'review_rules.dart';

/// One guest row from the pre-arrival form (`StaffRegistrationView.people`).
class StaffRegistrationPerson {
  const StaffRegistrationPerson({
    required this.id,
    required this.name,
    this.document,
    this.nationality,
    this.idNumber,
    required this.hasPhoto,
  });

  final String id;
  final String name;
  final String? document;
  final String? nationality;
  final String? idNumber;
  final bool hasPhoto;

  factory StaffRegistrationPerson.fromJson(Map<String, dynamic> j) =>
      StaffRegistrationPerson(
        id: (j['id'] as String?) ?? '',
        name: (j['name'] as String?) ?? '',
        document: j['document'] as String?,
        nationality: j['nationality'] as String?,
        idNumber: j['idNumber'] as String?,
        hasPhoto: j['hasPhoto'] == true,
      );
}

/// Pre-arrival registration shown on a booking (`StaffRegistrationView`).
class StaffRegistration {
  const StaffRegistration({
    this.completedAt,
    this.arrivalTime,
    this.carPlate,
    this.rulesAcceptedAt,
    this.people = const [],
  });

  final String? completedAt;
  final String? arrivalTime;
  final String? carPlate;
  final String? rulesAcceptedAt;
  final List<StaffRegistrationPerson> people;

  factory StaffRegistration.fromJson(Map<String, dynamic> j) =>
      StaffRegistration(
        completedAt: j['completedAt'] as String?,
        arrivalTime: j['arrivalTime'] as String?,
        carPlate: j['carPlate'] as String?,
        rulesAcceptedAt: j['rulesAcceptedAt'] as String?,
        people: [
          for (final p in (j['people'] as List? ?? const []))
            if (p is Map<String, dynamic>) StaffRegistrationPerson.fromJson(p),
        ],
      );
}

/// Response from `GET` and `PUT /host/bookings/:id/guest-rating`.
class GuestRatingData {
  const GuestRatingData({
    required this.canRate,
    this.rating,
    this.earlier,
    this.suggestDoNotAccept = false,
  });

  final bool canRate;
  final ({int stars, String? note, String? ratedByName, String? updatedAt})?
  rating;
  final ({double average, int count})? earlier;
  final bool suggestDoNotAccept;

  factory GuestRatingData.fromJson(Map<String, dynamic> j) {
    final rawRating = j['rating'];
    ({int stars, String? note, String? ratedByName, String? updatedAt})? rating;
    if (rawRating is Map<String, dynamic>) {
      final ratedBy = rawRating['ratedBy'];
      rating = (
        stars: (rawRating['stars'] as num?)?.toInt() ?? 0,
        note: rawRating['note'] as String?,
        ratedByName: ratedBy is Map<String, dynamic>
            ? ratedBy['name'] as String?
            : null,
        updatedAt: rawRating['updatedAt'] as String?,
      );
    }

    final rawEarlier = j['earlier'];
    ({double average, int count})? earlier;
    if (rawEarlier is Map<String, dynamic> &&
        rawEarlier['average'] is num &&
        rawEarlier['count'] is num) {
      earlier = (
        average: (rawEarlier['average'] as num).toDouble(),
        count: (rawEarlier['count'] as num).toInt(),
      );
    }

    return GuestRatingData(
      canRate: j['canRate'] == true,
      rating: rating,
      earlier: earlier,
      suggestDoNotAccept: j['suggestDoNotAccept'] == true,
    );
  }
}

/// One guest review from `GET /host/listings/:id/reviews`.
class HostListingReview {
  const HostListingReview({
    required this.id,
    required this.bookingId,
    required this.bookingCode,
    required this.guestFirstName,
    required this.month,
    required this.cleanliness,
    required this.accuracy,
    required this.location,
    required this.value,
    required this.overall,
    this.comment,
    this.hostReply,
    required this.moderationState,
    this.reportReason,
    this.reportedAt,
    this.decisionNote,
  });

  final String id;
  final String bookingId;
  final String bookingCode;
  final String guestFirstName;
  final String month;
  final int cleanliness;
  final int accuracy;
  final int location;
  final int value;
  final double overall;
  final String? comment;
  final String? hostReply;
  final String moderationState;
  final String? reportReason;
  final String? reportedAt;
  final String? decisionNote;

  factory HostListingReview.fromJson(Map<String, dynamic> j) =>
      HostListingReview(
        id: (j['id'] as String?) ?? '',
        bookingId: (j['bookingId'] as String?) ?? '',
        bookingCode: (j['bookingCode'] as String?) ?? '',
        guestFirstName: (j['guestFirstName'] as String?) ?? '',
        month: (j['month'] as String?) ?? '',
        cleanliness: (j['cleanliness'] as num?)?.toInt() ?? 0,
        accuracy: (j['accuracy'] as num?)?.toInt() ?? 0,
        location: (j['location'] as num?)?.toInt() ?? 0,
        value: (j['value'] as num?)?.toInt() ?? 0,
        overall: (j['overall'] as num?)?.toDouble() ?? 0,
        comment: j['comment'] as String?,
        hostReply: j['hostReply'] as String?,
        moderationState: (j['moderationState'] as String?) ?? 'NONE',
        reportReason: j['reportReason'] as String?,
        reportedAt: j['reportedAt'] as String?,
        decisionNote: j['decisionNote'] as String?,
      );
}

/// Response from `GET /host/listings/:id/reviews`.
class HostListingReviews {
  const HostListingReviews({
    required this.count,
    this.average,
    this.items = const [],
  });

  final int count;
  final double? average;
  final List<HostListingReview> items;

  factory HostListingReviews.fromJson(Map<String, dynamic> j) =>
      HostListingReviews(
        count: (j['count'] as num?)?.toInt() ?? 0,
        average: (j['average'] as num?)?.toDouble(),
        items: [
          for (final item in (j['items'] as List? ?? const []))
            if (item is Map<String, dynamic>) HostListingReview.fromJson(item),
        ],
      );
}

final hostReviewsApiProvider = Provider<HostReviewsApi>(
  (ref) => HostReviewsApi(ref.watch(apiClientProvider)),
);

final hostGuestRatingProvider = FutureProvider.autoDispose
    .family<GuestRatingData, String>(
      (ref, bookingId) =>
          ref.watch(hostReviewsApiProvider).guestRating(bookingId),
    );

final hostListingReviewsProvider = FutureProvider.autoDispose
    .family<HostListingReviews, String>(
      (ref, listingId) =>
          ref.watch(hostReviewsApiProvider).listingReviews(listingId),
    );

/// Live-only client for pre-arrival registration details, private guest ratings, and listing
/// reviews. Never writes to the offline cache.
class HostReviewsApi {
  HostReviewsApi(this._api);
  final ApiClient _api;

  Future<StaffRegistration?> fullRegistration(String bookingId) async {
    final res = await _api.get(
      '/host/bookings/$bookingId/registration',
      query: const {'ids': 'full'},
    );
    final data = res['data'];
    return data is Map<String, dynamic>
        ? StaffRegistration.fromJson(data)
        : null;
  }

  Future<Uint8List> registrationPhoto(String bookingId, String personId) =>
      _api.bytes('/host/bookings/$bookingId/registration/photos/$personId');

  Future<GuestRatingData> guestRating(String bookingId) async {
    final res = await _api.get('/host/bookings/$bookingId/guest-rating');
    final data = res['data'];
    return GuestRatingData.fromJson(
      data is Map<String, dynamic> ? data : const {},
    );
  }

  Future<GuestRatingData> saveGuestRating(
    String bookingId, {
    required int stars,
    required String note,
  }) async {
    final res = await _api.put(
      '/host/bookings/$bookingId/guest-rating',
      body: guestRatingBody(stars, note),
    );
    final data = res['data'];
    return GuestRatingData.fromJson(
      data is Map<String, dynamic> ? data : const {},
    );
  }

  Future<HostListingReviews> listingReviews(String listingId) async {
    final res = await _api.get('/host/listings/$listingId/reviews');
    final data = res['data'];
    return HostListingReviews.fromJson(
      data is Map<String, dynamic> ? data : const {},
    );
  }

  Future<void> replyToReview(String reviewId, String text) async {
    await _api.put('/host/reviews/$reviewId/reply', body: replyBody(text));
  }

  Future<void> reportReview(
    String reviewId, {
    required String reason,
    required String note,
  }) async {
    await _api.post(
      '/host/reviews/$reviewId/report',
      body: reportBody(reason, note),
    );
  }
}
