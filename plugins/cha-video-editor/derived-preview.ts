import {runtimeInfo} from "./motion-runtime.ts";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Project } from "./model.ts";
import { buildDerived, prepareMedia } from "./engine.ts";
import { atSequence, derivedSource } from "./sequences.ts";

export function derivedPreviews(
  root: string,
  sources: (p: Project, signal: AbortSignal) => Promise<(id: string) => string>,
  life: AbortSignal,
) {
  const inflight = new Map<string, Promise<string>>();
  async function prune() {
    const entries = (
      await Promise.all(
        (await readdir(root))
          .filter((n) => /\.(mp4|webm)$/.test(n))
          .map(async (n) => ({
            n,
            s: await stat(join(root, n)).catch(() => null),
          })),
      )
    ).filter((v) => v.s);
    let bytes = 0;
    for (const { n, s } of entries.sort(
      (a, b) => b.s!.mtimeMs - a.s!.mtimeMs,
    )) {
      bytes += s!.size;
      if (bytes > 1024 ** 3 && Date.now() - s!.mtimeMs > 60000)
        await rm(join(root, n), { force: true });
    }
  }
  return async (p: Project, seq: string, clip: string, revision: number) => {
    if (revision !== p.revision) throw Error("Ревизия предпросмотра устарела");
    const t = atSequence(p.timeline, seq),
      c = t.clips.find((c) => c.id === clip);
    if (!c || (!c.motion && !c.sequence && !c.retime && !c.composition && !c.adjustment))
      throw Error("Составной клип отсутствует");
    const key = createHash("sha256")
      .update(JSON.stringify([c.motion?"motion-hf-utf8-v4":"derived-utf8-v2", (await runtimeInfo()).sha256, p.id, revision, seq, clip]))
      .digest("hex");
    const alpha = !!derivedSource({ ...p, timeline: t }, c)?.alpha,
      ext = alpha ? ".webm" : ".mp4",
      file = join(root, key + ext);
    await mkdir(root, { recursive: true });
    if (await stat(file).catch(() => null)) return file;
    let job = inflight.get(key);
    if (!job) {
      job = (async () => {
        const dir = await mkdtemp(join(root, ".build-"));
        try {
          const derived = await buildDerived(
            { ...p, timeline: t },
            c,
            await sources(p, life),
            dir,
            life,
          );
          await prepareMedia(
            derived.file,
            {
              ...derived.media,
              alpha: alpha ? (derived.media.alpha ?? "native") : undefined,
            },
            dir,
            life,
          );
          await rename(join(dir, "preview" + ext), file);
          await prune();
          return file;
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      })().finally(() => inflight.delete(key));
      inflight.set(key, job);
    }
    return job;
  };
}
