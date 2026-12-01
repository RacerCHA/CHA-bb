import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  rm,
  readdir,
  stat,
  rename,
} from "node:fs/promises";
import { renderDisplaySegment } from "./engine.ts";
import { endFrame, type Project } from "./model.ts";
import { sequenceId } from "./sequences.ts";
export function displayChunks(
  root: string,
  source: (p: Project, s: AbortSignal) => Promise<(id: string) => string>,
  signal: AbortSignal,
) {
  const jobs = new Map<string, Promise<string>>();
  return async (p: Project, start: number) => {
    if (!p.timeline.colorManagement?.enabled)
      throw Error("Цветоуправление выключено");
    const frames = Math.round(p.timeline.fps * 4),
      end = Math.min(endFrame(p.timeline), start + frames);
    if (start % frames !== 0 || start < 0 || start >= end)
      throw Error("Фрагмент Viewer вне секвенции");
    const folder = join(root, p.id),
      name =
        createHash("sha256")
          .update(sequenceId(p.timeline) + "/" + p.revision + "/" + start)
          .digest("hex") + ".mp4",
      out = join(folder, name);
    try {
      await access(out);
      return out;
    } catch {}
    const pending = jobs.get(out);
    if (pending) return pending;
    const promise = (async () => {
      await mkdir(folder, { recursive: true });
      const dir = await mkdtemp(join(folder, ".preview-")),
        temp = join(dir, "screen.mp4");
      try {
        await renderDisplaySegment(
          p,
          await source(p, signal),
          start,
          end,
          temp,
          signal,
        );
        await rename(temp, out);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      const names = (await readdir(folder)).filter((v) => v.endsWith(".mp4"));
      if (names.length > 64) {
        const rows = await Promise.all(
          names.map(async (v) => ({
            v,
            at: (await stat(join(folder, v)).catch(() => null))?.mtimeMs ?? 0,
          })),
        );
        await Promise.all(
          rows
            .sort((a, b) => b.at - a.at)
            .slice(64)
            .map((r) => rm(join(folder, r.v), { force: true })),
        );
      }
      return out;
    })().finally(() => jobs.delete(out));
    jobs.set(out, promise);
    return promise;
  };
}
