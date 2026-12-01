import { z } from "zod";
import {
  anchorSchema,
  objectBlob,
  safeStudioPath,
  studioScenario,
  studioObject,
} from "./design-game.ts";
import { simScripts, testAction } from "./design-game-capture.ts";
const id = z.string().regex(/^[\w-]{1,96}$/),
  rev = z.number().int().positive(),
  title = z.string().trim().min(1).max(160),
  path = z
    .string()
    .min(1)
    .max(400)
    .refine((v) => {
      try {
        safeStudioPath(v);
        return true;
      } catch {
        return false;
      }
    }),
  base = { object: id, version: id.optional() },
  write = { revision: rev, requestId: id },
  kind = z.enum(["design", "game"]);
const file = objectBlob.extend({ path }),
  size = {
    width: z.number().int().min(128).max(2560).optional(),
    height: z.number().int().min(128).max(2560).optional(),
  };
export const studioRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("editors") }),
  z.strictObject({ action: z.literal("jobs"), object: id.optional() }),
  z.strictObject({
    action: z.literal("open_in"),
    ...base,
    ...write,
    editor: z.enum(["cursor", "code", "zed", "sublime", "folder"]).optional(),
  }),
  z.strictObject({
    action: z.literal("checkin"),
    object: id,
    ...write,
    checkout: z.uuid(),
    summary: z.string().max(320).optional(),
  }),
  z.strictObject({
    action: z.literal("list"),
    kind: kind.optional(),
    trash: z.boolean().optional(),
    published: z.boolean().optional(),
    query: z.string().max(240).optional(),
  }),
  z.strictObject({
    action: z.literal("catalog"),
    group: z.enum([
      "scenarios",
      "templates",
      "systems",
      "skills",
      "craft",
      "games",
    ]),
    id: id.optional(),
    reference: path.optional(),
    query: z.string().max(200).optional(),
    scenario: studioScenario.optional(),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(120).default(48),
  }),
  z.strictObject({
    action: z.literal("create"),
    ...write,
    title,
    scenario: studioScenario,
    template: id.optional(),
    system: id.optional(),
    metadata: studioObject.shape.metadata.optional(),
    brief: z.string().max(8000).optional(),
  }),
  z.strictObject({ action: z.literal("get"), ...base }),
  z.strictObject({
    action: z.literal("read_file"),
    ...base,
    path,
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(150000).default(30000),
  }),
  z.strictObject({
    action: z.literal("write_files"),
    ...base,
    ...write,
    files: z.array(file).max(100),
    deletes: z.array(path).max(100).optional(),
    entry: path.optional(),
    summary: z.string().max(320).optional(),
  }),
  z.strictObject({ action: z.literal("versions"), object: id }),
  z.strictObject({
    action: z.literal("restore_version"),
    object: id,
    version: id,
    ...write,
  }),
  z.strictObject({
    action: z.literal("organize"),
    ...write,
    object: id,
    command: z.enum(["rename", "duplicate", "trash", "restore", "delete"]),
    title: title.optional(),
  }),
  z.strictObject({
    action: z.literal("metadata"),
    ...write,
    object: id,
    title: title.optional(),
    metadata: studioObject.shape.metadata,
  }),
  z.strictObject({
    action: z.literal("status"),
    ...write,
    object: id,
    status: z.enum(["building", "ready", "failed"]),
  }),
  z.strictObject({
    action: z.literal("preview"),
    ...base,
    path: path.optional(),
    seats: z.number().int().min(1).max(4).optional(),
  }),
  z.strictObject({
    action: z.literal("export"),
    ...base,
    format: z.enum(["html", "png", "pdf", "pptx", "zip", "open-design"]),
    ...size,
  }),
  z.strictObject({
    action: z.literal("import"),
    ...write,
    title: title.optional(),
    uploadId: z.uuid().optional(),
    files: z.array(file).max(5000).optional(),
    archive: z.base64().max(50000000).optional(),
  }),
  z.strictObject({
    action: z.literal("import_asset"),
    ...base,
    ...write,
    media: z.uuid(),
    path,
  }),
  z.strictObject({
    action: z.literal("comments"),
    object: id.optional(),
    status: z.enum(["open", "resolved"]).optional(),
  }),
  z.strictObject({
    action: z.literal("comment"),
    ...write,
    anchor: anchorSchema,
    text: z.string().trim().min(1).max(8000),
  }),
  z.strictObject({
    action: z.literal("review"),
    ...write,
    id,
    commentRevision: rev,
    command: z.enum(["resolve", "reopen", "text", "delete"]),
    text: z.string().trim().min(1).max(8000).optional(),
  }),
  z.strictObject({ action: z.literal("validate"), ...base }),
  z.strictObject({
    action: z.literal("simulate"),
    ...base,
    players: z.number().int().min(1).max(4).default(1),
    scripts: simScripts.default("reference"),
    maxTicks: z.number().int().min(1).max(10000).default(6000),
  }),
  z.strictObject({
    action: z.literal("playtest"),
    ...base,
    clients: z.number().int().min(1).max(4).default(1),
    scripts: z.array(z.array(testAction).max(40)).max(4).default([]),
    durationMs: z.number().int().min(0).max(60000).default(900),
    movementThreshold: z.number().min(0).max(100).default(0),
    expectedPhase: z.string().max(60).optional(),
  }),
  z.strictObject({
    action: z.literal("capture_cover"),
    ...base,
    ...write,
    actions: z.array(testAction).max(40).default([]),
    delayMs: z.number().int().min(0).max(10000).default(600),
  }),
  z.strictObject({ action: z.literal("trailer"), ...base, ...write }),
  z.strictObject({
    action: z.literal("job"),
    job: id,
    command: z.enum(["status", "cancel"]).default("status"),
  }),
  z.strictObject({ action: z.literal("publish"), ...base, ...write }),
  z.strictObject({
    action: z.literal("import_result"),
    artifact: z.uuid(),
    ...write,
  }),
  z.strictObject({
    action: z.literal("handoff"),
    object: id,
    comments: z.boolean().optional(),
  }),
]);
export type StudioRequest = z.output<typeof studioRequest>;
