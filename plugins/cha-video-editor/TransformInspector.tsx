import type { Clip, Operation, Timeline } from "./model";
import { atFrame, parameters, type AnimParam } from "./finishing";
import {
  geometryParameters,
  cropParameters,
  effectiveKeys,
  keyPatch,
  keyToggle,
} from "./geometry";
import { Fold } from "./EditorControls";
import { ScrubField, useInspectorGesture } from "./InspectorControl";

type RowProps = {
  clip: Clip;
  frame: number;
  onFrame: (n: number) => void;
  submit: (ops: Operation[]) => void;
};
export function ParameterRow({
  clip,
  frame,
  onFrame,
  submit,
  param,
  label,
  factor = 1,
  unit,
  step = 0.01,
  partner,
  limit,
}: RowProps & {
  param: AnimParam;
  label?: string;
  factor?: number;
  unit?: string;
  step?: number;
  partner?: AnimParam;
  limit?: number;
}) {
  const gesture = useInspectorGesture(),
    spec = parameters[param],
    inside = frame >= clip.start && frame < clip.start + clip.duration;
  const local = Math.max(0, Math.min(frame - clip.start, clip.duration - 1)),
    now = clip.source + local;
  const value = atFrame(clip, param, local),
    keys = effectiveKeys(clip, param);
  const liveKeys = keys.filter(
    (k) => k.frame >= clip.source && k.frame < clip.source + clip.duration,
  );
  const prev = liveKeys.filter((k) => k.frame < now).at(-1),
    next = liveKeys.find((k) => k.frame > now),
    active = keys.some((k) => k.frame === now);
  const op = (v: number): Operation[] => {
    const values: Partial<Record<AnimParam, number>> = { [param]: v / factor };
    if (partner)
      values[partner] = (atFrame(clip, partner, local) * (v / factor)) / value;
    return [
      { op: "change", id: clip.id, patch: keyPatch(clip, frame, values) },
    ];
  };
  return (
    <ScrubField
      label={label ?? spec.label}
      value={value * factor}
      min={spec.min * factor}
      max={limit ?? spec.max * factor}
      step={step}
      unit={unit ?? spec.unit}
      defaultValue={spec.neutral * factor}
      disabled={!!keys.length && !inside}
      onPreview={(v) => gesture.preview(v === null ? null : op(v))}
      onCommit={(v) => submit(op(v))}
      actions={
        <span className="cha-param-key">
          <button
            type="button"
            title="Предыдущий ключ"
            aria-label={"Предыдущий ключ · " + spec.label}
            disabled={!prev}
            onClick={() =>
              prev && onFrame(clip.start + prev.frame - clip.source)
            }
          >
            ‹
          </button>
          <button
            type="button"
            aria-label={"Ключ · " + spec.label}
            title={active ? "Удалить ключ" : "Добавить ключ"}
            aria-pressed={active}
            disabled={!inside}
            onClick={() =>
              submit([
                {
                  op: "change",
                  id: clip.id,
                  patch: keyToggle(clip, param, frame),
                },
              ])
            }
          >
            {active ? "◆" : "◇"}
          </button>
          <button
            type="button"
            title="Следующий ключ"
            aria-label={"Следующий ключ · " + spec.label}
            disabled={!next}
            onClick={() =>
              next && onFrame(clip.start + next.frame - clip.source)
            }
          >
            ›
          </button>
        </span>
      }
    />
  );
}
export function TransformInspector({
  timeline: t,
  ...props
}: RowProps & { timeline: Timeline }) {
  const { clip, frame, submit } = props,
    linked = clip.zoomLinked !== false;
  const change = (patch: Partial<Clip>) =>
    submit([{ op: "change", id: clip.id, patch }]);
  const reset = (names: readonly AnimParam[], extra: Partial<Clip> = {}) =>
    change({
      ...keyPatch(
        clip,
        frame,
        Object.fromEntries(names.map((k) => [k, parameters[k].neutral])),
      ),
      ...extra,
    });
  return (
    <>
      <Fold
        label="Трансформация"
        onReset={() =>
          reset(geometryParameters, {
            flipX: false,
            flipY: false,
            zoomLinked: true,
          })
        }
      >
        {(["translateX", "translateY"] as const).map((p, i) => (
          <ParameterRow
            key={p}
            {...props}
            param={p}
            factor={i ? t.height : t.width}
            step={1}
            unit="px"
          />
        ))}
        <div className="cha-inspector-switches">
          <button
            type="button"
            aria-pressed={linked}
            title="Сохранять соотношение масштабов X и Y"
            onClick={() => change({ zoomLinked: !linked })}
          >
            Связь X / Y
          </button>
        </div>
        {(["zoomX", "zoomY"] as const).map((p, i) => (
          <ParameterRow
            key={p}
            {...props}
            param={p}
            partner={linked ? (i ? "zoomX" : "zoomY") : undefined}
          />
        ))}
        <ParameterRow {...props} param="rotation" step={0.1} />
        {(["anchorX", "anchorY"] as const).map((p, i) => (
          <ParameterRow
            key={p}
            {...props}
            param={p}
            factor={i ? t.height : t.width}
            step={1}
            unit="px"
          />
        ))}
        <div className="cha-inspector-switches">
          <span>Отражение</span>
          {(["flipX", "flipY"] as const).map((p, i) => (
            <button
              key={p}
              type="button"
              aria-pressed={!!clip[p]}
              onClick={() => change({ [p]: !clip[p] })}
            >
              {i ? "По вертикали" : "По горизонтали"}
            </button>
          ))}
        </div>
      </Fold>
      <Fold label="Обрезка" open={false} onReset={() => reset(cropParameters)}>
        {cropParameters.map((p) => (
          <ParameterRow
            key={p}
            {...props}
            param={p}
            factor={p === "cropLeft" || p === "cropRight" ? t.width : t.height}
            step={1}
            unit="px"
          />
        ))}
      </Fold>
      <Fold label="Композиция" onReset={() => reset(["opacity"])}>
        <ParameterRow
          {...props}
          param="opacity"
          factor={100}
          step={1}
          unit="%"
        />
      </Fold>
    </>
  );
}
