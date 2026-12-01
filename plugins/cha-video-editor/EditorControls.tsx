import { LibraryWorkbench } from "./LibraryWorkbench";
import {durationTimecode} from "./timebase";
import {DeliverPanel,JobControls} from "./DeliverPanel";
import {useReverseAudio} from "./reverse-audio";
import {shuttleKey} from "./shuttle";
import { TimebaseControls } from "./TimebaseControls";
import { timebase, sourceTimecode, frameSamples, sampleSpan, mediaFrameCount, audioHz } from "./timebase";
import { keyPatch } from "./geometry";
import { TransformInspector, ParameterRow } from "./TransformInspector";
import { ScrubField as NumberField } from "./InspectorControl";
import { FinishingInspector } from "./FinishingInspector";
import { InterchangePanel } from "./InterchangePanel";
import { TextInspector } from "./TextInspector";
import { useEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { StudioIcon as Icon } from "./studio-icons";
import { ExportCheck } from "./ExportCheck";
import { endFrame, timecode } from "./model";
import type { Clip, Job, Media, Operation, Project } from "./model";
import { exportUrl, previewUrl, thumbUrl } from "./urls";

export function Glyph({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <span
      className="cha-glyph"
      aria-hidden="true"
      style={{ width: size, height: size }}
    >
      <Icon name={name} />
    </span>
  );
}

export function Action({
  icon,
  children,
  label,
  active,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: string;
  label: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={["cha-act", active && "is-on", className]
        .filter(Boolean)
        .join(" ")}
      {...props}
    >
      {icon && <Glyph name={icon} />} {children}
    </button>
  );
}

export const clamp = (v: number, low: number, high: number) =>
  Math.max(low, Math.min(high, v));
export const mediaFrames = (m: Media, fps: number) =>
  Math.max(1, mediaFrameCount(m, fps));
export type SourceRange = { first: number; last: number; cursor: number };
export function defaultRange(media: Media, fps: number): SourceRange {
  return {
    first: 0,
    last: media.kind === "image" ? Math.round(5 * fps) : mediaFrames(media, fps),
    cursor: 0,
  };
}

export { ScrubField as NumberField } from "./InspectorControl";
export function Fold({
  label,
  children,
  open = true,
  onReset,
}: {
  label: string;
  children: ReactNode;
  open?: boolean;
  onReset?: () => void;
}) {
  return (
    <details open={open} className="cha-fold">
      <summary>
        <Glyph name="ChevronRight" size={13} />
        {label}
        {onReset && <button type="button" className="cha-inspector-reset" aria-label={"Сбросить раздел · "+label} title="Сбросить раздел" onClick={e=>{e.preventDefault();onReset();}}>↺</button>}
      </summary>
      <div>{children}</div>
    </details>
  );
}

export function Inspector({
  project,
  clip,
  change,
  changeTrack,
  frame,
  onFrame,
  submit,
  locked,
  onSettings,
  onRename,
  busy,
}: {
  project: Project;
  clip?: Clip;
  frame: number;
  onFrame: (frame: number) => void;
  submit: (ops: Operation[]) => void;
  change: (patch: Partial<Clip>) => void;
  changeTrack: (id: string) => void;
  locked: boolean;
  onSettings: (width: number, height: number) => void;
  onRename: (name: string) => void;
  busy: boolean;
}) {
  const { timeline: t } = project;
  const media = project.media.find((m) => m.id === clip?.media);
  const track = t.tracks.find((tr) => tr.id === clip?.track);
  const visual = track?.kind !== "audio";
  const hasSound = media?.hasAudio || media?.kind === "audio";
  const frames =
    media && media.kind !== "image" ? mediaFrames(media, t.fps) : 2147483647;
  const dimension = (name: string, value: number) => (
    <NumberField
      label={name === "width" ? "Ширина" : "Высота"}
      value={value}
      min={64}
      max={4096}
      step={2}
      unit="px"
      onCommit={(v) =>
        onSettings(
          name === "width" ? v : t.width,
          name === "height" ? v : t.height,
        )
      }
    />
  );
  return (
    <div className="cha-inspector">
      {clip && track ? (
        <>
          <div className="cha-inspect-name">
            <Glyph
              name={
                track.kind === "title"
                  ? "Type"
                  : track.kind === "audio"
                    ? "AudioLines"
                    : "Film"
              }
            />
            <b><small>{track.kind==="title" ? clip.speech?"Субтитры":"Титр" : track.kind==="audio"?"Аудио":media?.kind==="image"?"Изображение":"Видео"}</small> {media?.name || clip.text || "Титр"}</b>
            {locked && <Glyph name="LockKeyhole" size={13} />}
          </div>
          <fieldset disabled={locked || busy} key={clip.id}>
            {track.kind==="title" && <TextInspector project={project} clip={clip} frame={frame} onFrame={onFrame} submit={submit}/>}
            {visual && track.kind!=="title" && <TransformInspector timeline={t} clip={clip} frame={frame} onFrame={onFrame} submit={submit}/>}
            <Fold label="Монтаж" open={!visual}>
              <label className="cha-field">
                <span>Дорожка</span>
                <select
                  value={clip.track}
                  onChange={(e) => changeTrack(e.target.value)}
                >
                  {t.tracks
                    .filter(
                      (x) =>
                        x.kind === track.kind ||
                        (!!media?.hasAudio && x.kind === "audio") ||
                        (media?.kind === "video" && x.kind === "video"),
                    )
                    .map((x) => (
                      <option key={x.id} value={x.id} disabled={x.locked}>
                        {x.name}
                      </option>
                    ))}
                </select>
              </label>
              <NumberField
                label="Начало на таймлайне"
                unit="кадр"
                value={clip.start}
                min={0}
                max={Math.floor(86400 * t.fps) - clip.duration}
                onCommit={(start) => change({ start })}
              />
              {media && media.kind !== "image" && (
                <NumberField
                  label="Вход в исходник"
                  unit="кадр"
                  value={clip.source}
                  min={0}
                  max={Math.max(0, frames - clip.duration)}
                  onCommit={(source) => change({ source })}
                />
              )}
              <NumberField
                label="Длительность"
                unit="кадр"
                value={clip.duration}
                min={1}
                max={Math.max(1, frames - clip.source)}
                onCommit={(duration) =>
                  change({
                    duration,
                    fadeIn: Math.min(clip.fadeIn, duration),
                    fadeOut: Math.min(
                      clip.fadeOut,
                      Math.max(0, duration - clip.fadeIn),
                    ),
                  })
                }
              />
            </Fold>
            {visual && media && (
              <Fold label="Кадрирование" open={false} onReset={()=>change({...keyPatch(clip,frame,{panX:0,panY:0}),fit:"contain"})}>
                <label className="cha-field">
                  <span>Масштаб</span>
                  <select
                    value={clip.fit}
                    onChange={(e) =>
                      change({ fit: e.target.value as Clip["fit"] })
                    }
                  >
                    <option value="contain">Вписать</option>
                    <option value="cover">Заполнить</option>
                  </select>
                </label>
                <ParameterRow label="По горизонтали" param="panX" clip={clip} frame={frame} onFrame={onFrame} submit={submit} factor={100} step={1} unit="%"/>
                <ParameterRow label="По вертикали" param="panY" clip={clip} frame={frame} onFrame={onFrame} submit={submit} factor={100} step={1} unit="%"/>
              </Fold>
            )}
            {(media||clip.composition||clip.adjustment) && visual && (
              <Fold label="Цветокоррекция" open={false} onReset={()=>change(keyPatch(clip,frame,{brightness:0,contrast:1,saturation:1}))}>
                {(["brightness","contrast","saturation"] as const).map(p=><ParameterRow key={p} param={p} clip={clip} frame={frame} onFrame={onFrame} submit={submit}/>)}
              </Fold>
            )}
            {hasSound && <Fold label="Звук" onReset={()=>change({...keyPatch(clip,frame,{gain:0}),audioOffsetSamples:0})}><ParameterRow label="Усиление" param="gain" clip={clip} frame={frame} onFrame={onFrame} submit={submit} step={0.5}/>
              <NumberField label="Сдвиг звука" unit="сэмпл" value={clip.audioOffsetSamples??0} defaultValue={0} min={-frameSamples(clip.source,t)} max={Math.max(0,Math.round((media?.seconds??0)*audioHz)-frameSamples(clip.source,t)-sampleSpan(clip.start,clip.start+clip.duration,t))} onCommit={audioOffsetSamples=>change({audioOffsetSamples})}/>
              <small>48 000 Гц · положительный сдвиг читает звук позже в исходнике</small>
            </Fold>}
            <Fold label="Появление и затухание" onReset={()=>change({fadeIn:0,fadeOut:0})}>
              <NumberField
                label="Вход"
                unit="кадр"
                defaultValue={0} value={clip.fadeIn}
                min={0}
                max={clip.duration - clip.fadeOut}
                onCommit={(fadeIn) => change({ fadeIn })}
              />
              <NumberField
                label="Выход"
                unit="кадр"
                defaultValue={0} value={clip.fadeOut}
                min={0}
                max={clip.duration - clip.fadeIn}
                onCommit={(fadeOut) => change({ fadeOut })}
              />
            </Fold>
          </fieldset>
        </>
      ) : (
        <p className="cha-hint">
          Выберите клип на таймлайне, чтобы изменить его параметры.
        </p>
      )}
      <FinishingInspector
        project={project}
        clip={clip}
        frame={frame}
        onFrame={onFrame}
        submit={submit}
        locked={locked || busy}
      />
      <Fold label="Формат таймлайна" open={!clip}>
        <label className="cha-field">
          <span>Название</span>
          <input
            key={t.name}
            aria-label="Название проекта"
            defaultValue={t.name}
            maxLength={160}
            disabled={busy}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const name = e.currentTarget.value.trim();
              if (name && name !== t.name) onRename(name);
              else e.currentTarget.value = t.name;
            }}
          />
        </label>
        <div className="cha-format-set">
          {[
            [1920, 1080, "16∶9"],
            [1080, 1920, "9∶16"],
            [1080, 1080, "1∶1"],
          ].map(([w, h, label]) => (
            <button
              key={label}
              type="button"
              disabled={busy}
              aria-pressed={t.width === w && t.height === h}
              onClick={() => onSettings(Number(w), Number(h))}
            >
              {label}
            </button>
          ))}
        </div>
        {dimension("width", t.width)}
        {dimension("height", t.height)}
        <TimebaseControls value={timebase(t)} onChange={timebase=>submit([{op:"settings",patch:{timebase}}])}/>
        {t.clips.length>0 && <small>При смене частоты номера монтажных кадров сохраняются.</small>}
      </Fold>
    </div>
  );
}

export function SourceViewer({
  media,
  project,
  range,
  onRange,
  onInsert,
  onOverwrite,
  onAppend,
  onUse,
  onPlay,
  programPlaying,
  busy,
}: {
  media: Media;
  project: Project;
  range: SourceRange;
  onRange: (value: SourceRange) => void;
  onInsert: () => void;
  onOverwrite: () => void;
  onAppend: () => void;
  onUse?:()=>void;
  onPlay: () => void;
  programPlaying: boolean;
  busy: boolean;
}) {
  const player = useRef<HTMLMediaElement | null>(null);
  const [running, setRunning] = useState(false);
  const fps = project.timeline.fps;
  const maximum =
    media.kind === "image"
      ? Math.max(range.last, Math.round(fps * 60))
      : mediaFrames(media, fps);
  const [speed,setSpeed]=useState(0),rangeRef=useRef(range),events=useRef({onRange,onPlay});
  rangeRef.current=range;events.current={onRange,onPlay};
  const [shuttleError,setShuttleError]=useState("");
  useReverseAudio(project,range.cursor,media.hasAudio?speed:0,media.id,setShuttleError);
  function shuttle(value:number){
    setShuttleError("");setSpeed(value);const el=player.current;
    if(value===0){el?.pause();setRunning(false);return;}
    onPlay();setRunning(true);if(value<0&&range.cursor<=0)onRange({...range,cursor:maximum-1});
    if(value>0&&el){el.playbackRate=value;if(range.cursor>=maximum-1)el.currentTime=0;void el.play().catch(()=>{setRunning(false);setSpeed(0);});}
    else el?.pause();
  }
  useEffect(()=>{
   if(!speed)return;
   let raf=0;
   let start=rangeRef.current.cursor;if(speed<0&&start===0)start=maximum-1;
   if(speed>0&&start===maximum-1)start=0;
   const since=performance.now();
   function tick(now:number){
    const el=player.current;
    const f=speed>0&&el?Math.floor(el.currentTime*fps):Math.floor(start+(now-since)*fps*speed/1000);
    const cursor=clamp(f,0,maximum-1);
    if(el&&speed<0&&!el.seeking)el.currentTime=cursor/fps;
    if(rangeRef.current.cursor!==cursor)events.current.onRange({...rangeRef.current,cursor});
    if(f<0||f>=maximum||el?.ended&&speed>0){setSpeed(0);setRunning(false);return;}
    raf=requestAnimationFrame(tick);
   }
   raf=requestAnimationFrame(tick);return()=>cancelAnimationFrame(raf);
  },[speed,fps,maximum,media.id]);
  useEffect(()=>{if(!speed&&!running&&player.current?.readyState&&Math.abs(player.current.currentTime-range.cursor/fps)>.55/fps)player.current.currentTime=range.cursor/fps;},[range.cursor,speed,running,fps]);
  const src = previewUrl(project.id, media);
  const seek = (f: number) => {
    setSpeed(0);
    const cursor = clamp(f, 0, maximum - 1);
    if (player.current) {
      player.current.pause();
      player.current.currentTime = cursor / fps;
    }
    onRange({ ...range, cursor });
  };
  function mark(side: "first" | "last") {
    const playerFrame =
      player.current && !player.current.paused
        ? Math.floor(player.current.currentTime * fps)
        : range.cursor;
    const cursor = clamp(playerFrame, 0, maximum - 1);
    if (side === "first")
      onRange({
        ...range,
        cursor,
        first: cursor,
        last: Math.max(cursor + 1, range.last),
      });
    else
      onRange({
        ...range,
        cursor,
        first: Math.min(range.first, cursor),
        last: cursor + 1,
      });
  }
  const playback = player.current;
  useEffect(() => {
    setRunning(false);
  }, [media.id]);
  useEffect(() => {
    if (programPlaying){player.current?.pause();setSpeed(0);setRunning(false); }
  }, [programPlaying]);
  useEffect(() => {
    player.current?.pause();setSpeed(0);setRunning(false);
  }, [project.revision]);
  const props = {
    src,
    preload: "metadata",
    onPlay: () => {
      setRunning(true);
      onPlay();
    },
    onPause: () => {if(speed>=0){setRunning(false);setSpeed(0);}},
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      e.currentTarget.currentTime = range.cursor / fps;
    },
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const el = e.currentTarget;
      if (!el.paused&&!speed) {
        onRange({
          ...range,
          cursor: clamp(Math.floor(el.currentTime * fps), 0, maximum - 1),
        });
      }
    },
    onEnded: () => {setSpeed(0);setRunning(false);},
  };
  return (
    <div
      className="cha-source"
      onKeyDown={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if(["KeyJ","KeyK","KeyL","Space"].includes(e.code)){e.preventDefault();e.stopPropagation();if(!e.repeat)shuttle(e.code==="Space"?(running||speed?0:1):shuttleKey(speed|| (running?1:0),e.code));return;}
        if (e.code === "KeyI" || e.code === "KeyO") {
          e.preventDefault();
          e.stopPropagation();
          mark(e.code === "KeyI" ? "first" : "last");
        }
      }}
      tabIndex={0}
      aria-label="Монитор исходника"
    >
      <div className="cha-source-image">
        {media.kind === "image" ? (
          <img src={src} alt={media.name} />
        ) : media.kind === "audio" ? (
          <>
            <img
              src={thumbUrl(project.id, media.id)}
              alt="Осциллограмма исходника"
            />
            <audio
              ref={(el) => {
                player.current = el;
              }}
              {...props}
            />
          </>
        ) : (
          <video
            ref={(el) => {
              player.current = el;
            }}
            playsInline
            {...props}
          />
        )}
        <span className="cha-source-name">{shuttleError||media.name}</span>
      </div>
      <div className="cha-source-seek">
        <span
          style={{
            left: (range.first / maximum) * 100 + "%",
            width: ((range.last - range.first) / maximum) * 100 + "%",
          }}
        />
        <input
          type="range"
          aria-label="Кадр исходника"
          min={0}
          max={maximum - 1}
          value={range.cursor}
          onChange={(e) => seek(Number(e.target.value))}
        />
      </div>
      <div className="cha-source-transport">
        <Action
          label={running||speed ? "Пауза исходника" : "Воспроизвести исходник"}
          icon={running ? "Pause" : "Play"}
          disabled={media.kind === "image"}
          onClick={() => {
            shuttle(running||speed?0:1);
          }}
        />
        <output>{sourceTimecode(range.cursor, media, project.timeline)}{speed!==0&&speed!==1&&<small> {speed}×</small>}</output>
        <Action label="Поставить вход (I)" onClick={() => mark("first")}>
          I
        </Action>
        <Action label="Поставить выход (O)" onClick={() => mark("last")}>
          O
        </Action>
      </div>
      <div className="cha-inout">
        <span>
          IN <b>{sourceTimecode(range.first, media, project.timeline)}</b>
        </span>
        <span>
          OUT <b>{sourceTimecode(range.last - 1, media, project.timeline)}</b>
        </span>
        <Action
          label="Сбросить вход и выход"
          icon="RotateCcw"
          onClick={() => {
            if (player.current) {
              player.current.pause();
              player.current.currentTime = 0;
            }
            onRange(defaultRange(media, fps));
          }}
        />
      </div>
      <div className="cha-source-edit">
        {onUse&&<Action label="Места использования исходника" icon="List" onClick={onUse}/>}
        <Action
          label="Вставить диапазон со сдвигом (F9)"
          disabled={busy}
          onClick={() => {
            playback?.pause();
            onInsert();
          }}
        >
          Вставить
        </Action>
        <Action
          label="Перезаписать диапазон дорожки (F10)"
          disabled={busy}
          onClick={() => {
            playback?.pause();
            onOverwrite();
          }}
        >
          Заменить
        </Action>
        <Action
          label="Добавить диапазон в конец дорожки"
          disabled={busy}
          onClick={() => {
            playback?.pause();
            onAppend();
          }}
        >
          В конец
        </Action>
      </div>
    </div>
  );
}

const statuses: Record<Job["status"], string> = {
  cancelled:"Отменено",
  queued: "В очереди",
  running: "Рендер",
  done: "Готово",
  failed: "Ошибка",
};
export function Delivery({
  project,
  render,
  busy,
}: {
  project: Project;
  render: (format: Job["format"]) => void;
  busy: boolean;
}) {
  const [format, setFormat] = useState<Job["format"]>("mp4");
  const frames = endFrame(project.timeline);
  return (
    <div className="cha-delivery">
      <div className="cha-export-title">
        <Glyph name="Clapperboard" size={22} />
        <div>
          <b>{project.timeline.name}</b>
          <small>
            {durationTimecode(frames,project.timeline)} • {project.timeline.width}{" "}
            × {project.timeline.height}
          </small>
        </div>
      </div>
      <label className="cha-field">
        <span>Формат</span>
        <select
          value={format}
          onChange={(e) => setFormat(e.target.value as Job["format"])}
        >
          <option value="mp4">MP4</option>
          <option value="mov">MOV</option>
          <option value="wav">WAV • звук</option>
        </select>
      </label>
      <button
        type="button"
        className="cha-primary"
        disabled={busy || !frames}
        onClick={() => render(format)}
      >
        <Glyph name="CirclePlay" />
        Начать рендер
      </button>
      <DeliverPanel key={project.id} p={project}/>
      <InterchangePanel key={project.id} project={project} />
      <LibraryWorkbench key={"workbench"+project.id} project={project}/>
      {(
        <Fold label="Очередь рендера" open={project.jobs.length > 0}>
          {!project.jobs.length && <p className="cha-hint">Очередь пуста. Выберите параметры сдачи и добавьте экспорт в очередь.</p>}
          {project.jobs.map((j) => (
            <div key={j.id} className="cha-job">
              <div>
                <strong>{j.format.toUpperCase()}</strong>
                <span>вер. {j.revision}</span>
                <small>{statuses[j.status]}</small>
              </div>
              <JobControls project={project.id} job={j}/>
              {j.status === "running" && (
                <progress aria-label="Ход рендера" max={1} value={j.progress} />
              )}
              {j.status === "failed" && (
                <p role="alert">{j.error || "Не удалось сформировать файл"}</p>
              )}
              {j.status === "done" && (
                <>
                  <a href={exportUrl(project.id, j.id)} download>
                    <Glyph name="Download" size={14} />
                    Скачать {j.format.toUpperCase()}
                  </a>
                  <ExportCheck project={project.id} job={j.id} />
                </>
              )}
            </div>
          ))}
        </Fold>
      )}
    </div>
  );
}
