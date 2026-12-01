import { randomBytes } from "node:crypto";
import type { Draft } from "./contract";
import { draftDigest, deliverDraft, getDraft, type DB } from "./db";
import { validateTelegramLength } from "./telegram-signature";

function pending(db: DB, id: string, digest: string) {
  const d = getDraft(db, id);
  if (
    d.status !== "pending" ||
    d.digest !== digest ||
    draftDigest(d) !== digest
  )
    throw Error(
      "Черновик изменился или уже обработан. Открой актуальную версию.",
    );
  return d;
}

export function invalidateDraftReview(db: DB, id: string) {
  db.prepare("DELETE FROM draft_reviews WHERE draft=?").run(id);
  db.prepare(
    "UPDATE draft_edit_replies SET used=1 WHERE draft=? AND used=0",
  ).run(id);
  db.prepare("DELETE FROM meta WHERE key=?").run("preview:" + id);
}

export function editDraft(
  db: DB,
  id: string,
  digest: string,
  subject: string,
  body: string,
) {
  return db.transaction(() => {
    const d = pending(db, id, digest);
    if (!body.trim() || body.length > 10000)
      throw Error("Текст должен содержать от 1 до 10 000 символов.");
    if (
      d.channel === "gmail"
        ? !subject.trim() || subject.length > 250 || /[\r\n]/u.test(subject)
        : !!subject
    )
      throw Error("Проверь тему письма. Укажи её в одну строку.");
    const edited = { ...d, body, subject };
    validateTelegramLength(edited);
    const next = draftDigest(edited);
    invalidateDraftReview(db, id);
    db.prepare("UPDATE drafts SET body=?,subject=?,digest=? WHERE id=?").run(
      body,
      subject,
      next,
      id,
    );
    db.prepare(
      "UPDATE notices SET body=?,seen=0,delivered=0,next=0 WHERE id=?",
    ).run(subject || body.slice(0, 180), "draft:" + id);
    return next;
  })();
}

export function beginDraftReview(
  db: DB,
  id: string,
  digest: string,
  surface: "bb" | "bot",
) {
  const d = pending(db, id, digest);
  validateTelegramLength(d);
  const token = randomBytes(12).toString("hex");
  db.prepare(
    "INSERT OR REPLACE INTO draft_reviews(draft,surface,digest,token) VALUES(?,?,?,?)",
  ).run(id, surface, digest, token);
  return token;
}

export function cancelDraftReview(
  db: DB,
  id: string,
  surface: "bb" | "bot",
  token: string,
) {
  return !!db
    .prepare(
      "DELETE FROM draft_reviews WHERE draft=? AND surface=? AND token=?",
    )
    .run(id, surface, token).changes;
}

export async function confirmDraft(
  db: DB,
  id: string,
  digest: string,
  surface: "bb" | "bot",
  token: string,
  send: (d: Draft) => Promise<void>,
) {
  const d = pending(db, id, digest);
  validateTelegramLength(d);
  const consumed = db
    .prepare(
      "DELETE FROM draft_reviews WHERE draft=? AND surface=? AND digest=? AND token=?",
    )
    .run(id, surface, digest, token);
  if (!consumed.changes)
    throw Error("Сначала подтверди актуальную версию черновика.");
  invalidateDraftReview(db, id);
  return deliverDraft(db, id, digest, send);
}

export function rejectDraft(db: DB, id: string, digest: string) {
  db.transaction(() => {
    pending(db, id, digest);
    db.prepare("UPDATE drafts SET status='rejected' WHERE id=?").run(id);
    invalidateDraftReview(db, id);
  })();
}
