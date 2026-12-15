import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/dates.dart';
import 'package:hodi/features/host/host_models.dart';
import 'package:hodi/features/host/host_setup.dart';
import 'package:hodi/features/host/setup_rules.dart';

void main() {
  test('1. calendarChannelLabel: every channel and Other fallback', () {
    expect(calendarChannelLabel('AIRBNB'), 'Airbnb');
    expect(calendarChannelLabel('BOOKING_COM'), 'Booking.com');
    expect(calendarChannelLabel('VRBO'), 'Vrbo');
    expect(calendarChannelLabel('ICAL'), 'Other');
    expect(calendarChannelLabel('UNKNOWN'), 'Other');
  });

  test('2. channelExportUrl: with and without ?, and URL-encoded feed ID', () {
    expect(
      channelExportUrl('https://api.kodihq.co.ke/ical/abc.ics', 'feed-1'),
      'https://api.kodihq.co.ke/ical/abc.ics?skip=feed-1',
    );
    expect(
      channelExportUrl('https://api.kodihq.co.ke/ical/abc.ics?v=1', 'feed-1'),
      'https://api.kodihq.co.ke/ical/abc.ics?v=1&skip=feed-1',
    );
    expect(
      channelExportUrl('https://api.kodihq.co.ke/ical/abc.ics', 'a/b c&d'),
      'https://api.kodihq.co.ke/ical/abc.ics?skip=a%2Fb+c%26d',
    );
  });

  test('3. feedSyncLine and feedErrorLine', () {
    const syncedAt = '2026-12-10T09:15:00.000Z';
    const failingAt = '2026-12-09T07:00:00.000Z';

    final synced = CalendarFeed(
      id: 'f1',
      channel: 'AIRBNB',
      urlHost: 'airbnb.com',
      lastSyncAt: syncedAt,
      eventCount: 4,
    );
    expect(
      feedSyncLine(synced),
      'Last synced ${formatTimestamp(syncedAt)} · 4 dates blocked',
    );
    expect(feedErrorLine(synced), isNull);

    final unsynced = CalendarFeed(
      id: 'f2',
      channel: 'VRBO',
      urlHost: 'vrbo.com',
      eventCount: 0,
      lastError: 'Timed out',
    );
    expect(feedSyncLine(unsynced), 'Not synced yet · 0 dates blocked');
    expect(feedErrorLine(unsynced), 'Timed out');

    final failing = CalendarFeed(
      id: 'f3',
      channel: 'BOOKING_COM',
      urlHost: 'booking.com',
      lastError: 'HTTP 404',
      failingSince: failingAt,
    );
    expect(
      feedErrorLine(failing),
      'HTTP 404 · Failing since ${formatTimestamp(failingAt)}',
    );
  });

  test('4. formatSeasonDay: valid MM-DD and invalid returned as-is', () {
    expect(formatSeasonDay('01-05'), '5 Jan');
    expect(formatSeasonDay('12-24'), '24 Dec');
    expect(formatSeasonDay('bad'), 'bad');
    expect(formatSeasonDay('13-01'), '13-01');
    expect(formatSeasonDay('00-10'), '00-10');
    expect(formatSeasonDay('01-00'), '01-00');
    expect(formatSeasonDay('01-32'), '01-32');
  });

  test('5. formatSeasonSummary: every component and combined order', () {
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's1',
          name: 'Shoulder',
          fromDay: '03-01',
          toDay: '04-15',
        ),
      ),
      'Shoulder (1 Mar to 15 Apr)',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's2',
          name: 'Festive',
          fromDay: '12-20',
          toDay: '01-05',
          nightlyPrice: 1200000,
        ),
      ),
      'Festive (20 Dec to 5 Jan): KES 12,000.00',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's3',
          name: 'High',
          fromDay: '07-01',
          toDay: '08-31',
          adjustBps: 2000,
        ),
      ),
      'High (1 Jul to 31 Aug): +20%',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's4',
          name: 'Low',
          fromDay: '05-01',
          toDay: '05-31',
          adjustBps: -1500,
        ),
      ),
      'Low (1 May to 31 May): -15%',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's5',
          name: 'Flat',
          fromDay: '06-01',
          toDay: '06-30',
          adjustBps: 0,
        ),
      ),
      'Flat (1 Jun to 30 Jun): 0%',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's6',
          name: 'Stay',
          fromDay: '01-01',
          toDay: '01-31',
          minNights: 1,
          maxNights: 1,
        ),
      ),
      'Stay (1 Jan to 31 Jan): min 1 night, max 1 night',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's7',
          name: 'Stay2',
          fromDay: '01-01',
          toDay: '01-31',
          minNights: 3,
          maxNights: 14,
        ),
      ),
      'Stay2 (1 Jan to 31 Jan): min 3 nights, max 14 nights',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's8',
          name: 'Weekend',
          fromDay: '09-01',
          toDay: '09-30',
          checkInDays: [6, 0, 5],
        ),
      ),
      'Weekend (1 Sep to 30 Sep): check-in Fri/Sat/Sun',
    );
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's9',
          name: 'Peak',
          fromDay: '12-20',
          toDay: '01-05',
          adjustBps: 2000,
          minNights: 3,
          maxNights: 14,
          checkInDays: [6, 0, 5],
        ),
      ),
      'Peak (20 Dec to 5 Jan): +20%, min 3 nights, max 14 nights, check-in Fri/Sat/Sun',
    );
    // A fixed price wins over a percent change, as on the web.
    expect(
      formatSeasonSummary(
        const SeasonRule(
          id: 's10',
          name: 'Both',
          fromDay: '02-01',
          toDay: '02-28',
          nightlyPrice: 900000,
          adjustBps: 2000,
        ),
      ),
      'Both (1 Feb to 28 Feb): KES 9,000.00',
    );
    // Parsed from the listing JSON as the server sends it.
    expect(
      formatSeasonSummary(
        SeasonRule.fromJson({
          'id': 's11',
          'name': 'Festive',
          'fromDay': '12-20',
          'toDay': '01-05',
          'nightlyPrice': '1200000',
          'adjustBps': null,
          'minNights': 3,
          'maxNights': 14,
          'checkInDays': [6, 0, 5],
        }),
      ),
      'Festive (20 Dec to 5 Jan): KES 12,000.00, min 3 nights, max 14 nights, check-in Fri/Sat/Sun',
    );
  });

  test(
    '6. specialPriceLine, formatPromoDiscount, formatPromoUses, promoDatesLine',
    () {
      expect(
        specialPriceLine(
          const SpecialPrice(
            id: 'sp1',
            fromDate: '2026-12-24',
            toDate: '2026-12-26',
            nightlyPrice: '850000',
            label: 'Christmas',
          ),
        ),
        '24 Dec 2026 to 26 Dec 2026: KES 8,500.00 (Christmas)',
      );
      expect(
        specialPriceLine(
          const SpecialPrice(
            id: 'sp2',
            fromDate: '2026-12-31',
            toDate: '2027-01-01',
            nightlyPrice: '900000',
          ),
        ),
        '31 Dec 2026 to 1 Jan 2027: KES 9,000.00',
      );

      expect(
        formatPromoDiscount(
          const PromoCode(
            id: 'p1',
            code: 'KARIBU10',
            kind: 'PERCENT',
            percentBps: 1000,
          ),
        ),
        '10% off',
      );
      expect(
        formatPromoDiscount(
          const PromoCode(
            id: 'p2',
            code: 'MIDWEEK',
            kind: 'PERCENT',
            percentBps: 1250,
          ),
        ),
        '12.5% off',
      );
      expect(
        formatPromoDiscount(
          PromoCode.fromJson({
            'id': 'p3',
            'code': 'SAVE1K',
            'kind': 'FIXED',
            'amountOff': '100000',
          }),
        ),
        'KES 1,000 off',
      );
      expect(
        formatPromoDiscount(PromoCode.fromJson({'id': 'p4', 'code': 'EMPTY'})),
        '—',
      );
      // Only a PERCENT code shows a percent.
      expect(
        formatPromoDiscount(
          const PromoCode(
            id: 'p5',
            code: 'MIXED',
            kind: 'FIXED',
            percentBps: 1000,
            amountOff: 100000,
          ),
        ),
        'KES 1,000 off',
      );
      // A missing `active` means active.
      expect(PromoCode.fromJson({'id': 'p6', 'code': 'X'}).active, isTrue);

      expect(
        formatPromoUses(
          const PromoCode(
            id: 'p1',
            code: 'A',
            kind: 'PERCENT',
            usesInHand: 3,
            maxUses: 10,
          ),
        ),
        '3 of 10 used',
      );
      expect(
        formatPromoUses(
          const PromoCode(id: 'p2', code: 'B', kind: 'PERCENT', usesInHand: 4),
        ),
        '4 used',
      );

      expect(
        promoDatesLine(
          const PromoCode(
            id: 'p1',
            code: 'A',
            kind: 'PERCENT',
            validFrom: '2026-12-01',
            validTo: '2026-12-31',
          ),
        ),
        '1 Dec 2026 to 31 Dec 2026',
      );
      expect(
        promoDatesLine(
          const PromoCode(
            id: 'p2',
            code: 'B',
            kind: 'PERCENT',
            validFrom: '2026-12-01',
          ),
        ),
        'From 1 Dec 2026',
      );
      expect(
        promoDatesLine(
          const PromoCode(
            id: 'p3',
            code: 'C',
            kind: 'PERCENT',
            validTo: '2026-12-31',
          ),
        ),
        'Until 31 Dec 2026',
      );
      expect(
        promoDatesLine(const PromoCode(id: 'p4', code: 'D', kind: 'PERCENT')),
        'Any date',
      );
    },
  );
}
