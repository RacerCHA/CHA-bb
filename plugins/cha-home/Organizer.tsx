import { useState, useEffect, type FormEvent } from "react";
import { toast } from "sonner";
import {
  experimental_Icon as Icon,
  experimental_useRpcQuery as useQuery,
  experimental_useSidebarThreads as useThreads,
  experimental_ThreadActionsMenu as Menu,
  experimental_ThreadActionsContextMenu as ContextMenu,
  experimental_ThreadStatusGlyph as Glyph,
  experimental_useSidebarThreadSplit as useSplit,
  useSidebarThreadRowStatus,
  useBbNavigate,
  useSdk,
  useRpc,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { assistantContract, contract, labels, type State } from "./contract";
import { isAssistantApp, useAppCatalog } from "./navigation";
export const useOrganizer = () =>
  useQuery({ contract, method: "organizer", input: {} });
export const report = (e: unknown) =>
  toast.error(e instanceof Error ? e.message : String(e));
export function Badges({
  thread,
  project,
  state,
}: {
  thread: PluginSidebarThread;
  project?: string;
  state?: State;
}) {
  const mark = state?.marks[thread.id] ?? "neutral";
  const showProject = Boolean(state?.showProject && project);
  if (!state || (!showProject && (!state.showStatus || mark === "neutral")))
    return null;
  return (
    <small className="cha-badges">
      {showProject && <span>{project}</span>}
      {state.showStatus && mark !== "neutral" && (
        <em data-mark={mark}>{labels[mark]}</em>
      )}
    </small>
  );
}
function ThreadRow({
  thread,
  project,
  state,
  active,
  onNavigate,
}: {
  thread: PluginSidebarThread;
  project?: string;
  state?: State;
  active: boolean;
  onNavigate: () => void;
}) {
  const target = {
    ...thread,
    environment: thread.environment?.id
      ? { id: thread.environment.id, path: thread.environment.path }
      : null,
  };
  const split = useSplit(thread.id);
  const status = useSidebarThreadRowStatus(thread.id);
  const nav = useBbNavigate();
  return (
    <ContextMenu thread={target}>
      <div
        className="cha-thread"
        data-current={active}
        data-tone={state?.showStatus ? state.marks[thread.id] : undefined}
      >
        <a
          href={thread.href}
          {...split.splitProps}
          onClick={(e) => {
            if (
              e.button !== 0 ||
              e.metaKey ||
              e.ctrlKey ||
              e.shiftKey ||
              e.altKey
            )
              return;
            e.preventDefault();
            nav.toThread(thread.id);
            onNavigate();
          }}
        >
          <div className="cha-title">
            <Glyph
              indicator={thread.indicator}
              archived={thread.isArchived}
              rowStatus={status}
            />
            <span>{thread.displayTitle}</span>
          </div>
          <Badges thread={thread} project={project} state={state} />
        </a>
        <Menu
          thread={target}
          trigger={(props) => (
            <button
              {...props}
              className={["cha-icon cha-row-menu", props.className].filter(Boolean).join(" ")}
              aria-label={"Действия: " + thread.displayTitle}
            >
              <Icon name="MoreHorizontal" />
            </button>
          )}
        />
      </div>
    </ContextMenu>
  );
}
function stored(key: string) {
  try {
    return localStorage.getItem("cha-home:" + key) ?? "";
  } catch {
    return "";
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem("cha-home:" + key, value);
  } catch {
    /* Storage can be unavailable in private windows. */
  }
}
export function Organizer({
  activeThreadId,
  onNavigate,
}: PluginThreadListProps) {
  const [archive, setArchive] = useState(false);
  const [project, setProject] = useState(() => stored("project"));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState(false);
  const [folded, setFolded] = useState<string[]>(() =>
    stored("folded").split(",").filter(Boolean),
  );
  const sdk = useSdk(),
    rpc = useRpc<typeof contract>();
  const list = useThreads({
    experimental_lifecycles: archive ? ["archived"] : ["active"],
  });
  const { data: state, error } = useOrganizer();
  const hideAssistant = Boolean(state?.hideAssistantThreads && !project);
  const catalog = useAppCatalog();
  const assistant = useQuery({
    contract: assistantContract,
    pluginId: catalog?.items.find(isAssistantApp)?.pluginId ?? "cha-assistant",
    method: "homeBrief",
    input: {},
    enabled: hideAssistant,
  });
  const hiddenProject = hideAssistant ? assistant.data?.workspace : null;
  const updateProject = (id: string) => {
    setProject(id);
    save("project", id);
  };
  useEffect(() => {
    if (
      project &&
      list.status === "ready" &&
      !list.projects.some((p) => p.id === project)
    )
      updateProject("");
  }, [project, list.projects, list.status]);
  const toggle = (id: string) => {
    const next = folded.includes(id)
      ? folded.filter((k) => k !== id)
      : [...folded, id];
    setFolded(next);
    save("folded", next.join(","));
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await sdk.threadSections.create({ name: name.trim() });
      setName("");
      setCreating(false);
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };
  const threads = list.threads
    .filter(
      (t) =>
        !t.isHidden &&
        t.isArchived === archive &&
        (project ? t.projectId === project : t.projectId !== hiddenProject),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const pinOrder = state?.pinnedGroups ?? [];
  const sections = [...list.sections].sort(
    (a, b) => Number(pinOrder.includes(b.id)) - Number(pinOrder.includes(a.id)),
  );
  const projectNames = new Map(
    list.projects.map((p) => [p.id, p.isPersonal ? undefined : p.name]),
  );
  const pinned = threads
    .filter((t) => t.isPinned)
    .sort(
      (a, b) =>
        (a.pinSortKey ?? "\uffff").localeCompare(b.pinSortKey ?? "\uffff") ||
        (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0),
    );
  const groups = [
    { id: "pinned", name: "Закреплённые", items: pinned, custom: false },
    ...sections.map((s) => ({
      ...s,
      items: threads.filter((t) => !t.isPinned && t.sectionId === s.id),
      custom: true,
    })),
    {
      id: "loose",
      name: archive ? "В архиве" : "Треды",
      items: threads.filter(
        (t) => !t.isPinned && !sections.some((s) => s.id === t.sectionId),
      ),
      custom: false,
    },
  ];
  return (
    <div className="cha-organizer">
      <header>
        <select
          aria-label="Фильтр по проекту"
          value={project}
          onChange={(e) => updateProject(e.target.value)}
        >
          <option value="">{hiddenProject ? "Все, кроме ассистента" : "Все проекты"}</option>
          {list.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {projectNames.get(p.id) ?? "Без проекта"}
            </option>
          ))}
        </select>
        <button
          className="cha-icon"
          title="Создать группу"
          aria-expanded={creating}
          onClick={() => setCreating(!creating)}
        >
          <Icon name="FolderPlus" />
        </button>
        <button
          className="cha-icon"
          title="Настроить список"
          aria-expanded={options}
          onClick={() => setOptions(!options)}
        >
          <Icon name="SlidersHorizontal" />
        </button>
      </header>
      {creating && (
        <form onSubmit={create}>
          <input
            aria-label="Название группы"
            placeholder="Название группы"
            maxLength={100}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setCreating(false);
            }}
          />
          <button disabled={busy || !name.trim()}>Создать</button>
        </form>
      )}
      {options && (
        <div className="cha-options">
          <label>
            <input
              type="checkbox"
              disabled={!state}
              checked={state?.hideAssistantThreads ?? false}
              onChange={(e) =>
                void rpc.call("preference", { key: "hideAssistantThreads", value: e.target.checked }).catch(report)
              }
            />
            Скрыть треды ассистента
          </label>
          {(["showProject", "showStatus"] as const).map((key, i) => (
            <label key={key}>
              <input
                type="checkbox"
                disabled={!state}
                checked={state?.[key] ?? false}
                onChange={(e) =>
                  void rpc
                    .call("preference", { key, value: e.target.checked })
                    .catch(report)
                }
              />
              {["Показывать проект", "Показывать актуальность"][i]}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={archive}
              onChange={(e) => setArchive(e.target.checked)}
            />
            Открыть архив
          </label>
        </div>
      )}
      {error && <p role="alert">Не удалось загрузить пометки.</p>}
      {hideAssistant && !hiddenProject && (assistant.error || assistant.data) && (
        <p role="status">{assistant.error
          ? "Не удалось определить проект ассистента. Показаны все проекты."
          : "Для фильтра выбери проект в настройках личного ассистента."}</p>
      )}
      {list.status === "error" && (
        <p role="alert">Не удалось загрузить треды.</p>
      )}
      {groups.map((g) => {
        if (!g.custom && !g.items.length) return null;
        const pin = pinOrder.includes(g.id);
        return (
          <section key={g.id} className="cha-group">
            <header>
              <button
                className="cha-group-name"
                aria-expanded={!folded.includes(g.id)}
                onClick={() => toggle(g.id)}
              >
                <Icon
                  name={folded.includes(g.id) ? "ChevronRight" : "ChevronDown"}
                />
                {g.name}
                <small>{g.items.length}</small>
              </button>
              {g.custom && (
                <button
                  className="cha-icon"
                  title={
                    (pin ? "Открепить" : "Закрепить") + " группу " + g.name
                  }
                  aria-pressed={pin}
                  onClick={() =>
                    void rpc
                      .call("pinGroup", { id: g.id, pinned: !pin })
                      .catch(report)
                  }
                >
                  <Icon name={pin ? "PinOff" : "Pin"} />
                </button>
              )}
            </header>
            {!folded.includes(g.id) &&
              (g.items.length ? (
                g.items.map((t) => (
                  <ThreadRow
                    key={t.id}
                    thread={t}
                    project={projectNames.get(t.projectId)}
                    active={t.id === activeThreadId}
                    state={state}
                    onNavigate={onNavigate}
                  />
                ))
              ) : (
                <small className="cha-empty">Нет тредов</small>
              ))}
          </section>
        );
      })}
      {list.status === "ready" && !threads.length && (
        <p>По этому фильтру тредов нет.</p>
      )}
      {archive && list.experimental_archived?.hasNextPage && (
        <button
          onClick={() =>
            void list.experimental_archived?.fetchNextPage().catch(report)
          }
        >
          Показать ещё
        </button>
      )}
    </div>
  );
}
