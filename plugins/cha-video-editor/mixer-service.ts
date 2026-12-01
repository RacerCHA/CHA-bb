import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdir, access, readdir, rm, stat } from "node:fs/promises";
import type { Project } from "./model.ts";
import { busName, type Bus } from "./mixer.ts";
import { renderMix } from "./mixer-render.ts";
import { sequenceId } from "./sequences.ts";
export function mixerCache(
  root: string,
  sources: (p: Project, signal: AbortSignal) => Promise<(id: string) => string>,
  signal: AbortSignal,
) {
  const jobs = new Map<string, Promise<string>>();
  return async function get(p: Project, bus: Bus = "master") {
    busName.parse(bus);
    const key = createHash("sha256")
      .update(
        p.id + "/" + sequenceId(p.timeline) + "/" + p.revision + "/" + bus,
      )
      .digest("hex");
    const folder = join(root, p.id),
      file = join(folder, key + ".wav");
    try {
      await access(file);
      return file;
    } catch {
      /* Generate missing revision. */
    }
    const active = jobs.get(file);
    if (active) return active;
    const task = (async () => {
      await mkdir(folder, { recursive: true });
      await renderMix(p, await sources(p, signal), file, bus, signal);
      const list = (await readdir(folder)).filter((x) =>
        /^[a-f0-9]{64}\.wav$/.test(x),
      );
      const files = await Promise.all(
        list.map(async (name) => ({
          name,
          date:
            (await stat(join(folder, name)).catch(() => null))?.mtimeMs ?? 0,
        })),
      );
      for (const a of files.sort((a, b) => b.date - a.date).slice(8))
        if (!jobs.has(join(folder, a.name)))
          await rm(join(folder, a.name), { force: true });
      return file;
    })().finally(() => jobs.delete(file));
    jobs.set(file, task);
    return task;
  };
}
