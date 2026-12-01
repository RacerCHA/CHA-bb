import { load } from "cheerio";
import { networks, type Platform } from "./platforms";
const numberText = /^\d[\d .,\u00a0\u202f]*(?:[KMB])?$/i;
export function countLabel(value: unknown): string | null {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 0
      ? value.toLocaleString("ru-RU")
      : null;
  if (typeof value !== "string" || !numberText.test(value.trim())) return null;
  const raw = value.trim();
  return /^\d+$/.test(raw) ? Number(raw).toLocaleString("ru-RU") : raw;
}
export async function audience(p: Platform) {
  if (!networks[p].handle) return null;
  const id = encodeURIComponent(networks[p].handle);
  const endpoint: Record<Platform, string> = {
    telegram: `https://t.me/s/${id}`,
    twitch: `https://decapi.me/twitch/followcount/${id}`,
    tiktok: networks.tiktok.url,
    instagram: networks.instagram.url + "?hl=en",
    boosty: `https://api.boosty.to/v1/blog/${id}`,
    youtube: networks.youtube.url + "/about?hl=en",
  };
  const res = await fetch(endpoint[p], {
    headers: {
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": "Mozilla/5.0",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Error("Audience HTTP " + res.status);
  if (p === "boosty") {
    const d = await res.json();
    return d.blogUrl === networks.boosty.handle ? countLabel(d.count?.subscribers) : null;
  }
  const body = await res.text();
  if (p === "twitch") return countLabel(body);
  const $ = load(body);
  if (p === "telegram")
    return countLabel(
      $(".tgme_channel_info_counter")
        .filter(
          (_, e) => $(e).find(".counter_type").text().trim() === "subscribers",
        )
        .find(".counter_value")
        .first()
        .text(),
    );
  if (p === "tiktok") {
    const u = JSON.parse(
      $("#__UNIVERSAL_DATA_FOR_REHYDRATION__").text() || "{}",
    ).__DEFAULT_SCOPE__?.["webapp.user-detail"]?.userInfo;
    return u?.user?.uniqueId === networks.tiktok.handle
      ? countLabel(u.stats?.followerCount)
      : null;
  }
  if (p === "instagram") {
    const summary = $('meta[property="og:description"]').attr("content") || "";
    return countLabel(summary.match(/^([\d,. KMB]+) Followers/i)?.[1]);
  }
  return countLabel(
    body.match(/"subscriberCountText":"([\d., KMB]+) subscribers?"/i)?.[1],
  );
}
