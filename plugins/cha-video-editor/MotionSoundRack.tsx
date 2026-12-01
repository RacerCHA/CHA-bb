import { ScrubField } from "./InspectorControl";
import { useState } from "react";
import {
  HF_AUDIO_FX,
  defaultAudioFxParams,
  getAudioFxDef,
  mintAudioFxNodeId,
  parseAudioFxChain,
  type HfAudioFxChain,
} from "@hyperframes/core/audio-fx";
import {
  parseAutomation,
  type HfAutomation,
} from "@hyperframes/core/audio-automation";
const labels: Record<string, string> = {
  gain: "Усиление",
  compressor: "Компрессор",
  limiter: "Лимитер",
  truepeak: "True Peak",
  gate: "Гейт",
  reverb: "Ревербератор",
  delay: "Задержка",
  lowpass: "ФНЧ",
  highpass: "ФВЧ",
  peaking: "Параметрический EQ",
  lowshelf: "Низкая полка",
  highshelf: "Высокая полка",
  bitcrush: "Снижение разрядности",
  saturate: "Насыщение",
  pitchshift: "Высота тона",
  chorus: "Хорус",
  phaser: "Фейзер",
};
export function MotionSoundRack({
  fx,
  automation,
  time,
  media,
  locked,
  onEdit,
}: {
  fx: string;
  automation: string;
  time: number;
  media: boolean;
  locked: boolean;
  onEdit: (values: { fx?: string; automation?: string }) => void;
}) {
  const [type, setType] = useState("gain"),
    [target, setTarget] = useState("volume"),
    [value, setValue] = useState("1");
  let rack: HfAudioFxChain, auto: HfAutomation;
  try {
    rack = fx ? parseAudioFxChain(fx) : { version: 1, nodes: [] };
    auto = automation ? parseAutomation(automation) : { version: 1, lanes: [] };
  } catch (e) {
    return <p role="alert">{String(e)}</p>;
  }
  const save = () => onEdit({ fx: JSON.stringify(rack) });
  const targets = [
    ["volume", "Уровень ×"],
    ...(media ? [["rate", "Скорость ×"]] : []),
    ...rack.nodes.flatMap((n) =>
      n.id
        ? (getAudioFxDef(n.type)?.params ?? []).flatMap((p) =>
            p.kind === "number" && p.automatable
              ? [
                  [
                    "fx." + n.id + "." + p.key,
                    (labels[n.type] ?? n.type) + " · " + p.label,
                  ],
                ]
              : [],
          )
        : [],
    ),
  ];
  const t = targets.some(([k]) => k === target) ? target : "volume",
    lane = auto.lanes.find((l) => l.target === t);
  return (
    <details>
      <summary>Обработка звука и автоматизация</summary>
      <fieldset disabled={locked}>
        <label>
          Эффект
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {HF_AUDIO_FX.map((x) => (
              <option key={x.id} value={x.id}>
                {labels[x.id] ?? x.label}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => {
            rack.nodes.push({
              type,
              id: mintAudioFxNodeId(rack),
              params: defaultAudioFxParams(type),
            });
            save();
          }}
        >
          Добавить эффект
        </button>
        {rack.nodes.map((n, i) => (
          <details key={n.id ?? i}>
            <summary>{n.label ?? labels[n.type] ?? n.type}</summary>
            <label>
              <input
                type="checkbox"
                checked={n.enabled !== false}
                onChange={(e) => {
                  n.enabled = e.target.checked;
                  save();
                }}
              />{" "}
              Включён
            </label>
            {getAudioFxDef(n.type)?.params.map((p) => (
              p.kind === "enum" ? <label key={p.key}>{p.label}
                  <select
                    value={n.params?.[p.key] ?? p.default}
                    onChange={(e) => {
                      n.params = { ...n.params, [p.key]: e.target.value };
                      save();
                    }}
                  >
                    {p.options.map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </select>
              </label> : <ScrubField key={p.key} draftOnly label={p.label} unit={p.unit} min={p.min} max={p.max}
                step={p.step} defaultValue={Number(p.default)} value={Number(n.params?.[p.key] ?? p.default)}
                onCommit={v => { n.params = {...n.params, [p.key]:v}; save(); }}/>
            ))}
            <button
              onClick={() => {
                rack.nodes.splice(i, 1);
                auto.lanes = auto.lanes.filter(
                  (l) => !l.target.startsWith("fx." + n.id + "."),
                );
                onEdit({
                  fx: JSON.stringify(rack),
                  automation: JSON.stringify(auto),
                });
              }}
            >
              Удалить эффект
            </button>
          </details>
        ))}
        <label>
          Огибающая
          <select value={t} onChange={(e) => setTarget(e.target.value)}>
            {targets.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <ScrubField draftOnly exactInput label="Значение точки" value={Number(value)} step={0.01}
          onCommit={n => setValue(String(n))}/>
        <button
          disabled={!value || !Number.isFinite(Number(value))}
          onClick={() => {
            const l = lane ?? { target: t, points: [] };
            if (!lane) auto.lanes.push(l);
            l.points = l.points.filter((p) => Math.abs(p.t - time) > 0.00001);
            l.points.push({ t: time, v: Number(value) });
            l.points.sort((a, b) => a.t - b.t);
            onEdit({ automation: JSON.stringify(auto) });
          }}
        >
          Поставить точку · {time.toFixed(3)} с
        </button>
        {lane?.points.map((p) => (
          <div key={p.t}>
            {p.t.toFixed(3)} с · {p.v}{" "}
            <button
              aria-label={"Убрать точку " + p.t}
              onClick={() => {
                lane.points = lane.points.filter((x) => x !== p);
                auto.lanes = auto.lanes.filter((l) => l.points.length);
                onEdit({ automation: JSON.stringify(auto) });
              }}
            >
              ×
            </button>
          </div>
        ))}
      </fieldset>
    </details>
  );
}
