import { describe, expect, it } from 'vitest';
import { getAllPages, MAX_PAGE_SIZE } from './allPages';
import type { PageEnvelope } from './types';

function fakeApi(total: number) {
  const calls: Record<string, unknown>[] = [];
  const get = async <T,>(_path: string, query: Record<string, unknown>): Promise<PageEnvelope<T>> => {
    calls.push(query);
    const page = Number(query.page);
    const size = Number(query.pageSize);
    const rows = Array.from({ length: total }, (_, i) => i + 1).slice((page - 1) * size, page * size);
    return { data: rows as T[], meta: { page, pageSize: size, total, pages: Math.max(1, Math.ceil(total / size)) } };
  };
  return { get, calls };
}

describe('getAllPages', () => {
  it('reads every page past the 100-row cap, in order', async () => {
    const { get, calls } = fakeApi(234);
    const all = await getAllPages<number>('/units', { propertyId: 'p1' }, get);
    expect(all.data).toHaveLength(234);
    expect(all.data[0]).toBe(1);
    expect(all.data[233]).toBe(234);
    expect(all.meta.total).toBe(234);
    expect(calls.map((c) => c.page)).toEqual([1, 2, 3]);
    expect(calls.every((c) => c.pageSize === MAX_PAGE_SIZE && c.propertyId === 'p1')).toBe(true);
  });

  it('makes one request when everything fits on the first page', async () => {
    const { get, calls } = fakeApi(0);
    const all = await getAllPages<number>('/properties', {}, get);
    expect(all.data).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
