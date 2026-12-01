import { createHash, randomUUID } from "node:crypto";
import {
  attendanceOnly,
  projectNamesOn,
  matchingPlan,
  hasAction,
} from "./owner-actions";
import type { DB } from "./db";
import { boardHistory, type BoardActor, type BoardVia } from "./board-history";
import { mskDay } from "./calendar-layout";
import type { Commitment, CommitmentColumn, Report } from "./report-contract";

type Item = Report["sections"][number]["items"][number];
type Entry = Pick<
  Commitment,
  "kind" | "title" | "detail" | "links" | "source" | "thread" | "day"
>;
type Row = Omit<
  Commitment,
  "links" | "reminderIds" | "column" | "done" | "important" | "evidence"
> & {
  links: string;
  evidence: string;
  reminderIds: string;
  openColumn: "plan" | "answer";
  done: number;
  important: number;
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const norm = (value: string) =>
  value
    .normalize("NFC")
    .toLocaleLowerCase("ru")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.!]$/u, "");
const dateInMoscow = (time = Date.now()) => mskDay(new Date(time));

function safeUrl(value: string) {
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol) ||
      (u.protocol === "tg:" && value.startsWith("tg://"))
      ? u
      : null;
  } catch {
    return null;
  }
}

// A chat, domain or inbox can contain many distinct requests with the same wording.
function specificReference(value: string) {
  if (
    /^(?:telegram|tg):(?:-?[0-9]+):[0-9]+$/iu.test(value) ||
    /^gmail:[a-z0-9]{12,}$/iu.test(value)
  )
    return value;
  const u = safeUrl(value);
  if (!u) return "";
  if (u.protocol === "tg:") return u.searchParams.has("post") ? u.href : "";
  if (["t.me", "telegram.me"].includes(u.hostname))
    return /^\/(?:c\/\d+|[\w]+)\/\d+\/?$/u.test(u.pathname) ? u.href : "";
  if (u.hostname === "mail.google.com")
    return /\/[a-z0-9]{12,}$/iu.test(u.hash) || u.searchParams.has("permmsgid")
      ? u.href
      : "";
  if (
    u.pathname === "/" ||
    /^\/(?:inbox|home|feed|chat|messages)\/?$/iu.test(u.pathname)
  )
    return "";
  return u.href;
}

function matchTitle(title: string, links: Item["links"]) {
  let result = title.trim();
  for (const { label } of [...links].reverse()) {
    if (label && result.endsWith(" " + label))
      result = result.slice(0, -(label.length + 1)).trim();
  }
  return norm(result);
}

export function commitmentStore(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS commitments (
      id TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
      title TEXT NOT NULL, detail TEXT NOT NULL, source TEXT NOT NULL, links TEXT NOT NULL,
      thread TEXT NOT NULL, day TEXT NOT NULL, created INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0, openColumn TEXT NOT NULL, finished TEXT, important INTEGER,
      matchSource TEXT NOT NULL, matchTitle TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS commitments_by_state ON commitments(done,kind,created);
    CREATE INDEX IF NOT EXISTS commitments_by_source ON commitments(matchSource,matchTitle);
    CREATE TABLE IF NOT EXISTS commitment_sources (
      commitment TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY(commitment,kind,title,source)
    );
    CREATE INDEX IF NOT EXISTS commitment_sources_by_title ON commitment_sources(kind,title,source);
    CREATE TABLE IF NOT EXISTS commitment_versions (seq INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS commitment_mentions (
      seq INTEGER NOT NULL, position INTEGER NOT NULL, commitment TEXT NOT NULL, PRIMARY KEY(seq,position)
    );
    CREATE TABLE IF NOT EXISTS commitment_reminders (
      reminder TEXT PRIMARY KEY, commitment TEXT NOT NULL, closedHere INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS commitment_reminders_by_owner ON commitment_reminders(commitment);
    CREATE TABLE IF NOT EXISTS report_task_marks (
      report TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(report,item)
    );
  `);
  db.transaction(() => {
    const columns = db.prepare("PRAGMA table_info(commitments)").all() as {
      name: string;
    }[];
    // Existing checkmarks recorded neither a completion date nor a timestamp.
    if (!columns.some((c) => c.name === "scheduleOnly")) {
      db.exec(
        "ALTER TABLE commitments ADD COLUMN scheduleOnly INTEGER NOT NULL DEFAULT 0",
      );
      const existing = db
        .prepare("SELECT id,title,day FROM commitments")
        .all() as { id: string; title: string; day: string }[];
      for (const row of existing)
        if (attendanceOnly(row.title, projectNamesOn(db, row.day)))
          db.prepare("UPDATE commitments SET scheduleOnly=1 WHERE id=?").run(
            row.id,
          );
    }
    if (!columns.some((c) => c.name === "finished"))
      db.exec("ALTER TABLE commitments ADD COLUMN finished TEXT");
    if (!columns.some((c) => c.name === "plannedDay"))
      db.exec("ALTER TABLE commitments ADD COLUMN plannedDay TEXT");
    if (!columns.some((c) => c.name === "important"))
      db.exec("ALTER TABLE commitments ADD COLUMN important INTEGER");
    db.exec(
      "CREATE INDEX IF NOT EXISTS commitments_by_completion ON commitments(done,finished)",
    );
  })();
  const history = boardHistory(db);
  const query = `SELECT c.id,c.kind,c.title,c.detail,c.source,c.thread,c.day,c.plannedDay,c.links,c.openColumn,c.done,c.finished,
    COALESCE(c.important, EXISTS(SELECT 1 FROM commitment_reminders l JOIN reminders r ON r.id=l.reminder
      WHERE l.commitment=c.id AND r.important=1)) important,
    (SELECT json_group_array(DISTINCT source) FROM commitment_sources WHERE commitment=c.id AND source!=c.source) evidence,
    (SELECT json_group_array(reminder) FROM commitment_reminders WHERE commitment=c.id) reminderIds FROM commitments c`;
  function present(row: Row): Commitment {
    const { openColumn, links, reminderIds, ...item } = row;
    return {
      ...item,
      evidence: JSON.parse(row.evidence),
      links: JSON.parse(links),
      reminderIds: JSON.parse(reminderIds),
      done: !!row.done,
      important: !!row.important,
      column: row.done ? "done" : openColumn,
    };
  }
  function board(day = dateInMoscow()) {
    return (
      db
        .prepare(
          query +
            " WHERE c.scheduleOnly=0 AND (c.done=0 OR c.finished=?) ORDER BY c.done,c.created DESC,c.rowid",
        )
        .all(day) as Row[]
    ).map(present);
  }
  function archive(day = dateInMoscow()) {
    return (
      db
        .prepare(
          query +
            " WHERE c.scheduleOnly=0 AND c.done=1 AND c.finished IS NOT ? ORDER BY c.finished DESC,c.created DESC,c.rowid",
        )
        .all(day) as Row[]
    ).map(present);
  }
  function list() {
    return (
      db
        .prepare(
          query +
            " WHERE c.scheduleOnly=0 ORDER BY c.done,c.created DESC,c.rowid",
        )
        .all() as Row[]
    ).map(present);
  }
  function search(
    queryText: string,
    includeDone: boolean,
    limit: number,
    offset = 0,
  ) {
    return (
      db
        .prepare(
          query +
            ` WHERE c.scheduleOnly=0 AND (? OR c.done=0) AND
      (instr(c.matchTitle,?)>0 OR c.id=?) ORDER BY c.done,c.created DESC,c.rowid LIMIT ? OFFSET ?`,
        )
        .all(+includeDone, norm(queryText), queryText, limit, offset) as Row[]
    ).map(present);
  }
  function exist(id: string) {
    const row = db
      .prepare(
        "SELECT done,openColumn,title,source FROM commitments WHERE id=?",
      )
      .get(id) as
      | {
          done: number;
          openColumn: "plan" | "answer";
          title: string;
          source: string;
        }
      | undefined;
    if (!row)
      throw Error(
        "Обязательство не найдено. Проверь его в secretary_commitments.",
      );
    return row;
  }
  const transition = db.transaction(
    (
      id: string,
      target: CommitmentColumn | "reopen",
      actor: BoardActor | "legacy",
      via: BoardVia,
    ) => {
      const row = exist(id);
      const fromColumn = row.done ? "done" : row.openColumn;
      const toColumn = target === "reopen" ? row.openColumn : target;
      if (fromColumn === toColumn) return;
      const at = Date.now();
      const done = toColumn === "done";
      const finished = done && actor !== "legacy" ? dateInMoscow(at) : null;
      db.prepare(
        "UPDATE commitments SET done=?,finished=?,openColumn=? WHERE id=?",
      ).run(+done, finished, done ? row.openColumn : toColumn, id);
      if (done) {
        db.prepare(
          `UPDATE commitment_reminders SET closedHere=1 WHERE commitment=? AND
        reminder IN (SELECT id FROM reminders WHERE done=0)`,
        ).run(id);
        db.prepare(
          "UPDATE reminders SET done=1 WHERE id IN (SELECT reminder FROM commitment_reminders WHERE commitment=?)",
        ).run(id);
        db.prepare(
          `UPDATE notices SET seen=1 WHERE seen=0 AND id IN (
        SELECT 'rem:'||r.id||':'||r.due FROM reminders r JOIN commitment_reminders l ON l.reminder=r.id WHERE l.commitment=?
      )`,
        ).run(id);
      } else if (row.done) {
        db.prepare(
          `UPDATE reminders SET done=0 WHERE due>? AND id IN
        (SELECT reminder FROM commitment_reminders WHERE commitment=? AND closedHere=1)`,
        ).run(new Date(at).toISOString(), id);
        db.prepare(
          "UPDATE commitment_reminders SET closedHere=0 WHERE commitment=?",
        ).run(id);
      }
      if (actor !== "legacy") {
        history.record({
          entity: "commitment",
          entityId: id,
          title: row.title,
          source: row.source,
          fromColumn,
          toColumn,
          at,
          actor,
          via,
        });
      }
    },
  );
  function set(
    id: string,
    done: boolean,
    actor: BoardActor = "assistant",
    via: BoardVia = "completion",
  ) {
    transition(id, done ? "done" : "reopen", actor, via);
  }
  function move(
    id: string,
    column: CommitmentColumn,
    actor: BoardActor = "owner",
  ) {
    transition(id, column, actor, "board");
  }
  function setImportant(id: string, important: boolean) {
    if (
      !db
        .prepare("UPDATE commitments SET important=? WHERE id=?")
        .run(+important, id).changes
    )
      throw Error("Обязательство не найдено");
  }
  function link(id: string, reminderId: string) {
    const { done } = exist(id);
    const owner = db
      .prepare("SELECT commitment FROM commitment_reminders WHERE reminder=?")
      .get(reminderId) as { commitment: string } | undefined;
    if (owner && owner.commitment !== id)
      throw Error("Напоминание уже связано с другим обязательством.");
    if (!owner)
      db.prepare(
        "INSERT INTO commitment_reminders(reminder,commitment) VALUES(?,?)",
      ).run(reminderId, id);
    if (
      done &&
      db
        .prepare("UPDATE reminders SET done=1 WHERE id=? AND done=0")
        .run(reminderId).changes
    )
      db.prepare(
        "UPDATE commitment_reminders SET closedHere=1 WHERE reminder=?",
      ).run(reminderId);
  }
  // Legacy independently-created reminders can match only an exact title and a
  // specific shared source. Generated shift/birthday/financial reminders stay independent.
  function linkMatching(source: string, title: string) {
    if (!source) return;
    const candidates = db
      .prepare(
        "SELECT id FROM commitments WHERE matchSource=? AND matchTitle=? LIMIT 2",
      )
      .all(source, title) as { id: string }[];
    if (candidates.length !== 1) return;
    const reminders = (
      db
        .prepare(
          `SELECT r.id,r.title FROM reminders r WHERE r.source=? AND r.done=0
      AND instr(r.id,':')=0 AND NOT EXISTS(SELECT 1 FROM commitment_reminders l WHERE l.reminder=r.id)`,
        )
        .all(source) as { id: string; title: string }[]
    ).filter((r) => norm(r.title) === title);
    if (reminders.length === 1) link(candidates[0].id, reminders[0].id);
  }
  function linkExistingFor(id: string) {
    const row = db
      .prepare("SELECT matchSource,matchTitle FROM commitments WHERE id=?")
      .get(id) as { matchSource: string; matchTitle: string };
    linkMatching(row.matchSource, row.matchTitle);
  }
  function reconcileReminders() {
    const pending = db
      .prepare(
        `SELECT title,source FROM reminders r WHERE r.done=0 AND r.title IS NOT NULL AND r.source IS NOT NULL AND instr(r.id,':')=0
      AND NOT EXISTS(SELECT 1 FROM commitment_reminders l WHERE l.reminder=r.id)`,
      )
      .all() as { title: string; source: string }[];
    for (const row of pending)
      linkMatching(specificReference(row.source), norm(row.title));
  }
  function save(
    entry: Entry,
    scope: string[],
    created: number,
    mentioned?: string,
    namedSource?: string,
    recurring = false,
  ) {
    const linkUrls = [...new Set(entry.links.map((l) => l.url))].sort();
    const openColumn = entry.kind === "action" ? "plan" : "answer";
    const sourceRef =
      !recurring && linkUrls.length < 2
        ? specificReference(linkUrls[0] || entry.source)
        : "";
    const title = matchTitle(entry.title, entry.links);
    const evidence = [entry.source, ...linkUrls].filter(Boolean);
    const aliases = db
      .prepare(
        `SELECT DISTINCT commitment FROM commitment_sources
      WHERE kind=? AND title=? AND source IN (SELECT value FROM json_each(?)) LIMIT 2`,
      )
      .all(entry.kind, title, JSON.stringify(evidence)) as {
      commitment: string;
    }[];
    if (
      !recurring &&
      aliases.length === 1 &&
      (!mentioned || mentioned === aliases[0].commitment)
    )
      return aliases[0].commitment;
    // Reports may cite the same Telegram/Gmail message alongside a different attachment.
    // A shared spreadsheet or a chat homepage alone does not identify a request.
    const messages = evidence.filter(
      (ref) =>
        specificReference(ref) &&
        /^(?:telegram:|tg:|gmail:|https?:\/\/(?:t\.me|telegram\.me|mail\.google\.com)\/)/iu.test(
          ref,
        ),
    );
    if (!recurring && messages.length && !mentioned) {
      const matches = db
        .prepare(
          `SELECT c.id FROM commitments c WHERE c.kind=@kind AND c.matchTitle=@title AND
        (c.matchSource IN (SELECT value FROM json_each(@refs)) OR EXISTS (
          SELECT 1 FROM json_each(c.links) WHERE json_extract(value,'$.url') IN (SELECT value FROM json_each(@refs))
        )) LIMIT 2`,
        )
        .all({ kind: entry.kind, title, refs: JSON.stringify(messages) }) as {
        id: string;
      }[];
      if (matches.length === 1) return matches[0].id;
    }
    if (mentioned) {
      const known = db
        .prepare(
          "SELECT kind,openColumn,matchSource,matchTitle,source,links FROM commitments WHERE id=?",
        )
        .get(mentioned) as
        | {
            kind: string;
            openColumn: string;
            matchSource: string;
            matchTitle: string;
            source: string;
            links: string;
          }
        | undefined;
      const knownUrls = known
        ? (JSON.parse(known.links) as Entry["links"]).map((l) => l.url)
        : [];
      if (
        known?.matchTitle === title &&
        (!namedSource ||
          known.matchSource ||
          known.source.startsWith("Сводка «") ||
          norm(namedSource) === norm(known.source)) &&
        (!sourceRef || !known.matchSource || sourceRef === known.matchSource) &&
        (!linkUrls.length ||
          !knownUrls.length ||
          linkUrls.some((url) => knownUrls.includes(url))) &&
        (known.kind === entry.kind ||
          known.openColumn === openColumn ||
          db
            .prepare(
              `SELECT 1 FROM board_history WHERE entity='commitment' AND entityId=?
            AND toColumn=? AND actor='owner' AND via='board' LIMIT 1`,
            )
            .get(mentioned, openColumn))
      )
        return mentioned;
    }
    const identity = hash(
      JSON.stringify([
        entry.kind,
        title,
        sourceRef ? ["source", sourceRef] : [...scope, linkUrls],
      ]),
    );
    let row = db
      .prepare("SELECT id FROM commitments WHERE identity=?")
      .get(identity) as { id: string } | undefined;
    if (!row) {
      row = { id: randomUUID() };
      db.prepare(
        `INSERT INTO commitments(id,identity,kind,title,detail,source,links,thread,day,created,openColumn,matchSource,matchTitle)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        row.id,
        identity,
        entry.kind,
        entry.title,
        entry.detail,
        entry.source,
        JSON.stringify(entry.links),
        entry.thread,
        entry.day,
        created,
        openColumn,
        sourceRef,
        title,
      );
    }
    return row.id;
  }
  const record = db.transaction(
    (
      p: Pick<Entry, "kind" | "title" | "detail" | "source"> & {
        key: string;
        important?: boolean;
        existingId?: string;
      },
      thread: string,
    ) => {
      const created = Date.now();
      const links = safeUrl(p.source)
        ? [{ label: "Источник", url: p.source }]
        : [];
      if (attendanceOnly(p.title, projectNamesOn(db, dateInMoscow(created))))
        throw Error(
          "Присутствие и роль на проекте хранятся в расписании. Укажи конкретный результат действия.",
        );
      if (p.existingId) {
        const row = db
          .prepare("SELECT kind,links,title FROM commitments WHERE id=?")
          .get(p.existingId) as
          { kind: string; links: string; title: string } | undefined;
        if (!row)
          throw Error(
            "Карточка не найдена. Проверь ID в secretary_commitments.",
          );
        const existing = JSON.parse(row.links) as Entry["links"];
        for (const next of links)
          if (!existing.some((l) => l.url === next.url)) existing.push(next);
        db.prepare("UPDATE commitments SET links=? WHERE id=?").run(
          JSON.stringify(existing),
          p.existingId,
        );
        const add = db.prepare(
          "INSERT OR IGNORE INTO commitment_sources(commitment,kind,title,source) VALUES(?,?,?,?)",
        );
        for (const title of [p.title, row.title])
          add.run(p.existingId, p.kind, norm(title), p.source);
        return p.existingId;
      }
      const id = save(
        { ...p, thread, links, day: dateInMoscow(created) },
        ["message", thread, p.key, p.source],
        created,
      );
      if (p.important !== undefined)
        db.prepare(
          "UPDATE commitments SET important=? WHERE id=? AND important IS NULL",
        ).run(+p.important, id);
      linkExistingFor(id);
      return id;
    },
  );
  function capture(
    seq: number,
    report: Pick<
      Report,
      "id" | "title" | "day" | "thread" | "created" | "sections"
    >,
    legacy: boolean,
  ) {
    if (
      !db
        .prepare("INSERT OR IGNORE INTO commitment_versions(seq) VALUES(?)")
        .run(seq).changes
    )
      return;
    const mentioned = new Set<string>();
    report.sections
      .flatMap((s) => s.items)
      .forEach((item, position) => {
        if (item.kind !== "action" && item.kind !== "decision") return;
        const named =
          /(?:^|\s)источник\s*[:—–-]\s*([^\n]+)$/iu
            .exec(item.text)?.[1]
            ?.trim()
            .replace(/\.$/u, "") || "";
        const source =
          item.links[0]?.url ||
          named ||
          "Сводка «" + report.title + "» за " + report.day;
        // Without a permalink, cross-report matching requires the same full
        // wording, a named source, and a concrete time/date or message number.
        const cited =
          named &&
          /(?:\d{1,2}:\d{2}|\d{1,2}[./-]\d{1,2}|(?:сообщение|письмо)\s*[#№]?\s*\d+)/iu.test(
            item.text,
          );
        const scope = cited
          ? ["quotation", norm(item.text)]
          : ["report", report.id, norm(item.text)];
        const title = item.headline || item.text;
        if (attendanceOnly(title, projectNamesOn(db, report.day))) return;
        const sources = [...item.links.map((l) => l.url), source];
        const plan = matchingPlan(
          db,
          matchTitle(title, item.links),
          sources.map(specificReference).filter(Boolean),
          item.planKey,
        );
        if (plan) {
          if (!legacy)
            for (const url of item.links
              .map((l) => l.url)
              .filter((url) => url !== plan.source))
              db.prepare(
                "INSERT OR IGNORE INTO plan_sources(plan,source) VALUES(?,?)",
              ).run(plan.key, url);
          return;
        }
        const id = save(
          {
            kind: item.kind,
            title: item.headline || item.text,
            detail: item.detail || "",
            source,
            links: item.links,
            thread: report.thread || "",
            day: report.day,
          },
          scope,
          report.created,
          item.commitmentId,
          named,
        );
        mentioned.add(id);
        db.prepare(
          "INSERT INTO commitment_mentions(seq,position,commitment) VALUES(?,?,?)",
        ).run(seq, position, id);
        if (
          legacy &&
          (item.done ||
            db
              .prepare(
                "SELECT 1 FROM report_task_marks WHERE report=? AND item=?",
              )
              .get(report.id, hash(item.text))) &&
          !db
            .prepare(
              "SELECT 1 FROM board_history WHERE entity='commitment' AND entityId=? LIMIT 1",
            )
            .get(id)
        )
          transition(id, "done", "legacy", "report");
      });
    if (!legacy) for (const id of mentioned) linkExistingFor(id);
  }
  function apply(seq: number, sections: Report["sections"]) {
    const rows = db
      .prepare(
        `SELECT m.position,c.id,c.done FROM commitment_mentions m JOIN commitments c ON c.id=m.commitment
      WHERE m.seq=?`,
      )
      .all(seq) as { position: number; id: string; done: number }[];
    const entries = new Map(rows.map((row) => [row.position, row]));
    let position = 0;
    return sections.map((section) => ({
      ...section,
      items: section.items.map((item) => {
        const row = entries.get(position++);
        return row ? { ...item, commitmentId: row.id, done: !!row.done } : item;
      }),
    }));
  }
  const finishReminder = db.transaction(
    (reminderId: string, actor: BoardActor = "assistant") => {
      const owner = db
        .prepare("SELECT commitment FROM commitment_reminders WHERE reminder=?")
        .get(reminderId) as { commitment: string } | undefined;
      if (owner) set(owner.commitment, true, actor, "reminder");
      else db.prepare("UPDATE reminders SET done=1 WHERE id=?").run(reminderId);
    },
  );
  function promoteReminder(reminderId: string) {
    if (
      db
        .prepare("SELECT 1 FROM commitment_reminders WHERE reminder=?")
        .get(reminderId)
    )
      return;
    const r = db
      .prepare("SELECT title,detail,source,done,due FROM reminders WHERE id=?")
      .get(reminderId) as
      | {
          title: string;
          detail: string;
          source: string;
          done: number;
          due: string;
        }
      | undefined;
    if (!r || r.done) return;
    if (
      db
        .prepare("SELECT 1 FROM plan_reminders WHERE reminder=?")
        .get(reminderId)
    )
      return;
    const bill = reminderId.startsWith("bill:");
    if (
      !bill &&
      (reminderId.includes(":") ||
        !hasAction(r.title) ||
        attendanceOnly(r.title, projectNamesOn(db, mskDay(new Date(r.due)))))
    )
      return;
    if (!bill && specificReference(r.source)) {
      const candidates = db
        .prepare(
          "SELECT id FROM commitments WHERE matchSource=? AND matchTitle=? LIMIT 2",
        )
        .all(specificReference(r.source), norm(r.title));
      if (candidates.length > 1) return;
    }
    const title = bill ? "Оплатить · " + r.title : r.title;
    const plan =
      !bill &&
      matchingPlan(db, title, [specificReference(r.source)].filter(Boolean));
    if (plan) {
      db.prepare("INSERT INTO plan_reminders(plan,reminder) VALUES(?,?)").run(
        plan.key,
        reminderId,
      );
      if (plan.done)
        db.prepare("UPDATE reminders SET done=1 WHERE id=?").run(reminderId);
      return;
    }
    const source = r.source || "";
    const id = save(
      {
        kind: "action",
        title,
        detail: r.detail || "",
        source,
        links:
          !bill && safeUrl(source) ? [{ label: "Источник", url: source }] : [],
        thread: "",
        day: mskDay(new Date(r.due)),
      },
      ["reminder", reminderId],
      Date.now(),
      undefined,
      undefined,
      bill,
    );
    link(id, reminderId);
  }
  function attachReminder(reminderId: string, commitmentId?: string) {
    if (commitmentId) return link(commitmentId, reminderId);
    const r = db
      .prepare("SELECT title,source FROM reminders WHERE id=?")
      .get(reminderId) as { title: string; source: string };
    linkMatching(specificReference(r.source), norm(r.title));
  }
  return {
    list,
    board,
    archive,
    search,
    record,
    setImportant,
    schedule(id: string, day: string) {
      db.prepare(
        "UPDATE commitments SET plannedDay=? WHERE id=? AND done=0",
      ).run(day, id);
    },
    capture,
    apply,
    set,
    move,
    attachReminder,
    promoteReminder: db.transaction(promoteReminder),
    reconcileReminders,
    finishReminder,
  };
}
