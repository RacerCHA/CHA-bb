import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  asset,
  err,
  imageFile,
  json,
  post,
  size,
  uploadFile,
} from "./client";
import { stages, type Stage, type Asset, type LibraryRef } from "./types";

type Props = {
  project?: string;
  r?: string | null;
  legacy?: Asset[];
  onChange?: () => Promise<void>;
  compare?: (f: Asset) => void;
};
function Preview({
  f,
  url,
  close,
  children,
  download,
}: {
  f: Asset;
  url: string;
  close: () => void;
  children?: React.ReactNode;
  download: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="cw-ref-dialog"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <section>
        <header>
          <strong>{f.title || f.name}</strong>
          <a href={download} download>
            Скачать
          </a>
          <button autoFocus onClick={close} aria-label="Закрыть просмотр">
            ×
          </button>
        </header>
        {imageFile(f) ? (
          <img src={url} alt={f.title || f.name} />
        ) : (
          <object data={url} type="application/pdf">
            <a href={url} target="_blank" rel="noreferrer">
              Открыть PDF
            </a>
          </object>
        )}
        {children}
      </section>
    </dialog>
  );
}
export function References({
  project,
  r = null,
  legacy = [],
  onChange,
  compare,
}: Props) {
  const [rows, setRows] = useState<LibraryRef[]>([]),
    [loaded, setLoaded] = useState(false),
    [all, setAll] = useState(!project),
    [filter, setFilter] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(""),
    [preview, setPreview] = useState<Asset | null>(null),
    [deleting, setDeleting] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const reload = useCallback(async () => {
    const items = await json(
      api + "/library" + (project ? "?p=" + encodeURIComponent(project) : ""),
    );
    setRows(items);
    setLoaded(true);
  }, [project]);
  useEffect(() => {
    void reload().catch((e) => setError(err(e)));
  }, [reload]);
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(err(e));
    } finally {
      try {
        await reload();
        await onChange?.();
      } catch (e) {
        setError(err(e));
      }
      setBusy(false);
      setProgress("");
    }
  }
  function select(f: LibraryRef, values: Stage[]) {
    void change(() =>
      post(api + "/library/select", {
        id: project,
        key: f.libraryId,
        stages: values,
      }),
    );
  }
  async function add(file: Blob, name: string) {
    return uploadFile(
      api +
        "/library/upload?" +
        new URLSearchParams({ name, ...(project ? { p: project } : {}) }),
      file,
      64,
    );
  }
  const selected = rows.filter((f) => f.stages.length);
  const visible = (all ? rows : selected).filter((f) =>
    (f.title + " " + (f.number ? String(f.number).padStart(2, "0") : ""))
      .toLocaleLowerCase()
      .includes(filter.trim().toLocaleLowerCase()),
  );
  const previewIndex = visible.findIndex(
    (f) => f.libraryId === preview?.libraryId,
  );
  const current = visible[previewIndex];
  function openPreview(f: Asset | null) {
    setDeleting("");
    setPreview(f);
  }
  return (
    <section className={"cw-refs" + (project ? " cw-project-refs" : "")}>
      <div className="cw-ref-tools">
        {project && (
          <div className="cw-segment">
            <button
              aria-pressed={!all}
              onClick={() => {
                setAll(false);
                setFilter("");
              }}
            >
              В проекте · {selected.length}
            </button>
            <button
              aria-pressed={all}
              onClick={() => {
                setAll(true);
                setFilter("");
              }}
            >
              Библиотека
            </button>
          </div>
        )}
        <button
          className="cw-primary"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          ＋ Загрузить референсы
        </button>
        <input
          hidden
          ref={input}
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp,.pdf"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = "";
            if (files.length)
              void change(async () => {
                for (const [i, f] of files.entries()) {
                  setProgress(i + 1 + " / " + files.length + " · " + f.name);
                  await add(f, f.name);
                }
                if (project) setAll(false);
              });
          }}
        />
      </div>
      {progress && <small role="status">{progress}</small>}
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => change(async () => {})}>Обновить</button>
        </div>
      )}
      {(all || selected.length > 3) && (
        <input
          type="search"
          placeholder="Название или номер CHA…"
          aria-label="Поиск референсов"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      {!loaded && !error && <p>Загрузка библиотеки…</p>}
      {loaded && !visible.length && (
        <p>
          {filter
            ? "Совпадений нет."
            : project && !all
              ? "Выберите референсы из библиотеки или загрузите файлы."
              : "Библиотека пуста."}
        </p>
      )}
      <div className="cw-ref-grid">
        {visible.map((f) => (
          <article className="cw-ref-card" key={f.libraryId}>
            <button
              className="cw-ref-open"
              onClick={() => setPreview(f)}
              title={"Просмотреть · " + f.title}
            >
              {imageFile(f) ? (
                <img loading="lazy" src={asset(project || "", r, f)} alt="" />
              ) : (
                <span className="cw-pdf">PDF</span>
              )}
              <span>
                <small>
                  {f.number
                    ? "CHA / " + String(f.number).padStart(2, "0")
                    : size(f.bytes)}
                </small>
                <strong>{f.title}</strong>
              </span>
            </button>
            {project ? (
              <>
                {f.stages.length > 0 && !all && (
                  <fieldset>
                    <legend>Применять на этапах</legend>
                    {(Object.entries(stages) as [Stage, string][]).map(
                      ([k, v]) => (
                        <label key={k}>
                          <input
                            type="checkbox"
                            checked={f.stages.includes(k)}
                            disabled={
                              busy ||
                              (f.stages.length === 1 && f.stages.includes(k))
                            }
                            onChange={() =>
                              select(
                                f,
                                f.stages.includes(k)
                                  ? f.stages.filter((s) => s !== k)
                                  : [...f.stages, k],
                              )
                            }
                          />
                          {v}
                        </label>
                      ),
                    )}
                  </fieldset>
                )}
                <div className="cw-ref-actions">
                  <button
                    disabled={busy}
                    onClick={() => select(f, f.stages.length ? [] : f.defaults)}
                  >
                    {f.stages.length
                      ? "Убрать из проекта"
                      : "Выбрать для проекта"}
                  </button>
                  {!all && imageFile(f) && (
                    <button onClick={() => compare?.(f)}>В просмотр</button>
                  )}
                </div>
              </>
            ) : null}
          </article>
        ))}
      </div>
      {project && !all && legacy.length > 0 && (
        <details>
          <summary>Вложения проекта · {legacy.length}</summary>
          {legacy.map((f) => (
            <div className="cw-legacy" key={f.name}>
              <button onClick={() => setPreview(f)}>{f.title || f.name}</button>
              <button
                disabled={busy}
                onClick={() =>
                  change(async () => {
                    const res = await fetch(asset(project, r, f));
                    if (!res.ok) throw Error("Не удалось открыть вложение");
                    await add(
                      await res.blob(),
                      (f.title && /\.(png|jpe?g|webp|pdf)$/i.test(f.title)
                        ? f.title
                        : f.name.split("/").pop())!,
                    );
                  })
                }
              >
                В библиотеку
              </button>
            </div>
          ))}
        </details>
      )}
      {preview && (
        <Preview
          f={preview}
          url={asset(project || "", r, preview)}
          download={asset(project || "", r, preview, true)}
          close={() => openPreview(null)}
        >
          {current && (
            <footer className="cw-ref-footer">
              {deleting === current.libraryId ? (
                <>
                  <span>
                    {current.uses
                      ? "Удалить из библиотеки и проектов (" +
                        current.uses +
                        ")?"
                      : "Удалить из библиотеки?"}
                  </span>
                  <button onClick={() => setDeleting("")}>Отмена</button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      change(async () => {
                        await post(api + "/library/remove", {
                          key: current.libraryId,
                        });
                        openPreview(null);
                      })
                    }
                  >
                    Удалить
                  </button>
                </>
              ) : (
                <>
                  {visible.length > 1 && (
                    <>
                      <button
                        disabled={previewIndex === 0}
                        onClick={() => openPreview(visible[previewIndex - 1])}
                      >
                        ‹ Назад
                      </button>
                      <button
                        disabled={previewIndex === visible.length - 1}
                        onClick={() => openPreview(visible[previewIndex + 1])}
                      >
                        Далее ›
                      </button>
                    </>
                  )}
                  {!project && (
                    <button
                      className="cw-remove-action"
                      onClick={() => setDeleting(current.libraryId)}
                    >
                      Удалить из библиотеки
                    </button>
                  )}
                </>
              )}
              {error && <span role="alert">{error}</span>}
            </footer>
          )}
        </Preview>
      )}
    </section>
  );
}
