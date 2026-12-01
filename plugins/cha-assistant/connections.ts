import { telegramDirectory } from "./telegram-directory";
import { chatKeys, messageUrl, notificationLinks } from "./telegram-links";
import type { TelegramEntity } from "./telegram-signature";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { addFile, meta, setMeta, type DB } from "./db";
import type { Draft } from "./contract";
import { sharedGoogle } from "./shared-google";

export const emptyAccounts = {
  telegram: "",
  bot: false,
  gmail: "",
  calendar: false,
  drive: false,
  routes: false,
  checked: 0,
};
export const sharedAccounts = (db: DB) =>
  meta(db, "sharedAccounts", emptyAccounts);
const person = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string().optional(),
});
const mediaKind = z.enum([
  "photo",
  "voice",
  "audio",
  "document",
  "video",
  "video_note",
  "animation",
  "sticker",
]);
const message = z.object({
  id: z.number(),
  date: z.string(),
  out: z.boolean(),
  forwarded: z.boolean(),
  viaBot: z.boolean(),
  scheduled: z.boolean().optional(),
  sender: z.string(),
  text: z.string(),
  replyToId: z.number().int().positive().nullable().default(null),
  senderName: z.string().default(""),
  caption: z.string().default(""),
  chatType: z
    .enum(["private", "group", "supergroup", "channel", "unknown"])
    .default("unknown"),
  knownDialog: z.boolean().nullable().default(null),
  senderRelation: z.enum(["self", "contact", "unknown"]).default("unknown"),
  senderBot: z.boolean().nullable().default(null),
  links: z
    .array(
      z.object({
        url: z.string(),
        text: z.string(),
        kind: z.enum(["url", "text_url"]),
      }),
    )
    .default([]),
  file: z
    .object({
      name: z.string(),
      size: z.number().nonnegative(),
      fileId: z.string().optional(),
      kind: mediaKind.optional(),
      mimeType: z.string().optional(),
      duration: z.number().nullable().optional(),
    })
    .nullable(),
  chat: z.string(),
  chatName: z.string().optional(),
  chatUsername: z.string().optional(),
});
export function integrations(db: DB, bb: BbPluginApi) {
  function rpc<S extends z.ZodType>(
    pluginId: string,
    method: string,
    input: Record<string, unknown>,
    outputSchema: S,
  ): Promise<z.output<S>> {
    return bb.sdk.plugins.callRpc({
      pluginId,
      method,
      input: Object.fromEntries(
        Object.entries(input).filter(([, v]) => v !== undefined),
      ) as any,
      outputSchema,
    }) as Promise<z.output<S>>;
  }
  function telegram<S extends z.ZodType>(
    method: string,
    input: Record<string, unknown>,
    schema: S,
  ) {
    return rpc("cha-telegram", method, input, schema);
  }
  const google = sharedGoogle(db, (tool, args, write = false) =>
    rpc(
      "cha-apps",
      write ? "write" : "read",
      { tool, args },
      z.record(z.string(), z.any()),
    ),
  );
  const lookup = (recipient: string) => telegram("peer", { recipient }, person);
  const directory = telegramDirectory(
    db,
    () => sharedAccounts(db).telegram,
    lookup,
    () => telegram("chats", {}, z.array(person)),
  );
  const peer = async (recipient: string) => {
    const result = await lookup(recipient);
    directory.remember(result);
    return result;
  };
  let checking: Promise<void> | undefined;
  async function check() {
    async function probe<T>(name: string, fn: () => Promise<T>, fallback: T) {
      try {
        const result = await fn();
        setMeta(db, "health:" + name, "");
        return result;
      } catch (e) {
        setMeta(
          db,
          "health:" + name,
          e instanceof Error
            ? e.message.slice(0, 300)
            : "Ошибка подключения BB",
        );
        return fallback;
      }
    }
    const [tg, gmail, calendar, drive, routes] = await Promise.all([
      probe(
        "Коннектор Telegram",
        async () => {
          const status = await telegram(
            "status",
            {},
            z.object({ owner: z.string(), bot: z.boolean() }),
          );
          if (status.owner) await peer(status.owner);
          return status;
        },
        { owner: "", bot: false },
      ),
      probe(
        "Аккаунт Gmail",
        async () => {
          await google.call("gmail.list_labels", {});
          return google.email();
        },
        "",
      ),
      probe(
        "Аккаунт Calendar",
        async () => {
          await google.call("google_calendar.list_calendars", {
            max_results: 1,
          });
          return true;
        },
        false,
      ),
      probe(
        "Аккаунт Drive",
        async () => {
          await google.call("google_drive.search", {
            topn: 1,
            best_effort_fetch: false,
            special_filter_query_str: "trashed = false",
          });
          return true;
        },
        false,
      ),
      probe(
        "Маршруты",
        async () =>
          (
            await rpc(
              "cha-apps",
              "capabilities",
              {},
              z.object({ routes: z.boolean() }),
            )
          ).routes,
        false,
      ),
    ]);
    setMeta(db, "sharedAccounts", {
      telegram: tg.owner,
      bot: tg.bot,
      gmail,
      calendar,
      drive,
      routes,
      checked: Date.now(),
    });
  }
  function refreshAccounts(force = false) {
    if (!force && Date.now() - sharedAccounts(db).checked < 30 * 60000)
      return Promise.resolve();
    return (checking ??= check().finally(() => {
      checking = undefined;
    }));
  }
  async function decorate(rows: z.output<typeof message>[]) {
    const first = rows[0];
    if (!first) return [];
    const info = first.chatName
      ? { id: first.chat, name: first.chatName, username: first.chatUsername }
      : (await directory.resolve([first.chat]))[first.chat];
    if (info) directory.remember(info);
    return rows.map((row) => ({
      ...row,
      chatName: info?.name ?? "Чат Telegram",
      sourceUrl: messageUrl(info ?? { id: row.chat, name: "" }, row.id),
    }));
  }
  async function telegramFileBytes(
    chat: string,
    id: number,
    maxBytes = 15 * 1024 * 1024,
  ) {
    const f = await telegram(
      "file",
      { chat, id, maxBytes },
      z.object({
        name: z.string(),
        base64: z
          .string()
          .min(1)
          .max(4 * Math.ceil(maxBytes / 3)),
        fileId: z.string().optional(),
        kind: mediaKind.optional(),
        size: z.number().int().optional(),
        mimeType: z.string().optional(),
      }),
    );
    const data = Buffer.from(f.base64, "base64");
    if (
      !data.length ||
      data.length > maxBytes ||
      (f.size !== undefined && f.size !== data.length)
    )
      throw Error("Не удалось подтвердить размер вложения");
    return {
      name: f.name,
      data,
      fileId: f.fileId,
      kind: f.kind,
      mimeType: f.mimeType,
    };
  }
  return {
    google,
    refreshAccounts,
    peer,
    directory: directory.resolve,
    chats: async () => {
      const rows = await telegram("chats", {}, z.array(person));
      db.transaction(() => rows.forEach((row) => directory.remember(row)))();
      return rows;
    },
    messages: async (
      chat: string,
      after?: number,
      search?: string,
      limit = 35,
    ) => {
      const rows = await telegram(
        "messages",
        { chat, after, search, limit },
        z.array(message),
      );
      return decorate(rows);
    },
    messageById: async (chat: string, id: number) => {
      const row = await telegram(
        "messageById",
        { chat, id },
        message.nullable(),
      );
      if (!row || row.id !== id) return null;
      return (await decorate([row]))[0];
    },
    telegramFileBytes,
    lastAuthored: (chat: string) =>
      telegram("lastAuthored", { chat }, z.number()),
    birthday: (person: string) =>
      telegram(
        "birthday",
        { person },
        z.object({
          name: z.string(),
          id: z.string(),
          date: z.object({ month: z.number(), day: z.number() }).nullable(),
          source: z.string(),
        }),
      ),
    telegramFile: async (chat: string, id: number) => {
      const f = await telegramFileBytes(chat, id);
      return addFile(db, f.name, f.data);
    },
    botUpdates: (offset: number) =>
      telegram("botUpdates", { offset }, z.array(z.any())),
    botAnswer: (id: string, text: string) =>
      telegram("botAnswer", { callback_query_id: id, text }, z.boolean()),
    tellOwner: async (
      message: string,
      buttons?: object,
      entities?: TelegramEntity[],
    ) => {
      const rendered =
        entities !== undefined
          ? { message, entities }
          : notificationLinks(
              message,
              await directory.resolve(chatKeys(message)),
            );
      const text = rendered.message.slice(0, 4096);
      return telegram(
        "ownerNotice",
        {
          message: text,
          ...(buttons ? { buttons } : {}),
          entities: rendered.entities.filter(
            (e) => e.offset + e.length <= text.length,
          ),
        },
        z.object({ message_id: z.number() }),
      );
    },
    send: async (d: Draft) => {
      if (d.channel === "gmail") return google.send(d);
      await telegram(
        "sendApproved",
        { draftId: d.id, digest: d.digest },
        z.object({ ok: z.literal(true) }),
      );
    },
    route: (origin: string, destination: string, at: string) =>
      rpc(
        "cha-apps",
        "route",
        { origin, destination, at },
        z.object({
          minutes: z.number(),
          source: z.string(),
          at: z.string(),
          origin: z.string(),
          destination: z.string(),
        }),
      ),
  };
}
export type Integrations = ReturnType<typeof integrations>;
