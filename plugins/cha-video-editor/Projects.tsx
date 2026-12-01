import { TimebaseControls } from "./TimebaseControls";
import { timebase, rateLabel } from "./timebase";
import React, { useEffect, useState } from "react";
import { StudioIcon as Icon } from "./studio-icons";
import { request, post } from "./client";
import { timecode, type Project, type Summary } from "./model";
type Item = Summary & { cover?: string };
const formats = [
  { label: "Горизонтальный", ratio: "16:9", width: 1920, height: 1080 },
  { label: "Вертикальный", ratio: "9:16", width: 1080, height: 1920 },
  { label: "Квадрат", ratio: "1:1", width: 1080, height: 1080 },
];
export function Projects({ open }: { open: (id: string) => void }) {
  const [deleting,setDeleting]=useState<string|null>(null);
  const [rows, setRows] = useState<Item[]>([]),
    [archive, setArchive] = useState(false),
    [search, setSearch] = useState(""),
    [name, setName] = useState(""),
    [fmt, setFmt] = useState(0),
    [base, setBase] = useState(timebase(25)),
    [uhd, setUhd] = useState(false);
  const [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [loading, setLoading] = useState(true),
    [version, reload] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    request<Item[]>("/projects?archive=" + Number(archive))
      .then((data) => {
        if (live) setRows(data);
      })
      .catch((e) => live && setError(e.message))
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [archive, version]);
  const size = formats[fmt],
    factor = uhd ? 2 : 1;
  const filtered = rows.filter((p) =>
    p.name.toLowerCase().includes(search.toLowerCase()),
  );
  async function run(fn: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="ve-projects">
      <header className="ve-brand">
        <span className="ve-mark">
          <i />
          <i />
          <i />
        </span>
        <h1>
          CHA<span> / </span>Video Editor
        </h1>
        <span className="ve-workspace">Монтажная</span>
      </header>
      <div className="ve-projectlayout">
        <section className="ve-library">
          <div className="ve-libtitle">
            <h2>{archive ? "Архив" : "Проекты"}</h2>
            <button aria-pressed={archive} onClick={() => setArchive(!archive)}>
              <Icon name={archive ? "FolderOpen" : "Archive"} />
              {archive ? "Все проекты" : "Архив"}
            </button>
          </div>
          <label className="ve-search">
            <Icon name="Search" />
            <input
              aria-label="Найти проект"
              placeholder="Найти проект"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {loading ? (
            <p role="status">Загрузка…</p>
          ) : filtered.length ? (
            <div className="ve-projectrows">
              {filtered.map((p) => (
                <div key={p.id} className="ve-projectrow">
                  <button className="ve-openproject" onClick={() => open(p.id)}>
                    <span className="ve-slate">
                      <Icon name="Film" />
                    </span>
                    <span>
                      <strong>{p.name}</strong>
                      <small>
                        {p.width} × {p.height} · {rateLabel(p.fps)} fps ·{" "}
                        {timecode(p.frames, p.fps)}
                      </small>
                    </span>
                  </button>
                  <span className="ve-updated">
                    {new Date(p.updated).toLocaleDateString("ru", {
                      month: "short",
                      day: "numeric",
                    })}
                  </span>
                  {archive&&<button title={deleting===p.id?"Подтвердить окончательное удаление":"Удалить проект из архива"} onClick={()=>{if(deleting!==p.id){setDeleting(p.id);return;}void run(async()=>{await post("/studio-host",{id:p.id,request:{action:"delete",revision:p.revision,confirmProject:p.id}});setDeleting(null);reload(n=>n+1);});}}>{deleting===p.id?"Удалить окончательно":"Удалить"}</button>}
                  <button
                    title="Создать копию"
                    aria-label={"Копировать " + p.name}
                    disabled={pending}
                    onClick={() =>
                      run(async () =>
                        open(
                          (await post<Project>("/duplicate", { id: p.id })).id,
                        ),
                      )
                    }
                  >
                    <Icon name="Copy" />
                  </button>
                  <button
                    title={archive ? "Восстановить" : "Переместить в архив"}
                    aria-label={
                      (archive ? "Восстановить " : "В архив ") + p.name
                    }
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        await post("/archive", { id: p.id, value: !archive,revision:p.revision });
                        reload((n) => n + 1);
                      })
                    }
                  >
                    <Icon name={archive ? "RotateCcw" : "Archive"} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="ve-projectempty">
              <Icon name={archive ? "Archive" : "Library"} />
              <h3>
                {search
                  ? "Совпадений нет"
                  : archive
                    ? "Архив пуст"
                    : "Первый монтаж"}
              </h3>
              <p>
                {search
                  ? "Попробуйте другое название."
                  : archive
                    ? "Здесь хранятся архивные проекты."
                    : "Задайте название и формат кадра. После создания проекта можно импортировать исходники и открыть тред монтажёра."}
              </p>
            </div>
          )}
        </section>
        <section className="ve-create">
          <header>
            <Icon name="Clapperboard" />
            <h2>Новый проект</h2>
          </header>
          <div className="ve-formatview">
            <div
              className="ve-gate"
              style={{ aspectRatio: size.width + "/" + size.height }}
            >
              <i />
              <i />
              <i />
              <i />
              <span>{size.ratio}</span>
            </div>
            <div className="ve-formatmeta">
              {size.width * factor} × {size.height * factor}
              <b>{rateLabel(base)} fps</b>
            </div>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const p = await post<Project>("/projects", {
                  name: name.trim(),
                  width: size.width * factor,
                  height: size.height * factor,
                  timebase: base,
                });
                open(p.id);
              });
            }}
          >
            <label>
              Название
              <input
                value={name}
                required
                placeholder="Название монтажа"
                maxLength={160}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <fieldset>
              <legend>Кадр</legend>
              <div className="ve-presets">
                {formats.map((f, i) => (
                  <button
                    key={f.ratio}
                    type="button"
                    title={f.label}
                    aria-pressed={fmt === i}
                    onClick={() => setFmt(i)}
                  >
                    {f.ratio}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="ve-pair">
              <label>
                Разрешение
                <select
                  value={Number(uhd)}
                  onChange={(e) => setUhd(!!Number(e.target.value))}
                >
                  <option value={0}>
                    {size.width} × {size.height}
                  </option>
                  <option value={1}>
                    {size.width * 2} × {size.height * 2}
                  </option>
                </select>
              </label>
              <TimebaseControls value={base} onChange={setBase}/>
            </div>
            <button className="ve-primary" disabled={pending || !name.trim()}>
              <Icon name="Plus" />
              Создать проект
            </button>
          </form>
        </section>
      </div>
      {error && (
        <p className="ve-error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
