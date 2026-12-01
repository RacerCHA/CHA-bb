import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  apiRoot,
  type ConnectionView,
  type Network,
  type CheckState,
} from "./connection-model";
import { channels } from "./model";
const labels: Record<CheckState, string> = {
  owner: "Нужен владелец канала",
  ready: "Права подтверждены",
  setup: "Нет OAuth-клиента",
  login: "Требуется вход",
  limited: "Есть ограничения",
  reconnect: "Повторите вход",
  mismatch: "Другой аккаунт",
  error: "Ошибка проверки",
  unchecked: "Ожидает проверки",
};
const format = {
  youtube: "youtube",
  instagram: "story",
  telegram: "telegram",
  tiktok: "tiktok",
};
const when = (at: string) =>
  new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Europe/Moscow",
  }).format(new Date(at)) + " МСК";
async function request(path: string, data: unknown = {}) {
  const r = await fetch(apiRoot + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: data instanceof File ? data : JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok)
    throw Error(
      typeof v.error === "string" ? v.error : "BB · ошибка " + r.status,
    );
  return v;
}
function ClientForm({
  n,
  done,
  callback,
}: {
  n: Network;
  done: () => Promise<void>;
  callback?: string;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      data = new FormData(form);
    setBusy(true);
    setError("");
    try {
      if (n === "youtube") {
        const file = data.get("client");
        if (!(file instanceof File) || !file.size || file.size > 65536)
          throw Error("Выберите JSON клиента Google до 64 КБ.");
        await request("/oauth/youtube/client", file);
      } else {
        await request("/oauth/client", {
          mode: data.get("mode") || n,
          id: data.get("id"),
          secret: data.get("secret"),
          ...(n === "tiktok" ? { audited: data.has("audited") } : {}),
        });
      }
      form.reset();
      await done();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="pub-connect-form" onSubmit={save}>
      <p>
        Зарегистрируйте этот адрес возврата в настройках приложения площадки.
      </p>
      <code>{callback}</code>
      {n === "youtube" ? (
        <label>
          JSON клиента Google · Web application
          <input
            type="file"
            name="client"
            accept=".json,application/json"
            required
          />
        </label>
      ) : (
        <>
          {n === "instagram" && (
            <label>
              Способ входа
              <select name="mode">
                <option value="instagram">Instagram Login</option>
                <option value="facebook">
                  Facebook Login · связанная страница
                </option>
              </select>
            </label>
          )}
          <label>
            {n === "tiktok" ? "Client Key" : "App ID"}
            <input name="id" required autoComplete="off" />
          </label>
          <label>
            {n === "tiktok" ? "Client Secret" : "App Secret"}
            <input
              name="secret"
              type="password"
              required
              autoComplete="new-password"
            />
          </label>
          {n === "tiktok" && (
            <label className="pub-inline-check">
              <input name="audited" type="checkbox" /> TikTok одобрил публичный
              Direct Post для этого клиента
            </label>
          )}
        </>
      )}
      <button disabled={busy}>
        {busy ? "Сохранение…" : "Сохранить приложение"}
      </button>
      {error && (
        <p className="pub-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
function ConnectionCard({
  v,
  refresh,
}: {
  v: ConnectionView;
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const n = v.network,
    d = v.result,
    ch = channels[n];
  async function action(connect = false) {
    setError("");
    setBusy(connect ? "connect" : "check");
    try {
      if (connect) {
        const a = await request("/oauth/" + n + "/start");
        window.location.assign(a.url);
      } else {
        await request("/command", { action: "check", format: format[n] });
        await refresh();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const alternate =
    v.callback && new URL(v.callback).origin !== location.origin;
  return (
    <article className="pub-connection" data-network={n}>
      <header>
        <div>
          <h3>{ch.name}</h3>
          <a href={ch.url} target="_blank" rel="noreferrer">
            {ch.handle} ↗
          </a>
        </div>
        <span className={"pub-connection-state " + d.state}>
          {n === "instagram" ? "API Meta · " : ""}
          {labels[d.state]}
        </span>
      </header>
      {n === "youtube" && (
        <code className="pub-channel-id">{ch.url.split("/").pop()}</code>
      )}
      <p className="pub-result">{d.detail}</p>
      <dl>
        <div>
          <dt>Подключение</dt>
          <dd>{v.method}</dd>
        </div>
        <div>
          <dt>Аккаунт из API</dt>
          <dd>{d.account || "Ещё не подтверждён"}</dd>
        </div>
        <div>
          <dt>Проверено</dt>
          <dd>{d.at ? when(d.at) : "Ещё не проверялось"}</dd>
        </div>
      </dl>
      <ul>
        {v.conditions.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      {v.webEditor && (
        <section className="pub-web-route">
          <h4>Reels · видимый редактор BB</h4>
          <p>
            {v.webEditor.last
              ? v.webEditor.last.detail
              : "Редактор ещё не проверен."}
          </p>
          {v.webEditor.last && (
            <small>
              {v.webEditor.last.account} · {when(v.webEditor.last.at)}
            </small>
          )}
          <p>
            {v.webEditor.sendEnabled
              ? "Отправка разрешена для заданий с этим способом доставки."
              : "Отправка выключена. Доступна проверка синтетическим видео."}{" "}
            Выберите «Reels · видимый редактор BB» в задании. Время отслеживает
            BB. Mac должен бодрствовать, выбранное окно BB должно быть открыто.
          </p>
          <button
            disabled={!!busy || !v.webEditor.configured}
            onClick={async () => {
              setBusy("web");
              setError("");
              try {
                await request("/command", { action: "instagramWebProbe" });
                await refresh();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy("");
              }
            }}
          >
            {busy === "web"
              ? "Идёт проверка…"
              : "Проверить редактор тестовым видео"}
          </button>
          {!v.webEditor.configured && (
            <p>Укажите окно Mac и чат для вкладок в настройках плагина.</p>
          )}
          <a
            href="https://www.instagram.com/scheduled_content/"
            target="_blank"
            rel="noreferrer"
          >
            Календарь Instagram ↗
          </a>
          <h4>Stories</h4>
          <p>
            Для Stories используется API Meta. В проверенном меню Instagram на
            Mac доступно создание Reels.
          </p>
        </section>
      )}
      {v.observation && (
        <p className="pub-last-login">
          <strong>
            {n === "youtube"
              ? "Наблюдение в YouTube Studio"
              : "Проверка в браузере"}
          </strong>
          <br />
          {v.observation}
        </p>
      )}
      {n === "youtube" && (
        <a
          href="https://support.google.com/youtube/answer/9481328?hl=ru"
          target="_blank"
          rel="noreferrer"
        >
          О правах менеджера в YouTube API ↗
        </a>
      )}
      {n === "tiktok" && (
        <div>
          <strong>TikTok Studio</strong>
          <p>
            На телефоне открой материал комплекта и нажми «Передать в приложение
            на телефоне». Выбери Studio и задай время в редакторе TikTok.
          </p>
          <a
            href="https://www.tiktok.com/tiktokstudio/upload"
            target="_blank"
            rel="noreferrer"
          >
            Открыть веб-студию TikTok ↗
          </a>
        </div>
      )}
      {v.note && (
        <p className="pub-last-login">
          {v.note.slice(25)} <small>{when(v.note.slice(0, 24))}</small>
        </p>
      )}
      {alternate && v.callback?.startsWith("http://") && (
        <p>
          Этот Google-клиент возвращает в BB на Mac. Для входа откройте
          локальную ссылку в браузере на самом Mac.
        </p>
      )}
      <footer>
        <button onClick={() => action()} disabled={!!busy}>
          {busy === "check" ? "Проверка…" : "Проверить"}
        </button>
        {n === "telegram" ? (
          d.state !== "ready" && (
            <a href="/plugins/cha-assistant/desk/settings">
              Подключить Telegram
            </a>
          )
        ) : v.canConnect ? (
          <>
            {alternate ? (
              <a
                href={
                  new URL(v.callback!).origin +
                  "/plugins/cha-publisher/calendar/connections"
                }
              >
                {v.callback!.startsWith("https:")
                  ? "Открыть BB для входа"
                  : "Открыть BB на Mac владельца"}
              </a>
            ) : (
              <button disabled={!!busy} onClick={() => action(true)}>
                {v.hasGrant || d.state === "reconnect"
                  ? "Войти заново"
                  : n === "youtube"
                    ? "Войти владельцем"
                    : "Подключить"}
              </button>
            )}
            <button onClick={() => setOpen(!open)} aria-expanded={open}>
              Настройки клиента
            </button>
          </>
        ) : (
          <button aria-expanded={open} onClick={() => setOpen(!open)}>
            Настроить подключение
          </button>
        )}
      </footer>
      {open && (
        <ClientForm
          n={n}
          callback={v.callback}
          done={async () => {
            await refresh();
            setOpen(false);
          }}
        />
      )}
      {error && (
        <p className="pub-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
export function Connections() {
  const [rows, setRows] = useState<ConnectionView[]>([]),
    [error, setError] = useState("");
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const i = ++seq.current;
    const v = (await request("/connections")) as ConnectionView[];
    if (i === seq.current) {
      setRows(v);
      setError("");
    }
  }, []);
  useEffect(() => {
    let active = true;
    async function load() {
      const v = (await request("/connections")) as ConnectionView[];
      if (!active) return;
      setRows(v);
      await Promise.all(
        v
          .filter(
            (r) =>
              !r.result.at || Date.now() - Date.parse(r.result.at) > 15 * 60000,
          )
          .map((r) =>
            request("/command", { action: "check", format: format[r.network] }),
          ),
      );
      if (active) await refresh();
    }
    const fail = (e: Error) => {
      if (active) setError(e.message);
    };
    load().catch(fail);
    const timer = setInterval(() => refresh().catch(fail), 30000);
    return () => {
      active = false;
      seq.current++;
      clearInterval(timer);
    };
  }, [refresh]);
  return (
    <section aria-label="Статус подключений">
      <header className="pub-connections-heading">
        <h2>Подключения</h2>
        <small>Способы доставки и права</small>
      </header>
      {location.hash === "#oauth-expired" && (
        <p role="alert">
          Сеанс входа истёк или открыт в другом браузере. Нажмите «Подключить»
          ещё раз.
        </p>
      )}
      {error && (
        <p className="pub-error" role="alert">
          {error}{" "}
          <button onClick={() => refresh().catch((e) => setError(e.message))}>
            Повторить
          </button>
        </p>
      )}
      {!rows.length && !error && <p>Загрузка подключений…</p>}
      <div className="pub-connection-grid">
        {rows.map((v) => (
          <ConnectionCard key={v.network} v={v} refresh={refresh} />
        ))}
      </div>
    </section>
  );
}
