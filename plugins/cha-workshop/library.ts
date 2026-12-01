import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { engine } from "./engine";
import { stages, type Stage, type LibraryRef } from "./types";

export const libraryMigrations = [
  "CREATE TABLE ref_library(id TEXT PRIMARY KEY, number INTEGER, name TEXT NOT NULL, title TEXT NOT NULL, digest TEXT UNIQUE NOT NULL, bytes INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE ref_links(project TEXT NOT NULL, ref TEXT NOT NULL, stages TEXT NOT NULL, PRIMARY KEY(project,ref))",
  "ALTER TABLE notes ADD COLUMN approved TEXT",
];
type Row = {
  id: string;
  number: number | null;
  name: string;
  title: string;
  bytes: number;
  removed: number;
};
export const refMimes: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};
export function defaults(name: string, number: number | null): Stage[] {
  if (/\.pdf$/i.test(name)) return ["layout", "cad", "review"];
  return number === 11 ? ["concept", "print"] : ["concept"];
}
function encodeStages(values: unknown) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    !values.every((s) => typeof s === "string" && Object.hasOwn(stages, s))
  )
    throw Error("Выберите этап применения");
  return JSON.stringify([...new Set(values)]);
}
type Db = ReturnType<BbPluginApi["storage"]["database"]>;
export function referenceLibrary(db: Db) {
  let seeded: Promise<void> | undefined;
  async function seed() {
    const { pluginRoot } = await engine();
    const manifest = JSON.parse(
      await fs.readFile(
        path.join(
          pluginRoot,
          "skills/cha-3d-engineering/assets/design/original-manifest.json",
        ),
        "utf8",
      ),
    );
    const insert = db.prepare(
      "INSERT OR IGNORE INTO ref_library(id,number,name,title,digest,bytes) VALUES(?,?,?,?,?,?)",
    );
    db.transaction(() => {
      for (const item of manifest.images)
        insert.run(
          "cha-" + item.number_in_user_message,
          item.number_in_user_message,
          item.filename,
          item.description,
          item.sha256,
          item.bytes,
        );
    })();
  }
  function ready() {
    return (seeded ??= seed().catch((e) => {
      seeded = undefined;
      throw e;
    }));
  }
  function row(key: string) {
    const r = db
      .prepare("SELECT * FROM ref_library WHERE id=? AND removed=0")
      .get(key) as Row | undefined;
    if (!r) throw Error("Референс удалён или отсутствует");
    return r;
  }
  async function location(key: string) {
    await ready();
    const r = row(key),
      { dataRoot, pluginRoot } = await engine();
    return {
      ...r,
      path:
        r.number === null
          ? path.join(dataRoot, "workshop-references", r.name)
          : path.join(
              pluginRoot,
              "skills/cha-3d-engineering/assets/design",
              r.name,
            ),
    };
  }
  const query = db.prepare(
    `SELECT l.*,s.stages,(SELECT COUNT(*) FROM ref_links u WHERE u.ref=l.id) AS uses FROM ref_library l LEFT JOIN ref_links s ON s.ref=l.id AND s.project=? WHERE l.removed=0 ORDER BY l.number IS NULL DESC, CASE WHEN l.number IS NULL THEN -l.rowid ELSE l.number END`,
  );
  async function list(project = ""): Promise<LibraryRef[]> {
    await ready();
    return (
      query.all(project) as (Row & { stages: string | null; uses: number })[]
    ).map((r) => ({
      libraryId: r.id,
      number: r.number,
      name: r.name,
      title: r.title,
      role: "reference",
      bytes: r.bytes,
      defaults: defaults(r.name, r.number),
      stages: JSON.parse(r.stages || "[]"),
      uses: r.uses,
    }));
  }
  const link = db.prepare(
    "INSERT INTO ref_links(project,ref,stages) VALUES(?,?,?) ON CONFLICT(project,ref) DO UPDATE SET stages=excluded.stages",
  );
  async function select(project: string, key: string, values: unknown) {
    await (await engine()).store.getProject(project);
    await ready();
    row(key);
    if (Array.isArray(values) && !values.length)
      db.prepare("DELETE FROM ref_links WHERE project=? AND ref=?").run(
        project,
        key,
      );
    else link.run(project, key, encodeStages(values));
  }
  async function add(title: string, bytes: Buffer, project?: string) {
    if (typeof title !== "string" || !title.trim() || title.length > 240)
      throw Error("Нужно имя файла до 240 символов");
    title = path.basename(title);
    const ext = path.extname(title).toLowerCase(),
      mime = refMimes[ext];
    if (!mime || !bytes.length || bytes.length > 64 * 1024 * 1024)
      throw Error("Выберите PNG, JPG, WebP или PDF до 64 МБ");
    const valid =
      mime === "image/png"
        ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
        : mime === "image/jpeg"
          ? bytes[0] === 255 && bytes[1] === 216
          : mime === "image/webp"
            ? bytes.toString("ascii", 0, 4) === "RIFF" &&
              bytes.toString("ascii", 8, 12) === "WEBP"
            : bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"));
    if (!valid) throw Error("Содержимое файла не соответствует расширению");
    const { store, dataRoot } = await engine();
    if (project) await store.getProject(project);
    await ready();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const find = () =>
      db.prepare("SELECT * FROM ref_library WHERE digest=?").get(digest) as
        | Row
        | undefined;
    function attach(r: Row) {
      if (r.removed)
        db.prepare("UPDATE ref_library SET removed=0 WHERE id=?").run(r.id);
      if (project)
        db.prepare("INSERT OR IGNORE INTO ref_links VALUES(?,?,?)").run(
          project,
          r.id,
          JSON.stringify(defaults(r.name, r.number)),
        );
      return r.id;
    }
    const existing = find();
    if (existing) return db.transaction(() => attach(existing))();
    const id = randomUUID(),
      name = id + ext,
      dir = path.join(dataRoot, "workshop-references"),
      file = path.join(dir, name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, bytes, { flag: "wx" });
    let used = false;
    try {
      const key = db.transaction(() => {
        const other = find();
        if (other) return attach(other);
        db.prepare(
          "INSERT INTO ref_library(id,number,name,title,digest,bytes) VALUES(?,NULL,?,?,?,?)",
        ).run(id, name, title, digest, bytes.length);
        return attach(row(id));
      })();
      used = key === id;
      return key;
    } finally {
      if (!used) await fs.rm(file, { force: true });
    }
  }
  async function remove(key: string) {
    const { dataRoot } = await engine();
    await ready();
    const r = row(key);
    db.transaction(() => {
      db.prepare("DELETE FROM ref_links WHERE ref=?").run(key);
      if (r.number === null)
        db.prepare("DELETE FROM ref_library WHERE id=?").run(key);
      else db.prepare("UPDATE ref_library SET removed=1 WHERE id=?").run(key);
    })();
    if (r.number === null)
      await fs.rm(path.join(dataRoot, "workshop-references", r.name), {
        force: true,
      });
  }
  return { list, location, add, select, remove };
}
