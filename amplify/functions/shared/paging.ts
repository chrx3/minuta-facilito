type Page<T> = { data: T[]; nextToken?: string | null; errors?: unknown };

/**
 * Reads a filtered list to the end, or until `max` items are found.
 * A filtered list call scans one page of the table and then filters it, so a page can come back short
 * (or empty) with more to read: a single call is never enough to count or list what matches.
 */
export async function collect<T>(fetchPage: (nextToken: string | null) => Promise<Page<T>>, max = 2000) {
  const items: T[] = [];
  let nextToken: string | null = null;
  do {
    const page: Page<T> = await fetchPage(nextToken);
    if (page.errors) throw new Error(`List failed: ${JSON.stringify(page.errors)}`);
    items.push(...page.data);
    nextToken = page.nextToken ?? null;
  } while (nextToken && items.length < max);
  return items;
}
