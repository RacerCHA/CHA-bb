import { z } from "zod";
import type { Timeline } from "./model.ts";

const id = z.string().regex(/^[\w-]{1,96}$/),
  sha = z.string().regex(/^[a-f\d]{64}$/);
const relative = z
  .string()
  .min(1)
  .max(400)
  .refine(
    (v) =>
      !/[\\:\u0000-\u001f]/.test(v) &&
      !v
        .split("/")
        .some(
          (p) =>
            !p ||
            p === "." ||
            p === ".." ||
            ["__proto__", "constructor", "prototype"].includes(p),
        ),
    "Недопустимое имя файла",
  );
export const studioModes = [
  "prototype",
  "mobile-app",
  "deck",
  "document",
  "web-clone",
  "live-artifact",
  "webgl",
  "arcade-2d",
  "coop-3d",
  "castle-crush",
  "comet-guard",
  "drift-dash",
  "gate-legion",
  "glyph-garden",
  "harbor-skirmish",
  "hollow-signal",
  "jingyang-ridge",
  "lane-turret",
  "lantern-hop",
  "last-light",
  "lighthouse-log",
  "merge-bakery",
  "neon-drift",
  "night-train",
  "periscope-depth",
  "pin-rescue",
  "rooftop-roast",
  "sky-runner",
  "skyline-courier",
  "slime-swell",
  "sort-stack",
  "stack-the-moon",
  "starlight-bastion",
  "tidebreaker",
  "tilt-temple",
] as const;
export const studioScenario = z.enum(studioModes);
export const objectVersion = z.strictObject({
  id,
  entry: relative,
  files: z.record(relative, sha),
  summary: z.string().max(320),
  created: z.string(),
  origin: z.string().max(220),
  conflict: z.boolean().optional(),
});
const metadata = z.strictObject({
  description: z.string().max(4000).optional(),
  controls: z.string().max(1500).optional(),
  genre: z.string().max(100).optional(),
  style: z.string().max(100).optional(),
  setting: z.string().max(100).optional(),
  orientation: z.enum(["portrait", "landscape"]).optional(),
  playableAd: z.boolean().optional(),
  favorite: z.boolean().optional(),
  reaction: z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional(),
  i18n: z
    .record(
      z.string().max(25),
      z.object({
        title: z.string().max(160).optional(),
        description: z.string().max(4000).optional(),
        controls: z.string().max(1500).optional(),
      }),
    )
    .optional(),
});
export const studioObject = z.strictObject({
  id,
  title: z.string().trim().min(1).max(160),
  kind: z.enum(["design", "game"]),
  scenario: studioScenario,
  head: id,
  versions: z.array(objectVersion).min(1).max(600),
  metadata,
  status: z.enum(["building", "ready", "failed", "published"]),
  trash: z.boolean(),
  cover: z.string().max(120).optional(),
  publishVersion: id.optional(),
});
const point = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
  rect = z.tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
  ]);
export const anchorSchema = z.strictObject({
  kind: z.enum(["element", "region", "pen", "frame"]),
  object: id.optional(),
  version: id.optional(),
  path: relative.optional(),
  viewport: z.enum(["mobile", "tablet", "desktop"]).optional(),
  width: z.number().int().min(1).max(16384).optional(),
  height: z.number().int().min(1).max(16384).optional(),
  slide: z.number().int().min(0).max(1000).optional(),
  selector: z.string().max(640).optional(),
  label: z.string().max(500).optional(),
  region: rect.optional(),
  points: z.array(point).min(2).max(1000).optional(),
  frame: z.number().int().min(0).max(5184000).optional(),
  sequence: id.optional(),
});
export const studioComment = z.strictObject({
  id,
  anchor: anchorSchema,
  text: z.string().trim().min(1).max(8000),
  status: z.enum(["open", "resolved"]),
  author: z.string().max(120),
  sourceRevision: z.number().int().positive(),
  revision: z.number().int().positive(),
  created: z.string(),
});
export const objectBlob = z.strictObject({
  encoding: z.enum(["text", "base64"]),
  content: z.string().max(34_000_000),
});
export const interactiveWorkspaceSchema = z.strictObject({
  objects: z.array(studioObject).max(400),
  blobs: z.record(sha, objectBlob),
  comments: z.array(studioComment).max(5000),
  receipts: z
    .array(
      z.strictObject({
        id,
        key: z.string().max(90),
        result: z.record(
          z.string(),
          z.union([z.string(), z.number(), z.boolean()]),
        ),
      }),
    )
    .max(4096)
    .optional(),
});
export type InteractiveWorkspace = z.infer<typeof interactiveWorkspaceSchema>;
export type StudioObject = z.infer<typeof studioObject>;
export type StudioVersion = z.infer<typeof objectVersion>;
export type StudioComment = z.infer<typeof studioComment>;
export type StudioBlob = z.infer<typeof objectBlob>;
export type StudioScenario = z.infer<typeof studioScenario>;
export const interactiveOp = z.strictObject({
  op: z.literal("interactive"),
  edit: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("save"),
      object: studioObject,
      blobs: z.record(sha, objectBlob).optional(),
    }),
    z.strictObject({ action: z.literal("remove"), id }),
    z.strictObject({ action: z.literal("comment"), comment: studioComment }),
    z.strictObject({ action: z.literal("removeComment"), id }),
    z.strictObject({
      action: z.literal("receipt"),
      id,
      key: z.string().max(90),
      result: z.record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean()]),
      ),
    }),
  ]),
});
export type InteractiveOp = z.infer<typeof interactiveOp>;
export const emptyInteractive = (): InteractiveWorkspace => ({
  objects: [],
  comments: [],
  blobs: {},
});
export function validateInteractive(w: InteractiveWorkspace) {
  for (const o of w.objects) {
    if (!o.versions.some((v) => v.id === o.head))
      throw Error("Нет рабочей версии");
    for (const v of o.versions) {
      if (!v.files[v.entry] || Object.values(v.files).some((k) => !w.blobs[k]))
        throw Error("Файлы версии отсутствуют");
    }
  }
}
export function applyInteractive(t: Timeline, op: InteractiveOp) {
  const w = (t.interactive ??= emptyInteractive()),
    e = op.edit;
  switch (e.action) {
    case "save": {
      Object.assign(w.blobs, e.blobs ?? {});
      const i = w.objects.findIndex((o) => o.id === e.object.id);
      if (i < 0) w.objects.push(e.object);
      else w.objects[i] = e.object;
      validateInteractive(w);
      break;
    }
    case "remove": {
      if (!w.objects.find((o) => o.id === e.id)?.trash)
        throw Error("Сначала переместите объект в корзину");
      w.objects = w.objects.filter((o) => o.id !== e.id);
      w.comments = w.comments.filter((c) => c.anchor.object !== e.id);
      const used = new Set(
        w.objects.flatMap((o) =>
          o.versions.flatMap((v) => Object.values(v.files)),
        ),
      );
      for (const k of Object.keys(w.blobs)) if (!used.has(k)) delete w.blobs[k];
      break;
    }
    case "comment": {
      const a = e.comment.anchor;
      if (a.kind === "frame") {
        if (a.frame === undefined || !a.sequence)
          throw Error("Нужны кадр и секвенция");
      } else {
        const o = w.objects.find((o) => o.id === a.object);
        if (
          !o ||
          !o.versions.some(
            (v) => v.id === a.version && a.path && v.files[a.path],
          )
        )
          throw Error("Якорь не найден в указанной версии");
        if (
          (a.kind === "element" && !a.selector) ||
          (a.kind === "region" && !a.region) ||
          (a.kind === "pen" && !a.points)
        )
          throw Error("Замечание без геометрии");
      }
      const i = w.comments.findIndex((c) => c.id === e.comment.id);
      if (i < 0) w.comments.push(e.comment);
      else w.comments[i] = e.comment;
      break;
    }
    case "removeComment":
      w.comments = w.comments.filter((c) => c.id !== e.id);
      break;
    case "receipt":
      w.receipts = [
        ...(w.receipts ?? []).filter((r) => r.id !== e.id).slice(-4095),
        { id: e.id, key: e.key, result: e.result },
      ];
      break;
  }
}
export const studioMime = (name: string) =>
  ({
    html: "text/html",
    htm: "text/html",
    css: "text/css",
    js: "text/javascript",
    jsx: "text/javascript",
    mjs: "text/javascript",
    ts: "text/typescript",
    json: "application/json",
    md: "text/markdown",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    mp4: "video/mp4",
    webm: "video/webm",
    wav: "audio/wav",
    mp3: "audio/mpeg",
    woff: "font/woff",
    woff2: "font/woff2",
    ttf: "font/ttf",
    glb: "model/gltf-binary",
    gltf: "model/gltf+json",
    zip: "application/zip",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    pdf: "application/pdf",
  })[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
export const isStudioText = (name: string) =>
  /\.(html?|css|js|mjs|cjs|jsx|ts|tsx|json|md|txt|csv|svg|glsl|frag|vert|xml|yaml|yml)$/i.test(
    name,
  ) || /(^|\/)(LICENSE|NOTICE|README)([-.].*)?$/i.test(name);
export const safeStudioPath = (s: string) => relative.parse(s);

export function studioEditorPath(
  project: string,
  object: Pick<StudioObject, "id" | "kind">,
) {
  return (
    "/plugins/cha-video-editor/studio/edit/" +
    encodeURIComponent(project) +
    "?" +
    new URLSearchParams({ interactive: object.id, studio: object.kind })
  );
}
