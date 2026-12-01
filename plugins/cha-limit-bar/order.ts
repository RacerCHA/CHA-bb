export function parseOrder(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function applyOrder<T extends { key: string }>(saved: unknown, items: T[]): T[] {
  const order = Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : parseOrder(saved);
  const rank = new Map(order.map((key, index) => [key, index]));
  const known = items.filter(item => rank.has(item.key)).sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
  const rest = items.filter(item => !rank.has(item.key));
  return [...known, ...rest];
}

export const piKey = (id: string) => `pi:${id}`;
export const providerKey = (id: string) => `provider:${id}`;
