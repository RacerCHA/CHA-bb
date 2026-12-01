import type { ExtendedTextStyle } from "./title-style.ts";
import type { Curves, FinishingOp, Lookup } from "./finishing.ts";
import type { TextStyle, TextOperation } from "./typography.ts";
import type { PrecisionOperation } from "./precision";
import type { TimelineTransition } from "./transitions";
import type {
  CameraAnchor,
  EditorialOperation,
  Multicam,
  SpeechEdit,
} from "./editorial-model.ts";
export type Kind = "video" | "audio" | "image";
export type Media = {
  playbackProfile?: "low"|"high"|"original";
  cacheFile?: string;
  proxyVersion?: string;
  codec?:string;
  embeddedTimecode?:boolean;
  sourceTimebase?: import("./timebase.ts").Timebase;
  nativeFrames?: number;
  variableRate?: boolean;
  audioSampleRate?: number;
  audioSamples?: number;
  colorPreview?: {revision:number;sequence:string;start:number};
  mixPreview?: {revision:number;sequence:string};
  derivedPreview?: {clip:string; revision:number; sequence:string};
  color?: import("./color-sdr.ts").SourceColor;
  id: string;
  name: string;
  kind: Kind;
  seconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
  alpha?: "native" | "vp8" | "vp9";
};
export type Track = {
  captionBinding?:import("./production-captions.ts").CaptionBinding;
  subtitle?:import("./subtitles.ts").LanguageTrack;
  id: string;
  name: string;
  kind: "video" | "audio" | "title";
  muted: boolean;
  locked: boolean;
  targeted?: boolean;
  syncLock?: boolean;
  captionStyle?: TextStyle;
};
export type Clip = Partial<ExtendedTextStyle> & {
  motion?:import('./motion-schema.ts').MotionDocument;
  composition?:import("./composition.ts").Composition;
  adjustment?:boolean;
  subtitleCue?:import("./subtitles.ts").CueMetadata;
  captionOverrides?: (keyof TextStyle)[];
  sequence?: string;
  retimeOriginal?: {source:number;duration:number};
  retime?: import("./sequences.ts").Retime;
  takes?: import("./sequences.ts").Take[];
  takeId?: string;
  gradeGraph?: import("./grade-graph.ts").GradeGraph;
  curves?: Curves;
  opacity?: number;
  zoom?: number;
  zoomX?: number;
  zoomY?: number;
  zoomLinked?: boolean;
  rotation?: number;
  anchorX?: number;
  anchorY?: number;
  flipX?: boolean;
  flipY?: boolean;
  cropLeft?: number;
  cropRight?: number;
  cropTop?: number;
  cropBottom?: number;
  translateX?: number;
  translateY?: number;
  lut?: string | null;
  linkGroup?: string;
  syncPair?: string;
  /** Derived render fields, excluded from persisted edit operations. */
  crossAudioOut?: boolean;
  blackIn?: number;
  blackOut?: number;
  renderSilent?: boolean;
  effectTimeOffset?: number;
  id: string;
  track: string;
  media: string | null;
  text: string;
  start: number;
  duration: number;
  source: number;
  gain: number;
  audioMuted?: boolean;
  audioOffsetSamples?: number;
  audioMap?: "stereo"|"left"|"right"|"mono";
  speech?: { media: string; phrase: string };
  fadeIn: number;
  fadeOut: number;
  brightness: number;
  contrast: number;
  saturation: number;
  fit: "contain" | "cover";
  panX: number;
  panY: number;
  size: number;
  color: string;
  font?: TextStyle["font"];
  align?: TextStyle["align"];
};
export type Marker = { id: string; frame: number; end?:number; label: string };
export type Timeline = {
  interactive?:import('./design-game.ts').InteractiveWorkspace;
  colorManagement?:import("./managed-color.ts").ColorManagement;
  looks?:import("./look-model.ts").LookMemory[];
  lookGroups?:import("./look-model.ts").LookGroup[];
  motionTracks?:import("./motion-track.ts").MotionTrack[];
  mixer?: import("./mixer.ts").Mixer;
  timebase?: import("./timebase.ts").Timebase;
  sequenceRange?: import("./sequence-edit.ts").SequenceRange;
  sourcePatch?: import("./sequence-edit.ts").SourcePatch;
  sourceMarks?: Record<string,{in:number;out:number}>;
  sequences?: import("./sequences.ts").Book;
  scopeDisplay?: import("./scope-settings.ts").ScopeSettings;
  scopeReference?: import("./scope-reference.ts").ScopeReference;
  luts?: Lookup[];
  cameraLuts?: Record<string, string>;
  transitions?: TimelineTransition[];
  name: string;
  width: number;
  height: number;
  fps: number;
  tracks: Track[];
  textStyles?: { id: string; name: string; style: TextStyle }[];
  cameras?: Record<string, CameraAnchor>;
  multicam?: Multicam;
  speechEdits?: Record<string, SpeechEdit>;
  clips: Clip[];
  markers: Marker[];
};
export type Job = {
  id: string;
  revision: number;
  format: "mp4" | "mov" | "wav";
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  error?: string;
};
export type Project = {
  renderColor?:import("./managed-color.ts").OutputSpace|"screen";
  /** Render-only transparent canvas; persisted projects omit this flag. */
  deliveryAlpha?: boolean;
  playbackCache?: import("./workbench-model.ts").CacheEntry[];
  catalog?: import("./pool-model.ts").PoolCatalog;
  id: string;
  revision: number;
  timeline: Timeline;
  media: Media[];
  jobs: Job[];
  thread: string | null;
  canUndo: boolean;
  canRedo: boolean;
  lastEdit: string;
  agentChanges?: { id: string; fields: string[] }[];
};
export type Summary = {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  revision: number;
  updated: string;
  frames: number;
};
export type Operation =
  | import('./design-game.ts').InteractiveOp
  | import('./motion-schema.ts').MotionOperation
  | import("./composition.ts").CompOperation
  | import("./managed-color.ts").ColorOperation
  | import("./look-model.ts").LookOp
  | import("./subtitles.ts").SubtitleOperation
  | import("./mixer.ts").MixerOperation
  | import("./sequence-edit.ts").SequenceOp
  | import("./sequences.ts").SequenceOp
  | { op: "scopeDisplay"; patch: import("./scope-settings.ts").ScopeSettings }
  | {
      op: "scopeReference";
      reference: import("./scope-reference.ts").ScopeReference | null;
    }
  | import("./grade-ops.ts").GradeOperation
  | FinishingOp
  | TextOperation
  | PrecisionOperation
  | EditorialOperation
  | {
      op: "add";
      clip: Partial<Clip> & Pick<Clip, "track" | "start" | "duration">;
    }
  | { op: "change"; id: string; patch: Partial<Omit<Clip, "id">> }
  | { op: "remove"; id: string; ripple?: boolean }
  | { op: "split"; id: string; frame: number }
  | { op: "track"; id: string; patch: Partial<Omit<Track, "id" | "kind">> }
  | { op: "addTrack"; kind: Track["kind"]; name: string; id?: string }
  | ({ op: "sync"; media: string } & CameraAnchor)
  | { op: "marker"; frame: number; end?:number; label: string; id?: string }
  | { op: "removeMarker"; id: string }
  | {
      op: "settings";
      patch: Partial<Pick<Timeline, "name" | "width" | "height" | "timebase">>;
    };
export const endFrame = (t: Timeline) =>
  Math.max(0, ...t.clips.map((c) => c.start + c.duration));
export { formatTimecode as timecode } from "./timebase.ts";
