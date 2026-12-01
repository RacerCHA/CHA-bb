import {ColorManagementPanel} from "./ColorManagementPanel";
import {LookLibrary} from "./LookLibrary";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  blendModes,
  emptyGraph,
  inputNode,
  nodeOrder,
  type Correction,
  type RGB,
} from "./grade-graph";
import { editGrade, type GradeOperation } from "./grade-ops";
import { setGradeView, readGradeView, watchGradeView } from "./grade-preview";
import { contentRect, inverse, matrixAt, transformPoint } from "./geometry";
import { evaluateClip, clipLookup } from "./finishing";
import { ScrubField, useInspectorGesture } from "./InspectorControl";
import { sampleSignalPoint } from "./signal-capture";
import { GradeCurves } from "./GradeCurves";
import { GradeDiagram } from "./GradeDiagram";
import { Primaries, Secondary } from "./GradeTools";
import type { Project, Clip, Operation } from "./model";
import "./grade.css";
const uid = () => crypto.randomUUID();
export function GradeInspector({
  project,
  clip,
  frame,
  locked,
  submit,
}: {
  project: Project;
  clip: Clip;
  frame: number;
  locked?: boolean;
  submit: (ops: Operation[]) => void;
}) {
  const g = clip.gradeGraph ?? emptyGraph(),
    gesture = useInspectorGesture(),
    view = useSyncExternalStore(watchGradeView, () => readGradeView(clip.id));
  const [mode, layout] = useState<"nodes" | "layers">("nodes"),
    [tab, area] = useState<"primary" | "curve" | "secondary">("primary"),
    [expanded, expand] = useState(false),
    [error, issue] = useState("");
  const [picking, choose] = useState(false),
    handler = useRef<((rgb: RGB) => void) | null>(null);
  const selected =
      g.nodes.find((n) => n.id === view.selected)?.id ??
      (view.selected === inputNode ? inputNode : g.output),
    node = g.nodes.find((n) => n.id === selected);
  const select = (id: string) => setGradeView(clip.id, { selected: id });
  const [rename, name] = useState(node?.name ?? "");
  useEffect(() => {
    name(node?.name ?? "");
  }, [node?.id, node?.name]);
  useEffect(() => {
    gesture.focusEffect(node?.id ?? null);
    return () => gesture.focusEffect(null);
  }, [gesture.focusEffect, node?.id]);
  useEffect(
    () => () => {
      setGradeView(clip.id, { mode: "after", windowEdit: false });
    },
    [clip.id],
  );
  useEffect(() => {
    if (!picking) return;
    const monitor = document.querySelector<HTMLElement>(".cha-monitor-picture");
    if (!monitor) {
      choose(false);
      return;
    }
    monitor.classList.add("cha-grade-picking");
    const done = () => {
      choose(false);
      handler.current = null;
    };
    const click = (e: PointerEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const bounds = monitor.getBoundingClientRect(),
        { width, height } = project.timeline,
        pose = evaluateClip(clip, frame - clip.start);
      const media = project.media.find((m) => m.id === clip.media),
        rect = contentRect(pose, width, height, media);
      const pt = transformPoint(inverse(matrixAt(pose, width, height)), {
        x: ((e.clientX - bounds.left) * width) / bounds.width,
        y: ((e.clientY - bounds.top) * height) / bounds.height,
      });
      const x = (pt.x - rect.x) / rect.width,
        y = (pt.y - rect.y) / rect.height;
      // A qualifier samples the input signal of the selected node. Invert the
      // clip geometry to pick the same source pixel under the Viewer pointer.
      const pixel =
        x >= 0 && x <= 1 && y >= 0 && y <= 1
          ? sampleSignalPoint(x, y, {
              stage: "node",
              project,
              clipId: clip.id,
              nodeId: node?.inputs[0] ?? inputNode,
            })
          : null;
      if (pixel)
        handler.current?.([pixel.r / 255, pixel.g / 255, pixel.b / 255]);
      else issue("В выбранной точке нет изображения клипа");
      done();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        done();
      }
    };
    monitor.addEventListener("pointerdown", click, true);
    window.addEventListener("keydown", key, true);
    return () => {
      monitor.classList.remove("cha-grade-picking");
      monitor.removeEventListener("pointerdown", click, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [picking, clip, frame, project, node]);
  function edit(e: GradeOperation["edit"], preview = false) {
    if (locked) return;
    try {
      editGrade(clip, e);
      issue("");
      const ops: Operation[] = [{ op: "grade", clip: clip.id, edit: e }];
      if (preview) gesture.preview(ops);
      else submit(ops);
    } catch (e) {
      issue((e as Error).message);
      gesture.preview(null);
    }
  }
  function change(patch: Correction, preview = false) {
    if (node)
      edit(
        { action: "set", id: node.id, patch: { correction: patch } },
        preview,
      );
  }
  const matte = view.mode === "matte";
  const pick = (fn: (rgb: RGB) => void) => {
    handler.current = fn;
    choose(true);
  };
  const tools = node
    ? {
        node,
        change,
        pick,
        luts: project.timeline.luts ?? [],
        cancel: () => gesture.preview(null),
        matte,
        windowEdit: !!view.windowEdit,
        toggleWindow: () =>
          setGradeView(clip.id, { selected: node.id, windowEdit: !view.windowEdit }),
        setMatte: () =>
          setGradeView(clip.id, { mode: matte ? "after" : "matte" }),
      }
    : null;
  const order = nodeOrder(g),
    display = [
      ...order,
      ...g.nodes.filter((n) => !order.some((o) => o.id === n.id)),
    ];
  const legacy = clipLookup(project.timeline, clip),
    compare = view.mode ?? "after";
  return (
    <section
      className={"cha-grade-editor" + (expanded ? " grade-expanded" : "")}
      aria-label="Неразрушающий грейд"
    >
      <ColorManagementPanel project={project} media={clip.media} submit={submit}/>
      <div className="grade-toolbar">
        <div className="grade-segments">
          {(["nodes", "layers"] as const).map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => layout(m)}>
              {m === "nodes" ? "Узлы" : "Слои"}
            </button>
          ))}
        </div>
        <button
          aria-label={expanded ? "Свернуть грейд" : "Развернуть грейд"}
          title={expanded ? "Свернуть" : "Развернуть"}
          onClick={() => expand(!expanded)}
        >
          {expanded ? "↙" : "↗"}
        </button>
      </div>
      <LookLibrary p={project} clip={clip} frame={frame} nodeId={node?.id} submit={submit}/>
      <div className="grade-toolrow">
        <button
          disabled={locked}
          onClick={() => {
            const id = uid();
            edit({
              action: "add",
              id,
              after: selected,
              kind: "serial",
              name: "Коррекция " + (g.nodes.length + 1),
            });
            select(id);
          }}
        >
          + Узел
        </button>
        {(["parallel", "layer"] as const).map((kind) => (
          <button
            key={kind}
            disabled={!node || locked}
            onClick={() => {
              const id = uid();
              edit({
                action: "branch",
                id,
                after: selected,
                mixer: uid(),
                kind,
                name: kind === "parallel" ? "Ветвь" : "Слой",
              });
              select(id);
            }}
          >
            {kind === "parallel" ? "+ Параллель" : "+ Слой"}
          </button>
        ))}
      </div>
      {mode === "nodes" ? (
        <GradeDiagram
          graph={g}
          selected={selected}
          select={select}
          edit={edit}
          locked={locked}
        />
      ) : (
        <ol className="grade-list">
          <li>
            <button
              aria-pressed={selected === inputNode}
              onClick={() => select(inputNode)}
            >
              Вход · sRGB
            </button>
          </li>
          {display.map((n) => (
            <li key={n.id}>
              <button
                aria-pressed={selected === n.id}
                onClick={() => select(n.id)}
              >
                <span>
                  {n.kind === "serial"
                    ? "●"
                    : n.kind === "parallel"
                      ? "∥"
                      : "▤"}
                </span>
                {n.name}
                <small>
                  {n.bypass
                    ? "Bypass"
                    : Math.round((n.strength ?? 1) * 100) + "%"}
                </small>
              </button>
            </li>
          ))}
          <li>
            Выход · {g.nodes.find((n) => n.id === g.output)?.name ?? "Вход"}
          </li>
        </ol>
      )}
      <div className="grade-toolrow">
        <button
          disabled={locked}
          aria-pressed={!!g.bypass}
          onClick={() => edit({ action: "bypass", value: !g.bypass })}
        >
          Bypass грейда
        </button>
        <select
          aria-label="Сравнение грейда"
          value={compare}
          onChange={(e) =>
            setGradeView(clip.id, { mode: e.target.value as typeof compare })
          }
        >
          <option value="after">После</option>
          <option value="before">До</option>
          <option value="split">До / после</option>
          {node && <option value="matte">Выделение</option>}
        </select>
      </div>
      <small className="grade-chain">
        Вход · {legacy ? "LUT «" + legacy.name + "» → " : ""}базовая коррекция
        клипа → граф
      </small>
      {picking && (
        <div role="status" className="grade-pick-status">
          Выберите цвет в Viewer{" "}
          <button onClick={() => choose(false)}>Отмена</button>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
      {node && tools && (
        <fieldset disabled={locked}>
          <div className="grade-name">
            <input
              aria-label="Имя цветового узла"
              value={rename}
              onChange={(e) => name(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={() => {
                if (rename.trim() && rename.trim() !== node.name)
                  edit({
                    action: "set",
                    id: node.id,
                    patch: { name: rename.trim() },
                  });
                else name(node.name);
              }}
            />
            <button
              aria-pressed={!!node.bypass}
              onClick={() =>
                edit({
                  action: "set",
                  id: node.id,
                  patch: { bypass: !node.bypass },
                })
              }
            >
              Bypass узла
            </button>
          </div>
          <div className="grade-toolrow">
            <button
              aria-label="Переместить узел вверх"
              onClick={() =>
                edit({ action: "move", id: node.id, direction: "up" })
              }
            >
              ↑
            </button>
            <button
              aria-label="Переместить узел вниз"
              onClick={() =>
                edit({ action: "move", id: node.id, direction: "down" })
              }
            >
              ↓
            </button>
            <button
              onClick={() => {
                const id = uid();
                edit({ action: "duplicate", id: node.id, newId: id });
                select(id);
              }}
            >
              Дублировать
            </button>
            <button
              onClick={() => {
                edit({ action: "remove", id: node.id });
                select(node.inputs[0]);
              }}
            >
              Удалить узел
            </button>
          </div>
          <ScrubField
            label="Сила узла"
            value={node.strength ?? 1}
            min={0}
            max={1}
            step={0.01}
            defaultValue={1}
            onCommit={(v) =>
              edit({ action: "set", id: node.id, patch: { strength: v } })
            }
          />
          {g.nodes.some(
            (n) => n.kind === "layer" && n.inputs.slice(1).includes(node.id),
          ) && (
            <label>
              Смешивание
              <select
                aria-label="Режим слоя"
                value={node.blend ?? "normal"}
                onChange={(e) =>
                  edit({
                    action: "set",
                    id: node.id,
                    patch: { blend: e.target.value as typeof node.blend },
                  })
                }
              >
                {blendModes.map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
            </label>
          )}
          <details className="grade-connections">
            <summary>Соединения</summary>
            {node.inputs.map((src, i) => (
              <label key={i}>
                {node.kind === "serial" ? "Вход" : i ? "Слой " + i : "Фон"}
                <select
                  aria-label={"Соединение " + (i + 1)}
                  value={src}
                  onChange={(e) => {
                    const inputs = node.inputs.slice();
                    inputs[i] = e.target.value;
                    edit({ action: "connect", id: node.id, inputs });
                  }}
                >
                  <option value={inputNode}>Вход</option>
                  {g.nodes
                    .filter((n) => n.id !== node.id)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            {node.kind !== "serial" && (
              <label>
                Добавить вход
                <select
                  value=""
                  onChange={(e) =>
                    e.target.value &&
                    edit({
                      action: "connect",
                      id: node.id,
                      inputs: [...node.inputs, e.target.value],
                    })
                  }
                >
                  <option value="">Выберите узел</option>
                  {g.nodes
                    .filter(
                      (n) => n.id !== node.id && !node.inputs.includes(n.id),
                    )
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <button onClick={() => edit({ action: "output", id: node.id })}>
              Подключить к выходу
            </button>
          </details>
          {node.kind === "serial" && (
            <>
              <div className="grade-segments grade-tabs">
                {(
                  [
                    ["primary", "Колёса"],
                    ["curve", "Кривые"],
                    ["secondary", "Ключ / окно"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    aria-pressed={tab === id}
                    onClick={() => area(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {tab === "primary" ? (
                <Primaries {...tools} />
              ) : tab === "secondary" ? (
                <Secondary {...tools} />
              ) : (
                <GradeCurves
                  key={node.id}
                  {...tools}
                  project={project}
                  clip={clip}
                  frame={frame}
                />
              )}
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
