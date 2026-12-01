import { networks } from "./platforms";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { audience, countLabel } from "./audience";
import { instagramProfile } from "./instagram";
import { platformId, type Platform, type SocialRow } from "./platforms";

const fourHours = 4 * 60 * 60 * 1000;

export function socialService(bb: BbPluginApi) {
  const settings = bb.settings.define({
    instagramToken: {
      type: "string",
      label: "Instagram · токен аккаунта (необязательно)",
      secret: true,
    },
  });
  const key = (p: Platform) => "social:v2:" + p;
  const saved = async (p: Platform): Promise<SocialRow> =>
    (await bb.storage.kv.get<SocialRow>(key(p))) ?? {
      platform: p, followers: null, checked: null, attempted: null,
      report: null, status: "connect",
    };

  async function followers(p: Platform) {
    if (p === "instagram") {
      const { instagramToken } = await settings.get();
      if (instagramToken) {
        const profile = await instagramProfile(instagramToken).catch(() => null);
        const count = countLabel(profile?.followers_count);
        if (count !== null) return count;
      }
    }
    return audience(p);
  }

  let disposed = false;
  bb.onDispose(() => { disposed = true; });
  async function collect(p: Platform, force: boolean) {
    if (!networks[p].handle) return;
    const previous = await saved(p);
    if (!force && previous.attempted && Date.now() - previous.attempted < fourHours)
      return;
    const value = await followers(p).catch(() => null);
    if (disposed) return;
    const now = Date.now();
    await bb.storage.kv.set(key(p), {
      ...previous,
      followers: value ?? previous.followers,
      checked: value === null ? previous.checked : now,
      attempted: now,
    });
  }

  let pending: Promise<void> | undefined;
  function refresh(force: boolean) {
    if (!pending) {
      pending = Promise.all(platformId.options.map(p => collect(p, force)))
        .then(() => { if (!disposed) bb.rpc.experimental_invalidate(["socials"]); })
        .finally(() => { pending = undefined; });
    }
    return pending;
  }

  bb.background.schedule("social-metrics", "17 */4 * * *", () => refresh(true));
  void refresh(false).catch(() => bb.log.warn("Не удалось обновить счётчики при запуске"));
  return {
    async socials() {
      return Promise.all(platformId.options.map(saved));
    },
    async syncSocials() {
      await refresh(true);
      return null;
    },
  };
}
