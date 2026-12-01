import { networks } from "./platforms";
import type { MonthReport } from "./platforms";
const base = "https://graph.instagram.com/v27.0/";
async function get(token: string, path: string) {
    const r = await fetch(base + path, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error("Instagram Insights HTTP " + r.status);
    return r.json();
}

export async function instagramProfile(token: string) {
  const profile = await get(token, "me?fields=user_id,username,followers_count");
  if (
    !networks.instagram.handle ||
    profile.username?.toLowerCase() !== networks.instagram.handle.toLowerCase() ||
    !/^\d+$/.test(String(profile.user_id))
  )
    throw Error("Другой профиль Instagram");
  return profile;
}

export async function instagramInsights(token: string, now = Date.now()) {
  const profile = await instagramProfile(token);
  const day = 86400,
    until = Math.floor(now / (day * 1000)) * day,
    since = until - 30 * day;
  const report = await get(
    token,
    profile.user_id +
      "/insights?" +
      new URLSearchParams({
        metric: "views",
        metric_type: "total_value",
        period: "day",
        since: String(since),
        until: String(until),
      }),
  );
  const views = report.data?.find((r: { name: string }) => r.name === "views")
    ?.total_value?.value;
  if (!Number.isSafeInteger(views) || views < 0)
    throw Error("Нет отчёта о просмотрах");
  const date = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
  return {
    followers: profile.followers_count,
    report: {
      views: views.toLocaleString("ru-RU"),
      period: date(since) + " — " + date(until - day),
      checked: now,
    } satisfies MonthReport,
  };
}
