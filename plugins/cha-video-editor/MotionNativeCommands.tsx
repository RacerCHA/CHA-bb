import { useState, useEffect } from "react";
import { post } from "./client";
import { sequenceId } from "./sequences";
import type { Project, Clip } from "./model";
type Schema = {
  type?: string | string[];
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  minimum?: number;
  oneOf?: Schema[];
  minItems?: number;
};
const titles: Record<string, string> = {
  moveClip: "Переместить клип",
  setBeatGrid: "Заменить сетку долей",
  gradeMedia: "Грейд HTML-материала",
  moveClips: "Переместить группу клипов",
  trimClips: "Обрезать с привязкой",
  splitClips: "Разделить несколько клипов",
  deleteClips: "Удалить со сдвигом",
  linkClips: "Связать",
  unlinkClips: "Разъединить",
  setClipState: "Блокировка / видимость / звук",
  setClipSpeed: "Скорость с ripple",
  detachAudio: "Отделить звук",
  mergeAudio: "Объединить звук с видео",
  moveIntoSync: "Синхронизировать перемещением",
  slipIntoSync: "Синхронизировать скольжением",
  closeTrackGaps: "Закрыть промежутки",
  setCanvasBox: "Размеры и положение",
  moveCanvasElement: "Сдвиг пути / точки",
  editElements: "Изменить свойства группы",
  setAnimatedValues: "Анимируемое свойство",
  editAnimation: "Изменить GSAP-анимацию",
  deleteCanvasElements: "Удалить элементы холста",
  duplicateElement: "Дублировать слой",
  groupElements: "Сгруппировать",
  ungroupElements: "Разгруппировать",
  setBlockParameter: "Параметр компонента",
  replaceAsset: "Заменить ассет",
  placeAsset: "Разместить ассет",
  insertComposition: "Вложить сцену",
  pasteClips: "Вставить клипы",
  pasteElement: "Вставить HTML-элемент",
};
function sample(
  s: Schema,
  k: string,
  id: string,
  file: string,
  time: number,
): unknown {
  if (s.oneOf) return sample(s.oneOf[0], k, id, file, time);
  if (s.enum) return s.enum[0];
  if (k === "compositionPath") return file;
  if (k === "hfId" || k === "videoId" || k === "audioId") return id;
  if (k === "target") return { hfId: id };
  if (k === "hfIds") return [id];
  if (k === "targets") return [{ hfId: id }];
  if (k === "rate") return 1;
  if (k === "start" || k === "at" || k === "time") return time;
  if (k === "duration") return 1;
  if (k === "newId" || k === "groupId") return id + "-2";
  if (s.type === "array")
    return s.items ? [sample(s.items, "", id, file, time)] : [];
  if (s.type === "object" || s.properties)
    return Object.fromEntries(
      (s.required ?? [])
        .filter((k) => s.properties?.[k])
        .map((k) => [k, sample(s.properties![k], k, id, file, time)]),
    );
  if (s.type === "number" || s.type === "integer") return s.minimum ?? 0;
  if (s.type === "boolean") return true;
  return "";
}
export function MotionNativeCommands({
  project,
  clip,
  file,
  layer,
  time,
}: {
  project: Project;
  clip: Clip;
  file: string;
  layer: string;
  time: number;
}) {
  const [open, setOpen] = useState(false),
    [kind, choose] = useState("setClipState"),
    [schema, setSchema] = useState<Schema>(),
    [data, setData] = useState<Record<string, unknown>>({}),
    [msg, setMsg] = useState("");
  const req = (request: unknown) =>
    post<any>("/motion-source", { id: project.id, request });
  useEffect(() => {
    let live = true;
    if (!open) return;
    void req({ action: "editCoreDefinition", kind }).then(
      (v) => {
        if (live) {
          setSchema(v.definition);
          setData(
            sample(v.definition, "", layer, file, time) as Record<
              string,
              unknown
            >,
          );
          setMsg("");
        }
      },
      (e) => live && setMsg(e.message),
    );
    return () => {
      live = false;
    };
  }, [open, kind, file, layer]);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Монтажные команды OpenMotion</summary>
      {open && (
        <>
          <label>
            Команда
            <select value={kind} onChange={(e) => choose(e.target.value)}>
              {Object.entries(titles).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {schema &&
            Object.entries(schema.properties ?? {})
              .filter(([k]) => !["kind", "compositionPath"].includes(k))
              .map(([k, s]) => (
                <NativeField
                  key={kind + k + layer}
                  name={k}
                  schema={s}
                  value={data[k]}
                  set={(v) => setData((o) => ({ ...o, [k]: v }))}
                />
              ))}
          <button
            onClick={async () => {
              try {
                const v = await req({
                  action: "editCore",
                  revision: project.revision,
                  sequence: sequenceId(project.timeline),
                  clip: clip.id,
                  baseVersion: clip.motion!.version,
                  commands: [
                    kind === "setBeatGrid"
                      ? { ...data, kind }
                      : { ...data, kind, compositionPath: file },
                  ],
                });
                setMsg("Сохранено · ревизия " + v.revision);
              } catch (e) {
                setMsg(String(e instanceof Error ? e.message : e));
              }
            }}
          >
            Выполнить команду
          </button>
          {msg && <output>{msg}</output>}
        </>
      )}
    </details>
  );
}
function NativeField({
  name,
  schema: s,
  value,
  set,
}: {
  name: string;
  schema: Schema;
  value: unknown;
  set: (v: unknown) => void;
}) {
  const complex = s.type === "array" || s.type === "object" || !!s.oneOf,
    [raw, write] = useState(value === undefined ? "" : JSON.stringify(value)),
    [invalid, bad] = useState(false);
  if (complex)
    return (
      <label>
        {name}
        <input
          aria-invalid={invalid}
          value={raw}
          onChange={(e) => {
            const text = e.target.value;
            write(text);
            try {
              set(text ? JSON.parse(text) : undefined);
              bad(false);
            } catch {
              bad(true);
            }
          }}
        />
      </label>
    );
  if (s.enum)
    return (
      <label>
        {name}
        <select
          value={String(value ?? "")}
          onChange={(e) => set(e.target.value || undefined)}
        >
          <option value="">—</option>
          {s.enum.map((v) => (
            <option key={String(v)}>{String(v)}</option>
          ))}
        </select>
      </label>
    );
  if (s.type === "boolean")
    return (
      <label>
        {name}
        <input
          type="checkbox"
          checked={value === true}
          onChange={(e) => set(e.target.checked)}
        />
      </label>
    );
  const scalar = s.type === "number" || s.type === "integer";
  return (
    <label>
      {name}
      <input
        type={scalar ? "number" : "text"}
        value={String(value ?? "")}
        onChange={(e) =>
          set(
            e.target.value === ""
              ? undefined
              : scalar
                ? Number(e.target.value)
                : e.target.value,
          )
        }
      />
    </label>
  );
}
