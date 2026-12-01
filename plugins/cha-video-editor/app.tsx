import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
} from "@get-bb/plugin-sdk/app";
import { Chat } from "./Chat";
import Editor from "./Editor";
import { Projects } from "./Projects";
import { request, post, uploadFile } from "./client";
import type { Project, Job, Operation } from "./model";
import "./studio.css";
import "./workspace.css";
type View = Project & {
  variants: { id: string; title: string }[];
  imports: { id: string; name: string; state: string; error?: string }[];
};
type Focus = {
  effect?: string | null;
  transition?: string | null;
  frame: number;
  clip: string | null;
  track: string | null;
  media: string | null;
};
function Workspace({
  id,
  back,
  open,
}: {
  id: string;
  back: () => void;
  open: (id: string) => void;
}) {
  const [p, setP] = useState<View | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState("");
  const [ignored, setIgnored] = useState<Set<string>>(() => new Set());
  const inflight = useRef(false),
    seq = useRef(0),
    alive = useRef(true);
  const loaded = useRef<View | null>(null);
  const refresh = useCallback(async () => {
    const n = ++seq.current,
      previous = loaded.current;
    const query = new URLSearchParams({ id });
    if (previous?.id === id)
      query.set("knownRevision", String(previous.revision));
    const snapshot = await request<
      Omit<View, "timeline" | "media"> &
        Partial<Pick<View, "timeline" | "media">>
    >("/project?" + query);
    if (!alive.current || seq.current !== n) return;
    const next =
      snapshot.timeline && snapshot.media
        ? { ...snapshot, timeline: snapshot.timeline, media: snapshot.media }
        : previous?.id === id && previous.revision === snapshot.revision
          ? { ...previous, ...snapshot }
          : null;
    if (next) {
      loaded.current = next;
      setP(next);
    }
  }, [id]);
  const safeRefresh = useCallback(() => {
    refresh().catch((e) => alive.current && setError(e.message));
  }, [refresh]);
  useRealtime(
    "project",
    useCallback(
      (event: unknown) => {
        if ((event as { id?: string })?.id === id) safeRefresh();
      },
      [id, safeRefresh],
    ),
  );
  useEffect(() => {
    alive.current = true;
    safeRefresh();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") safeRefresh();
    }, 7000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [safeRefresh]);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const onFocusChange = useCallback(
    (focus: Focus) => {
      clearTimeout(focusTimer.current);
      focusTimer.current = setTimeout(() => {
        post("/focus", { id, focus }).catch(() => {});
      }, 140);
    },
    [id],
  );
  useEffect(() => () => clearTimeout(focusTimer.current), [id]);
  async function change(fn: () => Promise<unknown>) {
    if (inflight.current) throw Error("Дождитесь сохранения текущей правки");
    inflight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      safeRefresh();
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      inflight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const edit = (ops: Operation[]) =>
    change(() => post("/edit", { id, revision: p!.revision, operations: ops }));
  const history = (mode: "undo" | "redo") =>
    change(() => post("/history", { id, revision: p!.revision, mode }));
  const render = (format: Job["format"]) =>
    change(() => post("/export", { id, revision: p!.revision, format }));
  async function upload(files: File[]) {
    await change(async () => {
      try {
        for (const file of files) {
          await uploadFile(id, file, (n) =>
            setUploading(file.name + " · " + Math.round(n * 100) + " %"),
          );
        }
      } finally {
        setUploading("");
      }
    });
  }
  const issues =
    p?.imports.filter((i) => i.state === "failed" && !ignored.has(i.id)) ?? [];
  const loading = p?.imports.filter((i) => i.state !== "failed") ?? [];
  return (
    <div className="ve-shell">
      {error && (
        <div className="ve-banner" role="alert">
          <span>{error}</span>
          <button onClick={() => setError("")}>Закрыть</button>
        </div>
      )}
      {!!issues.length && (
        <div className="ve-banner" role="alert">
          <span>
            {issues[0].name} · {issues[0].error}
          </span>
          <button
            onClick={() => setIgnored((s) => new Set([...s, issues[0].id]))}
          >
            Скрыть
          </button>
        </div>
      )}
      {(uploading || loading.length > 0) && (
        <div className="ve-transfer" role="status">
          {uploading
            ? "Загрузка · " + uploading
            : "Подготовка прокси · " + loading.map((r) => r.name).join(", ")}
          {loading.filter(i=>i.state==="uploading"||i.state==="queued").map(i=><button key={i.id} title={i.name} onClick={async()=>{try{await post("/abort-upload",{project:id,upload:i.id});await refresh();}catch(e){setError(String(e));}}}>Отменить загрузку · {i.name}</button>)}
        </div>
      )}
      {!!p?.variants.length && (
        <div className="ve-variants">
          <span>Версии монтажа</span>
          {p.variants.map((v) => (
            <button key={v.id} onClick={() => open(v.id)}>
              {v.title} ↗
            </button>
          ))}
        </div>
      )}
      {p ? (
        <Editor
          refresh={refresh}
          project={p}
          edit={edit}
          history={history}
          upload={upload}
          render={render}
          back={back}
          busy={busy}
          onFocusChange={onFocusChange}
          chat={<Chat project={p} refresh={refresh} />}
        />
      ) : (
        <div className="ve-loading">
          <button onClick={back}>‹ Проекты</button>
          <p>{error ? "Не удалось открыть проект" : "Открытие проекта…"}</p>
          <button onClick={safeRefresh}>Обновить</button>
        </div>
      )}
    </div>
  );
}
function Panel({ subPath }: { subPath: string }) {
  const nav = useBbNavigate();
  const go = (subPath: string) => nav.toPluginPanel("studio", { subPath });
  const id = /^edit\/([a-fA-F0-9-]{36})$/.exec(subPath)?.[1];
  return id ? (
    <Workspace
      key={id}
      id={id}
      back={() => go("")}
      open={(v) => go("edit/" + v)}
    />
  ) : (
    <Projects open={(id) => go("edit/" + id)} />
  );
}
export default definePluginApp((app) =>
  app.slots.navPanel({
    id: "studio",
    title: "CHA-Video-Editor",
    path: "studio",
    icon: "Film",
    component: Panel,
  }),
);
