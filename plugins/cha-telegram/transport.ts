import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { TelegramClient, sessions, utils, Api, Logger } from "teleproto";
import { downloadAttachment, exactMessage, normalizeMessage } from "./message";

const account = z.object({
  id: z.number().int().positive(),
  hash: z.string().min(1),
  session: z.string().min(1),
  owner: z.string().regex(/^\d+$/),
});
const privateConfig = z.object({
  tg: account.optional(),
  bot: z
    .object({ token: z.string().regex(/^\d+:[\w-]+$/), owner: z.string() })
    .optional(),
});
export function readConfig(dir: string): z.infer<typeof privateConfig> {
  try {
    return privateConfig.parse(
      JSON.parse(readFileSync(join(dir, "connections.private.json"), "utf8")),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw Error("Проверь файл подключений в каталоге данных cha-telegram.");
  }
}
export function outgoingTelegramText(body: string, signature?: string) {
  let message = body;
  const formattingEntities: Api.TypeMessageEntity[] = [];
  if (signature) {
    const raw = body.trimEnd();
    const base =
      raw === signature
        ? ""
        : raw.endsWith("\n" + signature)
          ? raw.slice(0, -(signature.length + 1)).trimEnd()
          : raw;
    message = base ? base + "\n" + signature : signature;
    formattingEntities.push(
      new Api.MessageEntityItalic({
        offset: message.length - signature.length,
        length: signature.length,
      }),
    );
  }
  if (message.length > 4096)
    throw Error("Текст Telegram вместе с подписью превышает 4096 символов.");
  return { message, formattingEntities, linkPreview: false };
}

export function telegram(dir: string) {
  const config = () => readConfig(dir);
  let active: { key: string; ready: Promise<TelegramClient> } | undefined;
  const accounts = new WeakMap<
    TelegramClient,
    { owner: string; ownerName: string }
  >();
  let dialogList:
    | { client: TelegramClient; ids: Set<string>; expires: number }
    | undefined;
  let disposed = false;
  async function client() {
    const c = config().tg;
    if (!c) throw Error("Подключи личный Telegram в cha-telegram.");
    if (disposed) throw Error("Коннектор Telegram остановлен.");
    const key = JSON.stringify([c.owner, c.id, c.hash, c.session]);
    const previous = active;
    if (previous?.key === key) {
      const existing = await previous.ready;
      if (existing.connected) return existing;
      if (active !== previous) return client();
    }
    const ready: Promise<TelegramClient> = (async () => {
      if (previous)
        await previous.ready.then(
          (old) => old.destroy(),
          () => {},
        );
      const logger = new Logger();
      logger.handler = () => {};
      const next = new TelegramClient(
        new sessions.StringSession(c.session),
        c.id,
        c.hash,
        {
          connectionRetries: 1,
          requestRetries: 1,
          autoReconnect: false,
          floodSleepThreshold: 0,
          baseLogger: logger,
        },
      );
      try {
        await next.connect();
        const me = await next.getMe();
        if (me.bot || me.id.toString() !== c.owner)
          throw Error("Изменился аккаунт Telegram.");
        accounts.set(next, {
          owner: c.owner,
          ownerName: utils.getDisplayName(me),
        });
        return next;
      } catch (error) {
        await next.destroy();
        throw error;
      }
    })();
    const current = { key, ready };
    active = current;
    try {
      return await ready;
    } catch (error) {
      if (active === current) active = undefined;
      throw error;
    }
  }
  async function chats(limit = 200) {
    const c = await client();
    const peers = (await c.getDialogs({ limit }))
      .filter((d) => d.id)
      .map((d) => ({
        id: d.id!.toString(),
        name: d.name || d.title || "Чат Telegram",
        ...(d.entity && "username" in d.entity && d.entity.username
          ? { username: d.entity.username }
          : {}),
      }));
    dialogList = {
      client: c,
      ids: new Set(peers.map((p) => p.id)),
      expires: Date.now() + 5 * 60_000,
    };
    return peers;
  }
  async function resolve(raw: string) {
    const c = await client();
    let entity;
    try {
      entity = await c.getEntity(raw);
    } catch {
      await chats();
      entity = await c.getEntity(raw);
    }
    const id = utils.getPeerId(entity);
    if (/^-?\d+$/.test(raw) && id !== raw)
      throw Error("Изменился получатель Telegram.");
    return {
      c,
      entity,
      id,
      name: utils.getDisplayName(entity) || "Чат Telegram",
      username: "username" in entity ? entity.username : undefined,
    };
  }
  async function peer(raw: string) {
    const { id, name, username } = await resolve(raw);
    return { id, name, ...(username ? { username } : {}) };
  }
  async function messageContext(chat: string) {
    const resolved = await resolve(chat);
    const account = accounts.get(resolved.c)!;
    const known =
      dialogList?.client === resolved.c &&
      dialogList.expires >= Date.now() &&
      dialogList.ids.has(resolved.id);
    return { ...resolved, ...account, knownDialog: known ? true : null };
  }
  async function messages(
    chat: string,
    after?: number,
    search?: string,
    limit = 35,
  ) {
    const ctx = await messageContext(chat);
    const rows = await ctx.c.getMessages(ctx.entity, {
      limit,
      search: search || undefined,
      ...(after === undefined ? {} : { minId: after, reverse: true }),
    });
    return rows.map((m) => normalizeMessage(m, ctx));
  }
  async function messageById(chat: string, id: number) {
    const ctx = await messageContext(chat);
    const m = await exactMessage(ctx.c, ctx, id);
    return m ? normalizeMessage(m, ctx) : null;
  }
  async function file(chat: string, id: number, maxBytes?: number) {
    const ctx = await resolve(chat);
    return downloadAttachment(
      ctx.c,
      await exactMessage(ctx.c, ctx, id),
      maxBytes,
    );
  }
  async function lastAuthored(chat: string) {
    const { c, entity } = await resolve(chat);
    const rows = await c.getMessages(entity, { fromUser: "me", limit: 12 });
    const row = rows.find(
      (m) => m.out && !m.viaBotId && !m.fwdFrom && !m.fromScheduled,
    );
    return row ? row.date * 1000 : 0;
  }
  async function birthday(person: string) {
    const { c, entity, id, name, username } = await resolve(person);
    if (!(entity instanceof Api.User)) throw Error("Нужен профиль человека.");
    const { fullUser } = await c.invoke(
      new Api.users.GetFullUser({ id: entity }),
    );
    const b = fullUser.birthday;
    return {
      id,
      name,
      date: b ? { month: b.month, day: b.day } : null,
      source: username
        ? "https://t.me/" + username
        : "https://web.telegram.org/a/#" + id,
    };
  }
  async function send(
    owner: string,
    recipient: string,
    body: string,
    signature?: string,
  ) {
    const { c, entity, id } = await resolve(recipient);
    if (id !== recipient || (await c.getMe()).id.toString() !== owner)
      throw Error("Изменились аккаунт или получатель.");
    await c.sendMessage(entity, outgoingTelegramText(body, signature));
  }
  async function close() {
    disposed = true;
    await active?.ready.then(
      (c) => c.destroy(),
      () => {},
    );
  }
  return {
    config,
    async channel() {
      const expected = (process.env.CHA_TELEGRAM_CHANNEL ?? "").trim().replace(/^@/, "").toLowerCase();
      if (!/^[a-z][a-z0-9_]{3,31}$/.test(expected)) throw Error("Задайте CHA_TELEGRAM_CHANNEL в окружении сервера BB");
      const {c,entity}=await resolve(expected);
      if(!(entity instanceof Api.Channel) || !entity.broadcast || entity.username?.toLowerCase()!==expected)
        throw Error("Не подтверждён настроенный канал");
      return {c,entity};
    },
    chats,
    peer,
    messages,
    messageById,
    file,
    birthday,
    lastAuthored,
    send,
    close,
  };
}
