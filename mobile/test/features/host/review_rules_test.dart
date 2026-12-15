import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/host/review_rules.dart';

void main() {
  test(
    '1. reviewSummary: 0, 1 and several reviews, with and without average',
    () {
      expect(reviewSummary(0, null), 'No reviews yet');
      expect(reviewSummary(0, 4.5), 'No reviews yet');
      expect(reviewSummary(1, 4.8), '★ 4.8 · 1 review');
      expect(reviewSummary(1, null), '1 review');
      expect(reviewSummary(12, 4.0), '★ 4.0 · 12 reviews');
      expect(reviewSummary(12, null), '12 reviews');
    },
  );

  test('2. reviewModerationLine: REPORTED, KEPT, REMOVED, and NONE', () {
    // 2026-11-26T22:30:00Z is 27 Nov 2026 in Nairobi (UTC+3).
    expect(
      reviewModerationLine(
        state: 'REPORTED',
        reportedAt: '2026-11-26T22:30:00Z',
        reportReason: 'OFFENSIVE',
      ),
      'Reported to KodiHQ on 27 Nov 2026: Abusive, hateful or threatening',
    );
    expect(
      reviewModerationLine(state: 'KEPT', decisionNote: 'Meets guidelines.'),
      'KodiHQ kept this review: Meets guidelines.',
    );
    expect(
      reviewModerationLine(state: 'KEPT', decisionNote: '   '),
      'KodiHQ kept this review.',
    );
    expect(
      reviewModerationLine(
        state: 'REMOVED',
        decisionNote: 'Contained personal phone number.',
      ),
      'Removed by KodiHQ: Contained personal phone number.',
    );
    expect(reviewModerationLine(state: 'REMOVED'), 'Removed by KodiHQ.');
    expect(reviewModerationLine(state: 'NONE'), isNull);
  });

  test('3. Reports and replies: note requirement, trimming, blank to null', () {
    for (final r in reviewReportReasons) {
      expect(reportNoteRequired(r.value), r.value == 'OTHER');
    }
    expect(reportBody('OFFENSIVE', '  Rude language  '), {
      'reason': 'OFFENSIVE',
      'note': 'Rude language',
    });
    expect(reportBody('NOT_A_GUEST', '   '), {
      'reason': 'NOT_A_GUEST',
      'note': null,
    });
    expect(replyBody('  Thank you for staying!  '), {
      'text': 'Thank you for staying!',
    });
  });

  test('4. Registration: summary, document labels, and person ID line', () {
    expect(
      registrationSummary(
        completedAt: '2026-12-01T08:00:00Z',
        arrivalTime: '15:00',
        carPlate: 'KDA 123A',
      ),
      'Done · Arrival 15:00 · Car KDA 123A',
    );
    expect(
      registrationSummary(completedAt: null, arrivalTime: '14:00'),
      'Not yet complete · Arrival 14:00',
    );
    expect(registrationSummary(completedAt: '2026-12-01T08:00:00Z'), 'Done');
    expect(registrationSummary(), 'Not yet complete');

    expect(idDocumentLabel('NATIONAL_ID'), 'National ID');
    expect(idDocumentLabel('PASSPORT'), 'Passport');
    expect(idDocumentLabel('OTHER'), 'Other');
    expect(idDocumentLabel(null), '—');

    expect(
      personIdLine(
        document: 'NATIONAL_ID',
        nationality: 'Kenyan',
        idNumber: '•••••5678',
      ),
      'National ID · Kenyan · •••••5678',
    );
    expect(
      personIdLine(document: null, nationality: '', idNumber: null),
      '— · — · —',
    );
  });

  test('5. Ratings: earlierRatingsText and guestRatingBody', () {
    expect(earlierRatingsText(4.5, 1), 'Earlier stays: ★ 4.5 from 1 rating');
    expect(earlierRatingsText(4.0, 3), 'Earlier stays: ★ 4.0 from 3 ratings');
    expect(guestRatingBody(4, '  Left the place spotless  '), {
      'stars': 4,
      'note': 'Left the place spotless',
    });
    expect(guestRatingBody(2, '   '), {'stars': 2, 'note': null});
  });

  test('An unknown report reason is shown as sent', () {
    expect(reviewReportReasonLabel('SOMETHING_NEW'), 'SOMETHING_NEW');
  });
}
