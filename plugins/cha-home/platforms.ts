import { profile } from "./profile";
import { z } from "zod";
export const platformId = z.enum([
  "telegram",
  "twitch",
  "tiktok",
  "instagram",
  "boosty",
  "youtube",
]);
export type Platform = z.infer<typeof platformId>;
function channel(key: Platform, name: string, color: string, page: string, studio: string) {
  const handle = profile[key].trim().replace(/^@/, "");
  const encoded = encodeURIComponent(handle);
  return { name, color, handle, url: handle ? page.replace("{id}", encoded) : "",
    studio: handle ? studio.replace("{id}", encoded) : "" };
}
export const networks = {
  telegram: channel("telegram", "Telegram", "#2584b3", "https://t.me/{id}", "https://tgstat.ru/channel/@{id}/stat"),
  twitch: channel("twitch", "Twitch", "#8351c4", "https://www.twitch.tv/{id}", "https://dashboard.twitch.tv/u/{id}/channel-analytics"),
  tiktok: channel("tiktok", "TikTok", "#187878", "https://www.tiktok.com/@{id}", "https://www.tiktok.com/tiktokstudio/analytics"),
  instagram: channel("instagram", "Instagram", "#bd4275", "https://instagram.com/{id}/", "https://www.instagram.com/accounts/insights/"),
  boosty: channel("boosty", "Boosty", "#bc541c", "https://boosty.to/{id}", "https://boosty.to/{id}/blog/statistics"),
  youtube: channel("youtube", "YouTube", "#be383a", "https://www.youtube.com/channel/{id}", "https://studio.youtube.com/channel/{id}/analytics/tab-overview"),
};

export const monthReport = z.object({
  views: z.string(),
  period: z.string(),
  checked: z.number(),
});
export type MonthReport = z.infer<typeof monthReport>;
export const socialRow = z.object({
  platform: platformId,
  followers: z.string().nullable(),
  checked: z.number().nullable(),
  report: monthReport.nullable(),
  status: z.enum([
    "connect",
    "waiting",
    "ready",
    "reconnect",
    "period",
    "metric",
    "unavailable",
  ]),
  attempted: z.number().nullable(),
});
export type SocialRow = z.infer<typeof socialRow>;
export const repository = z.object({
  name: z.string(),
  url: z.string().url(),
  pushed: z.string(),
  language: z.string().nullable(),
  branch: z.string(),
  stars: z.number(),
  forks: z.number(),
});
