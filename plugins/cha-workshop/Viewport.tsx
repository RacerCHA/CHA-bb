import React, { useEffect, useRef, useState } from "react";
import { Viewer } from "./viewer.js";
import { err } from "./client";
import type { CameraView } from "./types";
type Props = {
  url: string;
  camera: CameraView | null;
  onSave: (camera: CameraView) => void;
  selected: string[];
  onPick: (n: string, multi: boolean) => void;
};
export function Viewport({ url, selected, onPick, camera, onSave }: Props) {
  const holder = useRef<HTMLDivElement>(null),
    viewer = useRef<Viewer | null>(null),
    callback = useRef(onPick),
    selection = useRef(selected);
  callback.current = onPick;
  selection.current = selected;
  const [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const [isolated, setIsolated] = useState(false),
    [view, setView] = useState("iso");
  useEffect(() => {
    const controller = new AbortController();
    let instance: Viewer | undefined;
    setReady(false);
    setError("");
    setIsolated(false);
    setView("iso");
    async function load() {
      try {
        instance = new Viewer(
          holder.current,
          (name: string, multi: boolean) => callback.current(name, multi),
          undefined,
        );
        viewer.current = instance;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw Error("Ошибка загрузки GLB (" + res.status + ")");
        await instance.load(
          await res.arrayBuffer(),
          () => !controller.signal.aborted,
        );
        if (!controller.signal.aborted) {
          instance.highlight(new Set(selection.current));
          setReady(true);
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(err(e));
      }
    }
    void load();
    return () => {
      controller.abort();
      instance?.dispose();
      viewer.current = null;
    };
  }, [url, attempt]);
  useEffect(() => {
    const v = viewer.current;
    if (!v || !ready) return;
    v.highlight(new Set(selected));
    if (isolated && selected.length) v.isolate(new Set(selected));
    else {
      v.showAll();
      if (!selected.length) setIsolated(false);
    }
  }, [selected, isolated, ready]);
  return (
    <div className="cw-viewport">
      <div className="cw-render-surface" ref={holder} />
      {!ready && (
        <div className="cw-center" role="status">
          {error ? (
            <>
              <span>{error}</span>
              <button onClick={() => setAttempt((a) => a + 1)}>
                Повторить
              </button>
            </>
          ) : (
            "Загрузка геометрии…"
          )}
        </div>
      )}
      {ready && (
        <div className="cw-camera">
          <select
            aria-label="Вид модели"
            value={view}
            onChange={(e) => {
              setView(e.target.value);
              if (e.target.value === "saved" && camera)
                viewer.current?.restoreCamera(camera);
              else viewer.current?.setView(e.target.value);
            }}
          >
            {[
              ["iso", "Изометрия"],
              ["front", "Спереди"],
              ["side", "Сбоку"],
              ["top", "Сверху"],
            ].map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
            {camera && <option value="saved">Сохранённый ракурс</option>}
          </select>
          <button
            onClick={() => {
              viewer.current?.fit();
              setView("iso");
            }}
          >
            Вписать
          </button>
          <button
            onClick={() => {
              if (viewer.current) onSave(viewer.current.context());
            }}
          >
            Запомнить ракурс
          </button>
          {!!selected.length && (
            <button
              aria-pressed={isolated}
              onClick={() => setIsolated(!isolated)}
            >
              {isolated ? "Вся сборка" : "Изолировать"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
