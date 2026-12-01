import React, { useEffect, useState } from "react";
import { api, asset, err, json, post } from "./client";
import type { Tile } from "./types";
export function Gallery({
  open,
  library,
}: {
  open: (id: string) => void;
  library: () => void;
}) {
  const [tiles, setTiles] = useState<Tile[] | null>(null),
    [error, setError] = useState(""),
    [filter, setFilter] = useState("");
  const [create, setCreate] = useState(false),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(""),
    [brief, setBrief] = useState(""),
    [profile, setProfile] = useState("general");
  async function load() {
    setError("");
    try {
      setTiles(await json(api + "/projects"));
    } catch (e) {
      setError(err(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const visible = (tiles || [])
    .filter((p) =>
      p.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt),
    );
  async function pin(p: Tile) {
    try {
      await post(api + "/pin", { id: p.id, value: !p.pinned });
      await load();
    } catch (e) {
      setError(err(e));
    }
  }
  return (
    <main className="cw cw-gallery">
      <header className="cw-pagehead">
        <h1>
          Мастерская<span>{tiles?.length ?? ""}</span>
        </h1>
        <div className="cw-actions">
          <button onClick={library}>Библиотека референсов</button>
          <button className="cw-primary" onClick={() => setCreate(true)}>
            ＋ Новый проект
          </button>
        </div>
      </header>
      {error && (
        <div role="alert">
          {error} <button onClick={load}>Повторить</button>
        </div>
      )}
      {create && (
        <form
          className="cw-new"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const p = await post(api + "/project", {
                name,
                description: brief,
                profile,
              });
              open(p.id);
            } catch (e) {
              setError(err(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Название
            <input
              autoFocus
              required
              maxLength={160}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Техническое задание
            <textarea
              maxLength={20000}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          <label>
            Профиль
            <select
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
            >
              <option value="general">Общий</option>
              <option value="cockpit">Мой кокпит</option>
            </select>
          </label>
          <div className="cw-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => setCreate(false)}
            >
              Отмена
            </button>
            <button className="cw-primary" disabled={busy || !name.trim()}>
              Создать проект
            </button>
          </div>
        </form>
      )}
      <div className="cw-filter">
        <input
          aria-label="Поиск проектов"
          type="search"
          placeholder="Найти проект…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      {tiles === null && !error ? (
        <p>Загрузка проектов…</p>
      ) : (
        <div className="cw-tiles">
          {visible.map((p, index) => (
            <article key={p.id} className="cw-tile">
              <button className="cw-open" onClick={() => open(p.id)}>
                <div className="cw-cover">
                  {p.cover ? (
                    <img
                      loading={index < 4 ? "eager" : "lazy"}
                      src={asset(p.id, p.latestRevision, p.cover)}
                      alt={p.cover.title || p.name}
                    />
                  ) : (
                    <span>Без изображения</span>
                  )}
                </div>
                <div className="cw-tiletext">
                  <small>
                    {p.profile === "cockpit" ? "Кокпит" : "Общий проект"}
                  </small>
                  <h2>{p.name}</h2>
                  <p>
                    {p.number
                      ? "Ревизия " + p.number + " · Объектов " + p.parts
                      : "До первой модели"}
                  </p>
                </div>
              </button>
              <button
                className="cw-pin"
                title={p.pinned ? "Открепить проект" : "Закрепить проект"}
                aria-label={(p.pinned ? "Открепить " : "Закрепить ") + p.name}
                aria-pressed={p.pinned}
                onClick={() => pin(p)}
              >
                {p.pinned ? "★" : "☆"}
              </button>
            </article>
          ))}
        </div>
      )}
      {tiles && !visible.length && (
        <p>
          {filter ? "Проекты не найдены" : "Создайте первый проект мастерской."}
        </p>
      )}
    </main>
  );
}
