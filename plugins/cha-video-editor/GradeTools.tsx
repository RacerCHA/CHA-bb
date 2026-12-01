import { useRef, useState, type PointerEvent } from "react";
import { ScrubField } from "./InspectorControl";
import {
  neutralWindow,
  neutralQualifier,
  rgbHsl,
  zeroWheel,
  type Wheels,
  type Wheel,
  type GradeNode,
  type Qualifier,
  type GradeWindow,
} from "./grade-graph";
import type { CorrectionChange, ViewerPicker } from "./GradeCurves";
import type { Lookup } from "./finishing";
type Props = {
  node: GradeNode;
  change: CorrectionChange;
  pick: ViewerPicker;
  luts: Lookup[];
  cancel: () => void;
  setMatte: () => void;
  matte: boolean;
  windowEdit: boolean;
  toggleWindow: () => void;
};
const wheels = ["lift", "gamma", "gain", "offset"] as const,
  titles = { lift: "Lift", gamma: "Gamma", gain: "Gain", offset: "Offset" };
function ColorWheel({
  kind,
  value,
  change,
  cancel,
}: {
  kind: Wheels;
  value: Wheel;
  change: (v: Wheel, preview?: boolean) => void;
  cancel: () => void;
}) {
  const last = useRef<Wheel | null>(null),
    [draft, local] = useState<Wheel | null>(null),
    v = draft ?? value;
  function point(e: PointerEvent<HTMLDivElement>) {
    const b = e.currentTarget.getBoundingClientRect(),
      x = ((e.clientX - b.left) / b.width) * 2 - 1,
      y = 1 - ((e.clientY - b.top) / b.height) * 2;
    const r = Math.min(1, Math.hypot(x, y)),
      a = Math.atan2(y, x);
    return [0, 1, 2]
      .map((i) => Number((r * Math.cos(a - (i * 2 * Math.PI) / 3)).toFixed(4)))
      .concat(v[3]) as Wheel;
  }
  const px = (2 * v[0] - v[1] - v[2]) / 3,
    py = (v[1] - v[2]) / Math.sqrt(3);
  return (
    <div className="grade-wheel">
      <strong>{titles[kind]}</strong>
      <div
        className="grade-wheel-pad"
        aria-label={"Колесо " + titles[kind]}
        role="group"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          const w = point(e);
          last.current = w;
          local(w);
          change(w, true);
        }}
        onPointerMove={(e) => {
          if (!last.current) return;
          const w = point(e);
          last.current = w;
          local(w);
          change(w, true);
        }}
        onPointerUp={() => {
          if (last.current) change(last.current);
          last.current = null;
          local(null);
        }}
        onPointerCancel={() => {
          last.current = null;
          local(null);
          cancel();
        }}
        onDoubleClick={() => change([0, 0, 0, v[3]])}
      >
        <i style={{ left: 50 + 46 * px + "%", top: 50 - 46 * py + "%" }} />
      </div>
      <ScrubField
        label={titles[kind] + " Y"}
        value={v[3]}
        min={-1}
        max={1}
        step={0.01}
        defaultValue={0}
        onCommit={(n) => change([v[0], v[1], v[2], n])}
      />
    </div>
  );
}
export function Primaries({ node, change, cancel, luts }: Props) {
  const c = node.correction ?? {};
  return (
    <>
      <div className="grade-wheels">
        {wheels.map((k) => (
          <ColorWheel
            key={k}
            kind={k}
            value={c[k] ?? zeroWheel}
            cancel={cancel}
            change={(v, preview) => change({ [k]: v }, preview)}
          />
        ))}
      </div>
      <details>
        <summary>Значения каналов RGB</summary>
        {wheels.flatMap((k) =>
          (["R", "G", "B"] as const).map((ch, i) => (
            <ScrubField
              key={k + ch}
              label={titles[k] + " " + ch}
              value={(c[k] ?? zeroWheel)[i]}
              min={-1}
              max={1}
              step={0.005}
              defaultValue={0}
              onCommit={(n) => {
                const next = [...(c[k] ?? zeroWheel)] as Wheel;
                next[i] = n;
                change({ [k]: next });
              }}
            />
          )),
        )}
      </details>
      {(
        [
          ["temperature", "Температура", -1, 1, 0],
          ["tint", "Оттенок", -1, 1, 0],
          ["contrast", "Контраст", 0, 4, 1],
          ["pivot", "Pivot", 0, 1, 0.5],
          ["saturation", "Насыщенность", 0, 4, 1],
        ] as const
      ).map(([k, label, min, max, neutral]) => (
        <ScrubField
          key={k}
          label={label}
          value={c[k] ?? neutral}
          min={min}
          max={max}
          step={0.01}
          defaultValue={neutral}
          onCommit={(n) => change({ [k]: n })}
        />
      ))}
      <label>
        LUT после кривых
        <select
          aria-label="LUT цветового узла"
          value={c.lut ?? ""}
          onChange={(e) => change({ lut: e.target.value || null })}
        >
          <option value="">Без LUT</option>
          {luts.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
export function Secondary({
  node,
  change,
  pick,
  matte,
  setMatte,
  windowEdit,
  toggleWindow,
}: Props) {
  const q = node.correction?.qualifier,
    w = node.correction?.window;
  const setQ = (v: Partial<Qualifier>) =>
      change({ qualifier: { ...(q ?? neutralQualifier), ...v } }),
    setW = (v: Partial<GradeWindow>) =>
      change({ window: { ...(w ?? neutralWindow), ...v } });
  return (
    <>
      <div className="grade-secondary-actions">
        <button
          aria-pressed={!!q}
          onClick={() =>
            change({ qualifier: q ? null : { ...neutralQualifier } })
          }
        >
          HSL Qualifier
        </button>
        <button
          onClick={() =>
            pick((rgb) => {
              const [h, s, l] = rgbHsl(rgb);
              setQ({
                hue: h,
                width: 0.12,
                hueSoft: 0.04,
                satMin: Math.max(0, s - 0.18),
                satMax: Math.min(1, s + 0.18),
                lumMin: Math.max(0, l - 0.2),
                lumMax: Math.min(1, l + 0.2),
              });
            })
          }
        >
          Пипетка HSL
        </button>
        <button aria-pressed={matte} onClick={setMatte}>
          Выделение
        </button>
      </div>
      {q && (
        <fieldset>
          {(
            [
              ["hue", "Центр Hue", 0, 1],
              ["width", "Ширина Hue", 0, 1],
              ["hueSoft", "Мягкость Hue", 0, 1],
              ["satMin", "Sat от", 0, q.satMax],
              ["satMax", "Sat до", q.satMin, 1],
              ["lumMin", "Lum от", 0, q.lumMax],
              ["lumMax", "Lum до", q.lumMin, 1],
              ["soft", "Мягкость S/L", 0, 1],
            ] as const
          ).map(([k, label, min, max]) => (
            <ScrubField
              key={k}
              label={label}
              value={q[k]}
              min={min}
              max={max}
              step={0.005}
              defaultValue={neutralQualifier[k]}
              onCommit={(v) => setQ({ [k]: v })}
            />
          ))}
          <label>
            <input
              type="checkbox"
              checked={q.invert}
              onChange={(e) => setQ({ invert: e.target.checked })}
            />
            Инверсия HSL
          </label>
        </fieldset>
      )}
      <label>
        Окно
        <select
          aria-label="Форма окна"
          value={w?.shape ?? ""}
          onChange={(e) =>
            e.target.value
              ? setW({ shape: e.target.value as GradeWindow["shape"] })
              : change({ window: null })
          }
        >
          <option value="">Без окна</option>
          <option value="ellipse">Эллипс</option>
          <option value="rect">Прямоугольник</option>
        </select>
      </label>
      {w && (
        <fieldset>
          <button aria-pressed={windowEdit} onClick={toggleWindow}>
            Ручки окна в Viewer
          </button>
          {(
            [
              ["x", "Центр X", -1, 2],
              ["y", "Центр Y", -1, 2],
              ["width", "Ширина окна", 0.005, 3],
              ["height", "Высота окна", 0.005, 3],
              ["rotation", "Угол окна", -180, 180],
              ["feather", "Растушёвка", 0, 1],
            ] as const
          ).map(([k, label, min, max]) => (
            <ScrubField
              key={k}
              label={label}
              value={w[k]}
              min={min}
              max={max}
              step={k === "rotation" ? 1 : 0.005}
              defaultValue={neutralWindow[k]}
              onCommit={(v) => setW({ [k]: v })}
            />
          ))}
          <label>
            <input
              type="checkbox"
              checked={w.invert}
              onChange={(e) => setW({ invert: e.target.checked })}
            />
            Инверсия окна
          </label>
        </fieldset>
      )}
    </>
  );
}
