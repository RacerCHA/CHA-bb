import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Project, Clip } from "./model";
import {
  channelNames,
  clamp01,
  curveValue,
  gradePointList,
  reconcilePointIds,
  neutralCurve,
  selective,
  rgbHsl,
  type GradeChannel,
  type RGB,
  type Correction,
  type GradeNode,
  type Point,
} from "./grade-graph";
import { correctRGB, luma } from "./grade-pixels";
import { captureSignal } from "./signal-capture";
import { ScrubField } from "./InspectorControl";
export type CorrectionChange = (patch: Correction, preview?: boolean) => void;
export type ViewerPicker = (fn: (c: RGB) => void) => void;
const names: Record<GradeChannel, string> = {
  y: "Y",
  r: "R",
  g: "G",
  b: "B",
  hueHue: "Hue vs Hue",
  hueSat: "Hue vs Sat",
  hueLum: "Hue vs Lum",
  lumSat: "Lum vs Sat",
  satSat: "Sat vs Sat",
};
const colors = { y: "#dfdee3", r: "#f8797f", g: "#62d396", b: "#6aabff" };
const labels: Record<GradeChannel, [string, string]> = {
  y: ["Вход Y", "Выход Y"],
  r: ["Вход R", "Выход R"],
  g: ["Вход G", "Выход G"],
  b: ["Вход B", "Выход B"],
  hueHue: ["Оттенок входа", "Сдвиг оттенка"],
  hueSat: ["Оттенок входа", "Насыщенность"],
  hueLum: ["Оттенок входа", "Светлота"],
  lumSat: ["Яркость входа", "Насыщенность"],
  satSat: ["Насыщенность входа", "Насыщенность"],
};
export function GradeCurves({
  node,
  project,
  clip,
  frame,
  change,
  pick,
  cancel,
}: {
  node: GradeNode;
  project: Project;
  clip: Clip;
  frame: number;
  change: CorrectionChange;
  pick: ViewerPicker;
  cancel: () => void;
}) {
  const [ch, channel] = useState<GradeChannel>("y"),
    [linked, link] = useState(false),
    [sel, select] = useState<string | null>(null);
  const [hist, histogram] = useState<number[][]>([]),
    [draft, drafting] = useState<Point[] | null>(null);
  const drag = useRef<{
    i: number;
    pts: Point[];
    ids: Partial<Record<GradeChannel, string[]>>;
  } | null>(null);
  const curves = node.correction?.curves ?? {},
    orig = curves[ch] ?? neutralCurve(ch),
    pts = draft ?? orig,
    ids = drag.current?.ids[ch] ?? gradePointList(node, ch).map((p) => p.id),
    idx = Math.max(0, ids.indexOf(sel ?? "")),
    current = pts[idx];
  useEffect(() => {
    select(null);
    drafting(null);
    drag.current = null;
  }, [node.id, ch]);
  useEffect(() => {
    if (drag.current) {
      drag.current = null;
      drafting(null);
      cancel();
    }
  }, [project.revision]);
  const signalFrame = useRef({ project, frame, input: node.inputs[0] });
  signalFrame.current = { project, frame, input: node.inputs[0] };
  useEffect(() => {
    let previous: typeof signalFrame.current | undefined;
    function read() {
      const current = signalFrame.current;
      if (
        previous?.frame === current.frame &&
        previous.project === current.project &&
        previous.input === current.input
      )
        return;
      const d = captureSignal(
        {
          stage: "node",
          project: current.project,
          clipId: clip.id,
          nodeId: current.input,
        },
        144,
      );
      if (!d) {
        histogram((h) => (h.length ? [] : h));
        return;
      }
      previous = current;
      const h = Array.from({ length: 4 }, () => Array(128).fill(0));
      for (let i = 0; i < d.data.length; i += 4) {
        if (!d.data[i + 3]) continue;
        const r = d.data[i],
          g = d.data[i + 1],
          b = d.data[i + 2];
        h[0][Math.floor((0.2126 * r + 0.7152 * g + 0.0722 * b) / 2)]++;
        h[1][r >> 1]++;
        h[2][g >> 1]++;
        h[3][b >> 1]++;
      }
      histogram(h);
    }
    read();
    // Keep the sampling clock independent of transport renders, including 60 fps.
    const timer = window.setInterval(read, 140);
    return () => window.clearInterval(timer);
  }, [clip.id, node.id]);
  function pointIds(next: Point[]) {
    const ids: Partial<Record<GradeChannel, string[]>> = {};
    const channels: GradeChannel[] =
      linked && !selective(ch) && ch !== "y" ? ["r", "g", "b"] : [ch];
    for (const c of channels) ids[c] = reconcilePointIds(node, c, next);
    return ids;
  }
  function update(next: Point[], preview = false, ids = pointIds(next)) {
    const q = next.map((v) => [v[0], v[1]] as Point);
    if (ch.startsWith("hue")) {
      if (idx === q.length - 1) q[0][1] = q.at(-1)![1];
      else q[q.length - 1][1] = q[0][1];
    }
    const values: NonNullable<Correction["curves"]> = { [ch]: q };
    if (linked && !selective(ch) && ch !== "y")
      for (const c of ["r", "g", "b"] as const) values[c] = q;
    change({ curves: values, pointIds: ids }, preview);
  }
  function adjust(i: number, x: number, y: number, base = pts) {
    const q = base.map((v) => [...v] as Point);
    q[i] = [
      i === 0
        ? 0
        : i === q.length - 1
          ? 1
          : Math.max(q[i - 1][0] + 0.001, Math.min(q[i + 1][0] - 0.001, x)),
      clamp01(y),
    ];
    if (ch.startsWith("hue") && (i === 0 || i === q.length - 1)) {
      q[0][1] = q[i][1];
      q[q.length - 1][1] = q[i][1];
    }
    return q;
  }
  const coords = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [
      clamp01((e.clientX - r.left) / r.width),
      clamp01(1 - (e.clientY - r.top) / r.height),
    ] as Point;
  };
  function down(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const [x, y] = coords(e);
    let i = Number((e.target as SVGElement).dataset.point ?? -1),
      next = pts.map((v) => [...v] as Point);
    if (i < 0) {
      i = next.findIndex((p) => Math.abs(p[0] - x) < 0.012);
      if (i < 0) {
        if (next.length >= 64) return;
        i = next.findIndex((p) => p[0] > x);
        next.splice(i, 0, [x, y]);
      }
    }
    const nextIds = pointIds(next);
    select(nextIds[ch]![i]);
    drag.current = { i, pts: next, ids: nextIds };
    drafting(next);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    const [x, y] = coords(e);
    d.pts = adjust(d.i, x, y, d.pts);
    drafting(d.pts);
    update(d.pts, true, d.ids);
  }
  function up() {
    if (!drag.current) return;
    update(drag.current.pts, false, drag.current.ids);
    drag.current = null;
    drafting(null);
  }
  function remove() {
    if (idx === 0 || idx === pts.length - 1) return;
    update(pts.filter((_, i) => i !== idx));
    select(ids[idx - 1]);
  }
  function sample(input: RGB) {
    // Selective curve abscissae follow the primaries and custom RGB curves,
    // before a node LUT and its own selective correction.
    const c = node.correction ?? {},
      rgb = correctRGB(input, {
        ...c,
        lut: null,
        curves: { y: curves.y, r: curves.r, g: curves.g, b: curves.b },
      });
    const [h, s] = rgbHsl(rgb),
      x = ch.startsWith("hue") ? h : ch === "lumSat" ? luma(rgb) : s;
    if (!selective(ch)) return;
    const q = pts.map((v) => [...v] as Point);
    const circular = ch.startsWith("hue");
    for (let at of [x - 0.075, x + 0.075, x]) {
      at = circular ? (at + 1) % 1 : clamp01(at);
      if (!q.some((p) => Math.abs(p[0] - at) < 0.002) && q.length < 64)
        q.push([at, curveValue(pts, at, ch.startsWith("hue"))]);
    }
    q.sort((a, b) => a[0] - b[0]);
    const nextIds = pointIds(q),
      picked = q.reduce(
        (i, p, k) => (Math.abs(p[0] - x) < Math.abs(q[i][0] - x) ? k : i),
        0,
      );
    select(nextIds[ch]![picked]);
    update(q, false, nextIds);
  }
  const scale = (p: Point) => `${p[0] * 256},${(1 - p[1]) * 136}`;
  const path = Array.from({ length: 129 }, (_, i) =>
    scale([i / 128, curveValue(pts, i / 128, ch.startsWith("hue"))]),
  ).join(" ");
  return (
    <div className="cha-grade-curves">
      <label>
        Кривая
        <select
          aria-label="Цветовая кривая"
          value={ch}
          onChange={(e) => channel(e.target.value as GradeChannel)}
        >
          {channelNames.map((k) => (
            <option key={k} value={k}>
              {names[k]}
            </option>
          ))}
        </select>
      </label>
      {!selective(ch) && (
        <label>
          <input
            type="checkbox"
            checked={linked}
            onChange={(e) => link(e.target.checked)}
          />
          Связать R, G, B
        </label>
      )}
      <div className="grade-axes">
        <span>{labels[ch][1]} ↑</span>
        <span>{labels[ch][0]} →</span>
      </div>
      <svg
        className="grade-curve"
        viewBox="0 0 256 136"
        preserveAspectRatio="none"
        aria-label={"График цвета · " + names[ch]}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          drag.current = null;
          drafting(null);
          cancel();
        }}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Delete" || e.key === "Backspace") {
            e.preventDefault();
            e.stopPropagation();
            remove();
          }
        }}
      >
        {hist.map((h, k) => {
          if (selective(ch) ? k !== 0 : ch !== "y" && k !== "yrgb".indexOf(ch))
            return null;
          const max = Math.max(1, ...h);
          return (
            <polygon
              key={k}
              fill={Object.values(colors)[k]}
              opacity={ch === "y" ? 0.18 : 0.32}
              points={
                "0,136 " +
                h
                  .map(
                    (v, i) =>
                      `${(i * 256) / 127},${135 - 120 * Math.sqrt(v / max)}`,
                  )
                  .join(" ") +
                " 256,136"
              }
            />
          );
        })}
        <path
          d="M 64 0 V136 M128 0 V136 M192 0 V136 M0 34 H256 M0 68 H256 M0 102 H256"
          stroke="#353740"
          fill="none"
        />
        <polyline
          points={path}
          fill="none"
          stroke={colors[ch as keyof typeof colors] ?? "var(--ws-active)"}
          strokeWidth={2}
        />
        {pts.map((p, i) => (
          <circle
            key={ids[i] ?? i}
            data-point={i}
            data-point-id={ids[i]}
            cx={p[0] * 256}
            cy={(1 - p[1]) * 136}
            r={i === idx ? 4 : 3.2}
            fill={i === idx ? "#fff" : "var(--ws-active)"}
            stroke="#24232a"
          />
        ))}
      </svg>
      <div className="grade-curve-controls">
        <label>
          Точка
          <select
            aria-label="Точка кривой"
            value={ids[idx] ?? ""}
            onChange={(e) => select(e.target.value)}
          >
            {pts.map((_, i) => (
              <option key={ids[i] ?? i} value={ids[i]}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        <button disabled={idx === 0 || idx === pts.length - 1} onClick={remove}>
          Удалить точку
        </button>
        <button
          onClick={() => {
            update(neutralCurve(ch));
            select(ids[0]);
          }}
        >
          Сброс канала
        </button>
      </div>
      <ScrubField
        label="Вход X"
        value={current[0]}
        min={idx ? pts[idx - 1][0] + 0.001 : 0}
        max={idx < pts.length - 1 ? pts[idx + 1][0] - 0.001 : 1}
        disabled={!idx || idx === pts.length - 1}
        step={0.001}
        onCommit={(x) => update(adjust(idx, x, current[1]))}
      />
      <ScrubField
        label="Выход Y"
        value={current[1]}
        min={0}
        max={1}
        step={0.001}
        onCommit={(y) => update(adjust(idx, current[0], y))}
      />
      {selective(ch) && (
        <button onClick={() => pick(sample)}>Пипетка диапазона</button>
      )}
    </div>
  );
}
