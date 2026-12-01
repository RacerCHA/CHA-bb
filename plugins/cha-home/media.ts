import { networks } from "./platforms";
import { load } from "cheerio";
import type { Channel } from "./contract";

export type Source = "youtube" | "telegram";
const feeds: Record<Source, string> = {
  youtube:
    "https://www.youtube.com/feeds/videos.xml?channel_id=" + encodeURIComponent(networks.youtube.handle),
  telegram: "https://t.me/s/" + encodeURIComponent(networks.telegram.handle),
};

export async function readChannel(source: Source): Promise<Channel["videos"]> {
  if (!networks[source].handle) return [];
  const res = await fetch(feeds[source], { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error("Feed HTTP " + res.status);
  const $ = load(await res.text(), { xmlMode: source === "youtube" });
  if (source === "youtube") {
    if (!$("feed").length) throw new Error("Invalid YouTube feed");
    return $("entry")
      .slice(0, 3)
      .toArray()
      .flatMap((el) => {
        const entry = $(el);
        const id = entry.find("yt\\:videoId").text();
        const views = entry.find("media\\:statistics").attr("views");
        if (!/^[\w-]{11}$/.test(id) || !views || !/^\d+$/.test(views))
          return [];
        return [
          {
            title: entry.children("title").text(),
            views: Number(views).toLocaleString("ru-RU"),
            url: "https://youtu.be/" + id,
          },
        ];
      });
  }
  if (!$(".tgme_channel_info_header").length)
    throw new Error("Invalid Telegram feed");
  return $(".tgme_widget_message[data-post]")
    .toArray()
    .reverse()
    .flatMap((el) => {
      const post = $(el);
      const path = post.attr("data-post") || "";
      const views = post.find(".tgme_widget_message_views").text().trim();
      if (
        !(path.split("/")[0]?.toLowerCase() === networks.telegram.handle.toLowerCase() && /^\d+$/.test(path.split("/")[1] ?? "") && path.split("/").length === 2) ||
        !views ||
        !post.find("video,.tgme_widget_message_video_player").length
      )
        return [];
      const title = post
        .find(".tgme_widget_message_text")
        .first()
        .text()
        .trim()
        .slice(0, 110);
      return [
        {
          title: title || "Видеопост №" + path.split("/")[1],
          views,
          url: "https://t.me/" + path,
        },
      ];
    })
    .slice(0, 3);
}
