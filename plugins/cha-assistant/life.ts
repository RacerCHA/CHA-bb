import { attendanceOnly, projectNamesOn } from "./owner-actions";
import type { z } from "zod";
import { meta, setMeta, type DB } from "./db";
import { decodeStatement } from "./statement";
import { boardHistory, type BoardActor, type BoardVia } from "./board-history";
import { mskDay } from "./calendar-layout";
import {
  importInput,
  classifyInput,
  matchInput,
  balanceInput,
  entryInput,
  billInput,
  birthdayInput,
  planInput,
  planSchema,
  modeInput,
  finishInput,
  movePlanInput,
  goalsInput,
  scenarioInput,
  lifeSchema,
  type Balance,
  type Entry,
} from "./life-contract";

const MS = 86400000;
export const today = (ms = Date.now()) => mskDay(new Date(ms));
const shift = (day: string, days: number) =>
  new Date(Date.parse(day + "T12:00:00Z") + days * MS)
    .toISOString()
    .slice(0, 10);
export function nextBirthday(month: number, day: number, from: string) {
  let year = Number(from.slice(0, 4));
  for (; ; year++) {
    const date = new Date(Date.UTC(year, month - 1, day, 12));
    if (date.getUTCMonth() !== month - 1) continue;
    const d = date.toISOString().slice(0, 10);
    if (d >= from) return d;
  }
}
export function project(
  balance: Balance | null,
  entries: Entry[],
  spec: z.infer<typeof scenarioInput>,
  now = today(),
) {
  const actual = entries.filter(
    (e) =>
      e.stage === "actual" &&
      e.day <= now &&
      (!balance || e.day >= balance.asOf),
  );
  const taxFor = (e: Entry) =>
    e.kind === "income" && e.taxable
      ? Math.round((e.amount * (e.rate ?? balance?.rate ?? 0)) / 100)
      : 0;
  const income = actual
      .filter((e) => e.kind === "income")
      .reduce((n, e) => n + e.amount, 0),
    spent = actual
      .filter((e) => e.kind !== "income")
      .reduce((n, e) => n + e.amount, 0);
  const cash = (balance?.opening ?? 0) + income - spent,
    reserve = balance?.reserve ?? 0;
  const tax = Math.max(
    0,
    (balance?.openingTax ?? 0) +
      actual.reduce(
        (n, e) => n + taxFor(e) - (e.kind === "tax" ? e.amount : 0),
        0,
      ),
  );
  const pending = entries.filter(
    (e) => e.stage === "expected" && e.day <= spec.horizon,
  );
  const unknownTax = [...actual, ...(spec.includeExpected ? pending : [])].some(
    (e) =>
      e.kind === "income" &&
      e.taxable &&
      e.rate == null &&
      balance?.rate == null,
  );
  let money = cash - spec.cost,
    owed = tax,
    bills = 0,
    expected = 0;
  const rows = [{ day: now, free: money - reserve - owed }];
  const days = new Map<string, Entry[]>();
  for (const e of pending) {
    const d = e.day < now ? now : e.day;
    days.set(d, [...(days.get(d) || []), e]);
  }
  for (const [d, items] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    for (const e of items) {
      if (e.kind === "income") {
        expected += e.amount;
        if (spec.includeExpected) {
          money += e.amount;
          owed += taxFor(e);
        }
      } else {
        bills += e.amount;
        money -= e.amount;
        if (e.kind === "tax") owed = Math.max(0, owed - e.amount);
      }
    }
    rows.push({ day: d, free: money - reserve - owed });
  }
  const lowest = Math.min(...rows.map((p) => p.free)),
    after = rows.at(-1)!.free;
  return {
    known: !!balance && balance.asOf <= now && spec.horizon >= now,
    unknownTax,
    cash,
    income,
    spent,
    tax,
    reserve,
    bills,
    expected,
    available: lowest + spec.cost,
    after,
    lowest,
    firstShort: rows.find((p) => p.free < 0)?.day ?? null,
    rows,
  };
}
type ReminderTasks = Pick<
  ReturnType<typeof import("./commitments").commitmentStore>,
  "promoteReminder" | "finishReminder"
>;
export function lifeStore(db: DB, tasks?: ReminderTasks) {
  const finishReminder = (id: string) => {
    if (tasks) tasks.finishReminder(id);
    else db.prepare("UPDATE reminders SET done=1 WHERE id=?").run(id);
  };
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger (key TEXT PRIMARY KEY,title TEXT,kind TEXT,amount INTEGER,day TEXT,stage TEXT,taxable INTEGER,rate REAL,source TEXT);
    CREATE INDEX IF NOT EXISTS ledger_date ON ledger(day);
    CREATE TABLE IF NOT EXISTS bills (key TEXT PRIMARY KEY,title TEXT,amount INTEGER,firstDue TEXT,kind TEXT,monthly INTEGER,source TEXT);
    CREATE TABLE IF NOT EXISTS birthdays (person TEXT PRIMARY KEY,month INTEGER,day INTEGER,source TEXT);
    CREATE TABLE IF NOT EXISTS plans (key TEXT PRIMARY KEY,title TEXT,area TEXT,day TEXT,minutes INTEGER,promise INTEGER,source TEXT,done INTEGER DEFAULT 0,actual INTEGER,finished TEXT,boardColumn TEXT NOT NULL DEFAULT 'plan',important INTEGER);
    CREATE TABLE IF NOT EXISTS modes (day TEXT PRIMARY KEY,rest INTEGER);
    CREATE TABLE IF NOT EXISTS deferrals(key TEXT,fromDay TEXT,toDay TEXT,PRIMARY KEY(key,fromDay));
    CREATE TABLE IF NOT EXISTS plan_sources(plan TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(plan,source));
    CREATE TABLE IF NOT EXISTS plan_reminders(reminder TEXT PRIMARY KEY, plan TEXT NOT NULL, closedHere INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS plan_reminders_by_plan ON plan_reminders(plan);
    CREATE TABLE IF NOT EXISTS plan_closed_reminders (plan TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS weekly (area TEXT PRIMARY KEY,minutes INTEGER);
  `);
  db.transaction(() => {
    const columns = db.prepare("PRAGMA table_info(plans)").all() as {
      name: string;
    }[];
    if (!columns.some((column) => column.name === "boardColumn")) {
      db.exec(
        "ALTER TABLE plans ADD COLUMN boardColumn TEXT NOT NULL DEFAULT 'plan'",
      );
      db.exec("UPDATE plans SET actual=NULL WHERE done=0 AND actual=0");
    }
    if (!columns.some((column) => column.name === "important"))
      db.exec("ALTER TABLE plans ADD COLUMN important INTEGER");
    db.exec(
      "CREATE INDEX IF NOT EXISTS plans_by_completion ON plans(done,finished)",
    );
  })();
  if (
    !(db.prepare("PRAGMA table_info(plans)").all() as { name: string }[]).some(
      (c) => c.name === "scheduleOnly",
    )
  )
    db.transaction(() => {
      db.exec(
        "ALTER TABLE plans ADD COLUMN scheduleOnly INTEGER NOT NULL DEFAULT 0",
      );
      const old = db
        .prepare("SELECT key,title,day FROM plans WHERE area='work'")
        .all() as { key: string; title: string; day: string }[];
      for (const p of old)
        if (attendanceOnly(p.title, projectNamesOn(db, p.day))) {
          db.prepare("UPDATE plans SET scheduleOnly=1 WHERE key=?").run(p.key);
        }
    })();
  // Only retire the synthetic alarm for a reclassified plan. Calendar and shift records have separate lifecycles.
  db.prepare(`UPDATE reminders SET important=0,delivery='schedule' WHERE done=0 AND delivery IS NOT 'schedule'
      AND id IN (SELECT 'promise:'||key FROM plans WHERE scheduleOnly=1)`).run();
  const history = boardHistory(db);
  const planQuery = `SELECT p.key,p.title,p.area,p.day,p.minutes,p.promise,p.source,p.actual,p.done,p.finished,p.boardColumn,
    (SELECT json_group_array(source) FROM plan_sources l WHERE l.plan=p.key AND source!=p.source) evidence,
    (SELECT json_group_array(reminder) FROM plan_reminders l WHERE l.plan=p.key) reminderIds,
    COALESCE(p.important,r.important,0) important FROM (SELECT * FROM plans WHERE scheduleOnly=0) p
    LEFT JOIN reminders r ON p.promise=1 AND r.id='promise:'||p.key`;
  function plans(where: string, ...args: (string | number)[]) {
    const rows = db.prepare(planQuery + where).all(...args) as (Omit<
      z.infer<typeof planSchema>,
      "promise" | "important" | "reminderIds" | "evidence"
    > & {
      promise: number;
      important: number;
      reminderIds: string;
      evidence: string;
    })[];
    return rows.map((p) => ({
      ...p,
      evidence: JSON.parse(p.evidence) as string[],
      reminderIds: JSON.parse(p.reminderIds) as string[],
      promise: !!p.promise,
      important: !!p.important,
    }));
  }
  function archive(day = today()) {
    return plans(
      " WHERE p.done=1 AND p.finished IS NOT ? ORDER BY p.finished DESC,p.day DESC,p.key",
      day,
    );
  }
  function setImportant(key: string, important: boolean) {
    if (
      !db
        .prepare("UPDATE plans SET important=? WHERE key=?")
        .run(+important, key).changes
    )
      throw Error("Дело больше недоступно");
  }
  const prefs = () => meta<Balance | null>(db, "balance", null);
  const amounts = () =>
    (
      db
        .prepare(
          "SELECT * FROM ledger WHERE stage IN ('actual','expected') ORDER BY day DESC, rowid DESC",
        )
        .all() as (Omit<Entry, "taxable"> & { taxable: number })[]
    ).map((r) => ({ ...r, taxable: !!r.taxable }));
  const bills = () =>
    (
      db.prepare("SELECT * FROM bills ORDER BY firstDue").all() as (Omit<
        z.infer<typeof billInput>,
        "monthly"
      > & { monthly: number })[]
    ).map((r) => ({ ...r, monthly: !!r.monthly }));
  const people = () =>
    db.prepare("SELECT * FROM birthdays ORDER BY month,day").all() as z.infer<
      typeof birthdayInput
    >[];
  const isRest = (day: string) =>
    !!db.prepare("SELECT 1 FROM modes WHERE day=? AND rest=1").get(day);
  const insert = db.prepare(
    "INSERT OR IGNORE INTO ledger VALUES(@key,@title,@kind,@amount,@day,@stage,@taxable,@rate,@source)",
  );
  function enter(e: Entry) {
    if (e.stage === "actual" && e.day > today())
      throw Error("Для будущего поступления или платежа выбери «Ожидается»");
    insert.run({
      ...e,
      rate: e.taxable ? (e.rate ?? prefs()?.rate ?? null) : null,
      taxable: +e.taxable,
    });
  }
  function expand(horizon: string) {
    const begin = today();
    if (horizon > shift(begin, 730))
      throw Error("Горизонт планирования — до двух лет");
    for (const b of bills()) {
      const first = new Date(b.firstDue + "T12:00:00Z"),
        until = new Date(horizon + "T12:00:00Z");
      const span =
        (until.getUTCFullYear() - first.getUTCFullYear()) * 12 +
        until.getUTCMonth() -
        first.getUTCMonth();
      for (let i = 0; i <= span && (b.monthly || i === 0); i++) {
        const last = new Date(
          Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i + 1, 0, 12),
        );
        last.setUTCDate(Math.min(last.getUTCDate(), first.getUTCDate()));
        const d = last.toISOString().slice(0, 10);
        if (d > horizon) continue;
        const key = "bill:" + b.key + ":" + d;
        enter({
          key,
          title: b.title,
          amount: b.amount,
          kind: b.kind,
          day: d,
          stage: "expected",
          taxable: false,
          source: b.source,
        });
        // A bill keeps its own due date after settlement.
        if (
          d <= shift(begin, 45) &&
          db
            .prepare("SELECT 1 FROM ledger WHERE key=? AND stage='expected'")
            .get(key)
        ) {
          important(
            key,
            b.title + " · " + (b.amount / 100).toLocaleString("ru-RU") + " ₽",
            d,
            b.source,
            "Оплатить до " + d,
          );
        }
      }
    }
  }
  function important(
    id: string,
    title: string,
    d: string,
    source: string,
    detail: string,
  ) {
    const inserted = db
      .prepare(
        "INSERT OR IGNORE INTO reminders(id,title,detail,due,important,source) VALUES(?,?,?,?,1,?)",
      )
      .run(
        id,
        title,
        detail,
        new Date(d + "T09:00:00+03:00").toISOString(),
        source,
      );
    if (inserted.changes && id.startsWith("bill:")) tasks?.promoteReminder(id);
  }
  function maintain() {
    const now = today();
    expand(shift(now, 45));
    for (const b of people()) {
      const d = nextBirthday(b.month, b.day, now);
      if (d > shift(now, 45)) continue;
      important(
        "birthday:" + b.person + ":" + d,
        "День рождения · " + b.person,
        d,
        b.source,
        "Поздравление по твоему решению",
      );
      const prep = shift(d, -2);
      if (prep >= now)
        important(
          "birthday-prep:" + b.person + ":" + d,
          "Скоро день рождения · " + b.person,
          prep,
          b.source,
          "Дата · " + d,
        );
    }
    db.prepare(
      "UPDATE reminders SET done=1 WHERE (id LIKE 'birthday:%' OR id LIKE 'birthday-prep:%') AND due<?",
    ).run(now + "T00:00:00.000Z");
  }
  function rest(p: z.infer<typeof modeInput>) {
    db.prepare("INSERT OR REPLACE INTO modes VALUES(?,?)").run(p.day, +p.rest);
    if (p.rest) {
      let next = shift(p.day, 1);
      while (isRest(next)) next = shift(next, 1);
      const condition = p.day === today() ? "day<=?" : "day=?";
      db.prepare(
        "INSERT OR REPLACE INTO deferrals SELECT key,?,? FROM plans WHERE done=0 AND promise=0 AND " +
          condition,
      ).run(p.day, next, p.day);
      db.prepare(
        "UPDATE plans SET day=? WHERE done=0 AND promise=0 AND " + condition,
      ).run(next, p.day);
    } else {
      db.prepare(
        "UPDATE plans SET day=? WHERE done=0 AND EXISTS (SELECT 1 FROM deferrals d WHERE d.key=plans.key AND d.fromDay=? AND d.toDay=plans.day)",
      ).run(p.day, p.day);
      db.prepare("DELETE FROM deferrals WHERE fromDay=?").run(p.day);
    }
  }
  function statement(input: z.infer<typeof importInput>) {
    const { headers, entries } = decodeStatement(input);
    if (entries.some((e) => e.day > today()))
      throw Error("В выписке есть будущая операция");
    return db.transaction(() => {
      const exists = db.prepare("SELECT 1 FROM ledger WHERE key=?"),
        fresh = entries.filter((e) => !exists.get(e.key));
      if (input.apply) for (const e of fresh) enter(e);
      return {
        headers,
        count: entries.length,
        existing: entries.length - fresh.length,
        added: input.apply ? fresh.length : 0,
        preview: entries.slice(0, 8),
      };
    })();
  }
  const writes = {
    classify(p: z.infer<typeof classifyInput>) {
      const old = db
        .prepare("SELECT kind FROM ledger WHERE key=?")
        .get(p.key) as { kind: string } | undefined;
      if (!old || (old.kind === "income") !== (p.kind === "income"))
        throw Error("Направление денежного потока должно сохраниться");
      db.prepare("UPDATE ledger SET kind=?,taxable=?,rate=? WHERE key=?").run(
        p.kind,
        +(p.kind === "income" && p.taxable),
        p.rate,
        p.key,
      );
    },
    match(p: z.infer<typeof matchInput>) {
      const exp = db
        .prepare("SELECT * FROM ledger WHERE key=? AND stage='expected'")
        .get(p.expected) as Entry | undefined;
      const actual = db
        .prepare("SELECT * FROM ledger WHERE key=? AND stage='actual'")
        .get(p.actual) as Entry | undefined;
      if (
        !exp ||
        !actual ||
        exp.amount !== actual.amount ||
        (exp.kind === "income") !== (actual.kind === "income")
      )
        throw Error("Проверь сумму и направление операций");
      if (meta(db, "matched:" + p.actual, ""))
        throw Error("Фактическая операция уже связана");
      db.transaction(() => {
        setMeta(db, "matched:" + p.actual, p.expected);
        db.prepare("UPDATE ledger SET stage='matched' WHERE key=?").run(
          p.expected,
        );
        db.prepare("UPDATE ledger SET kind=? WHERE key=?").run(
          exp.kind,
          p.actual,
        );
        finishReminder(p.expected);
      })();
    },
    cashSettings(p: z.infer<typeof balanceInput>) {
      if (p.asOf > today())
        throw Error(
          "Укажи начальный остаток на прошедшую или сегодняшнюю дату",
        );
      setMeta(db, "balance", p);
    },
    entry: enter,
    bill(p: z.infer<typeof billInput>) {
      if (p.firstDue < shift(today(), -366))
        throw Error("Укажи ближайший неоплаченный срок");
      db.prepare(
        "INSERT OR IGNORE INTO bills VALUES(@key,@title,@amount,@firstDue,@kind,@monthly,@source)",
      ).run({ ...p, monthly: +p.monthly });
      maintain();
    },
    settle: db.transaction((p: { key: string; day: string }) => {
      if (p.day > today()) throw Error("Дата оплаты ещё не наступила");
      db.prepare(
        "UPDATE ledger SET stage='actual',day=? WHERE key=? AND stage='expected'",
      ).run(p.day, p.key);
      finishReminder(p.key);
    }),
    birthday(p: z.infer<typeof birthdayInput>) {
      const old = db
        .prepare("SELECT month,day FROM birthdays WHERE person=?")
        .get(p.person) as { month: number; day: number } | undefined;
      if (old && (old.day !== p.day || old.month !== p.month))
        db.prepare(
          "DELETE FROM reminders WHERE substr(id,1,length(?))=? OR substr(id,1,length(?))=?",
        ).run(
          ...[
            ...Array(2).fill("birthday:" + p.person + ":"),
            ...Array(2).fill("birthday-prep:" + p.person + ":"),
          ],
        );
      db.prepare(
        "INSERT OR REPLACE INTO birthdays VALUES(@person,@month,@day,@source)",
      ).run(p);
      maintain();
    },
    plan: db.transaction((p: z.infer<typeof planInput>) => {
      if (
        p.area === "work" &&
        attendanceOnly(p.title, projectNamesOn(db, p.day))
      )
        throw Error(
          "Участие в смене относится к календарю. Для карточки укажи отдельное действие владельца.",
        );
      let d = p.day;
      while (!p.promise && isRest(d)) d = shift(d, 1);
      const inserted = db
        .prepare(
          `INSERT INTO plans(key,title,area,day,minutes,promise,source,actual,important)
          VALUES(@key,@title,@area,@day,@minutes,@promise,@source,NULL,@important)
          ON CONFLICT(key) DO NOTHING`,
        )
        .run({
          ...p,
          day: d,
          minutes: p.minutes ?? null,
          promise: +p.promise,
          important: p.important === undefined ? null : +p.important,
        });
      if (inserted.changes && p.promise)
        important(
          "promise:" + p.key,
          p.title,
          d,
          p.source,
          "Ты обещал · " + p.source,
        );
    }),
    dayMode: db.transaction(rest),
    planDone(p: z.infer<typeof finishInput>, actor: BoardActor = "assistant") {
      transition(
        p.key,
        "done",
        actor,
        "completion",
        p.minutes,
        actor === "assistant" ? p.day : undefined,
      );
    },
    movePlan(p: z.infer<typeof movePlanInput>, actor: BoardActor = "owner") {
      transition(p.key, p.column, actor, "board");
    },
    weekly(p: z.infer<typeof goalsInput>) {
      db.prepare("INSERT OR REPLACE INTO weekly VALUES(?,?)").run(
        p.area,
        p.minutes,
      );
    },
  };
  const transition = db.transaction(
    (
      key: string,
      toColumn: z.infer<typeof movePlanInput>["column"],
      actor: BoardActor,
      via: BoardVia,
      minutes?: number | null,
      reportedDay?: string,
    ) => {
      const row = db
        .prepare("SELECT title,source,boardColumn,done FROM plans WHERE key=?")
        .get(key) as
        | Pick<
            z.infer<typeof planSchema>,
            "title" | "source" | "boardColumn" | "done"
          >
        | undefined;
      if (!row) throw Error("Дело больше недоступно");
      const fromColumn = row.done ? "done" : row.boardColumn;
      if (fromColumn === toColumn) return;
      const at = Date.now();
      if (toColumn === "done") {
        const day = today(at);
        if (reportedDay && reportedDay > day)
          throw Error("Дата выполнения ещё не наступила");
        db.prepare(
          "UPDATE plans SET done=1,actual=COALESCE(?,actual),finished=? WHERE key=?",
        ).run(minutes ?? null, reportedDay ?? day, key);
        db.prepare(
          "UPDATE plan_reminders SET closedHere=1 WHERE plan=? AND reminder IN (SELECT id FROM reminders WHERE done=0)",
        ).run(key);
        db.prepare(
          "UPDATE reminders SET done=1 WHERE id IN (SELECT reminder FROM plan_reminders WHERE plan=?)",
        ).run(key);
        db.prepare(
          "INSERT OR IGNORE INTO plan_closed_reminders SELECT ? FROM reminders WHERE id=? AND done=0",
        ).run(key, "promise:" + key);
        db.prepare("UPDATE reminders SET done=1 WHERE id=?").run(
          "promise:" + key,
        );
      } else {
        db.prepare(
          "UPDATE plans SET boardColumn=?,done=0,finished=NULL WHERE key=?",
        ).run(toColumn, key);
        if (row.done) {
          db.prepare(
            "UPDATE reminders SET done=0 WHERE due>? AND id IN (SELECT reminder FROM plan_reminders WHERE plan=? AND closedHere=1)",
          ).run(new Date(at).toISOString(), key);
          db.prepare("UPDATE plan_reminders SET closedHere=0 WHERE plan=?").run(
            key,
          );
          db.prepare(
            "UPDATE reminders SET done=0 WHERE id=? AND due>? AND EXISTS (SELECT 1 FROM plan_closed_reminders WHERE plan=?)",
          ).run("promise:" + key, new Date(at).toISOString(), key);
          db.prepare("DELETE FROM plan_closed_reminders WHERE plan=?").run(key);
        }
      }
      history.record({
        entity: "plan",
        entityId: key,
        title: row.title,
        source: row.source,
        fromColumn,
        toColumn,
        actor,
        via,
        at,
      });
    },
  );
  function snapshot() {
    const now = today(),
      weekStart = shift(
        now,
        -((new Date(now + "T12:00Z").getUTCDay() + 6) % 7),
      );
    return lifeSchema.parse({
      balance: prefs(),
      entries: amounts().slice(0, 300),
      bills: bills(),
      people: people(),
      plans: plans(
        " WHERE p.done=0 OR p.finished>=? ORDER BY p.done,p.day",
        weekStart,
      ),
      rest: isRest(now),
      goals: db.prepare("SELECT * FROM weekly").all(),
      today: now,
      weekStart,
    });
  }
  function forecast(spec: z.infer<typeof scenarioInput>) {
    if (spec.horizon < today()) throw Error("Горизонт уже прошёл");
    expand(spec.horizon);
    return project(prefs(), amounts(), spec);
  }
  return {
    writes,
    snapshot,
    archive,
    activePlans: () =>
      plans(" WHERE p.done=0 ORDER BY important DESC,p.day,p.key LIMIT 70"),
    attachReminder(key: string, id: string) {
      db.prepare(
        "INSERT OR IGNORE INTO plan_reminders(plan,reminder) VALUES(?,?)",
      ).run(key, id);
    },
    setImportant,
    maintain,
    forecast,
    statement,
  };
}
export type LifeStore = ReturnType<typeof lifeStore>;
