/**
 * Appends in place: copying the list on every insert was quadratic for hub organizations (a
 * department with thousands of agreements; bench/stress, 2026-10-14).
 */
export function append<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

/** Items by key; keys and items keep their first-seen order. */
export function groupBy<K, V>(items: Iterable<V>, keyOf: (item: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const item of items) append(groups, keyOf(item), item);
  return groups;
}

/** The item with the highest key; of equals, the last one. */
export function latestBy<V>(items: Iterable<V>, keyOf: (item: V) => string): V | undefined {
  let latest: V | undefined;
  for (const item of items) if (latest === undefined || keyOf(item) >= keyOf(latest)) latest = item;
  return latest;
}

/** A copy with the named fields only: what gets published is listed, never everything on file. */
export function pick<T extends object, K extends keyof T>(record: T, ...keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, record[key]])) as Pick<T, K>;
}
