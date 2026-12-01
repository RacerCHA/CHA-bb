import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { Conflict, type projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import {
  browse,
  fingerprint,
  inspectLink,
  localRoots,
  pickFootageFolder,
  matchTree,
  type Link,
  type LinkView,
  type Match,
} from "./pool-files.ts";
import {
  poolEdit,
  poolFilter,
  poolRows,
  emptyCatalog,
  subclipRange,
} from "./pool-model.ts";
import { formatTimecode } from "./timebase.ts";

const revision = z.number().int().positive(),
  item = z.string().min(1).max(100);
const pathArg = {
  root: z.string().min(1).max(200),
  path: z.string().max(4096),
};
export const poolAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("list"),
    filter: poolFilter.optional(),
    bin: item.optional(),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  }),
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({
    action: z.literal("edit"),
    revision,
    ops: z.array(poolEdit).min(1).max(256),
  }),
  z.strictObject({
    action: z.literal("place"),
    revision,
    subclip: item,
    track: item,
    start: z.number().int().nonnegative(),
    clipId: item.optional(),
  }),
  z.strictObject({ action: z.literal("roots") }),
  z.strictObject({action:z.literal("chooseFolder"),revision}),
  z.strictObject({ action: z.literal("browse"), ...pathArg }),
  z.strictObject({ action: z.literal("link"), revision, ...pathArg }),
  z.strictObject({
    action: z.literal("previewRelink"),
    revision,
    ...pathArg,
    media: z.array(item).min(1).max(1000),
  }),
  z.strictObject({
    action: z.literal("applyRelink"),
    revision,
    preview: z.uuid(),
    choices: z
      .array(z.strictObject({ media: item, path: z.string().max(4096) }))
      .min(1)
      .max(1000),
  }),
]);
export type PoolAction = z.infer<typeof poolAction>;
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
type Store = ReturnType<typeof projectStore>;
type MediaService = ReturnType<typeof mediaService>;
type Preview = {
  project: string;
  revision: number;
  root: string;
  rows: Match[];
  expires: number;
};
export function poolService(
  bb: BbPluginApi,
  db: DB,
  store: Store,
  media: MediaService,
  changed: (id: string) => void,
) {
  const previews = new Map<string, Preview>();
  // Seed fingerprints on previously imported files when first inspected; a legacy original
  // already missing at upgrade has no trustworthy byte identity to compare against.
  const pending = new Map<string, Promise<Link | undefined>>();
  async function identities(p: ReturnType<Store["get"]>, signal?: AbortSignal) {
    const links = store.links(p.id);
    for (const m of p.media)
      if (!links[m.id]) {
        const file = media.original(m.id);
        const key = p.id + "/" + m.id;
        let task = pending.get(key);
        if (!task) {
          task = (async () => {
            try {
              await fs.access(file);
            } catch {
              return;
            }
            const l = await fingerprint(
              await fs.realpath(path.dirname(file)),
              "original",
              signal,
              m.name,
            );
            db.transaction(() => {
              if (!store.links(p.id)[m.id]) store.setLink(p.id, m.id, l);
            })();
            return store.links(p.id)[m.id];
          })().finally(() => pending.delete(key));
          pending.set(key, task);
        }
        const l = await task;
        if (l) links[m.id] = l;
      }
    return links;
  }
  async function run(
    id: string,
    input: unknown,
    signal?: AbortSignal,
    agentThread?: string,
  ) {
    const a = poolAction.parse(input),
      p = store.get(id);
    if ("revision" in a && a.revision !== p.revision) throw new Conflict();
    if (a.action === "edit") {
      const next = store.editPool(id, a.revision, a.ops);
      changed(id);
      return { revision: next.revision, catalog: next.catalog };
    }
    if (a.action === "place") {
      const s = p.catalog?.subclips.find((v) => v.id === a.subclip);
      if (!s) throw Error("Субклип не найден");
      const r = subclipRange(s, p.timeline.fps),
        clipId = a.clipId ?? randomUUID();
      const next = store.edit(id, a.revision, "Медиатека · " + s.name, [
        {
          op: "add",
          clip: {
            id: clipId,
            track: a.track,
            start: a.start,
            media: s.media,
            source: r.first,
            duration: r.last - r.first,
          },
        },
      ]);
      changed(id);
      return { revision: next.revision, clipId, media: s.media, subclip: s.id };
    }
    if (a.action === "status" || a.action === "list") {
      const links = await identities(p, signal),
        status: Record<string, LinkView & { mode: string }> = {},
        offline: Record<string, string> = {};
      for (const m of p.media) {
        const l = links[m.id];
        status[m.id] = l
          ? {
              ...(await inspectLink(l, signal)),
              mode: l.managed ? "managed" : "linked",
            }
          : { path: m.name, hash: "", status: "missing", mode: "managed" };
        if (status[m.id].status !== "online")
          offline[m.id] = status[m.id].status;
      }
      if (a.action === "status")
        return { revision: p.revision, status, offline };
      const c = p.catalog ?? emptyCatalog(),
        bin = a.bin && c.bins.find((b) => b.id === a.bin);
      if (a.bin && !bin) throw Error("Корзина не найдена");
      const rows = poolRows(
        p,
        { ...(bin ? (bin.filter ?? { bin: bin.id }) : {}), ...a.filter },
        offline,
      );
      return {
        revision: p.revision,
        bins: c.bins,
        total: rows.length,
        rows: rows
          .slice(a.offset ?? 0, (a.offset ?? 0) + (a.limit ?? 100))
          .map((r) => ({
            id: r.id,
            name: r.name,
            media: r.m.id,
            kind: r.sub ? "subclip" : r.m.kind,
            metadata: { ...c.items[r.m.id], ...c.items[r.id] },
            source: {
              ...status[r.m.id],
              timebase: r.m.sourceTimebase,
              nativeFrames: r.m.nativeFrames,
              variableRate: r.m.variableRate,
              audioSampleRate: r.m.audioSampleRate,
              audioSamples: r.m.audioSamples,
            },
            ...(r.sub && {
              subclip: {
                ...r.sub,
                inTC: formatTimecode(r.sub.first, r.sub),
                outTCExclusive: formatTimecode(r.sub.last, r.sub),
              },
            }),
          })),
      };
    }
    if (a.action === "applyRelink") {
      const preview = previews.get(a.preview);
      if (
        !preview ||
        preview.project !== id ||
        preview.revision !== p.revision ||
        preview.expires < Date.now()
      )
        throw Error("Предпросмотр устарел. Повторите подбор");
      const links = store.links(id),
        updates = new Map<string, Link>();
      for (const choice of a.choices) {
        const row = preview.rows.find((r) => r.id === choice.media);
        if (!row?.matches.includes(choice.path) || updates.has(row.id))
          throw Error(
            "Укажите одно проверенное соответствие для каждого исходника",
          );
        const value = await fingerprint(preview.root, choice.path, signal);
        if (value.hash !== links[row.id]?.hash)
          throw Error("Файл изменился после предпросмотра");
        updates.set(row.id, value);
      }
      db.transaction(() => {
        if (store.status(id).revision !== a.revision) throw new Conflict();
        for (const [m, l] of updates) store.setLink(id, m, l);
        db.prepare(
          "UPDATE projects SET revision=revision+1,lastEdit='Перепривязка оригиналов',updated=? WHERE id=?",
        ).run(new Date().toISOString(), id);
      })();
      previews.delete(a.preview);
      changed(id);
      return { revision: a.revision + 1, relinked: [...updates.keys()] };
    }
    if(a.action==="chooseFolder"){
      if(agentThread)throw Error("Новую папку выбирает монтажёр в системном окне редактора");
      const folder=await pickFootageFolder(signal),token=randomUUID();
      return db.transaction(()=>{
        if(store.status(id).revision!==a.revision)throw new Conflict();
        const old=db.prepare("SELECT id FROM footage_roots WHERE project=? AND path=?").get(id,folder) as {id:string}|undefined;
        if(!old)db.prepare("INSERT INTO footage_roots VALUES(?,?,?)").run(id,token,folder);
        return {id:old?.id??token,name:path.basename(folder)};
      })();
    }
    const grants=db.prepare("SELECT id,path FROM footage_roots WHERE project=?").all(id) as {id:string;path:string}[];
    const roots=[...await localRoots(bb,agentThread??p.thread),...grants.map(r=>({...r,name:path.basename(r.path)}))];
    if (a.action === "roots")
      return { roots: roots.map(({ id, name }) => ({ id, name })) };
    const root = roots.find((r) => r.id === a.root);
    if (!root) throw Error("Рабочая папка BB недоступна на этом компьютере");
    if (a.action === "browse")
      return { entries: await browse(root.path, a.path) };
    if (a.action === "link")
      return media.importLinked(id, a.revision, root.path, a.path, signal);
    const links = await identities(p, signal),
      selected: Record<string, Link> = {};
    for (const id of a.media) {
      if (!p.media.some((m) => m.id === id) || !links[id])
        throw Error("У исходника нет сохранённого отпечатка: " + id);
      selected[id] = links[id];
    }
    const rows = await matchTree(root.path, a.path, selected, signal);
    if (store.status(id).revision !== p.revision) throw new Conflict();
    const token = randomUUID();
    for (const [k, v] of previews)
      if (v.expires < Date.now()) previews.delete(k);
    if (previews.size >= 200) previews.delete(previews.keys().next().value!);
    previews.set(token, {
      project: id,
      revision: p.revision,
      root: root.path,
      rows,
      expires: Date.now() + 30 * 60_000,
    });
    return { revision: p.revision, preview: token, rows };
  }
  return { run };
}
