import { z } from "zod";

export const creativeId = z.string().min(1).max(220);
const text = z.string().max(4000),
  name = z.string().trim().min(1).max(160);
export const rgbHex = z.string().regex(/^#[0-9a-f]{6}$/i);
const material = z.object({
  name,
  url: z.string().max(2048).optional(),
  media: z.uuid().optional(),
  description: text.optional(),
});
export const brandStyleSchema = z.object({
  background: rgbHex,
  foreground: rgbHex,
  primary: rgbHex,
  onPrimary: rgbHex,
  surface: rgbHex,
  headingFont: name,
  bodyFont: name,
  radius: z.string().max(48).default("0px"),
  gradient: z.string().max(600).default("none"),
});
export const brandSchema = z.object({
  id: creativeId,
  name,
  version: z.number().int().positive(),
  style: brandStyleSchema,
  palette: z.array(rgbHex).max(48),
  spacing: z.array(z.string().max(100)).max(48),
  hierarchy: z.array(text).max(96),
  materials: z.array(material).max(96),
  components: z.array(text).max(128),
  rules: z.array(text).max(128),
  sources: z
    .array(
      z.object({
        label: name,
        url: z.string().max(2048),
        license: text.optional(),
      }),
    )
    .max(96),
  logo: z.uuid().optional(),
  catalogId: creativeId.optional(),
  parentVersion: z.number().int().positive().optional(),
});
export type Brand = z.infer<typeof brandSchema>;
export const packageSchema = z.object({
  id: creativeId,
  name,
  version: z.string().max(100),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  archive: z.string().max(24 * 1024 * 1024),
  origin: text,
  parent: creativeId.optional(),
});
export type MotionPackage = z.infer<typeof packageSchema>;
const jobKinds = z.enum(["image", "video", "speech", "music", "sfx"]);
export const generationSchema = z.strictObject({
  kind: jobKinds,
  provider: creativeId,
  model: creativeId,
  prompt: z.string().trim().min(1).max(6000),
  refs: z.array(z.uuid()).max(8).default([]),
  width: z.number().int().min(64).max(4096).default(640),
  height: z.number().int().min(64).max(4096).default(360),
  seconds: z.number().min(0.1).max(120).default(4),
  voice: name.optional(),
  speed: z.number().min(0.5).max(2).default(1),
  seed: z.number().int().min(1).max(2147483646).default(1),
  style: z
    .enum(["pulse", "ambient", "impact", "whoosh", "click", "riser", "rain"])
    .default("pulse"),
  parent: z.uuid().optional(),
  options: z
    .record(
      z.string().regex(/^[a-zA-Z][\w.-]{0,63}$/),
      z.union([z.string().max(300), z.number().finite(), z.boolean()]),
    )
    .refine((v) => Object.keys(v).length <= 32)
    .optional(),
});
export type Generation = z.infer<typeof generationSchema>;
export const creativeStateSchema = z.object({
  modelDefaults: z.partialRecord(jobKinds,z.object({provider:creativeId,model:creativeId})).optional(),
  remoteCatalogs: z
    .array(
      z.object({
        version: z.string().max(150),
        sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        data: z.string().max(3000000),
        count: z.number().int().max(1000),
        origin: z.string().url(),
      }),
    )
    .max(4)
    .default([]),
  packages: z.array(packageSchema).max(128),
  brands: z.array(brandSchema).max(512),
  versions: z
    .array(
      z.object({
        label: name.optional(),
        archived: z.boolean().optional(),
        id: z.uuid(),
        family: z.uuid(),
        version: z.number().int().positive(),
        media: z.uuid(),
        job: z.uuid().optional(),
        created: z.string().max(80),
        source: text,
        spec: generationSchema.optional(),
        parent: z.uuid().optional(),
      }),
    )
    .max(10000),
  pins: z
    .array(z.object({ id: creativeId, version: z.string().max(128) }))
    .max(1000),
  assignments: z
    .record(
      z.string().max(96),
      z.object({
        brand: creativeId,
        version: z.number().int(),
        values: z.record(z.string().max(100), z.string().max(700)),
      }),
    )
    .default({}),
});
export type CreativeLibraryState = z.infer<typeof creativeStateSchema>;
export const emptyCreative = (): CreativeLibraryState => ({
  remoteCatalogs: [],
  packages: [],
  brands: [],
  versions: [],
  pins: [],
  assignments: {},
});
const rev = z.number().int().positive(),
  frame = z.number().int().nonnegative().max(5184000);
export const creativeAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("search"),
    query: z.string().max(300).default(""),
    group: z.string().max(80).optional(),
    mode: z.string().max(80).optional(),
    collection: creativeId.optional(),
    limit: z.number().int().min(1).max(100).default(32),
    offset: z.number().int().nonnegative().default(0),
  }),
  z.strictObject({
    action: z.literal("get"),
    id: creativeId,
    version: z.string().max(128).optional(),
    file: z.string().max(700).optional(),
  }),
  z.strictObject({
    action: z.literal("recommend"),
    id: creativeId.optional(),
    query: z.string().max(300).default(""),
    limit: z.number().int().min(1).max(40).default(8),
  }),
  z.strictObject({
    action: z.literal("shelf"),
    query: z.string().max(240).default(""),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(100).default(40),
  }),
  z.strictObject({
    action: z.literal("adoptVersion"),
    revision: rev,
    from: z.uuid(),
    version: z.uuid(),
  }),
  z.strictObject({
    action: z.literal("versionEdit"),
    revision: rev,
    id: z.uuid(),
    name: name.optional(),
    archived: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("assetImport"),
    revision: rev,
    name,
    url: z.string().url().max(2048),
    parent: z.uuid().optional(),
  }),
  z.strictObject({
    action: z.literal("brandRemove"),
    revision: rev,
    id: creativeId,
    version: z.number().int().positive(),
  }),
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("providers") }),
  z.strictObject({action:z.literal("modelDefault"),revision:rev,kind:jobKinds,provider:creativeId.nullable()}),
  z.strictObject({ action: z.literal("catalogSync"), revision: rev }),
  z.strictObject({
    action: z.literal("fontApply"),
    revision: rev,
    id: creativeId,
    version: z.string().max(128),
    clip: creativeId,
    layer: creativeId.optional(),
  }),
  z.strictObject({
    action: z.literal("pin"),
    revision: rev,
    id: creativeId,
    version: z.string().max(128),
  }),
  z.strictObject({
    action: z.literal("packageImport"),
    revision: rev,
    data: z
      .string()
      .max(24 * 1024 * 1024)
      .optional(),
    catalogId: creativeId.optional(),
  }),
  z.strictObject({
    action: z.literal("packageCreate"),
    revision: rev,
    name,
    version: z.string().max(72),
    description: text,
    clip: creativeId.optional(),
    motion: z.string().max(200000).optional(),
    design: z.string().max(200000).optional(),
    brand: creativeId.optional(),
    brandVersion: z.number().int().positive().optional(),
    license: name.default("Project owner"),
  }),
  z.strictObject({
    action: z.literal("packageDerive"),
    revision: rev,
    id: creativeId,
    name,
    version: z.string().max(72),
    motion: z.string().max(200000),
    design: z.string().max(200000),
  }),
  z.strictObject({ action: z.literal("packageVerify"), id: creativeId }),
  z.strictObject({
    action: z.literal("apply"),
    revision: rev,
    id: creativeId,
    version: z.string().max(128).optional(),
    track: creativeId.optional(),
    start: frame.default(0),
    duration: frame.positive().optional(),
  }),
  z.strictObject({
    action: z.literal("brandImport"),
    revision: rev,
    id: creativeId,
  }),
  z.strictObject({
    action: z.literal("brandSave"),
    revision: rev,
    brand: brandSchema,
  }),
  z.strictObject({
    action: z.literal("brandExtract"),
    revision: rev,
    url: z.string().url().max(2000),
    name,
  }),
  z.strictObject({
    action: z.literal("brandStudy"),
    revision: rev,
    id: creativeId,
    version: z.number().int().positive(),
    name: name.optional(),
  }),
  z.strictObject({
    action: z.literal("brandApply"),
    revision: rev,
    id: creativeId,
    version: z.number().int().positive(),
    clips: z.array(creativeId).min(1).max(5000).optional(),
    layers: z.record(creativeId, z.array(creativeId).max(500)).optional(),
  }),
  z.strictObject({
    action: z.literal("submit"),
    revision: rev,
    requestId: z.uuid(),
    spec: generationSchema,
  }),
  z.strictObject({ action: z.literal("status"), id: z.uuid() }),
  z.strictObject({ action: z.literal("cancel"), id: z.uuid() }),
  z.strictObject({ action: z.literal("save"), revision: rev, id: z.uuid() }),
  z.strictObject({ action: z.literal("uses"), media: z.uuid() }),
  z.strictObject({
    action: z.literal("assign"),
    revision: rev,
    media: z.uuid(),
    clip: creativeId,
  }),
  z.strictObject({
    action: z.literal("place"),
    revision: rev,
    media: z.uuid(),
    track: creativeId,
    start: frame,
    source: frame.default(0),
    duration: frame.positive().optional(),
  }),
  z.strictObject({
    action: z.literal("content"),
    media: z.uuid(),
    type: z.enum(["frame", "audio"]),
    frame,
    seconds: z.number().min(0.05).max(20).default(2),
  }),
]);
export type CreativeAction = z.infer<typeof creativeAction>;
