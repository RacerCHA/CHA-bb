import { createHash } from "node:crypto";
import { activeMode, audited, binding, client } from "./oauth.ts";
import {
  type ConnectionView,
  type Diagnostic,
  type Network,
} from "./connection-model.ts";
import { channels } from "./model.ts";
import { message, PublicPostLimit, type Config } from "./providers.ts";

export const testFormat = {
  youtube: "youtube",
  instagram: "story",
  tiktok: "tiktok",
  telegram: "telegram",
} as const;
export const observationKeys = {
  youtube: "youtubeStudioObservation",
  instagram: "instagramBrowserObservation",
  tiktok: "tiktokBrowserObservation",
} as const;

export const expected = (n: Network) =>
  n === "youtube" ? channels.youtube.url.split("/").pop()! : channels[n].handle;
export function fingerprint(n: Network, c: Config) {
  const keys = {
    youtube: ["googleId", "googleSecret", "googleRefresh", "youtubeToken"],
    tiktok: ["tikAppId", "tikAppSecret", "tiktokToken", "tiktokAudited"],
    instagram: [
      "igId",
      "igLogin",
      "igAppId",
      "igAppSecret",
      "fbAppId",
      "fbAppSecret",
      "igToken",
      "mediaBase",
    ],
    telegram: ["telegramToken"],
  }[n];
  return createHash("sha256")
    .update(
      JSON.stringify([
        n,
        ...keys.map((k) => c[k]),
        n !== "telegram" && binding(n, c),
      ]),
    )
    .digest("hex");
}
export function unverified(n: Network, c: Config): Diagnostic {
  const result = { ok: false, at: "" };
  if (n !== "telegram") {
    const cred =
      n === "instagram"
        ? c.igToken
        : n === "tiktok"
          ? c.tiktokToken
          : c.googleRefresh || c.youtubeToken;
    if (!binding(n, c) && !cred) {
      const app = client(n, c);
      if (!app.id || !app.secret)
        return {
          ...result,
          state: "setup",
          detail:
            n === "youtube"
              ? "Добавьте JSON клиента Google типа Web application."
              : n === "instagram"
                ? "Добавьте App ID и App Secret приложения Meta с доступом к публикации."
                : "Нужны Client Key и Client Secret приложения TikTok с Login Kit и video.publish.",
        };
      return {
        ...result,
        state: "login",
        detail:
          "Приложение настроено. Войдите и разрешите публикацию в нужный аккаунт.",
      };
    }
  }
  return {
    ...result,
    state: "unchecked",
    detail: "Проверьте аккаунт и права через API площадки.",
  };
}
export function failure(n: Network, e: unknown, account?: string): Diagnostic {
  const detail = message(e).slice(0, 540);
  const mismatch =
    account &&
    (n === "youtube"
      ? account !== expected(n)
      : account.toLowerCase() !== expected(n).toLowerCase());
  const state = mismatch
    ? "mismatch"
    : e instanceof PublicPostLimit ||
        /без прав|без права|нужно право|только профилю|unaudited_client/i.test(
          detail,
        )
      ? "limited"
      : /invalid_grant|invalid_token|access_token_invalid|invalid access token|expired|190\b|401\b|авторизаци|войдите снова|session has been revoked/i.test(
            detail,
          )
        ? "reconnect"
        : "error";
  return {
    ok: false,
    state,
    at: new Date().toISOString(),
    ...(account ? { account } : {}),
    detail,
  };
}
export function describe(
  n: Network,
  c: Config,
  d: Diagnostic,
  callback?: string,
  note?: string,
): ConnectionView {
  const fb = n === "instagram" && activeMode(n, c) === "facebook";
  let mediaReady = false;
  try {
    const u = new URL(String(c.mediaBase));
    mediaReady =
      u.protocol === "https:" &&
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password &&
      !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {}
  const conditions =
    n === "instagram"
      ? [
          fb
            ? "Видео Stories · прямая передача файла. Через Facebook Login нужен профиль Business и связанная страница."
            : "Видео Stories · профессиональный профиль и публичная HTTPS-ссылка для Meta.",
          (fb ? "Фото Stories (JPEG)" : "Фото и видео") +
            (mediaReady
              ? " · HTTPS-адрес настроен. Meta должна иметь возможность скачать файл."
              : " · добавьте доступный для Meta HTTPS-адрес медиа в настройках плагина."),
        ]
      : n === "tiktok"
        ? [
            audited(c)
              ? "Аудит клиента указан владельцем. Возможность PUBLIC_TO_EVERYONE проверяется через creator_info."
              : "Публичная отправка заблокирована до подтверждения аудита Direct Post. Неаудированный клиент ограничен SELF_ONLY. По правилам TikTok утилита только для собственных аккаунтов не подходит для одобрения.",
          ]
        : n === "youtube"
          ? [
              "Войдите аккаунтом владельца канала и выберите свой канал. Доступ менеджера по приглашению в YouTube Studio не даёт доступа к YouTube API.",
              "Перед каждой загрузкой сверяется ID канала. Выход видео и Shorts подтверждается после обработки и проверки публичной видимости.",
            ]
          : [
              "Для текста и видео требуется право публикации в канале. BB проверяет его у Telegram.",
            ];
  const observation =
    n !== "telegram" && !d.ok && !binding(n, c) && c[observationKeys[n]]
      ? String(c[observationKeys[n]])
      : undefined;
  const result =
    n === "youtube" && observation && d.state === "login"
      ? {
          ...d,
          state: "owner" as const,
          detail:
            "Для завершения OAuth нужен вход владельца настроенного канала.",
        }
      : n === "instagram" && d.ok && !mediaReady
        ? {
            ...d,
            state: "limited" as const,
            ok: false,
            detail: fb
              ? "Права API подтверждены. Транспорт видео готов, для фото Stories нужен HTTPS-адрес."
              : "Права API подтверждены. Для передачи фото и видео нужен HTTPS-адрес медиа.",
          }
        : d;
  const cl = n === "telegram" ? null : client(n, c);
  return {
    network: n,
    result,
    method:
      n === "telegram"
        ? c.telegramToken
          ? "Telegram Bot API"
          : "Общий Telegram BB"
        : n === "instagram"
          ? fb
            ? "Facebook Login"
            : "Instagram Login"
          : n === "youtube"
            ? "Google OAuth"
            : "TikTok Login Kit",
    conditions,
    ...(observation ? { observation } : {}),
    ...(callback ? { callback } : {}),
    ...(note ? { note } : {}),
    canConnect: !!(cl?.secret && cl.id),
    hasGrant: n !== "telegram" && !!binding(n, c),
  };
}
