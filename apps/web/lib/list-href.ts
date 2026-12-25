/** The address of one page of a filtered list. Used by server pages and client components alike. */
export function listHref(path: string, filter: Record<string, string | null>, page = 1): string {
  const query = new URLSearchParams(Object.entries(filter).flatMap(([k, v]) => (v ? [[k, v]] : [])));
  if (page > 1) query.set("page", String(page));
  return query.size > 0 ? `${path}?${query}` : path;
}
