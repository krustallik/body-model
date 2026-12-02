export const HISTORY_PAGE_SIZE = 10;
export const HISTORY_MAX_PAGE = 1_000_000;

export type HistoryDateKeyPage = {
  dateKeys: string[];
  page: number;
  pageCount: number;
  totalDateKeys: number;
  hasPrevious: boolean;
  hasNext: boolean;
};

/** Paginate the unique union of health and training dates, newest first. */
export function historyDateKeyPage(input: {
  healthDateKeys: readonly string[];
  trainingDateKeys: readonly string[];
  requestedPage: number;
  pageSize?: number;
}): HistoryDateKeyPage {
  const pageSize = input.pageSize ?? HISTORY_PAGE_SIZE;
  const allDateKeys = [...new Set([...input.healthDateKeys, ...input.trainingDateKeys])]
    .sort((left, right) => right.localeCompare(left));
  const pageCount = Math.ceil(allDateKeys.length / pageSize);
  const page = pageCount === 0 ? 1 : Math.min(Math.max(1, input.requestedPage), pageCount);
  const start = (page - 1) * pageSize;
  return {
    dateKeys: allDateKeys.slice(start, start + pageSize),
    page,
    pageCount,
    totalDateKeys: allDateKeys.length,
    hasPrevious: page > 1,
    hasNext: pageCount > 0 && page < pageCount,
  };
}
