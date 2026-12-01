import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type SourceRoot = { id: string; name: string; path: string };
export type Link = {
  managed?: boolean;
  name?: string;
  root: string;
  relative: string;
  size: number;
  hash: string;
  stamp: string;
};
export type LinkView = {
  path: string;
  status: "online" | "missing" | "changed";
  hash: string;
};
const extension =
  /\.(mov|mp4|m4v|mkv|webm|avi|mts|m2ts|mxf|mpg|mpeg|ts|wmv|flv|wav|bwf|mp3|flac|m4a|aac|aiff?|ogg|opus|jpg|jpeg|png|webp|bmp|tiff?|gif|avif|heic)$/i;
function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw Error("Путь выходит за пределы выбранной папки BB");
}
export async function safePath(root: string, relative: string) {
  if (
    path.isAbsolute(relative) ||
    relative.includes("\0") ||
    relative
      .split(/[\\/]/)
      .some((s) => s === ".." || (s.startsWith(".") && s !== "."))
  )
    throw Error("Выберите относительный путь в папке BB");
  const file = path.resolve(root, relative);
  inside(root, file);
  if ((await fs.realpath(file)) !== file)
    throw Error("Символическая ссылка не может быть оригиналом");
  return file;
}
export async function localRoots(
  bb: BbPluginApi,
  thread: string | null,
): Promise<SourceRoot[]> {
  const host = (
    await fs.readFile(
      path.join(bb.server.experimental_dataDir, "host-id"),
      "utf8",
    )
  ).trim();
  if (thread) {
    const t = await bb.sdk.threads.get({ threadId: thread });
    if (!t.environmentId) return [];
    const env = await bb.sdk.environments.get({
      environmentId: t.environmentId,
    });
    if (env.hostId !== host || !env.path) return [];
    return [
      {
        id: t.environmentId,
        name: "Рабочая папка BB",
        path: await fs.realpath(env.path),
      },
    ];
  }
  const projects = await bb.sdk.projects.list();
  const roots: SourceRoot[] = [];
  for (const p of projects)
    for (const s of p.sources ?? [])
      if (s.hostId === host) {
        try {
          roots.push({
            id: s.id,
            name: p.name,
            path: await fs.realpath(s.path),
          });
        } catch {}
      }
  return roots;
}
export async function browse(root: string, relative: string) {
  const dir = await safePath(root, relative);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter(
      (e) =>
        !e.name.startsWith(".") &&
        (e.isDirectory() || (e.isFile() && extension.test(e.name))),
    )
    .map((e) => ({
      name: e.name,
      dir: e.isDirectory(),
      path: path.relative(root, path.join(dir, e.name)),
    }))
    .sort(
      (a, b) =>
        Number(b.dir) - Number(a.dir) ||
        a.name.localeCompare(b.name, "ru", { numeric: true }),
    );
}
const stampOf = (s: {
  dev: bigint;
  ino: bigint;
  size: bigint;
  ctimeNs: bigint;
  mtimeNs: bigint;
}) => [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join("/");
export async function fingerprint(
  root: string,
  relative: string,
  signal?: AbortSignal,
  managedName?: string,
): Promise<Link> {
  signal?.throwIfAborted();
  const file = await safePath(root, relative);
  if (!managedName && !extension.test(file))
    throw Error("Неподдерживаемое расширение медиафайла");
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size === 0n || before.size > 1024n ** 4n)
      throw Error("Выберите непустой обычный медиафайл");
    const hash = createHash("sha256");
    const block = Buffer.allocUnsafe(Math.min(Number(before.size), 256 * 1024));
    let offset = 0;
    while (offset < Number(before.size)) {
      signal?.throwIfAborted();
      const length = Math.min(block.length, Number(before.size) - offset);
      const { bytesRead } = await handle.read(block, 0, length, offset);
      if (!bytesRead) throw Error("Исходник изменился во время проверки");
      hash.update(block.subarray(0, bytesRead));
      offset += bytesRead;
    }
    signal?.throwIfAborted();
    const stamp = stampOf(before);
    if (
      stamp !==
      stampOf(await fs.stat(await safePath(root, relative), { bigint: true }))
    )
      throw Error("Исходник изменился во время проверки");
    return {
      ...(managedName && { managed: true, name: managedName }),
      root,
      relative,
      size: Number(before.size),
      hash: hash.digest("hex"),
      stamp,
    };
  } finally {
    await handle.close();
  }
}
export async function inspectLink(
  link: Link,
  signal?: AbortSignal,
): Promise<LinkView> {
  const view = { path: link.name ?? link.relative, hash: link.hash };
  try {
    const file = await safePath(link.root, link.relative),
      stat = await fs.stat(file, { bigint: true });
    if (stampOf(stat) === link.stamp) return { ...view, status: "online" };
    if (!stat.isFile() || Number(stat.size) !== link.size)
      return { ...view, status: "changed" };
    return {
      ...view,
      status:
        (
          await fingerprint(
            link.root,
            link.relative,
            signal,
            link.managed ? link.name : undefined,
          )
        ).hash === link.hash
          ? "online"
          : "changed",
    };
  } catch (e) {
    signal?.throwIfAborted();
    return { ...view, status: "missing" };
  }
}
export type Match = {
  id: string;
  previous: string;
  state: "unique" | "ambiguous" | "unmatched";
  matches: string[];
};
export async function matchTree(
  root: string,
  relative: string,
  links: Record<string, Link>,
  signal?: AbortSignal,
): Promise<Match[]> {
  const file = await safePath(root, relative),
    stat = await fs.stat(file);
  const sizes = new Set(Object.values(links).map((l) => l.size)),
    hashes = new Map<string, string[]>();
  let visited = 0;
  async function visit(rel: string) {
    signal?.throwIfAborted();
    if (++visited > 100000)
      throw Error("Слишком большое дерево. Выберите вложенную папку");
    const file = await safePath(root, rel),
      s = await fs.stat(file);
    if (s.isDirectory()) {
      for (const entry of await browse(root, rel)) await visit(entry.path);
      return;
    }
    if (s.isFile() && extension.test(rel) && sizes.has(s.size)) {
      const { hash } = await fingerprint(root, rel, signal);
      const list = hashes.get(hash) ?? [];
      list.push(rel);
      hashes.set(hash, list);
    }
  }
  if (!stat.isDirectory() && !stat.isFile())
    throw Error("Выберите файл или папку");
  await visit(relative);
  return Object.entries(links).map(([id, l]) => {
    const matches = hashes.get(l.hash) ?? [];
    return {
      id,
      previous: l.name ?? l.relative,
      state:
        matches.length === 1
          ? "unique"
          : matches.length
            ? "ambiguous"
            : "unmatched",
      matches,
    };
  });
}

/** Only a click in the editor may open a native picker. The caller receives a
 * project-scoped token. Agent requests can use it but cannot open new roots. */
export async function pickFootageFolder(signal?: AbortSignal) {
  const {execFile}=await import("node:child_process");
  const {promisify}=await import("node:util");
  const os=await import("node:os");
  const prompt="Выберите папку исходников для этой медиатеки";
  const [binary,args]:[string,string[]]=process.platform==="darwin"
    ?["/usr/bin/osascript",["-e",'POSIX path of (choose folder with prompt "'+prompt+'")']]
    :process.platform==="win32"
    ?["powershell.exe",["-NoProfile","-STA","-Command","Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($d.SelectedPath)}"]]
    :["zenity",["--file-selection","--directory","--title="+prompt]];
  let selected:string;
  try{selected=(await promisify(execFile)(binary,args,{signal,timeout:180_000,maxBuffer:65536})).stdout.trim();}
  catch(e){signal?.throwIfAborted();throw Error((e as NodeJS.ErrnoException).code==="ENOENT"?"Системный выбор папки недоступен, выберите рабочую папку BB":"Выбор папки отменён");}
  if(!selected)throw Error("Папка не выбрана");
  const root=await fs.realpath(selected);
  if(root===path.parse(root).root||root===await fs.realpath(os.homedir()))throw Error("Выберите папку съёмки внутри диска или домашней папки");
  return root;
}

/** Resolve 20 does not consistently decode escaped UTF-8 filenames in OTIO/XML.
 * Preserve the display name in clip metadata and use a portable media basename. */
export function transferBasename(id:string,name:string){
  const base=path.basename(name);
  if(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,150}$/.test(base))return base;
  const ext=path.extname(base).toLowerCase();
  return "source-"+id+(/^\.[a-z0-9]{1,8}$/.test(ext)?ext:"");
}
