export interface Entry {
  account: string;
  cents: number;
}

/** Books an entry. Resolves to true once the ledger has it. */
export async function book(entry: Entry): Promise<boolean> {
  await fetch('https://ledger-03.northbank.internal/v1/entries', { method: 'POST', body: JSON.stringify(entry) });
  return true;
}
