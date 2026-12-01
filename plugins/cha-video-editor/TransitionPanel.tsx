import {ScrubField,useInspectorGesture} from "./InspectorControl";
import { useEffect, useMemo, useState } from "react";
import type { Clip, Operation, Project } from "./model";
import { timecode } from "./model";
import { neighbors } from "./precision";
import {
  transitionWindow,
  transitionNames,
  validateTransitions,
  type Alignment,
  type TimelineTransition,
  type TransitionKind,
} from "./transitions";
export function TransitionPanel({
  project,
  clip,
  current,
  select,
  submit,
  busy,
}: {
  project: Project;
  clip?: Clip;
  current?: TimelineTransition;
  select: (id: string | null) => void;
  submit: (ops: Operation[], after?: () => void) => void;
  busy: boolean;
}) {
  const t = project.timeline;
  const gesture=useInspectorGesture();
  const [kind, setKind] = useState<TransitionKind>("dissolve"),
    [alignment, setAlignment] = useState<Alignment>("center");
  const [duration, setDuration] = useState(Math.max(1, Math.round(t.fps / 2))),
    [target, setTarget] = useState("");
  useEffect(() => {
    if (current) {
      setKind(current.kind);
      setAlignment(current.alignment);
      setDuration(current.duration);
      setTarget(current.right ?? current.left ?? "");
      return;
    }
    if (!clip) {
      setTarget("");
      return;
    }
    const lane = t.tracks.find((tr) => tr.id === clip.track);
    const nextKind = lane?.kind === "audio" ? "audioCrossfade" : "dissolve";
    const { previous, next } = neighbors(t, clip);
    setKind(nextKind);
    setTarget((previous ? clip : (next ?? clip)).id);
    setAlignment("center");
  }, [current, clip?.id, t.tracks]);
  const candidates = useMemo(() => {
    const wanted = kind === "audioCrossfade" ? "audio" : "video";
    const tracks = new Set(
      t.tracks.filter((tr) => tr.kind === wanted).map((tr) => tr.id),
    );
    const clips = t.clips
      .filter((c) => tracks.has(c.track))
      .sort((a, b) => a.start - b.start);
    const ends = new Map(
      clips.map((c) => [c.track + ":" + (c.start + c.duration), c]),
    );
    return clips.flatMap((c) => {
      const left = ends.get(c.track + ":" + c.start);
      if (kind === "fadeIn")
        return [
          {
            key: c.id,
            clip: c,
            left: undefined as Clip | undefined,
            right: c as Clip | undefined,
            cut: c.start,
          },
        ];
      if (kind === "fadeOut")
        return [
          {
            key: c.id,
            clip: c,
            left: c as Clip | undefined,
            right: undefined as Clip | undefined,
            cut: c.start + c.duration,
          },
        ];
      return left ? [{ key: c.id, clip: c, left, right: c, cut: c.start }] : [];
    });
  }, [t.clips, t.tracks, kind]);
  const sel =
    candidates.find((c) => c.key === target) ??
    candidates.find((c) => c.clip.track === clip?.track) ??
    candidates[0];
  const tr: TimelineTransition = {
    id: current?.id ?? "@preview",
    kind,
    alignment:
      kind === "fadeIn" ? "start" : kind === "fadeOut" ? "end" : alignment,
    duration,
    ...(sel?.left ? { left: sel.left.id } : {}),
    ...(sel?.right ? { right: sel.right.id } : {}),
  };
  let error = "";
  const locked =
    current &&
    t.tracks.find((x) => x.id === transitionWindow(t, current).track)?.locked;
  if (!sel) error = "Выберите границу клипа или стык двух соседних клипов.";
  else if (locked || t.tracks.find((tr) => tr.id === sel.clip.track)?.locked)
    error = "Дорожка заблокирована.";
  else
    try {
      validateTransitions(
        {
          ...t,
          transitions: [
            ...(t.transitions ?? []).filter((x) => x.id !== current?.id),
            tr,
          ],
        },
        project.media,
      );
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  const save = () => {
    if (error) return;
    const transition = { ...tr, id: current?.id ?? crypto.randomUUID() };
    submit([{ op: "transition", transition }], () => select(transition.id));
  };
  return (
    <div className="cha-ve-transition-editor">
      <header>
        <b>{current ? "Параметры перехода" : "Переход"}</b>
        {current && (
          <button type="button" onClick={() => select(null)}>
            Новый
          </button>
        )}
      </header>
      <label>
        Тип
        <select
          aria-label="Тип перехода"
          value={kind}
          onChange={(e) => {
            const next = e.target.value as TransitionKind;
            setKind(next);
            const bound = next === "fadeOut" ? sel?.left : sel?.right;
            if (bound) setTarget(bound.id);
          }}
        >
          {Object.entries(transitionNames).map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label>
        Стык
        <select
          aria-label="Монтажная точка перехода"
          value={sel?.key ?? ""}
          onChange={(e) => setTarget(e.target.value)}
        >
          {!sel && <option>Нет стыков</option>}
          {candidates.map((c) => (
            <option key={c.key} value={c.key}>
              {timecode(c.cut, t)} ·{" "}
              {t.tracks.find((tr) => tr.id === c.clip.track)?.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Положение
        <select
          aria-label="Положение перехода"
          value={tr.alignment}
          disabled={kind === "fadeIn" || kind === "fadeOut"}
          onChange={(e) => setAlignment(e.target.value as Alignment)}
        >
          <option value="start">Начало на стыке</option>
          <option value="center">Центр на стыке</option>
          <option value="end">Конец на стыке</option>
        </select>
      </label>
      <ScrubField label="Длительность перехода в кадрах" unit="кадр" min={1} max={86400*t.fps} value={duration} disabled={busy||!!locked}
        defaultValue={Math.max(1,Math.round(t.fps/2))}
        onPreview={v=>{if(v===null||!current){gesture.preview(null);return;}gesture.preview([{op:"transition",transition:{...tr,duration:v}}]);}}
        onCommit={v=>{setDuration(v);if(current)submit([{op:"transition",transition:{...tr,duration:v}}]);}}/>
      {error && <small role="status">{error}</small>}
      <div>
        <button type="button" disabled={busy || !!error} onClick={save}>
          {current ? "Сохранить переход" : "Добавить переход"}
        </button>
        {current && (
          <button
            type="button"
            disabled={busy || locked}
            onClick={() =>
              submit([{ op: "removeTransition", id: current.id }], () =>
                select(null),
              )
            }
          >
            Удалить
          </button>
        )}
      </div>
    </div>
  );
}
