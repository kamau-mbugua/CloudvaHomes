import { describe, expect, it } from 'vitest';
import { orderVendorsForRequest } from './vendorPickerRules';

describe('orderVendorsForRequest', () => {
  it('orders in-area + trade, in-area only, trade only, then neither, and marks outside service area', () => {
    const vendors = [
      { id: 'v4', name: 'Delta General', trades: ['ELECTRICAL'], propertyIds: ['p-other'] },
      { id: 'v3', name: 'Charlie Plumbing', trades: ['PLUMBING'], propertyIds: ['p-other'] },
      { id: 'v2', name: 'Bravo Electric', trades: ['ELECTRICAL'], propertyIds: ['p-1'] },
      { id: 'v1', name: 'Alpha Plumbing', trades: ['PLUMBING'], propertyIds: [] },
    ];

    const ordered = orderVendorsForRequest(vendors, 'p-1', 'PLUMBING');
    expect(ordered.map((o) => o.vendor.id)).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(ordered[0]!.label).toBe('Alpha Plumbing');
    expect(ordered[1]!.label).toBe('Bravo Electric (other trade)');
    expect(ordered[2]!.label).toBe('Charlie Plumbing (outside service area)');
    expect(ordered[3]!.label).toBe('Delta General (outside service area, other trade)');
  });
});
