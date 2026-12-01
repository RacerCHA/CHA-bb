import { Api, TelegramClient, utils } from "teleproto";
import { messageLinks } from "./message-links";
import {
  MAX_FILE_BYTES,
  type FileMetadata,
  type MessageRecord,
} from "./contract";

type Entity = Api.TypeUser | Api.TypeChat;

export interface MessageContext {
  id: string;
  name: string;
  username?: string;
  entity: Entity;
  owner: string;
  ownerName: string;
  knownDialog: boolean | null;
}

function chatType(entity: Entity): MessageRecord["chatType"] {
  if (entity instanceof Api.User || entity instanceof Api.UserEmpty)
    return "private";
  if (
    entity instanceof Api.Chat ||
    entity instanceof Api.ChatEmpty ||
    entity instanceof Api.ChatForbidden
  )
    return "group";
  if (entity instanceof Api.Channel || entity instanceof Api.ChannelForbidden) {
    if (entity.megagroup) return "supergroup";
    if (entity.broadcast) return "channel";
  }
  return "unknown";
}

function photoVariant(photo: Api.Photo) {
  let variant: Api.TypePhotoSize | undefined;
  let bytes = 0;
  for (const candidate of photo.sizes) {
    // Stripped and path entries are placeholders, not the source photograph.
    if (
      !(
        candidate instanceof Api.PhotoSize ||
        candidate instanceof Api.PhotoSizeProgressive ||
        candidate instanceof Api.PhotoCachedSize
      )
    )
      continue;
    const size = utils._photoSizeByteCount(candidate) ?? 0;
    if (Number.isSafeInteger(size) && size > bytes) {
      variant = candidate;
      bytes = size;
    }
  }
  return { variant, bytes };
}

function documentKind(
  media: Api.MessageMediaDocument,
  doc: Api.Document,
): FileMetadata["kind"] {
  const a = doc.attributes;
  if (
    a.some(
      (v) =>
        v instanceof Api.DocumentAttributeSticker ||
        v instanceof Api.DocumentAttributeCustomEmoji,
    )
  )
    return "sticker";
  if (
    media.voice ||
    a.some((v) => v instanceof Api.DocumentAttributeAudio && v.voice)
  )
    return "voice";
  if (
    media.round ||
    a.some((v) => v instanceof Api.DocumentAttributeVideo && v.roundMessage)
  )
    return "video_note";
  if (a.some((v) => v instanceof Api.DocumentAttributeAnimated))
    return "animation";
  if (a.some((v) => v instanceof Api.DocumentAttributeAudio)) return "audio";
  if (media.video || a.some((v) => v instanceof Api.DocumentAttributeVideo))
    return "video";
  return "document";
}

function attachment(m: Api.Message): FileMetadata | null {
  const media = m.media;
  if (
    media instanceof Api.MessageMediaPhoto &&
    media.photo instanceof Api.Photo
  ) {
    return {
      fileId: "photo:" + media.photo.id.toString(),
      kind: "photo",
      name: `photo-${m.id}.jpg`,
      mimeType: "image/jpeg",
      size: photoVariant(media.photo).bytes,
      duration: null,
    };
  }
  if (
    !(
      media instanceof Api.MessageMediaDocument &&
      media.document instanceof Api.Document
    )
  )
    return null;
  const doc = media.document;
  const kind = documentKind(media, doc);
  const filename = doc.attributes.find(
    (a) => a instanceof Api.DocumentAttributeFilename,
  )?.fileName;
  const cleanName = filename
    ?.split(/[\\/]/u)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]/gu, "")
    .trim();
  const extension =
    kind === "voice" ? "ogg" : utils.getExtension(doc).replace(/^\./u, "");
  const fallback = kind + "-" + m.id + (extension ? "." + extension : "");
  const size = Number(doc.size);
  const duration = doc.attributes.find(
    (a) =>
      a instanceof Api.DocumentAttributeAudio ||
      a instanceof Api.DocumentAttributeVideo,
  )?.duration;
  return {
    fileId: "document:" + doc.id.toString(),
    kind,
    name:
      cleanName && cleanName !== "." && cleanName !== ".."
        ? cleanName
        : fallback,
    mimeType:
      doc.mimeType ||
      (kind === "voice" ? "audio/ogg" : "application/octet-stream"),
    duration:
      duration !== undefined && Number.isFinite(duration) && duration >= 0
        ? duration
        : null,
    size: Number.isSafeInteger(size) && size > 0 ? size : 0,
  };
}

export function normalizeMessage(
  m: Api.Message,
  ctx: MessageContext,
): MessageRecord {
  const type = chatType(ctx.entity);
  const sender = m.fromId
    ? utils.getPeerId(m.fromId)
    : m.senderId?.toString() ||
      (type === "private" ? (m.out ? ctx.owner : ctx.id) : "");
  const peer =
    m.sender && utils.getPeerId(m.sender) === sender
      ? m.sender
      : sender === ctx.id
        ? ctx.entity
        : undefined;
  const user = peer instanceof Api.User ? peer : undefined;
  const self = sender === ctx.owner;
  const reply = m.replyTo;
  const text = (m.message || "").slice(0, 4500);
  return {
    id: m.id,
    chat: ctx.id,
    chatName: ctx.name,
    ...(ctx.username ? { chatUsername: ctx.username } : {}),
    chatType: type,
    knownDialog: ctx.knownDialog,
    date: new Date(m.date * 1000).toISOString(),
    out: m.out === true,
    forwarded: !!m.fwdFrom,
    viaBot: !!m.viaBotId,
    scheduled: !!m.fromScheduled,
    sender,
    senderName:
      (peer && utils.getDisplayName(peer)) || (self ? ctx.ownerName : ""),
    senderRelation: self
      ? "self"
      : user?.contact || user?.mutualContact
        ? "contact"
        : "unknown",
    senderBot: self ? false : user ? !!user.bot : null,
    replyToId:
      reply?.replyToMsgId &&
      (!reply.replyToPeerId || utils.getPeerId(reply.replyToPeerId) === ctx.id)
        ? reply.replyToMsgId
        : null,
    text,
    caption:
      m.media instanceof Api.MessageMediaPhoto ||
      m.media instanceof Api.MessageMediaDocument
        ? text
        : "",
    links: messageLinks(text, m.entities ?? [], m.webPreview?.url),
    file: attachment(m),
  };
}

export async function exactMessage(
  c: Pick<TelegramClient, "getMessages">,
  ctx: Pick<MessageContext, "entity" | "id">,
  id: number,
) {
  const [m] = await c.getMessages(ctx.entity, { ids: [id] });
  return m?.peerId && m.id === id && utils.getPeerId(m.peerId) === ctx.id
    ? m
    : null;
}

export async function downloadAttachment(
  c: Pick<TelegramClient, "downloadMedia">,
  m: Api.Message | null,
  maxBytes = MAX_FILE_BYTES,
) {
  const metadata = m && attachment(m);
  if (!m || !metadata || !metadata.size) throw Error("Вложение недоступно.");
  const limit = Math.min(maxBytes, MAX_FILE_BYTES);
  const tooLarge = () => Error("Вложение превышает лимит " + limit + " байт.");
  if (!Number.isSafeInteger(limit) || limit < 1 || metadata.size > limit)
    throw tooLarge();
  let source: Api.Message | Api.MessageMediaPhoto = m;
  if (
    m.media instanceof Api.MessageMediaPhoto &&
    m.media.photo instanceof Api.Photo
  ) {
    const photo = m.media.photo;
    const { variant } = photoVariant(photo);
    if (!variant) throw Error("У фотографии нет доступного изображения.");
    // Pin the selected still rendition. Telegram photos can also carry video thumbnails.
    source = new Api.MessageMediaPhoto({
      photo: new Api.Photo({ ...photo, sizes: [variant], videoSizes: [] }),
    });
  }
  const data = await c.downloadMedia(source, {
    progressCallback: (bytes) => {
      if (Number(bytes) > limit) throw tooLarge();
    },
  });
  if (!Buffer.isBuffer(data) || !data.length)
    throw Error("Не удалось загрузить файл.");
  if (data.length > limit) throw tooLarge();
  if (data.length !== metadata.size)
    throw Error("Размер полученного файла отличается от метаданных Telegram.");
  return {
    fileId: metadata.fileId,
    name: metadata.name,
    kind: metadata.kind,
    mimeType: metadata.mimeType,
    size: data.length,
    base64: data.toString("base64"),
  };
}
