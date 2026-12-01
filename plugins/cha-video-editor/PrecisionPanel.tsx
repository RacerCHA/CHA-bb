import { sourceTimecode } from "./timebase";
import { ScrubField } from "./InspectorControl";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Clip, Operation, Project } from "./model";
import { timecode } from "./model";
import { previewUrl, thumbUrl } from "./urls";
import {
  neighbors,
  trimLimits,
  trimOperation,
  type TrimMode,
  type Edge,
} from "./precision";
import { clipEnd, mediaLength } from "./transitions";

const toolNames = {
  pointer: "Выбор",
  roll: "Roll",
  slip: "Slip",
  slide: "Slide",
};
type Boundary = { clip?: Clip; at: "in" | "out"; label: string };
function SourceFrame({
  project,
  point,
}: {
  project: Project;
  point: Boundary;
}) {
  const { clip, at, label } = point,
    m = project.media.find((m) => m.id === clip?.media),
    fps = project.timeline.fps;
  const source = clip
    ? clip.source + (at === "out" ? clip.duration - 1 : 0)
    : 0;
  const video = useRef<HTMLVideoElement>(null);
  const position = () => {
    const el = video.current;
    if (el && el.readyState >= 1) {
      const target = Math.min(
        source / fps + 0.00001,
        Number.isFinite(el.duration)
          ? Math.max(0, el.duration - 0.00001)
          : Infinity,
      );
      if (Math.abs(el.currentTime - target) > 0.0001) el.currentTime = target;
    }
  };
  useEffect(position, [source, m?.id, fps]);
  return (
    <figure className="cha-ve-boundary">
      <div>
        {!clip ? (
          <span>Пробел</span>
        ) : !m ? (
          <span>{clip.text}</span>
        ) : m.kind === "video" ? (
          <video
            ref={video}
            key={m.id}
            src={previewUrl(project.id, m)}
            onLoadedMetadata={position}
            onLoadedData={position}
            onCanPlay={position}
            muted
            playsInline
            preload="auto"
            aria-label={label}
          />
        ) : (
          <>
            <img
              src={
                m.kind === "audio"
                  ? thumbUrl(project.id, m.id)
                  : previewUrl(project.id, m)
              }
              alt={m.name}
            />
            {m.kind === "audio" && (
              <i style={{ left: (100 * source) / mediaLength(m, fps) + "%" }} />
            )}
          </>
        )}
      </div>
      <figcaption>
        <b>{label}</b>
        <span title={m?.name}>{clip ? sourceTimecode(source, m, project.timeline) : "—"}</span>
      </figcaption>
    </figure>
  );
}
function DeltaInput({
  value,
  min,
  max,
  set,
  commit,
}: {
  value: number;
  min: number;
  max: number;
  set: (v: number) => void;
  commit: (delta?: number) => void;
}) {
  const initial = useRef<number | null>(null);
  return (
    <ScrubField
      label="Смещение подрезки в кадрах"
      unit="кадр"
      value={value}
      min={min}
      max={max}
      onPreview={(n) => {
        if (n === null) {
          if (initial.current !== null) set(initial.current);
          initial.current = null;
          return;
        }
        initial.current ??= value;
        set(n);
      }}
      onCommit={(n) => {
        initial.current = null;
        commit(n);
      }}
    />
  );
}
export function PrecisionPanel({
  draft,
  project,
  clip,
  mode,
  edge,
  setEdge,
  delta,
  setDelta,
  commit,
  close,
  busy,
}: {
  project: Project;
  draft: Project["timeline"];
  clip?: Clip;
  mode: TrimMode;
  edge: Edge;
  setEdge: (v: Edge) => void;
  delta: number;
  setDelta: (v: number) => void;
  commit: (delta?: number) => void;
  close: () => void;
  busy: boolean;
}) {
  const t = project.timeline;
  const range = useMemo(() => {
    if (!clip) return { min: 0, max: 0, error: "Выберите клип на таймлайне." };
    try {
      return {
        ...trimLimits(t, project.media, trimOperation(mode, clip.id, edge, 0)),
        error: "",
      };
    } catch (e) {
      return {
        min: 0,
        max: 0,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }, [t, project.media, clip, mode, edge]);
  const c = draft.clips.find((c) => c.id === clip?.id);
  const n = c ? neighbors(draft, c) : { previous: undefined, next: undefined };
  const points: Boundary[] =
    mode === "roll"
      ? [
          {
            clip: edge === "in" ? n.previous : c,
            at: "out",
            label: "Последний до стыка",
          },
          {
            clip: edge === "in" ? c : n.next,
            at: "in",
            label: "Первый после стыка",
          },
        ]
      : [
          { clip: n.previous, at: "out", label: "Сосед слева" },
          { clip: c, at: "in", label: "Вход клипа" },
          { clip: c, at: "out", label: "Выход клипа" },
          { clip: n.next, at: "in", label: "Сосед справа" },
        ];
  const set = (v: number) =>
    setDelta(Math.max(range.min, Math.min(range.max, Math.round(v) || 0)));
  return (
    <section className="cha-ve-precision" aria-label="Монитор подрезки">
      <header>
        <b>{toolNames[mode]}</b>
        <span>
          {mode === "roll"
            ? "Перенос стыка"
            : mode === "slip"
              ? "Сдвиг диапазона исходника"
              : "Сдвиг клипа между соседями"}
        </span>
        <button type="button" onClick={close} title="Завершить подрезку (Esc)">
          Закрыть
        </button>
      </header>
      <div className={"cha-ve-boundaries count-" + points.length}>
        {points.map((p) => (
          <SourceFrame key={p.label} project={project} point={p} />
        ))}
      </div>
      <div className="cha-ve-trim-controls">
        {mode === "roll" && (
          <select
            value={edge}
            aria-label="Граница Roll"
            onChange={(e) => setEdge(e.target.value as Edge)}
          >
            <option value="in">Стык на входе</option>
            <option value="out">Стык на выходе</option>
          </select>
        )}
        <button
          type="button"
          disabled={busy || delta <= range.min}
          aria-label="Уменьшить подрезку на кадр"
          onClick={() => set(delta - 1)}
        >
          −1
        </button>
        <DeltaInput
          value={delta}
          min={range.min}
          max={range.max}
          set={set}
          commit={commit}
        />
        <button
          type="button"
          disabled={busy || delta >= range.max}
          aria-label="Увеличить подрезку на кадр"
          onClick={() => set(delta + 1)}
        >
          +1
        </button>
        <button
          className="cha-ve-commit"
          type="button"
          disabled={busy || !delta || !!range.error}
          onClick={() => commit()}
        >
          Применить
        </button>
      </div>
      <small role={range.error ? "status" : undefined}>
        {range.error ||
          "Диапазон " +
            range.min +
            " … +" +
            range.max +
            " кадр. · Перетащите клип или задайте смещение"}
      </small>
    </section>
  );
}

export function LinkPanel({
  project,
  clip,
  busy,
  submit,
}: {
  project: Project;
  clip: Clip;
  busy: boolean;
  submit: (ops: Operation[]) => void;
}) {
  const [id, setId] = useState("");
  const t = project.timeline,
    group = clip.linkGroup;
  const lane = t.tracks.find((tr) => tr.id === clip.track);
  const candidates = t.clips.filter(
    (c) =>
      c.id !== clip.id &&
      !c.linkGroup &&
      c.start === clip.start &&
      clipEnd(c) === clipEnd(clip) &&
      t.tracks.some(
        (tr) =>
          tr.id === c.track &&
          !tr.locked &&
          tr.kind !== lane?.kind &&
          tr.kind !== "title",
      ),
  );
  const chosen = candidates.some((c) => c.id === id) ? id : candidates[0]?.id;
  const name = (c: Clip) =>
    t.tracks.find((tr) => tr.id === c.track)?.name +
    " · " +
    (project.media.find((m) => m.id === c.media)?.name ?? c.text);
  if (lane?.kind === "title") return null;
  return (
    <details className="cha-fold cha-ve-links" open={!!group}>
      <summary>Связь видео и звука{group ? " · включена" : ""}</summary>
      <div>
        {group ? (
          <>
            <small>
              {t.clips
                .filter((c) => c.linkGroup === group && c.id !== clip.id)
                .map(name)
                .join(", ")}
            </small>
            <button
              type="button"
              disabled={busy || lane?.locked}
              onClick={() => submit([{ op: "unlink", id: clip.id }])}
            >
              Разъединить клипы
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="Парный клип"
              value={chosen ?? ""}
              onChange={(e) => setId(e.target.value)}
            >
              {!chosen && (
                <option value="">Нет клипов с общими границами</option>
              )}
              {candidates.map((c) => (
                <option value={c.id} key={c.id}>
                  {name(c)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!chosen || busy || lane?.locked}
              onClick={() => {
                if (chosen) submit([{ op: "link", ids: [clip.id, chosen] }]);
              }}
            >
              Связать клипы
            </button>
          </>
        )}
      </div>
    </details>
  );
}
