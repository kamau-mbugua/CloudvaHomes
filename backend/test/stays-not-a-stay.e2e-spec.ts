import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CALENDAR_FETCH_TRANSPORT,
  type CalendarFetchTransport,
  type SafeFetchCalendarRequest,
  type SafeFetchCalendarResult,
} from '../src/common/http/safe-fetch.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { DarajaClient } from '../src/modules/mpesa/daraja.client.js';
import {
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => String(major * 100);
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const yyyymmdd = (iso: string) => iso.replace(/-/g, '');

function makeIcs(events: Array<{ uid: string; start: string; end: string; summary?: string }>) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0'];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTART;VALUE=DATE:${yyyymmdd(e.start)}`,
      `DTEND;VALUE=DATE:${yyyymmdd(e.end)}`,
      ...(e.summary ? [`SUMMARY:${e.summary}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

class FakeDaraja extends DarajaClient {
  pushes: Array<{ amountKes: number; phone: string }> = [];

  stkPush(_t: unknown, r: { amountKes: number; phone: string }) {
    this.pushes.push({ amountKes: r.amountKes, phone: r.phone });
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_TEST_1' });
  }

  stkQuery() {
    return Promise.resolve({ resultCode: null, resultDesc: 'Still processing' });
  }

  registerC2b() {
    return Promise.resolve();
  }
}

describe('Phase 20, slice 4 — Only stays take stay actions (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let host: Session;
  let fakeDaraja: FakeDaraja;

  const TODAY = todayInNairobi();

  const fakeResponses = new Map<
    string,
    (req: SafeFetchCalendarRequest) => SafeFetchCalendarResult | Promise<SafeFetchCalendarResult>
  >();

  const fakeTransport: CalendarFetchTransport = {
    async fetch(req: SafeFetchCalendarRequest): Promise<SafeFetchCalendarResult> {
      const handler = fakeResponses.get(req.url);
      if (!handler) {
        return {
          ok: false,
          notModified: false,
          statusCode: 404,
          body: null,
          etag: null,
          error: 'The calendar link answered 404',
        };
      }
      return handler(req);
    },
  };

  const req = (method: 'get' | 'post' | 'delete', s: Session, path: string) =>
    t.http()[method](`/api/v1${path}`).set(auth(s));
  const check = (res: { status: number; body: unknown }, status: number) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as { data: any; error?: { code: string; message: string } };
  };
  const post = async (s: Session, path: string, body: object, status = 201) =>
    check(await req('post', s, path).send(body), status);
  const del = async (s: Session, path: string, status = 204) =>
    check(await req('delete', s, path), status);

  async function seedListing(code: string) {
    const prop = await post(host, '/properties', {
      name: `Property ${code}`,
      code,
      county: 'Nairobi',
      location: 'Kilimani',
    });
    const propertyId = prop.data.id as string;
    const listing = await post(host, '/host/listings', {
      propertyId,
      unitNumber: 'A1',
      title: `Listing ${code}`,
      nightlyPrice: KES(8_000),
      maxGuests: 4,
      published: true,
    });
    return {
      propertyId,
      unitId: listing.data.unitId as string,
      listingId: listing.data.id as string,
    };
  }

  async function createExternalBlock(listingId: string, start: string, end: string) {
    const url = `https://www.airbnb.com/calendar/ical/${listingId}-${start}.ics`;
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: `ext-${start}`, start, end, summary: 'Reserved' }]),
      etag: null,
      error: null,
    }));
    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url,
    });
    const ev = await t.prisma.externalEvent.findFirstOrThrow({
      where: { feedId: created.data.feed.id, uid: `ext-${start}` },
    });
    expect(ev.bookingId).not.toBeNull();
    return ev.bookingId!;
  }

  beforeAll(async () => {
    fakeDaraja = new FakeDaraja();
    t = await createTestApp([], (b) =>
      b
        .overrideProvider(CALENDAR_FETCH_TRANSPORT)
        .useValue(fakeTransport)
        .overrideProvider(DarajaClient)
        .useValue(fakeDaraja),
    );
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    fakeResponses.clear();
    fakeDaraja.pushes.length = 0;
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner: host } = await onboardOrg(t, admin, {
      name: 'Kilimani Stays',
      kind: 'HOST',
      ownerEmail: 'ns-owner@example.invalid',
      ownerPhone: '+254700300001',
    }));
  });

  it('1. Status actions on imported and manual blocks return 409 NOT_A_STAY (including dry-run cancel and future blocks)', async () => {
    const { listingId, unitId } = await seedListing('NS1');

    // Imported block starting today.
    const extId = await createExternalBlock(listingId, TODAY, addDays(TODAY, 2));
    // Manual block starting today on non-overlapping dates? Use a second listing or future dates:
    // Put manual block starting today on listing 2, and a future manual block on listing 1.
    const { unitId: unit2 } = await seedListing('NS1B');
    const manualTodayId = (
      await post(host, '/host/blocks', {
        unitId: unit2,
        from: TODAY,
        to: addDays(TODAY, 2),
      })
    ).data.id as string;

    // Future manual block (before its check-in day -> must get NOT_A_STAY, not TOO_EARLY).
    const manualFutureId = (
      await post(host, '/host/blocks', {
        unitId,
        from: addDays(TODAY, 10),
        to: addDays(TODAY, 12),
      })
    ).data.id as string;

    for (const blockId of [extId, manualTodayId]) {
      for (const [path, body] of [
        [`/host/bookings/${blockId}/check-in`, {}],
        [`/host/bookings/${blockId}/no-show`, {}],
        [`/host/bookings/${blockId}/cancel`, { dryRun: true }],
        [`/host/bookings/${blockId}/cancel`, { reason: 'Try cancel' }],
        [`/host/bookings/${blockId}/accept`, {}],
        [`/host/bookings/${blockId}/decline`, { reason: 'Try decline' }],
        [`/host/bookings/${blockId}/check-out`, {}],
        [`/host/bookings/${blockId}/write-off`, { reason: 'Try write-off' }],
      ] as Array<[string, object]>) {
        const res = await post(host, path, body, 409);
        expect(res.error?.code, `${path} should return NOT_A_STAY`).toBe('NOT_A_STAY');
      }

      const row = await t.prisma.booking.findUniqueOrThrow({ where: { id: blockId } });
      expect(row.status).toBe('CONFIRMED');
    }

    // Future block gets NOT_A_STAY, not TOO_EARLY.
    const futureCheckIn = await post(host, `/host/bookings/${manualFutureId}/check-in`, {}, 409);
    expect(futureCheckIn.error?.code).toBe('NOT_A_STAY');
    const futureNoShow = await post(host, `/host/bookings/${manualFutureId}/no-show`, {}, 409);
    expect(futureNoShow.error?.code).toBe('NOT_A_STAY');
  });

  it('2. Money actions on a block return 409 NOT_A_STAY and record/send nothing', async () => {
    const { listingId } = await seedListing('NS2');
    const extId = await createExternalBlock(listingId, TODAY, addDays(TODAY, 3));

    const payRes = await post(
      host,
      `/host/bookings/${extId}/payments`,
      { amount: KES(8_000), method: 'CASH' },
      409,
    );
    expect(payRes.error?.code).toBe('NOT_A_STAY');

    const refundRes = await post(
      host,
      `/host/bookings/${extId}/refunds`,
      { amount: KES(2_000), method: 'CASH', note: 'Test' },
      409,
    );
    expect(refundRes.error?.code).toBe('NOT_A_STAY');

    const mpesaRes = await post(
      host,
      `/host/bookings/${extId}/mpesa-prompt`,
      { amount: KES(8_000), phone: '+254722111222' },
      409,
    );
    expect(mpesaRes.error?.code).toBe('NOT_A_STAY');

    expect(await t.prisma.stayPayment.count({ where: { bookingId: extId } })).toBe(0);
    expect(fakeDaraja.pushes).toHaveLength(0);
  });

  it('3. Unblock still removes a manual block, and a real stay checks in, pays, and checks out', async () => {
    const { listingId, unitId } = await seedListing('NS3');

    const manualId = (
      await post(host, '/host/blocks', {
        unitId,
        from: addDays(TODAY, 10),
        to: addDays(TODAY, 12),
      })
    ).data.id as string;
    await del(host, `/host/blocks/${manualId}`, 200);
    const removed = await t.prisma.booking.findUniqueOrThrow({ where: { id: manualId } });
    expect(removed.status).toBe('CANCELLED');

    // A stay on the same listing still checks in, records payment, and checks out.
    const stay = (
      await post(host, '/host/bookings', {
        listingId,
        checkIn: TODAY,
        checkOut: addDays(TODAY, 2),
        guests: 2,
        guest: { name: 'Amina Hassan', phone: '+254722111009' },
      })
    ).data as { id: string; total: string };

    const checkedIn = await post(host, `/host/bookings/${stay.id}/check-in`, {}, 200);
    expect(checkedIn.data.status).toBe('CHECKED_IN');

    await post(host, `/host/bookings/${stay.id}/payments`, {
      amount: stay.total,
      method: 'CASH',
    });

    const checkedOut = await post(host, `/host/bookings/${stay.id}/check-out`, {}, 200);
    expect(checkedOut.data.status).toBe('COMPLETED');
  });
});
