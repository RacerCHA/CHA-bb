import type { Integrations } from "./connections";
import { getDraft, meta, setMeta, type DB } from "./db";
import type { Draft } from "./contract";
import {
  beginDraftReview,
  cancelDraftReview,
  confirmDraft,
  editDraft,
  rejectDraft,
} from "./draft-approval";
import { telegramChat } from "./telegram-links";
import {
  telegramDraftText,
  telegramSignatureEntity,
  type TelegramEntity,
} from "./telegram-signature";

export function botDraftPreview(d: Draft, token?: string) {
  const tg = d.channel === "telegram";
  const chat = tg ? telegramChat(d.recipient, d.label) : null;
  const recipient = chat?.name ?? d.recipient;
  const heading =
    (token ? "Проверено · подтвердить отправку" : "На согласование") +
    "\n" +
    (tg ? "Личный Telegram" : "Gmail · " + d.account) +
    "\nКому: ";
  const header =
    heading + recipient + "\n" + (d.subject ? d.subject + "\n" : "");
  const text = header + telegramDraftText(d);
  const entities: TelegramEntity[] = [];
  if (chat?.url)
    entities.push({
      type: "text_link",
      offset: heading.length,
      length: recipient.length,
      url: chat.url,
    });
  const sig = telegramSignatureEntity(d, header.length);
  if (sig) entities.push(sig);
  if (
    d.files.length ||
    text.length +
      (token
        ? 0
        : "Проверено · подтвердить отправку".length -
          "На согласование".length) >
      3900
  )
    return {
      message: "Проверь полный текст и вложения в BB.\n" + recipient,
      entities: chat?.url
        ? [
            {
              type: "text_link" as const,
              offset: "Проверь полный текст и вложения в BB.\n".length,
              length: recipient.length,
              url: chat.url,
            },
          ]
        : [],
    };
  const first = (action: string) =>
    action + ":" + d.id + ":" + d.digest.slice(0, 16);
  const inline_keyboard = token
    ? [
        [
          { text: "Назад", callback_data: "back:" + d.id + ":" + token },
          { text: "✓ Отправить", callback_data: "send:" + d.id + ":" + token },
        ],
      ]
    : [
        [{ text: "Подтвердить", callback_data: first("review") }],
        [
          { text: "Изменить текст", callback_data: first("edit") },
          { text: "Отклонить", callback_data: first("no") },
        ],
      ];
  return { message: text, entities, buttons: { inline_keyboard } };
}

export async function botDraftClick(
  db: DB,
  api: Integrations,
  data: string,
  mid: number,
) {
  const expired = "Кнопка устарела. Открой актуальный черновик.";
  const match =
    /^(review|yes|edit|no|send|back):([a-f0-9]{20}):([a-f0-9]{16}|[a-f0-9]{24})$/.exec(
      data,
    );
  if (
    !match ||
    !db
      .prepare("SELECT 1 FROM drafts WHERE id=? AND status='pending'")
      .get(match[2])
  )
    return expired;
  const [, choice, id, key] = match,
    d = getDraft(db, id);
  if (choice === "send" || choice === "back") {
    if (mid !== meta(db, "confirmPreview:" + id, 0)) return expired;
    if (choice === "back") {
      return cancelDraftReview(db, id, "bot", key)
        ? "Отправка отменена. Можно вернуться к черновику."
        : expired;
    }
    await confirmDraft(db, id, d.digest, "bot", key, api.send);
    return "Отправлено";
  }
  if (key !== d.digest.slice(0, 16) || mid !== meta(db, "preview:" + id, 0))
    return expired;
  if (choice === "no") {
    rejectDraft(db, id, d.digest);
    return "Отклонено";
  }
  if (choice === "edit") {
    const prompt = await api.tellOwner(
      "Ответь на это сообщение новым текстом. Тему письма можно изменить в BB.",
      { force_reply: true },
      [],
    );
    db.prepare(
      "INSERT INTO draft_edit_replies(message,draft,digest) VALUES(?,?,?)",
    ).run(prompt.message_id, id, d.digest);
    db.prepare("DELETE FROM draft_reviews WHERE draft=? AND surface='bot'").run(
      id,
    );
    return "Жду исправленный текст";
  }
  // Old “Отправить” callbacks also start the two-step flow after an upgrade.
  const token = beginDraftReview(db, id, d.digest, "bot");
  const preview = botDraftPreview(d, token);
  const sent = await api.tellOwner(
    preview.message,
    preview.buttons,
    preview.entities,
  );
  setMeta(db, "confirmPreview:" + id, sent.message_id);
  return "Проверь сообщение и нажми галочку";
}

export async function botDraftEditReply(
  db: DB,
  api: Integrations,
  messageId: number | undefined,
  text: string,
) {
  if (!messageId) return false;
  const r = db
    .prepare("SELECT draft,digest,used FROM draft_edit_replies WHERE message=?")
    .get(messageId) as
    { draft: string; digest: string; used: number } | undefined;
  if (!r) return false;
  try {
    if (r.used)
      throw Error(
        "Этот запрос на правку уже закрыт. Открой актуальный черновик.",
      );
    if (text === "/cancel") {
      db.prepare("UPDATE draft_edit_replies SET used=1 WHERE message=?").run(
        messageId,
      );
      await api.tellOwner("Правка отменена.");
    } else {
      const d = getDraft(db, r.draft);
      editDraft(db, d.id, r.digest, d.subject, text);
      // The ordinary draft notification sends the revised preview in the same scheduler run.
    }
  } catch (e) {
    await api.tellOwner(
      e instanceof Error ? e.message : "Проверь черновик в BB.",
    );
  }
  return true;
}
