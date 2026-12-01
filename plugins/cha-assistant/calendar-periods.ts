import { createHash } from "node:crypto";
import { z } from "zod";
import type { DB } from "./db";

export type PeriodInput = {
  key: string;
  title: string;
  firstDay: string;
  lastDay: string;
  source: string;
  place?: string;
  existingEventId?: string;
};
export type PeriodShiftInput = {
  periodId: string;
  publish?: boolean;
  key: string;
  title: string;
  start: string;
  end: string;
  place: string;
  source: string;
  existingEventId?: string;
};
type Dates = { start: string; end: string };
type EventRow = Dates & {
  id: string;
  key: string | null;
  title: string;
  place: string;
  source: string;
  allDay: number;
  sync: string;
  etag: string | null;
  parentEvent: string | null;
};
export function initCalendarPeriods(db: DB) {
  if (
    !(db.prepare("PRAGMA table_info(events)").all() as { name: string }[]).some(
      (c) => c.name === "parentEvent",
    )
  )
    db.exec("ALTER TABLE events ADD COLUMN parentEvent TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_periods(event TEXT PRIMARY KEY, imported TEXT);
    CREATE TABLE IF NOT EXISTS calendar_period_keys(scope TEXT NOT NULL, key TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY(scope,key));
    CREATE TABLE IF NOT EXISTS calendar_links(local TEXT PRIMARY KEY,remote TEXT UNIQUE,attempt TEXT,target TEXT);`);
}
const dayMs = 86400000;
export const offsetDay = (day: string, offset: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + offset * dayMs)
    .toISOString()
    .slice(0, 10);
const named = (v: string) =>
  v
    .normalize("NFKC")
    .toLocaleLowerCase("ru")
    .replace(/^\s*проект\s*[—–:\-]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
export function periodDateRange(row: Dates, knownPeriod = false): Dates | null {
  if (/^\d{4}-\d\d-\d\d$/.test(row.start) && /^\d{4}-\d\d-\d\d$/.test(row.end))
    return row.end > row.start ? row : null;
  const start = Date.parse(row.start),
    end = Date.parse(row.end),
    msk = 3 * 3600000;
  if (
    (start + msk) % dayMs !== 0 ||
    (end + msk) % dayMs !== 0 ||
    end - start < (knownPeriod ? dayMs : dayMs * 2)
  )
    return null;
  return {
    start: new Date(start + msk).toISOString().slice(0, 10),
    end: new Date(end + msk).toISOString().slice(0, 10),
  };
}
export function periodMatches(
  project: Dates & { title: string },
  event: Dates & { title: string },
) {
  const range = periodDateRange(event);
  return (
    !!range &&
    named(project.title) === named(event.title) &&
    range.start <= project.end &&
    range.end >= project.start
  );
}
function mergedRange(project: Dates, event: Dates) {
  const range = periodDateRange(event);
  if (!range || range.start > project.end || range.end < project.start)
    throw Error("Даты не относятся к тому же периоду мероприятия");
  return {
    start: range.start < project.start ? range.start : project.start,
    end: range.end > project.end ? range.end : project.end,
  };
}
function stableId(key: string) {
  return createHash("sha256").update(key).digest("hex").slice(0, 40);
}
const eventRow = (db: DB, id: string) =>
  db.prepare("SELECT * FROM events WHERE id=?").get(id) as EventRow | undefined;
const bound = (db: DB, scope: string, key: string) =>
  (
    db
      .prepare("SELECT event FROM calendar_period_keys WHERE scope=? AND key=?")
      .get(scope, key) as { event: string } | undefined
  )?.event;
const bind = (db: DB, scope: string, key: string, id: string) =>
  db
    .prepare(
      "INSERT OR IGNORE INTO calendar_period_keys(scope,key,event) VALUES(?,?,?)",
    )
    .run(scope, key, id);
function result(db: DB, id: string) {
  return db.prepare("SELECT id,sync FROM events WHERE id=?").get(id) as {
    id: string;
    sync: string;
  };
}
export function putPeriod(db: DB, p: PeriodInput) {
  const want = {
    title: p.title,
    start: z.iso.date().parse(p.firstDay),
    end: offsetDay(z.iso.date().parse(p.lastDay), 1),
  };
  if (want.end <= want.start)
    throw Error("Проверь первый и последний день мероприятия");
  return db.transaction(() => {
    const prior = bound(db, "period", p.key);
    const requested = p.existingEventId;
    if (prior && requested && prior !== requested) {
      const link = db
        .prepare("SELECT remote FROM calendar_links WHERE local=?")
        .get(prior) as { remote: string | null } | undefined;
      if (link?.remote !== requested) {
        if (link || eventRow(db, prior)?.sync !== "pending")
          throw Error("Ключ уже связан с другим мероприятием");
        db.prepare("UPDATE calendar_periods SET imported=? WHERE event=?").run(
          requested,
          prior,
        );
      }
    }
    let id =
      prior || (requested && eventRow(db, requested) ? requested : undefined);
    if (!id && !requested) {
      const candidates = (
        db
          .prepare(
            `SELECT e.* FROM events e LEFT JOIN calendar_periods p ON p.event=e.id WHERE e.parentEvent IS NULL AND e.sync NOT IN ('gone','remove') AND (p.event IS NOT NULL OR (e.key IS NULL AND e.sync='google'))`,
          )
          .all() as EventRow[]
      ).filter((r) => periodMatches(want, r));
      if (candidates.length > 1)
        throw Error(
          "Несколько мероприятий с этим названием. Укажи existingEventId: " +
            candidates.map((e) => e.id).join(", "),
        );
      id = candidates[0]?.id;
    }
    if (!id) {
      id = stableId("period:" + p.key);
      db.prepare(
        `INSERT INTO events(id,key,title,start,end,place,source,sync,allDay) VALUES(?,?,?,?,?,?,?,'pending',1)`,
      ).run(
        id,
        "period:" + p.key,
        p.title,
        want.start,
        want.end,
        p.place || "",
        p.source,
      );
      db.prepare(
        "INSERT INTO calendar_periods(event,imported) VALUES(?,?)",
      ).run(id, requested ?? null);
    } else {
      const e = eventRow(db, id),
        known = db
          .prepare("SELECT 1 FROM calendar_periods WHERE event=?")
          .get(id);
      if (
        !e ||
        e.parentEvent ||
        ["gone", "remove"].includes(e.sync) ||
        (!known &&
          (e.key?.startsWith("reminder:") || e.sync !== "google" || !e.etag))
      )
        throw Error("Не найдено доступное мероприятие календаря для привязки");
      const dates = mergedRange(want, e);
      if (!known) {
        db.prepare(
          "INSERT INTO calendar_periods(event,imported) VALUES(?,?)",
        ).run(id, e.key ? null : id);
        if (!e.key)
          db.prepare(
            "INSERT INTO calendar_links(local,remote) VALUES(?,?)",
          ).run(id, id);
      }
      db.prepare(
        `UPDATE events SET allDay=1, start=?,end=?,source=?, key=COALESCE(key,?), sync=CASE WHEN (allDay!=1 OR start!=? OR end!=?) AND sync='google' THEN 'patch' ELSE sync END WHERE id=?`,
      ).run(
        dates.start,
        dates.end,
        p.source,
        "period:" + p.key,
        dates.start,
        dates.end,
        id,
      );
    }
    bind(db, "period", p.key, id);
    return result(db, id);
  })();
}

// A period recorded offline may predate the first import from this account.
// Keep the local parent ID because children may already refer to it.
export function bindDiscoveredPeriod(
  db: DB,
  local: string,
  remote: Dates & { id: string; title: string; place: string; etag: string },
) {
  return db.transaction(() => {
    const e = eventRow(db, local);
    if (
      !e ||
      e.sync !== "pending" ||
      db.prepare("SELECT 1 FROM calendar_links WHERE local=?").get(local)
    )
      throw Error("Привязка мероприятия изменилась во время сверки");
    const cached = eventRow(db, remote.id);
    if (
      cached &&
      (cached.key || cached.sync !== "google" || cached.parentEvent)
    )
      throw Error("Найденное событие уже привязано в BB");
    const { imported } = db
      .prepare("SELECT imported FROM calendar_periods WHERE event=?")
      .get(local) as { imported: string | null };
    if (imported ? imported !== remote.id : !periodMatches(e, remote))
      throw Error("Найденное событие изменилось во время сверки");
    const dates = mergedRange(e, remote);
    if (cached) db.prepare("DELETE FROM events WHERE id=?").run(cached.id);
    db.prepare("INSERT INTO calendar_links(local,remote) VALUES(?,?)").run(
      local,
      remote.id,
    );
    db.prepare("UPDATE calendar_periods SET imported=? WHERE event=?").run(
      remote.id,
      local,
    );
    db.prepare(
      `UPDATE events SET title=?,place=?,start=?,end=?,etag=?,sync='patch' WHERE id=?`,
    ).run(
      remote.title,
      remote.place,
      dates.start,
      dates.end,
      remote.etag,
      local,
    );
  })();
}

export function putPeriodShift(db: DB, p: PeriodShiftInput) {
  const start = new Date(p.start).toISOString(),
    end = new Date(p.end).toISOString();
  return db.transaction(() => {
    const parent = db
      .prepare(
        `SELECT e.* FROM events e JOIN calendar_periods p ON p.event=e.id WHERE e.id=? AND e.sync NOT IN ('gone','remove')`,
      )
      .get(p.periodId) as EventRow | undefined;
    if (!parent || !parent.allDay || start >= end)
      throw Error("Проверь период мероприятия и часы смены");
    const mskDay = (ms: number) =>
      new Date(ms + 3 * 3600000).toISOString().slice(0, 10);
    const first = mskDay(Date.parse(start)),
      last = mskDay(Date.parse(end) - 1);
    if (first < offsetDay(parent.start, -1) || last > parent.end)
      throw Error(
        "Подтверди период мероприятия перед добавлением удалённой по дате смены",
      );
    if (first < parent.start || last >= parent.end) {
      const range = mergedRange(
        { start: first, end: offsetDay(last, 1) },
        parent,
      );
      db.prepare(
        "UPDATE events SET start=?,end=?,source=?,sync=CASE WHEN sync='google' THEN 'patch' ELSE sync END WHERE id=?",
      ).run(range.start, range.end, p.source, parent.id);
    }
    const scope = "shift:" + p.periodId,
      prior = bound(db, scope, p.key);
    if (prior && p.existingEventId && prior !== p.existingEventId)
      throw Error("Ключ уже связан с другой сменой");
    let id = prior || p.existingEventId;
    if (!id) {
      const candidates = db
        .prepare(
          `SELECT id FROM events WHERE allDay=0 AND sync NOT IN ('gone','remove') AND (parentEvent IS NULL OR parentEvent=?) AND (key=? OR (title=? AND start=? AND end=? AND (key IS NULL OR key NOT LIKE 'reminder:%')))`,
        )
        .all(parent.id, p.key, p.title, start, end) as { id: string }[];
      if (candidates.length > 1)
        throw Error("Несколько смен. Укажи existingEventId");
      id = candidates[0]?.id;
    }
    if (id) {
      const e = eventRow(db, id);
      if (
        !e ||
        e.allDay ||
        e.key?.startsWith("reminder:") ||
        ["gone", "remove"].includes(e.sync) ||
        (e.parentEvent && e.parentEvent !== parent.id)
      )
        throw Error("Указанное событие нельзя связать со сменой");
      if (e.sync === "local" || (e.parentEvent === parent.id && e.key)) {
        const legacy =
          e.sync !== "local" && !e.key?.startsWith("period-shift:");
        const title = legacy ? e.title : p.title,
          place = legacy ? e.place : p.place;
        const changed =
          e.start !== start ||
          e.end !== end ||
          e.title !== title ||
          e.place !== place;
        const state =
          e.sync === "local" && p.publish
            ? "pending"
            : e.sync === "google" && changed
              ? "patch"
              : e.sync;
        db.prepare(
          "UPDATE events SET title=?,start=?,end=?,place=?,source=?,sync=? WHERE id=?",
        ).run(title, start, end, place, p.source, state, id);
      } else if (e.start !== start || e.end !== end)
        throw Error("Часы существующего события отличаются от вызывного");
      db.prepare(
        `UPDATE events SET parentEvent=?,sync=CASE WHEN ?=0 AND parentEvent IS NULL AND sync='pending' AND NOT EXISTS (SELECT 1 FROM calendar_links WHERE local=events.id) THEN 'local' ELSE sync END WHERE id=?`,
      ).run(parent.id, Number(!!p.publish), id);
    } else {
      id = stableId(JSON.stringify([scope, p.key]));
      db.prepare(
        `INSERT INTO events(id,key,title,start,end,place,source,sync,allDay,parentEvent) VALUES(?,?,?,?,?,?,?,?,0,?)`,
      ).run(
        id,
        "period-shift:" + id,
        p.title,
        start,
        end,
        p.place,
        p.source,
        p.publish ? "pending" : "local",
        parent.id,
      );
    }
    bind(db, scope, p.key, id);
    return result(db, id);
  })();
}
