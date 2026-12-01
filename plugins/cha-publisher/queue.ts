import { randomUUID, createHash } from "node:crypto";
import type Database from "better-sqlite3";
import {
  instant,
  validateSlot,
  prepareSchema,
  type Delivery,
  type Plan,
  type Release,
} from "./model.ts";
import type { Library } from "./media.ts";
import {
  deliver,
  message,
  ProviderError,
  type HandlerContext,
  type Outcome,
} from "./providers.ts";
type MakeContext = (
  s: Delivery,
  signal: AbortSignal,
  arm: HandlerContext["arm"],
) => Promise<HandlerContext>;
type Runner = typeof deliver;
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export class Queue {
  db: Database.Database;
  library: Library;
  context: MakeContext;
  run: Runner;
  constructor(
    db: Database.Database,
    library: Library,
    context: MakeContext,
    run: Runner = deliver,
  ) {
    this.db = db;
    this.library = library;
    this.context = context;
    this.run = run;
    db.exec(`CREATE TABLE IF NOT EXISTS releases(id TEXT PRIMARY KEY,title TEXT NOT NULL,revision INTEGER NOT NULL,mode TEXT NOT NULL,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS kits(release TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,release TEXT NOT NULL,key TEXT NOT NULL,signature TEXT NOT NULL,status TEXT NOT NULL,due INTEGER NOT NULL,lease TEXT,expires INTEGER NOT NULL DEFAULT 0,data TEXT NOT NULL,UNIQUE(release,key));
      CREATE INDEX IF NOT EXISTS due_work ON deliveries(status,due,expires);
      CREATE UNIQUE INDEX IF NOT EXISTS unique_dispatch ON deliveries(signature) WHERE status NOT IN ('cancelled','prepared','manual','blocked','failed');`);
  }
  read(id: string): Delivery {
    const row = this.db
      .prepare("SELECT data FROM deliveries WHERE id=?")
      .pluck()
      .get(id);
    if (!row) throw Error("Задание отсутствует");
    return JSON.parse(String(row));
  }
  slots(release: string): Delivery[] {
    return this.db
      .prepare("SELECT data FROM deliveries WHERE release=? ORDER BY rowid")
      .pluck()
      .all(release)
      .map((v) => JSON.parse(String(v)));
  }
  release(id: string): Release {
    const v = this.db
      .prepare("SELECT id,title,revision,mode FROM releases WHERE id=?")
      .get(id) as Omit<Release, "slots"> | undefined;
    if (!v) throw Error("Выпуск отсутствует");
    return { ...v, ...this.kit(id), slots: this.slots(id) };
  }
  kit(id: string): Pick<Release, "description" | "materials"> {
    const data = this.db
      .prepare("SELECT data FROM kits WHERE release=?")
      .pluck()
      .get(id);
    return data ? JSON.parse(String(data)) : { description: "", materials: [] };
  }
  list() {
    return this.db
      .prepare("SELECT id FROM releases ORDER BY rowid DESC")
      .pluck()
      .all()
      .map((id) => this.release(String(id)));
  }
  signature(s: Delivery) {
    return digest([
      s.mode,
      s.format === "web_reel" ? "reel" : s.format,
      s.date,
      s.title,
      s.text,
      s.asset && this.library.asset(s.asset).hash,
      s.cover && this.library.asset(s.cover).hash,
    ]);
  }
  save(s: Delivery) {
    const due =
      s.status === "scheduled" ? Date.parse(s.date) : (s.nextCheck ?? 0);
    this.db
      .prepare(
        "INSERT INTO deliveries(id,release,key,signature,status,due,data) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET signature=excluded.signature,status=excluded.status,due=excluded.due,data=excluded.data",
      )
      .run(
        s.id,
        s.release,
        s.key,
        this.signature(s),
        s.status,
        due,
        JSON.stringify(s),
      );
  }
  prepare(input: Plan) {
    const p = prepareSchema.parse(input);
    return this.db.transaction(() => {
      const old = this.db
        .prepare("SELECT revision,digest FROM releases WHERE id=?")
        .get(p.release) as { revision: number; digest: string } | undefined;
      const previous = this.kit(p.release);
      const kit = {
        description: p.description ?? previous.description,
        materials: p.materials ?? previous.materials,
      };
      if (!p.slots.length && !kit.description.trim() && !kit.materials.length)
        throw Error("Добавьте материал, описание или задание");
      for (const m of kit.materials) this.library.asset(m.asset);
      const hash = digest([
        p.mode,
        p.title,
        p.slots,
        ...(kit.description || kit.materials.length ? [kit] : []),
      ]);
      if (old && this.release(p.release).mode !== p.mode)
        throw Error("Режим выпуска закреплён при создании");
      if (old?.digest === hash) return this.release(p.release);
      const current = old?.revision ?? 0;
      if (current !== p.expectedRevision)
        throw Error("Версия комплекта изменилась. Прочитайте выпуск.");
      const previousSlots = this.slots(p.release);
      const editable = (s: Delivery) =>
        ["prepared", "blocked", "manual"].includes(s.status);
      const locked = previousSlots.filter((s) => !editable(s));
      for (const s of locked) {
        const candidate = p.slots.find((v) => v.key === s.key);
        if (
          candidate &&
          Object.entries(candidate).some(
            ([key, value]) => s[key as keyof Delivery] !== value,
          )
        )
          throw Error(
            "Принятое задание " +
              s.key +
              " можно перенести или отменить отдельно.",
          );
      }
      const slots = p.slots
        .filter((v) => !locked.some((s) => s.key === v.key))
        .map((v) => {
          validateSlot(
            v,
            v.asset ? this.library.asset(v.asset) : undefined,
            v.cover ? this.library.asset(v.cover) : undefined,
          );
          return {
            ...v,
            date: instant(v.time, v.zone),
            id: previousSlots.find((s) => s.key === v.key)?.id ?? randomUUID(),
            release: p.release,
            mode: p.mode,
            status: v.format === "boosty" ? "manual" : "prepared",
          } satisfies Delivery;
        });
      if (
        new Set(slots.map((v) => v.key)).size !== slots.length ||
        new Set(slots.map((v) => this.signature(v))).size !== slots.length
      )
        throw Error("В плане повторяется задание");
      this.db
        .prepare(
          "DELETE FROM deliveries WHERE release=? AND status IN ('prepared','blocked','manual')",
        )
        .run(p.release);
      this.db
        .prepare("INSERT OR REPLACE INTO releases VALUES(?,?,?,?,?)")
        .run(p.release, p.title, current + 1, p.mode, hash);
      this.db
        .prepare("INSERT OR REPLACE INTO kits VALUES(?,?)")
        .run(p.release, JSON.stringify(kit));
      slots.forEach((s) => this.save(s));
      return this.release(p.release);
    })();
  }
  submit(id: string, revision: number, keys?: string[]) {
    return this.db.transaction(() => {
      const r = this.release(id);
      if (r.revision !== revision) throw Error("Изменилась версия выпуска");
      if (!r.slots.length)
        throw Error("Сначала назначьте материалы, площадку и время.");
      if (keys?.some((k) => !r.slots.some((s) => s.key === k)))
        throw Error("Нет такого варианта выпуска");
      for (const s of r.slots) {
        if (keys && !keys.includes(s.key)) continue;
        if (!["prepared", "blocked"].includes(s.status)) continue;
        delete s.error;
        delete s.nextCheck;
        try {
          if (Date.parse(s.date) <= Date.now())
            throw Error("Время уже прошло. Перенесите задание.");
          s.status = "checking";
          this.save(s);
        } catch (e) {
          s.status = "blocked";
          s.error = message(e).includes("UNIQUE")
            ? "Такое задание уже поставлено в очередь."
            : message(e);
          this.save(s);
        }
      }
      return this.release(id);
    })();
  }
  change(
    id: string,
    action: "move" | "cancel" | "reconcile" | "retry",
    time?: string,
    zone?: string,
  ) {
    return this.db.transaction(() => {
      const s = this.read(id);
      if (action === "reconcile") {
        if (s.status !== "uncertain" && s.status !== "unverified") return s;
        if (!s.phase || s.phase === "one-shot")
          throw Error(
            "Площадка не вернула ID. Автоповтор отключён. Проверьте историю в кабинете канала.",
          );
        s.status = "processing";
        s.nextCheck = 0;
      } else if (action === "retry") {
        if (!time) throw Error("Укажите время повтора");
        const date = instant(time, zone || s.zone);
        if (
          s.date === date &&
          [
            "checking",
            "scheduled",
            "writing",
            "processing",
            "published",
          ].includes(s.status)
        )
          return s;
        if (!["blocked", "failed"].includes(s.status) || s.remoteId)
          throw Error("Повтор доступен после подтверждённого отказа до выхода");
        if (Date.parse(date) <= Date.now())
          throw Error("Выберите будущее время");
        s.time = time;
        s.date = date;
        s.zone = zone || s.zone;
        s.status = "checking";
        delete s.phase;
        delete s.checkpoint;
        delete s.error;
        delete s.nextCheck;
        this.db
          .prepare(
            "UPDATE releases SET revision=revision+1,digest=? WHERE id=?",
          )
          .run("", s.release);
      } else {
        if (
          !["prepared", "blocked", "scheduled", "checking", "manual"].includes(
            s.status,
          )
        ) {
          if (action === "cancel" && s.status === "cancelled") return s;
          throw Error(
            "Изменить можно ожидающее задание. Текущий статус · " + s.status,
          );
        }
        if (action === "cancel") s.status = "cancelled";
        else {
          if (!time) throw Error("Нужно новое время");
          s.date = instant(time, zone || s.zone);
          if (Date.parse(s.date) <= Date.now())
            throw Error("Выберите будущее время");
          s.time = time;
          s.zone = zone || s.zone;
          if (s.status === "blocked") {
            s.status = "checking";
            delete s.error;
          }
        }
        this.db
          .prepare(
            "UPDATE releases SET revision=revision+1,digest=? WHERE id=?",
          )
          .run("", s.release);
      }
      // Invalidate in-flight read-only checks. A worker must still own its lease before a send.
      this.db
        .prepare("UPDATE deliveries SET lease=NULL,expires=0 WHERE id=?")
        .run(id);
      this.save(s);
      return s;
    })();
  }
  async tick(signal: AbortSignal) {
    const ticket = randomUUID(),
      now = Date.now();
    const s = this.db.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT id FROM deliveries WHERE status IN ('checking','scheduled','processing','writing') AND due<=? AND expires<=? ORDER BY due,rowid LIMIT 1",
        )
        .get(now, now) as { id: string } | undefined;
      if (!row) return null;
      this.db
        .prepare("UPDATE deliveries SET lease=?,expires=? WHERE id=?")
        .run(ticket, now + 30000, row.id);
      const s = this.read(row.id);
      if (s.status === "scheduled") {
        s.status = "writing";
        this.save(s);
      }
      return s;
    })();
    if (!s) return false;
    const owns = () =>
      this.db
        .prepare("SELECT lease FROM deliveries WHERE id=?")
        .pluck()
        .get(s.id) === ticket;
    const active = () => {
      if (signal.aborted || !owns()) throw Error("Операция остановлена");
    };
    const arm: HandlerContext["arm"] = (phase, data = {}) => {
      active();
      s.phase = phase;
      s.checkpoint = data;
      this.save(s);
    };
    const timer = setInterval(
      () =>
        this.db
          .prepare("UPDATE deliveries SET expires=? WHERE id=? AND lease=?")
          .run(Date.now() + 30000, s.id, ticket),
      8000,
    );
    try {
      if (s.phase === "one-shot") {
        s.status = "uncertain";
        s.error = "Ответ на отправку потерян. Сверьте историю канала.";
      } else if (s.mode === "rehearsal") {
        // No platform transports or credential reads are instantiated in rehearsal mode.
        s.status = s.status === "checking" ? "scheduled" : "rehearsed";
      } else {
        const checking = s.status === "checking";
        const c = await this.context(s, signal, arm);
        active();
        const result = await this.run(c, checking);
        active();
        if (checking) {
          s.status = "scheduled";
          delete s.error;
        } else this.result(s, result);
      }
    } catch (e) {
      if (!signal.aborted && owns()) {
        s.error = message(e);
        if (!s.phase) s.status = "blocked";
        else if (
          e instanceof ProviderError &&
          e.rejected &&
          ["one-shot", "ig-transfer"].includes(s.phase)
        )
          s.status = "failed";
        else if (s.phase === "one-shot" || s.phase === "ig-publish")
          s.status = "uncertain";
        else {
          s.status = "processing";
          s.nextCheck = Date.now() + 60000;
        }
      }
    } finally {
      clearInterval(timer);
      this.db.transaction(() => {
        if (!owns()) return;
        if (!signal.aborted) this.save(s);
        this.db
          .prepare(
            "UPDATE deliveries SET lease=NULL,expires=0 WHERE id=? AND lease=?",
          )
          .run(s.id, ticket);
      })();
    }
    return true;
  }
  private result(s: Delivery, r: Outcome) {
    Object.assign(s, r);
    s.error = r.error;
    s.nextCheck = r.status === "processing" ? Date.now() + 10000 : undefined;
  }
}
export function visible<T extends Delivery>(s: T) {
  const { checkpoint, ...row } = s;
  return row;
}
export function showRelease(r: Release) {
  return {
    ...r,
    panelPath:
      "/plugins/cha-publisher/calendar/kit/" + encodeURIComponent(r.id),
    slots: r.slots.map(visible),
  };
}
