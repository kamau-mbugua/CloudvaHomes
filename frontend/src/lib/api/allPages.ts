import { api } from './client';
import type { PageEnvelope } from './types';

/** The API's page size cap (`MAX_PAGE_SIZE` in backend/src/common/http/pagination.ts). */
export const MAX_PAGE_SIZE = 100;

type Query = Record<string, string | number | boolean | null | undefined>;
type GetPage = <T>(path: string, query: Query) => Promise<PageEnvelope<T>>;

const getPage: GetPage = <T>(path: string, query: Query) => api.get<PageEnvelope<T>>(path, query);

/**
 * Every row of a paged list, for lookups that must not stop at the first page: matching
 * an imported CSV's property, landlord or unit names against what already exists. Reads
 * page 1, then the remaining pages together, and returns them as one page.
 */
export async function getAllPages<T>(path: string, query: Query = {}, get: GetPage = getPage): Promise<PageEnvelope<T>> {
  const first = await get<T>(path, { ...query, page: 1, pageSize: MAX_PAGE_SIZE });
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, first.meta.pages - 1) }, (_, i) =>
      get<T>(path, { ...query, page: i + 2, pageSize: MAX_PAGE_SIZE }),
    ),
  );
  const data = [...first.data, ...rest.flatMap((p) => p.data)];
  return { data, meta: { page: 1, pageSize: data.length, total: first.meta.total, pages: 1 } };
}
