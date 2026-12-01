import { profile } from "./profile";
import { MediaPanel } from "./MediaPanel";
import { useEffect } from "react";
import {
  experimental_Icon as Icon,
  experimental_SidebarNavigationIcon as AppIcon,
  experimental_useSidebarThreads as useThreads,
  experimental_useRpcQuery as useQuery,
  experimental_useRpcKeyedQuery as useKeyed,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { isAssistantApp, useAppCatalog } from "./navigation";
import { assistantContract, contract, github } from "./contract";

function GitHub() {
  const { threads } = useThreads();
  const keys = [
    ...new Set(
      threads.flatMap((t) =>
        !t.isHidden &&
        t.environment?.id &&
        (t.environment.branchName ||
          (t.environment.path && t.projectId !== "proj_personal"))
          ? [t.environment.id]
          : [],
      ),
    ),
  ];
  const q = useKeyed({
    contract: github,
    pluginId: "bb--github-pr-status",
    method: "pullRequests",
    keys,
    enabled: !!keys.length,
  });
  const repos = useQuery({ contract, method: "repositories", input: {} });
  const rows = keys.map((k) => q.data?.[k]);
  const prs = [
    ...new Map(
      rows.flatMap((row) =>
        row?.outcome === "available"
          ? [[row.pullRequest.url, row.pullRequest] as const]
          : [],
      ),
    ).values(),
  ];
  const nav = useBbNavigate();
  const states: Record<string, string> = {
    open: "Открыт",
    draft: "Черновик",
    merged: "Слит",
    closed: "Закрыт",
    passing: "проверки прошли",
    failing: "ошибка проверок",
    pending: "идут проверки",
  };
  return (
    <section className="cha-module">
      <header>
        <h2>GitHub</h2>
        <button
          className="cha-link"
          onClick={() =>
            nav.openUrl(profile.github ? "https://github.com/" + encodeURIComponent(profile.github) + "?tab=repositories" : "https://github.com/dashboard")
          }
        >
          Все проекты ↗
        </button>
      </header>
      <div className="cha-repo-grid">
        {repos.data?.map((r) => (
          <button
            key={r.url}
            className="cha-repo"
            onClick={() => nav.openUrl(r.url)}
          >
            <div>
              <Icon name="GitBranch" />
              <strong>{r.name}</strong>
            </div>
            <span>
              {"Ветка " + r.branch + (r.language ? " · " + r.language : "")}
            </span>
            <footer>
              <small>
                Обновлён{" "}
                {new Date(r.pushed).toLocaleDateString("ru-RU", {
                  day: "numeric",
                  month: "short",
                })}
              </small>
              <small aria-label={"Звёзд " + r.stars}>☆ {r.stars}</small>
            </footer>
          </button>
        ))}
      </div>
      {repos.isLoading && <p>Загрузка проектов…</p>}
      <div className="cha-caption">Pull requests в рабочих ветках BB</div>
      {prs.map((pr) => (
        <button
          key={pr.url}
          className="cha-entry"
          onClick={() => nav.openUrl(pr.url)}
        >
          <span>
            #{pr.number} {pr.title}
            <small>
              {[states[pr.state], states[pr.checks.state]]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </span>
        </button>
      ))}
      {!prs.length && (
        <p>
          {!keys.length
            ? "У открытых тредов нет рабочих веток."
            : q.isLoading
              ? "Проверяю ветки…"
              : q.error || rows.some((r) => !r || r.outcome === "unavailable")
                ? "Статус части веток недоступен."
                : "В рабочих ветках нет pull requests."}
        </p>
      )}
      {repos.error && <p>GitHub временно недоступен.</p>}
      <button
        className="cha-link"
        onClick={() => nav.openUrl("https://github.com/pulls")}
      >
        Мои pull requests ↗
      </button>
    </section>
  );
}
const when = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});
const nextLabels = { reminder: "Напоминание", departure: "Выезд", event: "В календаре", overdue: "Срок прошёл" };
const decisionLabels = { approval: "Согласовать отправку", delivery: "Проверить доставку", decision: "Ждёт решения", question: "Ответить в треде" };
function AssistantBrief({ pluginId }: { pluginId: string }) {
  const q = useQuery({ contract: assistantContract, pluginId, method: "homeBrief", input: {} });
  const next = q.data?.next;
  useEffect(() => {
    if (!next || next.kind === "overdue") return;
    const delay = Math.max(1000, Date.parse(next.at) - Date.now() + 1000);
    if (delay > 2_147_483_647) return;
    const timer = window.setTimeout(() => void q.refetch(), delay);
    return () => window.clearTimeout(timer);
  }, [next?.at, next?.kind, q.refetch]);
  if (!q.data) return <small>{q.error ? "Сводка временно недоступна" : "Загружаю сводку…"}</small>;
  const { decision, metrics } = q.data;
  return <>
    {next && <span className="cha-brief-item">
      <small>{nextLabels[next.kind]} · <time dateTime={next.at}>{when.format(new Date(next.at))} мск</time></small>
      <strong>{next.title}</strong>
    </span>}
    {decision && <span className="cha-brief-item">
      <small>{decisionLabels[decision.kind]}</small>
      <strong>{decision.title}</strong>
    </span>}
    {!next && !decision && <span className="cha-brief-item">Ближайших сроков и вопросов нет</span>}
    <span className="cha-assistant-counts">
      <small>Уведомления · {metrics.unread}</small>
      <small>Важные · {metrics.important}</small>
      <small>На согласовании · {metrics.pending}</small>
      <small>В работе · {metrics.running}</small>
    </span>
  </>;
}
export function Dashboard() {
  const catalog = useAppCatalog();
  const items = catalog?.items ?? [];
  const apps = items.filter((i) => i.pluginId && !i.isLoading && !i.isDisabled);
  const assistant = apps.find(isAssistantApp);
  const launcherApps = apps.filter((i) => i !== assistant);
  const featured = ["cha-photo-canvas/studio", "cha-workshop/studio", "cha-video-editor/studio"]
    .map(id => apps.find(item => item.id === id))
    .filter(item => item !== undefined);

  const { threads } = useThreads();
  const active = threads.filter(
    (t) => !t.isHidden && ["starting", "active", "stopping"].includes(t.status),
  ).length;
  const waiting = threads.filter(
    (t) => !t.isHidden && t.hasPendingInteraction,
  ).length;
  return (
    <div className="cha-desk">
      <hr className="cha-divider" />
      <header className="cha-app-head">
        <h2>Приложения</h2>
        {launcherApps.length > featured.length && (
          <details className="cha-more">
            <summary>Все приложения</summary>
            <div>
              {launcherApps.map((item) => (
                <button
                  key={item.id}
                  onClick={() =>
                    catalog?.actions.activate(item.id, { target: "current" })
                  }
                >
                  <AppIcon icon={item.icon} />
                  {item.label}
                </button>
              ))}
            </div>
          </details>
        )}
      </header>
      <div className="cha-apps">
        {featured.map((item) => (
          <button
            key={item.id}
            className={
              "cha-tile " +
              (item.pluginId === "cha-workshop" ? "cha-cad" : item.pluginId === "cha-video-editor" ? "cha-video" : "cha-photo")
            }
            onClick={() =>
              catalog?.actions.activate(item.id, { target: "current" })
            }
          >
            <AppIcon icon={item.icon} />
            <strong>{item.label}</strong>
          </button>
        ))}

      </div>
      {assistant ? (
        <button className="cha-assistant cha-assistant-open" onClick={() => catalog?.actions.activate(assistant.id, {target: "current"})}>
          <span className="cha-assist-symbol" aria-hidden="true"><AppIcon icon={assistant.icon} /></span>
          <span className="cha-assistant-content"><span className="cha-assistant-name">Личный ассистент</span><AssistantBrief pluginId={assistant.pluginId!} /></span>
          <Icon name="ChevronRight" aria-hidden="true" />
        </button>
      ) : <section className="cha-assistant"><h2>Личный ассистент</h2><small>Плагин не подключён</small></section>}
      <div className="cha-modules">
        <MediaPanel />
        <GitHub />
      </div>
      <div className="cha-activity">
        <span aria-hidden="true" className="cha-live-dot" />
        Треды в работе: {active}
        <span>Ожидают ответа: {waiting}</span>
      </div>
    </div>
  );
}
