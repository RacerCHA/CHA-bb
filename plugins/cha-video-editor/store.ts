import { AsyncLocalStorage } from "node:async_hooks";
/** Identifies commits made by a native tool without changing its shared editing handler. */
export const agentEditContext = new AsyncLocalStorage<boolean>();
function editActor(name:string) {
  return agentEditContext.getStore() && !name.startsWith("CHA-ve") ? "CHA-ve · "+name : name;
}
import { editCatalog } from "./pool-model.ts";
import { catalogStorage } from "./pool-storage.ts";
import { lutStorage } from "./lut-storage.ts";
import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  endFrame,
  type Timeline,
  type Project,
  type Job,
  type Media,
  type Summary,
} from "./model.ts";
import { applyOperations, newTimeline } from "./timeline.ts";
type Database = ReturnType<BbPluginApi["storage"]["database"]>;
type Row = {
  id: string;
  revision: number;
  cursor: number;
  head: number;
  thread: string | null;
  updated: string;
  lastEdit: string;
  data: string;
};
export const migrations = `
 CREATE TABLE projects(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,cursor INTEGER NOT NULL,head INTEGER NOT NULL,thread TEXT,updated TEXT NOT NULL,lastEdit TEXT NOT NULL,archived INTEGER DEFAULT 0);
 CREATE TABLE versions(project TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(project,seq));
 CREATE TABLE media(id TEXT PRIMARY KEY, data TEXT NOT NULL);
 CREATE TABLE pool(project TEXT NOT NULL,media TEXT NOT NULL,PRIMARY KEY(project,media));
 CREATE TABLE jobs(id TEXT PRIMARY KEY,project TEXT NOT NULL,revision INTEGER NOT NULL,format TEXT NOT NULL,status TEXT NOT NULL,progress REAL NOT NULL,error TEXT,snapshot TEXT);
 CREATE INDEX job_project ON jobs(project);
`
  .split(";")
  .map((s) => s.trim())
  .filter(Boolean);
export class Conflict extends Error {
  constructor() {
    super(
      "Проект изменился. Таймлайн обновлён. Повторите правку на новой версии.",
    );
  }
}
export function projectStore(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS dismissed_exports(job TEXT PRIMARY KEY,project TEXT NOT NULL)");
  const catalog = catalogStorage(db);
  const persistence = lutStorage(db);
  const readRow = (id: string) => {
    const row = db
      .prepare(
        "SELECT p.*,v.data FROM projects p JOIN versions v ON v.project=p.id AND v.seq=p.cursor WHERE p.id=?",
      )
      .get(id) as Row | undefined;
    if (!row) throw Error("Проект не найден");
    return row;
  };
  function statusFields(row: Omit<Row, "data">) {
    return {
      id: row.id,
      revision: row.revision,
      thread: row.thread,
      canUndo: row.cursor > 0,
      canRedo: row.cursor < row.head,
      lastEdit: row.lastEdit,
      jobs: db
        .prepare(
          "SELECT id,revision,format,status,progress,error FROM jobs WHERE project=? AND id NOT IN (SELECT job FROM dismissed_exports) ORDER BY rowid DESC LIMIT 100",
        )
        .all(row.id) as Job[],
    };
  }
  function status(id: string) {
    const row = db
      .prepare(
        "SELECT id,revision,thread,cursor,head,lastEdit FROM projects WHERE id=?",
      )
      .get(id) as Omit<Row, "data"> | undefined;
    if (!row) throw Error("Проект не найден");
    return statusFields(row);
  }
  function get(id: string): Project {
    const row = readRow(id);
    const assets = db
      .prepare(
        "SELECT m.data FROM pool p JOIN media m ON p.media=m.id WHERE p.project=? ORDER BY p.rowid",
      )
      .all(id) as { data: string }[];
    const timeline = persistence.decodeTimeline(row.data);
    let agentChanges: Project["agentChanges"];
    if (row.lastEdit.startsWith("CHA-ve") && row.cursor > 0) {
      const previous = db.prepare("SELECT data FROM versions WHERE project=? AND seq=?")
        .get(id, row.cursor - 1) as { data: string } | undefined;
      if (previous) {
        const old = new Map(persistence.decodeTimeline(previous.data).clips.map(c => [c.id, c]));
        agentChanges = timeline.clips.flatMap(clip => {
          const before = old.get(clip.id);
          if (!before) return [{ id: clip.id, fields: ["added"] }];
          const fields = (Object.keys({...before,...clip}) as (keyof typeof clip)[])
            .filter(k => JSON.stringify(before[k]) !== JSON.stringify(clip[k]));
          return fields.length ? [{id:clip.id, fields}] : [];
        });
      }
    }
    return {
      ...statusFields(row),
      agentChanges,
      catalog: catalog.read(id,row.cursor),
      timeline,
      media: assets.map((r) => JSON.parse(r.data)),
    };
  }
  function list(archived = false): Summary[] {
    const rows = db
      .prepare(
        "SELECT p.*,v.data FROM projects p JOIN versions v ON v.project=p.id AND v.seq=p.cursor WHERE archived=? ORDER BY updated DESC",
      )
      .all(archived ? 1 : 0) as Row[];
    return rows.map((r) => {
      const t: Timeline = JSON.parse(r.data);
      return {
        id: r.id,
        name: t.sequences?.projectName ?? t.name,
        width: t.width,
        height: t.height,
        fps: t.fps,
        revision: r.revision,
        updated: r.updated,
        frames: endFrame(t),
      };
    });
  }
  function create(input: unknown, copy?: string) {
    return db.transaction(() => {
      let t: Timeline;
      if (copy) {
        t = get(copy).timeline;
        if(t.sequences)t.sequences.projectName = t.sequences.projectName.slice(0,151) + " · Копия";
        else t.name = t.name.slice(0, 151) + " · Копия";
      } else t = newTimeline(input);
      const id = randomUUID();
      db.prepare(
        "INSERT INTO projects(id,revision,cursor,head,updated,lastEdit) VALUES(?,1,0,0,?,?)",
      ).run(
        id,
        new Date().toISOString(),
        copy ? "Копия проекта" : "Создание проекта",
      );
      db.prepare("INSERT INTO versions VALUES(?,0,?)").run(
        id,
        persistence.encodeTimeline(t),
      );
      if (copy) catalog.copy(copy,id,readRow(copy).cursor);
      if (copy)
        db.prepare(
          "INSERT INTO pool SELECT ?,media FROM pool WHERE project=?",
        ).run(id, copy);
      return get(id);
    })();
  }
  function edit(
    id: string,
    revision: number,
    actor: string,
    input: unknown,
    history?: "undo" | "redo",
  ) {
    return db.transaction(() => {
      const row = readRow(id);
      if (row.revision !== revision) throw new Conflict();
      let cursor = row.cursor,
        head = row.head;
      if (history) {
        cursor += history === "undo" ? -1 : 1;
        if (cursor < 0 || cursor > head) throw Error("История закончилась");
      } else {
        const t = applyOperations(
          persistence.decodeTimeline(row.data),
          get(id).media,
          input,
        );
        catalog.prune(id,cursor);
        db.prepare("DELETE FROM versions WHERE project=? AND seq>?").run(
          id,
          cursor,
        );
        head = ++cursor;
        db.prepare("INSERT INTO versions VALUES(?,?,?)").run(
          id,
          cursor,
          persistence.encodeTimeline(t),
        );
      }
      db.prepare(
        "UPDATE projects SET cursor=?,head=?,revision=revision+1,updated=?,lastEdit=? WHERE id=?",
      ).run(cursor, head, new Date().toISOString(), editActor(actor), id);
      return get(id);
    })();
  }
  function saveTimeline(id:string,revision:number,t:Timeline,actor:string,poolState?:import("./pool-model.ts").PoolCatalog) {
    return db.transaction(()=>{
      const row=readRow(id);
      if(row.revision!==revision)throw new Conflict();
      const next=row.cursor+1;
      catalog.prune(id,row.cursor);
      db.prepare("DELETE FROM versions WHERE project=? AND seq>?").run(id,row.cursor);
      db.prepare("INSERT INTO versions VALUES(?,?,?)").run(id,next,persistence.encodeTimeline(t));
      if(poolState)catalog.write(id,next,poolState);
      db.prepare("UPDATE projects SET cursor=?,head=?,revision=revision+1,updated=?,lastEdit=? WHERE id=?").run(next,next,new Date().toISOString(),editActor(actor),id);
      return get(id);
    })();
  }
  function editPool(id:string, revision:number, operations:unknown) {
    return db.transaction(()=>{
      const row=readRow(id);
      if(row.revision!==revision)throw new Conflict();
      const result=editCatalog(get(id),operations), next=row.cursor+1;
      catalog.prune(id,row.cursor);
      db.prepare("DELETE FROM versions WHERE project=? AND seq>?").run(id,row.cursor);
      db.prepare("INSERT INTO versions VALUES(?,?,?)").run(id,next,row.data);
      catalog.write(id,next,result);
      db.prepare("UPDATE projects SET cursor=?,head=?,revision=revision+1,updated=?,lastEdit=? WHERE id=?").run(next,next,new Date().toISOString(),editActor("Медиатека"),id);
      return get(id);
    })();
  }
  function addMedia(id: string, m: Media) {
    return db.transaction(() => {
      readRow(id);
      db.prepare("INSERT INTO media VALUES(?,?)").run(m.id, JSON.stringify(m));
      db.prepare("INSERT INTO pool VALUES(?,?)").run(id, m.id);
      db.prepare(
        "UPDATE projects SET updated=?,revision=revision+1,lastEdit=? WHERE id=?",
      ).run(new Date().toISOString(), "Импорт · " + m.name, id);
      return m;
    })();
  }
  function variants(root: string) {
    return db
      .prepare(
        "SELECT v.id,json_extract(s.data,'$.name') AS title FROM variants v JOIN projects p ON p.id=v.id JOIN versions s ON s.project=p.id AND s.seq=p.cursor WHERE v.root=? AND p.archived=0 ORDER BY v.rowid DESC LIMIT 48",
      )
      .all(root) as { id: string; title: string }[];
  }
  function variant(
    root: string,
    source: string,
    revision: number,
    title: string,
    dimensions?: { width: number; height: number },
  ) {
    return db.transaction(() => {
      const project = get(source);
      if (project.revision !== revision) throw new Conflict();
      const copy = create(null, source);
      const v = edit(copy.id, copy.revision, "CHA-ve · Новая версия", [
        { op: "settings", patch: { name: title, ...dimensions } },
      ]);
      db.prepare("INSERT INTO variants(root,id,title) VALUES(?,?,?)").run(
        root,
        v.id,
        title,
      );
      return v;
    })();
  }
  function belongs(root: string, id: string) {
    return (
      root === id ||
      !!db.prepare("SELECT 1 FROM variants WHERE root=? AND id=?").get(root, id)
    );
  }
  return {
    encodeSnapshot: persistence.encodeSnapshot,
    decodeSnapshot: persistence.decodeSnapshot,
    get,
    status,
    create,
    list,
    edit,
    addMedia,
    editPool,
    saveTimeline,
    links: catalog.links,
    setLink: catalog.link,
    variant,
    variants,
    belongs,
    archive(id: string, value: boolean,revision?:number) {
      db.transaction(()=>{const row=readRow(id);if(revision!==undefined&&row.revision!==revision)throw new Conflict();
        db.prepare("UPDATE projects SET archived=?,updated=?,revision=revision+1 WHERE id=? AND archived<>?").run(Number(value),new Date().toISOString(),id,Number(value));})();

    },
    bindThread(id: string, thread: string) {
      db.prepare("UPDATE projects SET thread=? WHERE id=?").run(thread, id);
    },
  };
}
