import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/staff/staff_widgets.dart';

void main() {
  test(
    'maintenance categories are the ones the API accepts, not expense ones',
    () {
      // backend/src/modules/maintenance/maintenance.dto.ts MAINTENANCE_CATEGORIES
      expect(maintenanceCategoryLabel.keys.toSet(), {
        'PLUMBING',
        'ELECTRICAL',
        'APPLIANCE',
        'CARPENTRY',
        'PAINTING',
        'PEST_CONTROL',
        'STRUCTURAL',
        'OTHER',
      });
      expect(maintenanceCategoryLabel.containsKey('REPAIRS'), isFalse);
    },
  );
}
