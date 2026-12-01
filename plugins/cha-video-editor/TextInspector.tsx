import { useEffect, useRef, useState } from "react";
import type { Clip, Operation, Project } from "./model";
import { captionKeys, fonts, textStyle } from "./typography";
import type { AnimParam, Curves } from "./finishing";
import { ParameterRow, TransformInspector } from "./TransformInspector";
import { useInspectorGesture } from "./InspectorControl";
import { titleDefaults, type TitleParameter } from "./title-style";
import { Action, Fold, NumberField } from "./EditorControls";

type Props = {
  project: Project;
  clip: Clip;
  frame: number;
  submit: (ops: Operation[]) => void;
  onFrame: (frame: number) => void;
};
function ColorEntry({
  label,
  value,
  clipId,
  field,
  submit,
}: {
  label: string;
  value: string;
  clipId: string;
  field: "color" | "outlineColor" | "shadowColor" | "panelColor";
  submit: Props["submit"];
}) {
  const gesture = useInspectorGesture(),
    picker = useRef<HTMLInputElement>(null),
    initial = useRef<string | null>(null);
  const latest = useRef(value),
    callbacks = useRef({ gesture, submit });
  callbacks.current = { gesture, submit };
  const ops = (color: string): Operation[] => [
    { op: "change", id: clipId, patch: { [field]: color } },
  ];
  useEffect(() => {
    const el = picker.current!;
    function finish() {
      if (initial.current === null) return;
      const old = initial.current;
      initial.current = null;
      if (latest.current !== old) callbacks.current.submit(ops(latest.current));
      else callbacks.current.gesture.preview(null);
    }
    el.addEventListener("change", finish);
    el.addEventListener("blur", finish);
    return () => {
      el.removeEventListener("change", finish);
      el.removeEventListener("blur", finish);
      if (initial.current !== null) callbacks.current.gesture.preview(null);
    };
  }, [clipId, field]);
  return (
    <label className="cha-field">
      <span>{label}</span>
      <input
        ref={picker}
        aria-label={label}
        type="color"
        value={value}
        onPointerDown={() => {
          initial.current = value;
          latest.current = value;
        }}
        onInput={(e) => {
          initial.current ??= value;
          latest.current = e.currentTarget.value;
          gesture.preview(ops(latest.current));
        }}
      />
    </label>
  );
}
function TextEntry({ clip, submit }: Pick<Props, "clip" | "submit">) {
  const gesture = useInspectorGesture();
  const [draft, setDraft] = useState(clip.text);
  const initial = useRef<string | null>(null);
  useEffect(() => {
    if (initial.current === null) setDraft(clip.text);
  }, [clip.text]);
  const ops = (text: string): Operation[] => [
    { op: "change", id: clip.id, patch: { text } },
  ];
  return (
    <textarea
      aria-label="Текст титра"
      rows={3}
      maxLength={800}
      value={draft}
      onFocus={() => {
        initial.current = clip.text;
      }}
      onChange={(e) => {
        const value = e.target.value;
        setDraft(value);
        if (value.trim()) gesture.preview(ops(value));
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(initial.current ?? clip.text);
          initial.current = null;
          gesture.preview(null);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        const start = initial.current;
        initial.current = null;
        if (start !== null && draft.trim() && draft !== start)
          submit(ops(draft));
        else {
          gesture.preview(null);
          setDraft(start ?? clip.text);
        }
      }}
    />
  );
}
export function TextInspector({
  project,
  clip,
  frame,
  submit,
  onFrame,
}: Props) {
  const [name, setName] = useState("");
  const [character, setCharacter] = useState(1);
  const [cut, setCut] = useState(frame);
  const [preset, setPreset] = useState("");
  const { timeline } = project;
  const style = { ...titleDefaults, ...textStyle(clip) };
  const advanced = style.titleMode === "textPlus";
  const track = timeline.tracks.find((t) => t.id === clip.track);
  const shared = track?.captionStyle;
  const overrides = captionKeys(clip, shared);
  const rowProps = { clip, frame, onFrame, submit };
  const next = timeline.clips
    .filter((c) => c.track === clip.track && c.start > clip.start)
    .sort((a, b) => a.start - b.start)[0];
  useEffect(() => {
    const middle = Math.floor(clip.text.length / 2);
    const space = clip.text.indexOf(" ", middle);
    setCharacter(
      Math.max(
        1,
        Array.from(clip.text.slice(0, space < 0 ? middle : space)).length,
      ),
    );
  }, [clip.id, clip.text]);
  useEffect(() => {
    setCut(
      frame > clip.start && frame < clip.start + clip.duration
        ? frame
        : clip.start + Math.floor(clip.duration / 2),
    );
  }, [frame, clip.id, clip.start, clip.duration]);
  const patch = (v: Partial<Clip>) =>
    submit([{ op: "change", id: clip.id, patch: v }]);
  const parts = Array.from(clip.text);
  const defaults = {
    ...titleDefaults,
    font: "Arial",
    align: "center",
    size: 7,
    panX: 0,
    panY: 0,
    color: "#ffffff",
  } as const;
  function reset(keys: readonly (keyof typeof defaults)[]) {
    const values = Object.fromEntries(keys.map((k) => [k, defaults[k]])),
      curves: Curves = { ...clip.curves };
    keys.forEach((k) => delete curves[k as AnimParam]);
    patch({ ...values, ...(clip.curves ? { curves } : {}) });
  }
  const number = (
    param: TitleParameter | "panX" | "panY",
    label?: string,
    factor = 1,
    unit?: string,
    step = 0.01,
  ) => (
    <ParameterRow
      {...rowProps}
      param={param}
      label={label}
      factor={factor}
      unit={unit}
      step={step}
    />
  );
  const percent = (param: TitleParameter, label?: string) =>
    number(param, label, 100, "%", 1);
  const color = (
    label: string,
    key: "color" | "outlineColor" | "shadowColor" | "panelColor",
  ) => (
    <ColorEntry
      label={label}
      value={style[key]}
      field={key}
      clipId={clip.id}
      submit={submit}
    />
  );
  const select = (
    label: string,
    key: "font" | "face" | "align" | "verticalAlign" | "layoutMode",
    options: readonly (readonly [string, string])[],
  ) => (
    <label className="cha-field">
      <span>{label}</span>
      <select
        aria-label={label}
        value={style[key]}
        onChange={(e) => patch({ [key]: e.target.value })}
      >
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const switchLayer = (
    label: string,
    key: "fillEnabled" | "outlineEnabled" | "shadowEnabled" | "panelEnabled",
  ) => (
    <label className="cha-field cha-title-switch">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={style[key]}
        onChange={(e) => patch({ [key]: e.target.checked })}
      />
    </label>
  );
  const align = () =>
    select("Выравнивание строк", "align", [
      ["left", "По левому краю"],
      ["center", "По центру"],
      ["right", "По правому краю"],
    ]);
  return (
    <>
      <div className="cha-inspector-switches" aria-label="Редактор титра">
        <button
          type="button"
          aria-pressed={!advanced}
          onClick={() => patch({ titleMode: "text" })}
        >
          Text
        </button>
        <button
          type="button"
          aria-pressed={advanced}
          onClick={() => patch({ titleMode: "textPlus" })}
        >
          Text+
        </button>
      </div>
      <Fold
        label="Текст"
        onReset={() =>
          reset(
            advanced
              ? ["font", "face", "size", "color", "tracking", "leading"]
              : ["font", "face", "size", "color", "align"],
          )
        }
      >
        <TextEntry clip={clip} submit={submit} />
        {select(
          "Гарнитура",
          "font",
          fonts.map((f) => [f, f]),
        )}
        {select("Начертание", "face", [
          ["normal", "Обычное"],
          ["bold", "Полужирное"],
          ["italic", "Курсив"],
          ["boldItalic", "Полужирный курсив"],
        ])}
        {number("size", "Кегль", 1, "% высоты", 0.1)}
        {color("Цвет текста", "color")}
        {advanced ? (
          <>
            {number("tracking")}
            {number("leading")}
          </>
        ) : (
          align()
        )}
        {advanced && (
          <Fold
            label="Write On"
            open={false}
            onReset={() => reset(["writeStart", "writeEnd"])}
          >
            {percent("writeStart", "Первый символ")}
            {percent("writeEnd", "Последний символ")}
            <Action
              label="Появление по символам"
              disabled={clip.duration < 2}
              onClick={() => {
                const first = clip.source,
                  last = first + clip.duration - 1;
                const keys = (clip.curves?.writeEnd ?? []).filter(
                  (k) => k.frame < first || k.frame > last,
                );
                patch({
                  writeStart: 0,
                  curves: {
                    ...clip.curves,
                    writeEnd: [
                      ...keys,
                      { frame: first, value: 0, mode: "linear" as const },
                      { frame: last, value: 1, mode: "linear" as const },
                    ].sort((a, b) => a.frame - b.frame),
                  },
                });
              }}
            >
              Появление по символам
            </Action>
          </Fold>
        )}
      </Fold>
      {advanced && (
        <>
          <Fold
            label="Макет"
            onReset={() =>
              reset([
                "layoutMode",
                "boxWidth",
                "boxHeight",
                "align",
                "verticalAlign",
                "panX",
                "panY",
              ])
            }
          >
            {select("Тип текста", "layoutMode", [
              ["point", "Точечный"],
              ["box", "В рамке"],
            ])}
            {style.layoutMode === "box" && (
              <>
                {percent("boxWidth")}
                {percent("boxHeight")}
              </>
            )}
            {align()}
            {style.layoutMode === "box" &&
              select("По вертикали в рамке", "verticalAlign", [
                ["top", "Сверху"],
                ["middle", "По центру"],
                ["bottom", "Снизу"],
              ])}
            {number("panX", "Положение блока X", 100, "%", 1)}
            {number("panY", "Положение блока Y", 100, "%", 1)}
          </Fold>
          <TransformInspector timeline={timeline} {...rowProps} />
          <Fold
            label="Оформление"
            onReset={() =>
              reset([
                "color",
                "fillEnabled",
                "fillOpacity",
                "outlineEnabled",
                "outlineColor",
                "outlineWidth",
                "outlineOpacity",
                "shadowEnabled",
                "shadowColor",
                "shadowX",
                "shadowY",
                "shadowBlur",
                "shadowOpacity",
                "panelEnabled",
                "panelColor",
                "panelPadding",
                "panelRadius",
                "panelOpacity",
              ])
            }
          >
            {switchLayer("Заливка", "fillEnabled")}
            {style.fillEnabled &&
              percent("fillOpacity", "Непрозрачность заливки")}
            {switchLayer("Обводка", "outlineEnabled")}
            {style.outlineEnabled && (
              <>
                {color("Цвет обводки", "outlineColor")}
                {number("outlineWidth")}
                {percent("outlineOpacity")}
              </>
            )}
            {switchLayer("Тень", "shadowEnabled")}
            {style.shadowEnabled && (
              <>
                {color("Цвет тени", "shadowColor")}
                {number("shadowX")}
                {number("shadowY")}
                {number("shadowBlur")}
                {percent("shadowOpacity")}
              </>
            )}
            {switchLayer("Подложка", "panelEnabled")}
            {style.panelEnabled && (
              <>
                {color("Цвет подложки", "panelColor")}
                {number("panelPadding")}
                {number("panelRadius")}
                {percent("panelOpacity")}
              </>
            )}
          </Fold>
        </>
      )}
      {!advanced && (
        <Fold label="Положение и масштаб" open={false}>
          <TransformInspector timeline={timeline} {...rowProps} />
        </Fold>
      )}
      <Fold label="Стили текста" open={false}>
        <label className="cha-field">
          <span>Название стиля</span>
          <input
            value={name}
            maxLength={160}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <Action
          label="Сохранить оформление"
          disabled={!name.trim()}
          onClick={() =>
            submit([
              {
                op: "saveTextStyle",
                id:
                  timeline.textStyles?.find((p) => p.name === name.trim())
                    ?.id ?? crypto.randomUUID(),
                name: name.trim(),
                clip: clip.id,
              },
            ])
          }
        >
          Сохранить оформление
        </Action>
        {!!timeline.textStyles?.length && (
          <>
            <label className="cha-field">
              <span>Стили проекта</span>
              <select
                value={preset}
                onChange={(e) => setPreset(e.target.value)}
              >
                <option value="">Выберите стиль</option>
                {timeline.textStyles.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <Action
              label="Применить стиль"
              disabled={!preset}
              onClick={() =>
                submit([{ op: "applyTextStyle", id: preset, clip: clip.id }])
              }
            >
              Применить к клипу
            </Action>
          </>
        )}
        <Action
          label="Применить оформление ко всей дорожке"
          onClick={() =>
            submit([{ op: "captionStyle", track: clip.track, style }])
          }
        >
          Для всей дорожки
        </Action>
        {shared && (
          <>
            <small>
              {overrides.length
                ? "У реплики есть локальное оформление"
                : "Реплика использует стиль дорожки"}
            </small>
            <Action
              label="Вернуть стиль дорожки"
              disabled={!overrides.length}
              onClick={() => submit([{ op: "captionInherit", id: clip.id }])}
            >
              Вернуть стиль дорожки
            </Action>
          </>
        )}
      </Fold>
      <Fold label="Реплики субтитров" open={false}>
        <NumberField
          label="Кадр разделения"
          value={cut}
          min={clip.start + 1}
          max={Math.max(clip.start + 1, clip.start + clip.duration - 1)}
          draftOnly
            onCommit={setCut}
        />
        <label className="cha-field">
          <span>Граница текста</span>
          <input
            aria-label="Граница текста"
            type="range"
            min={1}
            max={Math.max(1, parts.length - 1)}
            value={character}
            onChange={(e) => setCharacter(+e.target.value)}
          />
        </label>
        <div className="cha-cue-split">
          <span>{parts.slice(0, character).join("")}</span>
          <span>{parts.slice(character).join("")}</span>
        </div>
        <Action
          label="Разделить реплику"
          disabled={
            clip.duration < 2 ||
            !parts.slice(0, character).join("").trim() ||
            !parts.slice(character).join("").trim()
          }
          onClick={() =>
            submit([
              {
                op: "captionSplit",
                id: clip.id,
                rightId: crypto.randomUUID(),
                frame: cut,
                character,
              },
            ])
          }
        >
          Разделить реплику
        </Action>
        <Action
          label="Объединить со следующей репликой"
          disabled={!next}
          onClick={() =>
            next && submit([{ op: "captionMerge", id: clip.id, next: next.id }])
          }
        >
          Объединить со следующей
        </Action>
      </Fold>
    </>
  );
}
