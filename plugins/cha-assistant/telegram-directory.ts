import type { DB } from "./db";
import { meta, setMeta } from "./db";
import type { ChatName } from "./telegram-links";

// The account read by the shared connector owns the directory cache.
// A failed lookup keeps the last readable name and allows offline reports.
export function telegramDirectory(
  db: DB,
  owner: () => string,
  lookup: (id: string) => Promise<ChatName>,
  list?: () => Promise<ChatName[]>,
) {
  type Cached = { peer?: ChatName; until: number };
  const pending = new Map<string, Promise<ChatName | undefined>>();
  const key = (account: string, id: string) =>
    "telegramPeer:" + account + ":" + id.toLowerCase();
  function remember(peer: ChatName, account = owner()) {
    if (!account || !peer.name || /^-?\d+$/.test(peer.name)) return;
    const data: Cached = { peer, until: Date.now() + 86400000 };
    for (const id of [peer.id, ...(peer.username ? ["@" + peer.username] : [])])
      setMeta(db, key(account, id), data);
  }
  let recent:
    { account: string; until: number; value: Promise<ChatName[]> } | undefined;
  async function exactTitle(id: string, account: string) {
    if (!list) return;
    if (!recent || recent.account !== account || recent.until < Date.now())
      recent = { account, until: Date.now() + 600000, value: list() };
    const candidates = (await recent.value).filter(
      (peer) => peer.name.trim().toLowerCase() === id.slice(6),
    );
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  async function find(id: string, account: string) {
    const k = key(account, id);
    const cached = meta<Cached>(db, k, { until: 0 });
    if (cached.until > Date.now()) return cached.peer;
    let busy = pending.get(k);
    if (!busy) {
      busy = (id.startsWith("title:") ? exactTitle(id, account) : lookup(id))
        .then(
          (peer) => {
            if (peer) remember(peer, account);
            if (id.startsWith("title:"))
              setMeta(db, k, {
                ...(peer ? { peer } : {}),
                until: Date.now() + 600000,
              });
            return peer;
          },
          () => {
            setMeta(db, k, { ...cached, until: Date.now() + 600000 });
            return cached.peer;
          },
        )
        .finally(() => pending.delete(k));
      pending.set(k, busy);
    }
    return busy;
  }
  async function resolve(addresses: string[]) {
    const account = owner();
    const result: Record<string, ChatName> = {};
    if (!account) return result;
    const ids = [...new Set(addresses)].slice(0, 150);
    // MTProto lookups are network requests. Bound the fanout for long archived reports.
    for (let i = 0; i < ids.length; i += 4) {
      await Promise.all(
        ids.slice(i, i + 4).map(async (id) => {
          const peer = await find(id, account);
          if (peer) result[id] = peer;
        }),
      );
    }
    return result;
  }
  return { remember, resolve };
}
