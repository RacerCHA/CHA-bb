import {captionWriter} from "./motion-captions.ts";
import { motionSnap } from "./motion-spacing.ts";
import { reframeMotion } from "./motion-canvas.ts";
import { analyzeMotionBeats } from "./motion-beat-analysis.ts";
import {
  applyEditCore,
  editCoreDefinition,
  editCoreKinds,
} from "./motion-edit-core.ts";
import { z } from "zod";
import { sequenceId, atSequence } from "./sequences.ts";
import { projectStore, Conflict } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import { motionOperationSchema, readMotion } from "./motion-document.ts";
import { motionFrame } from "./motion-capture.ts";
const id = z.string().min(1).max(96),
  rev = z.number().int().positive();
export const motionRequest = z.discriminatedUnion("action", [
  z.strictObject({action:z.literal("captionTracks"),clip:id,sequence:id.optional(),file:z.string().max(240).optional()}),
  z.strictObject({
    action: z.literal("canvas"),
    revision: rev,
    clip: id,
    sequence: id,
    baseVersion: rev,
    ratio: z.enum(["16:9", "9:16", "1:1", "4:3", "3:4"]),
    fit: z.enum(["contain", "cover"]),
  }),
  z.strictObject({
    action: z.literal("analyzeBeats"),
    revision: rev,
    sequence: id,
    clip: id,
    baseVersion: rev,
    assetPath: z.string().min(1).max(220),
  }),
  z.strictObject({
    action: z.literal("editCoreDefinition"),
    kind: z.string().max(65).optional(),
  }),
  z.strictObject({
    action: z.literal("editCore"),
    revision: rev,
    sequence: id,
    clip: id,
    baseVersion: rev,
    commands: z
      .array(
        z
          .object({ kind: z.enum(editCoreKinds as [string, ...string[]]) })
          .catchall(z.unknown()),
      )
      .min(1)
      .max(100),
  }),
  z.strictObject({
    action: z.literal("read"),
    clip: id,
    sequence: id.optional(),
    file: z.string().max(240).optional(),
    side: z.enum(["current", "incoming"]).optional(),
  }),
  z.strictObject({
    action: z.literal("edit"),
    revision: rev,
    sequence: id,
    operations: z.array(motionOperationSchema).min(1).max(120),
  }),
  z.strictObject({
    action: z.literal("snap"),
    revision: rev,
    sequence: id,
    clip: id,
    frame: z.number().int().nonnegative(),
    file: z.string().min(1).max(240),
    layer: id,
    dx: z.number(),
    dy: z.number(),
    zoom: z.number().positive().max(64).default(1),
    mode: z.enum(["off", "edges", "grid", "both"]).default("edges"),
    bypass: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("frame"),
    revision: rev,
    sequence: id,
    clip: id,
    frame: z.number().int().nonnegative(),
  }),
]);
export function motionService(
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  changed: (id: string) => void,
) {
  async function run(id: string, input: unknown, signal: AbortSignal) {
    const a = motionRequest.parse(input),
      p = store.get(id);
    if (a.action === "editCoreDefinition")
      return { definition: editCoreDefinition(a.kind) };
    const sequence = a.sequence ?? sequenceId(p.timeline);
    if (a.action === "canvas") {
      const c = p.timeline.clips.find((c) => c.id === a.clip);
      if (
        !c?.motion ||
        p.revision !== a.revision ||
        sequence !== sequenceId(p.timeline) ||
        c.motion.version !== a.baseVersion
      )
        throw new Conflict();
      const original = c.motion,
        files = { [original.entry]: reframeMotion(original, a.ratio, a.fit) };
      const saved = store.edit(
        id,
        a.revision,
        "Motion · " + a.ratio + " " + a.fit,
        [
          {
            op: "motion",
            action: "source",
            id: c.id,
            baseVersion: original.version,
            files,
          },
        ],
      );
      changed(id);
      const d = saved.timeline.clips.find((v) => v.id === c.id)!.motion!;
      return {
        revision: saved.revision,
        version: d.version,
        width: d.width,
        height: d.height,
      };
    }
    if (a.action === "editCore" || a.action === "analyzeBeats") {
      const c = p.timeline.clips.find((c) => c.id === a.clip);
      if (
        p.revision !== a.revision ||
        sequence !== sequenceId(p.timeline) ||
        !c?.motion ||
        c.motion.version !== a.baseVersion
      )
        throw new Conflict();
      if (p.timeline.tracks.find((t) => t.id === c.track)?.locked)
        throw Error("Дорожка заблокирована");
      const rhythm =
        a.action === "analyzeBeats"
          ? await analyzeMotionBeats(
              c.motion,
              a.assetPath,
              await media.sources(p, signal),
              signal,
            )
          : undefined;
      const commands =
        a.action === "editCore"
          ? a.commands
          : [
              {
                kind: "setBeatGrid",
                assetPath: a.assetPath,
                beats: rhythm!.beats,
              },
            ];
      const files = await applyEditCore(c.motion, commands);
      if (!Object.keys(files).length)
        return { revision: p.revision, version: c.motion.version, files: [] };
      const saved = store.edit(
        id,
        a.revision,
        "OpenMotion · " + commands.map((c) => c.kind).join(", "),
        [
          {
            op: "motion",
            action: "source",
            id: c.id,
            baseVersion: c.motion.version,
            files,
          },
        ],
      );
      changed(id);
      return {
        rhythm: rhythm && {
          bpm: rhythm.bpm,
          confidence: rhythm.confidence,
          count: rhythm.beats.length,
        },
        revision: saved.revision,
        version: saved.timeline.clips.find((v) => v.id === c.id)?.motion
          ?.version,
        files: Object.keys(files),
      };
    }
    if (a.action === "edit") {
      if (sequence !== sequenceId(p.timeline)) throw new Conflict();
      if (p.revision !== a.revision) {
        const op = a.operations[0],
          doc = p.timeline.clips.find((c) => c.id === op.id)?.motion;
        if (
          a.operations.length !== 1 ||
          op.action !== "source" ||
          !doc ||
          op.baseVersion >= doc.version ||
          a.revision > p.revision
        )
          throw new Conflict();
      }
      const saved = store.edit(
        id,
        p.revision,
        "Motion · " + a.operations.length,
        a.operations,
      );
      changed(id);
      return {
        revision: saved.revision,
        clips: [...new Set(a.operations.map((o) => o.id))].map((cid) => {
          const c = saved.timeline.clips.find((c) => c.id === cid)!;
          return {
            id: cid,
            version: c.motion?.version,
            conflict: !!c.motion?.conflict,
          };
        }),
      };
    }
    const t = atSequence(p.timeline, sequence),
      clip = t.clips.find((c) => c.id === a.clip);
    if (!clip?.motion) throw Error("Выберите клип Motion");
    if(a.action==="captionTracks"){
      const file=a.file??clip.motion.entry,html=clip.motion.files[file];
      if(!html)throw Error("Файл отсутствует");
      return {revision:p.revision,version:clip.motion.version,sequence,clip:clip.id,file,unit:"seconds",tracks:captionWriter.captionTracks(html)};
    }
    if (a.action === "frame" || a.action === "snap") {
      if (a.revision !== p.revision) throw new Conflict();
      const rendered = await motionFrame(
        { ...p, timeline: t },
        clip,
        await media.sources(p, signal),
        a.frame,
        signal,
      );
      if (a.action === "frame") return rendered;
      const box = rendered.layers.find(
        (b) => b.file === a.file && b.id === a.layer,
      );
      if (!box) throw Error("В этом кадре нет выбранного слоя");
      const result = motionSnap(
        rendered,
        box,
        a.dx,
        a.dy,
        a.mode,
        a.zoom,
        a.bypass,
      );
      return {
        revision: p.revision,
        version: clip.motion.version,
        sequence,
        clip: clip.id,
        frame: a.frame,
        file: box.file,
        layer: box.id,
        unit: "composition px",
        locked:
          box.locked || !!t.tracks.find((tr) => tr.id === clip.track)?.locked,
        left: Math.round(box.left + result.dx),
        top: Math.round(box.top + result.dy),
        ...result,
      };
    }
    const view = readMotion(clip, t.fps)!;
    const { files, history, embedded, conflict, ...info } = view;
    const chosen = a.side ? (conflict?.[a.side] ?? {}) : files;
    if (a.file && !Object.hasOwn(chosen, a.file))
      throw Error("Файл отсутствует");
    return {
      revision: p.revision,
      sequence,
      clip: clip.id,
      ...info,
      files: Object.keys(chosen),
      fonts: Object.entries(embedded ?? {}).map(([path, data]) => ({
        path,
        bytes: Buffer.byteLength(data, "base64"),
      })),
      history: history?.map((v) => v.version),
      conflict: conflict
        ? {
            baseVersion: conflict.baseVersion,
            current: Object.keys(conflict.current),
            incoming: Object.keys(conflict.incoming),
          }
        : undefined,
      source: a.file ? chosen[a.file] : undefined,
    };
  }
  return { run };
}
