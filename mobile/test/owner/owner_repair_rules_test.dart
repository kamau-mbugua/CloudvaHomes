import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/owner/owner_repair_rules.dart';

void main() {
  test('13. ownerRepairLocation shows Unit N or Whole property', () {
    expect(
      ownerRepairLocation(propertyName: 'Acacia', unitNumber: '4'),
      'Acacia · Unit 4',
    );
    expect(
      ownerRepairLocation(propertyName: 'Acacia', unitNumber: null),
      'Acacia · Whole property',
    );
    expect(
      ownerRepairLocation(propertyName: 'Acacia', unitNumber: '  '),
      'Acacia · Whole property',
    );
  });

  test('14. ownerAgencyHint handles one agency and multiple agencies', () {
    expect(
      ownerAgencyHint(const ['Apex Agency', 'Apex Agency']),
      'Apex Agency will tell the vendor once you approve.',
    );
    expect(
      ownerAgencyHint(const ['Apex Agency', 'Summit Estates']),
      'The agency will tell the vendor once you approve.',
    );
    expect(
      ownerAgencyHint(const <String>[]),
      'The agency will tell the vendor once you approve.',
    );
  });

  test(
    '15. mergeOwnerRepairs sorts waiting oldest-first, caps decided newest-first at 5, and filters by property',
    () {
      final pending = <({String id, String prop, String? req, String? dec})>[
        (id: 'p-new', prop: 'prop-1', req: '2026-12-12T10:00:00Z', dec: null),
        (id: 'p-old', prop: 'prop-2', req: '2026-12-10T10:00:00Z', dec: null),
        (id: 'p-mid', prop: 'prop-1', req: '2026-12-11T10:00:00Z', dec: null),
      ];
      final decided = <({String id, String prop, String? req, String? dec})>[
        for (var i = 1; i <= 7; i++)
          (
            id: 'd-$i',
            prop: i.isOdd ? 'prop-1' : 'prop-2',
            req: null,
            dec: '2026-12-0${i}T10:00:00Z',
          ),
      ];

      final all = mergeOwnerRepairs(
        pending: pending,
        decided: decided,
        propertyIdOf: (x) => x.prop,
        requestedAtOf: (x) => x.req,
        decidedAtOf: (x) => x.dec,
      );
      expect(all.waiting.map((e) => e.id).toList(), [
        'p-old',
        'p-mid',
        'p-new',
      ]);
      expect(all.decided.map((e) => e.id).toList(), [
        'd-7',
        'd-6',
        'd-5',
        'd-4',
        'd-3',
      ]);

      final filtered = mergeOwnerRepairs(
        pending: pending,
        decided: decided,
        propertyIdOf: (x) => x.prop,
        requestedAtOf: (x) => x.req,
        decidedAtOf: (x) => x.dec,
        selectedPropertyId: 'prop-1',
      );
      expect(filtered.waiting.map((e) => e.id).toList(), ['p-mid', 'p-new']);
      expect(filtered.decided.map((e) => e.id).toList(), [
        'd-7',
        'd-5',
        'd-3',
        'd-1',
      ]);
    },
  );

  test(
    '16. ownerDecisionBody returns {} for blank and trimmed note otherwise',
    () {
      expect(ownerDecisionBody(null), const <String, Object?>{});
      expect(ownerDecisionBody('   '), const <String, Object?>{});
      expect(ownerDecisionBody('  Go ahead  '), {'note': 'Go ahead'});
    },
  );

  test('mergeOwnerRepairs puts repairs without a date last', () {
    final rows = <({String id, String? at})>[
      (id: 'no-date', at: null),
      (id: 'new', at: '2026-12-12T10:00:00Z'),
      (id: 'old', at: '2026-12-10T10:00:00Z'),
    ];
    final merged = mergeOwnerRepairs(
      pending: rows,
      decided: rows,
      propertyIdOf: (_) => 'p',
      requestedAtOf: (x) => x.at,
      decidedAtOf: (x) => x.at,
    );
    expect(merged.waiting.map((e) => e.id), ['old', 'new', 'no-date']);
    expect(merged.decided.map((e) => e.id), ['new', 'old', 'no-date']);
  });
}
