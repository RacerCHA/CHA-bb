import {creativeStateSchema} from './creative-library-model.ts';
import {productionState} from "./production-model.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { type projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import type { Project, Media, Timeline } from "./model.ts";
import { proxyColorVersion } from "./color-sdr.ts";
import { atSequence,checkSequences, sequenceMap } from "./sequences.ts";
import { createSchema, validateSavedTimeline } from "./timeline.ts";
import { editCatalog, emptyCatalog, type PoolEdit } from "./pool-model.ts";
import { fingerprint } from "./pool-files.ts";
import { timebaseSchema } from "./timebase-schema.ts";
import type { Timebase } from "./timebase.ts";
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
const magic = Buffer.from("CHAvePack01\n"),
  digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const sha = z.string().regex(/^[0-9a-f]{64}$/),
  uuid = z.uuid(),
  size = z
    .number()
    .int()
    .nonnegative()
    .max(1024 ** 4);
const slot = z.enum([
  "original",
  "preview.mp4",
  "preview.png",
  "preview.webm",
  "thumb.jpg",
]);
const entry = z.strictObject({ media: uuid, slot, size, sha });
const manifest = z.strictObject({
  version: z.literal(1),
  created: z.string(),
  sourceProject: uuid,
  revision: z.number().int(),
  name: z.string().max(160),
  timeline: z.record(z.string(), z.unknown()),
  catalog: z.unknown().optional(),
  media: z
    .array(
      z
        .object({
          id: uuid,
          name: z.string().min(1).max(255),
          kind: z.enum(["audio", "video", "image"]),
          seconds: z.number().finite().nonnegative(),
          width: z.number().int().nonnegative().max(65536),
          height: z.number().int().nonnegative().max(65536),
          hasAudio: z.boolean(),
        })
        .passthrough(),
    )
    .max(10000),
  identities: z.record(uuid, z.strictObject({ sha, size })),
  files: z.array(entry).max(30000),
});
type Manifest = z.infer<typeof manifest>;
type Part = z.infer<typeof entry>;
const maxManifest = 64 * 1024 * 1024;
async function pipeBytes(
  input: fs.FileHandle,
  start: number,
  bytes: number,
  signal: AbortSignal,
  dest?: fs.FileHandle,
) {
  const hash = createHash("sha256"),
    buffer = Buffer.allocUnsafe(Math.max(1, Math.min(bytes, 1024 * 1024)));
  for (let pos = 0; pos < bytes; ) {
    signal.throwIfAborted();
    const { bytesRead } = await input.read(
      buffer,
      0,
      Math.min(buffer.length, bytes - pos),
      start + pos,
    );
    if (!bytesRead) throw Error("Архив или исходник оборван");
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    if (dest) {
      let n = 0;
      while (n < bytesRead) {
        const r = await dest.write(chunk, n, bytesRead - n);
        if (!r.bytesWritten) throw Error("Запись остановлена");
        n += r.bytesWritten;
      }
    }
    pos += bytesRead;
  }
  return hash.digest("hex");
}
async function hashFile(file: string, signal: AbortSignal) {
  const h = await fs.open(file, "r");
  try {
    const size = (await h.stat()).size;
    return { size, sha: await pipeBytes(h, 0, size, signal) };
  } finally {
    await h.close();
  }
}
export async function writeArchive(
  p: Project,
  source: (id: string) => string,
  media: ReturnType<typeof mediaService>,
  known: Record<string, { hash: string; size: number }>,
  out: string,
  options: { originals: boolean; proxies: boolean; name: string },
  signal: AbortSignal,
) {
  const files: Part[] = [],
    paths: string[] = [],
    identities: Manifest["identities"] = {};
  for (const m of p.media) {
    const parts: { slot: Part["slot"]; file: string }[] = [];
    if (options.originals || m.kind === "image")
      parts.push({ slot: "original", file: source(m.id) });
    if (options.proxies) {
      const proxy = await media.playback(p.id, m.id, "preview"),
        thumb = await media.playback(p.id, m.id, "thumb");
      parts.push(
        { slot: slot.parse(path.basename(proxy.file)), file: proxy.file },
        { slot: "thumb.jpg", file: thumb.file },
      );
    }
    for (const part of parts) {
      const h = await hashFile(part.file, signal);
      if (part.slot === "original") identities[m.id] = h;
      files.push({ media: m.id, slot: part.slot, ...h });
      paths.push(part.file);
    }
    if (!identities[m.id] && known[m.id])
      identities[m.id] = { sha: known[m.id].hash, size: known[m.id].size };
    if (!identities[m.id]) {
      try {
        identities[m.id] = await hashFile(source(m.id), signal);
      } catch {
        throw Error("Нет отпечатка отсутствующего оригинала " + m.name);
      }
    }
  }
  const doc = manifest.parse({
    version: 1,
    created: new Date().toISOString(),
    name: options.name,
    sourceProject: p.id,
    revision: p.revision,
    timeline: p.timeline,
    catalog: p.catalog,
    media: p.media,
    identities,
    files,
  });
  const encoded = Buffer.from(JSON.stringify(doc));
  if (encoded.length > maxManifest)
    throw Error("Описание проекта превышает 64 МБ");
  const pre = Buffer.alloc(magic.length + 8 + 32);
  magic.copy(pre);
  pre.writeBigUInt64BE(BigInt(encoded.length), magic.length);
  Buffer.from(digest(encoded), "hex").copy(pre, magic.length + 8);
  const dest = await fs.open(out, "wx", 0o600);
  try {
    await dest.writeFile(Buffer.concat([pre, encoded]));
    for (let i = 0; i < files.length; i++) {
      const h = await fs.open(paths[i], "r");
      try {
        if (
          (await pipeBytes(h, 0, files[i].size, signal, dest)) !== files[i].sha
        )
          throw Error("Файл изменился во время упаковки");
      } finally {
        await h.close();
      }
    }
    await dest.sync();
    return {
      files: files.length,
      bytes: (await dest.stat()).size,
      sha256Manifest: digest(encoded),
    };
  } finally {
    await dest.close();
  }
}
export async function readArchive(
  file: string,
  signal: AbortSignal,
  stage?: string,
) {
  const h = await fs.open(file, "r");
  async function at(offset: number, length: number) {
    const b = Buffer.alloc(length);
    for (let done = 0; done < length; ) {
      const r = await h.read(b, done, length - done, offset + done);
      if (!r.bytesRead) throw Error("Неполный архив");
      done += r.bytesRead;
    }
    return b;
  }
  try {
    const head = await at(0, magic.length + 8 + 32);
    if (!head.subarray(0, magic.length).equals(magic))
      throw Error("Неизвестный формат архива");
    const length = Number(head.readBigUInt64BE(magic.length));
    if (length < 2 || length > maxManifest)
      throw Error("Некорректный размер манифеста");
    const bytes = await at(head.length, length);
    if (digest(bytes) !== head.subarray(magic.length + 8).toString("hex"))
      throw Error("Контрольная сумма манифеста не совпадает");
    const doc = manifest.parse(JSON.parse(bytes.toString("utf8"))),
      media = new Set(doc.media.map((m) => m.id)),
      seen = new Set<string>();
    if (media.size !== doc.media.length)
      throw Error("Повторяющийся ID исходника");
    let pos = head.length + length,
      tally = 0;
    for (const item of doc.files) {
      const key = item.media + "/" + item.slot;
      if (!media.has(item.media) || seen.has(key))
        throw Error("Некорректная запись манифеста");
      if (
        item.slot === "original" &&
        (item.sha !== doc.identities[item.media]?.sha ||
          item.size !== doc.identities[item.media]?.size)
      )
        throw Error("Не совпадает отпечаток оригинала");
      seen.add(key);
      let out: fs.FileHandle | undefined;
      if (stage) {
        await fs.mkdir(path.join(stage, item.media), { recursive: true });
        out = await fs.open(path.join(stage, key), "wx", 0o600);
      }
      try {
        if ((await pipeBytes(h, pos, item.size, signal, out)) !== item.sha)
          throw Error("Нарушена SHA-256 " + key);
      } finally {
        await out?.close();
      }
      pos += item.size;
      tally += item.size;
    }
    if (
      pos !== (await h.stat()).size ||
      [...media].some((id) => !doc.identities[id])
    )
      throw Error("Архив неполон или содержит лишние байты");
    return {
      doc,
      sha256Manifest: digest(bytes),
      payloadBytes: tally,
      files: doc.files.length,
    };
  } finally {
    await h.close();
  }
}
export async function restoreArchive(
  file: string,
  name: string,
  db: DB,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  signal: AbortSignal,
  recheck: () => void = () => {},
) {
  const root = path.join(path.dirname(db.name), "library");
  await fs.mkdir(root, { recursive: true });
  const stage = await fs.mkdtemp(path.join(root, ".restore-"));
  const added: string[] = [],
    links: Record<string, Awaited<ReturnType<typeof fingerprint>>> = {};
  let committed = false;
  try {
    const { doc } = await readArchive(file, signal, stage),
      t = doc.timeline as Timeline,
      assets = doc.media as Media[];
    checkSequences(t);
    for (const id of Object.keys(sequenceMap(t)))
      validateSavedTimeline(atSequence(t,id), assets);
    const projectShape = { media: assets, timeline: t } as Project;
    const rawCatalog = doc.catalog as Project["catalog"],
      ops: PoolEdit[] = [];
    const restoredClocks=new Map<string,Timebase>();
    if (rawCatalog) {
      const bins = rawCatalog.bins,
        installed = new Set<string>();
      while (installed.size < bins.length) {
        const b = bins.find(
          (v) => !installed.has(v.id) && (!v.parent || installed.has(v.parent)),
        );
        if (!b) throw Error("Некорректная иерархия корзин");
        installed.add(b.id);
        ops.push({ op: "bin", ...b, filter: undefined });
      }
      for (const b of bins) if (b.filter) ops.push({ op: "bin", ...b });
      for (const s of rawCatalog.subclips) {
        if(!assets.find(m=>m.id===s.media)?.sourceTimebase)
          restoredClocks.set(s.id,timebaseSchema.parse({num:s.num,den:s.den,startFrame:s.startFrame,dropFrame:s.dropFrame}));
        ops.push({
          op: "subclip",
          id: s.id,
          name: s.name,
          media: s.media,
          first: s.first,
          last: s.last,
        });
      }
      for (const [id, patch] of Object.entries(rawCatalog.items))
        ops.push({ op: "metadata", ids: [id], patch });
    }
    for (let i = 0; i < ops.length; i += 200)
      projectShape.catalog = editCatalog(projectShape, ops.slice(i, i + 200),restoredClocks);
    if(rawCatalog?.creative){projectShape.catalog??=emptyCatalog();projectShape.catalog.creative=creativeStateSchema.parse(rawCatalog.creative);}
    if(rawCatalog?.production){projectShape.catalog??=emptyCatalog();projectShape.catalog.production=productionState.parse(rawCatalog.production);}
    for (const m of assets) {
      // The host path is determined entirely by a validated media UUID and a fixed slot.
      const existingHashes=db.prepare("SELECT DISTINCT json_extract(data,'$.hash') AS hash FROM pool_link WHERE media=?").all(m.id) as {hash:string}[];
      if(existingHashes.some(v=>v.hash!==doc.identities[m.id].sha))throw Error("Конфликт отпечатка Media ID "+m.id);
      const dir = path.dirname(media.original(m.id));
      await fs.mkdir(dir, { recursive: true });
      for (const entry of doc.files.filter((v) => v.media === m.id)) {
        const dest = path.join(dir, entry.slot);
        try {
          await fs.link(path.join(stage, m.id, entry.slot), dest);
          added.push(dest);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
          if (
            entry.slot === "original" &&
            (await hashFile(dest, signal)).sha !== entry.sha
          )
            throw Error("Конфликт существующего media ID " + m.id);
        }
      }
      const origin = doc.identities[m.id];
      if (doc.files.some((v) => v.media === m.id && v.slot === "original"))
        links[m.id] = await fingerprint(
          await fs.realpath(dir),
          "original",
          signal,
          m.name,
        );
      else
        links[m.id] = {
          managed: true,
          name: m.name,
          root: await fs.realpath(dir),
          relative: "original",
          hash: origin.sha,
          size: origin.size,
          stamp: "archive",
        };
      if (
        doc.files.some((v) => v.media === m.id && v.slot.startsWith("preview."))
      ) {
        try {
          await fs.writeFile(path.join(dir, "." + proxyColorVersion), "", {
            flag: "wx",
          });
          added.push(path.join(dir, "." + proxyColorVersion));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
      }
    }
    signal.throwIfAborted();
    const result = db.transaction(() => {
      recheck();
      const dest = store.create({
        name,
        width: t.width,
        height: t.height,
        fps: t.fps,
        ...(t.timebase && { timebase: t.timebase }),
      });
      for (const m of assets) {
        const found = db
          .prepare("SELECT data FROM media WHERE id=?")
          .get(m.id) as { data: string } | undefined;
        if (found) {
          const old = JSON.parse(found.data) as Media;
          if (
            old.kind !== m.kind ||
            old.width !== m.width ||
            old.height !== m.height ||
            Math.abs(old.seconds - m.seconds) > 0.00001
          )
            throw Error("Конфликт формата media ID " + m.id);
          db.prepare("INSERT INTO pool VALUES(?,?)").run(dest.id, m.id);
        } else store.addMedia(dest.id, m);
        store.setLink(dest.id, m.id, links[m.id]);
      }
      if (t.sequences) t.sequences.projectName = name;
      else t.name = name;
      return store.saveTimeline(
        dest.id,
        store.status(dest.id).revision,
        t,
        "Восстановление из архива",
        projectShape.catalog ?? emptyCatalog(),
      );
    })();
    committed = true;
    return {
      id: result.id,
      revision: result.revision,
      sourceProject: doc.sourceProject,
      files: doc.files.length,
      media: assets.length,
      restored:{sequences:Object.entries(sequenceMap(result.timeline)).map(([id,s])=>({id,name:s.name,clips:s.clips.length})),originals:doc.files.filter(f=>f.slot==="original").length,proxies:doc.files.filter(f=>f.slot.startsWith("preview.")).length,verifiedPayloads:doc.files.length},
    };
  } finally {
    if (!committed)
      for (const file of added.reverse()) await fs.rm(file, { force: true });
    await fs.rm(stage, { recursive: true, force: true });
  }
}
