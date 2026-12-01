import { rateOf, rescale, type Timebase } from "./timebase.ts";
import { z } from "zod";
import type { Media, Project } from "./model.ts";

const key = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((v) => !["constructor", "prototype", "__proto__"].includes(v));
const name = z.string().trim().min(1).max(160);
const field = z.string().trim().max(160);
const metadata = z.strictObject({
  reel: field.optional(),
  bin: key.nullable().optional(),
  tags: z.array(name).max(64).optional(),
  scene: field.optional(),
  shot: field.optional(),
  take: field.optional(),
  camera: field.optional(),
});
export const poolFilter = z.strictObject({
  query: field.optional(),
  kind: z.enum(["video", "audio", "image", "subclip"]).optional(),
  tag: field.optional(),
  scene: field.optional(),
  shot: field.optional(),
  take: field.optional(),
  camera: field.optional(),
  offline: z.boolean().optional(),
  bin: key.optional(),
});
export type PoolFilter = z.infer<typeof poolFilter>;
export type PoolMeta = z.infer<typeof metadata>;
export type PoolBin = {
  id: string;
  name: string;
  parent: string | null;
  filter?: PoolFilter;
};
export type Subclip = {
  id: string;
  name: string;
  media: string;
  first: number;
  last: number;
  num: number;
  den: number;
  startFrame: number;
  dropFrame: boolean;
};
export type PoolCatalog = {
  creative?:import('./creative-library-model.ts').CreativeLibraryState;
  production?:import("./production-model.ts").ProductionState;
  bins: PoolBin[];
  items: Record<string, PoolMeta>;
  subclips: Subclip[];
};
export const emptyCatalog = (): PoolCatalog => ({
  bins: [],
  items: {},
  subclips: [],
});
const pos = z
  .number()
  .int()
  .min(0)
  .max(2 ** 43);
export const poolEdit = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("bin"),
    id: key,
    name,
    parent: key.nullable().optional(),
    filter: poolFilter.optional(),
  }),
  z.strictObject({ op: z.literal("removeBin"), id: key }),
  z.strictObject({
    op: z.literal("metadata"),
    ids: z.array(key).min(1).max(1000),
    patch: metadata,
  }),
  z.strictObject({
    op: z.literal("subclip"),
    id: key,
    name,
    media: key,
    first: pos,
    last: pos,
    bin: key.optional(),
  }),
  z.strictObject({ op: z.literal("removeSubclip"), id: key }),
]);
export type PoolEdit = z.infer<typeof poolEdit>;
export function nativeRate(m: Media, p: Project) {
  const rate = (m as Media & { sourceTimebase?: Timebase }).sourceTimebase;
  return rate ?? { ...rateOf(p.timeline), startFrame: 0, dropFrame: false };
}
export function editCatalog(p: Project, inputs: unknown, restoredClocks?: ReadonlyMap<string,Timebase>) {
  const c = structuredClone(p.catalog ?? emptyCatalog());
  for (const op of z.array(poolEdit).min(1).max(256).parse(inputs)) {
    const bin = (id: string) => {
      const b = c.bins.find((b) => b.id === id);
      if (!b) throw Error("Корзина не найдена");
      return b;
    };
    const folder = (id: string) => {
      if (bin(id).filter) throw Error("Умная корзина заполняется по условию");
    };
    const sub = (id: string) => c.subclips.find((s) => s.id === id);
    const media = (id: string) => p.media.find((m) => m.id === id);
    if (op.op === "bin") {
      const old = c.bins.find((b) => b.id === op.id);
      if (!old && (sub(op.id) || media(op.id)))
        throw Error("Идентификатор занят");
      const parent =
        op.parent === undefined ? (old?.parent ?? null) : op.parent;
      if (parent) folder(parent);
      for (let id = parent; id; id = bin(id).parent)
        if (id === op.id) throw Error("Цикл вложенных корзин");
      if (op.filter && c.bins.some((b) => b.parent === op.id))
        throw Error("Сначала переместите вложенные корзины");
      if (op.filter && Object.values(c.items).some((m) => m.bin === op.id))
        throw Error("Сначала переместите медиа из корзины");
      if (op.filter?.bin) folder(op.filter.bin);
      const value = {
        ...old,
        id: op.id,
        name: op.name,
        parent,
        ...(op.filter && { filter: op.filter }),
      };
      if (old) Object.assign(old, value);
      else c.bins.push(value);
    } else if (op.op === "removeBin") {
      const b = bin(op.id);
      for (const child of c.bins) {
        if (child.parent === b.id) child.parent = b.parent;
        if (child.filter?.bin === b.id) delete child.filter.bin;
      }
      for (const m of Object.values(c.items))
        if (m.bin === b.id) m.bin = b.parent;
      c.bins = c.bins.filter((x) => x.id !== b.id);
    } else if (op.op === "metadata") {
      if (op.patch.bin) folder(op.patch.bin);
      for (const id of op.ids) {
        if (!sub(id) && !media(id)) throw Error("Объект медиатеки не найден");
        c.items[id] = {
          ...c.items[id],
          ...op.patch,
          ...(op.patch.tags && { tags: [...new Set(op.patch.tags)] }),
        };
      }
    } else if (op.op === "subclip") {
      const m = media(op.media);
      if (!m || m.kind === "image")
        throw Error("Субклипу нужен источник с длительностью");
      const old = sub(op.id);
      if (!old && (media(op.id) || c.bins.some((b) => b.id === op.id)))
        throw Error("Идентификатор занят");
      // Sound-only and older media have no native video clock. Keep the clock
      // in which these source marks were created, including archive restores.
      const saved = old?.media === m.id ? old : restoredClocks?.get(op.id);
      const rate = m.sourceTimebase ?? (saved
        ? {num:saved.num,den:saved.den,startFrame:saved.startFrame,dropFrame:saved.dropFrame}
        : nativeRate(m, p));
      if (
        op.first >= op.last ||
        op.last > Math.ceil((m.seconds * rate.num) / rate.den - 1e-6)
      )
        throw Error("Диапазон субклипа выходит за границы источника");
      if (op.bin) folder(op.bin);
      const s = {
        id: op.id,
        name: op.name,
        media: m.id,
        first: op.first,
        last: op.last,
        ...rate,
      };
      if (old) Object.assign(old, s);
      else c.subclips.push(s);
      if (op.bin) c.items[s.id] = { ...c.items[s.id], bin: op.bin };
    } else {
      if (!sub(op.id)) throw Error("Субклип не найден");
      c.subclips = c.subclips.filter((s) => s.id !== op.id);
      delete c.items[op.id];
    }
  }
  return c;
}
export function subclipRange(s: Subclip, fps: number) {
  const first = rescale(s.first, s, fps);
  return {
    first,
    last: Math.max(first + 1, rescale(s.last, s, fps)),
    cursor: first,
  };
}
export function poolRows(
  p: Project,
  filter: PoolFilter = {},
  offline: Record<string, string> = {},
) {
  const c = p.catalog ?? emptyCatalog();
  const assets = new Map(p.media.map((m) => [m.id, m]));
  const rows = [
    ...p.media.map((m) => ({
      id: m.id,
      name: m.name,
      m,
      sub: undefined as Subclip | undefined,
    })),
    ...c.subclips.map((s) => ({
      id: s.id,
      name: s.name,
      m: assets.get(s.media)!,
      sub: s,
    })),
  ];
  const tidy = (s?: string) => s?.normalize("NFKC").toLocaleLowerCase() ?? "";
  return rows.filter((row) => {
    const m = row.m;
    if (!m) return false;
    const meta = { ...c.items[m.id], ...c.items[row.id] };
    if (filter.bin) {
      let b = meta.bin,
        found = false;
      while (b) {
        if (b === filter.bin) {
          found = true;
          break;
        }
        b = c.bins.find((n) => n.id === b)?.parent;
      }
      if (!found) return false;
    }
    if (
      filter.kind &&
      (filter.kind === "subclip" ? !row.sub : filter.kind !== m.kind)
    )
      return false;
    if (
      filter.offline !== undefined &&
      Boolean(offline[m.id]) !== filter.offline
    )
      return false;
    if (filter.tag && !meta.tags?.some((t) => tidy(t) === tidy(filter.tag)))
      return false;
    for (const k of ["scene", "shot", "take", "camera"] as const)
      if (filter[k] && tidy(meta[k]) !== tidy(filter[k])) return false;
    const words = tidy(filter.query).trim().split(/\s+/).filter(Boolean);
    const hay = tidy(
      [
        row.name,
        m.name,
        meta.scene,
        meta.shot,
        meta.take,
        meta.camera,
        meta.reel,
        ...(meta.tags ?? []),
      ].join(" "),
    );
    return words.every((w) => hay.includes(w));
  });
}
