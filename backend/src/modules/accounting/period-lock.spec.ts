import { describe, expect, it } from 'vitest';
import { buildEffectiveChart } from './chart.js';
import { buildJournal, type JournalRecords } from './journal-math.js';
import {
  boundaryAt,
  lateWindows,
  type LockBoundaryEvent,
  monthsToRecordForLock,
  postingDate,
  postingDateWithLate,
} from './period-lock.js';

const chart = buildEffectiveChart([], [], { channels: [], chargeNames: [] });

function emptyRecords(): JournalRecords {
  return {
    invoices: [],
    voidedInvoices: [],
    creditNotes: [],
    payments: [],
    allocations: [],
    deposits: [],
    expenses: [],
    voidedExpenses: [],
    vendorBillsPaid: [],
  };
}

describe('period-lock.ts (unit tests 1–4)', () => {
  it('1. boundaryAt handles no events, locks, later locks, unlock to earlier, unlock to null, PENDING/REJECTED ignored, and exact timestamp t', () => {
    const t1 = new Date('2025-04-02T09:00:00Z');
    const t2 = new Date('2025-05-02T09:00:00Z');
    const t3 = new Date('2025-05-10T09:00:00Z');
    const t4 = new Date('2025-05-15T09:00:00Z');

    expect(boundaryAt([], t1)).toBeNull();

    const events: LockBoundaryEvent[] = [
      { id: '1', status: 'APPLIED', throughPeriod: '2025-03', appliedAt: t1 },
      { id: '2', status: 'APPLIED', throughPeriod: '2025-04', appliedAt: t2 },
      { id: '3', status: 'PENDING', throughPeriod: '2025-02', appliedAt: null },
      { id: '4', status: 'REJECTED', throughPeriod: '2025-01', appliedAt: t2 },
      { id: '5', status: 'APPLIED', throughPeriod: '2025-02', appliedAt: t3 },
      { id: '6', status: 'APPLIED', throughPeriod: null, appliedAt: t4 },
    ];

    // Before first lock
    expect(boundaryAt(events, new Date('2025-04-01T23:59:59Z'))).toBeNull();
    // Exactly at t1 counts
    expect(boundaryAt(events, t1)).toBe('2025-03');
    // At t2 -> later lock (REJECTED at t2 is ignored)
    expect(boundaryAt(events, t2)).toBe('2025-04');
    // At t3 -> unlock to earlier month
    expect(boundaryAt(events, t3)).toBe('2025-02');
    // At t4 -> unlock to null
    expect(boundaryAt(events, t4)).toBeNull();

    // monthsToRecordForLock caps at 24 latest
    expect(monthsToRecordForLock('2025-01', '2025-03')).toEqual(['2025-02', '2025-03']);
    const capped = monthsToRecordForLock(null, '2026-12', 24);
    expect(capped).toHaveLength(24);
    expect(capped[0]).toBe('2025-01');
    expect(capped[23]).toBe('2026-12');
  });

  it('2. postingDate keeps pre-lock and open-month dates, moves late records to 1st after boundary, respects unlock, and keeps late records late after a later unlock', () => {
    const lockTime = new Date('2025-04-02T09:00:00Z');
    const unlockTime = new Date('2025-04-10T09:00:00Z');
    const events: LockBoundaryEvent[] = [
      { id: '1', status: 'APPLIED', throughPeriod: '2025-03', appliedAt: lockTime },
      { id: '2', status: 'APPLIED', throughPeriod: null, appliedAt: unlockTime },
    ];

    // Created before lock -> keeps date
    expect(postingDate('2025-03-14', new Date('2025-04-01T12:00:00Z'), events)).toBe('2025-03-14');
    // Created after lock, open month -> keeps date
    expect(postingDate('2025-04-03', new Date('2025-04-03T12:00:00Z'), events)).toBe('2025-04-03');
    // Created while locked, dated in locked month -> moves to 2025-04-01 (and stays late even though unlockTime exists later!)
    expect(postingDateWithLate('2025-03-14', new Date('2025-04-05T12:00:00Z'), events)).toEqual({
      date: '2025-04-01',
      lateFrom: '2025-03-14',
    });
    // Created after unlock -> back in its own month
    expect(postingDateWithLate('2025-03-14', new Date('2025-04-11T12:00:00Z'), events)).toEqual({
      date: '2025-03-14',
      lateFrom: null,
    });
  });

  it('3. Allocations use the later of payment and invoice posting dates, and landlord entries with that allocationId get the same date', () => {
    const lockTime = new Date('2025-04-02T09:00:00Z');
    const events: LockBoundaryEvent[] = [
      { id: '1', status: 'APPLIED', throughPeriod: '2025-03', appliedAt: lockTime },
    ];

    // Invoice created before lock in March; payment dated March 20 created AFTER lock -> payment posts 2025-04-01
    const invPost = postingDate('2025-03-01', new Date('2025-03-01T08:00:00Z'), events);
    const payPost = postingDate('2025-03-20', new Date('2025-04-05T08:00:00Z'), events);
    const allocNatural = payPost >= invPost ? payPost : invPost;
    const allocPost = postingDate(allocNatural, new Date('2025-04-05T08:00:00Z'), events);
    expect(allocPost).toBe('2025-04-01');

    const r = emptyRecords();
    r.allocations = [
      {
        id: 'alloc-1',
        paymentNumber: 'RCT-1',
        paymentDate: '2025-03-20',
        invoiceNumber: 'INV-1',
        invoiceIssueDate: '2025-03-01',
        postingDate: allocPost,
        lateFrom: '2025-03-20',
        propertyId: 'prop-1',
        tenantName: 'Jane',
        amount: 1_000_000n,
      },
    ];
    r.landlordEntries = [
      {
        id: 'le-col',
        bucket: 'PAYABLE',
        kind: 'COLLECTION',
        occurredAt: '2025-03-20',
        invoiceIssueDate: '2025-03-01',
        postingDate: allocPost,
        lateFrom: '2025-03-20',
        amount: 1_000_000n,
        propertyId: 'prop-1',
        landlordName: 'Lucy',
        memo: 'Rent',
        number: 'INV-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-comm',
        bucket: 'PAYABLE',
        kind: 'COMMISSION',
        occurredAt: '2025-03-20',
        invoiceIssueDate: null,
        postingDate: allocPost,
        lateFrom: '2025-03-20',
        amount: -100_000n,
        propertyId: 'prop-1',
        landlordName: 'Lucy',
        memo: 'Commission',
        number: 'INV-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
    ];

    const entries = buildJournal(r, chart);
    expect(entries.map((e) => [e.source.kind, e.date, e.lateFrom])).toEqual([
      ['ALLOCATION', '2025-04-01', '2025-03-20'],
      ['LANDLORD_COLLECTION', '2025-04-01', '2025-03-20'],
      ['LANDLORD_COMMISSION', '2025-04-01', '2025-03-20'],
    ]);
  });

  it('4. Late entry carries lateFrom and the memo suffix; on-time entry has neither', () => {
    const r = emptyRecords();
    r.expenses = [
      {
        id: 'exp-late',
        date: '2025-04-01',
        lateFrom: '2025-03-14',
        category: 'REPAIRS',
        name: 'Pipe fix',
        payee: 'Bob',
        amount: 200_000n,
        propertyId: 'prop-1',
        hasVendorBill: false,
        vendorBillNumber: null,
      },
      {
        id: 'exp-ontime',
        date: '2025-04-05',
        category: 'CLEANING',
        name: 'Sweep',
        payee: null,
        amount: 50_000n,
        propertyId: 'prop-1',
        hasVendorBill: false,
        vendorBillNumber: null,
      },
    ];

    const entries = buildJournal(r, chart);
    const late = entries.find((e) => e.source.id === 'exp-late')!;
    const onTime = entries.find((e) => e.source.id === 'exp-ontime')!;

    expect(late.lateFrom).toBe('2025-03-14');
    expect(late.memo).toBe('Pipe fix · Bob (dated 14/03/2025, booked late)');
    expect('lateFrom' in onTime).toBe(false);
    expect(onTime.memo).toBe('Sweep');
  });

  // ── Added at review ──

  it('lateWindows: the spans when the books were locked through the month before', () => {
    const t1 = new Date('2025-04-03T08:00:00Z');
    const t2 = new Date('2025-05-04T08:00:00Z');
    const t3 = new Date('2025-05-20T08:00:00Z');
    const t4 = new Date('2025-06-02T08:00:00Z');
    const events = [
      { id: 'a', status: 'APPLIED' as const, throughPeriod: '2025-03', appliedAt: t1 },
      { id: 'b', status: 'APPLIED' as const, throughPeriod: '2025-04', appliedAt: t2 },
      { id: 'c', status: 'APPLIED' as const, throughPeriod: '2025-03', appliedAt: t3 },
      { id: 'd', status: 'PENDING' as const, throughPeriod: '2025-01', appliedAt: null },
      { id: 'e', status: 'REJECTED' as const, throughPeriod: '2025-03', appliedAt: t4 },
    ];
    expect(lateWindows([], '2025-04')).toEqual([]);
    expect(lateWindows(events, '2025-04')).toEqual([
      { from: t1, to: t2 },
      { from: t3, to: null },
    ]);
    expect(lateWindows(events, '2025-05')).toEqual([{ from: t2, to: t3 }]);
    expect(lateWindows(events, '2025-06')).toEqual([]);
  });
});
