/**
 * Limits for the short writes a model recalculation makes. Prisma's default of 5 seconds is too
 * little when the server is busy: the write expires and the whole recalculation starts again.
 */
export const RECALCULATION_WRITE_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
