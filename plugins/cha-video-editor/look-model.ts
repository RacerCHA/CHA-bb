import { z } from "zod";
import type { Clip, Timeline } from "./model.ts";
import type { GradeGraph, GradeNode } from "./grade-graph.ts";
import type { Curves } from "./finishing.ts";
const id = z.string().regex(/^[\w-]{1,96}$/),
  name = z.string().trim().min(1).max(120),
  frame = z.number().int().min(0).max(5184000);
export const lookParam = z.enum([
  "strength",
  "windowX",
  "windowY",
  "windowWidth",
  "windowHeight",
  "windowRotation",
  "windowFeather",
]);
export type LookParam = z.infer<typeof lookParam>;
export type LookKey = { frame: number; value: number };
export type NodeMotion = Partial<Record<LookParam, LookKey[]>>;
export const lookRanges: Record<LookParam, [number, number]> = {
  strength: [0, 1],
  windowX: [-1, 2],
  windowY: [-1, 2],
  windowWidth: [0.005, 3],
  windowHeight: [0.005, 3],
  windowRotation: [-180, 180],
  windowFeather: [0, 1],
};
const windowProp = {
  windowX: "x",
  windowY: "y",
  windowWidth: "width",
  windowHeight: "height",
  windowRotation: "rotation",
  windowFeather: "feather",
} as const;
export function nodeValue(n: GradeNode, param: LookParam) {
  return param === "strength"
    ? (n.strength ?? 1)
    : n.correction?.window?.[windowProp[param]];
}
export function linearKey(keys: LookKey[], at: number) {
  let lo = 0,
    hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid].frame <= at) lo = mid + 1;
    else hi = mid;
  }
  const a = keys[Math.max(0, lo - 1)],
    b = keys[lo];
  return b && a.frame !== b.frame
    ? a.value +
        (b.value - a.value) * Math.max(0, (at - a.frame) / (b.frame - a.frame))
    : a.value;
}
export function evaluateLook(
  graph: GradeGraph,
  sourceFrame: number,
): GradeGraph {
  if (!graph.nodes.some((n) => n.motion)) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      if (!n.motion) return n;
      const v = { ...n },
        w = n.correction?.window && { ...n.correction.window };
      for (const [param, keys] of Object.entries(n.motion) as [
        LookParam,
        LookKey[],
      ][]) {
        if (!keys.length) continue;
        const value = linearKey(keys, sourceFrame);
        if (param === "strength") v.strength = value;
        else if (w) w[windowProp[param]] = value;
      }
      if (w) v.correction = { ...n.correction, window: w };
      return v;
    }),
  };
}
type StoredLook = {
  brightness: number;
  contrast: number;
  saturation: number;
  lut?: string | null;
  graph?: GradeGraph;
  curves?: Curves;
};
export type LookMemory = {
  id: string;
  name: string;
  clip: string;
  source: number;
  frame: number;
  kind: "version" | "still";
  image?: string;
  look: StoredLook;
};
export type LookGroup = { id: string; name: string; clips: string[] };
export const lookOperation = z.strictObject({
  op: z.literal("look"),
  edit: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("save"),
      id,
      name,
      clip: id,
      frame,
      kind: z.enum(["version", "still"]),
      image: z
        .string()
        .max(1500000)
        .regex(/^\/9j\/[A-Za-z0-9+/=]+$/)
        .optional(),
    }),
    z.strictObject({ action: z.literal("drop"), id }),
    z.strictObject({
      action: z.literal("group"),
      id,
      name,
      clips: z.array(id).min(1).max(500),
    }),
    z.strictObject({ action: z.literal("ungroup"), id }),
    z.strictObject({
      action: z.literal("apply"),
      id,
      clips: z.array(id).max(500).optional(),
      group: id.optional(),
    }),
    z.strictObject({
      action: z.literal("key"),
      clip: id,
      node: id,
      param: lookParam,
      frame,
      value: z.number().finite().nullable(),
    }),
    z.strictObject({
      action: z.literal("track"),
      clip: id,
      node: id,
      track: id.nullable(),
    }),
  ]),
});
export type LookOp = z.infer<typeof lookOperation>;
export const captureInput = z.strictObject({
  revision: z.number().int().positive(),
  clip: id,
  id,
  name,
  frame,
});
function snapshot(t: Timeline, c: Clip): StoredLook {
  const curves = Object.fromEntries(
    Object.entries(c.curves ?? {}).filter(([k]) =>
      ["brightness", "saturation", "contrast"].includes(k),
    ),
  );
  return structuredClone({
    brightness: c.brightness,
    saturation: c.saturation,
    contrast: c.contrast,
    lut:
      c.lut === undefined && c.media
        ? (t.cameraLuts?.[c.media] ?? null)
        : c.lut,
    graph: c.gradeGraph,
    curves,
  });
}
export function editLook(t: Timeline, op: LookOp) {
  const e = op.edit,
    looks = (t.looks ??= []),
    groups = (t.lookGroups ??= []);
  const getClip = (id: string, write = false) => {
    const c = t.clips.find((c) => c.id === id),
      tr = t.tracks.find((tr) => tr.id === c?.track);
    if (!c || tr?.kind !== "video")
      throw Error("Выберите видеоклип активной секвенции");
    if (write && tr.locked) throw Error("Видеодорожка заблокирована");
    return c;
  };
  if (e.action === "group") {
    e.clips.forEach((id) => getClip(id));
    if (groups.length >= 100 && !groups.some((g) => g.id === e.id))
      throw Error("Допускается 100 групп");
    t.lookGroups = [
      ...groups.filter((g) => g.id !== e.id),
      { id: e.id, name: e.name, clips: [...new Set(e.clips)] },
    ];
    return;
  }
  if (e.action === "ungroup") {
    if (!groups.some((g) => g.id === e.id)) throw Error("Группа отсутствует");
    t.lookGroups = groups.filter((g) => g.id !== e.id);
    return;
  }
  if (e.action === "save") {
    const c = getClip(e.clip);
    if (looks.some((l) => l.id === e.id) || looks.length >= 64)
      throw Error("Нужен свободный ID версии, до 64 на секвенцию");
    if (e.frame < c.start || e.frame >= c.start + c.duration)
      throw Error("Для сохранения поставьте курсор на клип");
    if (e.kind === "still" && !e.image)
      throw Error("Снимок галереи создаётся через захват Program");
    t.looks = [
      ...looks,
      {
        id: e.id,
        name: e.name,
        clip: c.id,
        source: c.source,
        frame: e.frame,
        look: snapshot(t, c),
        kind: e.kind,
        image: e.image,
      },
    ];
    return;
  }
  if (e.action === "key" || e.action === "track") {
    const c = getClip(e.clip, true),
      n = c.gradeGraph?.nodes.find((n) => n.id === e.node);
    if (!n) throw Error("Узел отсутствует");
    if (e.action === "track") {
      if (!n.correction?.window) throw Error("Добавьте окно в выбранный узел");
      if (
        e.track &&
        !t.motionTracks?.some((v) => v.id === e.track && v.media === c.media)
      )
        throw Error("Трек должен принадлежать исходнику клипа");
      if (e.track) n.windowTrack = e.track;
      else delete n.windowTrack;
      return;
    }
    if (nodeValue(n, e.param) === undefined)
      throw Error("В этом узле отсутствует окно");
    const [low, high] = lookRanges[e.param];
    if (e.value !== null && (e.value < low || e.value > high))
      throw Error("Параметр вне диапазона " + low + "…" + high);
    const keys = (n.motion?.[e.param] ?? []).filter((k) => k.frame !== e.frame);
    if (e.value !== null) keys.push({ frame: e.frame, value: e.value });
    if (keys.length > 256) throw Error("Допускается 256 ключей на параметр");
    n.motion = { ...n.motion };
    if (keys.length) n.motion[e.param] = keys.sort((a, b) => a.frame - b.frame);
    else delete n.motion[e.param];
    if (!Object.keys(n.motion).length) delete n.motion;
    return;
  }
  const state = looks.find((l) => l.id === e.id);
  if (!state) throw Error("Версия грейда отсутствует");
  if (e.action === "drop") {
    t.looks = looks.filter((l) => l.id !== e.id);
    return;
  }
  const group = e.group && groups.find((g) => g.id === e.group);
  if (e.group && !group) throw Error("Группа грейда отсутствует");
  const ids = [...new Set([...(e.clips ?? []), ...(group ? group.clips : [])])];
  if (!ids.length) throw Error("Выберите клипы или группу");
  for (const id of ids) {
    const c = getClip(id, true),
      v = structuredClone(state.look);
    c.brightness = v.brightness;
    c.contrast = v.contrast;
    c.saturation = v.saturation;
    c.lut = v.lut;
    c.gradeGraph = v.graph;
    const delta = c.source - state.source;
    const shift = <K extends { frame: number }>(points: K[]): K[] => {
      const keys = new Map<number, K>();
      for (const p of points) {
        const frame = Math.max(0, p.frame + delta);
        keys.set(frame, { ...p, frame });
      }
      return [...keys.values()];
    };
    for (const node of c.gradeGraph?.nodes ?? []) {
      if (c.id !== state.clip) delete node.windowTrack;
      for (const key of Object.keys(node.motion ?? {}) as LookParam[])
        node.motion![key] = shift(node.motion![key]!);
    }
    const curves = { ...c.curves };
    for (const k of ["brightness", "contrast", "saturation"] as const) {
      delete curves[k];
      if (v.curves?.[k]) curves[k] = shift(v.curves[k]!);
    }
    c.curves = Object.keys(curves).length ? curves : undefined;
  }
}
