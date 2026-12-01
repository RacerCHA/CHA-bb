import React, { useEffect, useState } from "react";
import { ThreadChat, useBbContext } from "@get-bb/plugin-sdk/app";
import { api, json, post, err } from "./client";
import type { Workspace } from "./types";
export function Agent({
  ws,
  selected,
  refresh,
}: {
  ws: Workspace;
  selected: string[];
  refresh: () => Promise<void>;
}) {
  const ctx = useBbContext(),
    [projects, setProjects] = useState<{ id: string; name: string }[]>([]),
    [bbProject, setProject] = useState(""),
    [prompt, setPrompt] = useState(
      () => sessionStorage.getItem("cha-workshop-task-" + ws.project.id) || "",
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (!ws.thread)
      json(api + "/bb-projects?p=" + encodeURIComponent(ws.project.id))
        .then((rows) => {
          if (!live) return;
          setProjects(rows);
          setProject(
            rows.find((p: { match: number }) => p.match > 0)?.id ||
              ctx.projectId ||
              "",
          );
        })
        .catch((e) => live && setError(err(e)));
    return () => {
      live = false;
    };
  }, [ctx.projectId, ws.thread, ws.project.id]);
  if (ws.thread)
    return (
      <div className="cw-chat">
        <ThreadChat threadId={ws.thread} variant="compact" layout="contained" />
      </div>
    );
  return (
    <form
      className="cw-inside"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await post(api + "/chat", {
            id: ws.project.id,
            bbProject,
            prompt,
            r: ws.revision?.id ?? null,
            selected,
          });
          sessionStorage.removeItem("cha-workshop-task-" + ws.project.id);
          await refresh();
        } catch (e) {
          setError(err(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Проект BB для треда
        <select
          value={bbProject}
          onChange={(e) => setProject(e.target.value)}
          required
        >
          <option value="">Выбрать проект BB</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Задача агенту
        <textarea
          required
          value={prompt}
          maxLength={20000}
          onChange={(e) => {
            setPrompt(e.target.value);
            sessionStorage.setItem(
              "cha-workshop-task-" + ws.project.id,
              e.target.value,
            );
          }}
          placeholder={
            ws.revision
              ? "Что изменить в детали?"
              : "Какую деталь спроектировать?"
          }
        />
      </label>
      {!!selected.length && <p>Выбрано: {selected.join(", ")}</p>}
      <button
        className="cw-primary"
        disabled={busy || !bbProject || !prompt.trim()}
      >
        {busy ? "Открытие…" : "Начать чат"}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
