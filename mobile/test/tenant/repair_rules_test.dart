import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/tenant/repair_rules.dart';

void main() {
  test('1. every stage label and tone, plus unknown fallback', () {
    final cases = <String, (String, String)>{
      'REPORTED': ('Reported', 'bad'),
      'ARRANGED': ('Arranged', 'warn'),
      'IN_PROGRESS': ('Under way', 'warn'),
      'CHECKING': ('Being checked', 'warn'),
      'RESOLVED': ('Resolved', 'good'),
      'CANCELLED': ('Cancelled', 'neutral'),
    };
    for (final e in cases.entries) {
      expect(tenantStageLabel(e.key), e.value.$1, reason: e.key);
      expect(tenantStageTone(e.key), e.value.$2, reason: e.key);
    }
    expect(tenantStageLabel('SOMETHING_NEW'), 'SOMETHING_NEW');
    expect(tenantStageTone('SOMETHING_NEW'), 'neutral');
  });

  test('2. tenantStageDisplay maps 5 steps to 0..4 and CANCELLED to -1', () {
    const steps = [
      'REPORTED',
      'ARRANGED',
      'IN_PROGRESS',
      'CHECKING',
      'RESOLVED',
    ];
    for (var i = 0; i < steps.length; i++) {
      final d = tenantStageDisplay(steps[i]);
      expect(d.isCancelled, isFalse, reason: steps[i]);
      expect(d.activeIndex, i, reason: steps[i]);
    }
    final cancelled = tenantStageDisplay('CANCELLED');
    expect(cancelled.isCancelled, isTrue);
    expect(cancelled.activeIndex, -1);
    expect(cancelled.label, 'Cancelled');
  });

  test('3. tenantRatingDisplay handles canRate and hasRating', () {
    expect(tenantRatingDisplay(canRate: true, hasRating: false), (
      showRateButton: true,
      showSavedRating: false,
    ));
    expect(tenantRatingDisplay(canRate: true, hasRating: true), (
      showRateButton: false,
      showSavedRating: true,
    ));
    expect(tenantRatingDisplay(canRate: false, hasRating: true), (
      showRateButton: false,
      showSavedRating: true,
    ));
    expect(tenantRatingDisplay(canRate: false, hasRating: false), (
      showRateButton: false,
      showSavedRating: false,
    ));
  });

  test('4. showRepairTarget true only with targetAt and active stage', () {
    expect(
      showRepairTarget(stage: 'IN_PROGRESS', targetAt: '2026-12-20T10:00:00Z'),
      isTrue,
    );
    expect(showRepairTarget(stage: 'IN_PROGRESS', targetAt: null), isFalse);
    expect(showRepairTarget(stage: 'IN_PROGRESS', targetAt: ''), isFalse);
    expect(
      showRepairTarget(stage: 'RESOLVED', targetAt: '2026-12-20T10:00:00Z'),
      isFalse,
    );
    expect(
      showRepairTarget(stage: 'CANCELLED', targetAt: '2026-12-20T10:00:00Z'),
      isFalse,
    );
  });

  test('5. tenantRatingBody trims comment and omits blank comment', () {
    expect(tenantRatingBody(stars: 4, comment: '  Quick fix  '), {
      'stars': 4,
      'comment': 'Quick fix',
    });
    expect(tenantRatingBody(stars: 5, comment: '   '), {'stars': 5});
    expect(tenantRatingBody(stars: 5, comment: null), {'stars': 5});
  });
}
