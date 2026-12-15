import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/dates.dart';
import 'package:hodi/features/staff/gate/gate_rules.dart';

void main() {
  group('1. isGuardOnlyPermissions', () {
    test('true for the Guard role permissions', () {
      expect(
        isGuardOnlyPermissions(const [
          'gate:record',
          'gate:view',
          'properties:view',
        ]),
        isTrue,
      );
      expect(isGuardOnlyPermissions(const ['gate:record']), isTrue);
    });

    test('false without gate:record', () {
      expect(
        isGuardOnlyPermissions(const ['gate:view', 'properties:view']),
        isFalse,
      );
    });

    test('false with any other permission added (e.g. caretaker)', () {
      expect(
        isGuardOnlyPermissions(const [
          'gate:record',
          'gate:view',
          'properties:view',
          'units:view',
        ]),
        isFalse,
      );
    });

    test('false when empty', () {
      expect(isGuardOnlyPermissions(const <String>[]), isFalse);
    });
  });

  group('2. extractQrToken', () {
    test('strips KODIHQ-PASS: and surrounding spaces, leaves other text', () {
      expect(extractQrToken('  KODIHQ-PASS: tok123  '), 'tok123');
      expect(extractQrToken('KODIHQ-PASS:abc-456'), 'abc-456');
      expect(extractQrToken('  plain-token  '), 'plain-token');
      expect(extractQrToken('   '), '');
    });
  });

  group('3. gateResultCard', () {
    test('every verdict heading and tone', () {
      final cases = <String, (String, String)>{
        'VALID': ('valid', 'Valid pass'),
        'NOT_YET': ('invalid', 'Not valid yet'),
        'EXPIRED': ('invalid', 'Pass expired'),
        'NOT_TODAY': ('invalid', 'Not valid today'),
        'OUTSIDE_HOURS': ('invalid', 'Outside allowed hours'),
        'USED_UP': ('invalid', 'No entries left'),
        'CANCELLED': ('invalid', 'Pass cancelled'),
        'RESIDENT_LEFT': ('invalid', 'Resident moved out'),
        'NOT_FOUND': ('invalid', 'Pass not found'),
      };
      for (final entry in cases.entries) {
        final card = gateResultCard(entry.key);
        expect(card.tone, entry.value.$1, reason: entry.key);
        expect(card.heading, entry.value.$2, reason: entry.key);
      }
    });

    test('NOT_TODAY and OUTSIDE_HOURS with and without schedule label', () {
      expect(
        gateResultCard(
          'NOT_TODAY',
          scheduleLabel: 'Mon–Fri, 08:00–17:00',
        ).detail,
        'This repeating pass is only valid Mon–Fri, 08:00–17:00.',
      );
      expect(
        gateResultCard('NOT_TODAY').detail,
        'This repeating pass is not valid on this day of the week.',
      );
      expect(
        gateResultCard(
          'OUTSIDE_HOURS',
          scheduleLabel: 'Mon–Fri, 08:00–17:00',
        ).detail,
        'Allowed hours: Mon–Fri, 08:00–17:00.',
      );
      expect(
        gateResultCard('OUTSIDE_HOURS').detail,
        'This repeating pass is outside its allowed hours.',
      );
    });
  });

  group('4. walkInCardState and formatCountdown', () {
    test('formatCountdown formats M:SS and clamps negatives to 0:00', () {
      expect(formatCountdown(125), '2:05');
      expect(formatCountdown(0), '0:00');
      expect(formatCountdown(-15), '0:00');
    });

    test('every branch of walkInCardState', () {
      final inside = walkInCardState(
        status: 'APPROVED',
        decidedBy: 'Jane',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
        entryEventId: 'ev-1',
      );
      expect(inside.tone, 'neutral');
      expect(inside.heading, 'Already inside');
      expect(inside.detail, 'Approved by Jane.');

      final insideNoDecider = walkInCardState(
        status: 'APPROVED',
        decidedBy: null,
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
        entryEventId: 'ev-2',
      );
      expect(insideNoDecider.detail, 'Checked in.');

      final approved = walkInCardState(
        status: 'APPROVED',
        decidedBy: 'Jane',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
      );
      expect(approved.tone, 'approved');
      expect(approved.heading, 'Let in');
      expect(
        approved.detail,
        'Approved by Jane. Tap "Let in" to record entry.',
      );

      final guardAdmitted = walkInCardState(
        status: 'GUARD_ADMITTED',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
      );
      expect(guardAdmitted.tone, 'approved');
      expect(guardAdmitted.heading, 'Let in (guard decision)');

      final rejected = walkInCardState(
        status: 'REJECTED',
        decidedBy: 'Jane',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
      );
      expect(rejected.tone, 'rejected');
      expect(rejected.heading, 'Turned away by the resident');
      expect(rejected.detail, 'Jane turned this visitor away.');

      final guardRefused = walkInCardState(
        status: 'GUARD_REFUSED',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
      );
      expect(guardRefused.tone, 'rejected');
      expect(guardRefused.heading, 'Turned away by the guard');

      final vacant = walkInCardState(
        status: 'PENDING',
        noticesSent: 0,
        secondsUntilGuardCanDecide: 0,
      );
      expect(vacant.tone, 'pending');
      expect(vacant.heading, 'No resident in this unit');
      expect(vacant.detail, 'You can decide straight away.');

      final waiting = walkInCardState(
        status: 'PENDING',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 125,
      );
      expect(waiting.tone, 'pending');
      expect(waiting.heading, 'Waiting for resident');
      expect(waiting.detail, 'Guard can decide in 2:05.');

      final timedOut = walkInCardState(
        status: 'PENDING',
        noticesSent: 1,
        secondsUntilGuardCanDecide: 0,
      );
      expect(timedOut.tone, 'pending');
      expect(timedOut.heading, 'No answer from resident');
      expect(
        timedOut.detail,
        'You can decide now: let them in or turn them away.',
      );
    });
  });

  group('Pass card fields', () {
    test('schedule or valid dates', () {
      final repeating = gatePassScheduleField(
        kind: 'REPEATING',
        repeatLabel: 'Mon–Fri, 08:00–17:00',
        validFrom: '2026-12-01',
        validTo: '2026-12-31',
      );
      expect(repeating.label, 'Schedule');
      expect(
        repeating.value,
        'Mon–Fri, 08:00–17:00 · until ${formatDay('2026-12-31')}',
      );

      final repeatingNoLabel = gatePassScheduleField(
        kind: 'REPEATING',
        validFrom: '2026-12-01',
        validTo: '2026-12-31',
      );
      expect(repeatingNoLabel.label, 'Schedule');
      expect(
        repeatingNoLabel.value,
        '${formatDay('2026-12-01')} – ${formatDay('2026-12-31')}',
      );

      final oneDay = gatePassScheduleField(
        kind: 'ONE_OFF',
        validFrom: '2026-12-15',
        validTo: '2026-12-15',
      );
      expect(oneDay.label, 'Valid dates');
      expect(oneDay.value, formatDay('2026-12-15'));
    });

    test('entries used, or entries today for a repeating pass', () {
      final oneOff = gatePassEntriesField(
        kind: 'ONE_OFF',
        entriesUsed: 1,
        maxEntries: 2,
      );
      expect(oneOff.label, 'Entries');
      expect(oneOff.value, '1 of 2 used');

      final today = gatePassEntriesField(
        kind: 'REPEATING',
        entriesUsed: 9,
        entriesUsedToday: 1,
        maxEntries: 2,
      );
      expect(today.label, 'Entries today');
      expect(today.value, '1 of 2 today');

      final noneToday = gatePassEntriesField(
        kind: 'REPEATING',
        entriesUsed: 9,
        maxEntries: 2,
      );
      expect(noneToday.value, '0 of 2 today');
    });
  });

  group('5. visitorPhotoNoticeText', () {
    test('exact text for 30 days and 7 days', () {
      expect(
        visitorPhotoNoticeText(30),
        "The guard may take a photo of you. It is shown only to the resident you're visiting and the estate's staff, and deleted after 30 days. You can ask not to have a photo taken.",
      );
      expect(
        visitorPhotoNoticeText(7),
        "The guard may take a photo of you. It is shown only to the resident you're visiting and the estate's staff, and deleted after 7 days. You can ask not to have a photo taken.",
      );
    });
  });
}
