import {MotionCaptions} from "./MotionCaptions";
import { MotionSoundRack } from "./MotionSoundRack";
import { MotionTimebar } from "./MotionTimebar";
import { MotionNativeCommands } from "./MotionNativeCommands";
import { MotionImport } from "./MotionImport";
import { post } from "./client";
import { sequenceId } from "./sequences.ts";
import { useState, useEffect, useMemo } from "react";
import type { Clip, Operation, Project } from "./model";
import {
  readMotion,
  makeMotionDocument,
  type MotionCommand,
  type MotionKey,
} from "./motion-document.ts";
import { useInspectorGesture, ScrubField } from "./InspectorControl";
import { useMotionLayer, layerKey } from "./MotionOverlay";
import type { MotionOperation } from "./motion-schema.ts";
import "./motion-studio.css";
type Props = {
  project: Project;
  clip?: Clip | null;
  track: string;
  frame: number;
  edit: (ops: Operation[]) => Promise<void>;
  onSelect?: (id: string) => void;
  onFrame?: (frame: number) => void;
};
export function MotionPanel({
  project,
  clip,
  track,
  frame,
  edit,
  onSelect,
  onFrame,
}: Props) {
  const doc = clip?.motion,
    view = useMemo(
      () => doc && readMotion(doc, project.timeline.fps),
      [doc, project.timeline.fps],
    ),
    [selected, select] = useMotionLayer(project.id + "/" + (clip?.id ?? "")),
    gesture = useInspectorGesture();
  const [file, setFile] = useState(""),
    [newFile, setNewFile] = useState(""),
    [draft, setDraft] = useState(""),
    [base, setBase] = useState(0),
    [dirty, setDirty] = useState(false),
    [error, setError] = useState(""),
    [ratio, setRatio] = useState("9:16"),
    [aspectFit, setAspectFit] = useState("contain"),
    [beatAsset, setBeatAsset] = useState(""),
    [beatInfo, setBeatInfo] = useState(""),
    [tab, setTab] = useState("layers"),
    [copied, setCopied] = useState<{ file: string; layer: string } | null>(
      null,
    );
  const path =
    file && doc?.files[file] !== undefined
      ? file
      : (doc?.entry ?? "index.html");
  useEffect(() => {
    setDirty(false);
    setFile("");
    setError("");
    setCopied(null);
  }, [clip?.id]);
  useEffect(() => {
    if (doc && !dirty) {
      setDraft(doc.files[path]);
      setBase(doc.version);
    }
  }, [path, doc?.version, clip?.id, dirty]);
  const layer =
      view?.layers.find((v) => layerKey(v.file, v.id) === selected) ??
      view?.layers
        .slice()
        .reverse()
        .find((v) => v.file === path),
    local = clip ? frame - clip.start + clip.source : 0;
  const choose = (f: string, id: string) => {
    const k = layerKey(f, id);
    select(k);
    gesture.focusEffect("motion:" + k);
  };
  const send = async (ops: MotionOperation[]) => {
    setError("");
    try {
      if (ops.length === 1 && ops[0].action === "source")
        await post("/motion-source", {
          id: project.id,
          request: {
            action: "edit",
            revision: project.revision,
            sequence: sequenceId(project.timeline),
            operations: ops,
          },
        });
      else await edit(ops);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  const cmd = (v: MotionCommand) => {
    if (clip && doc)
      gesture.commit([
        {
          op: "motion",
          action: "command",
          id: clip.id,
          baseVersion: doc.version,
          command: v,
        },
      ]);
  };
  const [key, setKey] = useState<MotionKey>({ frame: 0, x: 0, y: 0 }),
    [variable, setVariable] = useState("--accent"),
    [value, setValue] = useState("#77edbb"),
    [property, setProperty] = useState("color"),
    [styleVal, setStyleVal] = useState("#ffffff");
  useEffect(() => {
    setKey(
      layer?.keys.find((v) => v.frame === local) ?? {
        frame: Math.max(0, local),
        x: 0,
        y: 0,
      },
    );
  }, [selected, local, doc?.version]);
  if (!doc || !view || !clip) {
    const lane =
      project.timeline.tracks.find(
        (t) => t.id === track && t.kind === "video" && !t.locked,
      ) ?? project.timeline.tracks.find((t) => t.kind === "video" && !t.locked);
    return (
      <section className="cha-motion-panel">
        <button
          disabled={!lane}
          onClick={async () => {
            if (!lane) return;
            const id = crypto.randomUUID(),
              d = makeMotionDocument({
                width: project.timeline.width,
                height: project.timeline.height,
                durationFrames: Math.max(
                  1,
                  Math.round(project.timeline.fps * 2),
                ),
              });
            if (
              await send([
                {
                  op: "motion",
                  action: "create",
                  id,
                  track: lane.id,
                  start: frame,
                  document: d,
                },
              ])
            )
              onSelect?.(id);
          }}
        >
          Создать Motion у курсора
        </button>
        <MotionImport
          disabled={!lane}
          width={project.timeline.width}
          height={project.timeline.height}
          fps={project.timeline.fps}
          save={async (document) => {
            if (!lane) return;
            const id = crypto.randomUUID();
            if (
              await send([
                {
                  op: "motion",
                  action: "create",
                  id,
                  track: lane.id,
                  start: frame,
                  document,
                },
              ])
            )
              onSelect?.(id);
          }}
        />
        {error && <p role="alert">{error}</p>}
      </section>
    );
  }
  const ref = layer ? { file: layer.file, layer: layer.id } : null;
  const num = (
    s: string,
    v: number,
    fn: (n: number) => void,
    min?: number,
    step = 1,
    draftOnly = false,
  ) => (
    <ScrubField
      label={s}
      value={Number.isFinite(v) ? v : 0}
      draftOnly={draftOnly}
      onCommit={fn}
      min={min}
      step={step}
    />
  );
  const changeFile = (p: string) => {
    setDirty(false);
    setFile(p);
    setDraft(doc.files[p] ?? "");
    setBase(doc.version);
  };
  const textControl = (label: string, v: string, fn: (v: string) => void) => (
    <label>
      {label}
      <input
        key={clip.id + doc.version + label + selected}
        defaultValue={v}
        onBlur={(e) => {
          if (e.target.value !== v) fn(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
  const pos = (f: number) => onFrame?.(clip.start + f - clip.source);
  return (
    <section className="cha-motion-panel" aria-label="Инспектор Motion">
      <header>
        <b>Motion</b>
        <span>
          v{doc.version} · {doc.width} × {doc.height}
        </span>
      </header>
      <div className="cha-motion-tabs">
        {[
          ["layers", "Слои"],
          ["keys", "Анимация"],
          ["source", "Исходники"],
        ].map(([v, label]) => (
          <button aria-pressed={tab === v} key={v} onClick={() => setTab(v)}>
            {label}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {doc.conflict && (
        <details open>
          <summary>Конфликт источников · v{doc.conflict.baseVersion}</summary>
          <label>
            Принятая версия<pre>{doc.conflict.current[path]}</pre>
          </label>
          <label>
            Входящая версия<pre>{doc.conflict.incoming[path]}</pre>
          </label>
          <div>
            {(["current", "incoming", "merged"] as const).map((use, i) => (
              <button
                key={use}
                onClick={async () => {
                  if (
                    await send([
                      {
                        op: "motion",
                        action: "resolve",
                        id: clip.id,
                        baseVersion: doc.version,
                        use,
                        ...(use === "merged"
                          ? {
                              files: {
                                ...doc.conflict!.current,
                                [path]: draft,
                              },
                            }
                          : {}),
                      },
                    ])
                  )
                    setDirty(false);
                }}
              >
                {
                  [
                    "Оставить принятую",
                    "Принять входящую",
                    "Сохранить из редактора",
                  ][i]
                }
              </button>
            ))}
          </div>
        </details>
      )}
      {tab === "source" ? (
        <>
          <label>
            Файл
            <select
              value={path}
              disabled={dirty}
              onChange={(e) => changeFile(e.target.value)}
            >
              {Object.keys(doc.files).map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <details>
            <summary>Файлы композиции</summary>
            <label>
              Новый путь
              <input
                value={newFile}
                onChange={(e) => setNewFile(e.target.value)}
                placeholder="animation.js"
              />
            </label>
            <button
              disabled={dirty || !newFile || Object.hasOwn(doc.files, newFile)}
              onClick={async () => {
                const f = newFile;
                if (
                  await send([
                    {
                      op: "motion",
                      action: "source",
                      id: clip.id,
                      baseVersion: doc.version,
                      files: {
                        [f]: f.endsWith(".html")
                          ? "<!doctype html><body></body>"
                          : "",
                      },
                    },
                  ])
                ) {
                  setFile(f);
                  setNewFile("");
                }
              }}
            >
              Создать файл
            </button>
            <button
              disabled={dirty || path === doc.entry}
              onClick={async () => {
                if (
                  await send([
                    {
                      op: "motion",
                      action: "source",
                      id: clip.id,
                      baseVersion: doc.version,
                      files: { [path]: null },
                    },
                  ])
                )
                  setFile(doc.entry);
              }}
            >
              Удалить файл
            </button>
          </details>
          <textarea
            aria-label="Исходный код Motion"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setDirty(true);
            }}
            spellCheck={false}
          />
          <div>
            <button
              disabled={!dirty || !!doc.conflict}
              onClick={async () => {
                if (
                  await send([
                    {
                      op: "motion",
                      action: "source",
                      id: clip.id,
                      baseVersion: base,
                      files: { [path]: draft },
                    },
                  ])
                )
                  setDirty(false);
              }}
            >
              Сохранить исходник
            </button>
            <button
              disabled={!dirty}
              onClick={() => {
                setDirty(false);
                setDraft(doc.files[path]);
              }}
            >
              Отменить ввод
            </button>
          </div>
        </>
      ) : (
        <>
          <div role="tree" aria-label="Дерево Motion">
            {view.layers.map((v) => (
              <button
                role="treeitem"
                aria-selected={layer?.file === v.file && v.id === layer.id}
                key={layerKey(v.file, v.id)}
                style={{ paddingLeft: v.parent ? 16 : 6 }}
                onClick={() => choose(v.file, v.id)}
              >
                <small>{v.file}</small> {v.id}{" "}
                {v.locked ? "🔒" : v.hidden ? "◌" : ""}
              </button>
            ))}
          </div>
          {tab === "layers" && (
            <>
              <div className="cha-motion-actions">
                <button
                  onClick={() =>
                    cmd({
                      kind: "add",
                      layer: "layer-" + crypto.randomUUID().slice(0, 8),
                      file: path,
                      tag: "p",
                      text: "Текст",
                      style:
                        "position:absolute;left:10%;top:25%;color:white;font-size:6vh",
                    })
                  }
                >
                  + Текст
                </button>
                <button disabled={!ref} onClick={() => ref && setCopied(ref)}>
                  Копировать
                </button>
                <button
                  disabled={!copied}
                  onClick={() =>
                    copied &&
                    cmd({
                      kind: "copy",
                      layer: copied.layer,
                      sourceFile: copied.file,
                      file: path,
                      newId: "copy-" + crypto.randomUUID().slice(0, 8),
                    })
                  }
                >
                  Вставить
                </button>
                <button
                  disabled={!ref || layer?.locked}
                  onClick={() => ref && cmd({ kind: "remove", ...ref })}
                >
                  Удалить
                </button>
              </div>
              {layer && ref && (
                <>
                  <details open>
                    <summary>
                      {layer.id} · {layer.tag}
                    </summary>
                    {!layer.locked &&
                      textControl("Текст", layer.text, (v) =>
                        cmd({ kind: "text", ...ref, value: v }),
                      )}
                    <label>
                      Свойство CSS
                      <select
                        value={property}
                        onChange={(e) => setProperty(e.target.value)}
                      >
                        {[
                          "color",
                          "background-color",
                          "font-family",
                          "font-size",
                          "font-weight",
                          "left",
                          "top",
                          "width",
                          "height",
                          "opacity",
                          "border-radius",
                          "clip-path",
                          "mask-image",
                          "transform",
                          "z-index",
                        ].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <div>
                      <input
                        aria-label="CSS значение"
                        value={styleVal}
                        onChange={(e) => setStyleVal(e.target.value)}
                      />
                      <button
                        disabled={layer.locked}
                        onClick={() =>
                          cmd({
                            kind: "style",
                            ...ref,
                            property,
                            value: styleVal,
                          })
                        }
                      >
                        Применить
                      </button>
                    </div>
                    <MotionTimebar
                      project={project}
                      clip={clip}
                      layer={layer}
                      rows={view.layers}
                      beats={view.beats}
                      time={local / project.timeline.fps}
                      onError={setError}
                    />
                    {num(
                      "Начало, с",
                      layer.start,
                      (v) => cmd({ kind: "timing", ...ref, start: v }),
                      0,
                      0.01,
                    )}
                    {num(
                      "Длина, с",
                      layer.duration ??
                        doc.durationFrames / project.timeline.fps,
                      (v) => cmd({ kind: "timing", ...ref, duration: v }),
                      0.01,
                      0.01,
                    )}
                    {num(
                      "Скорость",
                      layer.speed,
                      (v) => cmd({ kind: "timing", ...ref, speed: v }),
                      0.01,
                      0.01,
                    )}
                    <label>
                      Начало по окончанию слоя
                      <input
                        aria-label="Привязка начала"
                        placeholder="intro + 0.25"
                        key={doc.version + "/" + layer.id}
                        defaultValue={layer.startExpression ?? ""}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && e.currentTarget.value.trim())
                            cmd({
                              kind: "timing",
                              ...ref,
                              start: e.currentTarget.value.trim(),
                            });
                        }}
                      />
                    </label>
                    {(["audio", "video", "hf-audio-group"].includes(
                      layer.tag,
                    ) ||
                      layer.master) && (
                      <MotionSoundRack
                        fx={layer.fx}
                        automation={layer.automation}
                        locked={layer.locked}
                        media={["audio", "video"].includes(layer.tag)}
                        time={Math.max(
                          0,
                          local / project.timeline.fps - layer.start,
                        )}
                        onEdit={(v) => cmd({ kind: "sound", ...ref, ...v })}
                      />
                    )}
                    {["audio", "video"].includes(layer.tag) && (
                      <div>
                        {num(
                          "Вход источника, с",
                          layer.mediaStart,
                          (n) => cmd({ kind: "timing", ...ref, source: n }),
                          0,
                          0.001,
                        )}
                        {num(
                          "Уровень, ×",
                          layer.volume,
                          (n) => cmd({ kind: "timing", ...ref, volume: n }),
                          0,
                          0.01,
                        )}
                        {num(
                          "Вход звука, с",
                          layer.fadeIn,
                          (n) => cmd({ kind: "timing", ...ref, fadeIn: n }),
                          0,
                          0.001,
                        )}
                        {num(
                          "Выход звука, с",
                          layer.fadeOut,
                          (n) => cmd({ kind: "timing", ...ref, fadeOut: n }),
                          0,
                          0.001,
                        )}
                      </div>
                    )}
                    <div className="cha-motion-actions">
                      {(["up", "down"] as const).map((direction, i) => (
                        <button
                          key={direction}
                          onClick={() =>
                            cmd({ kind: "order", ...ref, direction })
                          }
                        >
                          {i ? "Ниже" : "Выше"}
                        </button>
                      ))}
                      <button
                        onClick={() =>
                          cmd({
                            kind: "toggle",
                            ...ref,
                            property: "hidden",
                            value: !layer.hidden,
                          })
                        }
                      >
                        {layer.hidden ? "Показать" : "Скрыть"}
                      </button>
                      <button
                        onClick={() =>
                          cmd({
                            kind: "toggle",
                            ...ref,
                            property: "locked",
                            value: !layer.locked,
                          })
                        }
                      >
                        {layer.locked ? "Открыть замок" : "Замок"}
                      </button>
                      <button
                        onClick={() =>
                          cmd({
                            kind: "split",
                            ...ref,
                            frame: local,
                            newId: "cut-" + crypto.randomUUID().slice(0, 8),
                          })
                        }
                      >
                        Разрез у курсора
                      </button>
                    </div>
                    {["img", "video", "audio"].includes(layer.tag) && (
                      <label>
                        Заменить медиа
                        <select
                          value=""
                          onChange={(e) => {
                            const m = project.media.find(
                              (m) => m.id === e.target.value,
                            );
                            if (m)
                              cmd({
                                kind: "asset",
                                ...ref,
                                media: m.id,
                                path:
                                  "asset-" +
                                  m.id +
                                  "." +
                                  m.name.split(".").pop(),
                              });
                          }}
                        >
                          <option value="">Выберите источник</option>
                          {project.media.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </details>
                </>
              )}
              <details>
                <summary>Переменные CSS</summary>
                {Object.entries(view.variables).map(([k, v]) => (
                  <button
                    key={k}
                    onClick={() => {
                      setVariable(k);
                      setValue(v);
                    }}
                  >
                    {k} · {v}
                  </button>
                ))}
                <label>
                  Переменная
                  <input
                    value={variable}
                    onChange={(e) => setVariable(e.target.value)}
                  />
                </label>
                <label>
                  Значение
                  <input
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <button
                  onClick={() =>
                    cmd({ kind: "variable", name: variable, value })
                  }
                >
                  Назначить переменную
                </button>
              </details>
            </>
          )}
          {tab === "keys" && layer && ref && (
            <>
              <details open>
                <summary>Траектория Безье · кадр {local}</summary>
                {layer.keys.map((k) => (
                  <button
                    key={k.frame}
                    onClick={() => {
                      pos(k.frame);
                      setKey(k);
                    }}
                  >
                    ◇ {k.frame}
                  </button>
                ))}
                {(
                  ["frame", "x", "y", "inX", "inY", "outX", "outY"] as const
                ).map((p, i) => (
                  <div key={p}>
                    {num(
                      [
                        "Кадр",
                        "X, px",
                        "Y, px",
                        "Вход X",
                        "Вход Y",
                        "Выход X",
                        "Выход Y",
                      ][i],
                      key[p] ?? 0,
                      (n) => setKey((v) => ({ ...v, [p]: n })),
                      p === "frame" ? 0 : undefined,
                      1, true,
                    )}
                  </div>
                ))}
                <label>
                  Интерполяция
                  <select
                    value={key.ease ?? "linear"}
                    onChange={(e) =>
                      setKey((v) => ({
                        ...v,
                        ease: e.target.value as MotionKey["ease"],
                      }))
                    }
                  >
                    {["linear", "in", "out", "inOut", "hold"].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <button onClick={() => cmd({ kind: "key", ...ref, key })}>
                  Сохранить ключ
                </button>
                <button
                  onClick={() =>
                    cmd({ kind: "key", ...ref, key, remove: true })
                  }
                >
                  Удалить ключ
                </button>
              </details>
              {view.tweens
                .filter((t) => t.selector === "#" + layer.id)
                .map((t) => (
                  <details key={t.file + t.id} open>
                    <summary>
                      GSAP · {t.method} {t.selector}
                    </summary>
                    {num(
                      "Длительность tween, с",
                      t.duration ?? 0,
                      (v) =>
                        cmd({
                          kind: "tween",
                          file: t.file,
                          block: t.block,
                          id: t.id,
                          patch: { duration: v },
                        }),
                      0,
                      0.01,
                    )}
                    {textControl("GSAP ease", t.ease ?? "none", (ease) =>
                      cmd({
                        kind: "tween",
                        file: t.file,
                        block: t.block,
                        id: t.id,
                        patch: { ease },
                      }),
                    )}
                  </details>
                ))}
              <details>
                <summary>Сетка ударов</summary>
                <label>
                  Источник музыки
                  <select
                    value={beatAsset}
                    onChange={(e) => setBeatAsset(e.target.value)}
                  >
                    <option value="">Материал композиции</option>
                    {[
                      ...Object.keys(doc.assets),
                      ...Object.keys(doc.embedded ?? {}),
                    ]
                      .filter((p) =>
                        /\.(wav|m4a|aac|mp3|flac|ogg|webm|mp4|mov)$/i.test(p),
                      )
                      .map((p) => (
                        <option key={p}>{p}</option>
                      ))}
                  </select>
                </label>
                <button
                  disabled={!beatAsset}
                  onClick={async () => {
                    setBeatInfo("Анализ…");
                    try {
                      const v = await post<{
                        rhythm?: { bpm: number | null; count: number };
                      }>("/motion-source", {
                        id: project.id,
                        request: {
                          action: "analyzeBeats",
                          clip: clip.id,
                          revision: project.revision,
                          sequence: sequenceId(project.timeline),
                          baseVersion: doc.version,
                          assetPath: beatAsset,
                        },
                      });
                      setBeatInfo(
                        v.rhythm
                          ? [
                              v.rhythm.count + " долей",
                              v.rhythm.bpm && Math.round(v.rhythm.bpm) + " BPM",
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : "Сетка сохранена",
                      );
                    } catch (e) {
                      setBeatInfo(String(e));
                    }
                  }}
                >
                  Определить удары
                </button>
                {beatInfo && <output>{beatInfo}</output>}
                <button onClick={() => cmd({ kind: "beat", frame: local })}>
                  Добавить у курсора
                </button>
                {view.beats.map((s) => {
                  const f = Math.round(s * project.timeline.fps);
                  return (
                    <div key={f}>
                      <button onClick={() => pos(f)}>{f} кадр.</button>
                      <button
                        onClick={() =>
                          cmd({ kind: "beat", frame: f, to: local })
                        }
                      >
                        Перенести к курсору
                      </button>
                      <button
                        onClick={() =>
                          cmd({ kind: "beat", frame: f, remove: true })
                        }
                      >
                        Убрать
                      </button>
                    </div>
                  );
                })}
              </details>
            </>
          )}
        </>
      )}
      <details>
        <summary>Холст композиции</summary>
        <label>
          Формат холста
          <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
            {["16:9", "9:16", "1:1", "4:3", "3:4"].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          Вписывание
          <select
            value={aspectFit}
            onChange={(e) => setAspectFit(e.target.value)}
          >
            <option value="contain">Вписать целиком</option>
            <option value="cover">Заполнить кадр</option>
          </select>
        </label>
        <button
          onClick={async () => {
            try {
              await post("/motion-source", {
                id: project.id,
                request: {
                  action: "canvas",
                  revision: project.revision,
                  baseVersion: doc.version,
                  sequence: sequenceId(project.timeline),
                  clip: clip.id,
                  ratio,
                  fit: aspectFit,
                },
              });
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          Применить к исходному холсту
        </button>
      </details>
      <MotionCaptions doc={doc} file={layer?.file??doc.entry} editions={project.catalog?.production?.editions??[]} save={cmd} disabled={!!project.timeline.tracks.find(t=>t.id===clip.track)?.locked}/>
      <MotionNativeCommands
        project={project}
        clip={clip}
        file={layer?.file ?? path}
        layer={layer?.id ?? ""}
        time={Math.max(0, local) / project.timeline.fps}
      />
    </section>
  );
}
export default MotionPanel;
