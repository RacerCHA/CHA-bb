import { StudioIcon as Icon } from "./studio-icons";
import React, { useEffect, useState } from "react";
import { ThreadChat, useBbContext } from "@get-bb/plugin-sdk/app";
import { post, request } from "./client";
import type { Project } from "./model";
export function Chat({
  project,
  refresh,
}: {
  project: Project;
  refresh: () => Promise<void>;
}) {
  const { projectId } = useBbContext(),
    [targets, setTargets] = useState<
      { id: string; name: string; kind: string }[]
    >([]);
  const [bbProject, setTarget] = useState(projectId || ""),
    [text, setText] = useState(
      () => sessionStorage.getItem("cha-ve-draft-" + project.id) || "",
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (!project.thread)
      request<typeof targets>("/hosts")
        .then((rows) => {
          if (live) {
            setTargets(rows);
            setTarget(
              (t) =>
                t ||
                rows.find((p) => p.kind === "personal")?.id ||
                rows[0]?.id ||
                "",
            );
          }
        })
        .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [project.thread]);
  if (project.thread)
    return (
      <div className="ve-nativechat">
        {text && (
          <form
            className="ve-startchat"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              setBusy(true);
              setError("");
              try {
                await post("/chat/continue", {
                  id: project.id,
                  prompt: text,
                  revision: project.revision,
                });
                sessionStorage.removeItem("cha-ve-draft-" + project.id);
                setText("");
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Задание из сценария
              <textarea
                value={text}
                maxLength={24000}
                onChange={(e) => {
                  setText(e.target.value);
                  sessionStorage.setItem(
                    "cha-ve-draft-" + project.id,
                    e.target.value,
                  );
                }}
              />
            </label>
            <button disabled={busy || !text.trim()}>
              Передать в этот тред
            </button>
            <button
              type="button"
              onClick={() => {
                sessionStorage.removeItem("cha-ve-draft-" + project.id);
                setText("");
              }}
            >
              Убрать черновик
            </button>
            {error && <p role="alert">{error}</p>}
          </form>
        )}
        <ThreadChat
          threadId={project.thread}
          variant="compact"
          layout="contained"
        />
      </div>
    );
  return (
    <form
      className="ve-startchat"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError("");
        try {
          await post("/chat", { id: project.id, bbProject, prompt: text });
          sessionStorage.removeItem("cha-ve-draft-" + project.id);
          await refresh();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Проект BB для треда
        <select
          required
          value={bbProject}
          onChange={(e) => setTarget(e.target.value)}
        >
          {targets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Задача
        <textarea
          required
          maxLength={24000}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            sessionStorage.setItem(
              "cha-ve-draft-" + project.id,
              e.target.value,
            );
          }}
          placeholder="Например, собери минутный тизер из интервью. Сохрани голос на перебивках."
        />
      </label>
      <button
        className="ve-primary"
        disabled={busy || !text.trim() || !bbProject}
      >
        {busy ? "Открытие треда…" : "Передать задачу"}
        <Icon name="ArrowUpRight" />
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
