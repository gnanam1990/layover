/**
 * The host's items that a program selected, in the host's own order. A program can pick a subset, but it
 * cannot rerank what code ranked: ids it lists in another order, or ids the host does not have, change
 * nothing.
 */
export function inHostOrder<T>(items: readonly T[], ids: readonly string[], idOf: (item: T) => string): T[] {
  const picked = new Set(ids);
  return items.filter((item) => picked.has(idOf(item)));
}
