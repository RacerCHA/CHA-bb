import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { dirname, isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { contract, restricted, immutableDraft } from "./contract";
import { assistantOnly, verifyApproved } from "./approval";
import { telegram } from "./transport";
import { privateBot } from "./bot";

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  const tg = telegram(dirname(db.name));
  const bot = privateBot(tg.config, db);
  db.exec(
    "CREATE TABLE IF NOT EXISTS claimed_drafts (id TEXT PRIMARY KEY, digest TEXT NOT NULL)",
  );
  bb.onDispose(tg.close);
  function status() {
    const { tg: account, bot } = tg.config();
    return {
      owner: account?.owner || "",
      bot: !!bot && !!account && bot.owner === account.owner,
    };
  }
  bb.rpc.register(
    contract,
    {
      status,
      chats: () => tg.chats(),
      peer: (p) => tg.peer(p.recipient),
      messages: (p) => tg.messages(p.chat, p.after, p.search, p.limit),
      messageById: (p) => tg.messageById(p.chat, p.id),
      file: (p) => tg.file(p.chat, p.id, p.maxBytes),
      lastAuthored: (p) => tg.lastAuthored(p.chat),
      birthday: (p) => tg.birthday(p.person),
    },
    {
      experimental_discoverable: true,
      experimental_description: "Чтение личного Telegram-аккаунта.",
    },
  );
  // A channel transport restricted to the native publication queue.
  const channelInput = z.strictObject({action:z.enum(["check","send"]), text:z.string().max(4096).default(""),
    asset:z.uuid().optional(), extension:z.enum(["mp4","jpg","png"]).optional()});
  bb.rpc.register(defineRpcContract({publisherChannel:{input:channelInput,
    output:z.object({username:z.string(),canPost:z.boolean(),id:z.number().optional()})}}), {
    async publisherChannel(p, ctx) {
      const caller=ctx.experimental_caller;
      if(caller.kind!=="plugin" || caller.pluginId!=="cha-publisher")
        throw new experimental_PluginRpcRefusal({code:"forbidden",message:"Только сервер публикаций"});
      const {c,entity}=await tg.channel();
      const canPost=!!(entity.creator || entity.adminRights?.postMessages);
      const username=entity.username!;
      if(p.action==="check") return {username,canPost};
      if(!canPost) throw Error("Нет права публикации в канале "+username);
      if(!!p.asset!==!!p.extension) throw Error("Неполное вложение");
      const file=p.asset?join(dirname(dirname(db.name)),"cha-publisher","assets",p.asset+"."+p.extension):undefined;
      const message=file?await c.sendFile(entity,{file,caption:p.text,parseMode:false,supportsStreaming:p.extension==="mp4"})
        :await c.sendMessage(entity,{message:p.text,parseMode:false});
      return {username,canPost,id:message.id};
    }
  });
  bb.rpc.register(restricted, {
    async wizard(p, ctx) {
      assistantOnly(ctx.experimental_caller);
      if (process.platform !== "darwin")
        throw Error(
          "Запусти npm run connect в каталоге cha-telegram на сервере.",
        );
      const source = await bb.sdk.plugins.getSource({ pluginId: bb.pluginId });
      const dir = source.resolved?.startsWith("path:")
        ? source.resolved.slice(5)
        : "";
      if (!isAbsolute(dir))
        throw Error("Запусти локальный мастер в каталоге cha-telegram.");
      await promisify(execFile)(
        "/usr/bin/open",
        [
          "-a",
          "Terminal",
          join(dir, p.bot ? "Бот.command" : "Аккаунт.command"),
        ],
        { timeout: 10000 },
      );
      return null;
    },
    async sendApproved(p, ctx) {
      assistantOnly(ctx.experimental_caller);
      const raw = await bb.sdk.plugins.callRpc({
        pluginId: "cha-assistant",
        method: "telegramApprovedDraft",
        input: p,
        outputSchema: immutableDraft,
      });
      const draft = verifyApproved(p, raw, status().owner);
      if (
        !db
          .prepare("INSERT OR IGNORE INTO claimed_drafts VALUES(?,?)")
          .run(p.draftId, p.digest).changes
      )
        throw Error("Этот черновик уже передан на отправку.");
      await tg.send(
        draft.account,
        draft.recipient,
        draft.body,
        draft.signature,
      );
      return { ok: true as const };
    },
    botUpdates(p, ctx) {
      assistantOnly(ctx.experimental_caller);
      return bot.updates(p.offset);
    },
    ownerNotice(p, ctx) {
      assistantOnly(ctx.experimental_caller);
      return bot.notice(p);
    },
    botAnswer(p, ctx) {
      assistantOnly(ctx.experimental_caller);
      return bot.answer(p);
    },
  });
  const tools: string[] = [];
  function readTool<S extends z.ZodObject>(
    name: string,
    description: string,
    parameters: S,
    read: (p: z.output<S>) => Promise<unknown>,
  ) {
    tools.push(name);
    bb.agents.registerTool({
      name,
      description,
      parameters,
      async execute(args) {
        return JSON.stringify(await read(parameters.parse(args)));
      },
    });
  }
  readTool(
    "telegram_chats",
    "Найти диалог личного аккаунта Telegram по названию.",
    z.object({
      query: z.string().max(120),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    async (p) =>
      (await tg.chats())
        .filter((c) => c.name.toLowerCase().includes(p.query.toLowerCase()))
        .slice(0, p.limit ?? 25),
  );
  readTool(
    "telegram_messages",
    "Прочитать сообщения указанного Telegram-диалога. Поиск по тексту, курсор after — ID сообщения.",
    contract.messages.input,
    (p) => tg.messages(p.chat, p.after, p.search, Math.min(p.limit ?? 12, 25)),
  );
  readTool(
    "telegram_profile_birthday",
    "Узнать доступный день рождения из профиля Telegram.",
    contract.birthday.input,
    (p) => tg.birthday(p.person),
  );
  bb.agents.configure(() => ({ tools, skills: ["telegram-read"] }));
}
