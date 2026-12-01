import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const str = z.string(),
  id = z.number().int().positive();
export const address = str.regex(
  /^(?:-?\d{1,20}|@[a-zA-Z][a-zA-Z0-9_]{3,31})$/,
);
const chat = z.object({ chat: address });
const peer = z.object({ id: str, name: str, username: str.optional() });
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
const kind = z.enum([
  "photo",
  "voice",
  "audio",
  "document",
  "video",
  "video_note",
  "animation",
  "sticker",
]);
const fileMetadata = z.object({
  fileId: str,
  name: str,
  size: z.number().int().nonnegative(),
  kind,
  mimeType: str,
  duration: z.number().nonnegative().nullable(),
});
export type FileMetadata = z.infer<typeof fileMetadata>;
export const msg = z.object({
  id,
  chat: str,
  chatName: str.optional(),
  chatUsername: str.optional(),
  chatType: z.enum(["private", "group", "supergroup", "channel", "unknown"]),
  knownDialog: z.boolean().nullable(),
  date: str,
  out: z.boolean(),
  forwarded: z.boolean(),
  viaBot: z.boolean(),
  scheduled: z.boolean(),
  sender: str,
  senderName: str,
  senderRelation: z.enum(["self", "contact", "unknown"]),
  senderBot: z.boolean().nullable(),
  text: str,
  replyToId: id.nullable(),
  caption: str,
  links: z.array(
    z.object({ kind: z.enum(["url", "text_url"]), url: str, text: str }),
  ),
  file: fileMetadata.nullable(),
});
export type MessageRecord = z.infer<typeof msg>;
export const approved = z.object({
  draftId: str.regex(/^[a-f0-9]{20}$/),
  digest: str.regex(/^[a-f0-9]{64}$/),
});
export const immutableDraft = z.object({
  id: str,
  channel: z.literal("telegram"),
  account: str,
  recipient: str.regex(/^-?\d{1,20}$/),
  label: str,
  subject: z.literal(""),
  body: str.min(1).max(4096),
  signature: str
    .min(1)
    .max(300)
    .regex(/^[^\r\n\u0000-\u001f\u007f]+$/u)
    .optional(),
  files: z.tuple([]),
  status: z.literal("sending"),
  digest: str,
});
const pollMessage = z.object({
  message_id: id,
  date: z.number().int(),
  chat: z.object({ type: str, id: z.number().int() }),
  from: z.object({ id, is_bot: z.boolean() }).optional(),
  text: str.optional(),
  reply_to_message: z.object({ message_id: id }).optional(),
  forward_origin: z.unknown().optional(),
  forward_date: z.number().optional(),
  via_bot: z.unknown().optional(),
});
const caller = z.object({ id, is_bot: z.boolean() });
export const pollUpdate = z.object({
  update_id: z.number().int(),
  message: pollMessage.optional(),
  callback_query: z
    .object({
      id: str,
      data: str.optional(),
      from: caller,
      message: pollMessage.optional(),
    })
    .optional(),
});
const buttons = z.union([
  z.object({ force_reply: z.literal(true) }).strict(),
  z
    .object({
      inline_keyboard: z
        .array(
          z
            .array(
              z.object({
                text: str.min(1).max(64),
                callback_data: str.regex(
                  /^(?:(?:yes|no|review|edit):[a-f0-9]{20}:[a-f0-9]{16}|(?:send|back):[a-f0-9]{20}:[a-f0-9]{24})$/,
                ),
              }),
            )
            .min(1)
            .max(2),
        )
        .min(1)
        .max(2),
    })
    .strict(),
]);
export const contract = defineRpcContract({
  status: {
    experimental_description:
      "Текущее подключение личного аккаунта и бота владельца.",
    input: z.object({}),
    output: z.object({ owner: str, bot: z.boolean() }),
  },
  chats: {
    experimental_description:
      "Последние 200 диалогов личного аккаунта Telegram.",
    input: z.object({}),
    output: z.array(peer),
  },
  peer: {
    experimental_description:
      "Уточнить ID и отображаемое имя диалога Telegram.",
    input: z.object({ recipient: address }),
    output: peer,
  },
  messages: {
    experimental_description:
      "Прочитать историю или найти сообщения в диалоге Telegram.",
    input: chat.extend({
      after: z.number().int().min(0).optional(),
      search: str.max(200).optional(),
      limit: id.max(100).optional(),
    }),
    output: z.array(msg),
  },
  messageById: {
    experimental_description:
      "Прочитать одно сообщение указанного диалога по его ID, включая метаданные вложения и ссылки.",
    input: chat.extend({ id }),
    output: msg.nullable(),
  },
  file: {
    experimental_description: "Получить вложение сообщения размером до 15 МБ.",
    input: chat.extend({ id, maxBytes: id.max(MAX_FILE_BYTES).optional() }),
    output: fileMetadata.omit({ duration: true }).extend({ base64: str }),
  },
  lastAuthored: {
    experimental_description:
      "Время последнего собственного сообщения в диалоге, в миллисекундах Unix.",
    input: chat,
    output: z.number(),
  },
  birthday: {
    experimental_description:
      "Доступный день рождения из личного профиля Telegram.",
    input: z.object({ person: address }),
    output: peer.extend({
      date: z.object({ month: id, day: id }).nullable(),
      source: str,
    }),
  },
});
export const restricted = defineRpcContract({
  wizard: { input: z.object({ bot: z.boolean() }), output: z.null() },
  sendApproved: { input: approved, output: z.object({ ok: z.literal(true) }) },
  botUpdates: {
    input: z.object({ offset: z.number().int().nonnegative() }),
    output: z.array(pollUpdate),
  },
  ownerNotice: {
    input: z.object({
      message: str.min(1).max(4096),
      buttons: buttons.optional(),
      entities: z
        .array(
          z.discriminatedUnion("type", [
            z.object({
              type: z.literal("italic"),
              offset: z.number().int().nonnegative(),
              length: id,
            }),
            z.object({
              type: z.literal("text_link"),
              offset: z.number().int().nonnegative(),
              length: id,
              url: str.url().refine((raw) => /^(?:https?:|tg:)/iu.test(raw)),
            }),
          ]),
        )
        .max(100)
        .optional(),
    }),
    output: z.object({ message_id: id }),
  },
  botAnswer: {
    input: z.object({
      callback_query_id: str.min(1).max(128),
      text: str.min(1).max(200),
    }),
    output: z.boolean(),
  },
});
