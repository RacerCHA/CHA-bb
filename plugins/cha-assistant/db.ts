import { validateTelegramLength } from "./telegram-signature";
import { initCalendarPeriods } from "./calendar-periods";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash, randomUUID } from "node:crypto";
import {
  defaults,
  settingsSchema,
  type Draft,
  type Settings,
} from "./contract";
export type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export function init(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, key TEXT UNIQUE,title TEXT NOT NULL,lane TEXT NOT NULL,status TEXT NOT NULL,thread TEXT UNIQUE,result TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY,title TEXT,detail TEXT,due TEXT,important INTEGER,source TEXT,done INTEGER DEFAULT 0,delivery TEXT DEFAULT 'waiting',next INTEGER DEFAULT 0,UNIQUE(title,due,source));
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY,key TEXT UNIQUE,title TEXT,start TEXT,end TEXT,place TEXT,source TEXT,sync TEXT,allDay INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY,value TEXT,source TEXT);
    CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY,channel TEXT,recipient TEXT,label TEXT,account TEXT,subject TEXT,body TEXT,files TEXT,status TEXT,created INTEGER,digest TEXT);
CREATE TABLE IF NOT EXISTS draft_reviews(
    draft TEXT NOT NULL, surface TEXT NOT NULL, digest TEXT NOT NULL, token TEXT NOT NULL,
    PRIMARY KEY(draft,surface));
    CREATE TABLE IF NOT EXISTS draft_edit_replies(
    message INTEGER PRIMARY KEY,draft TEXT NOT NULL,digest TEXT NOT NULL,used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY,name TEXT,bytes INTEGER,data BLOB);
    CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY,title TEXT,body TEXT,seen INTEGER DEFAULT 0,created INTEGER,delivered INTEGER DEFAULT 0,next INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
    CREATE INDEX IF NOT EXISTS reminders_due ON reminders(done,due);
    CREATE VIEW IF NOT EXISTS open_reminders AS
      SELECT * FROM reminders WHERE done=0 AND delivery IS NOT 'schedule';
  `);
  if (
    !(db.prepare("PRAGMA table_info(events)").all() as { name: string }[]).some(
      (c) => c.name === "etag",
    )
  )
    db.exec("ALTER TABLE events ADD COLUMN etag TEXT");
  initCalendarPeriods(db);
  db.exec(
    "CREATE TABLE IF NOT EXISTS shifts(event TEXT PRIMARY KEY, minutes INTEGER,buffer INTEGER,source TEXT)",
  );
  if (
    !(db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[]).some(
      (c) => c.name === "finishedAt",
    )
  ) {
    db.transaction(() => {
      db.exec("ALTER TABLE jobs ADD COLUMN finishedAt INTEGER");
      db.exec(`UPDATE jobs SET finishedAt=(SELECT MAX(n.created) FROM notices n
        WHERE n.id GLOB 'job:'||jobs.id||':done:*') WHERE status='done'`);
    })();
  }
  if (
    !(db.prepare("PRAGMA table_info(drafts)").all() as { name: string }[]).some(
      (c) => c.name === "signature",
    )
  )
    db.transaction(() => {
      db.exec("ALTER TABLE drafts ADD COLUMN signature TEXT");
      refreshTelegramSignatures(db, settings(db));
    })();
  db.prepare("UPDATE drafts SET status='unknown' WHERE status='sending'").run();
}
export function meta<T>(db: DB, key: string, fallback: T): T {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(key) as
    { value: string } | undefined;
  return row ? JSON.parse(row.value) : fallback;
}
export function setMeta(db: DB, key: string, value: unknown) {
  db.prepare("INSERT OR REPLACE INTO meta VALUES(?,?)").run(
    key,
    JSON.stringify(value),
  );
}
export function settings(db: DB): Settings {
  return settingsSchema.parse({ ...defaults, ...meta(db, "preferences", {}) });
}
export function notice(
  db: DB,
  title: string,
  body: string,
  key = randomUUID() as string,
) {
  db.prepare(
    "INSERT OR IGNORE INTO notices(id,title,body,created) VALUES(?,?,?,?)",
  ).run(key, title, body, Date.now());
}
export function addFile(db: DB, name: string, data: Buffer) {
  if (!data.length || data.length > 15 * 1024 * 1024)
    throw Error("Файл должен быть от 1 байта до 15 МБ");
  name = name.replace(/[\/\\\x00-\x1f]/g, "_").slice(0, 180);
  const id = createHash("sha256")
    .update(JSON.stringify(name))
    .update(data)
    .digest("hex");
  db.prepare("INSERT OR IGNORE INTO files VALUES(?,?,?,?)").run(
    id,
    name,
    data.length,
    data,
  );
  return { id, name, bytes: data.length };
}
export function getDraft(db: DB, id: string): Draft {
  const row = db.prepare("SELECT * FROM drafts WHERE id=?").get(id) as
    (Omit<Draft, "files"> & { files: string }) | undefined;
  if (!row) throw Error("Черновик не найден");
  const { signature, files, ...fields } = row;
  return {
    ...fields,
    ...(signature ? { signature } : {}),
    files: JSON.parse(files),
  };
}
export function draftDigest(
  d: Omit<Draft, "id" | "digest" | "status" | "created">,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        d.channel,
        d.account,
        d.recipient,
        d.label,
        d.subject,
        d.body,
        d.files.map((f) => [f.id, f.name, f.bytes]),
        ...(d.channel === "telegram" && d.signature ? [d.signature] : []),
      ]),
    )
    .digest("hex");
}
// Keep the approved text immutable once a send has started. A settings change
// creates a new preview for each still-editable Telegram draft.
export function refreshTelegramSignatures(
  db: DB,
  prefs: Settings,
  invalidate?: (db: DB, id: string) => void,
) {
  const signature = prefs.signTelegram ? prefs.telegramSignature : undefined;
  const pending = db
    .prepare(
      "SELECT id FROM drafts WHERE channel='telegram' AND status='pending' AND signature IS NOT ?",
    )
    .all(signature ?? null) as { id: string }[];
  for (const { id } of pending) {
    const draft = getDraft(db, id);
    if (draftDigest(draft) !== draft.digest) continue; // Never attest changed content during migration or a preference update.
    const digest = draftDigest({ ...draft, signature });
    db.prepare(
      "UPDATE drafts SET signature=?,digest=? WHERE id=? AND status='pending'",
    ).run(signature ?? null, digest, id);
    invalidate?.(db, id);
    db.prepare("DELETE FROM meta WHERE key=?").run("preview:" + id);
    db.prepare("UPDATE notices SET seen=0,delivered=0,next=0 WHERE id=?").run(
      "draft:" + id,
    );
  }
}
export async function deliverDraft(
  db: DB,
  id: string,
  digest: string,
  send: (draft: Draft) => Promise<void>,
) {
  const d = getDraft(db, id);
  validateTelegramLength(d);
  if (d.digest !== digest || draftDigest(d) !== digest)
    throw Error("Состав черновика изменился");
  if (
    !db
      .prepare(
        "UPDATE drafts SET status='sending' WHERE id=? AND digest=? AND status='pending'",
      )
      .run(id, digest).changes
  )
    throw Error("Черновик уже обработан");
  try {
    await send(d);
    db.prepare("UPDATE drafts SET status='sent' WHERE id=?").run(id);
  } catch (e) {
    db.prepare("UPDATE drafts SET status='unknown' WHERE id=?").run(id);
    notice(db, "Проверь отправку", d.label + " · " + d.subject);
    throw e;
  }
}
