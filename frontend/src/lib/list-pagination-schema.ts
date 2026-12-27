/**
 * The shared wire shape of a list page (`has_more`, `total_is_capped`).
 *
 * Kept apart from `list-pagination.ts` so components that import its text
 * helpers do not load Zod.
 */
import { z } from "zod";

import { hasMoreAgreesWithTotal, pageHoldsRows } from "./list-pagination";

/** The common pagination fields of a list page response. */
export const wirePaginationShape = {
  limit: z.number().int().min(1).max(100),
  offset: z.number().int().min(0),
  count: z.number().int().min(0),
  total: z.number().int().min(0),
  has_more: z.boolean(),
  total_is_capped: z.boolean(),
};

/** A strict list pagination that renames its flags to camelCase. */
export const wirePaginationSchema = z
  .object(wirePaginationShape)
  .strict()
  .transform(({ has_more, total_is_capped, ...pagination }) => ({
    ...pagination,
    hasMore: has_more,
    totalIsCapped: total_is_capped,
  }));

/** The same page, refused when its counts do not agree with each other. */
export const checkedPaginationSchema = wirePaginationSchema.refine(
  (page) => pageHoldsRows(page, page.count) && hasMoreAgreesWithTotal(page),
);
