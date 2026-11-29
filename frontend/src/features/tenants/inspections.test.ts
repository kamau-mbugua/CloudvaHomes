import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AREAS,
  compareItems,
  draftFromInspection,
  inspectionSignatureLabels,
} from './inspections';

describe('DEFAULT_AREAS', () => {
  it('matches the server and mobile checklist', () => {
    expect(DEFAULT_AREAS).toEqual([
      'Living room', 'Kitchen', 'Bedrooms', 'Bathroom & toilet', 'Doors & locks',
      'Windows & grilles', 'Walls & paint', 'Floors', 'Electrical fittings', 'Plumbing & taps',
    ]);
  });
});

describe('compareItems', () => {
  it('flags areas that got worse and keeps areas only in one inspection', () => {
    expect(compareItems(
      [{ area: 'Kitchen', condition: 'GOOD', photoUploadIds: [] }, { area: 'Floors', condition: 'FAIR', photoUploadIds: [] }],
      [{ area: 'kitchen', condition: 'POOR', photoUploadIds: [] }, { area: 'Balcony', condition: 'GOOD', photoUploadIds: [] }],
    )).toEqual([
      { area: 'Kitchen', before: 'GOOD', after: 'POOR', worse: true },
      { area: 'Floors', before: 'FAIR', after: undefined, worse: false },
      { area: 'Balcony', before: undefined, after: 'GOOD', worse: false },
    ]);
  });
});

describe('draftFromInspection', () => {
  it('starts a new inspection from the default areas, all good', () => {
    const d = draftFromInspection(undefined, '2026-11-04');
    expect(d.inspectedOn).toBe('2026-11-04');
    expect(d.items.map((i) => i.area)).toEqual([...DEFAULT_AREAS]);
    expect(d.items.every((i) => i.condition === 'GOOD' && i.photoUploadIds.length === 0)).toBe(true);
  });

  it('starts a move-out from the move-in areas when there is one', () => {
    const d = draftFromInspection(undefined, '2026-11-04', [{ area: 'Shop floor', condition: 'FAIR', photoUploadIds: ['p'] }]);
    expect(d.items).toEqual([{ area: 'Shop floor', condition: 'GOOD', note: '', photoUploadIds: [] }]);
  });

  it('starts a new move-in from the unit’s previous inspection areas when provided', () => {
    const d = draftFromInspection(undefined, '2026-11-26', undefined, ['Balcony', 'Pantry']);
    expect(d.items.map((i) => i.area)).toEqual(['Balcony', 'Pantry']);
  });
});

describe('inspectionSignatureLabels', () => {
  it('formats staff, reopen warning, and tenant labels when signed', () => {
    expect(
      inspectionSignatureLabels({
        signature: {
          typedName: 'Ivy Tenant',
          signedAt: '2026-11-26T09:15:00.000Z',
          sentTo: '+2547•••••801',
          hasDrawing: true,
          witnessedBy: 'Olive Owner',
        },
      }),
    ).toEqual({
      staffSignedText:
        'Signed on the phone by Ivy Tenant on 26 Nov 2026 (code sent to +2547•••••801), witnessed by Olive Owner',
      reopenWarning: "Reopening withdraws the tenant's signature.",
      tenantSignedText: 'You signed this on 26 Nov 2026',
    });
  });

  it('returns nulls when unsigned or when a signature was superseded (null)', () => {
    expect(inspectionSignatureLabels({ signature: undefined })).toEqual({
      staffSignedText: null,
      reopenWarning: null,
      tenantSignedText: null,
    });
    expect(inspectionSignatureLabels({ signature: null })).toEqual({
      staffSignedText: null,
      reopenWarning: null,
      tenantSignedText: null,
    });
  });
});
