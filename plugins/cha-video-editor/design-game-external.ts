import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { safeStudioPath } from "./design-game.ts";
import type { StudioFiles } from "./design-game-html.ts";
const execute = promisify(execFile);
const editors = [
  { id: "cursor", name: "Cursor", mac: "Cursor", bin: "cursor" },
  {
    id: "code",
    name: "Visual Studio Code",
    mac: "Visual Studio Code",
    bin: "code",
  },
  { id: "zed", name: "Zed", mac: "Zed", bin: "zed" },
  { id: "sublime", name: "Sublime Text", mac: "Sublime Text", bin: "subl" },
  {
    id: "folder",
    name: "Папка в файловом менеджере",
    mac: "Finder",
    bin: "xdg-open",
  },
] as const;
export type StudioEditor = (typeof editors)[number]["id"];
async function command(e: (typeof editors)[number]) {
  if (process.platform === "darwin") {
    if (e.id === "folder")
      return { bin: "/usr/bin/open", args: [] as string[] };
    const app = path.join("/Applications", e.mac + ".app");
    try {
      await fs.access(app);
      return { bin: "/usr/bin/open", args: ["-a", app] };
    } catch {
      return;
    }
  }
  if (process.platform === "win32" && e.id === "folder")
    return { bin: "explorer.exe", args: [] };
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, e.bin);
    try {
      await fs.access(candidate, constants.X_OK);
      return { bin: candidate, args: [] as string[] };
    } catch {}
  }
}
export async function localEditors() {
  const list = await Promise.all(
    editors.map(async (e) => ({
      id: e.id,
      name: e.name,
      available: !!(await command(e)),
    })),
  );
  return list;
}
export async function externalCheckout(
  base: string,
  pid: string,
  object: string,
  version: string,
  files: StudioFiles,
  editor?: StudioEditor,
) {
  const id = randomUUID(),
    root = path.join(base, "studio-checkouts", pid, id),
    dir = path.join(root, "source");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    for (const [file, b] of files) {
      safeStudioPath(file);
      const target = path.join(dir, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, b, { flag: "wx" });
    }
    await fs.writeFile(
      path.join(root, "checkout.json"),
      JSON.stringify({ object, version }),
    );
    if (editor) {
      const def = editors.find((e) => e.id === editor)!;
      const c = await command(def);
      if (!c) throw Error("На этой машине отсутствует " + def.name);
      await execute(c.bin, [...c.args, dir], { timeout: 10000 });
    }
    return { checkout: id, path: dir };
  } catch (e) {
    await fs.rm(root, { recursive: true, force: true });
    throw e;
  }
}
export async function externalChanges(base: string, pid: string, id: string) {
  const root = path.join(base, "studio-checkouts", pid, id),
    dir = path.join(root, "source"),
    meta = JSON.parse(
      await fs.readFile(path.join(root, "checkout.json"), "utf8"),
    ),
    files: StudioFiles = new Map();
  let bytes = 0;
  async function walk(relative: string) {
    for (const entry of await fs.readdir(path.join(dir, relative), {
      withFileTypes: true,
    })) {
      if (
        entry.isSymbolicLink() ||
        entry.name.startsWith(".") ||
        entry.name === "node_modules"
      )
        continue;
      const file = relative ? relative + "/" + entry.name : entry.name;
      safeStudioPath(file);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) {
        const h = await fs.open(
          path.join(dir, file),
          constants.O_RDONLY | (constants.O_NOFOLLOW || 0),
        );
        try {
          const s = await h.stat();
          bytes += s.size;
          if (s.size > 25000000 || bytes > 100000000 || files.size >= 5000)
            throw Error("Рабочая копия превышает размер пакета");
          files.set(file, await h.readFile());
        } finally {
          await h.close();
        }
      }
    }
  }
  await walk("");
  return { object: String(meta.object), version: String(meta.version), files };
}
