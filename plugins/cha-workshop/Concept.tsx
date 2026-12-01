import React, { useEffect, useState } from "react";
import { photo, json, post, upload, asset, err } from "./client";
import type { Asset } from "./types";
type Job = { id: string; state: string; result: string | null; error?: string };
export function Concept({
  id,
  r,
  initial,
  images,
  stageImages,
  refresh,
}: {
  id: string;
  r: string | null;
  initial: string;
  images: Asset[];
  stageImages: Asset[];
  refresh: () => Promise<void>;
}) {
  const [jobs, setJobs] = useState<Job[]>([]),
    [prompt, setPrompt] = useState(initial.slice(0, 7000)),
    [reference, setReference] = useState("stage"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [online, setOnline] = useState(false),
    [retry, setRetry] = useState(0);
  const pending = jobs.some((j) => j.state === "running");
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const rows = await json(
          photo + "/history?doc=" + encodeURIComponent(id),
        );
        if (live) {
          setJobs(rows);
          setOnline(true);
        }
      } catch (e) {
        if (live) {
          setOnline(false);
          setError("Фотохолст недоступен. " + err(e));
        }
      }
    }
    void load();
    const timer = pending ? setInterval(load, 2500) : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [id, pending, retry]);
  async function generate() {
    setError("");
    setBusy(true);
    try {
      const refs = [];
      const chosen =
        reference === "stage"
          ? stageImages
          : images.filter((f) => f.name === reference);
      if (chosen.length > 8)
        throw Error(
          "Фотохолст принимает до восьми изображений. Выберите опорный файл или уменьшите набор этапа.",
        );
      for (const f of chosen) {
        const response = await fetch(asset(id, r, f));
        if (!response.ok) throw Error("Не удалось открыть референс");
        const blob = await response.blob();
        if (blob.size > 35 * 1024 * 1024)
          throw Error("Референс Фотохолста должен быть до 35 МБ");
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(Error("Не удалось прочитать референс"));
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.readAsDataURL(blob);
        });
        const uploaded = await post(photo + "/upload", { data });
        refs.push({
          id: uploaded.id,
          role: f.libraryId ? "style" : "object",
          name: f.title || f.name,
        });
      }
      const j = await post(photo + "/start", {
        doc: id,
        request: crypto.randomUUID(),
        spec: { w: 1536, h: 1024, prompt, refs },
      });
      setJobs((list) => [j, ...list]);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }
  async function attach(j: Job) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(photo + "/image?id=" + j.result);
      if (!res.ok) throw Error("Не удалось получить изображение");
      const blob = await res.blob();
      const ext =
        blob.type === "image/jpeg"
          ? "jpg"
          : blob.type === "image/webp"
            ? "webp"
            : "png";
      await upload(
        id,
        r,
        "concept",
        blob,
        "Концепт " + j.id.slice(0, 8) + "." + ext,
      );
      await refresh();
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="cw-section">
      <summary>Создать концепт в Фотохолсте</summary>
      {error && <p role="alert">{error}</p>}
      {online ? (
        <>
          <label>
            Задача для концепта
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              maxLength={7000}
            />
          </label>
          {images.length > 0 && (
            <label>
              Опорное изображение
              <select
                value={
                  reference === "stage" && !stageImages.length ? "" : reference
                }
                onChange={(e) => setReference(e.target.value)}
              >
                {stageImages.length > 0 && (
                  <option value="stage">
                    Выбранные для концепта · {stageImages.length}
                  </option>
                )}
                <option value="">Только описание</option>
                {images.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.title || f.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            disabled={busy || !prompt.trim() || pending}
            onClick={generate}
          >
            Сгенерировать
          </button>
          {jobs.map((j) => (
            <div key={j.id} className="cw-job">
              {j.result ? (
                <>
                  <img
                    src={photo + "/image?id=" + j.result}
                    alt="Концепт Фотохолста"
                  />
                  {images.some((f) =>
                    f.title?.startsWith("Концепт " + j.id.slice(0, 8) + "."),
                  ) ? (
                    <small>В проекте</small>
                  ) : (
                    <button disabled={busy} onClick={() => attach(j)}>
                      Добавить в проект
                    </button>
                  )}
                </>
              ) : j.state === "running" ? (
                "Идёт генерация…"
              ) : (
                <button
                  onClick={async () => {
                    try {
                      const row = await json(photo + "/job?id=" + j.id);
                      setError(row.error || "Генерация остановлена");
                    } catch (e) {
                      setError(err(e));
                    }
                  }}
                >
                  Причина остановки
                </button>
              )}
            </div>
          ))}
        </>
      ) : (
        <button
          onClick={() => {
            setError("");
            setRetry((x) => x + 1);
          }}
        >
          Проверить Фотохолст
        </button>
      )}
    </details>
  );
}
