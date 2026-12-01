import { MotionOverlay } from "./MotionOverlay";
import {withWindowTracks} from "./grade-motion";
import {hasMix} from "./mixer";
import {useReverseAudio} from "./reverse-audio";
import { audioHz, frameSamples } from "./timebase";
import {projectForMonitor} from "./sequences";
import {GradeWindowOverlay} from "./GradeWindowOverlay";
import {TitleVisual} from "./TitleVisual";
import { TransformOverlay, visibleObjects, type ViewerTool } from "./TransformOverlay";
import {geometryCSS} from "./geometry";
import {useSyncExternalStore} from "react";
import {readGradeView,watchGradeView} from "./grade-preview";
import {GradePicture} from "./GradePicture";
import { ExposureOverlay } from "./ExposureOverlay";
import { atFrame, evaluateClip, clipLookup, type Lookup } from "./finishing";
import { evaluateTransitions, blackEnvelope } from "./transitions";
import { LutPicture } from "./LutPicture";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties } from "react";
import { endFrame, timecode } from "./model";
import type { Clip, Media, Project, Track } from "./model";
import { previewUrl } from "./urls";
import "./monitor.css";

type Props = {
  shuttleRate?:number;
  selected?:string|null;
  selectClip?:(id:string,track:string)=>void;
  disabled?:boolean;
  project: Project;
  frame: number;
  onFrame: (n: number) => void;
  playing: boolean;
  onPlaying: (v: boolean) => void;
};
type Layer = { clip: Clip; track: Track; media?: Media; lut?: Lookup; luts?: Lookup[] };
type AssetElement = HTMLMediaElement | HTMLImageElement;
type Slot = {
  element: AssetElement;
  starting: boolean;
  target?: number;
  gain?: GainNode;
};
const clamp = (n: number, low: number, high: number) =>
  Math.max(low, Math.min(n, high));

function opacity(clip: Clip, local: number) {
  const attack = clip.fadeIn ? clamp(local / clip.fadeIn, 0, 1) : 1;
  const release = clip.fadeOut
    ? clamp(
        (clip.duration - (clip.crossAudioOut ? 0 : 1) - local) / clip.fadeOut,
        0,
        1,
      )
    : 1;
  return attack * release;
}

// Each clip owns a decoder, so two trims of the same source can play simultaneously.
class PlaybackDeck {
  slots = new Map<string, Slot>();
  private context?: AudioContext;
  private sources = new WeakMap<
    HTMLMediaElement,
    MediaElementAudioSourceNode
  >();
  error = "";

  attach(id: string, element: AssetElement | null) {
    const previous = this.slots.get(id);
    if (previous?.element === element) return;
    if (previous) {
      if (previous.element instanceof HTMLMediaElement) {
        previous.element.pause();
        this.sources.get(previous.element)?.disconnect();
      }
      previous.gain?.disconnect();
      this.slots.delete(id);
    }
    if (element) this.slots.set(id, { element, starting: false });
  }

  // The capture listener also unlocks audio when playback starts from a timeline shortcut.
  unlock() {
    try {
      this.context ??= new AudioContext();
      if (this.context.state === "suspended")
        void this.context.resume().catch(() => {});
    } catch {
      /* The media element still provides its native volume control. */
    }
  }

  private volume(
    slot: Slot,
    element: HTMLMediaElement,
    value: number,
    next: number,
    interval: number,
  ) {
    const ctx = this.context;
    if (ctx?.state === "running" && !slot.gain) {
      const source =
        this.sources.get(element) ?? ctx.createMediaElementSource(element);
      this.sources.set(element, source);
      slot.gain = ctx.createGain();
      source.connect(slot.gain).connect(ctx.destination);
    }
    if (slot.gain && ctx) {
      const param = slot.gain.gain;
      const now = ctx.currentTime;
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now);
      if (next !== value) param.linearRampToValueAtTime(next, now + interval);
      element.volume = 1;
    } else {
      element.volume = Math.min(1, value);
    }
  }

  prepare(layers: Layer[], position: number, fps: number, rolling: boolean, chase=false) {
    const at = Math.floor(position);
    let ready = true;
    for (const { clip, track, media } of layers) {
      const local = position - clip.start;
      if (!clip.media || at < clip.start - fps || local >= clip.duration)
        continue;
      const active = local >= 0;
      if (!media) {
        if (active) this.error = "Исходник отсутствует в проекте";
        continue;
      }
      const slot = this.slots.get(clip.id);
      if (!slot) {
        if (active) ready = false;
        continue;
      }
      const el = slot.element;
      if (el instanceof HTMLImageElement) {
        if (active && el.complete && !el.naturalWidth)
          this.error = "Не удалось открыть «" + media.name + "»";
        if (active && !el.complete) ready = false;
        continue;
      }
      if (el.error) {
        if (active)
          this.error = "Не удалось воспроизвести «" + media.name + "»";
        continue;
      }
      if (!el.readyState) {
        if (active) ready = false;
        continue;
      }
      const sourceTime = track.kind==="audio" ? (frameSamples(clip.source,fps)+(clip.audioOffsetSamples??0))/audioHz+Math.max(local,0)/fps : (clip.source+Math.max(local,0))/fps;
      const precise=track.kind==="audio" && !rolling ? 0.5/audioHz : 0.0005;
      const target = Number.isFinite(el.duration)
        ? Math.min(sourceTime, Math.max(0, el.duration - 0.00001))
        : sourceTime;
      const tolerance =
        rolling && active ? clamp(2 / fps, 0.055, 0.12) : precise;
      const changedSeek = Math.abs((slot.target ?? -1) - target) > precise;
      if (
        Math.abs(el.currentTime - target) > tolerance &&
        (!el.seeking || (!rolling && changedSeek&&!chase))
      ) {
        el.currentTime = target;
        slot.target = target;
      }
      if (
        active &&
        (el.seeking || el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
      )
        ready = false;
      const audible =
        media.hasAudio || track.kind === "audio" || media.kind === "audio";
      el.muted = !audible || !!clip.audioMuted || !!clip.renderSilent;
      if (audible) {
        const amplitude =
          active &&
          !clip.audioMuted &&
          !clip.renderSilent &&
          atFrame(clip, "gain", Math.floor(local)) > -60
            ? Math.pow(10, atFrame(clip, "gain", Math.floor(local)) / 20)
            : 0;
        const value = amplitude * opacity(clip, local);
        const next = rolling ? amplitude * opacity(clip, local + 1) : value;
        this.volume(slot, el, value, next, 1 / fps);
      }
      if (!active && !el.paused) el.pause();
    }
    return ready;
  }

  run(layers: Layer[], frame: number, rate=1) {
    for (const { clip } of layers) {
      if (clip.start > frame || frame >= clip.start + clip.duration) continue;
      const slot = this.slots.get(clip.id);
      if (!slot || !(slot.element instanceof HTMLMediaElement)) continue;
      const el = slot.element;
      if(el.playbackRate!==rate)el.playbackRate=rate;
      if (!el.paused || el.ended || slot.starting) continue;
      slot.starting = true;
      void el
        .play()
        .catch((e: Error) => {
          if (e.name !== "AbortError" && this.slots.get(clip.id) === slot) {
            this.error =
              "Проигрыватель не смог запустить дорожку. Нажмите воспроизведение ещё раз.";
          }
        })
        .finally(() => {
          slot.starting = false;
        });
    }
  }

  position(layers: Layer[], frame: number, fps: number) {
    for (const { clip, track } of layers) {
      if (frame < clip.start || frame >= clip.start + clip.duration) continue;
      const el = this.slots.get(clip.id)?.element;
      if (
        el instanceof HTMLMediaElement &&
        !el.paused &&
        !el.seeking &&
        !el.ended
      ) {
        return clip.start + el.currentTime * fps - (track.kind==="audio"?(frameSamples(clip.source,fps)+(clip.audioOffsetSamples??0))*fps/audioHz:clip.source);
      }
    }
  }

  pause() {
    for (const { element } of this.slots.values()) {
      if (element instanceof HTMLMediaElement && !element.paused)
        element.pause();
    }
  }

  dispose() {
    this.pause();
    if (this.context) void this.context.close().catch(() => {});
  }
}

function PictureLayer({
  layer,
  projectId,
  projectHeight, projectWidth, selected, onTextBox, showGuides,
  frame,
  deck,
  refresh,
}: {
  layer: Layer;
  projectId: string;
  projectHeight: number; projectWidth:number; selected:boolean; onTextBox:boolean; showGuides:boolean;
  frame: number;
  deck: PlaybackDeck;
  refresh: () => void;
}) {
  const { clip: raw, track, media } = layer;
  const clip = evaluateClip(raw, frame - raw.start);
  const view=useSyncExternalStore(watchGradeView,()=>readGradeView(clip.id));
  const windowNode=view.windowEdit?clip.gradeGraph?.nodes.find(n=>n.id===view.selected&&n.correction?.window):undefined;
  const graphPicture=Boolean(clip.gradeGraph||view.mode && view.mode!=="after");
  const asset = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const filter = "cha-grade-" + useId().replace(/[^\w-]/g, "");
  const bind = useCallback(
    (node: AssetElement | null) => {
      asset.current =
        node instanceof HTMLAudioElement
          ? null
          : (node as HTMLVideoElement | HTMLImageElement | null);
      deck.attach(clip.id, node);
    },
    [deck, clip.id],
  );
  const local = frame - clip.start;
  const visible = local >= 0 && local < clip.duration;
  const alpha = opacity(clip, local) * (clip.opacity ?? 1);
  if (!clip.media) return <TitleVisual clip={clip} raw={raw} width={projectWidth} height={projectHeight} frame={frame} alpha={alpha} black={blackEnvelope(clip,local)} visible={visible} editable={selected&&onTextBox}/>;
  if (!media) return null;
  const src = previewUrl(projectId, media);
  const signals = {
    onLoadedMetadata: refresh,
    onLoadedData: refresh,
    onSeeked: refresh,
    onCanPlay: refresh,
    onError: refresh,
  };
  if (track.kind === "audio" || media.kind === "audio")
    return <audio ref={bind} src={src} preload="auto" {...signals} />;
  const graded = !graphPicture && (clip.brightness !== 0 || clip.contrast !== 1 || clip.saturation !== 1);
  const intercept = (1 - clip.contrast) / 2 + clip.brightness;
  const style: CSSProperties = {
    opacity: alpha,
    objectFit: clip.fit,
    objectPosition: (clip.panX + 1) * 50 + "% " + (clip.panY + 1) * 50 + "%",
    ...geometryCSS(clip,projectWidth,projectHeight),
    filter:
      [
        graded ? "url(#" + filter + ")" : "",
        clip.blackIn || clip.blackOut
          ? `brightness(${blackEnvelope(clip, local)})`
          : "",
      ]
        .filter(Boolean)
        .join(" ") || undefined,
    visibility: visible ? "visible" : "hidden",
  };
  return (
    <>
      {graded && (
        <svg className="cha-monitor-filters" aria-hidden="true">
          <defs>
            <filter
              id={filter}
              colorInterpolationFilters="sRGB"
              x="0"
              y="0"
              width="100%"
              height="100%"
            >
              <feComponentTransfer>
                <feFuncR
                  type="linear"
                  slope={clip.contrast}
                  intercept={intercept}
                />
                <feFuncG
                  type="linear"
                  slope={clip.contrast}
                  intercept={intercept}
                />
                <feFuncB
                  type="linear"
                  slope={clip.contrast}
                  intercept={intercept}
                />
              </feComponentTransfer>
              <feColorMatrix type="saturate" values={String(clip.saturation)} />
            </filter>
          </defs>
        </svg>
      )}
      {media.kind === "image" ? (
        <img
          ref={bind}
          data-managed-display={media.colorPreview?"true":undefined}
          data-signal-clip={clip.id}
          className="cha-monitor-source"
          alt=""
          draggable={false}
          src={src}
          style={layer.lut || graphPicture ? { ...style, visibility: "hidden" } : style}
          onLoad={refresh}
          onError={refresh}
        />
      ) : (
        <video
          ref={bind}
          data-managed-display={media.colorPreview?"true":undefined}
          data-signal-clip={clip.id}
          className="cha-monitor-source"
          src={src}
          style={layer.lut || graphPicture ? { ...style, visibility: "hidden" } : style}
          playsInline
          preload="auto"
          {...signals}
        />
      )}
      {showGuides&&visible&&windowNode&&!track.locked&&<GradeWindowOverlay clip={clip} node={windowNode} media={media} width={projectWidth} height={projectHeight}/>}
      {graphPicture && <GradePicture source={asset} clip={clip} legacy={layer.lut} luts={layer.luts} style={style} width={media.width} height={media.height} view={view}/>}
      {layer.lut && !graphPicture && (
        <LutPicture
          source={asset}
          lut={layer.lut}
          style={style}
          width={media.width}
          height={media.height}
        />
      )}
    </>
  );
}

type Glyph =
  | "previous"
  | "next"
  | "first"
  | "last"
  | "play"
  | "pause"
  | "expand"
  | "collapse";
function Icon({ glyph }: { glyph: Glyph }) {
  const paths: Record<Glyph, string> = {
    first: "M5 5v14 M18 5l-10 7 10 7z",
    last: "M19 5v14 M6 5l10 7-10 7z",
    previous: "M15 5l-7 7 7 7",
    next: "M9 5l7 7-7 7",
    play: "M7 4l13 8-13 8z",
    pause: "M6 4h4v16H6z M14 4h4v16h-4z",
    expand: "M9 4H4v5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5",
    collapse: "M4 9h5V4 M15 4v5h5 M20 15h-5v5 M9 20v-5H4",
  };
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill={glyph === "play" || glyph === "pause" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[glyph]} />
    </svg>
  );
}

export function Monitor({
  project,
  frame,
  onFrame,
  playing,
  onPlaying, selected,selectClip,disabled, shuttleRate=1,
}: Props) {
  const [tool,setTool]=useState<ViewerTool>("transform"),[magnification,setMagnification]=useState(1);
  const bay=useRef<HTMLDivElement>(null);
  const [pan,setPan]=useState({x:0,y:0}), panDrag=useRef<{x:number;y:number;ox:number;oy:number}|null>(null);
  const viewerZoom=(n:number)=>{setMagnification(n);if(n<=1)setPan({x:0,y:0});};
  useEffect(()=>{
    const el=bay.current;if(!el)return;
    const wheel=(e:WheelEvent)=>{
      if(!e.altKey&&!e.ctrlKey)return;
      e.preventDefault();const levels=[.5,1,1.5,2],i=levels.indexOf(magnification);
      viewerZoom(levels[clamp(i+(e.deltaY<0?1:-1),0,levels.length-1)]);
    };
    el.addEventListener("wheel",wheel,{passive:false});return()=>el.removeEventListener("wheel",wheel);
  },[magnification]);
  const section = useRef<HTMLElement>(null);
  const [deck] = useState(() => new PlaybackDeck());
  const [notice, setNotice] = useState("");
  const loadingTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const waiting=useRef(false);
  const [loadingFrame,setLoadingFrame]=useState(false);
  useEffect(()=>()=>clearTimeout(loadingTimer.current),[]);
  useReverseAudio(project,frame,playing?shuttleRate:0,undefined,setNotice);
  const [full, setFull] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const evaluated = useMemo(
    () => evaluateTransitions(projectForMonitor(project)),
    [project.timeline, project.media],
  );
  const tl = evaluated.timeline;
  const fps = tl.fps;
  const end = useMemo(() => endFrame(tl), [tl]);
  // Only replace the running Program; paused editing, node comparison and pixel picking keep their live layers.
  const cached=playing&&!project.timeline.colorManagement?.enabled?project.playbackCache?.find(r=>r.first<=frame&&frame<r.last):undefined;
  const chunkSize=Math.round(fps*4),managedScreen=!!project.timeline.colorManagement?.enabled;
  const chunk=managedScreen?Math.floor(Math.min(frame,Math.max(0,end-1))/chunkSize)*chunkSize:0;
  const layers = useMemo(() => {
    if(cached){
      const id="cache-"+cached.id,track:Track={id,name:"Render cache",kind:"video",muted:false,locked:false};
      const clip:Clip={id,media:id,track:id,start:cached.first,source:0,duration:cached.last-cached.first,text:"",gain:0,fadeIn:0,fadeOut:0,brightness:0,contrast:1,saturation:1,fit:"contain",panX:0,panY:0,size:7,color:"#ffffff"};
      return [{track,clip,media:{id,name:"Render cache",kind:"video",width:tl.width,height:tl.height,hasAudio:true,seconds:clip.duration/fps,cacheFile:cached.id}}] as Layer[];
    }
    const media = new Map(evaluated.media.map((item) => [item.id, item]));
    const byTrack = new Map<string, Clip[]>();
    for (const clip of tl.clips) {
      const group = byTrack.get(clip.track);
      if (group) group.push(clip);
      else byTrack.set(clip.track, [clip]);
    }
    const rows=tl.tracks.flatMap((track) =>
      track.muted
        ? []
        : (byTrack.get(track.id) ?? []).map((clip) => ({
            clip:clip.gradeGraph?{...clip,gradeGraph:withWindowTracks(clip.gradeGraph,tl.motionTracks)}:clip,
            track,
            media: clip.media ? media.get(clip.media) : undefined,
            lut: track.kind === "video" ? clipLookup(tl, clip) : undefined,
            luts:tl.luts,
          })),
    );
    const display:Layer[]=[];
    if(managedScreen&&end>0){
      for(const start of [chunk,chunk+chunkSize]){
        if(start>=end)continue;
        const id="__CHA_SCREEN_"+start,duration=Math.min(chunkSize,end-start),ref=tl.clips[0];
        const clip:Clip={...ref,id,media:id,track:id,start,source:0,duration,gain:-60,fadeIn:0,fadeOut:0,opacity:1,curves:undefined,renderSilent:true,audioMuted:true,brightness:0,contrast:1,saturation:1,blackIn:0,blackOut:0,gradeGraph:undefined,zoom:1,zoomX:1,zoomY:1,rotation:0,translateX:0,translateY:0,cropLeft:0,cropTop:0,cropRight:0,cropBottom:0,flipX:false,flipY:false,fit:"contain",panX:0,panY:0};
        display.push({clip,track:{id,name:"SDR Viewer",kind:"video",muted:false,locked:false},media:{id,name:"SDR-прокси оригинала",width:tl.width,height:tl.height,hasAudio:false,kind:"video",seconds:duration/fps,colorPreview:{revision:project.revision,sequence:project.timeline.sequences?.active??"main",start}}});
      }
    }
    if(hasMix(project.timeline) && end>0){
      const ref=tl.clips[0], id="__CHA_MASTER",master:Layer={clip:{...ref,id,media:id,track:id,start:0,source:0,duration:end,gain:0,fadeIn:0,fadeOut:0,curves:undefined,renderSilent:false,audioMuted:false,audioOffsetSamples:0},
        track:{id,name:"Master",kind:"audio",muted:false,locked:false},media:{id,name:"Master",width:0,height:0,hasAudio:true,kind:"audio",seconds:end/fps,mixPreview:{revision:project.revision,sequence:project.timeline.sequences?.active??"main"}}};
      return [master,...rows.filter(l=>l.track.kind!=="audio").map(l=>({...l,clip:{...l.clip,audioMuted:true}})),...display];
    }
    const originals=rows.flatMap(l=>l.track.kind==="video"&&l.clip.audioOffsetSamples&&l.media?.hasAudio&&!l.clip.audioMuted?[
      {...l,clip:{...l.clip,audioMuted:true}},
      {...l,clip:{...l.clip,id:l.clip.id+"__sampleAudio"},track:{...l.track,kind:"audio" as const}},
    ]:[l]);
    return [...originals,...display];
  }, [tl, evaluated.media,project.revision,cached?.id,managedScreen,chunk,chunkSize,end]);

  const masterTrack = hasMix(project.timeline)?"__CHA_MASTER":tl.multicam?.audioTrack;
  const current = useRef({
    layers,
    frame,
    playing,
    onFrame,
    onPlaying,
    masterTrack,
  });
  const clock = useRef({
    origin: frame,
    since: null as number | null,
    emitted: frame,
  });
  const previous = useRef({ frame, playing, layers,shuttleRate });
  const tick = useCallback(
    (now: number) => {
      const state = current.current;
      const c = clock.current;
      if(state.playing&&shuttleRate<0){
        deck.pause();
        c.since??=now;
        const pos=Math.max(0,c.origin+(now-c.since)*fps*shuttleRate/1000),n=Math.floor(pos);
        if(c.emitted!==n){c.emitted=n;state.onFrame(n);}
        deck.prepare(state.layers,n,fps,false,true);
        if(pos<=0)state.onPlaying(false);
        return;
      }
      // A live switch can mount a new video decoder. Keep the already running mixer's
      // clock while that picture loads, so switching cameras cannot interrupt dialogue.
      const master =
        state.masterTrack &&
        state.layers.find(
          ({ clip }) =>
            clip.track === state.masterTrack &&
            c.emitted >= clip.start &&
            c.emitted < clip.start + clip.duration,
        );
      const element = master && deck.slots.get(master.clip.id)?.element;
      const runningMaster = !!(
        master &&
        element instanceof HTMLMediaElement &&
        !element.paused &&
        !element.seeking &&
        !element.ended &&
        element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      );
      let position = c.origin;
      if (state.playing && c.since !== null) {
        const mediaPosition =
          runningMaster && master && element instanceof HTMLMediaElement
            ? master.clip.start + (element.currentTime - (frameSamples(master.clip.source,fps)+(master.clip.audioOffsetSamples??0))/audioHz)*fps
            : deck.position(state.layers, c.emitted, fps);
        if (mediaPosition === undefined) {
          position += ((now - c.since) * fps * shuttleRate) / 1000;
        } else {
          // The native clock includes device startup and buffering latency. Titles and gaps
          // without a running decoder continue from its last position on the display clock.
          position = Math.max(c.emitted, mediaPosition);
          c.origin = position;
          c.since = now;
        }
      }
      if (state.playing && position >= end) {
        deck.pause();
        c.emitted = end;
        state.onFrame(end);
        state.onPlaying(false);
        return;
      }
      const activeFrame = Math.floor(position);
      if (state.playing && c.emitted !== activeFrame) {
        c.emitted = activeFrame;
        state.onFrame(activeFrame);
      }
      const ready = deck.prepare(
        state.layers,
        position,
        fps,
        state.playing && c.since !== null,
      );
      if(waiting.current===ready){
        waiting.current=!ready;clearTimeout(loadingTimer.current);
        if(ready) setLoadingFrame(false);
        else loadingTimer.current=setTimeout(()=>setLoadingFrame(true),220);
      }
      if (deck.error) {
        setNotice(deck.error);
        deck.error = "";
        deck.pause();
        if (state.playing) state.onPlaying(false);
        return;
      }
      if (state.playing && ready) {
        deck.run(state.layers, activeFrame,shuttleRate);
        c.since ??= now;
      } else if (
        !(
          state.playing &&
          runningMaster &&
          c.since !== null &&
          master &&
          activeFrame < master.clip.start + master.clip.duration
        )
      ) {
        deck.pause();
        c.origin = state.playing ? position : state.frame;
        c.since = null;
      }
    },
    [deck, fps, end,shuttleRate],
  );

  useLayoutEffect(() => {
    const old = previous.current;
    current.current = {
      layers,
      frame,
      playing,
      onFrame,
      onPlaying,
      masterTrack,
    };
    const masterAt = (group: Layer[]) =>
      masterTrack &&
      group.find(
        ({ clip }) =>
          clip.track === masterTrack &&
          frame >= clip.start &&
          frame < clip.start + clip.duration,
      )?.clip;
    let sameMaster = false;
    if (old.layers !== layers && playing && old.playing && masterTrack) {
      const a = masterAt(old.layers),
        b = masterAt(layers);
      sameMaster = !!(
        a &&
        b &&
        a.id === b.id &&
        a.media === b.media &&
        a.start === b.start &&
        a.source === b.source
      );
    }
    if (
      old.shuttleRate!==shuttleRate || old.playing !== playing ||
      (old.layers !== layers && !sameMaster) ||
      (old.frame !== frame && clock.current.emitted !== frame)
    ) {
      clock.current = { origin: frame, emitted: frame, since: null };
      setNotice("");
    }
    previous.current = { frame, playing, layers,shuttleRate };
    if (!playing) {
      clock.current = { origin: frame, emitted: frame, since: null };
      tick(performance.now());
    }
  }, [frame, layers, playing, onFrame, onPlaying, masterTrack, tick,shuttleRate]);

  useLayoutEffect(() => {
    if (!playing) return;
    let raf = 0;
    const advance = (now: number) => {
      tick(now);
      raf = requestAnimationFrame(advance);
    };
    raf = requestAnimationFrame(advance);
    return () => {
      cancelAnimationFrame(raf);
      deck.pause();
    };
  }, [deck, playing, tick]);

  useEffect(() => {
    const unlock = () => deck.unlock();
    const fullscreen = () =>
      setFull(document.fullscreenElement === section.current);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    document.addEventListener("pointerdown", unlock, true);
    document.addEventListener("keydown", unlock, true);
    document.addEventListener("keydown", escape);
    document.addEventListener("fullscreenchange", fullscreen);
    return () => {
      document.removeEventListener("pointerdown", unlock, true);
      document.removeEventListener("keydown", unlock, true);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("fullscreenchange", fullscreen);
      deck.dispose();
    };
  }, [deck]);

  const refresh = useCallback(() => {
    if (!current.current.playing) tick(performance.now());
  }, [tick]);
  const seek = (to: number) => {
    onPlaying(false);
    onFrame(clamp(to, 0, end));
  };
  const play = () => {
    if (!playing) {
      deck.unlock();
      if (frame >= end) onFrame(0);
    }
    onPlaying(!playing);
  };
  const toggleFull = async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (full) {
      await document.exitFullscreen();
      return;
    }
    try {
      if (!section.current?.requestFullscreen) {
        setExpanded(true);
        return;
      }
      await section.current.requestFullscreen();
    } catch {
      setExpanded(true);
    }
  };
  const transportButton = (
    glyph: Glyph,
    label: string,
    action: () => void,
    disabled = false,
  ) => (
    <button
      type="button"
      className={"cha-monitor-button cha-monitor-" + glyph}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={action}
    >
      <Icon glyph={glyph} />
    </button>
  );

  return (
    <section
      ref={section}
      aria-label="Монитор программы"
      className={"cha-monitor" + (expanded ? " cha-monitor-expanded" : "")}
    >
      <div ref={bay} className="cha-monitor-bay"
        onPointerDownCapture={e=>{if(e.button!==1)return;e.preventDefault();e.stopPropagation();e.currentTarget.setPointerCapture(e.pointerId);panDrag.current={x:e.clientX,y:e.clientY,ox:pan.x,oy:pan.y};}}
        onPointerMove={e=>{const d=panDrag.current;if(d)setPan({x:d.ox+e.clientX-d.x,y:d.oy+e.clientY-d.y});}}
        onPointerUp={()=>{panDrag.current=null;}} onPointerCancel={()=>{const d=panDrag.current;if(d)setPan({x:d.ox,y:d.oy});panDrag.current=null;}} onLostPointerCapture={()=>{panDrag.current=null;}}>
        <div
          data-managed-color={managedScreen?"true":undefined}
          data-signal-frame={frame}
          data-project-id={project.id}
          className="cha-monitor-picture"
          style={{ "--cha-aspect": tl.width / tl.height, transform:`translate(calc(-50% + ${pan.x}px),calc(-50% + ${pan.y}px)) scale(${magnification})` } as CSSProperties}
          onDoubleClick={() => void toggleFull()}
        >
          {layers
            .filter(
              ({ clip }) =>
                clip.start <= frame + fps && frame < clip.start + clip.duration,
            )
            .map((layer) => (
              <PictureLayer
                key={project.id + "/" + layer.clip.id}
                layer={layer}
                projectId={project.id}
                showGuides={tool!=="off"&&!playing} projectWidth={tl.width} selected={layer.clip.id===selected} onTextBox={tool==="text"&&!playing&&!disabled&&!layer.track.locked}
                projectHeight={tl.height}
                frame={frame}
                deck={deck}
                refresh={refresh}
              />
            ))}
          {tool!=="off" && <ExposureOverlay saved={project.timeline.scopeDisplay?.exposure} project={project.id} />}
          {tool!=="off"&&!playing&&selected&&project.timeline.clips.some(c=>c.id===selected&&c.motion)&&<MotionOverlay project={project} clip={project.timeline.clips.find(c=>c.id===selected)!} frame={frame}/>}
          {!playing&&selectClip&&<TransformOverlay project={project} frame={frame} selected={selected} select={selectClip} tool={tool} magnification={magnification} disabled={disabled}/>}
        </div>
        {loadingFrame && !notice && <span className="cha-frame-status" role="status">Подготовка кадра…</span>}
        {notice && (
          <div role="alert" className="cha-monitor-notice">
            {notice}
          </div>
        )}
      </div>
      <div className="cha-monitor-foot">
        <div className="cha-monitor-time" aria-label="Текущий таймкод">
          {timecode(frame, tl)}{managedScreen&&<small title="Экранное представление из оригиналов. До 960 px, 8 бит, sRGB, белый 100 нит."> · SDR-прокси 8 бит</small>}{playing&&shuttleRate!==1&&<small> {shuttleRate}×</small>}
        </div>
        {selectClip&&<div className="cha-monitor-toolset">
        <select aria-label="Инструмент монитора" value={tool} onChange={e=>setTool(e.target.value as ViewerTool)}>
          <option value="transform">Трансформация</option><option value="crop">Обрезка</option><option value="text">Рамка текста</option><option value="off">Чистый кадр</option>
        </select><select aria-label="Увеличение монитора" title="Масштаб Viewer. Авто вписывает весь кадр в окно." value={magnification} onChange={e=>viewerZoom(Number(e.target.value))}>
          <option value="0.5">50%</option><option value="1">Авто</option><option value="1.5">150%</option><option value="2">200%</option></select>
        <select aria-label="Объект в кадре" title="Выбрать в списке. Alt + щелчок в Viewer переключает перекрывающиеся слои." value={selected??""} onChange={e=>{const c=project.timeline.clips.find(c=>c.id===e.target.value);if(c)selectClip(c.id,c.track);}}>
          <option value="">Слои</option>{visibleObjects(project,frame).map(c=><option key={c.id} value={c.id}>{project.timeline.tracks.find(t=>t.id===c.track)?.name} · {project.media.find(m=>m.id===c.media)?.name??c.text}</option>)}
        </select></div>}
        <div className="cha-monitor-transport">
          {transportButton("first", "В начало", () => seek(0), !frame)}
          {transportButton(
            "previous",
            "Предыдущий кадр",
            () => seek(frame - 1),
            !frame,
          )}
          {transportButton(
            playing ? "pause" : "play",
            playing ? "Пауза" : "Воспроизвести",
            play,
            !end,
          )}
          {transportButton(
            "next",
            "Следующий кадр",
            () => seek(frame + 1),
            frame >= end,
          )}
          {transportButton(
            "last",
            "В конец",
            () => seek(end - 1),
            !end || frame === end - 1,
          )}
        </div>
        {transportButton(
          full || expanded ? "collapse" : "expand",
          full || expanded ? "Свернуть монитор" : "Во весь экран",
          () => void toggleFull(),
        )}
      </div>
    </section>
  );
}
