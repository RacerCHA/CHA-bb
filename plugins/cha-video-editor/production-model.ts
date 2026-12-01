import { z } from "zod";
import registry from "./vendor/openmotion-production/registry.json" with { type: "json" };
export { registry };
const id = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,95}$/)
  .refine((v) => !["constructor", "__proto__", "prototype"].includes(v));
const title = z.string().trim().min(1).max(200);
const note = z.string().max(10000);
const frame = z.number().int().nonnegative().max(5184000);
export const spanSchema = z
  .strictObject({ media: z.uuid(), first: frame, last: frame })
  .refine((s) => s.last > s.first, "Out должен быть позже In");
export type SourceSpan = z.infer<typeof spanSchema>;
const directions = z.enum(["brief", "recreate", "fromTemplate", "toTemplate"]);
const shotSchema = z.object({
  id,
  source: spanSchema,
  reference: spanSchema.optional(),
  text: note,
  movement: note,
  accent: note,
  pause: note,
  sound: note,
});
export type Shot = z.infer<typeof shotSchema>;
const board = z.object({
  id,
  name: title,
  brief: note,
  route: directions,
  shots: z.array(shotSchema).max(500),
  sequence: id.optional(),
  fps: z.number().positive(),
  reference: z.array(spanSchema).max(100),
  origin: z.string().optional(),
});
const word = z.object({
  id: id.optional(),
  text: note,
  start: z.number().nonnegative(),
  end: z.number().positive(),
});
const segment = z.object({
  id,
  text: note,
  start: z.number().nonnegative().optional(),
  end: z.number().positive().optional(),
  speaker: z.string().max(100).optional(),
  words: z.array(word).max(10000).optional(),
});
const edition = z.object({
  id,
  media: z.uuid(),
  language: z.string().min(2).max(35),
  revision: z.number().int(),
  parent: id.optional(),
  original: z.array(segment).max(20000),
  segments: z.array(segment).max(20000),
  manual: z.array(id),
  model: z.string(),
  createdAt: z.number(),
});
export type Edition = z.infer<typeof edition>;
const resource = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("media"),
    media: z.uuid(),
    frame: frame.optional(),
  }),
  z.object({ kind: z.literal("text"), text: note }),
  z.object({ kind: z.literal("html"), html: z.string().max(2_000_000) }),
  z.object({
    kind: z.literal("sequence"),
    sequence: id,
    revision: z.number().int().positive(),
  }),
  z.object({ kind: z.literal("job"), job: z.uuid() }),
]);
export const candidate = z.object({
  id,
  title,
  resource,
  snapshot: z.string().max(64000000).optional(),
  status: z.enum(["proposed", "chosen", "rejected"]),
});
const stepState = z.object({
  id,
  notes: note,
  prompt: note.optional(),
  candidates: z.array(candidate).max(200),
  bindings: z.record(id, z.array(id)).optional(),
});
const scenario = z.object({
  id,
  scenario: id,
  name: title,
  brief: z.record(z.string().max(100), note),
  current: id,
  steps: z.array(stepState),
  createdAt: z.number(),
});
export type ScenarioRun = z.infer<typeof scenario>;
export const productionState = z.object({
  references: z
    .array(
      z.object({
        media: z.uuid(),
        url: z.url().max(3000),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        bytes: z.number().int().positive(),
      }),
    )
    .max(10000)
    .optional(),
  boards: z.array(board).max(300),
  editions: z.array(edition).max(1000),
  runs: z.array(scenario).max(200),
  origin: z
    .object({
      project: z.uuid(),
      revision: z.number().int(),
      sequence: id,
      platform: id,
      aspect: z.string(),
    })
    .optional(),
});
export type ProductionState = z.infer<typeof productionState>;
export const emptyProduction = (): ProductionState => ({
  boards: [],
  editions: [],
  runs: [],
});
const language = z.string().min(2).max(35);
const read = z.object({
  action: z.literal("read"),
  board: id.optional(),
  edition: id.optional(),
  run: id.optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(1000).default(200),
});
const revision = z.number().int().positive(),
  token = z.string().min(1).max(120);
const mut = { revision, requestId: token };
export const productionRequest = z.discriminatedUnion("action", [
  read,
  z.object({ action: z.literal("registry") }),
  z.strictObject({
    action: z.literal("referenceLink"),
    ...mut,
    url: z.url().max(3000),
  }),
  z.strictObject({
    action: z.literal("board"),
    ...mut,
    id,
    name: title,
    brief: note,
    route: directions,
    sources: z.array(spanSchema).max(100).default([]),
    scenes: z
      .array(
        z.strictObject({
          text: note,
          duration: frame.min(1),
          movement: note.optional(),
          accent: note.optional(),
          sound: note.optional(),
          pause: note.optional(),
        }),
      )
      .min(1)
      .max(100)
      .optional(),
    reference: z.array(spanSchema).max(100).default([]),
    detect: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("templateBoard"),
    ...mut,
    id,
    name: title,
    template: board,
    sources: z.array(spanSchema).max(500).optional(),
  }),
  z.strictObject({
    action: z.literal("captureBoard"),
    ...mut,
    id,
    name: title,
    brief: note,
  }),
  z.strictObject({
    action: z.literal("shot"),
    ...mut,
    board: id,
    id,
    patch: shotSchema.omit({ id: true }).partial(),
  }),
  z.strictObject({
    action: z.literal("order"),
    ...mut,
    board: id,
    shots: z.array(id).min(1),
  }),
  z.strictObject({
    action: z.literal("assemble"),
    ...mut,
    board: id,
    sequence: id.optional(),
  }),
  z.strictObject({
    action: z.literal("compare"),
    revision,
    board: id,
    shot: id,
    at: frame.default(0),
    last: frame.optional(),
  }),
  z.strictObject({
    action: z.literal("transcriptImport"),
    ...mut,
    id,
    media: z.uuid(),
    language,
    format: z.enum(["txt", "json", "srt", "vtt", "gigaam"]),
    content: z.string().max(2_000_000).default(""),
  }),
  z.strictObject({
    action: z.literal("transcriptEdit"),
    ...mut,
    id,
    segment: id,
    patch: segment.omit({ id: true }).partial(),
  }),
  z.strictObject({
    action: z.literal("translate"),
    ...mut,
    id,
    from: id,
    language,
    texts: z
      .array(z.object({ id, text: note }))
      .min(1)
      .max(20000),
  }),
  z.strictObject({
    action: z.literal("captionMap"),
    ...mut,
    editions: z.array(id).min(1).max(100),
    track: id,
    language,
    clips: z.array(id).optional(),
  }),
  z.strictObject({
    action: z.literal("phrases"),
    ...mut,
    id,
    name: title,
    selections: z
      .array(z.strictObject({ edition: id, segment: id }))
      .min(1)
      .max(500),
  }),
  z.strictObject({
    action: z.literal("transcriptExport"),
    revision,
    id,
    format: z.enum(["txt", "json", "srt", "vtt"]),
  }),
  z.strictObject({
    action: z.literal("prepareStep"),
    revision,
    run: id,
    step: id,
  }),
  z.strictObject({
    action: z.literal("scenarioStart"),
    ...mut,
    id,
    scenario: id,
    name: title,
    brief: z.record(z.string().max(100), note),
  }),
  z.strictObject({
    action: z.literal("scenarioStep"),
    ...mut,
    run: id,
    step: id,
    notes: note.optional(),
    prompt: note.optional(),
    brief: z.record(z.string().max(100), note).optional(),
    candidate: candidate.omit({ status: true, snapshot: true }).optional(),
    select: id.optional(),
    reject: id.optional(),
  }),
  z.strictObject({
    action: z.literal("scenarioExport"),
    revision,
    run: id,
    steps: z.array(id).optional(),
    single: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("platform"),
    ...mut,
    platform: id,
    name: title,
    aspect: z.enum(["16:9", "9:16", "1:1", "4:5"]),
    shortEdge: z.number().int().min(64).max(2160).optional(),
    cover: z.boolean().default(true),
  }),
  z.strictObject({
    action: z.literal("reframe"),
    ...mut,
    cover: z.boolean().default(true),
    adaptMotion: z.boolean().default(true),
  }),
  z.strictObject({ action: z.literal("boardExport"), revision, board: id }),
  z.strictObject({
    action: z.literal("manage"),
    ...mut,
    mode: z.enum(["rename", "duplicate", "trash", "restore"]),
    name: title.optional(),
  }),
]);
export type ProductionRequest = z.infer<typeof productionRequest>;
