import { networks } from "./platforms";
import type { MonthReport } from "./platforms";

const hour = 3600000;
export async function telegramMonth(token: string): Promise<MonthReport> {
  const today = new Date(Date.now() + 3 * hour).toISOString().slice(0, 10);
  const until = Date.parse(today + "T00:00:00+03:00") / 1000;
  const start = until - 30 * 86400;
  const query = new URLSearchParams({
    token,
    channelId: "@" + networks.telegram.handle,
    startDate: String(start),
    endDate: String(until - 1),
    group: "day",
  });
  const response = await fetch(
    "https://api.tgstat.ru/channels/views?" + query,
    { signal: AbortSignal.timeout(10000) },
  );
  if (!response.ok) throw Error("TGStat недоступен");
  const payload = await response.json();
  const days = new Map<string, number>();
  if (payload.status !== "ok" || !Array.isArray(payload.response))
    throw Error("TGStat не вернул отчёт");
  for (const r of payload.response)
    if (
      typeof r.period === "string" &&
      Number.isSafeInteger(r.views_count) &&
      r.views_count >= 0
    )
      days.set(r.period, r.views_count);
  const date = (stamp: number) =>
    new Date((stamp + 10800) * 1000).toISOString().slice(0, 10);
  let views = 0;
  for (let stamp = start; stamp < until; stamp += 86400) {
    const v = days.get(date(stamp));
    if (v === undefined) throw Error("Неполный период TGStat");
    views += v;
  }
  return {
    views: views.toLocaleString("ru-RU"),
    period: date(start) + " — " + date(until - 86400),
    checked: Date.now(),
  };
}
