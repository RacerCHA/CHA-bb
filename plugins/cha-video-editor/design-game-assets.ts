import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { starterFiles } from "./design-game-starters.ts";
import { readProjectZip } from "./design-game-unzip.ts";
import { zip } from "./design-game-zip.ts";
import {
  isStudioText,
  studioModes,
  safeStudioPath,
  studioObject,
  studioComment,
  objectBlob,
  type StudioObject,
  type StudioVersion,
  type StudioBlob,
  type StudioComment,
  type StudioScenario,
  type InteractiveWorkspace,
} from "./design-game.ts";
import { decodeFiles, type StudioFiles } from "./design-game-html.ts";
import type { StudioRequest } from "./design-game-api.ts";
import { z } from "zod";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const safeJson = (f: Buffer | undefined) => {
  try {
    return JSON.parse(f?.toString() ?? "{}");
  } catch {
    return {};
  }
};
export const isGame = (s: string) =>
  (studioModes as readonly string[]).indexOf(s) >=
  studioModes.indexOf("arcade-2d");
async function tree(dir: string, prefix = ""): Promise<StudioFiles> {
  const out: StudioFiles = new Map();
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = prefix + e.name;
    if (e.isDirectory())
      for (const [k, v] of await tree(path.join(dir, e.name), p + "/"))
        out.set(k, v);
    else if (e.isFile()) out.set(p, await fs.readFile(path.join(dir, e.name)));
  }
  return out;
}
const rootVendor = (root: string) =>
  path.join(root, "assets/design-game-upstream");
export async function designCatalog(
  root: string,
  a: Extract<StudioRequest, { action: "catalog" }>,
) {
  const dir = path.join(rootVendor(root), "catalog"),
    group = a.group;
  if (group === "scenarios")
    return {
      items: studioModes
        .filter((s) => !isGame(s))
        .map((id) => ({ id, editable: true })),
    };
  if (group === "games") {
    const references = JSON.parse(
      await fs.readFile(path.join(rootVendor(root), "community.json"), "utf8"),
    );
    const all = [
      ...(await Promise.all(
        studioModes.filter(isGame).map(async (id) => {
          const metadata = ["arcade-2d", "coop-3d"].includes(id)
            ? { title: id }
            : JSON.parse(
                await fs.readFile(
                  path.join(rootVendor(root), "games", id, "game.json"),
                  "utf8",
                ),
              );
          return { ...metadata, id, editable: true, external: false };
        }),
      )),
      ...references,
    ].filter(
      (v) =>
        !a.query ||
        JSON.stringify(v).toLowerCase().includes(a.query.toLowerCase()),
    );
    if (a.id) {
      const item = all.find((v) => v.id === a.id);
      if (!item) throw Error("Игра отсутствует");
      return { item };
    }
    return {
      total: all.length,
      items: all.slice(a.offset, a.offset + a.limit),
    };
  }
  let items: any[] =
    group === "craft"
      ? (await fs.readdir(path.join(dir, "craft"))).map((name) => ({
          id: name.replace(/\.md$/, ""),
          title: name,
        }))
      : JSON.parse(
          await fs.readFile(path.join(dir, group, "catalog.json"), "utf8"),
        )[group];
  if (a.id) {
    const match = items.find((i) => i.id === a.id);
    if (!match) throw Error("Запись отсутствует");
    const base = path.join(dir, group, ...(group === "craft" ? [] : [a.id]));
    let name =
      a.reference ??
      (group === "templates"
        ? match.entry
        : group === "systems"
          ? "DESIGN.md"
          : group === "skills"
            ? "SKILL.md"
            : a.id + ".md");
    safeStudioPath(name);
    const bytes = await fs.readFile(path.join(base, name));
    return {
      item: match,
      files: group === "craft" ? [name] : [...(await tree(base)).keys()],
      content: isStudioText(name)
        ? bytes.toString().slice(0, 170000)
        : undefined,
    };
  }
  items = items.filter(
    (i) =>
      (!a.scenario || i.scenario === a.scenario) &&
      (!a.query ||
        JSON.stringify(i).toLowerCase().includes(a.query.toLowerCase())),
  );
  return {
    total: items.length,
    items: items.slice(a.offset, a.offset + a.limit),
  };
}
export async function newSources(
  root: string,
  a: Extract<StudioRequest, { action: "create" }>,
) {
  const v = rootVendor(root);
  let files: StudioFiles,
    entry = "index.html";
  if (a.template) {
    const cat = await designCatalog(root, {
      action: "catalog",
      group: "templates",
      id: a.template,
      offset: 0,
      limit: 1,
    });
    if (!("item" in cat)) throw Error("Шаблон отсутствует");
    entry = cat.item.entry;
    files = await tree(path.join(v, "catalog/templates", a.template));
  } else if (isGame(a.scenario)) {
    const kit = ["arcade-2d", "coop-3d"].includes(a.scenario);
    files = await tree(path.join(v, kit ? "game-kits" : "games", a.scenario));
    if (a.scenario === "coop-3d") {
      for (const k of ["vendor", "characters"])
        for (const [n, b] of await tree(path.join(v, "game-kits", k), k + "/"))
          files.set(n, b);
      const client = files
        .get("client.js")!
        .toString()
        .replace(
          "import * as THREE",
          "import {LocalRoomSocket as WebSocket} from './local-room.js';\nimport * as THREE",
        )
        .replace("new WebSocket(roomUrl.href)", "new WebSocket('local')");
      files.set("client.js", Buffer.from(client));
      files.set(
        "local-room.js",
        await fs.readFile(
          path.join(root, "assets/design-game-runtime/local-room.js"),
        ),
      );
    }
    if (a.scenario === "arcade-2d") {
      const portrait = a.metadata?.orientation !== "landscape";
      let client = files
        .get("client.js")!
        .toString()
        .replace("title: 'Spark Catcher'", "title: " + JSON.stringify(a.title))
        .replace(
          "const ORIENTATION = 'portrait'",
          "const ORIENTATION = " +
            JSON.stringify(portrait ? "portrait" : "landscape"),
        );
      if (!portrait) {
        const logic = files
          .get("logic.js")!
          .toString()
          .replace("W: 9, H: 16", "W: 16, H: 9");
        files.set("logic.js", Buffer.from(logic));
      }
      if (a.metadata?.playableAd) {
        client = client
          .replace("const ONE_BUTTON = false", "const ONE_BUTTON = true")
          .replace(
            "let pointerDir = 0, pointerDown = false;",
            "let pointerDir = 0, pointerDown = false, cruiseDirection = 1;",
          )
          .replace(
            "if (ONE_BUTTON) return send({ type: 'dash' });",
            "if (ONE_BUTTON) { cruiseDirection *= -1; return send({ type: 'dash' }); }",
          )
          .replace(
            "if (e.code === 'Space' || e.code === 'ShiftLeft') send({ type: 'dash' });",
            "if (e.code === 'Space' || e.code === 'ShiftLeft') { if(ONE_BUTTON && !e.repeat) cruiseDirection *= -1; send({ type: 'dash' }); }",
          )
          .replace(
            "return k || pointerDir;",
            "if (ONE_BUTTON) { const x=state.players[state.selfId].x; if(x < .55) cruiseDirection=1; if(x > L.config.W-.55) cruiseDirection=-1; return k || cruiseDirection; } return k || pointerDir;",
          )
          .replace("Tap to play", "Tap to play · tap to reverse");
      }
      files.set("client.js", Buffer.from(client));
    }
  } else
    files = new Map(
      Object.entries(starterFiles(a.scenario, a.title, !!a.system)).map(
        ([p, s]) => [p, Buffer.from(s)],
      ),
    );
  if (a.system) {
    const sys = await tree(path.join(v, "catalog/systems", a.system));
    for (const key of ["DESIGN.md", "tokens.css", "LICENSE"])
      if (sys.has(key))
        files.set(
          key === "LICENSE" ? "licenses/design-system.txt" : key,
          sys.get(key)!,
        );
    if (!sys.has("tokens.css")) throw Error("Нет tokens.css");
  }
  if (a.brief) files.set("BRIEF.md", Buffer.from(a.brief));
  files.set(
    "licenses/OpenMotion.txt",
    await fs.readFile(path.join(v, "LICENSE")),
  );
  files.set("PROVENANCE.md", await fs.readFile(path.join(v, "NOTICE.md")));
  return { files, entry };
}
export function packBlobs(files: StudioFiles) {
  const blobs: Record<string, StudioBlob> = {},
    refs: Record<string, string> = {};
  if (files.size > 5000) throw Error("В объекте более 5000 файлов");
  let total = 0;
  for (const [p, b] of files) {
    safeStudioPath(p);
    total += b.length;
    if (b.length > 25_000_000 || total > 100_000_000)
      throw Error("Превышен размер пакета исходников");
    const text = isStudioText(p),
      hash = sha(b);
    blobs[hash] = {
      encoding: text ? "text" : "base64",
      content: b.toString(text ? "utf8" : "base64"),
    };
    if (text && sha(Buffer.from(blobs[hash].content)) !== hash)
      throw Error("Файл с исходным текстом должен быть UTF-8: " + p);
    refs[p] = hash;
  }
  return { blobs, refs };
}
export function sourceZip(
  w: InteractiveWorkspace,
  o: StudioObject,
  v: StudioVersion,
  od: boolean,
) {
  const f = decodeFiles(w, v);
  const json = (x: unknown) => Buffer.from(JSON.stringify(x, null, 2));
  f.set(
    "DESIGN-MANIFEST.json",
    json({
      schema: "open-design.design-manifest.v1",
      title: o.title,
      entryFile: v.entry,
      sourceFiles: { all: [...f.keys()] },
      screens: [{ file: v.entry, role: "landing-page" }],
    }),
  );
  if (od) {
    f.set(
      ".open-design/project.json",
      json({ schemaVersion: 1, id: o.id, name: o.title, skillId: o.scenario }),
    );
    f.set(
      "DESIGN-HANDOFF.md",
      Buffer.from("# " + o.title + "\n\nИсходный файл: " + v.entry + "\n"),
    );
  }
  // The ordinary source files remain directly usable by other editors. The manifest carries review history for a CHA round trip.
  const versions = o.versions,
    store = { ...o, head: v.id, versions, trash: false },
    hashes = new Set(versions.flatMap((x) => Object.values(x.files)));
  f.set(
    ".cha-studio/workspace.json",
    json({
      object: store,
      blobs: Object.fromEntries([...hashes].map((k) => [k, w.blobs[k]])),
      comments: w.comments.filter(
        (c) =>
          c.anchor.object === o.id &&
          versions.some((v) => v.id === c.anchor.version),
      ),
    }),
  );
  return zip([...f].map(([name, data]) => ({ name, data })));
}
export function unpackStudio(f: StudioFiles) {
  f = new Map(
    [...f].filter(
      ([n]) => !n.split("/").some((p) => p === "__MACOSX" || p === ".DS_Store"),
    ),
  );
  let first = [...f.keys()][0]?.split("/")[0];
  if (first && [...f.keys()].every((n) => n.startsWith(first + "/")))
    f = new Map([...f].map(([k, b]) => [k.slice(first!.length + 1), b]));
  const past = safeJson(f.get(".cha-studio/workspace.json")),
    source = studioObject.safeParse(past.object),
    od = safeJson(f.get(".open-design/project.json")),
    mf = safeJson(f.get("DESIGN-MANIFEST.json"));
  let previous:
    | {
        object: StudioObject;
        blobs: Record<string, StudioBlob>;
        comments: StudioComment[];
      }
    | undefined;
  if (source.success) {
    const blobs = z
      .record(z.string().regex(/^[a-f\d]{64}$/), objectBlob)
      .parse(past.blobs);
    for (const [k, b] of Object.entries(blobs))
      if (
        sha(
          Buffer.from(b.content, b.encoding === "text" ? "utf8" : "base64"),
        ) !== k
      )
        throw Error("Нарушена контрольная сумма архива");
    for (const v of source.data.versions)
      for (const k of Object.values(v.files))
        if (!blobs[k]) throw Error("Истории не хватает файла");
    previous = {
      object: source.data,
      blobs,
      comments: z.array(studioComment).parse(past.comments ?? []),
    };
  }
  f = new Map(
    [...f].filter(
      ([n]) =>
        !n
          .split("/")
          .some(
            (p) =>
              p.startsWith(".") || ["node_modules", "__MACOSX"].includes(p),
          ) && !["DESIGN-MANIFEST.json", "DESIGN-HANDOFF.md"].includes(n),
    ),
  );
  const entry = f.has(mf.entryFile)
    ? mf.entryFile
    : f.has("index.html")
      ? "index.html"
      : [...f.keys()].find((v) => /\.html?$/.test(v));
  if (!entry) throw Error("Пакет без HTML");
  const h = f.get(entry)!.toString();
  const scene = source.success
    ? source.data.scenario
    : studioModes.includes(od.skillId)
      ? od.skillId
      : f.has("data.json")
        ? "live-artifact"
        : /speaker-notes|data-screen-label/.test(h)
          ? "deck"
          : /getContext\(['"]webgl/.test(h)
            ? "webgl"
            : /media print/.test(h)
              ? "document"
              : "prototype";
  return {
    files: f,
    entry,
    scenario: scene as StudioScenario,
    title: source.success ? source.data.title : (od.name ?? mf.title),
    previous,
  };
}
export const parseStudioZip = (b: Buffer) => unpackStudio(readProjectZip(b));
