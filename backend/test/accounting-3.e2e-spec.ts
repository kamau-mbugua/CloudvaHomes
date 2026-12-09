import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseCsv } from '../src/common/http/csv.js';
import { periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (n: number) => n * 100;

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

describe('Phase 24, slice 3 — Monthly journal export (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let propertyId: string;
  let tenantId: string;
  let cashChannelId: string;

  const TODAY = todayInNairobi();
  const PERIOD = periodOf(TODAY);
  const RUN_DATE = `${PERIOD}-01`;
  const PASTEL_PERIOD = Number(PERIOD.slice(5, 7));

  const post = async (s: Session, path: string, body: object = {}, status = 201) => {
    const res = await t.http().post(`/api/v1${path}`).set(auth(s)).send(body);
    if (res.status !== status) {
      throw new Error(
        `POST ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  const put = async (s: Session, path: string, body: object = {}, status = 200) => {
    const res = await t.http().put(`/api/v1${path}`).set(auth(s)).send(body);
    if (res.status !== status) {
      throw new Error(
        `PUT ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    if (res.status !== status) {
      throw new Error(
        `GET ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  const downloadRaw = async (s: Session, path: string, expectedStatus = 200) => {
    const res = await t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(s))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (chunk: Buffer | string) =>
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'binary') : chunk),
        );
        r.on('end', () => cb(null, Buffer.concat(chunks)));
        r.on('error', (err: Error) => cb(err, Buffer.alloc(0)));
      });
    if (res.status !== expectedStatus) {
      throw new Error(
        `GET ${path} expected ${expectedStatus}, got ${res.status}: ${(res.body as Buffer).toString('utf8')}`,
      );
    }
    return res;
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma, 'exp-admin@hodi.invalid');
    admin = await login(t, 'exp-admin@hodi.invalid');
    const onboarded = await onboardOrg(t, admin, {
      name: 'Export Estates',
      kind: 'LANDLORD',
      ownerEmail: 'exp-owner@hodi.invalid',
      ownerPhone: '+254727300001',
    });
    owner = onboarded.owner;
    orgId = onboarded.orgId;

    const prop = (await post(owner, '/properties', { name: 'Kilimani Court', code: 'KC' }))
      .data as {
      id: string;
    };
    propertyId = prop.id;

    const unit = (
      await post(owner, '/units', { propertyId, number: 'A1', rentAmount: KES(25_000) })
    ).data as { id: string };

    const tenancy = (
      await post(owner, '/tenancies', {
        unitId: unit.id,
        tenant: { firstName: 'Jane', lastName: 'Wanjiru', phone: '+254727300002' },
        startDate: RUN_DATE,
        billingDay: 1,
        rentAmount: KES(25_000),
      })
    ).data as { tenant: { id: string } };
    tenantId = tenancy.tenant.id;

    await post(owner, '/invoices/run', { date: RUN_DATE }, 200);
    const ch = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Office Cash' }))
      .data as { id: string };
    cashChannelId = ch.id;

    await post(owner, '/payments', {
      tenantId,
      channelId: cashChannelId,
      amount: KES(25_000),
      receivedAt: TODAY,
      notifyTenant: false,
    });
  });

  it('9. Downloads each format with right headers, valid content, and a recorded JournalExport matching sha256(bytes)', async () => {
    const journal = (await get(owner, `/accounting/journal?period=${PERIOD}`)).data as {
      entries: { lines: unknown[] }[];
      totals: { debit: number; credit: number };
    };
    const tb = (await get(owner, `/accounting/trial-balance?period=${PERIOD}`)).data as {
      totals: { debit: number; credit: number };
    };
    const totalLines = journal.entries.reduce((s, e) => s + e.lines.length, 0);

    // 1. Generic CSV
    const csvRes = await downloadRaw(owner, `/accounting/export?period=${PERIOD}&format=csv`);
    expect(csvRes.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csvRes.headers['content-disposition']).toBe(
      `attachment; filename="journal-${PERIOD}.csv"`,
    );
    expect(csvRes.headers['cache-control']).toBe('private, no-store');
    const csvBuf = csvRes.body as Buffer;
    const parsedCsv = parseCsv(csvBuf.toString('utf8'));
    const csvDebitSum = parsedCsv.rows.reduce(
      (s, r) => s + (r.values.debit ? Math.round(Number(r.values.debit) * 100) : 0),
      0,
    );
    expect(csvDebitSum).toBe(tb.totals.debit);

    // 2. XLSX (binary byte-for-byte)
    const xlsxRes = await downloadRaw(owner, `/accounting/export?period=${PERIOD}&format=xlsx`);
    expect(xlsxRes.headers['content-type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(xlsxRes.headers['content-disposition']).toBe(
      `attachment; filename="journal-${PERIOD}.xlsx"`,
    );
    const xlsxBuf = xlsxRes.body as Buffer;
    expect(xlsxBuf.subarray(0, 2).toString('ascii')).toBe('PK');
    const unzipped = unzipSync(xlsxBuf);
    expect(Object.keys(unzipped).sort()).toHaveLength(7);

    // 3. Sage Pastel
    const pastelRes = await downloadRaw(
      owner,
      `/accounting/export?period=${PERIOD}&format=pastel&pastelPeriod=${PASTEL_PERIOD}`,
    );
    expect(pastelRes.headers['content-type']).toBe('text/csv; charset=us-ascii');
    expect(pastelRes.headers['content-disposition']).toBe(
      `attachment; filename="journal-${PERIOD}-pastel.csv"`,
    );
    const pastelBuf = pastelRes.body as Buffer;
    const pastelLines = pastelBuf.toString('ascii').trimEnd().split('\r\n');
    expect(pastelLines).toHaveLength(totalLines);

    // 4. QuickBooks IIF
    const iifRes = await downloadRaw(
      owner,
      `/accounting/export?period=${PERIOD}&format=iif&dateOrder=DMY`,
    );
    expect(iifRes.headers['content-type']).toBe('text/plain; charset=us-ascii');
    expect(iifRes.headers['content-disposition']).toBe(
      `attachment; filename="journal-${PERIOD}.iif"`,
    );
    const iifBuf = iifRes.body as Buffer;
    const iifRows = iifBuf.toString('ascii').trimEnd().split('\r\n');
    let blockSum = 0;
    let blocks = 0;
    for (const r of iifRows) {
      const cols = r.split('\t');
      if (cols[0] === 'TRNS') blockSum = Math.round(Number(cols[6]) * 100);
      else if (cols[0] === 'SPL') blockSum += Math.round(Number(cols[6]) * 100);
      else if (cols[0] === 'ENDTRNS') {
        expect(blockSum).toBe(0);
        blocks++;
      }
    }
    expect(blocks).toBe(journal.entries.length);

    // Verify all 4 JournalExport rows in DB
    const dbExports = await t.prisma.journalExport.findMany({
      where: { orgId, period: PERIOD },
      orderBy: { createdAt: 'asc' },
    });
    expect(dbExports).toHaveLength(4);
    expect(dbExports.map((e) => e.format)).toEqual(['CSV', 'XLSX', 'PASTEL', 'IIF']);
    expect(dbExports.map((e) => e.fileHash)).toEqual([
      sha256(csvBuf),
      sha256(xlsxBuf),
      sha256(pastelBuf),
      sha256(iifBuf),
    ]);
    for (const row of dbExports) {
      expect(row.entryCount).toBe(journal.entries.length);
      expect(Number(row.totalDebit)).toBe(tb.totals.debit);
    }
  });

  it('10. GET /accounting/exports lists newest first with actor name and flips changedSince after a new payment', async () => {
    await downloadRaw(owner, `/accounting/export?period=${PERIOD}&format=csv`);
    await downloadRaw(owner, `/accounting/export?period=${PERIOD}&format=xlsx`);

    const list1 = (await get(owner, `/accounting/exports?period=${PERIOD}`)).data as {
      currentHash: string;
      exports: { format: string; actor: { name: string }; changedSince: boolean }[];
    };
    expect(list1.exports).toHaveLength(2);
    expect(list1.exports.map((e) => e.format)).toEqual(['XLSX', 'CSV']);
    expect(list1.exports[0]!.actor.name).toBeTruthy();
    expect(list1.exports.every((e) => e.changedSince === false)).toBe(true);

    // Record a new payment in the same month -> books change
    await post(owner, '/payments', {
      tenantId,
      channelId: cashChannelId,
      amount: KES(5_000),
      receivedAt: TODAY,
      notifyTenant: false,
    });

    const list2 = (await get(owner, `/accounting/exports?period=${PERIOD}`)).data as {
      currentHash: string;
      exports: { format: string; changedSince: boolean }[];
    };
    expect(list2.currentHash).not.toBe(list1.currentHash);
    expect(list2.exports.every((e) => e.changedSince === true)).toBe(true);

    // New export after the change shows changedSince: false, earlier ones stay true
    await downloadRaw(owner, `/accounting/export?period=${PERIOD}&format=iif`);
    const list3 = (await get(owner, `/accounting/exports?period=${PERIOD}`)).data as {
      exports: { format: string; changedSince: boolean }[];
    };
    expect(list3.exports.map((e) => [e.format, e.changedSince])).toEqual([
      ['IIF', false],
      ['XLSX', true],
      ['CSV', true],
    ]);
  });

  it('11. Refuses invalid queries and empty/future months with 422 without writing any JournalExport', async () => {
    // Empty month (2024-01 has no entries)
    await get(owner, '/accounting/export?period=2024-01&format=csv', 422);
    // Future month
    await get(owner, '/accounting/export?period=2099-01&format=csv', 422);
    // Bad format
    await get(owner, `/accounting/export?period=${PERIOD}&format=pdf`, 422);
    // Pastel period missing, 0, or 14
    await get(owner, `/accounting/export?period=${PERIOD}&format=pastel`, 422);
    await get(owner, `/accounting/export?period=${PERIOD}&format=pastel&pastelPeriod=0`, 422);
    await get(owner, `/accounting/export?period=${PERIOD}&format=pastel&pastelPeriod=14`, 422);
    // pastelPeriod given for CSV
    await get(owner, `/accounting/export?period=${PERIOD}&format=csv&pastelPeriod=3`, 422);
    // Bad dateOrder
    await get(owner, `/accounting/export?period=${PERIOD}&format=iif&dateOrder=YMD`, 422);
    // dateOrder given for Pastel
    await get(
      owner,
      `/accounting/export?period=${PERIOD}&format=pastel&pastelPeriod=3&dateOrder=DMY`,
      422,
    );

    const count = await t.prisma.journalExport.count({ where: { orgId } });
    expect(count).toBe(0);
  });

  it('12. Chart refusals: custom 1100A mapped to RECEIVABLES refuses Pastel; 40-char 1100 name refuses IIF; neither writes a row', async () => {
    const chart = (await get(owner, '/accounting/chart')).data as {
      accounts: { code: string; name: string; type: string }[];
      mappings: { key: string; code: string }[];
    };

    // Add custom account 1100A (ASSET) and map RECEIVABLES to it
    await put(owner, '/accounting/chart', {
      accounts: [
        ...chart.accounts.map((a) => ({ code: a.code, name: a.name, type: a.type })),
        { code: '1100A', name: 'Receivables Alpha', type: 'ASSET' },
      ],
      mappings: chart.mappings.map((m) =>
        m.key === 'RECEIVABLES' ? { key: m.key, code: '1100A' } : { key: m.key, code: m.code },
      ),
    });

    const pastelErr = await get(
      owner,
      `/accounting/export?period=${PERIOD}&format=pastel&pastelPeriod=${PASTEL_PERIOD}`,
      422,
    );
    expect(pastelErr.error.details[0].message).toContain('1100A');

    // Restore RECEIVABLES to 1100 and rename 1100 to a 40-character name
    await put(owner, '/accounting/chart', {
      accounts: chart.accounts.map((a) => ({
        code: a.code,
        name: a.code === '1100' ? 'Tenant Receivables Very Long AccountName' : a.name,
        type: a.type,
      })),
      mappings: chart.mappings.map((m) => ({ key: m.key, code: m.code })),
    });

    const iifErr = await get(owner, `/accounting/export?period=${PERIOD}&format=iif`, 422);
    expect(iifErr.error.details[0].message).toContain('1100');

    expect(await t.prisma.journalExport.count({ where: { orgId } })).toBe(0);
  });

  it('13. Access: Manager can export, Caretaker gets 403, property-limited staff get 403 PROPERTY_SCOPE, cross-org exports isolated', async () => {
    const roles = (await get(owner, '/roles')).data as { id: string; name: string }[];
    const managerRole = roles.find((r) => r.name === 'Manager')!;
    const caretakerRole = roles.find((r) => r.name === 'Caretaker')!;

    await post(owner, '/users/invitations', {
      firstName: 'Manny',
      lastName: 'Manager',
      email: 'exp-mgr@hodi.invalid',
      roleId: managerRole.id,
    });
    const manager = await acceptInvite(t, 'exp-mgr@hodi.invalid');

    await post(owner, '/users/invitations', {
      firstName: 'Carl',
      lastName: 'Caretaker',
      email: 'exp-care@hodi.invalid',
      roleId: caretakerRole.id,
    });
    const caretaker = await acceptInvite(t, 'exp-care@hodi.invalid');

    await post(owner, '/users/invitations', {
      firstName: 'Scoped',
      lastName: 'Manager',
      email: 'exp-scoped@hodi.invalid',
      roleId: managerRole.id,
      propertyIds: [propertyId],
    });
    const scopedManager = await acceptInvite(t, 'exp-scoped@hodi.invalid');

    // Manager (accounting:view only) can export & list
    await downloadRaw(manager, `/accounting/export?period=${PERIOD}&format=csv`, 200);
    const mgrExports = (await get(manager, `/accounting/exports?period=${PERIOD}`)).data as {
      exports: unknown[];
    };
    expect(mgrExports.exports).toHaveLength(1);

    // Caretaker (no accounting:view) -> 403
    await get(caretaker, `/accounting/export?period=${PERIOD}&format=csv`, 403);
    await get(caretaker, `/accounting/exports?period=${PERIOD}`, 403);

    // Property-limited Manager -> 403 PROPERTY_SCOPE on both routes
    const scopeExp = await get(
      scopedManager,
      `/accounting/export?period=${PERIOD}&format=csv`,
      403,
    );
    expect(scopeExp.error.code).toBe('PROPERTY_SCOPE');
    const scopeList = await get(scopedManager, `/accounting/exports?period=${PERIOD}`, 403);
    expect(scopeList.error.code).toBe('PROPERTY_SCOPE');

    // Another organisation does not see these exports
    const { owner: otherOwner } = await onboardOrg(t, admin, {
      name: 'Other Org',
      kind: 'LANDLORD',
      ownerEmail: 'exp-other@hodi.invalid',
      ownerPhone: '+254727300099',
    });
    const otherList = (await get(otherOwner, `/accounting/exports?period=${PERIOD}`)).data as {
      exports: unknown[];
    };
    expect(otherList.exports).toEqual([]);
  });

  // ── Added at review ──

  it('14. a future month is refused as in the future, not as empty', async () => {
    const body = (await get(owner, '/accounting/export?period=2099-01&format=csv', 422)) as unknown;
    expect(JSON.stringify(body)).toContain('Period cannot be in the future');
  });
});
