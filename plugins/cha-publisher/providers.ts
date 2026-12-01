import { openAsBlob } from "node:fs";
import {
  channels,
  formats,
  type Asset,
  type Channel,
  type Delivery,
} from "./model.ts";
export type Config = Record<string, string | boolean | undefined>;
export interface HandlerContext {
  s: Delivery;
  asset?: Asset;
  cover?: Asset;
  file: (a: Asset) => string;
  mediaUrl: (a: Asset) => string;
  webReel?: (c: HandlerContext, check: boolean) => Promise<Outcome>;
  config: Config;
  observeAccount?: (identity: string) => void;
  http: typeof fetch;
  signal: AbortSignal;
  telegram: (
    input: Record<string, unknown>,
  ) => Promise<{ username: string; canPost: boolean; id?: number }>;
  arm: (phase: string, data?: Record<string, string>) => void;
}
export interface Outcome {
  status: "processing" | "published" | "unverified" | "uncertain" | "failed";
  remoteId?: string;
  url?: string;
  error?: string;
}
export class PublicPostLimit extends Error {}
export class ProviderError extends Error {
  rejected: boolean;
  constructor(message: string, rejected = false) {
    super(message);
    this.rejected = rejected;
  }
}
const wait: Outcome = { status: "processing" };
const bearer = (token: string) => ({ Authorization: "Bearer " + token });
const json = (data: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});
function need(c: HandlerContext, k: string, label: string) {
  const v = c.config[k];
  if (typeof v !== "string" || !v.trim())
    throw Error("Настройки «Публикации» · " + label);
  return v.trim();
}
async function request(
  c: HandlerContext,
  url: string,
  ops: RequestInit = {},
  extra: number[] = [],
) {
  let r: Response;
  try {
    r = await c.http(url, {
      ...ops,
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(180000)]),
      redirect: "error",
    });
  } catch {
    throw new ProviderError("Нет ответа от " + new URL(url).hostname);
  }
  if (!r.ok && !extra.includes(r.status)) {
    const v = await r.json().catch(() => ({}));
    const err =
      v?.error?.message ||
      v?.description ||
      v?.message ||
      v?.error_description ||
      "HTTP " + r.status;
    throw new ProviderError(
      new URL(url).hostname + " · " + String(err).slice(0, 450),
      r.status >= 400 && r.status < 500 && r.status !== 408,
    );
  }
  return r;
}
async function api(c: HandlerContext, url: string, ops: RequestInit = {}) {
  const r = await request(c, url, ops);
  if (r.status === 204) return {};
  // TikTok exposes int64 post IDs. Preserve their digits before JSON number coercion.
  const raw = await r.text();
  const parse = JSON.parse as (
    text: string,
    reviver: (key: string, value: any, ctx?: { source?: string }) => any,
  ) => any;
  const v = parse(raw, (key, value, ctx) =>
    typeof value === "number" &&
    !Number.isSafeInteger(value) &&
    ctx?.source &&
    /^\d+$/.test(ctx.source)
      ? ctx.source
      : value,
  );
  if (v.ok === false || (v.error?.code && v.error.code !== "ok"))
    throw new ProviderError(
      String(v.error?.code || "") +
        " " +
        String(v.error?.message || v.description || "Запрос отклонён").slice(
          0,
          450,
        ),
      true,
    );
  return v;
}
function exact(c: HandlerContext, actual: string, target: string) {
  if (actual) c.observeAccount?.("@" + actual.replace(/^@/, ""));
  if (
    !actual ||
    actual.replace(/^@/, "").toLowerCase() !==
      target.replace(/^@/, "").toLowerCase()
  )
    throw Error("Подключён другой аккаунт. Ожидается " + target);
}
async function google(c: HandlerContext) {
  const refresh = c.config.googleRefresh;
  const token = refresh
    ? (
        await api(c, "https://oauth2.googleapis.com/token", {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: String(refresh),
            client_id: need(c, "googleId", "YouTube OAuth Client ID"),
            client_secret: need(
              c,
              "googleSecret",
              "YouTube OAuth Client Secret",
            ),
          }),
        })
      ).access_token
    : need(
        c,
        "youtubeToken",
        "YouTube OAuth с youtube.upload и youtube.readonly",
      );
  const h = bearer(token),
    info = await api(
      c,
      "https://www.googleapis.com/youtube/v3/channels?part=id&mine=true",
      { headers: h },
    );
  const expected = channels.youtube.url.split("/").pop();
  if (info.items?.length)
    c.observeAccount?.(info.items.map((i: { id: string }) => i.id).join(", "));
  if (info.items?.length !== 1 || info.items[0].id !== expected)
    throw Error("OAuth YouTube должен указывать на канал " + expected);
  // tokeninfo is Google's read-only OAuth introspection endpoint.
  const scopes = await api(c, "https://oauth2.googleapis.com/tokeninfo", {
    method: "POST",
    body: new URLSearchParams({ access_token: token }),
  });
  if (
    !String(scopes.scope)
      .split(" ")
      .some((v) =>
        /^https:\/\/www.googleapis.com\/auth\/youtube(?:\.upload|\.force-ssl)?$/.test(
          v,
        ),
      )
  )
    throw Error("OAuth YouTube без права загрузки youtube.upload");
  return h;
}
async function youtube(c: HandlerContext, check: boolean): Promise<Outcome> {
  const h = await google(c);
  if (check) return wait;
  const { s, asset: a, cover } = c;
  if (!a) throw Error("Нужен MP4");
  const ck = s.checkpoint || {};
  if (s.phase === "yt-result") {
    const r = await api(
      c,
      "https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=" +
        encodeURIComponent(ck.id),
      { headers: h },
    );
    const v = r.items?.[0]?.status,
      url = "https://www.youtube.com/watch?v=" + ck.id;
    if (["failed", "rejected", "deleted"].includes(v?.uploadStatus))
      return {
        status: "failed",
        remoteId: ck.id,
        url,
        error: v.failureReason || v.rejectionReason || v.uploadStatus,
      };
    if (!v || v.uploadStatus !== "processed")
      return { ...wait, remoteId: ck.id, url };
    return {
      status: v.privacyStatus === "public" ? "published" : "unverified",
      url,
      remoteId: ck.id,
      error:
        ck.warning ||
        (v.privacyStatus === "public"
          ? undefined
          : "Видимость YouTube · " + v.privacyStatus),
    };
  }
  if (s.phase === "yt-cover") {
    let warning = "";
    if (cover)
      try {
        await api(
          c,
          "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?uploadType=media&videoId=" +
            encodeURIComponent(ck.id),
          {
            method: "POST",
            headers: { ...h, "Content-Type": cover.mime },
            body: await openAsBlob(c.file(cover), { type: cover.mime }),
          },
        );
      } catch (e) {
        warning = "Ролик загружен. Обложка · " + message(e);
      }
    c.arm("yt-result", { id: ck.id, warning });
    return { ...wait, remoteId: ck.id };
  }
  let session = ck.session,
    start = 0;
  if (!session && s.phase === "yt-upload")
    return {
      status: "uncertain",
      error: "Утерян идентификатор сессии YouTube. Сверьте загрузку в Studio.",
    };
  if (!session) {
    const r = await request(
      c,
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          ...h,
          "Content-Type": "application/json",
          "X-Upload-Content-Type": a.mime,
          "X-Upload-Content-Length": String(a.bytes),
        },
        body: JSON.stringify({
          snippet: { title: s.title, description: s.text, categoryId: "2" },
          status: { privacyStatus: "public" },
        }),
      },
    );
    session = r.headers.get("location") || "";
    if (!/^https:\/\/([\w-]+\.)*googleapis\.com\//.test(session))
      throw Error("Google не вернул адрес загрузки");
    c.arm("yt-upload", { session });
  } else {
    const r = await request(
      c,
      session,
      {
        method: "PUT",
        headers: {
          ...h,
          "Content-Length": "0",
          "Content-Range": "bytes */" + a.bytes,
        },
      },
      [308, 404, 410],
    );
    if ([404, 410].includes(r.status))
      return {
        status: "uncertain",
        error: "Сессия загрузки истекла. Сверьте видео в YouTube Studio.",
      };
    if (r.status !== 308) {
      const v = await r.json();
      if (!v.id) throw Error("Нет ID загруженного видео");
      c.arm("yt-cover", { id: v.id });
      return wait;
    }
    start = Number((r.headers.get("range") || "").split("-")[1] ?? -1) + 1;
  }
  const blob = await openAsBlob(c.file(a), { type: a.mime });
  while (start < a.bytes) {
    const end = Math.min(a.bytes, start + 8 * 1024 * 1024);
    const r = await request(
      c,
      session,
      {
        method: "PUT",
        headers: {
          ...h,
          "Content-Type": a.mime,
          "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + a.bytes,
        },
        body: blob.slice(start, end),
      },
      [308],
    );
    if (r.status !== 308) {
      const v = await r.json();
      if (!v.id) throw Error("Нет ID YouTube");
      c.arm("yt-cover", { id: v.id });
      return { ...wait, remoteId: v.id };
    }
    const acknowledged =
      Number((r.headers.get("range") || "").split("-")[1]) + 1;
    if (!Number.isFinite(acknowledged) || acknowledged <= start)
      throw Error("YouTube не подтвердил блок");
    start = acknowledged;
  }
  return wait;
}
function igParams(c: HandlerContext) {
  const fb = c.config.igLogin === "facebook";
  const id = fb
    ? need(c, "igId", "ID Instagram Business для Facebook Login")
    : "me";
  if (fb && !/^\d+$/.test(id))
    throw Error("Некорректный ID Instagram Business");
  return {
    fb,
    id,
    base: "https://graph." + (fb ? "facebook" : "instagram") + ".com/v27.0/",
    headers: bearer(need(c, "igToken", "Токен Instagram с правом публикации")),
  };
}
async function instagram(c: HandlerContext, check: boolean): Promise<Outcome> {
  const { fb, id, base, headers } = igParams(c);
  const p = await api(c, base + id + "?fields=id,username", { headers });
  exact(c, p.username, channels.instagram.handle);
  if (
    fb &&
    c.s.format === "story" &&
    p.account_type &&
    p.account_type !== "BUSINESS"
  )
    throw Error("Facebook Login разрешает Stories только профилю Business");
  // This read uses the publication permission on the selected professional account.
  await api(c, base + p.id + "/content_publishing_limit?fields=quota_usage", {
    headers,
  });
  const { s, asset: a } = c,
    ck = s.checkpoint || {},
    binary = fb && a?.mime === "video/mp4";
  if (check) {
    if (a && !binary) c.mediaUrl(a);
    return wait;
  }
  if (!a) throw Error("Для Instagram нужен файл");
  if (s.phase === "ig-transfer") {
    const upload = await api(
      c,
      "https://rupload.facebook.com/ig-api-upload/v27.0/" +
        encodeURIComponent(ck.container),
      {
        method: "POST",
        headers: {
          Authorization: "OAuth " + c.config.igToken,
          offset: "0",
          file_size: String(a.bytes),
          "Content-Type": "application/octet-stream",
        },
        body: await openAsBlob(c.file(a)),
      },
    );
    if (!upload.success)
      throw new ProviderError(
        String(
          upload.debug_info?.message || "Meta не подтвердила загрузку видео",
        ).slice(0, 500),
        upload.debug_info?.retriable === false,
      );
    c.arm("ig-container", { container: ck.container });
    return wait;
  }
  if (s.phase === "ig-media") {
    try {
      const v = await api(c, base + ck.media + "?fields=id,permalink", {
        headers,
      });
      return {
        status: "published",
        remoteId: v.id || ck.media,
        url: v.permalink,
      };
    } catch (e) {
      if (e instanceof ProviderError && e.rejected)
        return {
          status: "published",
          remoteId: ck.media,
          error: "Meta подтвердила выход. Ссылка недоступна · " + e.message,
        };
      throw e;
    }
  }
  if (!ck.container) {
    const body = new URLSearchParams({
      media_type: s.format === "story" ? "STORIES" : "REELS",
    });
    if (binary) body.set("upload_type", "resumable");
    else
      body.set(
        a.mime === "video/mp4" ? "video_url" : "image_url",
        c.mediaUrl(a),
      );
    if (s.format === "reel") body.set("caption", s.text);
    const v = await api(c, base + p.id + "/media", {
      method: "POST",
      headers,
      body,
    });
    if (!v.id) throw Error("Meta не вернула ID контейнера");
    c.arm(binary ? "ig-transfer" : "ig-container", { container: v.id });
    return wait;
  }
  const v = await api(c, base + ck.container + "?fields=status_code,status", {
    headers,
  });
  if (v.status_code === "PUBLISHED")
    return { status: "published", remoteId: ck.container };
  if (["ERROR", "EXPIRED"].includes(v.status_code))
    return { status: "failed", error: v.status || v.status_code };
  if (s.phase === "ig-publish")
    return v.status_code === "FINISHED"
      ? {
          status: "uncertain",
          remoteId: ck.container,
          error:
            "Meta пока не подтвердила публикацию контейнера. Доступна повторная сверка.",
        }
      : wait;
  if (v.status_code !== "FINISHED") return wait;
  c.arm("ig-publish", { container: ck.container });
  const published = await api(c, base + p.id + "/media_publish", {
    method: "POST",
    headers,
    body: new URLSearchParams({ creation_id: ck.container }),
  });
  if (!published.id) throw Error("Meta не вернула ID публикации");
  c.arm("ig-media", { media: published.id });
  return { ...wait, remoteId: published.id };
}
async function tiktok(c: HandlerContext, check: boolean): Promise<Outcome> {
  const token = need(
    c,
    "tiktokToken",
    "Токен TikTok Direct Post с video.publish",
  );
  const post = (path: string, data: any) =>
    api(c, "https://open.tiktokapis.com/v2/post/publish/" + path, {
      ...json(data),
      headers: {
        ...bearer(token),
        "Content-Type": "application/json; charset=UTF-8",
      },
    });
  const info = (await post("creator_info/query/", {})).data;
  exact(c, info.creator_username, channels.tiktok.handle);
  if (!c.config.tiktokAudited)
    throw new PublicPostLimit(
      "Аудит клиента TikTok Direct Post для публичной отправки не подтверждён",
    );
  if (!info.privacy_level_options?.includes("PUBLIC_TO_EVERYONE"))
    throw new PublicPostLimit(
      "Для этого профиля TikTok не разрешил PUBLIC_TO_EVERYONE",
    );
  const { s, asset: a } = c,
    ck = s.checkpoint || {};
  if (a && info.max_video_post_duration_sec < a.seconds)
    throw Error("TikTok · превышена длительность для аккаунта");
  if (check) return wait;
  if (ck.publish) {
    const v = (await post("status/fetch/", { publish_id: ck.publish })).data;
    if (v.status === "FAILED")
      return {
        status: "failed",
        error: v.fail_reason || "TikTok отклонил ролик",
      };
    const id = (v.publicaly_available_post_id ||
      v.publicly_available_post_id)?.[0];
    if (v.status === "PUBLISH_COMPLETE" && id)
      return {
        status: "published",
        remoteId: String(id),
        url: channels.tiktok.url + "/video/" + id,
      };
    if (v.status === "SEND_TO_USER_INBOX")
      return {
        status: "unverified",
        remoteId: ck.publish,
        error: "Доставлено во входящие TikTok",
      };
    if (v.status === "PUBLISH_COMPLETE")
      return {
        ...wait,
        remoteId: ck.publish,
        error: "Публичный ID ожидает модерации TikTok",
      };
    if (s.phase === "tt-upload")
      return {
        status: "uncertain",
        remoteId: ck.publish,
        error:
          "Передача была прервана. Повторная сверка доступна по publish_id.",
      };
    return wait;
  }
  if (!a) throw Error("Нужен MP4");
  const size = Math.min(a.bytes, 10 * 1024 ** 2),
    count = Math.max(1, Math.floor(a.bytes / size));
  const init = (
    await post("video/init/", {
      post_info: {
        title: s.text,
        privacy_level: "PUBLIC_TO_EVERYONE",
        disable_duet: true,
        disable_stitch: true,
        disable_comment: true,
      },
      source_info: {
        source: "FILE_UPLOAD",
        video_size: a.bytes,
        chunk_size: size,
        total_chunk_count: count,
      },
    })
  ).data;
  const url = new URL(init.upload_url);
  if (url.protocol !== "https:" || !init.publish_id)
    throw Error("TikTok не вернул адрес загрузки");
  c.arm("tt-upload", { publish: init.publish_id });
  const blob = await openAsBlob(c.file(a), { type: a.mime });
  for (let i = 0; i < count; i++) {
    const start = i * size,
      end = i === count - 1 ? a.bytes : start + size;
    await request(c, url.href, {
      method: "PUT",
      headers: {
        "Content-Type": a.mime,
        "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + a.bytes,
      },
      body: blob.slice(start, end),
    });
  }
  c.arm("tt-status", { publish: init.publish_id });
  return wait;
}
async function telegram(c: HandlerContext, check: boolean): Promise<Outcome> {
  const { asset: a, s } = c;
  if (!c.config.telegramToken) {
    const v = await c.telegram({ action: "check" });
    exact(c, v.username, channels.telegram.handle);
    if (!v.canPost)
      throw Error(
        "Личный Telegram без прав post_messages в " + channels.telegram.handle,
      );
    if (check) return wait;
    c.arm("one-shot");
    const r = await c.telegram({
      action: "send",
      text: s.text,
      ...(a
        ? {
            asset: a.id,
            extension:
              a.mime === "video/mp4"
                ? "mp4"
                : a.mime === "image/png"
                  ? "png"
                  : "jpg",
          }
        : {}),
    });
    if (!r.id) throw Error("Telegram не вернул ID сообщения");
    return {
      status: "published",
      remoteId: String(r.id),
      url: channels.telegram.url + "/" + r.id,
    };
  }
  const base = "https://api.telegram.org/bot" + c.config.telegramToken + "/";
  const call = async (method: string, body: BodyInit) =>
    (await api(c, base + method, { method: "POST", body })).result;
  const chat = await call(
    "getChat",
    new URLSearchParams({ chat_id: channels.telegram.handle }),
  );
  exact(c, chat.username, channels.telegram.handle);
  const me = await call("getMe", new URLSearchParams()),
    member = await call(
      "getChatMember",
      new URLSearchParams({ chat_id: String(chat.id), user_id: String(me.id) }),
    );
  if (
    chat.type !== "channel" ||
    !(member.status === "creator" || member.can_post_messages)
  )
    throw Error("Боту нужно право can_post_messages в канале");
  if (check) return wait;
  const f = new FormData();
  f.set("chat_id", String(chat.id));
  f.set(a ? "caption" : "text", s.text);
  if (a)
    f.set(
      a.mime === "video/mp4" ? "video" : "photo",
      await openAsBlob(c.file(a), { type: a.mime }),
      a.name,
    );
  c.arm("one-shot");
  const r = await call(
    a ? (a.mime === "video/mp4" ? "sendVideo" : "sendPhoto") : "sendMessage",
    f,
  );
  if (!r.message_id) throw Error("Нет ID сообщения");
  return {
    status: "published",
    remoteId: String(r.message_id),
    url: channels.telegram.url + "/" + r.message_id,
  };
}
async function twitch(c: HandlerContext, check: boolean): Promise<Outcome> {
  const token = need(c, "twitchToken", "Пользовательский токен Twitch"),
    v = await api(c, "https://id.twitch.tv/oauth2/validate", {
      headers: { Authorization: "OAuth " + token },
    });
  exact(c, v.login, channels.twitch.handle);
  const announce = c.s.format === "announcement";
  const scope = announce ? "moderator:manage:announcements" : "user:write:chat";
  if (!v.scopes?.includes(scope)) throw Error("Twitch · нужно " + scope);
  if (check) return wait;
  const id = v.user_id,
    data = announce
      ? { message: c.s.text, color: "primary" }
      : { broadcaster_id: id, sender_id: id, message: c.s.text };
  c.arm("one-shot");
  const r = await api(
    c,
    "https://api.twitch.tv/helix/chat/" +
      (announce
        ? "announcements?broadcaster_id=" + id + "&moderator_id=" + id
        : "messages"),
    {
      ...json(data),
      headers: {
        ...bearer(token),
        "Client-Id": v.client_id,
        "Content-Type": "application/json",
      },
    },
  );
  if (!announce && !r.data?.[0]?.is_sent)
    throw new ProviderError(
      r.data?.[0]?.drop_reason?.message || "Twitch отклонил сообщение",
      true,
    );
  return {
    status: "published",
    remoteId: r.data?.[0]?.message_id,
    url: channels.twitch.url + "/chat",
  };
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : String(e);
export function deliver(c: HandlerContext, check = false): Promise<Outcome> {
  if (!channels[formats[c.s.format][0]].handle) throw Error("Укажите аккаунт в channels.json");
  if (c.s.format === "web_reel") {
    if (!c.webReel) throw Error("Видимый редактор BB недоступен");
    return c.webReel(c, check);
  }
  const channel: Channel = formats[c.s.format][0];
  if (channel === "boosty") throw Error("Постановка через кабинет Boosty");
  return { telegram, instagram, youtube, tiktok, twitch }[channel](c, check);
}
