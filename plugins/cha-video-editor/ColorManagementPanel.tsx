import {
  colorDefaults,
  namedInputs,
  namedOutputs,
  type Input,
  type OutputSpace,
  type ColorManagement,
} from "./managed-color";
import { ScrubField } from "./InspectorControl";
import type { Operation, Project } from "./model";
export function DeliveryColor({
  value,
  set,
}: {
  value: string;
  set: (s: string) => void;
}) {
  return (
    <label className="cha-field">
      <span>Цвет мастера</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="sequence">Из секвенции</option>
        {Object.entries(namedOutputs).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
export function ColorManagementPanel({
  project,
  media,
  submit,
}: {
  project: Project;
  media?: string | null;
  submit: (ops: Operation[]) => void;
}) {
  const cm = project.timeline.colorManagement ?? colorDefaults(),
    m = project.media.find((m) => m.id === media);
  const input = cm.inputs[media ?? ""] ?? { space: "auto", levels: "auto" };
  function settings(patch: Partial<Omit<ColorManagement, "inputs">>) {
    submit([{ op: "colorManagement", edit: { action: "settings", patch } }]);
  }
  const set = (part: Partial<Input>) =>
    media &&
    submit([
      {
        op: "colorManagement",
        edit: { action: "input", media, input: { ...input, ...part } },
      },
    ]);
  return (
    <details className="cha-mix-block" style={{ padding: "8px 10px" }}>
      <summary>Управление цветом</summary>
      <label>
        <input
          type="checkbox"
          checked={cm.enabled}
          onChange={(e) => settings({ enabled: e.target.checked })}
        />{" "}
        Рабочее пространство BT.2020 / PQ
      </label>
      {cm.enabled && (
        <>
          {m && (
            <>
              <label className="cha-field">
                <span>Вход · {m.name}</span>
                <select
                  aria-label="Цветовое пространство исходника"
                  value={input.space}
                  onChange={(e) =>
                    set({ space: e.target.value as Input["space"] })
                  }
                >
                  {Object.entries(namedInputs).map(([id, name]) => (
                    <option value={id} key={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="cha-field">
                <span>Уровни исходника</span>
                <select
                  value={input.levels}
                  onChange={(e) =>
                    set({ levels: e.target.value as Input["levels"] })
                  }
                >
                  <option value="auto">Авто</option>
                  <option value="full">Full · 0–1023</option>
                  <option value="video">Video · 64–940</option>
                </select>
              </label>
            </>
          )}
          <label className="cha-field">
            <span>Выход секвенции</span>
            <select
              value={cm.output}
              onChange={(e) =>
                settings({ output: e.target.value as OutputSpace })
              }
            >
              {Object.entries(namedOutputs).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="cha-field">
            <span>Блики SDR</span>
            <select
              value={cm.toneMap}
              onChange={(e) =>
                settings({
                  toneMap: e.target.value as ColorManagement["toneMap"],
                })
              }
            >
              <option value="shoulder">Мягкое сжатие от 75 нит</option>
              <option value="clip">Отсечь при 100 нит</option>
            </select>
          </label>
          <details>
            <summary>HDR10 · паспорт мастера</summary>
            <small>
              Дисплей BT.2020 D65. MaxCLL и MaxFALL вводятся по данным готовой
              программы.
            </small>
            <ScrubField
              label="Пик дисплея"
              value={cm.hdr.maxNits}
              min={100}
              max={10000}
              unit="нит"
              onCommit={(maxNits) => settings({ hdr: { ...cm.hdr, maxNits } })}
            />
            <ScrubField
              label="Чёрный дисплея"
              value={cm.hdr.minNits}
              min={0}
              max={1}
              step={0.0001}
              unit="нит"
              onCommit={(minNits) => settings({ hdr: { ...cm.hdr, minNits } })}
            />
            <label>
              <input
                type="checkbox"
                checked={cm.hdr.maxCLL != null}
                onChange={(e) =>
                  settings({
                    hdr: {
                      ...cm.hdr,
                      maxCLL: e.target.checked ? cm.hdr.maxNits : null,
                      maxFALL: e.target.checked
                        ? Math.round(cm.hdr.maxNits * 0.4)
                        : null,
                    },
                  })
                }
              />{" "}
              Записать заданные MaxCLL / MaxFALL
            </label>
            {cm.hdr.maxCLL != null && (
              <>
                <ScrubField
                  label="MaxCLL"
                  value={cm.hdr.maxCLL}
                  min={cm.hdr.maxFALL ?? 1}
                  max={65535}
                  unit="нит"
                  onCommit={(maxCLL) =>
                    settings({ hdr: { ...cm.hdr, maxCLL } })
                  }
                />
                <ScrubField
                  label="MaxFALL"
                  value={cm.hdr.maxFALL ?? 1}
                  min={1}
                  max={cm.hdr.maxCLL}
                  unit="нит"
                  onCommit={(maxFALL) =>
                    settings({ hdr: { ...cm.hdr, maxFALL } })
                  }
                />
              </>
            )}
          </details>
        </>
      )}
    </details>
  );
}
