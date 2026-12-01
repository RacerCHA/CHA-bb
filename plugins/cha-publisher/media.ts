import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { copyFile, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type Database from "better-sqlite3";
import { z } from "zod";
import type { Asset, Render } from "./model.ts";
const exec = promisify(execFile);
export const extensions: Record<string, string> = {
  "video/mp4": "mp4",
  "image/jpeg": "jpg",
  "image/png": "png",
};
export class Library {
  dir: string;
  editor: string;
  db: Database.Database;
  constructor(db: Database.Database) {
    this.db = db;
    this.dir = join(dirname(db.name), "assets");
    this.editor = join(dirname(dirname(db.name)), "cha-video-editor");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    db.exec(
      "CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, data TEXT NOT NULL);CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, name TEXT, bytes INTEGER, created INTEGER);",
    );
  }
  all(): Asset[] {
    return this.db
      .prepare("SELECT data FROM assets ORDER BY rowid DESC")
      .pluck()
      .all()
      .map((v) => JSON.parse(String(v)));
  }
  asset(id: string): Asset {
    const s = this.db
      .prepare("SELECT data FROM assets WHERE id=?")
      .pluck()
      .get(id);
    if (!s) throw Error("Не найден материал " + id);
    return JSON.parse(String(s));
  }
  path(a: Asset) {
    return join(this.dir, z.uuid().parse(a.id) + "." + extensions[a.mime]);
  }
  async renders(job?: string): Promise<Render[]> {
    if (!existsSync(join(this.editor, "data.db"))) return [];
    const where = job ? " AND j.id='" + z.uuid().parse(job) + "'" : "";
    const { stdout } = await exec(
      "sqlite3",
      [
        "-readonly",
        "-json",
        join(this.editor, "data.db"),
        "SELECT j.id,j.project,j.revision,coalesce(json_extract(j.snapshot,'$.timeline.name'),'Deliver') AS name FROM jobs j WHERE j.status='done' AND j.format='mp4' AND NOT EXISTS(SELECT 1 FROM dismissed_exports d WHERE d.job=j.id)" +
          where +
          " ORDER BY j.rowid DESC LIMIT 200",
      ],
      { maxBuffer: 512000 },
    );
    return JSON.parse(stdout || "[]");
  }
  async importRender(job: string) {
    const found = this.all().find((a) => a.job === job);
    if (found) return found;
    const [r] = await this.renders(job);
    if (!r) throw Error("В Deliver нет готового MP4 с этим ID");
    const temp = join(this.dir, randomUUID() + ".part");
    try {
      await copyFile(
        join(this.editor, "library", "exports", r.id + ".mp4"),
        temp,
      );
      return await this.finish(temp, r.name + ".mp4", {
        job: r.id,
        project: r.project,
        revision: r.revision,
      });
    } finally {
      await rm(temp, { force: true });
    }
  }
  async finish(file: string, name: string, source: Partial<Asset> = {}) {
    const { size: bytes } = await stat(file),
      header = Buffer.alloc(12),
      f = await open(file, "r");
    try {
      await f.read(header, 0, 12, 0);
    } finally {
      await f.close();
    }
    let mime = "";
    if (header.toString("ascii", 4, 8) === "ftyp") mime = "video/mp4";
    if (header.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")))
      mime = "image/jpeg";
    if (header.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
      mime = "image/png";
    if (!mime) throw Error("Поддерживаются MP4, JPEG и PNG");
    const binary =
      ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"].find(
        existsSync,
      ) || "ffprobe";
    const { stdout } = await exec(
      binary,
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,codec_name,avg_frame_rate:format=duration",
        "-of",
        "json",
        file,
      ],
      { timeout: 30000 },
    );
    const probe = JSON.parse(stdout),
      v = probe.streams?.[0];
    if (!v?.width || !v?.height) throw Error("Файл не декодируется");
    const hash = createHash("sha256");
    for await (const b of createReadStream(file)) hash.update(b);
    const a: Asset = {
      id: randomUUID(),
      name: basename(name).slice(0, 200),
      mime,
      width: v.width,
      height: v.height,
      bytes,
      seconds: Number(probe.format?.duration) || 0,
      hash: hash.digest("hex"),
      codec: v.codec_name,
      fps:
        Number(v.avg_frame_rate?.split("/")[0]) /
          Number(v.avg_frame_rate?.split("/")[1]) || undefined,
      ...source,
    };
    const existing = this.db
      .prepare(
        "SELECT data FROM assets WHERE json_extract(data,'$.hash')=? AND json_extract(data,'$.name')=? AND coalesce(json_extract(data,'$.job'),'')=? AND coalesce(json_extract(data,'$.sourceAsset'),'')=?",
      )
      .pluck()
      .get(a.hash, a.name, a.job || "", a.sourceAsset || "");
    if (existing) {
      await rm(file, { force: true });
      return JSON.parse(String(existing)) as Asset;
    }
    await rename(file, this.path(a));
    this.db
      .prepare("INSERT INTO assets VALUES(?,?)")
      .run(a.id, JSON.stringify(a));
    return a;
  }
  async uploadStart(name: string, bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 256e9)
      throw Error("Недопустимый размер файла");
    for (const id of this.db
      .prepare("SELECT id FROM uploads WHERE created<?")
      .pluck()
      .all(Date.now() - 86400000)) {
      await rm(join(this.dir, String(id) + ".part"), { force: true });
      this.db.prepare("DELETE FROM uploads WHERE id=?").run(id);
    }
    const id = randomUUID();
    await (await open(join(this.dir, id + ".part"), "wx", 0o600)).close();
    this.db
      .prepare("INSERT INTO uploads VALUES(?,?,?,?)")
      .run(id, name, bytes, Date.now());
    return id;
  }
  busy = new Set<string>();
  async chunk(id: string, offset: number, data: string) {
    z.uuid().parse(id);
    if (this.busy.has(id)) throw Error("Предыдущая часть ещё обрабатывается");
    this.busy.add(id);
    try {
      const row = this.db
        .prepare("SELECT * FROM uploads WHERE id=?")
        .get(id) as { name: string; bytes: number } | undefined;
      if (!row) throw Error("Загрузка отсутствует");
      const bytes = Buffer.from(data, "base64");
      const file = join(this.dir, id + ".part");
      const f = await open(file, "r+");
      let size;
      try {
        size = (await f.stat()).size;
        if (
          offset !== size ||
          !bytes.length ||
          bytes.length > 1024 * 1024 ||
          size + bytes.length > row.bytes
        )
          throw Error("Неверное смещение или размер части");
        let written = 0;
        while (written < bytes.length)
          written += (
            await f.write(
              bytes,
              written,
              bytes.length - written,
              offset + written,
            )
          ).bytesWritten;
      } finally {
        await f.close();
      }
      if (size + bytes.length < row.bytes)
        return { offset: size + bytes.length };
      const asset = await this.finish(file, row.name);
      this.db.prepare("DELETE FROM uploads WHERE id=?").run(id);
      return { asset };
    } finally {
      this.busy.delete(id);
    }
  }
}
