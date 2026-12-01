import { containDialogFocus } from "./EditorWorkspaces";
import { WorkspaceSelect, useCaptureCancellation } from "./EditorWorkspaces";
import {ProductionPanel} from "./ProductionPanel";
import {MotionPanel} from "./MotionPanel";
import {CompositionPanel} from "./CompositionPanel";
import {SubtitlePanel} from "./SubtitlePanel";
import {MixerPanel} from "./MixerPanel";
import {SourceTimelinePanel} from "./SourceTimelinePanel";
import {editWindow,matchFrame,type SourceEdit} from "./sequence-edit";
import {shuttleKey} from "./shuttle";
import {SequencePanel,SequenceTabs} from "./SequencePanel";
import {sequenceId} from "./sequences";
import { rateLabel } from "./timebase";
import {transitionNames,transitionWindow} from "./transitions";
import { InspectorGesture } from "./InspectorControl";
import { applyOperations } from "./timeline";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { endFrame, timecode } from "./model";
import type { Clip, Job, Media, Operation, Project, Track } from "./model";
import {SignalScopes} from "./SignalScopes";
import { GradeInspector } from "./GradeInspector";
import { Monitor } from "./Monitor";
import { SpeechPanel } from "./SpeechPanel";
import { MulticamPanel, useCameraRecorder } from "./MulticamPanel";
import { MediaPool } from "./MediaPool";
import { subclipRange } from "./pool-model";
import {
  Action,
  Delivery,
  Glyph,
  Inspector,
  SourceViewer,
  defaultRange,
  mediaFrames,
} from "./EditorControls";
import type { SourceRange } from "./EditorControls";
import { PrecisionPanel, LinkPanel } from "./PrecisionPanel";
import { TransitionPanel } from "./TransitionPanel";
import {
  previewTrim,
  trimOperation,
  trimLimits,
  type TrimMode,
  type Edge,
} from "./precision";
import "./precision.css";
import { EditorTimeline, emptyAt, fits, startDrag } from "./EditorTimeline";
import { extractAudio, newTrack, sourceEdit } from "./EditorOperations";
import "./editor.css";

export type EditorProps = {
  project: Project;
  refresh:()=>Promise<void>;
  edit: (ops: Operation[]) => Promise<void>;
  history: (mode: "undo" | "redo") => Promise<void>;
  upload: (files: File[]) => Promise<void>;
  render: (format: Job["format"]) => Promise<void>;
  back: () => void;
  chat: ReactNode;
  busy: boolean;
  onFocusChange?: (focus: {
    frame: number;
    clip: string | null;
    media: string | null;
    track: string | null;
    transition?: string | null;
    effect?:string|null;
  }) => void;
};
type Library = "media" | "effects" | "angles";
type Side = "production" | "composition" | "subtitles" | "mixer" | "editdesk" | "sequences" | "inspector" | "chat" | "export" | "grade";
type Screen = "program" | "source" | "dual";
const iconFor = { video: "Film", audio: "AudioLines", image: "Image" };
const sourceLabel = (m: Media, fps: number) =>
  m.kind === "image"
    ? m.width + " × " + m.height
    : timecode(mediaFrames(m, fps), fps);
const err = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);
const labels: Record<Library, string> = {
  media: "Медиатека",
  effects: "Эффекты",
  angles: "Ракурсы",
};
const sideLabel: Record<Side, string> = {
  production:"Студия",composition:"Композитинг",subtitles:"Субтитры",
  mixer:"Аудиомикшер",
  editdesk:"Монтаж исходника",
  sequences:"Секвенции и скорость",
  grade: "Цветокоррекция",
  inspector: "Инспектор",
  chat: "Монтажёр CHA-ve",
  export: "Экспорт",
};

export default function Editor(props: EditorProps) {
  const pending=useRef<{sequence:string;clip:string;track:string;frame:number}|null>(null);
  return <Workspace key={props.project.id+"/"+sequenceId(props.project.timeline)} {...props} pending={pending}/>;
}
function Workspace({
  project,refresh,pending,
  edit,
  history,
  upload,
  render,
  back,
  chat,
  busy,
  onFocusChange,
}: EditorProps & {pending:React.RefObject<{sequence:string;clip:string;track:string;frame:number}|null>}) {
  const t = project.timeline;
  const [link]=useState(()=>{const q=new URLSearchParams(window.location.search);return {studio:q.get("studio"),frame:Number(q.get("frame")??0),clip:q.get("clip")};});

  const [studioTab,setStudioTab]=useState(link.studio || "direct");
  const [agentResult,setAgentResult]=useState<{revision:number;label:string;clip?:string;parameters:string[]}|null>(null);
  const reportedAgentRevision=useRef("");
  const [gestureDraft,setGestureDraft]=useState<{revision:number; timeline:typeof t}|null>(null);
  const simulating=useRef(false);
  const liveProject=useMemo(()=>gestureDraft?.revision===project.revision ? {...project,timeline:gestureDraft.timeline,playbackCache:undefined} : project,[project,gestureDraft]);
  const previewGesture=(ops:Operation[]|null)=>{
    if(!ops){setGestureDraft(null);return;}
    setPlaying(false);
    try {
      let timeline;
      const op=ops.length===1?ops[0]:undefined;
      if(op?.op==="change" && !["start","duration","source","track","media","id"].some(k=>k in op.patch)){
        const current=t.clips.find(c=>c.id===op.id);
        if(!current||t.tracks.find(tr=>tr.id===current.track)?.locked) return;
        timeline={...t,clips:t.clips.map(c=>c===current?{...c,...op.patch}:c)};
      } else timeline=applyOperations(t,project.media,ops);
      setGestureDraft({revision:project.revision,timeline});
    }catch { setGestureDraft(null); }
  };
  const [effectFocus,setEffectFocus]=useState<string|null>(null);
  const [frame, setFrame] = useState(Number.isInteger(link.frame)&&link.frame>=0?link.frame:0),
    [playing, setPlaying] = useState(false);
  const [clipId, setClipId] = useState<string | null>(t.clips.some(c=>c.id===link.clip)?link.clip:null),
    [trackId, setTrackId] = useState("v1");
  const [sourceId, setSourceId] = useState<string | null>(null),
    [ranges, setRanges] = useState<Record<string, SourceRange>>({});
  const [library, setLibrary] = useState<Library>("media"),
    [leftOpen, setLeftOpen] = useState<boolean | null>(null);
  const [side, setSide] = useState<Side | null | "auto">(link.studio?"production":"auto"),
    [screen, setScreen] = useState<Screen>("program");
  const [query, setQuery] = useState(""),
    [searching, setSearching] = useState(false),
    [draggingFiles, setDraggingFiles] = useState(false);
  const [notice, setNotice] = useState(""),
    [trimMode, setTrimMode] = useState<TrimMode | null>(null),
    [edge, setEdge] = useState<Edge>("in"),
    [delta, setDelta] = useState(0),
    [transitionId, setTransitionId] = useState<string | null>(null);
  const [shuttleRate,setShuttleRate]=useState(1),[group,setGroup]=useState<string[]>([]),[editTab,setEditTab]=useState<"edit"|"uses">("edit"),[conflict,setConflict]=useState<SourceEdit["kind"]|null>(null);
  const [markerDraft, setMarkerDraft] = useState<{
    frame: number;
    label: string;
  } | null>(null);
  const recordCamera = useCameraRecorder(edit, busy, setNotice);
  const root = useRef<HTMLDivElement>(null),
    chooser = useRef<HTMLInputElement>(null);
  useCaptureCancellation(root);
  const [width, setWidth] = useState(1200);
  const inflight = useRef(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!playing)
      onFocusChange?.({
        frame,
        effect:effectFocus,
        clip: clipId,
        media: screen==="source"?sourceId:(t.clips.find(c=>c.id===clipId)?.media??sourceId),
        track: trackId,
        transition: t.transitions?.some((tr) => tr.id === transitionId)
          ? transitionId
          : null,
      });
  }, [
    frame,
    effectFocus,
    playing,
    clipId,
    sourceId,
    trackId,
    transitionId,
    t.transitions,
    t.clips,screen,
    onFocusChange,
  ]);
  const compact = width < 780;
  useEffect(() => {
    if (compact && trimMode) {
      setLeftOpen(false);
      setSide(null);
    }
  }, [compact, trimMode]);
  const panel = side === "auto" ? (width >= 660 ? "inspector" : null) : side;
  const [showColorScopes, setShowColorScopes] = useState(true);
  const previousLayout = useRef({ side, screen });
  const colorRoom = panel === "grade";
  const left = !colorRoom && (leftOpen ?? (width >= (panel ? 1110 : 760)));
  const scopeDock = colorRoom ? showColorScopes : (t.scopeDisplay?.dock ?? false);
  const source = project.media.find((m) => m.id === sourceId);
  const range = source ? {...defaultRange(source,t.fps),...(t.sourceMarks?.[source.id]?{first:t.sourceMarks[source.id].in,last:t.sourceMarks[source.id].out}:{}),cursor:ranges[source.id]?.cursor??0}:undefined;
  const clip = t.clips.find((c) => c.id === clipId);
  const lane = t.tracks.find((tr) => tr.id === trackId);
  const staged = useMemo(() => {
    if (!trimMode || !clip || !delta) return t;
    try {
      return previewTrim(
        t,
        project.media,
        trimOperation(trimMode, clip.id, edge, delta),
      );
    } catch {
      return t;
    }
  }, [t, project.media, clip, trimMode, delta, edge]);
  const transition = t.transitions?.find((tr) => tr.id === transitionId);
  const clipLane = t.tracks.find((tr) => tr.id === clip?.track);
  const clipAsset = project.media.find((m) => m.id === clip?.media);
  const canGrade =
    !!clipAsset && clipLane?.kind === "video" && !clipLane.locked && !busy;
  const canMix = !!clipAsset?.hasAudio && !clipLane?.locked && !busy;
  useEffect(() => {
    if (clipId && !clip) setClipId(null);
    if (clip && clip.track !== trackId) setTrackId(clip.track);
    else if (!lane && t.tracks.length) setTrackId(t.tracks[0].id);
  }, [clipId, clip, trackId, lane, t.tracks]);
  const shown = source ? screen : "program";
  const dual = shown === "dual" && width >= 950;
  const lastRevision = useRef(project.revision);
  useEffect(() => {
    if (lastRevision.current !== project.revision) {
      if (library !== "angles" || !t.multicam) setPlaying(false);
      setDelta(0);
      lastRevision.current = project.revision;
    }
  }, [project.revision, library, t.multicam]);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(""), 6500);
    return () => window.clearTimeout(id);
  }, [notice]);
  const seek = useCallback(
    (n: number) => {
      setPlaying(false);
      setFrame(Math.max(0, Math.min(Math.floor(86400 * t.fps), Math.round(n))));
    },
    [t.fps],
  );
  const select = (id: string | null, track: string, multi=false) => {
    setGroup(old=>multi&&id?(old.includes(id)?old.filter(c=>c!==id):[...old,id]):id?[id]:[]);

    if (id !== clipId) {setDelta(0);setEffectFocus(null);}
    setClipId(id);
    setTransitionId(null);
    setTrackId(track);
  };
  useEffect(()=>{const jump=pending.current;if(jump?.sequence===sequenceId(t)){pending.current=null;select(jump.clip,jump.track);seek(jump.frame);setScreen("program");}},[]);
  function jumpUse(id:string,tr:string,f:number,sequence:string){
    if(sequence===sequenceId(t)){select(id,tr);seek(f);setScreen(source?"dual":"program");return;}
    pending.current={sequence,clip:id,track:tr,frame:f};
    submit([{op:"sequence",edit:{action:"open",id:sequence}}]);
  }
  useEffect(()=>{
    if (!project.lastEdit.startsWith("CHA-ve")) {
      setAgentResult(null);
      return;
    }
    const key = project.id + "/" + project.revision;
    if (reportedAgentRevision.current === key) return;
    reportedAgentRevision.current = key;
    const items = project.agentChanges ?? [];
    const target = items.find(c => c.id === clipId) ?? items[0];
    const names:Record<string,string> = {added:"Добавлен клип",motion:"Исходник Motion",text:"Текст",curves:"Ключи",gradeGraph:"Цвет",translateX:"Положение X",translateY:"Положение Y",zoom:"Масштаб",gain:"Усиление",media:"Исходник",start:"Начало",source:"Вход",duration:"Длительность",transform:"Трансформация",opacity:"Непрозрачность"};
    setAgentResult({revision:project.revision, label:project.lastEdit.replace(/^CHA-ve [·—] /,""), clip:target?.id, parameters:target?.fields.map(k=>names[k]??k)??[]});
  },[project,clipId]);
  const revealAgentClip=()=>{
    const target=t.clips.find(c=>c.id===agentResult?.clip);
    if(!target)return;
    select(target.id,target.track);
    if(frame<target.start||frame>=target.start+target.duration)seek(target.start);
    setScreen("program");setSide("inspector");if(width<1110)setLeftOpen(false);
  };
  const perform = async (run: () => Promise<void>, after?: () => void) => {
    if (busy || inflight.current) return;
    inflight.current = true;
    setPlaying(false);
    setNotice("");
    try {
      await run();
      after?.();
    } catch (cause) {
      setNotice(err(cause));
    } finally {
      inflight.current = false;
    }
  };
  const submit = (ops: Operation[], after?: () => void) => {
    if(simulating.current){previewGesture(ops);return;}
    if(busy||inflight.current){setGestureDraft(null);return;}
    void perform(() => edit(ops), after).finally(()=>setGestureDraft(null));
  };
  const historyAction = (method: "redo" | "undo") => {
    void perform(() => history(method));
  };
  function setPanel(value: Side) {
    setSide(panel === value ? null : value);
    if (width < 1110) setLeftOpen(false);
  }
  function toggleColorRoom() {
    if (colorRoom) {
      setSide(previousLayout.current.side);
      setScreen(previousLayout.current.screen);
      return;
    }
    previousLayout.current = { side, screen };
    setTrimMode(null);
    setTransitionId(null);
    setScreen("program");
    setShowColorScopes(true);
    setSide("grade");
    const visible = t.tracks.filter(tr => tr.kind === "video" && !tr.muted)
      .map(tr => t.clips.find(c => c.track === tr.id && c.start <= frame && frame < c.start + c.duration))
      .filter((c): c is Clip => !!c);
    const target = visible.find(c => c.id === clipId) ?? visible.at(-1);
    if (target) select(target.id, target.track);
  }
  function displayLibrary(tab: Library) {
    if (colorRoom) setSide(null);
    setLibrary(tab);
    setLeftOpen(left && library === tab ? false : true);
    if (width < 1110) setSide(null);
  }
  const mark = () => {
    setPlaying(false);
    setMarkerDraft({ frame, label: "" });
  };
  const change = (patch: Partial<Clip>) => {
    if (clip) submit([{ op: "change", id: clip.id, patch }]);
  };
  function pickSource(m: Media) {
    setSourceId(m.id);
    setScreen(width >= 1280 ? "dual" : "source");
    setPlaying(false);
    if (width < 1110) setLeftOpen(false);
  }
  function setRange(r: SourceRange) {
    if(source){setRanges(v=>({...v,[source.id]:r}));if(range&&(r.first!==range.first||r.last!==range.last))submit([{op:"sourceMarks",media:source.id,in:r.first,out:r.last}]);}
  }
  function insert(
    mediaId: string,
    track: string,
    pos: number,
    mode: "place" | "insert" | "overwrite" = "place",
  ) {
    const sub=project.catalog?.subclips.find(s=>s.id===mediaId);
    const m = project.media.find((x) => x.id === (sub?.media??mediaId)),
      tr = t.tracks.find((x) => x.id === track);
    if (!m || !tr) return;
    if (tr.locked) {
      setNotice("Снимите замок с дорожки для вставки.");
      return;
    }
    if (!fits(tr, m)) {
      setNotice("Выберите дорожку соответствующего типа.");
      return;
    }
    const r = sub?subclipRange(sub,t.fps):(ranges[m.id] ?? defaultRange(m, t.fps)),
      duration = r.last - r.first;
    if (mode === "place" && !emptyAt(t.clips, tr.id, pos, duration)) {
      setNotice(
        "Этот диапазон занят. Выберите свободную дорожку или добавьте клип в конец.",
      );
      return;
    }
    const id = crypto.randomUUID();
    const added = {
      id,
      track: tr.id,
      media: m.id,
      source: r.first,
      start: pos,
      duration,
    };
    try {
      const ops: Operation[] =
        mode === "place"
          ? [{ op: "add", clip: added }]
          : sourceEdit(project, added, mode);
      submit(ops, () => {
        select(id, tr.id);
        seek(mode === "place" ? pos : pos + duration);
        if (!dual) setScreen("program");
      });
    } catch (cause) {
      setNotice(err(cause));
    }
  }
  function markSequence(side:"in"|"out"){
    const r={...t.sequenceRange};
    if(side==="in"){r.in=frame;if(r.out!==undefined&&r.out<=frame)r.out=frame+1;}
    else{r.out=frame+1;if(r.in!==undefined&&r.in>=r.out)r.in=frame;}
    submit([{op:"sequenceRange",range:r}]);
  }
  function match(){
    const item=matchFrame(t,frame,clipId);const m=project.media.find(m=>m.id===item?.media);
    if(!m||!item){setNotice("Под курсором нет доступного исходника.");return;}
    pickSource(m);setRanges(v=>({...v,[m.id]:{...defaultRange(m,t.fps),cursor:item.source}}));
  }
  function insertSource(kind:SourceEdit["kind"],resolve?:SourceEdit["resolve"]){
    if(!source||!range)return;
    const op:SourceEdit={op:"sourceEdit",kind,media:source.id,sourceIn:range.first,sourceOut:range.last,sourceCursor:range.cursor,at:frame,id:crypto.randomUUID(),audioId:crypto.randomUUID(),...(kind==="replace"&&clip?{clip:clip.id}:{}),...(resolve?{resolve}:{})};
    if(!resolve&&["insert","overwrite","top"].includes(kind)&&t.sequenceRange?.in!==undefined&&t.sequenceRange?.out!==undefined&&t.sequenceRange.out-t.sequenceRange.in!==range.last-range.first){setConflict(kind);setEditTab("edit");setSide("editdesk");return;}
    try{
      const win=editWindow(t,op);
      setConflict(null);submit([op],()=>{if(kind!=="replace"){setClipId(op.id!);setGroup([op.id!]);}seek(win.start+win.length);if(!dual)setScreen("program");});
    }catch(e){setNotice(err(e));}
  }
  function activeVideo() {
    const valid = (c: Clip) =>
      c.start <= frame &&
      frame < c.start + c.duration &&
      t.tracks.some(
        (tr) =>
          tr.id === c.track && tr.kind === "video" && !tr.locked && !tr.muted,
      );
    return (
      (clip && valid(clip) ? clip : null) ??
      t.clips.find((c) => c.track === trackId && valid(c)) ??
      [...t.tracks]
        .reverse()
        .map((tr) => t.clips.find((c) => c.track === tr.id && valid(c)))
        .find(Boolean)
    );
  }
  function addTrack(kind: Track["kind"]) {
    const op = newTrack(t.tracks, kind);
    submit([op], () => select(null, op.id));
  }
  function addTitle(lowerThird = false, advanced = false) {
    const dur = Math.round(t.fps * 3),
      ops: Operation[] = [];
    const target = t.tracks.find(
      (tr) =>
        tr.kind === "title" &&
        !tr.locked &&
        !tr.muted &&
        emptyAt(t.clips, tr.id, frame, dur),
    );
    let track = target?.id;
    if (!track) {
      const tr = newTrack(t.tracks, "title");
      ops.push(tr);
      track = tr.id;
    }
    const id = crypto.randomUUID();
    ops.push({
      op: "add",
      clip: {
        id,
        track,
        start: frame,
        duration: dur,
        text: lowerThird ? "Имя / должность" : "Титр",
        titleMode: advanced ? "textPlus" : "text",
        layoutMode: target?.captionStyle?.layoutMode ?? "point",
        ...(lowerThird ? { size: 5, panX: -0.75, panY: 0.7 } : {}),
      },
    });
    const selectedTrack = track;
    submit(ops, () => {
      select(id, selectedTrack);
      setSide("inspector");
      setScreen("program");
      if (width < 1110) setLeftOpen(false);
    });
  }
  function split() {
    const valid = (c: Clip) =>
      c.start < frame &&
      frame < c.start + c.duration &&
      !t.tracks.find((tr) => tr.id === c.track)?.locked;
    const target =
      (clip && valid(clip) ? clip : null) ??
      t.clips.find((c) => c.track === trackId && valid(c)) ??
      activeVideo();
    if (!target || !valid(target)) {
      setNotice("Для разреза поставьте курсор внутри клипа.");
      return;
    }
    submit([{ op: "split", id: target.id, frame }]);
  }
  function remove(ripple: boolean) {
    if (clip)
      submit([{ op: "remove", id: clip.id, ripple }], () => setClipId(null));
  }
  function chooseTool(tool: TrimMode | null) {
    setTrimMode(tool);
    setDelta(0);
    setPlaying(false);
    setTransitionId(null);
    if (tool) {
      setScreen("program");
      if (compact) {
        setSide(null);
        setLeftOpen(false);
      }
    }
  }
  function selectTransition(id: string | null) {
    setTransitionId(id);
    setTrimMode(null);
    setDelta(0);
    setPlaying(false);
    if (id) {
      const tr = t.transitions?.find((x) => x.id === id);
      const item = tr && t.clips.find((c) => c.id === (tr.right ?? tr.left));
      if (item) {
        setClipId(item.id);
        setTrackId(item.track);
      }
      setSide("inspector");
      if (width < 1110) setLeftOpen(false);
    }
  }
  function commitTrim(value=delta) {
    if (clip && trimMode && value)
      submit([trimOperation(trimMode, clip.id, edge, value)], () =>
        setDelta(0),
      );
  }
  function importFiles(files: File[]) {
    if (!files.length) return;
    void perform(() => upload(files));
  }
  function openFiles() {
    chooser.current?.click();
  }
  function keyboard(e: React.KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (
      el.closest(
        'textarea, select, [contenteditable="true"], .cha-chat, dialog, [role="dialog"], [role="menu"]',
      )
    )
      return;
    if (
      (e.code === "F9" || e.code === "F10") &&
      source &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      e.preventDefault();
      insertSource(e.code === "F9" ? "insert" : "overwrite");
      return;
    }
    if (el.closest("input, .cha-source")) return;
    if (e.altKey) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === "KeyZ") {
      e.preventDefault();
      if (e.shiftKey ? project.canRedo : project.canUndo)
        historyAction(e.shiftKey ? "redo" : "undo");
      return;
    }
    if (mod) return;
    if (
      e.code === "KeyR" ||
      e.code === "KeyY" ||
      e.code === "KeyU" ||
      e.code === "Escape"
    ) {
      e.preventDefault();
      chooseTool(
        e.code === "KeyR"
          ? "roll"
          : e.code === "KeyY"
            ? "slip"
            : e.code === "KeyU"
              ? "slide"
              : null,
      );
      return;
    }
    if (
      trimMode &&
      clip &&
      ["ArrowLeft", "ArrowRight", "Comma", "Period", "Enter"].includes(e.code)
    ) {
      e.preventDefault();
      if (e.code === "Enter") {
        commitTrim();
        return;
      }
      try {
        const limits = trimLimits(
          t,
          project.media,
          trimOperation(trimMode, clip.id, edge, 0),
        );
        const sign = e.code === "ArrowLeft" || e.code === "Comma" ? -1 : 1;
        setDelta((v) =>
          Math.max(
            limits.min,
            Math.min(limits.max, v + sign * (e.shiftKey ? 10 : 1)),
          ),
        );
      } catch (cause) {
        setNotice(err(cause));
      }
      return;
    }
    if (transition && (e.code === "Delete" || e.code === "Backspace")) {
      e.preventDefault();
      submit([{ op: "removeTransition", id: transition.id }], () =>
        setTransitionId(null),
      );
      return;
    }
    if(["KeyJ","KeyK","KeyL"].includes(e.code)){
      e.preventDefault();if(e.repeat)return;const rate=shuttleKey(playing?shuttleRate:0,e.code);
      if(rate){setScreen(dual?"dual":"program");if(rate<0&&frame<=0)setFrame(Math.max(0,endFrame(t)-1));if(rate>0&&frame>=endFrame(t))setFrame(0);setShuttleRate(rate);}
      setPlaying(rate!==0);return;
    }
    if(e.code==="KeyI"||e.code==="KeyO"){e.preventDefault();markSequence(e.code==="KeyI"?"in":"out");return;}
    if(e.code==="KeyF"){e.preventDefault();match();return;}
    switch (e.code) {
      case "Space":
        if (el.closest('button,a,[role="button"]')) return;
        e.preventDefault();
        setScreen("program");
        if (!playing && frame >= endFrame(t)) setFrame(0);
        setShuttleRate(1);setPlaying(!playing);
        break;
      case "ArrowLeft":
        e.preventDefault();
        seek(frame - (e.shiftKey ? t.fps : 1));
        break;
      case "ArrowRight":
        e.preventDefault();
        seek(frame + (e.shiftKey ? t.fps : 1));
        break;
      case "Home":
        e.preventDefault();
        seek(0);
        break;
      case "End":
        e.preventDefault();
        seek(Math.max(0, endFrame(t) - 1));
        break;
      case "KeyS":
        e.preventDefault();
        split();
        break;
      case "Delete":
      case "Backspace":
        if (clip) {
          e.preventDefault();
          remove(e.shiftKey);
        }
        break;
      case "KeyM":
        e.preventDefault();
        mark();
        break;
    }
  }

  const switchScreen = (value: Screen) => {
    setScreen(value);
    if (value === "source") setPlaying(false);
  };
  return (
    <InspectorGesture.Provider value={{identity:[project.id,project.revision,clipId,transitionId,frame].join("/"),focusEffect:setEffectFocus,preview:previewGesture,commit:submit,simulate:(fn)=>{simulating.current=true;try{fn();}finally{simulating.current=false;}}}}><div className="cha-editor" ref={root} onKeyDown={keyboard} tabIndex={-1}>
      <input
        type="file"
        ref={chooser}
        accept="video/*,audio/*,image/*,.mov,.mxf,.mkv,.ts,.mts,.m2ts,.webm,.flac,.aif,.aiff,.wav"
        multiple
        hidden
        onChange={(e) => {
          importFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <header className="cha-editor-header">
        <button
          className="cha-to-projects"
          type="button"
          title="Все проекты"
          aria-label="Все проекты"
          onClick={back}
        >
          <Glyph name="ChevronLeft" size={15} />
          <span className="cha-logomark">
            <i />
            <i />
            <i />
          </span>
          <span>
            CHA<span className="cha-logotype-thin"> / VE</span>
          </span>
        </button>
        <div className="cha-heading">
          <span title={t.name}>{t.name}</span>
          <small title={project.lastEdit} aria-live="polite">{busy ? "Сохранение…" : "r" + project.revision}</small>
          <SequenceTabs busy={busy} p={project} submit={submit}/>
        </div>
        <div className="cha-head-actions">
          <Action
            icon="MessagesSquare"
            label="Открыть чат с монтажёром CHA-ve"
            active={panel === "chat"}
            onClick={() => setPanel("chat")}
          >
            <span>CHA-ve</span>
          </Action>
          <button
            type="button"
            className="cha-export-button"
            aria-pressed={panel === "export"}
            onClick={() => setPanel("export")}
          >
            <Glyph name="Upload" size={15} />
            Экспорт
          </button>
        </div>
      </header>
      <nav className="cha-workbar" aria-label="Панели монтажной">
        {(["media", "effects", "angles"] as const).map((tab, i) => (
          <Action
            key={tab}
            active={left && library === tab}
            aria-pressed={left && library === tab}
            label={labels[tab]}
            icon={["FolderOpen", "WandSparkles", "PanelsTopLeft"][i]}
            onClick={() => displayLibrary(tab)}
          >
            {labels[tab]}
          </Action>
        ))}
        <WorkspaceSelect value={panel==="production"?"studio/"+studioTab:panel==="chat"?"":(panel??"")} select={id=>{
          if(id.startsWith("studio/")){setStudioTab(id.slice(7));setSide("production");}
          else if(id==="grade"){if(!colorRoom)toggleColorRoom();}
          else {setSide(id ? id as Side : null);if(id==="editdesk")setEditTab("edit");}
          if(width<1110)setLeftOpen(false);
        }}/>
        <div className="cha-frequent-desks">
          <Action label="Аудиомикшер и запись закадра" icon="AudioLines" active={panel==="mixer"} onClick={()=>setPanel("mixer")}>Микшер</Action>
          <Action label="Рабочее место цветокоррекции" icon="Palette" active={colorRoom} onClick={toggleColorRoom}>Цвет</Action>
        </div>
        <div className="cha-workbar-end" />
        <Action
          active={panel === "inspector"}
          aria-pressed={panel === "inspector"}
          label="Инспектор"
          icon="SlidersHorizontal"
          onClick={() => setPanel("inspector")}
        >
          Инспектор
        </Action>
      </nav>
      <div
        className={
          "cha-topdeck" +
          (left ? " with-library" : "") +
          (colorRoom ? " color-room" : "") +
          (panel ? " with-side" : "") +
          (compact ? " is-compact" : "")
        }
      >
        {left && (
          <aside
            className="cha-library"
            aria-label={labels[library]}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                setDraggingFiles(true);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                setDraggingFiles(false);
            }}
            onDrop={(e) => {
              if (!e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              setDraggingFiles(false);
              importFiles(Array.from(e.dataTransfer.files));
            }}
          >
            <div className="cha-panel-head">
              <b>{labels[library]}</b>
              {library === "media" && (
                <>
                  <small>{project.media.length}</small>
                  <span />
                  <Action
                    label="Поиск исходников"
                    icon="Search"
                    active={searching}
                    onClick={() => {
                      setSearching(!searching);
                      if (searching) setQuery("");
                    }}
                  />
                </>
              )}
              {compact && (
                <Action
                  label="Скрыть панель"
                  icon="X"
                  onClick={() => setLeftOpen(false)}
                />
              )}
            </div>
            <div
              className={
                "cha-library-body" + (draggingFiles ? " is-file-over" : "")
              }
            >
              {library === "media" && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    className="cha-import"
                    onClick={openFiles}
                  >
                    <Glyph name="Import" size={15} />
                    Импорт файлов
                  </button>
                  {source?.hasAudio && range && (
                    <SpeechPanel
                      key={source.id}
                      project={project}
                      media={source}
                      frame={frame}
                      onAudition={() => setPlaying(false)}
                      edit={edit}
                    />
                  )}
                  {searching && (
                    <input
                      autoFocus
                      type="search"
                      className="cha-search"
                      value={query}
                      aria-label="Поиск по медиатеке"
                      placeholder="Имя, метки, сцена…"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  )}
                  <MediaPool project={project} refresh={refresh} query={query} sourceId={sourceId} range={range} busy={busy} upload={openFiles} open={(m,sub)=>{
                    pickSource(m);
                    if(sub)setRanges(v=>({...v,[m.id]:subclipRange(sub,t.fps)}));
                  }}/>
                </>
              )}
              {library === "effects" && (
                <div className="cha-effects">
                  <button
                    className="cha-effect"
                    type="button"
                    disabled={busy}
                    onClick={() => addTitle()}
                  >
                    <span className="cha-effect-tile">Tt</span>
                    <span>
                      <b>Текстовый титр</b>
                      <small>Добавить у курсора</small>
                    </span>
                    <Glyph name="Plus" size={14} />
                  </button>
                  <button className="cha-effect" type="button" disabled={busy} onClick={() => addTitle(false, true)}>
                    <span className="cha-effect-tile">T+</span>
                    <span><b>Text+</b><small>Макет, оформление и анимация</small></span>
                    <Glyph name="Plus" size={14} />
                  </button>
                  <button
                    className="cha-effect"
                    type="button"
                    disabled={busy}
                    onClick={() => addTitle(true)}
                  >
                    <span className="cha-effect-tile cha-lower-tile">Tt</span>
                    <span>
                      <b>Нижняя треть</b>
                      <small>Подпись внизу кадра</small>
                    </span>
                    <Glyph name="Plus" size={14} />
                  </button>
                  <TransitionPanel
                    project={project}
                    clip={clip}
                    current={transition}
                    select={selectTransition}
                    submit={submit}
                    busy={busy}
                  />
                  <div className="cha-preset-section">
                    <b>Цвет клипа</b>
                    <div>
                      <button
                        disabled={!canGrade}
                        type="button"
                        onClick={() =>
                          change({ brightness: 0, contrast: 1, saturation: 0 })
                        }
                      >
                        Монохром
                      </button>
                      <button
                        disabled={!canGrade}
                        type="button"
                        onClick={() =>
                          change({
                            brightness: 0,
                            contrast: 1.2,
                            saturation: 1.1,
                          })
                        }
                      >
                        Контраст
                      </button>
                      <button
                        disabled={!canGrade}
                        type="button"
                        onClick={() =>
                          change({ brightness: 0, contrast: 1, saturation: 1 })
                        }
                      >
                        Сбросить цвет
                      </button>
                    </div>
                  </div>
                  <div className="cha-preset-section">
                    <b>Звук клипа</b>
                    <div>
                      <button
                        disabled={!canMix}
                        type="button"
                        onClick={() => change({ gain: -12 })}
                      >
                        Фон −12 dB
                      </button>
                      <button
                        disabled={!canMix}
                        type="button"
                        onClick={() => change({ gain: 0 })}
                      >
                        0 dB
                      </button>
                      <button
                        disabled={
                          !canMix ||
                          clipLane?.kind !== "audio" ||
                          !clip ||
                          clip.duration < 2
                        }
                        type="button"
                        title="Четверть секунды на каждом краю аудиоклипа"
                        onClick={() => {
                          if (!clip) return;
                          const f = Math.min(
                            Math.max(1, Math.round(t.fps / 4)),
                            Math.floor(clip.duration / 2),
                          );
                          change({ fadeIn: f, fadeOut: f });
                        }}
                      >
                        Плавные края
                      </button>
                      <button
                        disabled={
                          !canMix ||
                          clipLane?.kind !== "video" ||
                          !clip ||
                          clip.audioMuted ||
                          clip.gain <= -60
                        }
                        type="button"
                        onClick={() => {
                          if (!clip) return;
                          try {
                            const r = extractAudio(project, clip);
                            submit(r.ops, () => select(r.id, r.track));
                          } catch (cause) {
                            setNotice(err(cause));
                          }
                        }}
                      >
                        Вынести звук на дорожку
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {library === "angles" && (
                <MulticamPanel
                  project={project}
                  frame={frame}
                  playing={playing}
                  source={source}
                  sourceFrame={range?.cursor}
                  busy={busy}
                  edit={edit}
                  cut={recordCamera}
                  openFiles={openFiles}
                  onProgram={() => setScreen("program")}
                  onPlayback={() => {
                    setScreen("program");
                    if (!playing && frame >= endFrame(t)) setFrame(0);
                    setPlaying(!playing);
                  }}
                />
              )}
            </div>
          </aside>
        )}
        <section className="cha-viewers" aria-label="Просмотр">
          <div className="cha-panel-head cha-view-head">
            <div className="cha-preview-tabs">
              <button
                type="button"
                data-selected={shown === "program"}
                onClick={() => switchScreen("program")}
              >
                Программа
              </button>
              <button
                disabled={!source}
                title={!source ? "Выберите файл в медиатеке" : "Показать исходник"}
                data-selected={shown === "source"}
                type="button"
                onClick={() => switchScreen("source")}
              >
                Исходник
              </button>
              {width >= 950 && (
                <Action
                  icon="Columns2"
                  label="Исходник и программа рядом"
                  active={dual}
                  title={source ? "Исходник и программа рядом" : "Выберите файл в медиатеке"}
                  disabled={!source}
                  onClick={() => switchScreen(dual ? "program" : "dual")}
                />
              )}
            </div>
            <span />
            <Action label="Видеоприборы под монитором" icon="SlidersHorizontal" active={scopeDock} onClick={()=>colorRoom ? setShowColorScopes(!scopeDock) : submit([{op:"scopeDisplay",patch:{dock:!scopeDock}}])} />
            <small>
              {t.width} × {t.height} <i /> {rateLabel(t)} fps
            </small>
          </div>
          {trimMode ? (
            <PrecisionPanel
              draft={staged}
              project={project}
              clip={clip}
              mode={trimMode}
              edge={edge}
              setEdge={(v) => {
                setEdge(v);
                setDelta(0);
              }}
              delta={delta}
              setDelta={setDelta}
              commit={commitTrim}
              close={() => chooseTool(null)}
              busy={busy}
            />
          ) : (
            <div className={"cha-screens" + (dual ? " is-dual" : "")}>
              {(shown === "source" || dual || (shown === "dual" && !dual)) &&
                source &&
                range && (
                  <SourceViewer
                    key={source.id}
                    media={source}
                    project={project}
                    range={range}
                    onRange={setRange}
                    onUse={()=>{setEditTab("uses");setSide("editdesk");}}
                    onPlay={() => setPlaying(false)}
                    programPlaying={playing}
                    onAppend={() => insertSource("append")}
                    onInsert={() => insertSource("insert")}
                    onOverwrite={() => insertSource("overwrite")}
                    busy={busy}
                  />
                )}
              {(shown === "program" || dual) && (
                <div className="cha-program">
                  <Monitor
                    project={liveProject}
                    selected={clipId}
                    selectClip={(id,track)=>{select(id,track);setPlaying(false);}}
                    disabled={busy}
                    frame={frame}
                    onFrame={setFrame}
                    playing={playing}
                    shuttleRate={shuttleRate}
                    onPlaying={v=>{setShuttleRate(1);setPlaying(v);}}
                  />
                </div>
              )}
            </div>
          )}
          {scopeDock && <SignalScopes docked submit={submit} project={liveProject} clip={liveProject.timeline.clips.find(c=>c.id===clipId)} frame={frame}/>}
        </section>
        {panel && (
          <aside
            className={"cha-side" + (panel === "chat" ? " cha-chat" : "")}
            aria-label={sideLabel[panel]}
          >
            <div className="cha-panel-head">
              <b>{sideLabel[panel]}</b>
              {(panel==="inspector" || colorRoom)&&<select aria-label="Объект инспектора" className="cha-inspector-objects" value={transition?"transition/"+transition.id:clipId?"clip/"+clipId:""} onChange={e=>{
                const [kind,id]=e.target.value.split("/");
                if(kind==="transition"){selectTransition(id);return;}
                const c=t.clips.find(c=>c.id===id);if(c){select(c.id,c.track);seek(c.start);}
                else select(null,trackId);
              }}>
                <option value="">Таймлайн</option>
                {t.tracks.filter(tr=>(!colorRoom || tr.kind === "video") && t.clips.some(c=>c.track===tr.id)).map(tr=><optgroup key={tr.id} label={tr.name}>{t.clips.filter(c=>c.track===tr.id).sort((a,b)=>a.start-b.start).map(c=><option key={c.id} value={"clip/"+c.id}>{timecode(c.start, t)} · {project.media.find(m=>m.id===c.media)?.name??c.text}</option>)}</optgroup>)}
                {!colorRoom && !!t.transitions?.length&&<optgroup label="Переходы">{t.transitions.map(tr=><option key={tr.id} value={"transition/"+tr.id}>{transitionNames[tr.kind]} · {timecode(transitionWindow(t,tr).cut, t)}</option>)}</optgroup>}
              </select>}
              <span />
              <Action
                label="Закрыть панель"
                icon="PanelRightClose"
                onClick={() => setSide(null)}
              />
            </div>
            {panel==="chat" && <div className="cha-chat-context"><Glyph name="Layers3"/><span>{clipAsset?.name || clip?.text || lane?.name || t.name}</span><b>{timecode(frame,t)}</b></div>}
            <div className="cha-side-body" key={panel}>
              {panel==="production"?<ProductionPanel tab={studioTab} openChat={text=>{sessionStorage.setItem("cha-ve-draft-"+project.id,text);setSide("chat");}} project={project} playing={playing} frame={frame} seek={seek} source={sourceId} openSource={(id,first,last)=>{const m=project.media.find(v=>v.id===id);if(!m)return;pickSource(m);setRanges(r=>({...r,[id]:{first,last,cursor:first}}));submit([{op:"sourceMarks",media:id,in:first,out:last}]);}} range={range} track={trackId} clip={clip} edit={edit} refresh={refresh} select={select}/>:panel==="composition"?<CompositionPanel project={project} clip={clip} frame={frame} select={select} submit={submit} refresh={refresh} busy={busy}/>:panel==="subtitles"?<SubtitlePanel project={project} frame={frame} track={trackId} select={(id,tr,f)=>{select(id,tr);seek(f);}} submit={submit} busy={busy}/>:panel==="mixer"?<MixerPanel project={liveProject} frame={frame} clip={clip} submit={submit} play={setPlaying} refresh={refresh} seek={seek}/>:panel==="editdesk"?<SourceTimelinePanel project={project} source={source} cursor={range?.cursor} frame={frame} clip={clip} group={group.filter(id=>t.clips.some(c=>c.id===id))} busy={busy} execute={insertSource} conflict={conflict} match={match} seek={seek} mark={markSequence} use={jumpUse} submit={submit} tab={editTab} setTab={setEditTab}/>:panel === "chat" ? (
                chat
              ) : panel==="sequences" ? <SequencePanel busy={busy} p={liveProject} clip={clip} frame={frame} track={trackId} submit={submit}/> : colorRoom ? (
                clip && clipLane?.kind === "video"
                  ? <div className="cha-finishing">
                      <GradeInspector key={clip.id} project={liveProject}
                        clip={liveProject.timeline.clips.find(c => c.id === clip.id) ?? clip}
                        frame={frame} locked={clipLane.locked || busy} submit={submit}/>
                    </div>
                  : <p className="cha-hint">Выберите изображение или видеоклип на таймлайне.</p>
              ) : panel === "export" ? (
                <Delivery
                  project={project}
                  render={(f) => {
                    void perform(() => render(f));
                  }}
                  busy={busy}
                />
              ) : (
                <>
                  {transition ? <section className="cha-inspector"><div className="cha-inspect-name"><Glyph name="Film"/><b>Переход</b></div><TransitionPanel project={project} clip={clip} current={transition} select={selectTransition} submit={submit} busy={busy}/></section> : <Inspector
                    frame={frame}
                    onFrame={seek}
                    submit={submit}
                    project={liveProject}
                    clip={liveProject.timeline.clips.find(c=>c.id===clipId)}
                    change={change}
                    changeTrack={(track) => {
                      if (clip)
                        submit(
                          [{ op: "change", id: clip.id, patch: { track } }],
                          () => setTrackId(track),
                        );
                    }}
                    locked={clipLane?.locked ?? false}
                    onRename={(name) =>
                      submit([{ op: "settings", patch: { name } }])
                    }
                    onSettings={(width, height) =>
                      submit([{ op: "settings", patch: { width, height } }])
                    }
                    busy={busy}
                  />}
                  {clip?.motion && !transition && <MotionPanel project={project} clip={clip} edit={edit} track={trackId} frame={frame} onFrame={seek}/>}
                  {clip && !transition && (
                    <LinkPanel
                      clip={clip}
                      project={project}
                      submit={submit}
                      busy={busy}
                    />
                  )}
                </>
              )}
            </div>
          </aside>
        )}
      </div>
      <EditorTimeline
        group={group}
        staged={staged}
        tool={trimMode}
        chooseTool={chooseTool}
        inspect={()=>{setSide("inspector");if(width<1110)setLeftOpen(false);}}
        onDraft={(value, boundary) => {
          setEdge(boundary);
          setDelta(value);
        }}
        selectTransition={selectTransition}
        transitionId={transitionId}
        project={project}
        frame={frame}
        playing={playing}
        setFrame={seek}
        clipId={clipId}
        trackId={trackId}
        select={select}
        busy={busy}
        submit={submit}
        insert={insert}
        message={setNotice}
        split={split}
        remove={remove}
        addTrack={addTrack}
        addTitle={addTitle}
        mark={mark}
        undo={() => historyAction("undo")}
        redo={() => historyAction("redo")}
      />
      {agentResult && <div className="cha-agent-result" role="status"><Glyph name="MessagesSquare"/><div><b>CHA-ve · r{agentResult.revision}</b><span title={agentResult.label}>{agentResult.parameters.join(" · ") || agentResult.label}</span></div>
        {agentResult.clip && <button onClick={revealAgentClip}>К правке</button>}
        <button disabled={busy || !project.canUndo || project.revision!==agentResult.revision} title="Отменить эту ревизию" onClick={()=>{historyAction("undo");setAgentResult(null);}}>Отменить</button>
        <Action label="Закрыть результат CHA-ve" icon="X" onClick={()=>setAgentResult(null)}/></div>}
      {notice && (
        <div role="status" className="cha-toast">
          {notice}
          <Action
            icon="X"
            label="Закрыть сообщение"
            onClick={() => setNotice("")}
          />
        </div>
      )}
      {markerDraft && (
        <dialog onKeyDown={containDialogFocus} className="cha-marker-dialog" aria-label="Новый маркер"
          ref={el => { if (el && !el.open) el.showModal(); }}
          onCancel={() => setMarkerDraft(null)}>
          <form
            aria-label="Новый маркер"
            className="cha-marker-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!markerDraft.label.trim()) return;
              submit(
                [
                  {
                    op: "marker",
                    frame: markerDraft.frame,
                    label: markerDraft.label.trim(),
                  },
                ],
                () => setMarkerDraft(null),
              );
            }}
          >
            <strong>Новый маркер</strong>
            <span>{timecode(markerDraft.frame, t)}</span>
            <input
              autoFocus
              maxLength={160}
              placeholder="Название маркера"
              aria-label="Название маркера"
              value={markerDraft.label}
              onKeyDown={(e) => {
                if (e.key === "Escape") setMarkerDraft(null);
              }}
              onChange={(e) =>
                setMarkerDraft({ ...markerDraft, label: e.target.value })
              }
            />
            <div>
              <button
                type="button"
                className="cha-outline"
                onClick={() => setMarkerDraft(null)}
              >
                Отмена
              </button>
              <button
                type="submit"
                className="cha-primary"
                disabled={busy || !markerDraft.label.trim()}
              >
                Добавить
              </button>
            </div>
          </form>
        </dialog>
      )}
    </div></InspectorGesture.Provider>
  );
}
