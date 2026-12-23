/** The cache key of one invoice total. `month` is 1 to 12. */
export const totalKey = (customer: number, month: number): string => `total:${customer}${month}`;
