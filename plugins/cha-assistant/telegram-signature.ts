export const defaultTelegramSignature =
  "(это сообщение отправлено личным ИИ-ассистентом)";

type Message = { channel: string; body: string; signature?: string };

export type TelegramEntity =
  | { type: "italic"; offset: number; length: number }
  | { type: "text_link"; offset: number; length: number; url: string };

export function telegramDraftBody(draft: Message) {
  if (draft.channel !== "telegram" || !draft.signature) return draft.body;
  const body = draft.body.trimEnd();
  if (body === draft.signature) return "";
  const suffix = "\n" + draft.signature;
  return body.endsWith(suffix) ? body.slice(0, -suffix.length).trimEnd() : body;
}

export function telegramDraftText(draft: Message) {
  const body = telegramDraftBody(draft);
  return draft.channel === "telegram" && draft.signature
    ? [body, draft.signature].filter(Boolean).join("\n")
    : body;
}

// Telegram entity ranges are measured in UTF-16 code units, as is JS string.length.
export function telegramSignatureEntity(
  draft: Message,
  startOffset = 0,
): TelegramEntity | undefined {
  if (draft.channel !== "telegram" || !draft.signature) return;
  return {
    type: "italic",
    offset:
      startOffset + telegramDraftText(draft).length - draft.signature.length,
    length: draft.signature.length,
  };
}

export function validateTelegramLength(draft: Message) {
  if (draft.channel === "telegram" && telegramDraftText(draft).length > 4096)
    throw Error(
      "Текст Telegram вместе с подписью превышает 4096 символов. Сократи черновик или подпись.",
    );
}
