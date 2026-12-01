import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  workAction,
  defaultView,
  type CacheEntry,
  type SavedShot,
  type ViewSettings,
} from "./workbench-model.ts";
import { endFrame, type Project, type Timeline } from "./model.ts";
import { atSequence, sequenceId, sequenceMap } from "./sequences.ts";
import { evaluateTransitions } from "./transitions.ts";
import { Conflict, type projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import { message } from "./media-service.ts";
import { attachSequence } from "./conform.ts";
import {
  writeArchive,
  readArchive,
  restoreArchive,
} from "./project-archive.ts";
import { renderDelivery } from "./delivery-render.ts";
import { deliverySpec } from "./delivery.ts";
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export const workMigration = [
  "CREATE TABLE view_settings(project TEXT PRIMARY KEY,data TEXT NOT NULL)",
  "CREATE TABLE range_cache(id TEXT PRIMARY KEY,project TEXT NOT NULL,sequence TEXT NOT NULL,first INTEGER NOT NULL,last INTEGER NOT NULL,key TEXT NOT NULL,state TEXT NOT NULL,error TEXT,revision INTEGER NOT NULL)",
  "CREATE INDEX range_cache_project ON range_cache(project)",
  "CREATE TABLE edit_snapshot(id TEXT PRIMARY KEY,project TEXT NOT NULL,sequence TEXT NOT NULL,name TEXT NOT NULL,revision INTEGER NOT NULL,created TEXT NOT NULL,data TEXT NOT NULL)",
  "CREATE TABLE project_archive(id TEXT PRIMARY KEY,project TEXT NOT NULL,name TEXT NOT NULL,revision INTEGER NOT NULL,bytes INTEGER NOT NULL,created TEXT NOT NULL)",
  "CREATE TABLE proxy_version(project TEXT NOT NULL,media TEXT NOT NULL,stamp TEXT NOT NULL,PRIMARY KEY(project,media))",
  "CREATE TABLE conform_report(id TEXT PRIMARY KEY,project TEXT NOT NULL,data TEXT NOT NULL)",
].join(";");
export function rangeKey(p: Project, first: number, last: number) {
  const t = evaluateTransitions(p).timeline,
    {
      clips,
      sequences,
      markers,
      scopeDisplay,
      scopeReference,
      speechEdits,
      name,
      ...base
    } = t;
  const content = clips.filter(
    (c) => c.start < last && c.start + c.duration > first,
  );
  // A nested sequence or time map can read outside its parent's frame interval.
  // Include nested source programs in their entirety. Metadata-only library edits do not change samples.
  const virtual = content.some((c) => c.sequence || c.retime);
  return createHash("sha256")
    .update(
      JSON.stringify([
        base,
        content,
        virtual ? sequences?.others : null,
        first,
        last,
      ]),
    )
    .digest("hex");
}
type Store = ReturnType<typeof projectStore>;
type Media = ReturnType<typeof mediaService>;
type CacheRow = CacheEntry & { project: string };
export function snapshotDiff(a: Timeline, b: Timeline) {
  const result: {
    group: string;
    id: string;
    change: string;
    fields?: string[];
  }[] = [];
  const compare = (group: string, x: { id: string }[], y: { id: string }[]) => {
    const l = new Map(x.map((v) => [v.id, v])),
      r = new Map(y.map((v) => [v.id, v]));
    for (const id of new Set([...l.keys(), ...r.keys()])) {
      const before = l.get(id),
        after = r.get(id);
      if (!before || !after) {
        result.push({ group, id, change: before ? "removed" : "added" });
        continue;
      }
      const v = before as Record<string, unknown>,
        w = after as Record<string, unknown>;
      const fields = [
        ...new Set([...Object.keys(v), ...Object.keys(w)]),
      ].filter((k) => JSON.stringify(v[k]) !== JSON.stringify(w[k]));
      if (fields.length) result.push({ group, id, change: "modified", fields });
    }
    if (
      x.map((v) => v.id).join("/") !== y.map((v) => v.id).join("/") &&
      x.length === y.length &&
      x.every((v) => r.has(v.id))
    )
      result.push({ group, id: "order", change: "reordered" });
  };
  compare("clips", a.clips, b.clips);
  compare("tracks", a.tracks, b.tracks);
  compare("markers", a.markers, b.markers);
  compare("transitions", a.transitions ?? [], b.transitions ?? []);
  compare("luts", a.luts ?? [], b.luts ?? []);
  const omit = new Set([
    "clips",
    "tracks",
    "markers",
    "transitions",
    "luts",
    "sequences",
  ]);
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (
      !omit.has(key) &&
      JSON.stringify(Reflect.get(a, key)) !==
        JSON.stringify(Reflect.get(b, key))
    )
      result.push({ group: "settings", id: key, change: "modified" });
  return result;
}
export function workbenchService(
  bb: BbPluginApi,
  db: DB,
  store: Store,
  media: Media,
  changed: (id: string) => void,
) {
  const library = path.join(path.dirname(db.name), "library", "workbench");
  const file = (project: string, id: string, ext: "mp4" | "chave") =>
    path.join(library, z.uuid().parse(project), z.uuid().parse(id) + "." + ext);
  const view = (project: string): ViewSettings => {
    const r = db
      .prepare("SELECT data FROM view_settings WHERE project=?")
      .get(project) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : defaultView;
  };
  const cacheRows = (project: string) =>
    db
      .prepare(
        "SELECT * FROM range_cache WHERE project=? ORDER BY rowid DESC LIMIT 256",
      )
      .all(project) as CacheRow[];
  const currentCache = (p: Project) => {
    const rows = cacheRows(p.id),
      sequence = sequenceId(p.timeline);
    return rows.map((r) => {
      if (
        (r.state === "ready" ||
          r.state === "queued" ||
          r.state === "rendering") &&
        r.sequence === sequence &&
        r.key !== rangeKey(p, r.first, r.last)
      )
        return { ...r, state: "stale" as const };
      return r;
    });
  };
  const readShot = (p: string, id: string) => {
    const row = db
      .prepare("SELECT * FROM edit_snapshot WHERE id=? AND project=?")
      .get(id, p) as (SavedShot & { data: string }) | undefined;
    if (!row) throw Error("Снимок не найден");
    return { ...row, snapshot: store.decodeSnapshot(row.data) };
  };
  const archives = (p: string) =>
    db
      .prepare(
        "SELECT id,name,revision,bytes,created FROM project_archive WHERE project=? ORDER BY rowid DESC",
      )
      .all(p);
  const snapshots = (p: string) =>
    db
      .prepare(
        "SELECT id,name,sequence,revision,created FROM edit_snapshot WHERE project=? ORDER BY rowid DESC",
      )
      .all(p);
  const jobs = new Map<string, AbortController>();
  const again = (id: string, revision: number) => {
    if (store.status(id).revision !== revision) throw new Conflict();
  };
  const touch = (id: string, label: string) =>
    db
      .prepare(
        "UPDATE projects SET revision=revision+1,lastEdit=?,updated=? WHERE id=?",
      )
      .run(label, new Date().toISOString(), id);
  function display(p: Project): Pick<Project, "media" | "playbackCache"> {
    const v = view(p.id),
      stamps = new Map(
        (
          db
            .prepare("SELECT media,stamp FROM proxy_version WHERE project=?")
            .all(p.id) as { media: string; stamp: string }[]
        ).map((r) => [r.media, r.stamp]),
      );
    return {
      media: p.media.map((m) => ({
        ...m,
        playbackProfile:
          v.mode === "original"
            ? "original"
            : v.quality === "standard"
              ? undefined
              : v.quality,
        proxyVersion: stamps.get(m.id),
      })),
      playbackCache: v.cache
        ? currentCache(p).filter(
            (c) => c.state === "ready" && c.sequence === sequenceId(p.timeline),
          )
        : [],
    };
  }
  async function one(signal: AbortSignal) {
    const row = db
      .prepare(
        "SELECT * FROM range_cache WHERE state='queued' ORDER BY rowid LIMIT 1",
      )
      .get() as CacheRow | undefined;
    if (!row) return false;
    const ctl = new AbortController(),
      joined = AbortSignal.any([signal, ctl.signal]);
    jobs.set(row.id, ctl);
    const out = file(row.project, row.id, "mp4"),
      temp = out + ".tmp.mp4";
    try {
      const p = store.get(row.project);
      p.timeline = atSequence(p.timeline, row.sequence);
      if (rangeKey(p, row.first, row.last) !== row.key) {
        db.prepare("UPDATE range_cache SET state='stale' WHERE id=?").run(
          row.id,
        );
        return true;
      }
      db.prepare("UPDATE range_cache SET state='rendering' WHERE id=?").run(
        row.id,
      );
      changed(p.id);
      await fs.mkdir(path.dirname(out), { recursive: true });
      const spec = deliverySpec.parse({
        preset: "web",
        range: { type: "inout", first: row.first, last: row.last },
      });
      await renderDelivery(
        p,
        spec,
        await media.sources(p, joined),
        temp,
        joined,
        () => {},
      );
      const latest = store.get(row.project);
      latest.timeline = atSequence(latest.timeline, row.sequence);
      if (rangeKey(latest, row.first, row.last) !== row.key) {
        db.prepare("UPDATE range_cache SET state='stale' WHERE id=?").run(
          row.id,
        );
        return true;
      }
      joined.throwIfAborted();
      await fs.rename(temp, out);
      db.prepare("UPDATE range_cache SET state='ready' WHERE id=?").run(row.id);
    } catch (e) {
      if (!signal.aborted)
        db.prepare(
          "UPDATE range_cache SET state='failed',error=? WHERE id=?",
        ).run(message(e), row.id);
    } finally {
      jobs.delete(row.id);
      await fs.rm(temp, { force: true });
      changed(row.project);
    }
    return true;
  }
  bb.background.service("workbench-cache", {
    async start(signal) {
      db.prepare(
        "UPDATE range_cache SET state='queued' WHERE state='rendering'",
      ).run();
      while (!signal.aborted) {
        if (!(await one(signal)))
          await delay(600, undefined, { signal }).catch(() => {});
      }
    },
  });
  async function locate(project: string, id: string, kind: string) {
    if (kind === "cache") {
      const p = store.get(project),
        row = currentCache(p).find(
          (r) =>
            r.id === id &&
            r.sequence === sequenceId(p.timeline) &&
            r.state === "ready",
        );
      if (!row) throw Error("Кэш устарел или ещё не готов");
      return { file: file(project, id, "mp4"), mime: "video/mp4" };
    }
    const record = db
      .prepare("SELECT name FROM project_archive WHERE project=? AND id=?")
      .get(project, id) as { name: string } | undefined;
    if (!record) throw Error("Архив не найден");
    return {
      file: file(project, id, "chave"),
      mime: "application/octet-stream",
      download: record.name + ".chave",
    };
  }
  async function importBackup(
    project: string,
    revision: number,
    source: string,
    name: string,
    signal: AbortSignal,
  ) {
    again(project, revision);
    const result = await restoreArchive(
      source,
      name,
      db,
      store,
      media,
      signal,
      () => again(project, revision),
    );
    changed(result.id);
    return result;
  }
  async function run(project: string, input: unknown, signal: AbortSignal) {
    const a = workAction.parse(input),
      p = store.get(project);
    if ("revision" in a) again(project, a.revision);
    if (a.action === "list")
      return {
        revision: p.revision,
        view: view(project),
        cache: currentCache(p),
        snapshots: snapshots(project),
        archives: archives(project),
        reports: db
          .prepare(
            "SELECT id FROM conform_report WHERE project=? ORDER BY rowid DESC LIMIT 50",
          )
          .all(project),
      };
    if (a.action === "compare") {
      const saved = readShot(project, a.id),
        other = a.against ? readShot(project, a.against) : null;
      const right =
        other?.snapshot.timeline ?? atSequence(p.timeline, saved.sequence);
      return {
        snapshot: a.id,
        against: a.against ?? "current",
        changes: snapshotDiff(saved.snapshot.timeline, right),
      };
    }
    if (a.action === "verifyArchive" || a.action === "restoreArchive") {
      const source = (await locate(project, a.id, "archive")).file;
      if (a.action === "restoreArchive")
        return importBackup(project, a.revision, source, a.name, signal);
      const r = await readArchive(source, signal);
      return {
        verified: true,
        files: r.files,
        payloadBytes: r.payloadBytes,
        sha256Manifest: r.sha256Manifest,
        sourceProject: r.doc.sourceProject,
      };
    }
    if (a.action === "archive") {
      const id = randomUUID(),
        dest = file(project, id, "chave");
      await fs.mkdir(path.dirname(dest), { recursive: true });
      try {
        const result = await writeArchive(
          p,
          await media.sources(p, signal),
          media,
          store.links(project),
          dest,
          a,
          signal,
        );
        again(project, a.revision);
        db.prepare("INSERT INTO project_archive VALUES(?,?,?,?,?,?)").run(
          id,
          project,
          a.name,
          p.revision,
          result.bytes,
          new Date().toISOString(),
        );
        changed(project);
        return { id, revision: p.revision, ...result };
      } catch (e) {
        await fs.rm(dest, { force: true });
        throw e;
      }
    }
    if (a.action === "regenerate") {
      await media.regenerate(project, a.media, a.quality, signal);
      again(project, a.revision);
      db.prepare(
        "INSERT INTO proxy_version VALUES(?,?,?) ON CONFLICT(project,media) DO UPDATE SET stamp=excluded.stamp",
      ).run(project, a.media, randomUUID());
      touch(project, "Обновление прокси");
      changed(project);
      return { revision: p.revision + 1, media: a.media, quality: a.quality };
    }
    if (a.action === "restoreSnapshot") {
      const saved = readShot(project, a.id),
        seq = randomUUID(),
        destination = sequenceMap(p.timeline),
        source = sequenceMap(saved.snapshot.timeline),
        mapping = new Map<string, string>();
      function cloneBranch(id: string, fresh: string) {
        mapping.set(id, fresh);
        const branch = structuredClone(source[id]);
        delete branch.sequences;
        for (const clip of branch.clips)
          if (clip.sequence) {
            const old = clip.sequence,
              copy = mapping.get(old) ?? randomUUID();
            if (!mapping.has(old)) destination[copy] = cloneBranch(old, copy);
            clip.sequence = copy;
          }
        return branch;
      }
      const branch = cloneBranch(saved.sequence, seq);
      branch.name = a.name;
      const next = store.saveTimeline(
        project,
        p.revision,
        {
          ...branch,
          sequences: {
            active: seq,
            projectName: p.timeline.sequences?.projectName ?? p.timeline.name,
            others: destination,
          },
        },
        "Копия снимка · " + a.name,
      );
      changed(project);
      return { sequence: seq, revision: next.revision };
    }
    if (a.action === "snapshot") {
      const id = randomUUID(),
        created = new Date().toISOString();
      db.prepare("INSERT INTO edit_snapshot VALUES(?,?,?,?,?,?,?)").run(
        id,
        project,
        sequenceId(p.timeline),
        a.name,
        p.revision,
        created,
        store.encodeSnapshot({ ...p, jobs: [] }),
      );
      changed(project);
      return { id, revision: p.revision, name: a.name, created };
    }
    if (a.action === "cache") {
      if (a.last <= a.first || a.last > endFrame(p.timeline))
        throw Error("Диапазон кэша выходит за пределы программы");
      const key = rangeKey(p, a.first, a.last),
        old = cacheRows(project).find(
          (r) =>
            r.key === key && ["queued", "rendering", "ready"].includes(r.state),
        );
      if (old) return old;
      const id = randomUUID();
      db.prepare(
        "INSERT INTO range_cache VALUES(?,?,?,?,?,?,'queued',NULL,?)",
      ).run(
        id,
        project,
        sequenceId(p.timeline),
        a.first,
        a.last,
        key,
        p.revision,
      );
      changed(project);
      return { id, state: "queued", key };
    }
    if (a.action === "clearCache") {
      const owned = cacheRows(project).some((r) => r.id === a.id);
      if (!owned) throw Error("Кэш не найден");
      jobs.get(a.id)?.abort();
      db.prepare("DELETE FROM range_cache WHERE id=? AND project=?").run(
        a.id,
        project,
      );
      await fs.rm(file(project, a.id, "mp4"), { force: true });
      changed(project);
      return { id: a.id };
    }
    db.transaction(() => {
      again(project, a.revision);
      db.prepare(
        "INSERT INTO view_settings VALUES(?,?) ON CONFLICT(project) DO UPDATE SET data=excluded.data",
      ).run(project, JSON.stringify(a.view));
      touch(project, "Настройки предпросмотра");
    })();
    changed(project);
    return { revision: p.revision + 1, view: a.view };
  }
  function readyCache(id: string) {
    if (
      !view(id).cache ||
      !db
        .prepare(
          "SELECT 1 FROM range_cache WHERE project=? AND state='ready' LIMIT 1",
        )
        .get(id)
    )
      return [];
    const p = store.get(id);
    return currentCache(p).filter(
      (c) => c.state === "ready" && c.sequence === sequenceId(p.timeline),
    );
  }
  return { run, locate, importBackup, display, currentCache, readyCache, view };
}
