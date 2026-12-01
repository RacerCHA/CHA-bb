import { useRef, useState } from "react";
import type { PointerEvent } from "react";
import {
  collectTimelineSnapTargets,
  stickyTimelineTime,
  type TimelineSnapTarget,
} from "./vendor/openmotion/timelineSnapping.ts";
import { post } from "./client";
import { sequenceId } from "./sequences";
import type { Project, Clip } from "./model";
type Row = {
  id: string;
  file: string;
  start: number;
  duration: number | null;
  locked: boolean;
};
type Drag = {
  from: number;
  to: number;
  client: number;
  edge: "left" | "right" | "move";
  target: TimelineSnapTarget | null;
  box: DOMRect;
};
export function MotionTimebar({
  project,
  clip,
  layer,
  rows,
  beats,
  time,
  onError,
}: {
  project: Project;
  clip: Clip;
  layer: Row;
  rows: Row[];
  beats: number[];
  time: number;
  onError: (v: string) => void;
}) {
  const fps = project.timeline.fps,
    duration = clip.motion!.durationFrames / fps,
    end =
      layer.start +
      (layer.duration ?? Math.max(1 / fps, duration - layer.start));
  const [draft, show] = useState<[number, number] | null>(null),
    [snap, setting] = useState("all"),
    drag = useRef<Drag | null>(null);
  if (layer.file !== clip.motion!.entry) return null;
  const left = draft?.[0] ?? layer.start,
    right = draft?.[1] ?? end;
  const targets = collectTimelineSnapTargets({
    elements:
      snap === "edges" || snap === "all"
        ? rows
            .filter((r) => r.id !== layer.id && r.file === layer.file)
            .map((r) => ({ ...r, duration: r.duration ?? duration }))
        : [],
    playheadTime: snap === "playhead" || snap === "all" ? time : null,
    beatTimes: snap === "beats" || snap === "all" ? beats : [],
  });
  function down(e: PointerEvent<HTMLElement>, edge: Drag["edge"]) {
    if (
      layer.locked ||
      project.timeline.tracks.find((t) => t.id === clip.track)?.locked
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      from: layer.start,
      to: end,
      client: e.clientX,
      box: e.currentTarget
        .closest(".cha-motion-timebar")!
        .getBoundingClientRect(),
      edge,
      target: null,
    };
  }
  function moved(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d) return;
    const dx = ((e.clientX - d.client) * duration) / d.box.width,
      raw = (d.edge === "right" ? d.to : d.from) + dx;
    const mapped =
      snap === "off" || e.altKey
        ? { time: raw, target: null }
        : stickyTimelineTime(
            raw,
            targets,
            d.box.width / duration,
            snap === "frames" || snap === "all" ? 1 / fps : 0,
            d.target,
          );
    d.target = mapped.target;
    const t = mapped.time,
      dt = d.to - d.from;
    show(
      d.edge === "left"
        ? [Math.max(0, Math.min(d.to - 1 / fps, t)), d.to]
        : d.edge === "right"
          ? [d.from, Math.min(duration, Math.max(d.from + 1 / fps, t))]
          : (() => {
              const s = Math.max(0, Math.min(duration - dt, t));
              return [s, s + dt];
            })(),
    );
  }
  async function done() {
    const d = drag.current;
    drag.current = null;
    show(null);
    if (!d || !draft || (draft[0] === d.from && draft[1] === d.to)) return;
    const common = { hfId: layer.id, start: draft[0] },
      command =
        d.edge === "move"
          ? { kind: "moveClips", changes: [common] }
          : {
              kind: "trimClips",
              changes: [{ ...common, duration: draft[1] - draft[0] }],
            };
    try {
      await post("/motion-source", {
        id: project.id,
        request: {
          action: "editCore",
          revision: project.revision,
          sequence: sequenceId(project.timeline),
          clip: clip.id,
          baseVersion: clip.motion!.version,
          commands: [
            { ...command, compositionPath: layer.file, includeLinked: true },
          ],
        },
      });
    } catch (e) {
      onError(String(e instanceof Error ? e.message : e));
    }
  }
  return (
    <>
      <label>
        Привязка по времени
        <select value={snap} onChange={(e) => setting(e.target.value)}>
          {[
            ["all", "Все цели"],
            ["frames", "Кадры"],
            ["edges", "Края слоёв"],
            ["playhead", "Курсор"],
            ["beats", "Удары"],
            ["off", "Свободно"],
          ].map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <div
        className="cha-motion-timebar"
        aria-label="Интервал слоя"
        onPointerMove={moved}
        onPointerUp={() => void done()}
        onPointerCancel={() => {
          drag.current = null;
          show(null);
        }}
      >
        {beats
          .filter((b) => b <= duration)
          .slice(0, 400)
          .map((b, i) => (
            <b
              key={i}
              style={{ height: 6, left: (b / duration) * 100 + "%" }}
            />
          ))}
        <span
          data-motion-interval=""
          style={{
            left: (left / duration) * 100 + "%",
            width: ((right - left) / duration) * 100 + "%",
          }}
          onPointerDown={(e) => down(e, "move")}
        >
          <i
            title="Обрезать начало"
            style={{ left: 0 }}
            onPointerDown={(e) => down(e, "left")}
          />
          <i
            title="Обрезать конец"
            style={{ right: 0 }}
            onPointerDown={(e) => down(e, "right")}
          />
        </span>
        <b
          style={{
            left: (time / duration) * 100 + "%",
            height: "100%",
            background: "white",
          }}
        />
      </div>
    </>
  );
}
