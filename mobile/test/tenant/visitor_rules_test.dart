import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/tenant/visitor_rules.dart';

void main() {
  const today = '2026-12-15';

  ResidentPassFormInput validForm({
    String visitorName = 'Jane Wanjiku',
    String visitorPhone = '+254712345678',
    String validFrom = today,
    String validTo = today,
    int maxEntries = 1,
    String unitId = 'u1',
    bool requiresUnitSelection = false,
    RepeatFormInput? repeat,
  }) => ResidentPassFormInput(
    visitorName: visitorName,
    visitorPhone: visitorPhone,
    validFrom: validFrom,
    validTo: validTo,
    maxEntries: maxEntries,
    unitId: unitId,
    requiresUnitSelection: requiresUnitSelection,
    repeat: repeat,
  );

  group('1. validateResidentPassForm and validateRepeatForm', () {
    test('requires unit when requiresUnitSelection is true', () {
      expect(
        validateResidentPassForm(
          validForm(unitId: '', requiresUnitSelection: true),
          today,
        ),
        'Select which unit this visitor is visiting.',
      );
    });

    test('rejects visitor name under 2 or over 80 characters', () {
      expect(
        validateResidentPassForm(validForm(visitorName: 'A'), today),
        'Enter the visitor’s name (2–80 characters).',
      );
      expect(
        validateResidentPassForm(validForm(visitorName: 'a' * 81), today),
        'Enter the visitor’s name (2–80 characters).',
      );
    });

    test('rejects phone under 7 characters', () {
      expect(
        validateResidentPassForm(validForm(visitorPhone: '123456'), today),
        'Enter a valid phone number.',
      );
    });

    test('rejects missing date', () {
      expect(
        validateResidentPassForm(validForm(validFrom: ''), today),
        'Choose start and end dates.',
      );
      expect(
        validateResidentPassForm(validForm(validTo: ''), today),
        'Choose start and end dates.',
      );
    });

    test('rejects start before today or more than 30 days ahead', () {
      expect(
        validateResidentPassForm(
          validForm(validFrom: '2026-12-14', validTo: '2026-12-15'),
          today,
        ),
        'Start date must be from today up to 30 days ahead.',
      );
      expect(
        validateResidentPassForm(
          validForm(validFrom: '2027-01-15', validTo: '2027-01-16'),
          today,
        ),
        'Start date must be from today up to 30 days ahead.',
      );
    });

    test('rejects end before start', () {
      expect(
        validateResidentPassForm(
          validForm(validFrom: '2026-12-16', validTo: '2026-12-15'),
          today,
        ),
        'End date must be on or after the start date.',
      );
    });

    test('rejects one-off over 7 days and repeating over 90 days', () {
      expect(
        validateResidentPassForm(
          validForm(validFrom: today, validTo: '2026-12-23'),
          today,
        ),
        'A pass can cover at most 7 days.',
      );
      expect(
        validateResidentPassForm(
          validForm(
            validFrom: today,
            validTo: '2027-03-16',
            repeat: const RepeatFormInput(
              days: [1, 2, 3],
              from: '07:00',
              to: '18:00',
            ),
          ),
          today,
        ),
        'A repeating pass can cover at most 90 days.',
      );
    });

    test('rejects entries of 0 or 11', () {
      expect(
        validateResidentPassForm(validForm(maxEntries: 0), today),
        'Allowed entries must be between 1 and 10.',
      );
      expect(
        validateResidentPassForm(validForm(maxEntries: 11), today),
        'Allowed entries must be between 1 and 10.',
      );
    });

    test('validates repeating schedule fields and 24:00 rules', () {
      expect(
        validateResidentPassForm(
          validForm(
            repeat: const RepeatFormInput(days: [], from: '07:00', to: '18:00'),
          ),
          today,
        ),
        'Pick at least one day of the week.',
      );
      expect(
        validateResidentPassForm(
          validForm(
            repeat: const RepeatFormInput(
              days: [1],
              from: '25:00',
              to: '18:00',
            ),
          ),
          today,
        ),
        'Enter a valid start time (HH:MM).',
      );
      // 24:00 is refused as a start time.
      expect(
        validateResidentPassForm(
          validForm(
            repeat: const RepeatFormInput(
              days: [1],
              from: '24:00',
              to: '24:00',
            ),
          ),
          today,
        ),
        'Enter a valid start time (HH:MM).',
      );
      expect(
        validateResidentPassForm(
          validForm(
            repeat: const RepeatFormInput(
              days: [1],
              from: '07:00',
              to: '99:00',
            ),
          ),
          today,
        ),
        'Enter a valid end time (HH:MM or 24:00).',
      );
      expect(
        validateResidentPassForm(
          validForm(
            repeat: const RepeatFormInput(
              days: [1],
              from: '18:00',
              to: '18:00',
            ),
          ),
          today,
        ),
        'End time must be after start time.',
      );
      expect(
        validateResidentPassForm(
          validForm(
            repeat: const RepeatFormInput(
              days: [1],
              from: '07:00',
              to: '07:20',
            ),
          ),
          today,
        ),
        'Time window must be at least 30 minutes.',
      );
    });

    test(
      'accepts valid 7-day one-off, 90-day repeating, and 24:00 end time',
      () {
        expect(
          validateResidentPassForm(
            validForm(validFrom: today, validTo: '2026-12-22'),
            today,
          ),
          isNull,
        );
        expect(
          validateResidentPassForm(
            validForm(
              validFrom: today,
              validTo: '2027-03-15',
              repeat: const RepeatFormInput(
                days: [1, 2, 3, 4, 5],
                from: '07:00',
                to: '24:00',
              ),
            ),
            today,
          ),
          isNull,
        );
      },
    );
  });

  group('2. pass state labels and lines', () {
    test('maps every state to its label and tone', () {
      expect(passStateMeta('VALID'), (label: 'Valid', tone: 'good'));
      expect(passStateMeta('UPCOMING'), (label: 'Upcoming', tone: 'warn'));
      expect(passStateMeta('USED_UP'), (label: 'Used up', tone: 'neutral'));
      expect(passStateMeta('EXPIRED'), (label: 'Expired', tone: 'neutral'));
      expect(passStateMeta('CANCELLED'), (label: 'Cancelled', tone: 'bad'));
    });

    test(
      'formats one-off single day, one-off range, and repeating pass lines',
      () {
        expect(
          formatPassLine(
            kind: 'ONE_OFF',
            validFrom: '2026-12-15',
            validTo: '2026-12-15',
            maxEntries: 2,
            entriesUsed: 1,
            code: '123456',
          ),
          '15 Dec 2026 · Entries 1 / 2 · Code 123456',
        );
        expect(
          formatPassLine(
            kind: 'ONE_OFF',
            validFrom: '2026-12-15',
            validTo: '2026-12-18',
            maxEntries: 3,
            entriesUsed: 0,
            code: '654321',
          ),
          '15 Dec 2026 – 18 Dec 2026 · Entries 0 / 3 · Code 654321',
        );
        expect(
          formatPassLine(
            kind: 'REPEATING',
            validFrom: '2026-12-15',
            validTo: '2027-01-15',
            maxEntries: 2,
            entriesUsed: 5,
            entriesUsedToday: null,
            repeatLabel: 'Mon–Fri, 07:00–18:00',
            code: '777888',
          ),
          'Mon–Fri, 07:00–18:00 · until 15 Jan 2027 · 0 of 2 today · Code 777888',
        );
      },
    );
  });

  group('3. walk-in wording and isAtGateNow', () {
    test('covers every walkInAnswerWording branch', () {
      expect(
        walkInAnswerWording(
          status: 'PENDING',
          closed: false,
          statusLabel: 'Pending',
        ),
        (
          canAnswer: true,
          tone: 'open',
          message: 'This visitor is waiting at the gate. Let them in?',
        ),
      );
      expect(
        walkInAnswerWording(
          status: 'PENDING',
          closed: true,
          statusLabel: 'Pending',
        ),
        (canAnswer: false, tone: 'closed', message: 'This request has closed.'),
      );
      expect(
        walkInAnswerWording(
          status: 'APPROVED',
          closed: true,
          statusLabel: 'Approved by Jane',
        ),
        (
          canAnswer: false,
          tone: 'approved',
          message: 'Already approved by Jane.',
        ),
      );
      expect(
        walkInAnswerWording(
          status: 'GUARD_ADMITTED',
          closed: true,
          statusLabel: 'Let in by guard',
        ),
        (
          canAnswer: false,
          tone: 'approved',
          message: 'Already let in by guard.',
        ),
      );
      expect(
        walkInAnswerWording(
          status: 'REJECTED',
          closed: true,
          statusLabel: 'Turned away by Jane',
        ),
        (
          canAnswer: false,
          tone: 'rejected',
          message: 'Already turned away by Jane.',
        ),
      );
    });

    test(
      'isAtGateNow handles yesterday answerable, yesterday closed, and 21:30 UTC Nairobi rollover',
      () {
        // Answerable yesterday -> still shown.
        expect(
          isAtGateNow(
            canAnswer: true,
            askedAt: '2026-12-14T10:00:00.000Z',
            today: today,
          ),
          isTrue,
        );
        // Closed yesterday -> hidden.
        expect(
          isAtGateNow(
            canAnswer: false,
            askedAt: '2026-12-14T10:00:00.000Z',
            today: today,
          ),
          isFalse,
        );
        // 21:30 UTC on Dec 14 is 00:30 EAT on Dec 15 -> counts as today in Nairobi!
        expect(
          isAtGateNow(
            canAnswer: false,
            askedAt: '2026-12-14T21:30:00.000Z',
            today: today,
          ),
          isTrue,
        );
      },
    );
  });
}
