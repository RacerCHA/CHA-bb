import { titleParameters } from "./title-style";
import { useInspectorGesture } from "./InspectorControl";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointer } from "react";
import type { Clip } from "./model";
import {
  atFrame,
  clamp,
  linearHandles,
  parameters,
  type AnimParam,
  type Key,
} from "./finishing";
import { NumberField } from "./EditorControls";
const W = 300,
  H = 146,
  pad = 10;
type Props = {
  clip: Clip;
  frame: number;
  onFrame: (n: number) => void;
  commit: (patch: Partial<Clip>) => void;
  locked?: boolean;
  audio: boolean;
  visual: boolean;
};
export function CurveGraph({
  clip,
  frame,
  onFrame,
  commit,
  locked,
  audio,
  visual,
}: Props) {
  const gesture = useInspectorGesture();
  const options = (Object.keys(parameters) as AnimParam[]).filter((k) => {
    if (k === "gain") return audio && !!clip.media;
    if (!visual) return false;
    if (k in titleParameters) return !clip.media;
    if (k === "brightness" || k === "contrast" || k === "saturation")
      return !!clip.media;
    return true;
  });
  const [choice, setChoice] = useState<AnimParam>("translateX"),
    prop = options.includes(choice) ? choice : options[0];
  const [selected, setSelected] = useState<number | null>(null),
    [draft, setDraft] = useState<Key[] | null>(null);
  const svg = useRef<SVGSVGElement>(null),
    active = useRef<{
      i: number;
      part: "key" | "a" | "b";
      dirty: boolean;
    } | null>(null);
  useEffect(() => {
    setSelected(null);
    setDraft(null);
  }, [clip.id, prop]);
  const revision = gesture.identity.split("/").slice(0, 2).join("/");
  useEffect(() => {
    cancel();
  }, [revision]);
  const previewRef = useRef(gesture.preview);
  previewRef.current = gesture.preview;
  function cancel() {
    if (active.current) {
      active.current = null;
      setDraft(null);
      previewRef.current(null);
    }
  }
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && active.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("keydown", esc, true);
      if (active.current) previewRef.current(null);
    };
  }, []);
  useEffect(() => {
    if (locked) cancel();
  }, [locked]);
  if (!prop) return null;
  const spec = parameters[prop],
    saved = clip.curves?.[prop] ?? [],
    keys = draft ?? saved,
    first = clip.source,
    last = first + clip.duration - 1;
  const local = clamp(frame - clip.start, 0, clip.duration - 1),
    now = first + local;
  const current = keys.findIndex((k) => k.frame === now),
    idx =
      selected === null ? current : keys.findIndex((k) => k.frame === selected);
  const key = keys[idx],
    next = keys[idx + 1],
    value = atFrame(
      { ...clip, curves: { ...clip.curves, [prop]: keys } },
      prop,
      local,
    );
  const x = (n: number) =>
    pad + ((W - 2 * pad) * (n - first)) / Math.max(1, last - first);
  const y = (v: number) =>
    H - pad - ((H - 2 * pad) * (v - spec.min)) / (spec.max - spec.min);
  const update = (k: Key[]) => {
    commit({ curves: { ...clip.curves, [prop]: k } });
    setDraft(null);
  };
  const setKey = (patch: Partial<Key>) => {
    if (key) update(keys.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  };
  const pick = (at: number) => {
    setSelected(at);
    onFrame(clip.start + at - first);
  };
  const add = () => {
    if (current !== -1) {
      pick(now);
      return;
    }
    update(
      [...keys, { frame: now, value, mode: "linear" as const }].sort(
        (a, b) => a.frame - b.frame,
      ),
    );
    pick(now);
  };
  const getXY = (e: ReactPointer<SVGElement>) => {
    const box = svg.current!.getBoundingClientRect();
    return {
      at:
        first +
        (last - first) *
          clamp(
            (((e.clientX - box.left) * W) / box.width - pad) / (W - 2 * pad),
            0,
            1,
          ),
      val:
        spec.min +
        (spec.max - spec.min) *
          clamp(
            (H - pad - ((e.clientY - box.top) * H) / box.height) /
              (H - 2 * pad),
            0,
            1,
          ),
    };
  };
  const begin = (
    e: ReactPointer<SVGElement>,
    i: number,
    part: "key" | "a" | "b",
  ) => {
    e.stopPropagation();
    if (locked) return;
    svg.current?.setPointerCapture(e.pointerId);
    active.current = { i, part, dirty: false };
    pick(keys[i].frame);
    setDraft(keys.map((k) => ({ ...k })));
  };
  const move = (e: ReactPointer<SVGSVGElement>) => {
    const d = active.current;
    if (!d) return;
    const { at, val } = getXY(e);
    d.dirty = true;
    const updated = keys.map((k) => ({ ...k })),
      a = updated[d.i],
      b = updated[d.i + 1];
    if (d.part === "key") {
      a.frame = clamp(
        Math.round(at),
        Math.max(first, (updated[d.i - 1]?.frame ?? first - 1) + 1),
        Math.min(last, (b?.frame ?? last + 1) - 1),
      );
      a.value = val;
      setSelected(a.frame);
    } else if (b) {
      const hs = [...(a.handles ?? linearHandles)] as [
        number,
        number,
        number,
        number,
      ];
      const values = a.controlValues?.slice() as [number, number] | undefined;
      const v = values ?? [
        a.value + (b.value - a.value) * hs[1],
        a.value + (b.value - a.value) * hs[3],
      ];
      const t = clamp((at - a.frame) / (b.frame - a.frame), 0, 1);
      if (d.part === "a") {
        hs[0] = t;
        v[0] = val;
      } else {
        hs[2] = t;
        v[1] = val;
      }
      a.handles = hs;
      a.controlValues = v;
    }
    setDraft(updated);
    gesture.preview([
      {
        op: "change",
        id: clip.id,
        patch: { curves: { ...clip.curves, [prop]: updated } },
      },
    ]);
  };
  const end = () => {
    if (active.current?.dirty && draft) update(draft);
    else setDraft(null);
    active.current = null;
  };
  const plotClip = { ...clip, curves: { ...clip.curves, [prop]: keys } };
  const path = Array.from({ length: 241 }, (_, i) => {
    const f = ((last - first) * i) / 240;
    return (
      (i ? "L" : "M") +
      x(first + f).toFixed(1) +
      " " +
      y(atFrame(plotClip, prop, f)).toFixed(1)
    );
  }).join(" ");
  const handles =
    key?.mode === "bezier" && next
      ? (["a", "b"] as const).map((part, i) => {
          const hs = key.handles ?? linearHandles,
            v =
              key.controlValues?.[i] ??
              key.value + (next.value - key.value) * hs[2 * i + 1];
          return {
            part,
            x: x(key.frame + (next.frame - key.frame) * hs[2 * i]),
            y: y(v),
            anchor: i ? next : key,
          };
        })
      : [];
  return (
    <fieldset className="cha-curve-panel" disabled={locked}>
      <label>
        Параметр
        <select
          aria-label="Параметр анимации"
          value={prop}
          onChange={(e) => setChoice(e.target.value as AnimParam)}
        >
          {options.map((k) => (
            <option key={k} value={k}>
              {parameters[k].label}
            </option>
          ))}
        </select>
      </label>
      <div className="cha-curve-read">
        <span>
          Кадр {local} · {clip.duration}
        </span>
        <output>
          {value.toFixed(3)} {spec.unit}
        </output>
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={"Кривая · " + spec.label}
        onPointerDown={(e) => {
          if (!locked) onFrame(clip.start + Math.round(getXY(e).at) - first);
        }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <path
            key={t}
            className="grid"
            d={`M ${pad + t * (W - 2 * pad)} ${pad}v${H - 2 * pad} M${pad} ${pad + t * (H - 2 * pad)}h${W - 2 * pad}`}
          />
        ))}
        <path className="cursor" d={`M${x(now)} 0v${H}`} />
        <path className="curve" d={path} />
        {handles.map((o) => (
          <g key={o.part}>
            <line
              className="tangent"
              x1={x(o.anchor.frame)}
              y1={y(o.anchor.value)}
              x2={o.x}
              y2={o.y}
            />
            <circle
              className="handle"
              cx={o.x}
              cy={o.y}
              r="4.5"
              onPointerDown={(e) => begin(e, idx, o.part)}
            />
          </g>
        ))}
        {keys.map((k, i) =>
          k.frame >= first && k.frame <= last ? (
            <circle
              key={i}
              className={i === idx ? "key selected" : "key"}
              cx={x(k.frame)}
              cy={y(k.value)}
              r="4"
              onPointerDown={(e) => begin(e, i, "key")}
            />
          ) : null,
        )}
      </svg>
      <div className="cha-finish-tools">
        <button onClick={add}>＋ Ключ в кадре</button>
        <button
          disabled={!key}
          onClick={() => {
            update(keys.filter((_, i) => i !== idx));
            setSelected(null);
          }}
        >
          Удалить ключ
        </button>
      </div>
      {keys.length > 0 && (
        <label>
          Ключ
          <select
            aria-label="Ключ"
            value={key?.frame ?? ""}
            onChange={(e) => pick(Number(e.target.value))}
          >
            <option value="" disabled>
              Выберите точку
            </option>
            {keys
              .filter((k) => k.frame >= first && k.frame <= last)
              .map((k) => (
                <option value={k.frame} key={k.frame}>
                  Кадр {k.frame - first} · {k.value.toFixed(3)}
                </option>
              ))}
          </select>
        </label>
      )}
      {key && (
        <NumberField
          label="Кадр ключа"
          value={key.frame - first}
          min={Math.max(0, (keys[idx - 1]?.frame ?? first - 1) + 1 - first)}
          max={Math.min(
            clip.duration - 1,
            (next?.frame ?? last + 1) - 1 - first,
          )}
          onPreview={(n) =>
            gesture.preview(
              n === null
                ? null
                : [
                    {
                      op: "change",
                      id: clip.id,
                      patch: {
                        curves: {
                          ...clip.curves,
                          [prop]: keys.map((k, i) =>
                            i === idx ? { ...k, frame: first + n } : k,
                          ),
                        },
                      },
                    },
                  ],
            )
          }
          onCommit={(n) => {
            setKey({ frame: first + n });
            pick(first + n);
          }}
        />
      )}
      <NumberField
        label={key ? "Значение ключа" : "Значение параметра"}
        value={key?.value ?? value}
        min={spec.min}
        max={spec.max}
        step={0.001}
        unit={spec.unit}
        defaultValue={spec.neutral}
        onPreview={(n) => {
          if (n === null) {
            gesture.preview(null);
            return;
          }
          const k = key
            ? keys.map((v, i) => (i === idx ? { ...v, value: n } : v))
            : [
                ...keys.filter((k) => k.frame !== now),
                { frame: now, mode: "linear" as const, value: n },
              ].sort((a, b) => a.frame - b.frame);
          const patch = keys.length
            ? { curves: { ...clip.curves, [prop]: k } }
            : { [prop]: n };
          gesture.preview([{ op: "change", id: clip.id, patch }]);
        }}
        onCommit={(n) =>
          key
            ? setKey({ value: n })
            : keys.length
              ? (update(
                  [
                    ...keys.filter((k) => k.frame !== now),
                    { frame: now, value: n, mode: "linear" as const },
                  ].sort((a, b) => a.frame - b.frame),
                ),
                pick(now))
              : commit({ [prop]: n })
        }
      />
      {key && (
        <label>
          До следующего ключа
          <select
            aria-label="Интерполяция ключа"
            value={key.mode}
            onChange={(e) => setKey({ mode: e.target.value as Key["mode"] })}
          >
            <option value="linear">Линейно</option>
            <option value="hold">Удержание</option>
            <option value="bezier">Кривая Безье</option>
          </select>
        </label>
      )}
      {key && next && key.mode === "bezier" && (
        <div className="cha-curve-handles">
          {handles.map((h, i) => {
            const hs = key.handles ?? linearHandles,
              cv = key.controlValues ?? [
                key.value + (next.value - key.value) * hs[1],
                key.value + (next.value - key.value) * hs[3],
              ];
            return (
              <div key={h.part}>
                <small>{i ? "Входящая ручка" : "Исходящая ручка"}</small>
                <NumberField
                  label="Время"
                  value={hs[i * 2]}
                  min={0}
                  max={1}
                  step={0.01}
                  onCommit={(n) => {
                    const v = [...hs] as typeof hs;
                    v[i * 2] = n;
                    setKey({ handles: v });
                  }}
                />
                <NumberField
                  label="Уровень"
                  value={cv[i]}
                  min={spec.min}
                  max={spec.max}
                  step={0.01}
                  onCommit={(n) => {
                    const v = [...cv] as [number, number];
                    v[i] = n;
                    setKey({ controlValues: v });
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
