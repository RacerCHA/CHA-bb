import { useEffect, useRef, useState, type PointerEvent as PE } from "react";
import {
  inputNode,
  nodeOrder,
  clamp01,
  type GradeGraph,
  type GradeNode,
  type Point,
} from "./grade-graph";
import type { GradeOperation } from "./grade-ops";
type Props = {
  graph: GradeGraph;
  selected: string;
  select: (id: string) => void;
  edit: (e: GradeOperation["edit"]) => void;
  locked?: boolean;
};
export function GradeDiagram({
  graph: g,
  selected,
  select,
  edit,
  locked,
}: Props) {
  const [from, wire] = useState<string | null>(null),
    [shift, setShift] = useState<{ id: string; p: Point } | null>(null),
    drag = useRef<{
      id: string;
      x: number;
      y: number;
      p: Point;
      moved: boolean;
    } | null>(null);
  useEffect(() => {
    if (!from) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        wire(null);
      }
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [from]);
  const ordered: GradeNode[] = [],
    seen = new Set<string>();
  for (const n of g.nodes)
    for (const a of nodeOrder(g, n.id))
      if (!seen.has(a.id)) {
        seen.add(a.id);
        ordered.push(a);
      }
  const depth = new Map([[inputNode, 0]]),
    rows = new Map<number, number>(),
    grid = new Map<string, [number, number]>([[inputNode, [0, 0]]]);
  for (const n of ordered) {
    const d = 1 + Math.max(...n.inputs.map((id) => depth.get(id) ?? 0));
    depth.set(n.id, d);
    const row = rows.get(d) ?? 0;
    rows.set(d, row + 1);
    grid.set(n.id, [d, row]);
  }
  const maxD = Math.max(0, ...depth.values()),
    w = Math.max(350, (maxD + 2) * 112 + 8),
    h = Math.max(105, ...[...rows.values()].map((n) => n * 53 + 25));
  grid.set("$out", [maxD + 1, 0]);
  const pos = (id: string): Point => {
    const n = g.nodes.find((n) => n.id === id),
      p = shift?.id === id ? shift.p : n?.position;
    if (p) return [7 + p[0] * (w - 106), 13 + p[1] * (h - 46)];
    const [d, r] = grid.get(id) ?? [0, 0];
    return [7 + 112 * d, 13 + 53 * r];
  };
  const link = (a: string, b: string, slot: number, count: number) => {
    const [xx, yy] = pos(a),
      [x, y] = pos(b),
      x0 = xx + 90,
      y0 = yy + 16,
      y1 = y + 6 + ((slot + 1) * 20) / (count + 1),
      bend = Math.max(12, Math.abs(x - x0) / 2);
    return (
      <path
        key={b + slot}
        d={`M${x0} ${y0} C${x0 + bend} ${y0} ${x - bend} ${y1} ${x} ${y1}`}
        fill="none"
        stroke={a === selected || b === selected ? "var(--ws-active)" : "var(--ws-secondary)"}
        strokeWidth="1.6"
      />
    );
  };
  function start(e: PE<SVGGElement>, id: string) {
    select(id);
    if (locked || id === inputNode) return;
    const [x, y] = pos(id);
    drag.current = {
      id,
      x: e.clientX,
      y: e.clientY,
      p: [(x - 7) / (w - 106), (y - 13) / (h - 46)],
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PE<SVGGElement>) {
    const d = drag.current;
    if (!d) return;
    const b = e.currentTarget.ownerSVGElement!.getBoundingClientRect(),
      dx = ((e.clientX - d.x) * w) / b.width,
      dy = ((e.clientY - d.y) * h) / b.height;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setShift({
      id: d.id,
      p: [clamp01(d.p[0] + dx / (w - 106)), clamp01(d.p[1] + dy / (h - 46))],
    });
  }
  function end() {
    if (drag.current?.moved && shift)
      edit({ action: "set", id: shift.id, patch: { position: shift.p } });
    drag.current = null;
    setShift(null);
  }
  function socket(e: React.SyntheticEvent, id: string, slot: number) {
    e.stopPropagation();
    if (locked) return;
    if (slot === -1) {
      wire(from === id ? null : id);
      return;
    }
    if (!from) return;
    if (id === "$out") edit({ action: "output", id: from });
    else {
      const n = g.nodes.find((n) => n.id === id)!;
      const inputs = n.inputs.slice();
      inputs[slot] = from;
      edit({ action: "connect", id, inputs });
    }
    wire(null);
  }
  const boxes = [
    { id: inputNode, name: "Вход", inputs: [], kind: "io" },
    ...ordered,
    { id: "$out", name: "Выход", inputs: [g.output], kind: "io" },
  ];
  return (
    <>
      {from && (
        <div className="grade-wire-status">
          Выберите вход <button onClick={() => wire(null)}>Отмена</button>
        </div>
      )}
      <div className="grade-diagram-scroll">
        <svg
          width={w}
          height={h}
          viewBox={`0 0 ${w} ${h}`}
          aria-label="Граф цветокоррекции: соединения"
        >
          {boxes.flatMap((n) =>
            n.inputs.map((a, i) => link(a, n.id, i, n.inputs.length)),
          )}
          {boxes.map((n) => {
            const [x, y] = pos(n.id),
              active = n.id === selected;
            return (
              <g key={n.id} transform={`translate(${x},${y})`}>
                <g
                  role="button"
                  aria-label={"Узел · " + n.name}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter")
                      select(n.id === "$out" ? g.output : n.id);
                  }}
                  onPointerDown={(e) =>
                    n.id === "$out" ? select(g.output) : start(e, n.id)
                  }
                  onPointerMove={move}
                  onPointerUp={end}
                  onPointerCancel={() => {
                    drag.current = null;
                    setShift(null);
                  }}
                >
                  <rect
                    x={0}
                    y={0}
                    width={90}
                    height={32}
                    rx={4}
                    fill={active ? "var(--ws-selection)" : "var(--ws-panel)"}
                    stroke={active ? "var(--ws-active)" : "var(--ws-line)"}
                    strokeWidth={active ? 2 : 1}
                  />
                  <text x="8" y="14" fontSize="9" fill="var(--ws-secondary)">
                    {n.kind === "io"
                      ? "RGB"
                      : n.kind === "serial"
                        ? "CORRECTOR"
                        : n.kind === "layer"
                          ? "LAYER MIXER"
                          : "PARALLEL MIXER"}
                  </text>
                  <text x="8" y="26" fontSize="10" fill="var(--ws-text)">
                    {n.name.length > 13 ? n.name.slice(0, 12) + "…" : n.name}
                  </text>
                </g>
                {n.inputs.map((_, i) => (
                  <circle
                    key={i}
                    aria-label={`Вход ${i + 1} · ${n.name}`}
                    role="button"
                    tabIndex={locked?-1:0}
                    onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();socket(e,n.id,i);}}}
                    cx="0"
                    cy={6 + ((i + 1) * 20) / (n.inputs.length + 1)}
                    r="4"
                    className="grade-port-in"
                    onClick={(e) => socket(e, n.id, i)}
                  />
                ))}
                {n.id !== "$out" && (
                  <circle
                    role="button"
                    aria-label={"Выход · " + n.name}
                    tabIndex={locked?-1:0}
                    onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();socket(e,n.id,-1);}}}
                    cx="90"
                    cy="16"
                    r="4"
                    className="grade-port-out"
                    style={{ fill: from === n.id ? "var(--ws-text)" : undefined }}
                    onClick={(e) => socket(e, n.id, -1)}
                  />
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </>
  );
}
