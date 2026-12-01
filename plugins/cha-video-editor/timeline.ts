import {interactiveOp,applyInteractive,interactiveWorkspaceSchema,validateInteractive} from './design-game.ts';
import {motionOperationSchema,motionDocumentSchema,applyMotion} from './motion-document.ts';
import {captionBinding,refreshCaptions} from "./production-captions.ts";
import {compOperations,applyComp,compositionSchema,validateGraph,motionSchema,validateMotion} from "./composition.ts";
import {applyColor,colorOp} from "./managed-color.ts";
import {lookOperation,editLook} from "./look-model.ts";
import {applySubtitles,subtitleSchemas} from "./subtitles.ts";
import {applyMixer,mixerOp} from "./mixer.ts";
import { timebase, splitAudioOffset, audioSourceSample, mediaFrameCount, audioHz } from "./timebase.ts";
import { timebaseSchema, fpsSchema } from "./timebase-schema.ts";
import {applySequenceEdit,sequenceSchemas} from "./sequence-edit.ts";
import { sequenceOperation, takeOperation, retimeOperation, retimeSchema, takeSchema, checkSequences, applySequence, checkMap, sequenceMap } from "./sequences.ts";
import { gradeOp, gradeGraphSchema, editGrade } from "./grade-ops.ts";
import {
  applyFinishing,
  finishingFields,
  finishingOps,
} from "./finishing-schema.ts";
import { titleFields } from "./title-schema.ts";
import { editText, fonts, markCaptionOverrides } from "./typography.ts";
import { editorialSchemas, syncMetadata } from "./editorial-model.ts";
import { applyEditorial, syncCamera } from "./editorial-ops.ts";
import { scopeDisplayOp } from "./scope-settings.ts";
import { scopeReferenceOp } from "./scope-reference.ts";

import { z } from "zod";
import {
  applyPrecision,
  checkUnlocked,
  linkedClips,
  precisionSchemas,
  validateLinks,
} from "./precision.ts";
import { transitionWindow, validateTransitions } from "./transitions.ts";
import type { Clip, Media, Operation, Timeline, Track } from "./model.ts";

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const name = z.string().trim().min(1).max(160);
const frame = z
  .number()
  .int()
  .min(0)
  .max(60 * 60 * 60 * 24);
const dimension = z.number().int().min(64).max(4096).multipleOf(2);
export const settings = z.strictObject({
  name,
  width: dimension,
  height: dimension,
  timebase: timebaseSchema.optional(),
});
export const createSchema = settings.extend({
  fps: fpsSchema.optional(),
});
const trackKind = z.enum(["video", "audio", "title"]);
const clipFields = z.strictObject({
  motion:motionDocumentSchema.optional(),composition:compositionSchema.optional(),adjustment:z.boolean().optional(),
  subtitleCue:z.strictObject({payload:z.string().max(8000).optional(),plain:z.string().max(8000).optional(),identifier:z.string().max(512).optional(),settings:z.string().max(1000).optional(),format:z.enum(["srt","vtt"]).optional()}).optional(),captionOverrides:z.array(z.string()).max(80).optional() as z.ZodOptional<z.ZodType<Clip["captionOverrides"]>>,linkGroup:key.optional(),syncPair:key.optional(),
  retimeOriginal:z.strictObject({source:frame,duration:frame.positive()}).optional(),
  sequence:key.optional(),retime:retimeSchema.optional(),takes:z.array(takeSchema).max(64).optional(),takeId:key.optional(),
  ...finishingFields,
  ...titleFields,
  gradeGraph: gradeGraphSchema.optional(),
  id: key,
  track: key,
  media: key.nullable(),
  text: z.string().max(800),
  font: z.enum(fonts),
  align: z.enum(["left", "center", "right"]),
  start: frame,
  duration: frame.min(1),
  source: frame,
  gain: z.number().min(-60).max(12),
  audioMuted: z.boolean().optional(),
  audioMap:z.enum(["stereo","left","right","mono"]).optional(),
  audioOffsetSamples: z.number().int().min(-4147200000).max(4147200000).optional(),
  speech: z.strictObject({ media: key, phrase: key }).optional(),
  fadeIn: frame,
  fadeOut: frame,
  brightness: z.number().min(-1).max(1),
  contrast: z.number().min(0).max(3),
  saturation: z.number().min(0).max(3),
  fit: z.enum(["contain", "cover"]),
  panX: z.number().min(-1).max(1),
  panY: z.number().min(-1).max(1),
  size: z.number().min(2).max(25),
  color: z.string().regex(/^#[\da-fA-F]{6}$/),
});
const textStyleFields = clipFields
  .pick({
    font: true,
    align: true,
    size: true,
    color: true,
    panX: true,
    panY: true,
  })
  .extend(titleFields);
export const operations = z
  .array(
    z.discriminatedUnion("op", [
      motionOperationSchema,interactiveOp,sequenceOperation, takeOperation, retimeOperation,
      colorOp,mixerOp,scopeDisplayOp,
      scopeReferenceOp,
      ...precisionSchemas,
      ...sequenceSchemas,
      ...subtitleSchemas, ...compOperations,
      z.strictObject({ op: z.literal("captionInherit"), id: key }),
      ...finishingOps,
      lookOperation,gradeOp,
      z.strictObject({
        op: z.literal("saveTextStyle"),
        id: key,
        name,
        clip: key,
      }),
      z.strictObject({ op: z.literal("applyTextStyle"), id: key, clip: key }),
      z.strictObject({
        op: z.literal("captionStyle"),
        track: key,
        style: textStyleFields,
      }),
      z.strictObject({
        op: z.literal("captionSplit"),
        id: key,
        rightId: key,
        frame,
        character: z.number().int().min(1).max(799),
      }),
      z.strictObject({ op: z.literal("captionMerge"), id: key, next: key }),
      ...editorialSchemas,
      z.strictObject({
        op: z.literal("add"),
        clip: clipFields
          .partial()
          .required({ track: true, start: true, duration: true }),
      }),
      z.strictObject({
        op: z.literal("change"),
        id: key,
        patch: clipFields.omit({ id: true }).partial(),
      }),
      z.strictObject({ op: z.literal("split"), id: key, frame }),
      z.strictObject({
        op: z.literal("remove"),
        id: key,
        ripple: z.boolean().optional(),
      }),
      z.strictObject({
        op: z.literal("addTrack"),
        kind: trackKind,
        name,
        id: key.optional(),
      }),
      z.strictObject({
        op: z.literal("track"),
        id: key,
        patch: z.strictObject({
          name: name.optional(),
          targeted:z.boolean().optional(), syncLock:z.boolean().optional(),
          muted: z.boolean().optional(),
          locked: z.boolean().optional(),
        }),
      }),
      z.strictObject({
        op: z.literal("sync"),
        ...syncMetadata,
        media: key,
        source: frame,
        timeline: frame,
      }),
      z.strictObject({
        op: z.literal("marker"),
        frame,end:frame.optional(),
        label: name,
        id: key.optional(),
      }),
      z.strictObject({ op: z.literal("removeMarker"), id: key }),
      z.strictObject({ op: z.literal("settings"), patch: settings.partial() }),
    ]),
  )
  .min(1)
  .max(10010);
const defaults = {
  media: null,
  text: "",
  source: 0,
  gain: 0,
  fadeIn: 0,
  fadeOut: 0,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  fit: "contain",
  panX: 0,
  panY: 0,
  size: 7,
  color: "#ffffff",
} as const;
export function newTimeline(input: unknown): Timeline {
  const settings = createSchema.parse(input);
  if (!settings.fps && !settings.timebase) throw Error("Укажите частоту секвенции");
  const base = settings.timebase ?? timebase(settings.fps!);
  if(settings.fps && Math.abs(settings.fps-base.num/base.den)>0.0001) throw Error("fps не совпадает с timebase");
  const track = (id: string, name: string, kind: Track["kind"]): Track => ({
    id,
    name,
    kind,
    muted: false,
    locked: false,
  });
  return {
    ...settings,
    timebase: base,
    fps: base.num/base.den,
    tracks: [
      track("a1", "A1 · Звук", "audio"),
      track("v1", "V1 · Основа", "video"),
      track("v2", "V2 · Перебивки", "video"),
      track("t1", "T1 · Титры", "title"),
    ],
    markers: [],
    clips: [],
  };
}
function requireItem<T extends { id: string }>(
  rows: T[],
  id: string,
  label: string,
): T {
  const row = rows.find((x) => x.id === id);
  if (!row) throw Error(label + " не найден: " + id);
  return row;
}
/** Validate archive content before making it part of a live project. */
export function validateSavedTimeline(t:Timeline,media:Media[]) {
  createSchema.parse({name:t.name,width:t.width,height:t.height,fps:t.fps,timebase:t.timebase});
  const tracks=z.array(z.object({id:key,name,kind:trackKind,muted:z.boolean(),locked:z.boolean()})).max(64).parse(t.tracks);
  if(new Set(tracks.map(v=>v.id)).size!==tracks.length)throw Error("Повторяющийся ID дорожки");
  if(t.interactive)validateInteractive(interactiveWorkspaceSchema.parse(t.interactive));
  for(const tr of t.tracks) if(tr.captionBinding)captionBinding.parse(tr.captionBinding);
  for(const c of t.clips)clipFields.partial({font:true,align:true}).parse(c);
  z.array(z.object({id:key,frame,label:z.string().max(160)})).max(5000).parse(t.markers);
  for(const tr of t.motionTracks??[])validateMotion(motionSchema.parse(tr),media);
  validate(t,media);
}
function validate(t: Timeline, media: Media[]) {
  if (t.sequences || t.clips.some(c=>c.sequence)) checkSequences(t);
  validateLinks(t);
  validateTransitions(t, media);
  const assets = new Map(media.map((m) => [m.id, m]));
  const tracks = new Map(t.tracks.map((track) => [track.id, track]));
  if (t.tracks.length > 64 || t.clips.length > 10000 || t.markers.length > 5000)
    throw Error("Превышен размер таймлайна");
  const ends = new Map<string, number>();
  const ids = new Set<string>();
  for (const c of [...t.clips].sort((a, b) => a.start - b.start)) {
    if (c.lut && !t.luts?.some((l) => l.id === c.lut))
      throw Error("LUT клипа отсутствует в проекте");
    if (ids.has(c.id)) throw Error("Повторяющийся ID клипа");
    ids.add(c.id);
    const lane = tracks.get(c.track);
    if (!lane) throw Error("Дорожка клипа отсутствует");
    if (c.gradeGraph) {
      if (lane.kind !== "video") throw Error("Грейд доступен на видеоклипе");
      for (const node of c.gradeGraph.nodes)
        if (
          node.correction?.lut &&
          !t.luts?.some((l) => l.id === node.correction?.lut)
        )
          throw Error("LUT узла отсутствует в проекте");
    }
    if (c.duration < 1 || c.source < 0)
      throw Error("Подрезка выходит за границу связанного исходника");
    if (c.start<0 || (!lane.subtitle && c.start < (ends.get(c.track) ?? 0)))
      throw Error("На этой дорожке уже есть клип в выбранном интервале");
    ends.set(c.track, c.start + c.duration);
    if (c.start + c.duration > 86400 * t.fps)
      throw Error("Таймлайн длиннее 24 часов");
    if (c.fadeIn + c.fadeOut > c.duration)
      throw Error("Сумма длительностей переходов больше клипа");
    if(c.motion){if(lane.kind!=='video'||c.media||c.retime||c.composition||c.adjustment||c.sequence||c.source+c.duration>c.motion.durationFrames||Object.values(c.motion.assets).some(k=>!assets.has(k)))throw Error('Некорректный источник Motion или диапазон клипа');continue;}
    if(c.composition||c.adjustment){if(lane.kind!=="video"||c.sequence||c.retime||c.adjustment&&c.composition)throw Error("Композиции и корректирующие клипы размещаются на видеодорожке");if(c.composition)validateGraph(c.composition,t,media);continue;}
    if (lane.kind === "title") {
      if (c.media !== null || !c.text.trim())
        throw Error("Укажите текст для титра");
      continue;
    }
    if (c.sequence) {
      const nested = sequenceMap(t)[c.sequence];
      if (!nested || c.media) throw Error("Неверная ссылка на вложенную секвенцию");
      if(c.retime) checkMap(c,Math.ceil(Math.max(0,...nested.clips.map(p=>p.start+p.duration))*t.fps/nested.fps));
      continue;
    }
    const m = c.media && assets.get(c.media);
    if (!m) throw Error("Исходник отсутствует в медиатеке проекта");
    if (c.audioOffsetSamples) {
      if (!m.hasAudio) throw Error("Смещение в сэмплах доступно для звука");
      const limit = m.audioSamples && m.audioSampleRate ? Math.round(m.audioSamples*audioHz/m.audioSampleRate) : Math.round(m.seconds*audioHz);
      if(audioSourceSample(c,c.start,t)<0 || audioSourceSample(c,c.start+c.duration,t)>limit) throw Error("Смещение звука выходит за исходник");
    }
    if (lane.kind === "audio" && !m.hasAudio)
      throw Error("У этого исходника нет звука");
    if (lane.kind === "video" && m.kind === "audio")
      throw Error("Выберите звуковую дорожку");
    if (c.retime) checkMap(c,m.kind==="image" ? Infinity : Math.ceil(m.seconds*t.fps-1e-7));
    if (
      !c.retime && m.kind !== "image" &&
      c.source + c.duration > mediaFrameCount(m,t)
    )
      throw Error("Конец клипа выходит за границу исходника");
  }
}
export function applyOperations(
  before: Timeline,
  media: Media[],
  input: unknown,
): Timeline {
  const ops: Operation[] = operations.parse(input);
  const t: Timeline = structuredClone(before);
  const track = (id: string) => requireItem(t.tracks, id, "Трек");
  const clip = (id: string) => requireItem(t.clips, id, "Клип");
  const editable = (id: string) => {
    if (track(id).locked) throw Error("Дорожка заблокирована");
  };
  for (const action of ops) {
    switch (action.op) {
      case "motion":applyMotion(t,media,action);break;
      case "interactive":applyInteractive(t,action);break;
      case "composition":case "attributes":case "motionTrack":applyComp(t,media,action);break;
      case "colorManagement":applyColor(t,media,action);break;
      case "mixer": applyMixer(t,action);break;
      case "sequence": case "retime": case "take":
        if(action.op==="sequence"&&action.edit.action==="open")validate(t,media);
        applySequence(t,media,action,newTimeline);break;
      case "sourceMarks":case "sourcePatch":case "sequenceRange":case "sourceEdit":case "rangeEdit":case "edgeTrim":case "groupEdit":
        applySequenceEdit(t,media,action,defaults);break;
      case "subtitleImport":case "subtitleTrack":case "subtitleReplace":case "subtitleTrimOverlap":applySubtitles(t,action,defaults);break;
      case "scopeDisplay":
        t.scopeDisplay = { ...t.scopeDisplay, ...action.patch };
        break;
      case "scopeReference":
        if (action.reference) t.scopeReference = action.reference;
        else delete t.scopeReference;
        break;
      case "roll":
      case "slip":
      case "slide":
      case "link":
      case "unlink":
      case "transition":
      case "removeTransition":
        applyPrecision(t, media, action);
        break;
      case "look":editLook(t,action);break;
      case "grade": {
        const c = clip(action.clip);
        editable(c.track);
        if (track(c.track).kind !== "video")
          throw Error("Грейд доступен на видеоклипе");
        c.gradeGraph = editGrade(c, action.edit);
        break;
      }
      case "inheritLut":
      case "importLut":
      case "removeLut":
      case "cameraLut":
        applyFinishing(t, media, action);
        break;
      case "add": {
        editable(action.clip.track);
        t.clips.push({
          ...defaults,
          ...track(action.clip.track).captionStyle,
          id: crypto.randomUUID(),
          ...action.clip,
        });
        break;
      }
      case "saveTextStyle":
      case "applyTextStyle":
      case "captionInherit":
      case "captionStyle":
      case "captionSplit":
      case "captionMerge":
        editText(t, action);
        break;
      case "change": {
        const c = clip(action.id);
        editable(c.track);
        editable(action.patch.track ?? c.track);
        const startDelta =
          action.patch.start === undefined ? 0 : action.patch.start - c.start;
        const durationDelta =
          action.patch.duration === undefined
            ? 0
            : action.patch.duration - c.duration;
        const sourceDelta =
          action.patch.source === undefined || action.patch.media !== undefined
            ? 0
            : action.patch.source - c.source;
        if (c.linkGroup && (startDelta || durationDelta || sourceDelta)) {
          const peers = linkedClips(t, c);
          checkUnlocked(t, peers);
          for (const p of peers)
            if (p !== c) {
              p.start += startDelta;
              p.duration += durationDelta;
              p.source += sourceDelta;
              if (durationDelta && action.patch.fadeIn !== undefined)
                p.fadeIn = Math.min(
                  p.fadeIn,
                  p.duration,
                  action.patch.fadeIn === 0 ? 0 : p.fadeIn,
                );
              if (durationDelta && action.patch.fadeOut !== undefined)
                p.fadeOut = Math.min(
                  p.fadeOut,
                  p.duration - p.fadeIn,
                  action.patch.fadeOut === 0 ? 0 : p.fadeOut,
                );
            }
        }
        const sharedStyle = track(c.track).captionStyle;
        if (!c.media && sharedStyle)
          markCaptionOverrides(c, sharedStyle, action.patch);
        Object.assign(c, action.patch);
        break;
      }
      case "remove": {
        const c = clip(action.id);
        editable(c.track);
        const group = linkedClips(t, c),
          removed = new Set(group.map((c) => c.id));
        checkUnlocked(t, group);
        t.clips = t.clips.filter((c) => !removed.has(c.id));
        if (t.transitions)
          t.transitions = t.transitions.filter(
            (tr) => !removed.has(tr.left ?? "") && !removed.has(tr.right ?? ""),
          );
        if (action.ripple) {
          const lanes = new Set(group.map((c) => c.track));
          const later = t.clips.filter(
            (x) => lanes.has(x.track) && x.start >= c.start + c.duration,
          );
          const toMove = new Set(later.flatMap((x) => linkedClips(t, x)));
          checkUnlocked(t, [...toMove]);
          for (const x of toMove) x.start -= c.duration;
        }
        break;
      }
      case "split": {
        const c = clip(action.id);
        editable(c.track);
        const left = action.frame - c.start,
          right = c.duration - left;
        if (left <= 0 || right <= 0)
          throw Error("Для разреза поставьте курсор внутри клипа");
        const members = linkedClips(t, c),
          rightGroup = c.linkGroup ? crypto.randomUUID() : undefined;
        checkUnlocked(t, members);
        const windows = (t.transitions ?? []).map((tr) => ({
          tr,
          ...transitionWindow(t, tr),
        }));
        for (const member of members) {
          if (
            left < member.fadeIn ||
            right < member.fadeOut ||
            windows.some(
              (w) =>
                (w.tr.left === member.id || w.tr.right === member.id) &&
                action.frame > w.start &&
                action.frame < w.end,
            )
          ) {
            throw Error(
              "Переместите разрез за границу перехода или укоротите переход",
            );
          }
          const id = crypto.randomUUID();
          t.clips.push({
            ...member,
            id,
            start: action.frame,
            source: member.source + left,
            ...(media.some(m=>m.id===member.media&&m.hasAudio) ? {audioOffsetSamples:splitAudioOffset(member,action.frame,t)} : {}),
            duration: right,
            fadeIn: 0,
            ...(rightGroup ? { linkGroup: rightGroup } : {}),
          });
          for (const tr of t.transitions ?? [])
            if (tr.left === member.id) tr.left = id;
          member.duration = left;
          member.fadeOut = 0;
        }
        break;
      }
      case "track":
        Object.assign(track(action.id), action.patch);
        break;
      case "addTrack": {
        const id = action.id ?? crypto.randomUUID();
        if (t.tracks.some((tr) => tr.id === id))
          throw Error("Такой ID дорожки уже используется");
        const newTrack = {
          id,
          kind: action.kind,
          name: action.name,
          muted: false,
          locked: false,
        };
        // Graphics stay above footage. Sound tracks sit below picture.
        const index = t.tracks.findIndex((tr) =>
          action.kind === "audio"
            ? tr.kind !== "audio"
            : action.kind === "video" && tr.kind === "title",
        );
        t.tracks.splice(index < 0 ? t.tracks.length : index, 0, newTrack);
        break;
      }
      case "sync":
        syncCamera(t, media, action);
        break;
      case "multicamStart":
      case "multicamCut":
      case "multicamRetime":
      case "speechEdit":
      case "speechAssemble":
        applyEditorial(t, media, action, defaults);
        break;
      case "settings":
        Object.assign(t, action.patch);
        if(action.patch.timebase) t.fps=action.patch.timebase.num/action.patch.timebase.den;
        break;
      case "marker": {
        if(action.end!==undefined&&action.end<=action.frame)throw Error("Конец маркера должен быть позже начала");
        const marker = {
          ...(action.end!==undefined?{end:action.end}:{}),
          id: action.id ?? crypto.randomUUID(),
          label: action.label,
          frame: action.frame,
        };
        t.markers = t.markers
          .filter((m) => m.id !== marker.id)
          .concat(marker)
          .sort((a, b) => a.frame - b.frame);
        break;
      }
      case "removeMarker":
        requireItem(t.markers, action.id, "Маркер");
        t.markers = t.markers.filter((m) => m.id !== action.id);
        break;
    }
  }
  for(const tr of t.tracks)if(tr.captionBinding)refreshCaptions(t,tr);
  validate(t, media);
  return t;
}
