import { z } from "zod";
import {
  inputNode,
  channelNames,
  blendModes,
  emptyGraph,
  validateGradeGraph,
  gradePointList,
  reconcilePointIds,
  type GradeChannel,
  type Point,
  type GradeNode,
  type GradeGraph,
} from "./grade-graph.ts";
import type { Clip } from "./model.ts";
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
  unit = z.number().min(0).max(1),
  signed = z.number().min(-1).max(1);
const point = z.tuple([unit, unit]),
  wheel = z.tuple([signed, signed, signed, signed]),
  name = z.string().trim().min(1).max(80);
const channels = z
  .partialRecord(z.enum(channelNames), z.array(point).min(2).max(64))
  .superRefine((curves, ctx) => {
    for (const [ch, p] of Object.entries(curves)) {
      if (
        p[0][0] !== 0 ||
        p.at(-1)![0] !== 1 ||
        p.some((v, i) => i > 0 && v[0] <= p[i - 1][0])
      )
        ctx.addIssue({
          code: "custom",
          message: "Точки должны идти по X от 0 до 1",
        });
      if (ch.startsWith("hue") && p[0][1] !== p.at(-1)![1])
        ctx.addIssue({
          code: "custom",
          message: "Края диапазона Hue должны совпадать",
        });
    }
  });
const qualifier = z
  .strictObject({
    hue: unit,
    width: unit,
    hueSoft: unit,
    satMin: unit,
    satMax: unit,
    lumMin: unit,
    lumMax: unit,
    soft: unit,
    invert: z.boolean(),
  })
  .refine(
    (q) => q.satMin <= q.satMax && q.lumMin <= q.lumMax,
    "Нижняя граница должна быть меньше верхней",
  );
const win = z.strictObject({
  shape: z.enum(["rect", "ellipse"]),
  x: z.number().min(-1).max(2),
  y: z.number().min(-1).max(2),
  width: z.number().min(0.005).max(3),
  height: z.number().min(0.005).max(3),
  rotation: z.number().min(-180).max(180),
  feather: unit,
  invert: z.boolean(),
});
const correction = z
  .strictObject({
    lift: wheel,
    gamma: wheel,
    gain: wheel,
    offset: wheel,
    temperature: signed,
    tint: signed,
    contrast: z.number().min(0).max(4),
    pivot: unit,
    saturation: z.number().min(0).max(4),
    curves: channels,
    pointIds: z.partialRecord(z.enum(channelNames), z.array(id).min(2).max(64)),
    lut: id.nullable(),
    qualifier: qualifier.nullable(),
    window: win.nullable(),
  })
  .partial();
const nodeKind = z.enum(["serial", "parallel", "layer"]),
  blend = z.enum(
    blendModes as [
      "normal",
      "multiply",
      "screen",
      "overlay",
      "add",
      "difference",
    ],
  );
const nodeFields = {
  motion:z.partialRecord(z.enum(["strength","windowX","windowY","windowWidth","windowHeight","windowRotation","windowFeather"]),z.array(z.strictObject({frame:z.number().int().nonnegative(),value:z.number().finite()})).max(256)).optional(),
  windowTrack:id.optional(),
  name,
  bypass: z.boolean(),
  strength: unit,
  blend,
  correction,
  position: point,
};
export const gradeGraphSchema = z
  .strictObject({
    version: z.literal(1),
    output: id,
    bypass: z.boolean().optional(),
    nodes: z
      .array(
        z
          .strictObject({ ...nodeFields })
          .partial()
          .extend({
            id,
            kind: nodeKind,
            name,
            inputs: z.array(id).min(1).max(9),
          }),
      )
      .max(32),
  })
  .superRefine((g, ctx) => {
    try {
      validateGradeGraph(g);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: (e as Error).message });
    }
  });
export const gradeOp = z.strictObject({
  op: z.literal("grade"),
  clip: id,
  edit: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("add"),
      id,
      after: id,
      kind: z.literal("serial").default("serial"),
      name,
    }),
    z.strictObject({
      action: z.literal("branch"),
      id,
      after: id,
      mixer: id,
      kind: z.enum(["parallel", "layer"]),
      name,
    }),
    z.strictObject({
      action: z.literal("connect"),
      id,
      inputs: z.array(id).min(1).max(9),
    }),
    z.strictObject({
      action: z.literal("set"),
      id,
      patch: z.strictObject(nodeFields).partial(),
    }),
    z.strictObject({ action: z.literal("duplicate"), id, newId: id }),
    z.strictObject({ action: z.literal("remove"), id }),
    z.strictObject({
      action: z.literal("move"),
      id,
      direction: z.enum(["up", "down"]),
    }),
    z.strictObject({
      action: z.literal("point"),
      id,
      channel: z.enum(channelNames),
      point: id,
      mode: z.enum(["add", "move", "delete"]),
      x: unit.optional(),
      y: unit.optional(),
    }),
    z.strictObject({ action: z.literal("output"), id }),
    z.strictObject({ action: z.literal("bypass"), value: z.boolean() }),
    z.strictObject({ action: z.literal("replace"), graph: gradeGraphSchema }),
  ]),
});
export type GradeOperation = z.infer<typeof gradeOp>;
export function editGrade(clip: Clip, edit: GradeOperation["edit"]) {
  const g: GradeGraph = structuredClone(clip.gradeGraph ?? emptyGraph());
  const get = (id: string) => {
    const n = g.nodes.find((n) => n.id === id);
    if (!n) throw Error("Узел не найден: " + id);
    return n;
  };
  const rewire = (from: string, to: string, exclude: string[] = []) => {
    for (const n of g.nodes)
      if (!exclude.includes(n.id))
        n.inputs = n.inputs.map((id) => (id === from ? to : id));
    if (g.output === from) g.output = to;
  };
  const serial = (id: string, name: string, from: string): GradeNode => ({
    id,
    name,
    kind: "serial",
    inputs: [from],
  });
  switch (edit.action) {
    case "replace":
      return edit.graph;
    case "add": {
      if (edit.after !== inputNode) get(edit.after);
      rewire(edit.after, edit.id);
      g.nodes.push(serial(edit.id, edit.name, edit.after));
      break;
    }
    case "branch": {
      const prev = get(edit.after),
        base = prev.inputs[0];
      rewire(prev.id, edit.mixer);
      g.nodes.push(serial(edit.id, edit.name, base), {
        id: edit.mixer,
        name: edit.kind === "layer" ? "Layer Mixer" : "Parallel Mixer",
        kind: edit.kind,
        inputs: [base, prev.id, edit.id],
      });
      break;
    }
    case "connect":
      get(edit.id).inputs = edit.inputs;
      break;
    case "set": {
      const n = get(edit.id),
        { correction, ...fields } = edit.patch;
      Object.assign(n, fields);
      if (correction) {
        const next = { ...n.correction, ...correction };
        if (correction.curves) {
          const channels = Object.entries(correction.curves) as [
            GradeChannel,
            Point[],
          ][];
          // A legacy empty object resets all curves. A named channel patch is local.
          next.curves = channels.length
            ? { ...n.correction?.curves, ...correction.curves }
            : {};
          next.pointIds = channels.length
            ? { ...n.correction?.pointIds, ...correction.pointIds }
            : {};
          if (!channels.length)
            for (const ch of channelNames) {
              const old = gradePointList(n, ch);
              if (n.correction?.curves?.[ch])
                next.pointIds[ch] = [old[0].id, old.at(-1)!.id];
            }
          for (const [ch, pts] of channels)
            next.pointIds[ch] =
              correction.pointIds?.[ch] ?? reconcilePointIds(n, ch, pts);
        }
        n.correction = next;
      }
      break;
    }
    case "duplicate": {
      const n = structuredClone(get(edit.id));
      n.id = edit.newId;
      n.name = (n.name + " · копия").slice(0, 80);
      if (n.kind === "serial") {
        n.inputs = [edit.id];
        rewire(edit.id, n.id);
      } else {
        if (g.output === edit.id) g.output = n.id;
      }
      g.nodes.push(n);
      break;
    }
    case "remove": {
      const n = get(edit.id);
      for (const mixer of g.nodes.filter(
        (x) => x.kind !== "serial" && x.inputs.slice(1).includes(n.id),
      )) {
        mixer.inputs = [
          mixer.inputs[0],
          ...mixer.inputs.slice(1).filter((v) => v !== n.id),
        ];
        if (mixer.inputs.length === 1) {
          rewire(mixer.id, mixer.inputs[0]);
          g.nodes = g.nodes.filter((x) => x.id !== mixer.id);
        }
      }
      rewire(n.id, n.inputs[0]);
      g.nodes = g.nodes.filter((x) => x.id !== n.id);
      break;
    }
    case "move": {
      const n = get(edit.id),
        mixer = g.nodes.find(
          (x) => x.kind !== "serial" && x.inputs.slice(1).includes(n.id),
        );
      if (mixer) {
        const i = mixer.inputs.indexOf(n.id),
          j = i + (edit.direction === "up" ? -1 : 1);
        if (j < 1 || j >= mixer.inputs.length)
          throw Error("Слой уже на краю микшера");
        [mixer.inputs[i], mixer.inputs[j]] = [mixer.inputs[j], mixer.inputs[i]];
      } else {
        const earlier =
          edit.direction === "up"
            ? g.nodes.find((x) => x.id === n.inputs[0])
            : n;
        const later =
          edit.direction === "up"
            ? n
            : g.nodes.find((x) => x.inputs[0] === n.id);
        if (
          !earlier ||
          !later ||
          earlier.kind !== "serial" ||
          later.kind !== "serial" ||
          g.nodes.filter((v) => v.inputs.includes(earlier.id)).length !== 1
        )
          throw Error(
            "Перестановка возможна внутри последовательной цепи или микшера",
          );
        const src = earlier.inputs[0];
        rewire(later.id, earlier.id, [earlier.id, later.id]);
        earlier.inputs = [later.id];
        later.inputs = [src];
      }
      break;
    }
    case "point": {
      const n = get(edit.id),
        ch = edit.channel;
      if (n.kind !== "serial")
        throw Error("Цветовые точки редактируются на узле коррекции");
      const pts = gradePointList(n, ch),
        i = pts.findIndex((p) => p.id === edit.point);
      if (edit.mode === "add") {
        if (
          i >= 0 ||
          pts.length >= 64 ||
          edit.x === undefined ||
          edit.y === undefined ||
          edit.x <= 0 ||
          edit.x >= 1
        )
          throw Error(
            "Новая точка требует свободный ID и координаты внутри кривой",
          );
        pts.push({ id: edit.point, x: edit.x, y: edit.y });
      } else {
        if (i < 0) throw Error("Не найдена точка " + edit.point);
        const end = i === 0 || i === pts.length - 1;
        if (edit.mode === "delete") {
          if (end) throw Error("Нельзя удалить конец кривой");
          pts.splice(i, 1);
        } else {
          if (edit.x === undefined && edit.y === undefined)
            throw Error("Для перемещения укажите X или Y");
          if (
            edit.x !== undefined &&
            ((end && edit.x !== pts[i].x) ||
              (!end && (edit.x <= 0 || edit.x >= 1)))
          )
            throw Error("Координаты X концов кривой фиксированы");
          pts[i] = { ...pts[i], x: edit.x ?? pts[i].x, y: edit.y ?? pts[i].y };
          if (end && ch.startsWith("hue"))
            pts[i === 0 ? pts.length - 1 : 0].y = pts[i].y;
        }
      }
      pts.sort((a, b) => a.x - b.x);
      if (pts.some((p, i) => i && p.x === pts[i - 1].x))
        throw Error("В этой координате X уже есть точка");
      n.correction = {
        ...n.correction,
        curves: {
          ...n.correction?.curves,
          [ch]: pts.map((p) => [p.x, p.y] as Point),
        },
        pointIds: { ...n.correction?.pointIds, [ch]: pts.map((p) => p.id) },
      };
      break;
    }
    case "output":
      g.output = edit.id;
      break;
    case "bypass":
      g.bypass = edit.value;
      break;
  }
  return validateGradeGraph(g);
}
