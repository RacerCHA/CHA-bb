import { z } from "zod";
import { Temporal } from "@js-temporal/polyfill";
import channels from "./channels.json" with { type: "json" };
export { channels };
export const formats = {
  story: ["instagram", "Stories"],
  reel: ["instagram", "Reels · API Meta"],
  web_reel: ["instagram", "Reels · видимый редактор BB"],
  youtube: ["youtube", "Видео"],
  shorts: ["youtube", "Shorts"],
  telegram: ["telegram", "Пост / видео"],
  tiktok: ["tiktok", "Direct Post"],
  chat: ["twitch", "Сообщение в чат"],
  announcement: ["twitch", "Объявление в чат"],
  boosty: ["boosty", "Пакет для Boosty"],
} as const;
export const limits = {
  instagram:
    "Для Stories через Facebook Login нужен Business, связанная страница и instagram_content_publish. Через Instagram Login нужен профессиональный профиль и instagram_business_content_publish. Видео через Facebook Login загружается напрямую. Для JPEG и пути Instagram Login нужен публичный HTTPS URL медиа.",
  youtube:
    "OAuth с youtube.upload и чтением канала. До 256 ГБ или 12 часов, для роликов длиннее 15 минут нужна верификация канала. Shorts — квадратное или вертикальное видео до 3 минут. Своя обложка зависит от возможностей канала и формата.",
  telegram:
    "Общий личный Telegram BB должен иметь право post_messages. Для бота требуется can_post_messages. Текст до 4096 символов, подпись до 1024, видео MP4 до 50 МБ при загрузке локального файла.",
  tiktok:
    "Для публичного Direct Post нужны разрешение video.publish и одобренный TikTok клиент. Публичный результат подтверждается ссылкой на видео.",
  twitch:
    "Сообщения в чат требуют user:write:chat, объявления — moderator:manage:announcements. До 500 символов, вложения не поддерживаются.",
  boosty:
    "Встроенное расписание доступно автору в Boosty. Поддерживаемый API записи и постановки в очередь не подтверждён. Скачайте пакет и выберите время в кабинете автора.",
};
export type Format = keyof typeof formats;
export type Channel = keyof typeof channels;
export const formatSchema = z.enum(
  Object.keys(formats) as [Format, ...Format[]],
);
export const slotSchema = z.strictObject({
  key: z.string().trim().min(1).max(80),
  format: formatSchema,
  time: z.string().min(10).max(45),
  zone: z.string().max(70).default("Europe/Moscow"),
  text: z.string().max(10000).default(""),
  title: z.string().max(160).default(""),
  asset: z.uuid().optional(),
  cover: z.uuid().optional(),
});
export const prepareSchema = z.strictObject({
  mode: z.enum(["live", "rehearsal"]).default("live"),
  release: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(12000).optional(),
  materials: z
    .array(
      z.strictObject({
        asset: z.uuid(),
        label: z.string().trim().min(1).max(120),
      }),
    )
    .max(80)
    .optional(),
  slots: z.array(slotSchema).max(60).default([]),
  expectedRevision: z.number().int().nonnegative().default(0),
});
export type Slot = z.infer<typeof slotSchema>;
export type Plan = z.infer<typeof prepareSchema>;
export interface Asset {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  hash: string;
  width: number;
  height: number;
  seconds: number;
  project?: string;
  revision?: number;
  codec?: string;
  fps?: number;
  job?: string;
  sourceAsset?: string;
  frameTime?: number;
}
export interface Render {
  id: string;
  project: string;
  revision: number;
  name: string;
}
export interface Delivery extends Slot {
  id: string;
  release: string;
  mode: "live" | "rehearsal";
  status: string;
  date: string;
  remoteId?: string;
  integration?: string;
  provider?: string;
  url?: string;
  error?: string;
  phase?: string;
  nextCheck?: number;
  checkpoint?: Record<string, string>;
}
export interface Release {
  id: string;
  title: string;
  mode: "live" | "rehearsal";
  revision: number;
  description: string;
  materials: { asset: string; label: string }[];
  slots: Delivery[];
}
export function instant(time: string, zone: string) {
  const zoned = Temporal.Now.zonedDateTimeISO(zone);
  if (/(?:Z|[+-]\d\d:\d\d)$/i.test(time))
    return Temporal.Instant.from(time).toString({
      smallestUnit: "millisecond",
    });
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(time))
    throw Error("Укажите дату и время в формате ГГГГ-ММ-ДДTчч:мм");
  return Temporal.PlainDateTime.from(time)
    .toZonedDateTime(zoned.timeZoneId, { disambiguation: "reject" })
    .toInstant()
    .toString({ smallestUnit: "millisecond" });
}
export const statusLabels: Record<string, string> = {
  checking: "Проверка подключения",
  rehearsed: "Репетиция пройдена",
  prepared: "Подготовлено",
  manual: "Пакет для ручной постановки",
  blocked: "Требуется действие",
  writing: "Отправка",
  uncertain: "Требуется сверка",
  scheduled: "В очереди BB",
  published: "Вышло",
  unverified: "Публичный выход не подтверждён",
  failed: "Ошибка площадки",
  cancelled: "Отменено",
  processing: "Обрабатывается площадкой",
};
export function validateSlot(s: Slot, a?: Asset, c?: Asset) {
  if ((s.asset && !a) || (s.cover && !c)) throw Error("Материал отсутствует");
  if (c && !c.mime.startsWith("image/"))
    throw Error("Для обложки выберите изображение");
  if (c && !["youtube", "web_reel", "boosty"].includes(s.format))
    throw Error(
      "Обложка доступна для видео YouTube, Reels через редактор BB и пакета Boosty",
    );
  if (c && s.format === "youtube" && c.bytes > 2 * 1024 ** 2)
    throw Error("Обложка YouTube должна быть до 2 МиБ");
  if (!a && !s.text.trim()) throw Error("Добавьте файл или текст");
  if (["chat", "announcement"].includes(s.format) && (a || s.text.length > 500))
    throw Error("Twitch принимает только текст до 500 символов");
  if (
    ["reel", "web_reel", "youtube", "shorts", "tiktok"].includes(s.format) &&
    a?.mime !== "video/mp4"
  )
    throw Error("Нужен видеофайл MP4");
  if (
    ["story", "reel", "web_reel"].includes(s.format) &&
    a?.mime === "video/mp4"
  ) {
    const story = s.format === "story",
      maxSeconds = story ? 60 : 900,
      maxBytes = story ? 100e6 : 300e6;
    if (
      a.seconds < 3 ||
      a.seconds > maxSeconds ||
      a.bytes > maxBytes ||
      a.width > 1920 ||
      (a.codec && !["h264", "hevc"].includes(a.codec)) ||
      (a.fps && (a.fps < 23 || a.fps > 60))
    )
      throw Error(
        "Instagram · MP4 H.264/HEVC, 23–60 кадров/с, длительность 3–" +
          maxSeconds +
          " с, до " +
          maxBytes / 1e6 +
          " МБ, ширина до 1920.",
      );
  }
  if (s.format === "story" && a?.mime.startsWith("image/") && a.bytes > 8e6)
    throw Error("Фото Stories должно быть до 8 МБ");
  if (s.format === "story" && a?.mime === "image/png")
    throw Error("Meta принимает фото Stories в JPEG");
  if (
    ["youtube", "shorts"].includes(s.format) &&
    a &&
    (a.seconds > 43200 || a.bytes > 256e9)
  )
    throw Error("Превышен лимит YouTube: 12 часов или 256 ГБ");
  if (s.format === "story" && !a) throw Error("Для Stories нужен файл");
  if (
    s.format === "web_reel" &&
    (s.text.length > 2200 || !a || a.width >= a.height)
  )
    throw Error(
      "Для веб-редактора Reels выберите вертикальный MP4 и подпись до 2200 символов.",
    );
  if (s.format === "shorts" && a && (a.width > a.height || a.seconds > 180))
    throw Error(
      "Для Shorts нужен вертикальный или квадратный ролик длительностью до 3 минут",
    );
  if (
    ["youtube", "shorts"].includes(s.format) &&
    (s.title.trim().length < 2 || s.title.length > 100 || s.text.length > 5000)
  )
    throw Error("YouTube требует название 2–100 и описание до 5000 символов");
  if (
    s.format === "telegram" &&
    (s.text.length > (a ? 1024 : 4096) || (a?.bytes ?? 0) > 50 * 1e6)
  )
    throw Error(
      "Лимиты Telegram: 4096 символов, 1024 в подписи, 50 МБ на видео",
    );
}
