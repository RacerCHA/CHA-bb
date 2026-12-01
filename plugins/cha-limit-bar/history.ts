import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const contextSchema = z.object({
  used: z.number(), capacity: z.number().nullable(), estimated: z.boolean(), at: z.number(),
});
export const historySchema = z.object({
  threads: z.number(), tokens: z.number().nullable(), sessions: z.number(),
  context: contextSchema.nullable(),
});
type ContextSample = z.infer<typeof contextSchema>;
type Reading = {
  providerId: string; hostId: string | null; context: ContextSample | null;
  usage: { session: string; total: number; at: number } | null;
};
type Threads = BbPluginApi["sdk"]["threads"];

export function historyReader(threads: Threads) {
  // An idle conversation's last measurements don't change between panel refreshes.
  const cache = new Map<string, { updated: number; reading: Reading }>();
  return async function read(): Promise<Reading[]> {
    const readings = new Map<string, Reading>();
    for (const archived of [false, true]) {
      for (let offset = 0; ; offset += 100) {
        const page = await threads.list({ archived, limit: 100, offset });
        for (let from = 0; from < page.length; from += 6) {
          await Promise.all(page.slice(from, from + 6).map(async t => {
            const cached = cache.get(t.id);
            if (cached?.updated === t.updatedAt && t.status !== "active") {
              readings.set(t.id, cached.reading);
              return;
            }
            const query = { threadId: t.id, order: "desc" as const, limit: "1" };
            const [[token], [ctx]] = await Promise.all([
              threads.events.list({ ...query, types: ["thread/tokenUsage/updated"] }),
              threads.events.list({ ...query, types: ["thread/contextWindowUsage/updated"] }),
            ]);
            const usage = token?.type === "thread/tokenUsage/updated" ? {
              session: token.data.providerThreadId || t.id,
              total: token.data.tokenUsage.total.totalTokens, at: token.createdAt,
            } : null;
            const c = ctx?.type === "thread/contextWindowUsage/updated" && ctx.data.contextWindowUsage;
            const context = c && c.usedTokens !== null ? {
              used: c.usedTokens, capacity: c.modelContextWindow, estimated: c.estimated, at: ctx.createdAt,
            } : null;
            const reading = { providerId: t.providerId, hostId: t.environmentHostId, usage, context };
            readings.set(t.id, reading);
            cache.set(t.id, { updated: t.updatedAt, reading });
          }));
        }
        if (page.length < 100) break;
      }
    }
    for (const id of cache.keys()) if (!readings.has(id)) cache.delete(id);
    return [...readings.values()];
  };
}

export function summarize(readings: Reading[] | null, provider: string, host?: string) {
  if (!readings) return null;
  const matched = readings.filter(r => r.providerId === provider && (!host || host === r.hostId));
  const sessions = new Map<string, NonNullable<Reading["usage"]>>();
  let context: ContextSample | null = null;
  for (const row of matched) {
    if (row.context && (!context || context.at < row.context.at)) context = row.context;
    if (!row.usage) continue;
    const key = JSON.stringify([row.hostId, row.usage.session]);
    const previous = sessions.get(key);
    if (!previous || previous.at < row.usage.at) sessions.set(key, row.usage);
  }
  const tokens = sessions.size ? [...sessions.values()].reduce((sum, u) => sum + u.total, 0) : null;
  return { threads: matched.length, tokens, sessions: sessions.size, context };
}
