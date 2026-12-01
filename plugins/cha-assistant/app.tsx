import {
  TelegramChat,
  TelegramMarkdown,
  TelegramText,
} from "./telegram-display";
import { useState, useRef, useEffect, type ReactNode } from "react";
import {
  definePluginApp,
  type PluginMessageDirectiveProps,
  type PluginPendingInteractionProps,
  useRpc,
  useBbNavigate,
  experimental_useRpcQuery as query,
} from "@get-bb/plugin-sdk/app";
import { contract, laneNames, type Lane, type State } from "./contract";
import { Glyph as Icon } from "./icons";
import { Month, mskDay, time } from "./calendar";
import { Mast } from "./visuals";
import {
  ComposerAssistant,
  CompactAssistant,
  rememberNewChatReturn,
} from "./composer-routing";
import { Drafts } from "./draft-review";
import { Day } from "./dayboard";
import { Finances, Planner } from "./life-ui";
import "./style.css";
import "./surface.css";
import "./dayboard.css";

const panes = {
  day: "Сегодня",
  calendar: "Календарь",
  planner: "Личный план",
  finance: "Финансы",
  drafts: "Согласование",
  memory: "Память",
  settings: "Настройки",
} as const;
type Pane = keyof typeof panes;
const statuses: Record<string, string> = {
  queued: "В очереди",
  starting: "Запускается",
  running: "В работе",
  done: "Готово",
  error: "Нужно внимание",
  waiting: "Ждёт ответа",
  closed: "Закрыт",
  pending: "На согласовании",
  sent: "Отправлено",
  sending: "Отправляется",
  unknown: "Проверь доставку вручную",
  rejected: "Отклонено",
};
type Act = (f: () => Promise<unknown>, success?: string) => Promise<void>;
function Heading({
  children,
  extra,
}: {
  children: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <header className="pa-line">
      <h2>{children}</h2>
      {extra}
    </header>
  );
}
function HandoffCard({ attributes, message }: PluginMessageDirectiveProps) {
  const nav = useBbNavigate();
  const q = query({
    contract,
    method: "handoff",
    input: { origin: message.threadId, id: attributes.id || "missing" },
  });
  const j = q.data;
  if (!j)
    return (
      <small className="pa-handoff-loading">
        {q.error || q.data === null
          ? "Поручение недоступно в этом разговоре"
          : "Открываю поручение…"}
      </small>
    );
  return (
    <section className="pa-handoff" data-status={j.status}>
      <header>
        <strong>Личный ассистент</strong>
        <small>{statuses[j.status] || j.status}</small>
      </header>
      <b>
        <TelegramText text={j.title} />
      </b>
      {j.result && <TelegramMarkdown content={j.result} />}
      {j.thread && (
        <button onClick={() => nav.toThread(j.thread!)}>
          Открыть рабочий тред ↗
        </button>
      )}
    </section>
  );
}
function Memory({ s, act }: { s: State; act: Act }) {
  const rpc = useRpc<typeof contract>(),
    [name, n] = useState(""),
    [value, v] = useState("");
  return (
    <section className="pa-section">
      <Heading>Что ассистент знает обо мне</Heading>
      <form
        className="pa-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await rpc.call("remember", {
              name,
              value,
              source: "владелец · ручная запись",
            });
            n("");
            v("");
          }, "Сохранено");
        }}
      >
        <label>
          Факт или предпочтение
          <input
            required
            value={name}
            onChange={(e) => n(e.target.value)}
            maxLength={140}
          />
        </label>
        <label>
          Значение
          <input
            required
            value={value}
            onChange={(e) => v(e.target.value)}
            maxLength={1800}
          />
        </label>
        <button>Запомнить</button>
      </form>
      {s.memory.map((f) => (
        <article className="pa-item" key={f.name}>
          <div className="pa-line">
            <b>{f.name}</b>
            <button
              onClick={() => act(() => rpc.call("forget", { name: f.name }))}
            >
              Забыть
            </button>
          </div>
          <p>
            <TelegramText text={f.value} />
          </p>
          <small>
            <TelegramText text={f.source} />
          </small>
        </article>
      ))}
    </section>
  );
}
function Preferences({ s, act }: { s: State; act: Act }) {
  const rpc = useRpc<typeof contract>(),
    [p, set] = useState(s.settings),
    [chats, list] = useState<{ id: string; name: string; username?: string }[]>(
      [],
    ),
    models = query({ contract, method: "models", input: {} });
  return (
    <div className="pa-columns">
      <form
        className="pa-form pa-section"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => rpc.call("save", p), "Настройки сохранены");
        }}
      >
        <h2>Модели и расписание</h2>
        {Object.entries(laneNames).map(([key, name]) => (
          <label key={key}>
            {name}
            <select
              value={p.models[key as Lane]}
              onChange={(e) =>
                set({ ...p, models: { ...p.models, [key]: e.target.value } })
              }
            >
              {[
                ...new Set([p.models[key as Lane], ...(models.data || [])]),
              ].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
        ))}
        <label className="pa-check">
          <input
            type="checkbox"
            checked={p.automatic}
            onChange={(e) => set({ ...p, automatic: e.target.checked })}
          />
          Фоновый разбор переписки и утренняя сводка
        </label>
        <label>
          Утренняя сводка по Москве, не раньше
          <input
            required
            type="time"
            value={p.morning}
            onChange={(e) => set({ ...p, morning: e.target.value })}
          />
        </label>
        <strong>Тихие часы · 23:00–07:30 МСК</strong>
        <label className="pa-check">
          <input
            type="checkbox"
            checked={p.adaptiveWake}
            onChange={(e) => set({ ...p, adaptiveWake: e.target.checked })}
          />
          Дать выспаться после поздней активности
        </label>
        <small>
          В свободное утро сводка подождёт восемь часов после последней
          активности, максимум до 11:30.
        </small>
        <label>
          Интервал проверки, минуты
          <input
            required
            type="number"
            min={5}
            max={1440}
            value={p.scanMinutes}
            onChange={(e) => set({ ...p, scanMinutes: Number(e.target.value) })}
          />
        </label>
        <label>
          Откуда обычно выезжаю
          <input
            value={p.home}
            onChange={(e) => set({ ...p, home: e.target.value })}
          />
        </label>
        <label>
          Запас перед сменой, минуты
          <input
            type="number"
            min={0}
            max={180}
            value={p.buffer}
            onChange={(e) => set({ ...p, buffer: Number(e.target.value) })}
          />
        </label>
        <label className="pa-check">
          <input
            type="checkbox"
            checked={p.awakeOnAC}
            onChange={(e) => set({ ...p, awakeOnAC: e.target.checked })}
          />
          Держать Mac активным при питании от сети
        </label>
        <fieldset className="pa-signature-settings">
          <legend>Исходящие в Telegram</legend>
          <label className="pa-check">
            <input
              type="checkbox"
              role="switch"
              checked={p.signTelegram}
              onChange={(e) => set({ ...p, signTelegram: e.target.checked })}
            />
            Подписываться ассистентом
          </label>
          <label>
            Текст подписи
            <input
              value={p.telegramSignature}
              maxLength={300}
              required
              onChange={(e) => set({ ...p, telegramSignature: e.target.value })}
            />
          </label>
          {p.signTelegram && p.telegramSignature && (
            <em>{p.telegramSignature}</em>
          )}
        </fieldset>
        <label>
          Мои правила
          <textarea
            rows={3}
            value={p.rules}
            maxLength={5000}
            onChange={(e) => set({ ...p, rules: e.target.value })}
          />
        </label>
        <div>
          <b>Рабочие чаты для фоновой проверки</b>
          <p>
            {p.watches.length ? (
              <>
                Выбрано ·{" "}
                {p.watches.map((id, i) => (
                  <span key={id}>
                    {i > 0 ? ", " : ""}
                    <TelegramChat
                      id={id}
                      name={chats.find((c) => c.id === id)?.name}
                    />
                  </span>
                ))}
              </>
            ) : (
              "Чаты пока не выбраны."
            )}
          </p>
          <button
            type="button"
            disabled={!s.accounts.telegram}
            onClick={() => act(async () => list(await rpc.call("chats", {})))}
          >
            Выбрать из Telegram
          </button>
          {chats.map((c) => (
            <label className="pa-check" key={c.id}>
              <input
                type="checkbox"
                checked={p.watches.includes(c.id)}
                onChange={(e) =>
                  set({
                    ...p,
                    watches: e.target.checked
                      ? [...p.watches, c.id]
                      : p.watches.filter((id) => id !== c.id),
                  })
                }
              />
              <TelegramChat id={c.id} name={c.name} username={c.username} />
            </label>
          ))}
        </div>
        <button className="pa-primary">Сохранить настройки</button>
      </form>
      <section className="pa-section">
        <Heading>Подключения BB</Heading>
        {[
          ["Telegram", s.accounts.telegram ? "Личный аккаунт" : ""],
          ["Gmail", s.accounts.gmail],
          ["Google Calendar", s.accounts.calendar ? "Доступен" : ""],
          ["Google Диск и редакторы", s.accounts.drive ? "Диск доступен" : ""],
        ].map(([name, value]) => (
          <div className="pa-item" key={name}>
            <b>{name}</b>{" "}
            <small>
              {value ||
                (s.accounts.checked ? "Нет доступа" : "Ожидает проверки")}
            </small>
          </div>
        ))}
        <button
          onClick={() =>
            act(
              () => rpc.call("checkConnections", {}),
              "Проверка подключений завершена",
            )
          }
        >
          Проверить подключения
        </button>
        <button
          onClick={() => act(() => rpc.call("sync", {}), "Данные обновлены")}
        >
          Обновить данные
        </button>
        <div className="pa-item">
          <b>Подтверждение отправки</b>
          <p>
            Личный бот · {s.accounts.bot ? "Привязан" : "Не настроен"}
            <br />В BB отправка подтверждается в два нажатия.
          </p>
          {!s.accounts.telegram && (
            <button
              onClick={() =>
                act(
                  () => rpc.call("telegramWizard", { bot: false }),
                  "Открыта настройка Telegram",
                )
              }
            >
              Подключить Telegram
            </button>
          )}
          {!s.accounts.bot && (
            <button
              onClick={() =>
                act(
                  () => rpc.call("telegramWizard", { bot: true }),
                  "Открыта настройка бота в Telegram-коннекторе",
                )
              }
            >
              Настроить бота
            </button>
          )}
        </div>
        {Object.entries(s.health).map(([k, v]) => (
          <p className="pa-late" key={k}>
            <TelegramText text={k} /> · <TelegramText text={v} />
          </p>
        ))}
      </section>
    </div>
  );
}
function Page({ subPath }: { subPath: string }) {
  const personal = query({ contract, method: "life", input: {} });
  const q = query({ contract, method: "overview", input: {} }),
    nav = useBbNavigate(),
    [feedback, show] = useState(""),
    s = q.data;
  const rpc = useRpc<typeof contract>(),
    [activity, showActivity] = useState(false);
  const lastInteraction = useRef(0);
  const touched = (e: { isTrusted: boolean }) => {
    if (e.isTrusted && Date.now() - lastInteraction.current >= 60000) {
      lastInteraction.current = Date.now();
      void rpc.call("activity", {}).catch(() => {});
    }
  };
  const go = (p: Pane, item?: string) =>
    nav.toPluginPanel("desk", {
      subPath: p === "day" ? "" : item ? p + "/" + item : p,
    });
  const [section, selected] = subPath.split("/");
  const pane: Pane = Object.hasOwn(panes, section) ? (section as Pane) : "day";
  const act: Act = async (fn, message) => {
    try {
      await fn();
      if (message) show(message);
    } catch (e) {
      show(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    if (feedback) {
      const t = setTimeout(() => show(""), 8000);
      return () => clearTimeout(t);
    }
  }, [feedback]);
  if (!s)
    return (
      <main className="pa">
        <p>
          {q.error
            ? "Не удалось открыть ассистент. " + q.error
            : "Открываю рабочий день…"}
        </p>
      </main>
    );
  return (
    <main
      className="pa"
      onPointerDownCapture={touched}
      onKeyDownCapture={touched}
    >
      <div className="pa-wrap">
        <Mast
          title={panes[pane]}
          state={s}
          today={pane === "day"}
          openCalendar={(day) => go("calendar", day)}
          onCompose={() => {
            rememberNewChatReturn(null);
            if (s.workspace)
              nav.toCompose({ projectId: s.workspace, focusPrompt: true });
            else
              nav.toCompose({
                initialPrompt: "@ассистент ",
                focusPrompt: true,
              });
          }}
          rest={!!personal.data?.rest}
          activity={() => showActivity(!activity)}
          toggle={() =>
            act(
              () =>
                rpc.call("dayMode", {
                  day: mskDay(new Date()),
                  rest: !personal.data?.rest,
                }),
              personal.data?.rest ? "Обычный день" : "День отдыха включён",
            )
          }
        />
        {activity && (
          <div className="pa-activity-pop">
            <b>Фоновая работа</b>
            <small>
              {s.lastTick
                ? "Последняя проверка в " +
                  time(new Date(s.lastTick).toISOString()) +
                  " МСК"
                : "Ожидание первой проверки"}
            </small>
            {s.sleep.quiet && (
              <p>
                До {time(new Date(s.sleep.wake).toISOString())} МСК ·{" "}
                {s.sleep.reason}
              </p>
            )}
            {s.background.map((x) => (
              <p key={x}>
                <TelegramText text={x} />
              </p>
            ))}
            {s.jobs
              .filter((j) => ["running", "starting"].includes(j.status))
              .map((j) => (
                <button
                  key={j.id}
                  onClick={() => j.thread && nav.toThread(j.thread)}
                >
                  {j.title}
                </button>
              ))}
            {!s.metrics.running && <p>Активных процессов нет.</p>}
          </div>
        )}
        <nav aria-label="Разделы ассистента">
          {(Object.keys(panes) as Pane[]).map((p) => (
            <button
              aria-current={p === pane ? "page" : undefined}
              key={p}
              onClick={() => go(p)}
            >
              <Icon
                name={
                  (
                    {
                      day: "Sun",
                      calendar: "CalendarDays",
                      planner: "Compass",
                      finance: "Wallet",
                      drafts: "Send",
                      memory: "BookOpen",
                      settings: "SlidersHorizontal",
                    } as const
                  )[p]
                }
              />
              {panes[p]}
              {p === "drafts" && s.metrics.pending > 0
                ? " · " + s.metrics.pending
                : ""}
            </button>
          ))}
        </nav>
        {feedback && (
          <div className="pa-feedback" role="status">
            {feedback}
            <button aria-label="Скрыть сообщение" onClick={() => show("")}>
              ×
            </button>
          </div>
        )}
        {pane === "day" && (
          <>
            <Day
              s={s}
              life={personal.data}
              lifeFailed={!!personal.error}
              renderDraft={(id) => (
                <Drafts key={id} s={s} act={act} selected={id} inline />
              )}
              act={act}
              go={go}
            />
          </>
        )}
        {pane === "planner" && personal.data && (
          <Planner s={personal.data} act={act} />
        )}{" "}
        {pane === "finance" && personal.data && (
          <Finances s={personal.data} act={act} />
        )}
        {(pane === "planner" || pane === "finance") && !personal.data && (
          <p>
            {personal.error
              ? String(personal.error)
              : "Загружаю личные записи…"}
          </p>
        )}
        {pane === "calendar" && (
          <>
            <Month
              key={selected || "today"}
              s={s}
              initialDay={selected}
              onRefresh={
                s.accounts.calendar
                  ? () =>
                      act(
                        () => rpc.call("refreshCalendar", {}),
                        "Календарь обновлён",
                      )
                  : undefined
              }
            />
            <small>
              Europe/Moscow ·{" "}
              {s.accounts.calendar
                ? "Основной Google Calendar · BB"
                : "Доступ к Google Calendar · см. Подключения BB"}
            </small>
          </>
        )}
        {pane === "drafts" && <Drafts s={s} act={act} selected={selected} />}{" "}
        {pane === "memory" && <Memory s={s} act={act} />}{" "}
        {pane === "settings" && <Preferences s={s} act={act} />}
      </div>
    </main>
  );
}
function ReadMaterialLink({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const { url, label, chatName, purpose } = interaction.payload as {
    url: string;
    label: string;
    chatName: string;
    purpose: string;
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(allow: boolean) {
    setBusy(true);
    try {
      if (allow) await submit(true);
      else await cancel();
    } catch {
      setError("Не удалось сохранить ответ. Попробуй ещё раз.");
      setBusy(false);
    }
  }
  return (
    <section className="cha-material-consent" aria-label="Чтение ссылки">
      <strong>Прочитать ссылку из «{chatName}»?</strong>
      <p>{purpose}</p>
      {label && label !== url && <small>Подпись в сообщении · {label}</small>}
      <code dir="ltr">{url}</code>
      <small>При открытии сайт может зарегистрировать просмотр.</small>
      <div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide(false)}
        >
          Пропустить
        </button>
        <button type="button" disabled={busy} onClick={() => void decide(true)}>
          Прочитать один раз
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: "read-material-link",
    component: ReadMaterialLink,
  });
  app.composer.customize({
    id: "assistant-mode",
    scopes: ["thread", "new-thread"],
    actions: [{ id: "assistant", component: ComposerAssistant }],
    banners: [
      { id: "assistant-compact", chrome: "bare", component: CompactAssistant },
    ],
  });
  app.slots.messageDirective({
    id: "assistant-handoff",
    component: HandoffCard,
  });
  app.slots.navPanel({
    id: "desk",
    title: "Личный ассистент",
    icon: "CalendarCheck",
    path: "desk",
    component: Page,
  });
});
