const DEFAULT_PERCENT = 5;

export interface Customer {
  /** The discount agreed with the customer, in percent. 0 means that none was agreed. */
  percent?: number;
}

/** The price in cents after the discount. A customer without an agreement gets the default one. */
export function discounted(cents: number, customer: Customer): number {
  const percent = customer.percent || DEFAULT_PERCENT;
  return Math.round((cents * (100 - percent)) / 100);
}
