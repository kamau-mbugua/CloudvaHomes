import { isGsm7, smsSegments } from '../../tenant-portal/broadcast-rules.js';
import { guestSms, stayReceiptSms } from './messages.js';

describe('stays/rules/messages — guestSms', () => {
  const base = {
    biz: 'Diani Stays',
    unit: 'Coral Reef Villa',
    checkIn: '2026-12-12',
    checkOut: '2026-12-15',
    code: 'B00001',
    link: 'https://diani.kodihub.co.ke/b/tok123',
  };

  it('formats REQUESTED', () => {
    expect(guestSms('REQUESTED', base)).toBe(
      "Diani Stays: we got your request for Coral Reef Villa, 12 Dec to 15 Dec. We'll reply in 24 hours. Booking B00001: https://diani.kodihub.co.ke/b/tok123",
    );
  });

  it('formats CONFIRMED with and without link', () => {
    expect(guestSms('CONFIRMED', base)).toBe(
      'Diani Stays: your stay at Coral Reef Villa, 12 Dec to 15 Dec is confirmed. Booking B00001: https://diani.kodihub.co.ke/b/tok123',
    );
    expect(guestSms('CONFIRMED', { ...base, link: '' })).toBe(
      'Diani Stays: your stay at Coral Reef Villa, 12 Dec to 15 Dec is confirmed. Booking B00001.',
    );
  });

  it('formats PAY_NOW', () => {
    expect(
      guestSms('PAY_NOW', {
        ...base,
        amount: 650000n,
      }),
    ).toBe(
      'Diani Stays: your request is accepted. Pay KES 6,500 within 12 hours to keep the dates: https://diani.kodihub.co.ke/b/tok123',
    );
  });

  it('formats HELD (instant booking) with the real hold window, not the 12-hour request window', () => {
    expect(guestSms('HELD', { ...base, amount: 650000n, window: '15 minutes' })).toBe(
      'Diani Stays: booking B00001 (12 Dec to 15 Dec) is held for you. Pay KES 6,500 within 15 minutes to confirm: https://diani.kodihub.co.ke/b/tok123',
    );
    expect(guestSms('HELD', { ...base, amount: 650000n, window: '2 hours', link: '' })).toBe(
      'Diani Stays: booking B00001 (12 Dec to 15 Dec) is held for you. Pay KES 6,500 within 2 hours to confirm.',
    );
  });

  it('formats PAYMENT', () => {
    expect(
      guestSms('PAYMENT', {
        ...base,
        amount: 400000n,
        due: 900000n,
      }),
    ).toBe('Diani Stays: we received KES 4,000 for booking B00001. Still to pay: KES 9,000.');
  });

  it('formats DECLINED', () => {
    expect(guestSms('DECLINED', base)).toBe(
      "Diani Stays: sorry, Coral Reef Villa isn't available for 12 Dec to 15 Dec.",
    );
  });

  it('formats EXPIRED', () => {
    expect(guestSms('EXPIRED', base)).toBe(
      "Diani Stays: your booking B00001 wasn't paid in time, so the dates were released.",
    );
  });

  it('formats CANCELLED', () => {
    expect(
      guestSms('CANCELLED', {
        ...base,
        refund: 650000n,
      }),
    ).toBe('Diani Stays: booking B00001 is cancelled. Refund: KES 6,500.');
  });

  it('formats BALANCE_DUE', () => {
    expect(
      guestSms('BALANCE_DUE', {
        ...base,
        due: 900000n,
      }),
    ).toBe(
      'Diani Stays: KES 9,000 is due for your stay on 12 Dec. Pay here: https://diani.kodihub.co.ke/b/tok123',
    );
  });

  it('formats CHECKIN_INFO', () => {
    expect(
      guestSms('CHECKIN_INFO', {
        ...base,
        time: '14:00',
        instructions: 'Ask for Joseph at the gate.',
      }),
    ).toBe('Diani Stays: welcome on 12 Dec! Check-in from 14:00. Ask for Joseph at the gate.');
  });

  it('keeps every guest SMS in the plain SMS alphabet (160 characters a unit, not 70)', () => {
    const events = [
      'REQUESTED',
      'CONFIRMED',
      'HELD',
      'PAY_NOW',
      'PAYMENT',
      'DECLINED',
      'EXPIRED',
      'CANCELLED',
      'BALANCE_DUE',
      'CHECKIN_INFO',
    ] as const;
    for (const e of events) {
      const data = { ...base, amount: 650000n, due: 900000n, refund: 0n, time: '14:00' };
      const text = guestSms(e, data);
      expect(isGsm7(text), `${e}: ${text}`).toBe(true);
      // Without a booking link every one fits a single SMS.
      expect(smsSegments(guestSms(e, { ...data, link: '' })), e).toBe(1);
    }
  });

  it('shows cents only when an amount has them', () => {
    expect(guestSms('PAYMENT', { ...base, amount: 400050n, due: 0n })).toBe(
      'Diani Stays: we received KES 4,000.50 for booking B00001. Fully paid, thank you.',
    );
  });

  it('says when a payment confirmed the stay', () => {
    expect(guestSms('PAYMENT', { ...base, amount: 275000n, due: 275000n, confirmed: true })).toBe(
      'Diani Stays: we received KES 2,750 for booking B00001. Your stay is confirmed. Still to pay: KES 2,750.',
    );
  });

  it('adds a short map link to the check-in details', () => {
    const text = guestSms('CHECKIN_INFO', {
      ...base,
      time: '14:00',
      instructions: 'Collect keys from the guard.',
      mapLink: 'https://maps.google.com/?q=-1.292066,36.787194',
    });
    expect(text).toBe(
      'Diani Stays: welcome on 12 Dec! Check-in from 14:00. Collect keys from the guard. Map: https://maps.google.com/?q=-1.292066,36.787194',
    );
    expect(smsSegments(text)).toBe(1);
  });

  it('adds Check in here link on CHECKIN_INFO only when arrivalLink is absent (Phase 22, slice 2 — unit test 2)', () => {
    const withCheckIn = guestSms('CHECKIN_INFO', {
      ...base,
      time: '14:00',
      instructions: 'Ask for Joseph.',
      checkInLink: 'https://go.kodihq.co.ke/chk1',
    });
    expect(withCheckIn).toBe(
      'Diani Stays: welcome on 12 Dec! Check-in from 14:00. Ask for Joseph. Check in here: https://go.kodihq.co.ke/chk1',
    );
    expect(isGsm7(withCheckIn)).toBe(true);

    // When both are passed, Arrival details wins and Check in here is omitted (never both).
    const withBoth = guestSms('CHECKIN_INFO', {
      ...base,
      time: '14:00',
      instructions: 'Ask for Joseph.',
      arrivalLink: 'https://go.kodihq.co.ke/arr1',
      checkInLink: 'https://go.kodihq.co.ke/chk1',
    });
    expect(withBoth).toContain('Arrival details: https://go.kodihq.co.ke/arr1');
    expect(withBoth).not.toContain('Check in here:');

    // With neither, no booking link is appended.
    const withNeither = guestSms('CHECKIN_INFO', {
      ...base,
      time: '14:00',
      instructions: 'Ask for Joseph.',
    });
    expect(withNeither).not.toContain('Arrival details:');
    expect(withNeither).not.toContain('Check in here:');
  });

  it('formats REVIEW_REQUEST and fits one SMS with the link whole for long names (Phase 22, slice 3 — unit test 3)', () => {
    const link = 'https://go.kodihq.co.ke/Rev123456789';
    const normal = guestSms('REVIEW_REQUEST', {
      ...base,
      link,
    });
    expect(normal).toBe(
      `Diani Stays: thanks for staying at Coral Reef Villa! How was it? Leave a review: ${link}`,
    );
    expect(isGsm7(normal)).toBe(true);
    expect(smsSegments(normal)).toBe(1);

    // Long business name and long listing title still fit 1 SMS with the link intact.
    const longText = guestSms('REVIEW_REQUEST', {
      ...base,
      biz: 'Diani Beachfront Luxury Holiday Villas and Apartments Management Ltd',
      unit: 'Oceanview Penthouse Suite with Private Rooftop Infinity Pool and Garden',
      link,
    });
    expect(longText).toContain(`Leave a review: ${link}`);
    expect(longText.length).toBeLessThanOrEqual(160);
    expect(isGsm7(longText)).toBe(true);
    expect(smsSegments(longText)).toBe(1);

    // A long business name alone: only the name is shortened; the listing title stays whole.
    const longBiz = guestSms('REVIEW_REQUEST', {
      ...base,
      biz: 'Diani Beachfront Luxury Holiday Villas and Apartments Management Ltd',
      link,
    });
    expect(longBiz.length).toBeLessThanOrEqual(160);
    expect(longBiz).toMatch(/^Diani Beachfront [^:]*\.: thanks for staying at Coral Reef Villa! /);
    expect(longBiz.endsWith(`Leave a review: ${link}`)).toBe(true);
  });
});

describe('stayReceiptSms', () => {
  const link = 'https://go.kodihub.co.ke/AbCdEfGhIjKl';
  it('names the receipt, amount and booking, with the link', () => {
    expect(
      stayReceiptSms({
        biz: 'Makini Homes',
        number: 'SRC-2026-000006',
        amount: 1_400_000n,
        code: 'B00007',
        link,
      }),
    ).toBe(`Makini Homes: receipt SRC-2026-000006 for KES 14,000 (booking B00007). View: ${link}`);
  });

  it('stays within one SMS for a long business name, keeping the link whole', () => {
    const text = stayReceiptSms({
      biz: 'The Very Long Named Serviced Apartments and Holiday Homes of Kilimani',
      number: 'SRC-2026-000006',
      amount: 123_456_700n,
      code: 'B00007',
      link,
    });
    expect(text.length).toBeLessThanOrEqual(160);
    expect(text.endsWith(link)).toBe(true);
  });
});
