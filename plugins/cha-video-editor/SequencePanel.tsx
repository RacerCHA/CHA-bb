import { useEffect, useState } from "react";
import { endFrame, type Clip, type Operation, type Project } from "./model";
import { sequenceIndex, sequenceId, sourceAt, type Retime } from "./sequences";
import { ScrubField } from "./InspectorControl";
import "./sequence.css";

export function SequenceTabs({
  p,
  submit,
  busy,
}: {
  p: Project;
  busy: boolean;
  submit: (ops: Operation[]) => void;
}) {
  const rows = sequenceIndex(p.timeline);
  if (rows.length < 2) return null;
  return (
    <div className="cha-seq-tabs" aria-label="Вкладки секвенций">
      {rows.map((r) => (
        <button
          type="button"
          key={r.id}
          disabled={busy}
          aria-pressed={r.active}
          onClick={() =>
            !r.active &&
            submit([{ op: "sequence", edit: { action: "open", id: r.id } }])
          }
        >
          {r.name}
        </button>
      ))}
    </div>
  );
}
export function SequencePanel({
  p,
  clip,
  frame,
  track,
  submit,
  busy,
}: {
  p: Project;
  busy: boolean;
  clip?: Clip;
  frame: number;
  track: string;
  submit: (ops: Operation[]) => void;
}) {
  const t = p.timeline,
    rows = sequenceIndex(t),
    active = sequenceId(t),
    parent = rows.find((r) => r.active)!.parents;
  const [name, setName] = useState(""),
    [target, setTarget] = useState(""),
    [chosen, setChosen] = useState<string[]>([]);
  const [src, setSrc] = useState(""),
    [takeName, setTakeName] = useState(""),
    [takeIn, setIn] = useState(0),
    [takeLen, setLen] = useState(1);
  const [speed, setSpeed] = useState(1),
    [sound, setSound] = useState<Retime["audio"]>("preservePitch"),
    [interp, setInterp] = useState<Retime["interpolation"]>("nearest");
  const [points, setPoints] = useState<Retime["points"]>([]);
  useEffect(() => {
    if (!clip) return;
    setPoints(
      clip.retime?.points ?? [
        { at: 0, source: clip.source },
        ...(clip.duration > 1
          ? [{ at: clip.duration - 1, source: clip.source + clip.duration - 1 }]
          : []),
      ],
    );
    setSound(clip.retime?.audio ?? "preservePitch");
    setInterp(clip.retime?.interpolation ?? "nearest");
    setLen(clip.duration);
  }, [clip?.id, clip?.retime, clip?.source, clip?.duration]);
  const nested = target || rows.find((r) => !r.active)?.id || "",
    label = name.trim() || "Секвенция " + (rows.length + 1),
    uid = () => crypto.randomUUID();
  const seq = (edit: Extract<Operation, { op: "sequence" }>["edit"]) =>
    submit([{ op: "sequence", edit }]);
  function save(values: Retime["points"]) {
    if (clip)
      submit([
        {
          op: "retime",
          clip: clip.id,
          map: {
            origin: clip.retime?.origin ?? clip.source,
            points: values,
            audio: sound,
            interpolation: interp,
          },
        },
      ]);
  }
  function uniform(value: number) {
    if (!clip) return;
    const span = clip.duration,
      first = sourceAt(clip, 0),
      last = sourceAt(clip, span - 1);
    if (!value) {
      const source = Math.round(
        sourceAt(clip, Math.max(0, Math.min(span - 1, frame - clip.start))),
      );
      save([
        { at: 0, source },
        ...(span > 1 ? [{ at: span - 1, source }] : []),
      ]);
      return;
    }
    const length = Math.max(
      1,
      Math.round((Math.abs(last - first) + 1) / Math.abs(value)),
    );
    save([
      {
        at: 0,
        source: value > 0 ? Math.min(first, last) : Math.max(first, last),
      },
      ...(length > 1
        ? [
            {
              at: length - 1,
              source: value > 0 ? Math.max(first, last) : Math.min(first, last),
            },
          ]
        : []),
    ]);
  }
  return (
    <fieldset disabled={busy} className="cha-seq-panel cha-finishing">
      <h4>Секвенции</h4>
      <input
        aria-label="Имя секвенции"
        placeholder={label}
        value={name}
        maxLength={160}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="seq-buttons">
        <button
          onClick={() => {
            const id = uid();
            submit([
              { op: "sequence", edit: { action: "create", id, name: label } },
              { op: "sequence", edit: { action: "open", id } },
            ]);
          }}
        >
          + Секвенция
        </button>
        <button
          onClick={() =>
            seq({ action: "create", id: uid(), name: label, copy: true })
          }
        >
          Дублировать
        </button>
        <button
          disabled={!name.trim()}
          onClick={() =>
            seq({ action: "rename", id: active, name: name.trim() })
          }
        >
          Переименовать
        </button>
      </div>
      {parent.map((v) => (
        <button key={v} onClick={() => seq({ action: "open", id: v })}>
          ↑ {rows.find((r) => r.id === v)?.name}
        </button>
      ))}
      {rows.length > 1 && (
        <div className="seq-buttons">
          <select
            aria-label="Вложенная секвенция"
            value={nested}
            onChange={(e) => setTarget(e.target.value)}
          >
            {rows
              .filter((r) => !r.active)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
          <button
            onClick={() =>
              seq({
                action: "nest",
                id: nested,
                start: frame,
                track,
                clip: uid(),
              })
            }
          >
            Вложить в курсор
          </button>
        </div>
      )}
      {clip?.sequence && (
        <button onClick={() => seq({ action: "open", id: clip.sequence! })}>
          Открыть содержимое
        </button>
      )}
      <details>
        <summary>Составной клип</summary>
        <div className="seq-clips">
          {t.clips.map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={chosen.includes(c.id)}
                onChange={(e) =>
                  setChosen(
                    e.target.checked
                      ? [...chosen, c.id]
                      : chosen.filter((v) => v !== c.id),
                  )
                }
              />
              {c.start} ·{" "}
              {p.media.find((m) => m.id === c.media)?.name ||
                c.text ||
                "Секвенция"}
            </label>
          ))}
        </div>
        <button
          disabled={!chosen.length}
          onClick={() => {
            seq({
              action: "compound",
              id: uid(),
              name: label,
              clips: chosen,
              clip: uid(),
            });
            setChosen([]);
          }}
        >
          Собрать выделенные
        </button>
      </details>
      {clip && (clip.media || clip.sequence) && (
        <>
          <h4>Скорость клипа</h4>
          <ScrubField
            label="Коэффициент"
            value={speed}
            step={0.05}
            min={-16}
            max={16}
            unit="×"
            onCommit={setSpeed}
            onPreview={() => {}}
          />
          <label>
            Движение
            <select
              aria-label="Интерполяция ретайма"
              value={interp}
              onChange={(e) => setInterp(e.target.value as typeof interp)}
            >
              <option value="nearest">Ближайший кадр</option>
              <option value="blend">Смешивание кадров</option>
            </select>
          </label>
          <label>
            Звук
            <select
              aria-label="Звук ретайма"
              value={sound}
              onChange={(e) => setSound(e.target.value as typeof sound)}
            >
              <option value="preservePitch">Сохранять тон</option>
              <option value="varispeed">Менять тон</option>
              <option value="mute">Тишина</option>
            </select>
          </label>
          <div className="seq-buttons">
            <button onClick={() => uniform(speed)}>Изменить скорость</button>
            <button onClick={() => uniform(-Math.abs(speed || 1))}>
              Реверс
            </button>
            <button onClick={() => uniform(0)}>Стоп-кадр</button>
            {clip.retime && (
              <button
                onClick={() =>
                  submit([{ op: "retime", clip: clip.id, map: null }])
                }
              >
                Снять ретайм
              </button>
            )}
          </div>
          <details>
            <summary>Карта скорости</summary>
            <small>Кадр клипа → кадр исходника</small>
            {points.map((v, i) => (
              <div className="seq-point" key={i}>
                {(["at", "source"] as const).map((k) => (
                  <ScrubField
                    key={k}
                    label={k === "at" ? "Клип" : "Исходник"}
                    min={0}
                    step={1}
                    value={v[k]}
                    onCommit={(n) =>
                      setPoints(
                        points.map((p, j) => (j === i ? { ...p, [k]: n } : p)),
                      )
                    }
                    onPreview={() => {}}
                  />
                ))}
                <button
                  aria-label="Удалить точку скорости"
                  onClick={() => setPoints(points.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              onClick={() => {
                const at = Math.max(0, frame - clip.start);
                if (!points.some((p) => p.at === at))
                  setPoints(
                    [
                      ...points,
                      { at, source: Math.round(sourceAt(clip, at)) },
                    ].sort((a, b) => a.at - b.at),
                  );
              }}
            >
              + Точка у курсора
            </button>
            <button disabled={!points.length} onClick={() => save(points)}>
              Применить карту
            </button>
          </details>
        </>
      )}
      {clip?.media && !clip.retime && (
        <details>
          <summary>Дубли</summary>
          {clip.takes?.map((v) => (
            <button
              key={v.id}
              aria-pressed={v.id === (clip.takeId ?? "original")}
              onClick={() =>
                submit([
                  {
                    op: "take",
                    clip: clip.id,
                    edit: { action: "select", id: v.id },
                  },
                ])
              }
            >
              {v.name} · {v.source}–{v.source + v.duration}
            </button>
          ))}
          <select
            aria-label="Исходник дубля"
            value={src}
            onChange={(e) => setSrc(e.target.value)}
          >
            <option value="">Выберите исходник</option>
            {p.media.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <input
            placeholder="Название дубля"
            aria-label="Название дубля"
            value={takeName}
            onChange={(e) => setTakeName(e.target.value)}
          />
          <ScrubField
            label="Начало дубля"
            value={takeIn}
            min={0}
            unit="кадр"
            onCommit={setIn}
            onPreview={() => {}}
          />
          <ScrubField
            label="Длина дубля"
            value={takeLen}
            min={1}
            unit="кадр"
            onCommit={setLen}
            onPreview={() => {}}
          />
          <button
            disabled={!src}
            onClick={() =>
              submit([
                {
                  op: "take",
                  clip: clip.id,
                  edit: {
                    action: "add",
                    take: {
                      id: uid(),
                      name: takeName.trim() || "Дубль",
                      media: src,
                      source: takeIn,
                      duration: takeLen,
                    },
                  },
                },
              ])
            }
          >
            Добавить дубль
          </button>
        </details>
      )}
    </fieldset>
  );
}
