import 'host_reviews_api.dart' show StaffRegistration;

/// Converts a minor-units string (e.g. `"200000"`) to whole shillings text (`"2000"`).
String fromHostMinor(String minor) {
  final parsed = int.tryParse(minor.trim()) ?? 0;
  return (parsed ~/ 100).toString();
}

/// Parses whole-shilling user input (`"2000"` or `"2,000"`) into a minor-units string (`"200000"`).
/// Returns `null` when non-whole shillings (e.g. `"2000.50"`) or invalid.
String? toHostMinorString(String kesInput, {bool allowZero = false}) {
  final clean = kesInput.trim().replaceAll(',', '').replaceAll(' ', '');
  if (clean.isEmpty) return null;
  if (!RegExp(r'^\d+$').hasMatch(clean)) return null;
  final whole = int.tryParse(clean);
  if (whole == null) return null;
  if (!allowZero && whole <= 0) return null;
  if (allowZero && whole < 0) return null;
  return (whole * 100).toString();
}

int hostMinorToInt(Object? raw) => switch (raw) {
  int i => i,
  num n => n.round(),
  String s => int.tryParse(s) ?? 0,
  _ => 0,
};

const commonHostAmenities = <String>[
  'Wi-Fi',
  'Kitchen',
  'Free parking',
  'Air conditioning',
  'Washing machine',
  'TV',
  'Hot water',
  'Workspace',
  'Pool',
  'Gym',
  'Balcony',
  'Generator / Backup power',
  '24h Security',
  'Elevator',
];

class StayPaymentRule {
  const StayPaymentRule({
    required this.kind,
    this.depositPercent = 50,
    this.balanceDueDaysBefore = 0,
  });

  final String kind; // FULL_UPFRONT | DEPOSIT | ON_ARRIVAL
  final int depositPercent;
  final int balanceDueDaysBefore;

  factory StayPaymentRule.fromJson(Map<String, dynamic> j) => StayPaymentRule(
    kind: (j['kind'] as String?) ?? 'FULL_UPFRONT',
    depositPercent: (j['depositPercent'] as num?)?.toInt() ?? 50,
    balanceDueDaysBefore: (j['balanceDueDaysBefore'] as num?)?.toInt() ?? 0,
  );

  Map<String, Object?> toJson() => switch (kind) {
    'DEPOSIT' => {
      'kind': 'DEPOSIT',
      'depositPercent': depositPercent,
      'balanceDueDaysBefore': balanceDueDaysBefore,
    },
    'ON_ARRIVAL' => {'kind': 'ON_ARRIVAL'},
    _ => {'kind': 'FULL_UPFRONT'},
  };
}

class StayCancelRule {
  const StayCancelRule({
    required this.kind,
    this.fullRefundDays = 5,
    this.partialRefundDays = 1,
    this.partialPercent = 50,
  });

  final String kind; // FLEXIBLE | MODERATE | STRICT | CUSTOM
  final int fullRefundDays;
  final int partialRefundDays;
  final int partialPercent;

  factory StayCancelRule.fromJson(Map<String, dynamic> j) => StayCancelRule(
    kind: (j['kind'] as String?) ?? 'MODERATE',
    fullRefundDays: (j['fullRefundDays'] as num?)?.toInt() ?? 5,
    partialRefundDays: (j['partialRefundDays'] as num?)?.toInt() ?? 1,
    partialPercent: (j['partialPercent'] as num?)?.toInt() ?? 50,
  );

  Map<String, Object?> toJson() => switch (kind) {
    'CUSTOM' => {
      'kind': 'CUSTOM',
      'fullRefundDays': fullRefundDays,
      'partialRefundDays': partialRefundDays,
      'partialPercent': partialPercent,
    },
    'FLEXIBLE' => {'kind': 'FLEXIBLE'},
    'STRICT' => {'kind': 'STRICT'},
    _ => {'kind': 'MODERATE'},
  };
}

class StayRules {
  const StayRules({
    this.bookingMode = 'INSTANT',
    this.payment = const StayPaymentRule(kind: 'FULL_UPFRONT'),
    this.cancellation = const StayCancelRule(kind: 'MODERATE'),
  });

  final String bookingMode; // INSTANT | REQUEST
  final StayPaymentRule payment;
  final StayCancelRule cancellation;

  /// Reads the API's rules (backend rules/terms.ts StayRules: flat `payWhen`, `cancellation`
  /// strings), or a partial listing override; gaps fall back to the defaults.
  factory StayRules.fromJson(Map<String, dynamic> j) {
    final payWhen = j['payWhen'] as String?;
    final balanceBefore = j['balanceDue'] == 'BEFORE_CHECKIN';
    final cancel = (j['cancellation'] as String?) ?? 'MODERATE';
    return StayRules(
      bookingMode: (j['bookingMode'] as String?) ?? 'INSTANT',
      payment: switch (payWhen) {
        'DEPOSIT' => StayPaymentRule(
          kind: 'DEPOSIT',
          depositPercent: (j['depositPercent'] as num?)?.toInt() ?? 50,
          balanceDueDaysBefore: balanceBefore
              ? (j['balanceDaysBefore'] as num?)?.toInt() ?? 0
              : 0,
        ),
        'ON_ARRIVAL' => const StayPaymentRule(kind: 'ON_ARRIVAL'),
        _ => const StayPaymentRule(kind: 'FULL_UPFRONT'),
      },
      cancellation: cancel == 'CUSTOM'
          ? StayCancelRule(
              kind: 'CUSTOM',
              fullRefundDays: (j['customFullRefundDays'] as num?)?.toInt() ?? 5,
              partialPercent: (j['customLatePercent'] as num?)?.toInt() ?? 50,
            )
          : StayCancelRule(kind: cancel),
    );
  }

  /// The API's rules shape. A custom policy is "full refund if cancelled at least
  /// [StayCancelRule.fullRefundDays] days before, otherwise [StayCancelRule.partialPercent]%".
  Map<String, Object?> toJson() {
    final isDeposit = payment.kind == 'DEPOSIT';
    final isCustom = cancellation.kind == 'CUSTOM';
    return {
      'bookingMode': bookingMode,
      'payWhen': switch (payment.kind) {
        'DEPOSIT' => 'DEPOSIT',
        'ON_ARRIVAL' => 'ON_ARRIVAL',
        _ => 'FULL',
      },
      'depositPercent': isDeposit ? payment.depositPercent : null,
      'depositFixed': null,
      'balanceDue': isDeposit && payment.balanceDueDaysBefore > 0
          ? 'BEFORE_CHECKIN'
          : 'ON_ARRIVAL',
      'balanceDaysBefore': isDeposit ? payment.balanceDueDaysBefore : 0,
      'cancellation': cancellation.kind,
      'customFullRefundDays': isCustom ? cancellation.fullRefundDays : null,
      'customLatePercent': isCustom ? cancellation.partialPercent : null,
    };
  }
}

class HostSite {
  const HostSite({
    required this.slug,
    required this.published,
    required this.businessName,
    required this.about,
    required this.logoUploadId,
    required this.logoUrl,
    required this.contactPhone,
    required this.whatsappPhone,
    required this.rules,
    required this.houseRules,
    required this.checkInTime,
    required this.checkOutTime,
    required this.address,
    this.guestCanPay,
    this.themePreset = 'forest',
    this.brandColor,
    this.legal = const {},
  });

  final String? slug;
  final bool published;
  final String? businessName;
  final String? about;
  final String? logoUploadId;
  final String? logoUrl;
  final String? contactPhone;
  final String? whatsappPhone;
  final StayRules rules;
  final String? houseRules;
  final String checkInTime;
  final String checkOutTime;
  final String? address;

  /// Whether guests have a way to pay (paybill/till or M-Pesa prompt); null when unknown.
  final bool? guestCanPay;

  /// The booking site's look: one of [siteThemePresets], or the host's own colour.
  final String themePreset;
  final String? brandColor;

  /// terms, termsOfUse, privacy — each the host's text or the starter text.
  final Map<String, HostLegalPage> legal;

  factory HostSite.fromJson(Map<String, dynamic> j) => HostSite(
    slug: j['slug'] as String?,
    published: j['published'] == true,
    businessName: j['businessName'] as String?,
    about: j['about'] as String?,
    logoUploadId: j['logoUploadId'] as String?,
    logoUrl: j['logoUrl'] as String?,
    contactPhone: j['contactPhone'] as String?,
    whatsappPhone: j['whatsappPhone'] as String?,
    rules: j['rules'] is Map<String, dynamic>
        ? StayRules.fromJson(j['rules'] as Map<String, dynamic>)
        : const StayRules(),
    houseRules: j['houseRules'] as String?,
    checkInTime: (j['checkInTime'] as String?) ?? '14:00',
    checkOutTime: (j['checkOutTime'] as String?) ?? '11:00',
    address: j['address'] as String?,
    guestCanPay: j['guestPayments'] is Map<String, dynamic>
        ? (j['guestPayments']['paybill'] == true ||
              j['guestPayments']['mpesaPrompt'] == true)
        : null,
    themePreset: (j['theme'] as Map?)?['preset'] as String? ?? 'forest',
    brandColor: (j['theme'] as Map?)?['brandColor'] as String?,
    legal: {
      if (j['legal'] is Map)
        for (final e in (j['legal'] as Map).entries)
          if (e.value is Map)
            e.key as String: HostLegalPage.fromJson(e.value as Map),
    },
  );
}

/// One legal page of the booking site (Markdown). [isDefault] = still the starter text.
class HostLegalPage {
  const HostLegalPage({
    required this.text,
    required this.isDefault,
    required this.starter,
  });
  final String text;
  final bool isDefault;
  final String starter;

  factory HostLegalPage.fromJson(Map j) => HostLegalPage(
    text: j['text'] as String? ?? '',
    isDefault: j['isDefault'] == true,
    starter: j['starter'] as String? ?? '',
  );
}

/// The legal pages, in order: key in [HostSite.legal], title, field to save, path on the site.
const siteLegalPages = [
  (
    key: 'terms',
    title: 'Terms and Conditions',
    field: 'termsText',
    path: '/terms',
  ),
  (
    key: 'termsOfUse',
    title: 'Terms of Use',
    field: 'termsOfUseText',
    path: '/terms-of-use',
  ),
  (
    key: 'privacy',
    title: 'Privacy Policy',
    field: 'privacyText',
    path: '/privacy',
  ),
];

/// Booking site themes — the same six as the web (`frontend/src/site/theme.ts`).
const siteThemePresets = [
  (key: 'forest', label: 'Forest', accent: 0xFF1F4D3A),
  (key: 'ocean', label: 'Ocean', accent: 0xFF0E6E8C),
  (key: 'sunset', label: 'Sunset', accent: 0xFFB4400B),
  (key: 'terracotta', label: 'Terracotta', accent: 0xFFA14B2C),
  (key: 'plum', label: 'Plum', accent: 0xFF6B2F6B),
  (key: 'charcoal', label: 'Charcoal', accent: 0xFF27272A),
];

bool isHexColor(String v) => RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(v);

/// What to save for a legal page: null keeps (or goes back to) the starter text.
String? legalPayload(String text, String starter) {
  final t = text.trim();
  return t.isEmpty || t == starter.trim() ? null : t;
}

/// Warning for site settings when guests have nothing to pay with but the host asks for money
/// upfront (those bookings are held for 2 hours, then released). Null = nothing to warn about.
String? guestPaymentWarning(bool? guestCanPay, String paymentKind) {
  if (guestCanPay != false || paymentKind == 'ON_ARRIVAL') return null;
  return "Guests can't pay you yet. Add an M-Pesa paybill or till so guests can pay "
      'when they book. Until then, bookings that need payment upfront are held for '
      '2 hours and then released.';
}

class ListingPhoto {
  const ListingPhoto({
    required this.id,
    required this.uploadId,
    required this.url,
    required this.position,
    this.caption,
  });

  final String id;
  final String uploadId;
  final String url;
  final int position;
  final String? caption;

  factory ListingPhoto.fromJson(Map<String, dynamic> j) => ListingPhoto(
    id: j['id'] as String,
    uploadId: j['uploadId'] as String,
    url: (j['url'] as String?) ?? '/uploads/${j['uploadId']}/content',
    position: (j['position'] as num?)?.toInt() ?? 0,
    caption: j['caption'] as String?,
  );
}

class SpecialPrice {
  const SpecialPrice({
    required this.id,
    required this.fromDate,
    required this.toDate,
    required this.nightlyPrice,
    this.label,
  });

  final String id;
  final String fromDate;
  final String toDate;
  final String nightlyPrice;
  final String? label;

  factory SpecialPrice.fromJson(Map<String, dynamic> j) => SpecialPrice(
    id: (j['id'] as String?) ?? '',
    fromDate: j['fromDate'] as String,
    toDate: j['toDate'] as String,
    nightlyPrice: j['nightlyPrice'].toString(),
    label: j['label'] as String?,
  );
}

class SeasonRule {
  const SeasonRule({
    required this.id,
    required this.name,
    required this.fromDay,
    required this.toDay,
    this.nightlyPrice,
    this.adjustBps,
    this.minNights,
    this.maxNights,
    this.checkInDays = const [],
  });

  final String id;
  final String name;
  final String fromDay;
  final String toDay;
  final int? nightlyPrice;
  final int? adjustBps;
  final int? minNights;
  final int? maxNights;
  final List<int> checkInDays;

  factory SeasonRule.fromJson(Map<String, dynamic> j) => SeasonRule(
    id: (j['id'] as String?) ?? '',
    name: (j['name'] as String?) ?? '',
    fromDay: (j['fromDay'] as String?) ?? '',
    toDay: (j['toDay'] as String?) ?? '',
    nightlyPrice: j['nightlyPrice'] == null
        ? null
        : hostMinorToInt(j['nightlyPrice']),
    adjustBps: (j['adjustBps'] as num?)?.toInt(),
    minNights: (j['minNights'] as num?)?.toInt(),
    maxNights: (j['maxNights'] as num?)?.toInt(),
    checkInDays: [
      for (final d in (j['checkInDays'] as List? ?? const []))
        if (d is num) d.toInt(),
    ],
  );
}

class HostListing {
  const HostListing({
    required this.id,
    required this.unitId,
    required this.unitNumber,
    required this.propertyId,
    required this.propertyCode,
    required this.propertyName,
    this.propertyLocation,
    required this.title,
    this.description,
    required this.bedrooms,
    required this.bathrooms,
    required this.maxGuests,
    required this.amenities,
    this.area,
    this.checkInInstructions,
    required this.nightlyPrice,
    this.weekendPrice,
    required this.cleaningFee,
    required this.weeklyDiscountBps,
    required this.monthlyDiscountBps,
    required this.minNights,
    this.maxNights,
    this.checkInFrom,
    this.checkOutBy,
    required this.published,
    this.rulesOverride,
    this.coverUploadId,
    required this.photos,
    required this.specialPrices,
    this.seasons = const [],
  });

  final String id;
  final String unitId;
  final String unitNumber;
  final String propertyId;
  final String propertyCode;
  final String propertyName;
  final String? propertyLocation;
  final String title;
  final String? description;
  final int bedrooms;
  final int bathrooms;
  final int maxGuests;
  final List<String> amenities;
  final String? area;
  final String? checkInInstructions;
  final String nightlyPrice;
  final String? weekendPrice;
  final String cleaningFee;
  final int weeklyDiscountBps;
  final int monthlyDiscountBps;
  final int minNights;

  /// Longest stay in nights; null = no limit.
  final int? maxNights;

  /// "HH:MM"; null = not said.
  final String? checkInFrom;
  final String? checkOutBy;
  final bool published;
  final StayRules? rulesOverride;
  final String? coverUploadId;
  final List<ListingPhoto> photos;
  final List<SpecialPrice> specialPrices;
  final List<SeasonRule> seasons;

  int get nightlyPriceCents => hostMinorToInt(nightlyPrice);

  factory HostListing.fromJson(Map<String, dynamic> j) {
    final unit = j['unit'] as Map<String, dynamic>? ?? const {};
    final prop = j['property'] as Map<String, dynamic>? ?? const {};
    return HostListing(
      id: j['id'] as String,
      unitId: (unit['id'] as String?) ?? '',
      unitNumber: (unit['number'] as String?) ?? '',
      propertyId: (prop['id'] as String?) ?? '',
      propertyCode: (prop['code'] as String?) ?? '',
      propertyName: (prop['name'] as String?) ?? '',
      propertyLocation: prop['location'] as String?,
      title: (j['title'] as String?) ?? '',
      description: j['description'] as String?,
      bedrooms: (j['bedrooms'] as num?)?.toInt() ?? 1,
      bathrooms: (j['bathrooms'] as num?)?.toInt() ?? 1,
      maxGuests: (j['maxGuests'] as num?)?.toInt() ?? 2,
      amenities: [
        for (final a in (j['amenities'] as List? ?? const [])) a.toString(),
      ],
      area: j['area'] as String?,
      checkInInstructions: j['checkInInstructions'] as String?,
      nightlyPrice: (j['nightlyPrice'] ?? '0').toString(),
      weekendPrice: j['weekendPrice']?.toString(),
      cleaningFee: (j['cleaningFee'] ?? '0').toString(),
      weeklyDiscountBps: (j['weeklyDiscountBps'] as num?)?.toInt() ?? 0,
      monthlyDiscountBps: (j['monthlyDiscountBps'] as num?)?.toInt() ?? 0,
      minNights: (j['minNights'] as num?)?.toInt() ?? 1,
      maxNights: (j['maxNights'] as num?)?.toInt(),
      checkInFrom: j['checkInFrom'] as String?,
      checkOutBy: j['checkOutBy'] as String?,
      published: j['published'] == true,
      rulesOverride: j['rulesOverride'] is Map<String, dynamic>
          ? StayRules.fromJson(j['rulesOverride'] as Map<String, dynamic>)
          : null,
      coverUploadId: j['coverUploadId'] as String?,
      photos: [
        for (final p in (j['photos'] as List? ?? const []))
          if (p is Map<String, dynamic>) ListingPhoto.fromJson(p),
      ],
      specialPrices: [
        for (final sp in (j['specialPrices'] as List? ?? const []))
          if (sp is Map<String, dynamic>) SpecialPrice.fromJson(sp),
      ],
      seasons: [
        for (final s in (j['seasons'] as List? ?? const []))
          if (s is Map<String, dynamic>) SeasonRule.fromJson(s),
      ],
    );
  }
}

class HostBookingLine {
  const HostBookingLine({
    required this.id,
    required this.kind,
    this.date,
    required this.label,
    required this.amountCents,
  });

  final String id;
  final String kind;
  final String? date;
  final String label;
  final int amountCents;

  factory HostBookingLine.fromJson(Map<String, dynamic> j) => HostBookingLine(
    id: (j['id'] as String?) ?? '',
    kind: (j['kind'] as String?) ?? 'NIGHT',
    date: j['date'] as String?,
    label: (j['label'] as String?) ?? '',
    amountCents: hostMinorToInt(j['amount']),
  );
}

class HostPayment {
  const HostPayment({
    required this.id,
    this.number = '',
    required this.kind,
    required this.method,
    required this.amountCents,
    this.reference,
    this.note,
    required this.paidAt,
    this.voidedAt,
    this.voidReason,
  });

  final String id;

  /// The receipt number, e.g. SRC-2026-000006.
  final String number;
  final String kind; // PAYMENT | REFUND
  final String method;
  final int amountCents;
  final String? reference;
  final String? note;
  final String paidAt;
  final String? voidedAt;
  final String? voidReason;

  /// A payment that stands has a receipt to preview, send and download.
  bool get hasReceipt => kind == 'PAYMENT' && voidedAt == null;

  factory HostPayment.fromJson(Map<String, dynamic> j) => HostPayment(
    id: (j['id'] as String?) ?? '',
    number: (j['number'] as String?) ?? '',
    kind: (j['kind'] as String?) ?? 'PAYMENT',
    method: (j['method'] as String?) ?? 'CASH',
    amountCents: hostMinorToInt(j['amount']),
    reference: j['reference'] as String?,
    note: j['note'] as String?,
    // The API calls it receivedAt; older builds read paidAt.
    paidAt: (j['receivedAt'] as String?) ?? (j['paidAt'] as String?) ?? '',
    voidedAt: j['voidedAt'] as String?,
    voidReason: j['voidReason'] as String?,
  );
}

/// A row of Money → Receipts for short stays (`GET /host/stay-payments`).
class HostStayReceipt {
  const HostStayReceipt({
    required this.payment,
    required this.bookingId,
    required this.bookingCode,
    required this.listingTitle,
    this.guestName,
    this.guestPhone,
    this.guestEmail,
    this.guestHasPhone = false,
    this.guestHasEmail = false,
  });

  final HostPayment payment;
  final String bookingId;
  final String bookingCode;
  final String listingTitle;
  final String? guestName;
  final String? guestPhone;
  final String? guestEmail;
  final bool guestHasPhone;
  final bool guestHasEmail;

  factory HostStayReceipt.fromJson(Map<String, dynamic> j) {
    final booking = (j['booking'] as Map<String, dynamic>?) ?? const {};
    final guest = j['guest'] as Map<String, dynamic>?;
    return HostStayReceipt(
      payment: HostPayment.fromJson(j),
      bookingId: (booking['id'] as String?) ?? '',
      bookingCode: (booking['code'] as String?) ?? '',
      listingTitle: (booking['listingTitle'] as String?) ?? '',
      guestName: guest?['name'] as String?,
      guestPhone: guest?['phone'] as String?,
      guestEmail: guest?['email'] as String?,
      guestHasPhone: guest?['hasPhone'] == true,
      guestHasEmail: guest?['hasEmail'] == true,
    );
  }
}

class HostCalendarConflict {
  const HostCalendarConflict({
    required this.id,
    required this.channel,
    required this.checkIn,
    required this.checkOut,
  });

  final String id;
  final String channel;
  final String checkIn;
  final String checkOut;

  factory HostCalendarConflict.fromJson(Map<String, dynamic> j) =>
      HostCalendarConflict(
        id: (j['id'] as String?) ?? '',
        channel: (j['channel'] as String?) ?? '',
        checkIn: (j['checkIn'] as String?) ?? '',
        checkOut: (j['checkOut'] as String?) ?? '',
      );
}

class HostBooking {
  const HostBooking({
    required this.id,
    required this.code,
    required this.status,
    required this.source,
    required this.checkIn,
    required this.checkOut,
    required this.nights,
    required this.guests,
    this.note,
    this.cancelReason,
    required this.cleaningDone,
    required this.listingId,
    required this.listingTitle,
    required this.unitId,
    required this.unitNumber,
    required this.propertyId,
    required this.propertyCode,
    required this.propertyName,
    required this.guestId,
    required this.guestName,
    required this.guestPhone,
    this.guestEmail,
    this.totalCents,
    this.subtotalCents,
    this.discountCents,
    this.cleaningFeeCents,
    this.securityDepositCents,
    this.dueNowCents,
    this.amountPaidCents,
    this.amountRefundedCents,
    this.owedCents,
    this.writtenOffCents,
    this.writeOffReason,
    this.balanceDueOn,
    this.lines = const [],
    this.payments = const [],
    this.createdAt,
    this.checkedInAt,
    this.checkedOutAt,
    this.cancelledAt,
    this.writtenOffAt,
    this.guestNote,
    this.hostNote,
    this.holdExpiresAt,
    this.requestExpiresAt,
    this.guestStayNumber,
    this.activity = const [],
    this.calendarConflicts = const [],
    this.hasRegistration = false,
    this.registration,
  });

  final String id;
  final String code;
  final String status;
  final String source;
  final String checkIn;
  final String checkOut;
  final int nights;
  final int guests;
  final String? note;
  final String? cancelReason;
  final bool cleaningDone;
  final String listingId;
  final String listingTitle;
  final String unitId;
  final String unitNumber;
  final String propertyId;
  final String propertyCode;
  final String propertyName;
  final String guestId;
  final String guestName;
  final String guestPhone;
  final String? guestEmail;

  /// Null when the server omitted money fields (e.g. caretaker without `stay-payments:view`).
  final int? totalCents;
  final int? subtotalCents;
  final int? discountCents;
  final int? cleaningFeeCents;
  final int? securityDepositCents;
  final int? dueNowCents;
  final int? amountPaidCents;
  final int? amountRefundedCents;
  final int? owedCents;

  /// A balance the host gave up on (guest left without paying); null when none.
  final int? writtenOffCents;
  final String? writeOffReason;
  final String? balanceDueOn;
  final List<HostBookingLine> lines;
  final List<HostPayment> payments;

  /// ISO timestamps; null when it hasn't happened.
  final String? createdAt;
  final String? checkedInAt;
  final String? checkedOutAt;
  final String? cancelledAt;
  final String? writtenOffAt;
  final String? guestNote;
  final String? hostNote;
  final String? holdExpiresAt;
  final String? requestExpiresAt;

  /// 1 for the guest's first stay with this host, 2 for the second… (detail only).
  final int? guestStayNumber;

  /// Staff changes to the booking (detail only): action is create | confirmed | declined |
  /// checked_in | completed | cancelled | no_show | balance_written_off.
  final List<({String action, String at, String? by})> activity;

  /// Open external-calendar double-booking conflicts on this stay (detail only).
  final List<HostCalendarConflict> calendarConflicts;

  /// True when the server included the `registration` key (even if null).
  final bool hasRegistration;

  /// Pre-arrival registration, or null when not yet filled in or omitted.
  final StaffRegistration? registration;

  bool get hasMoney => totalCents != null;

  factory HostBooking.fromJson(Map<String, dynamic> j) {
    final listing = j['listing'] as Map<String, dynamic>? ?? const {};
    final unit = j['unit'] as Map<String, dynamic>? ?? const {};
    final prop = j['property'] as Map<String, dynamic>? ?? const {};
    final guest = j['guest'] as Map<String, dynamic>? ?? const {};
    final hasTotal = j.containsKey('total') && j['total'] != null;
    return HostBooking(
      id: (j['id'] as String?) ?? '',
      code: (j['code'] as String?) ?? '',
      status: (j['status'] as String?) ?? 'CONFIRMED',
      source: (j['source'] as String?) ?? 'DIRECT',
      checkIn: (j['checkIn'] as String?) ?? '',
      checkOut: (j['checkOut'] as String?) ?? '',
      nights: (j['nights'] as num?)?.toInt() ?? 1,
      guests: (j['guests'] as num?)?.toInt() ?? 1,
      note: j['note'] as String?,
      cancelReason: j['cancelReason'] as String?,
      cleaningDone: j['cleaningDone'] == true,
      listingId: (listing['id'] as String?) ?? '',
      listingTitle: (listing['title'] as String?) ?? '',
      unitId: (unit['id'] as String?) ?? '',
      unitNumber: (unit['number'] as String?) ?? '',
      propertyId: (prop['id'] as String?) ?? '',
      propertyCode: (prop['code'] as String?) ?? '',
      propertyName: (prop['name'] as String?) ?? '',
      guestId: (guest['id'] as String?) ?? '',
      guestName: (guest['name'] as String?) ?? '',
      guestPhone: (guest['phone'] as String?) ?? '',
      guestEmail: guest['email'] as String?,
      totalCents: hasTotal ? hostMinorToInt(j['total']) : null,
      subtotalCents: hasTotal ? hostMinorToInt(j['subtotal']) : null,
      discountCents: hasTotal ? hostMinorToInt(j['discount']) : null,
      cleaningFeeCents: hasTotal ? hostMinorToInt(j['cleaningFee']) : null,
      securityDepositCents: hasTotal
          ? hostMinorToInt(j['securityDeposit'])
          : null,
      dueNowCents: hasTotal ? hostMinorToInt(j['dueNow']) : null,
      amountPaidCents: hasTotal ? hostMinorToInt(j['amountPaid']) : null,
      amountRefundedCents: hasTotal
          ? hostMinorToInt(j['amountRefunded'])
          : null,
      owedCents: hasTotal ? hostMinorToInt(j['owed']) : null,
      writtenOffCents: j['writeOff'] is Map<String, dynamic>
          ? hostMinorToInt((j['writeOff'] as Map<String, dynamic>)['amount'])
          : null,
      writeOffReason: j['writeOff'] is Map<String, dynamic>
          ? (j['writeOff'] as Map<String, dynamic>)['reason'] as String?
          : null,
      balanceDueOn: j['balanceDueOn'] as String?,
      lines: [
        for (final l in (j['lines'] as List? ?? const []))
          if (l is Map<String, dynamic>) HostBookingLine.fromJson(l),
      ],
      payments: [
        for (final p in (j['payments'] as List? ?? const []))
          if (p is Map<String, dynamic>) HostPayment.fromJson(p),
      ],
      createdAt: j['createdAt'] as String?,
      checkedInAt: j['checkedInAt'] as String?,
      checkedOutAt: j['checkedOutAt'] as String?,
      cancelledAt: j['cancelledAt'] as String?,
      writtenOffAt: j['writeOff'] is Map<String, dynamic>
          ? (j['writeOff'] as Map<String, dynamic>)['at'] as String?
          : null,
      guestNote: j['guestNote'] as String?,
      hostNote: j['hostNote'] as String?,
      holdExpiresAt: j['holdExpiresAt'] as String?,
      requestExpiresAt: j['requestExpiresAt'] as String?,
      guestStayNumber: (j['guestStayNumber'] as num?)?.toInt(),
      activity: [
        for (final a in (j['activity'] as List? ?? const []))
          if (a is Map<String, dynamic>)
            (
              action: (a['action'] as String?) ?? '',
              at: (a['at'] as String?) ?? '',
              by: a['by'] as String?,
            ),
      ],
      calendarConflicts: [
        for (final c in (j['calendarConflicts'] as List? ?? const []))
          if (c is Map<String, dynamic>) HostCalendarConflict.fromJson(c),
      ],
      hasRegistration: j.containsKey('registration'),
      registration: j['registration'] is Map<String, dynamic>
          ? StaffRegistration.fromJson(
              j['registration'] as Map<String, dynamic>,
            )
          : null,
    );
  }
}

class HostQuote {
  const HostQuote({
    required this.nights,
    required this.totalCents,
    required this.dueNowCents,
    required this.balanceCents,
    this.balanceDueOn,
    required this.payWhenText,
    required this.cancellationText,
  });

  final int nights;
  final int totalCents;
  final int dueNowCents;
  final int balanceCents;
  final String? balanceDueOn;
  final String payWhenText;
  final String cancellationText;

  factory HostQuote.fromJson(Map<String, dynamic> j) => HostQuote(
    nights: (j['nights'] as num?)?.toInt() ?? 1,
    totalCents: hostMinorToInt(j['total']),
    dueNowCents: hostMinorToInt(j['dueNow']),
    balanceCents: hostMinorToInt(j['balance']),
    balanceDueOn: j['balanceDueOn'] as String?,
    payWhenText: (j['payWhenText'] as String?) ?? '',
    cancellationText: (j['cancellationText'] as String?) ?? '',
  );
}

class HostCleaningTask {
  const HostCleaningTask({
    required this.id,
    required this.status,
    required this.unitId,
    required this.unitNumber,
    required this.unitTitle,
    required this.propertyId,
    required this.propertyName,
    required this.since,
    this.nextCheckIn,
    this.note,
    this.doneAt,
    this.doneBy,
    this.bookingId,
    this.bookingCode,
    this.guestName,
  });

  final String id;
  final String status; // OPEN | DONE
  final String unitId;
  final String unitNumber;
  final String unitTitle;
  final String propertyId;
  final String propertyName;
  final String since;
  final String? nextCheckIn;
  final String? note;
  final String? doneAt;

  /// Who marked it clean.
  final String? doneBy;

  /// The stay whose check-out left the unit to clean (none for a task added by hand).
  final String? bookingId;
  final String? bookingCode;
  final String? guestName;

  factory HostCleaningTask.fromJson(Map<String, dynamic> j) {
    final unit = j['unit'] as Map<String, dynamic>? ?? const {};
    final prop = j['property'] as Map<String, dynamic>? ?? const {};
    final booking = j['booking'] as Map<String, dynamic>?;
    return HostCleaningTask(
      id: (j['id'] as String?) ?? '',
      status: (j['status'] as String?) ?? 'OPEN',
      unitId: (unit['id'] as String?) ?? '',
      unitNumber: (unit['number'] as String?) ?? '',
      unitTitle:
          (unit['title'] as String?) ?? (unit['number'] as String?) ?? '',
      propertyId: (prop['id'] as String?) ?? '',
      propertyName: (prop['name'] as String?) ?? '',
      since: (j['since'] as String?) ?? '',
      nextCheckIn: j['nextCheckIn'] as String?,
      note: j['note'] as String?,
      doneAt: j['doneAt'] as String?,
      doneBy: j['doneBy'] as String?,
      bookingId: booking?['id'] as String?,
      bookingCode: booking?['code'] as String?,
      guestName: booking?['guestName'] as String?,
    );
  }
}

class HostGuestStay {
  const HostGuestStay({
    required this.id,
    required this.code,
    required this.status,
    required this.checkIn,
    required this.checkOut,
    required this.listingTitle,
    required this.unitNumber,
    this.amountPaidCents,
  });

  final String id;
  final String code;
  final String status;
  final String checkIn;
  final String checkOut;
  final String listingTitle;
  final String unitNumber;

  /// Null when the caller can't see stay payments.
  final int? amountPaidCents;

  factory HostGuestStay.fromJson(Map<String, dynamic> j) {
    final listing = j['listing'] as Map<String, dynamic>? ?? const {};
    final unit = j['unit'] as Map<String, dynamic>? ?? const {};
    return HostGuestStay(
      id: (j['id'] as String?) ?? '',
      code: (j['code'] as String?) ?? '',
      status: (j['status'] as String?) ?? '',
      checkIn: (j['checkIn'] as String?) ?? '',
      checkOut: (j['checkOut'] as String?) ?? '',
      listingTitle: (listing['title'] as String?) ?? '',
      unitNumber: (unit['number'] as String?) ?? '',
      amountPaidCents: j['amountPaid'] == null
          ? null
          : hostMinorToInt(j['amountPaid']),
    );
  }
}

class HostGuest {
  const HostGuest({
    required this.id,
    required this.name,
    required this.phone,
    this.email,
    this.notes,
    required this.doNotAccept,
    this.idNumberHint,
    required this.staysCount,
    this.totalPaidCents,
    this.lastStay,
    this.stays = const [],
  });

  final String id;
  final String name;
  final String phone;
  final String? email;
  final String? notes;
  final bool doNotAccept;
  final String? idNumberHint;
  final int staysCount;

  /// Null when the caller can't see stay payments.
  final int? totalPaidCents;
  final String? lastStay;
  final List<HostGuestStay> stays;

  factory HostGuest.fromJson(Map<String, dynamic> j) {
    final staysList = j['stays'];
    final parsedStays = staysList is List
        ? [
            for (final s in staysList)
              if (s is Map<String, dynamic>) HostGuestStay.fromJson(s),
          ]
        : const <HostGuestStay>[];
    final count =
        (j['staysCount'] as num?)?.toInt() ??
        (staysList is num ? staysList.toInt() : parsedStays.length);
    return HostGuest(
      id: (j['id'] as String?) ?? '',
      name: (j['name'] as String?) ?? '',
      phone: (j['phone'] as String?) ?? '',
      email: j['email'] as String?,
      notes: j['notes'] as String?,
      doNotAccept: j['doNotAccept'] == true,
      idNumberHint: j['idNumberHint'] as String?,
      staysCount: count,
      totalPaidCents: j['totalPaid'] == null
          ? null
          : hostMinorToInt(j['totalPaid']),
      lastStay: j['lastStay'] as String?,
      stays: parsedStays,
    );
  }
}

class HostReportUnitRow {
  const HostReportUnitRow({
    required this.unitId,
    required this.unitNumber,
    required this.title,
    required this.propertyName,
    required this.receivedCents,
    required this.refundedCents,
    required this.bookedValueCents,
    required this.expensesCents,
    required this.profitCents,
    required this.nights,
    required this.occupancy,
    required this.adrCents,
  });

  final String unitId;
  final String unitNumber;
  final String title;
  final String propertyName;
  final int receivedCents;
  final int refundedCents;
  final int bookedValueCents;
  final int expensesCents;
  final int profitCents;
  final int nights;
  final double occupancy;
  final int adrCents;

  factory HostReportUnitRow.fromJson(Map<String, dynamic> j) {
    final prop = j['property'] as Map<String, dynamic>? ?? const {};
    return HostReportUnitRow(
      unitId: (j['unitId'] as String?) ?? '',
      unitNumber: (j['unitNumber'] as String?) ?? '',
      title: (j['title'] as String?) ?? '',
      propertyName: (prop['name'] as String?) ?? '',
      receivedCents: hostMinorToInt(j['received']),
      refundedCents: hostMinorToInt(j['refunded']),
      bookedValueCents: hostMinorToInt(j['bookedValue']),
      expensesCents: hostMinorToInt(j['expenses']),
      profitCents: hostMinorToInt(j['profit']),
      nights: (j['nights'] as num?)?.toInt() ?? 0,
      occupancy: (j['occupancy'] as num?)?.toDouble() ?? 0,
      adrCents: hostMinorToInt(j['adr']),
    );
  }
}

class HostReportSummary {
  const HostReportSummary({
    required this.rows,
    required this.totalReceivedCents,
    required this.totalRefundedCents,
    required this.totalBookedValueCents,
    required this.totalExpensesCents,
    required this.totalSharedExpensesCents,
    required this.totalProfitCents,
    required this.totalNights,
    required this.totalOccupancy,
    required this.totalAdrCents,
    this.totalWrittenOffCents = 0,
    this.monthly = const [],
  });

  final List<HostReportUnitRow> rows;
  final int totalWrittenOffCents;

  /// One entry per month in the range ("2026-11"), oldest first.
  final List<
    ({String period, int received, int refunded, int expenses, int profit})
  >
  monthly;
  final int totalReceivedCents;
  final int totalRefundedCents;
  final int totalBookedValueCents;
  final int totalExpensesCents;
  final int totalSharedExpensesCents;
  final int totalProfitCents;
  final int totalNights;
  final double totalOccupancy;
  final int totalAdrCents;

  factory HostReportSummary.fromJson(Map<String, dynamic> j) {
    final totals = j['totals'] as Map<String, dynamic>? ?? const {};
    return HostReportSummary(
      rows: [
        for (final r in (j['rows'] as List? ?? const []))
          if (r is Map<String, dynamic>) HostReportUnitRow.fromJson(r),
      ],
      totalReceivedCents: hostMinorToInt(totals['received']),
      totalRefundedCents: hostMinorToInt(totals['refunded']),
      totalBookedValueCents: hostMinorToInt(totals['bookedValue']),
      totalExpensesCents: hostMinorToInt(totals['expenses']),
      totalSharedExpensesCents: hostMinorToInt(totals['sharedExpenses']),
      totalProfitCents: hostMinorToInt(totals['profit']),
      totalNights: (totals['nights'] as num?)?.toInt() ?? 0,
      totalOccupancy: (totals['occupancy'] as num?)?.toDouble() ?? 0,
      totalAdrCents: hostMinorToInt(totals['adr']),
      totalWrittenOffCents: hostMinorToInt(totals['writtenOff']),
      monthly: [
        for (final m in (j['monthly'] as List? ?? const []))
          if (m is Map<String, dynamic>)
            (
              period: (m['period'] as String?) ?? '',
              received: hostMinorToInt(m['received']),
              refunded: hostMinorToInt(m['refunded']),
              expenses: hostMinorToInt(m['expenses']),
              profit: hostMinorToInt(m['profit']),
            ),
      ],
    );
  }
}

/// A listing holds at most this many photos (the API enforces it too).
const maxListingPhotos = 20;

/// How many more photos fit on a listing that already has [existing].
int photosRoomLeft(int existing) =>
    existing >= maxListingPhotos ? 0 : maxListingPhotos - existing;

/// One message after uploading a batch of listing photos.
String photoUploadMessage({
  required int added,
  required int failed,
  required int skipped,
}) {
  final parts = <String>[
    added == 0
        ? 'No photos added.'
        : '$added ${added == 1 ? 'photo' : 'photos'} added.',
    if (failed > 0) '$failed could not be uploaded.',
    if (skipped > 0)
      '$skipped not added: a listing holds up to $maxListingPhotos photos.',
  ];
  return parts.join(' ');
}
