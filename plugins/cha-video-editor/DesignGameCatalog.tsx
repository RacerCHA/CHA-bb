import { useState, useEffect } from "react";
import type { StudioObject } from "./design-game";
type Request = (
  cmd: Record<string, unknown>,
  mutation?: boolean,
) => Promise<any>;
export function StudioCatalog({ run }: { run: Request }) {
  const [group, setGroup] = useState("skills"),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(0),
    [list, setList] = useState<any[]>([]),
    [count, setCount] = useState(0),
    [doc, setDoc] = useState<any>(),
    [error, setError] = useState(""),
    [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void run({ action: "catalog", group, query, offset: page * 20, limit: 20 })
      .then((r) => {
        if (live) {
          setList(r.items);
          setCount(r.total);
        }
      })
      .catch((e) => setError(String(e)));
    return () => {
      live = false;
    };
  }, [open, query, page, group]);
  async function load(id: string, reference?: string) {
    try {
      setError("");
      setDoc(await run({ action: "catalog", group, id, reference }));
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Каталог исходников и руководств</summary>
      <label>
        Раздел
        <select
          value={group}
          onChange={(e) => {
            setGroup(e.target.value);
            setDoc(undefined);
            setPage(0);
          }}
        >
          {Object.entries({
            skills: "Навыки",
            craft: "Методика",
            templates: "Шаблоны",
            systems: "Дизайн-системы",
          }).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <input
        aria-label="Поиск в каталоге"
        type="search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPage(0);
        }}
      />
      {list.map((x) => (
        <button key={x.id} onClick={() => void load(x.id)}>
          {x.title || x.name || x.id}
        </button>
      ))}
      <div className="cha-dg-actions">
        <button disabled={!page} onClick={() => setPage((p) => p - 1)}>
          Назад
        </button>
        <small>
          {page * 20 + 1}–{Math.min(count, page * 20 + 20)} / {count}
        </small>
        <button
          disabled={(page + 1) * 20 >= count}
          onClick={() => setPage((p) => p + 1)}
        >
          Далее
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
      {doc && (
        <article>
          <strong>{doc.item.title || doc.item.id}</strong>
          <select
            aria-label="Справочный файл"
            defaultValue=""
            onChange={(e) => void load(doc.item.id, e.target.value)}
          >
            <option value="" disabled>
              Файлы
            </option>
            {doc.files.map((f: string) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <pre>{doc.content}</pre>
        </article>
      )}
    </details>
  );
}
export function GameMetadata({ o, run }: { o: StudioObject; run: Request }) {
  const [lang, setLang] = useState(""),
    m = lang ? o.metadata.i18n?.[lang] : o.metadata,
    [description, setDescription] = useState(m?.description ?? ""),
    [controls, setControls] = useState(m?.controls ?? ""),
    [name, setName] = useState(o.title),
    [message, setMessage] = useState("");
  useEffect(() => {
    setDescription(m?.description ?? "");
    setControls(m?.controls ?? "");
    setName(lang ? (o.metadata.i18n?.[lang]?.title ?? o.title) : o.title);
  }, [lang, o.head, o.title, m?.description, m?.controls]);
  async function save(metadata: Record<string, unknown>, title?: string) {
    try {
      await run({ action: "metadata", object: o.id, metadata, title }, true);
      setMessage("Сохранено");
    } catch (e) {
      setMessage(String(e));
    }
  }
  return (
    <details>
      <summary>Карточка и переводы</summary>
      <label>
        Язык
        <select value={lang} onChange={(e) => setLang(e.target.value)}>
          <option value="">Основной</option>
          {["ru", "en", "zh-CN"].map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </label>
      <label>
        Название
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Описание
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <label>
        Управление
        <textarea
          value={controls}
          onChange={(e) => setControls(e.target.value)}
        />
      </label>
      <div className="cha-dg-actions">
        <button
          onClick={() =>
            void save(
              lang
                ? { i18n: { [lang]: { title: name, description, controls } } }
                : { description, controls },
              lang ? undefined : name,
            )
          }
        >
          Сохранить карточку
        </button>
        <button
          aria-pressed={!!o.metadata.favorite}
          onClick={() => void save({ favorite: !o.metadata.favorite })}
        >
          В избранное
        </button>
        {[-1, 1].map((n) => (
          <button
            key={n}
            aria-pressed={o.metadata.reaction === n}
            onClick={() =>
              void save({ reaction: o.metadata.reaction === n ? 0 : n })
            }
          >
            {n === 1 ? "Нравится" : "Не нравится"}
          </button>
        ))}
      </div>
      {message && <small role="status">{message}</small>}
    </details>
  );
}
export function CommunityCatalog({
  run,
  onRemix,
}: {
  run: Request;
  onRemix: (v: any) => void;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [items, setItems] = useState<any[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    void run({ action: "catalog", group: "games", query, limit: 120 })
      .then((r) => {
        if (live) setItems(r.items.filter((v: any) => v.external));
      })
      .catch((e) => setError(String(e)));
    return () => {
      live = false;
    };
  }, [open, query]);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Игры сообщества</summary>
      <input
        type="search"
        value={query}
        aria-label="Найти игру сообщества"
        onChange={(e) => setQuery(e.target.value)}
      />
      {error && <small role="alert">{error}</small>}
      {items.map((v) => (
        <article key={v.id}>
          <strong>{v.title}</strong>
          <p>{v.description}</p>
          <div className="cha-dg-actions">
            <a href={v.url} target="_blank" rel="noopener noreferrer">
              Играть у автора
            </a>
            <a href={v.postUrl} target="_blank" rel="noopener noreferrer">
              {v.author}
            </a>
            <button onClick={() => onRemix(v)}>Взять за референс</button>
          </div>
        </article>
      ))}
    </details>
  );
}

export function ExternalEditor({
  run,
  object,
  version,
}: {
  run: Request;
  object: string;
  version: string;
}) {
  const [apps, setApps] = useState<any[]>([]),
    [path, setPath] = useState(""),
    [id, setId] = useState(""),
    [msg, setMsg] = useState("");
  async function checkout(editor?: string) {
    try {
      const result = await run(
        { action: "open_in", object, version, editor },
        true,
      );
      setPath(result.path);
      setId(result.checkout);
      setMsg("");
    } catch (e) {
      setMsg(String(e));
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open)
          void run({ action: "editors" })
            .then((v) => setApps(v.editors))
            .catch((e) => setMsg(String(e)));
      }}
    >
      <summary>Открыть исходники во внешнем редакторе</summary>
      <div className="cha-dg-actions">
        {apps
          .filter((e) => e.available)
          .map((e) => (
            <button key={e.id} onClick={() => void checkout(e.id)}>
              {e.name}
            </button>
          ))}
        <button onClick={() => void checkout()}>Подготовить папку</button>
      </div>
      {id && (
        <>
          <input aria-label="Рабочая копия" readOnly value={path} />
          <button onClick={() => void navigator.clipboard.writeText(path)}>
            Копировать путь
          </button>
          <button
            onClick={() =>
              void run({ action: "checkin", object, checkout: id }, true)
                .then((v) =>
                  setMsg(
                    v.conflict
                      ? "Сохранена конфликтующая версия"
                      : "Изменения сохранены",
                  ),
                )
                .catch((e) => setMsg(String(e)))
            }
          >
            Принять изменения из папки
          </button>
        </>
      )}
      {msg && <small role="status">{msg}</small>}
    </details>
  );
}
