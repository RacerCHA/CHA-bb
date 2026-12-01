import { TelegramText } from "./telegram-display";
import { useState } from "react";
import {
  useRpc,
  experimental_useRpcQuery as query,
} from "@get-bb/plugin-sdk/app";
import { contract } from "./contract";
import { areaNames, areas, type Life, type Entry } from "./life-contract";
import { CashPath, WeekBalance } from "./visuals";
import { Statement } from "./statement-ui";
import { dateLabel } from "./calendar";
export type Act = (
  fn: () => Promise<unknown>,
  success?: string,
) => Promise<void>;
const rub = (c: number) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: c % 100 === 0 ? 0 : 2,
  }).format(c / 100);
const cents = (value: FormDataEntryValue | null) =>
  Math.round(Number(value || 0) * 100);
const field = (f: FormData, k: string) => String(f.get(k) || "").trim();
const get = (e: React.FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return new FormData(e.currentTarget);
};
const id = () => crypto.randomUUID();
const monthAhead = (day: string) =>
  new Date(Date.parse(day + "T12:00:00Z") + 30 * 86400000)
    .toISOString()
    .slice(0, 10);

function budgetAnswer(
  p: { known: boolean; unknownTax: boolean; available: number } | undefined,
) {
  if (!p) return "Считаю свободный остаток…";
  if (!p.known) return "Для расчёта нужен начальный остаток.";
  if (p.unknownTax) return "Для расчёта нужна ставка налога.";
  if (p.available < 0)
    return "До обязательных платежей не хватает " + rub(-p.available);
  return "Можно потратить " + rub(p.available);
}

export function QuickFinance({
  today,
  open,
}: {
  today: string;
  open: () => void;
}) {
  const horizon = monthAhead(today);
  const result = query({
    contract,
    method: "forecast",
    input: { cost: 0, horizon, includeExpected: false },
  });
  return (
    <div className="pa-quick-finance">
      <b>{result.error ? "Прогноз недоступен" : budgetAnswer(result.data)}</b>
      {result.data?.known && !result.data.unknownTax && (
        <small>
          С учётом резерва, налога и платежей до {dateLabel(horizon)}. Ожидаемые
          доходы исключены.
        </small>
      )}
      <button onClick={open}>Открыть финансы ↗</button>
    </div>
  );
}

export function Finances({ s, act }: { s: Life; act: Act }) {
  const rpc = useRpc<typeof contract>(),
    b = s.balance,
    [form, open] = useState(""),
    [cost, setCost] = useState(""),
    [expected, useExpected] = useState(false);
  const [horizon, setHorizon] = useState(() => monthAhead(s.today));
  const projection = query({
    contract,
    method: "forecast",
    input: {
      cost: Math.max(0, Math.round(Number(cost || 0) * 100)),
      horizon: horizon || s.today,
      includeExpected: expected,
    },
  });
  const p = projection.data;
  const toggle = (f: string) => open(form === f ? "" : f);
  return (
    <>
      <div className="pa-moneyline">
        <div>
          <small>Деньги в наличии</small>
          <strong>{p?.known ? rub(p.cash) : "—"}</strong>
        </div>
        <div>
          <small>Поступило с даты остатка</small>
          <b>{p && (p.known || s.entries.length > 0) ? rub(p.income) : "—"}</b>
        </div>
        <div>
          <small>Резерв под налог</small>
          <b>
            {p?.unknownTax ? "Уточнить ставку" : p?.known ? rub(p.tax) : "—"}
          </b>
        </div>
      </div>
      <div className="pa-buttons pa-fin-actions">
        <button onClick={() => toggle("base")}>
          {b ? "Изменить остаток и резервы" : "Указать начальный остаток"}
        </button>
        <button onClick={() => toggle("entry")}>+ Операция</button>
        <button onClick={() => toggle("bill")}>+ Обязательный платёж</button>
        <button onClick={() => toggle("csv")}>Импорт выписки</button>
      </div>
      {form === "csv" && <Statement act={act} />}
      {form === "base" && (
        <form
          className="pa-form pa-box"
          onSubmit={(e) => {
            const f = get(e);
            void act(async () => {
              await rpc.call("cashSettings", {
                opening: cents(f.get("opening")),
                asOf: field(f, "date"),
                reserve: cents(f.get("reserve")),
                openingTax: cents(f.get("tax")),
                rate: field(f, "rate") === "" ? null : Number(field(f, "rate")),
              });
              open("");
            }, "Остаток сохранён");
          }}
        >
          <h2>Точка отсчёта</h2>
          <label>
            Остаток на начало дня, ₽
            <input
              name="opening"
              type="number"
              required
              min="0"
              step=".01"
              defaultValue={b ? b.opening / 100 : undefined}
            />
          </label>
          <label>
            На дату
            <input
              name="date"
              type="date"
              required
              max={s.today}
              defaultValue={b?.asOf || s.today}
            />
          </label>
          <label>
            Неприкосновенный резерв, ₽
            <input
              name="reserve"
              type="number"
              min="0"
              step=".01"
              defaultValue={(b?.reserve || 0) / 100}
            />
          </label>
          <label>
            Накопленный налог на начало дня, ₽
            <input
              name="tax"
              type="number"
              min="0"
              step=".01"
              defaultValue={(b?.openingTax || 0) / 100}
            />
          </label>
          <label>
            Моя ставка для помеченных доходов, %
            <input
              name="rate"
              type="number"
              min="0"
              max="100"
              step=".01"
              placeholder="Если известна"
              defaultValue={b?.rate ?? ""}
            />
          </label>
          <button className="pa-primary">Сохранить</button>
        </form>
      )}
      {(form === "entry" || form === "bill") && (
        <form
          key={form}
          className="pa-form pa-box"
          onSubmit={(e) => {
            const f = get(e),
              k = id(),
              title = field(f, "title"),
              amount = cents(f.get("amount")),
              kind = field(f, "kind") as Entry["kind"],
              day = field(f, "date"),
              source = "владелец · личные финансы";
            void act(async () => {
              if (form === "bill")
                await rpc.call("bill", {
                  key: k,
                  title,
                  amount,
                  kind: kind === "tax" ? "tax" : "expense",
                  firstDue: day,
                  monthly: f.has("monthly"),
                  source,
                });
              else
                await rpc.call("entry", {
                  key: k,
                  title,
                  amount,
                  kind,
                  stage: field(f, "stage") as Entry["stage"],
                  day,
                  taxable: kind === "income" && f.has("taxable"),
                  source,
                });
              open("");
            }, "Записано");
          }}
        >
          <label>
            Название
            <input
              name="title"
              required
              maxLength={200}
              placeholder={
                form === "bill"
                  ? "Например, коммуналка"
                  : "Например, оплата за смену"
              }
            />
          </label>
          <label>
            Сумма, ₽
            <input name="amount" type="number" required min=".01" step=".01" />
          </label>
          <label>
            Категория
            <select name="kind">
              {form === "entry" && <option value="income">Поступление</option>}
              <option value="expense">Расход</option>
              <option value="tax">Уплата налога</option>
            </select>
          </label>
          <label>
            Дата
            <input name="date" type="date" required defaultValue={s.today} />
          </label>
          {form === "bill" ? (
            <label className="pa-check">
              <input name="monthly" type="checkbox" defaultChecked />
              Ежемесячно
            </label>
          ) : (
            <>
              <label>
                Статус
                <select name="stage">
                  <option value="actual">По факту</option>
                  <option value="expected">Ожидается</option>
                </select>
              </label>
              <label className="pa-check">
                <input name="taxable" type="checkbox" />
                Начислить налог с этого поступления
              </label>
            </>
          )}
          <button className="pa-primary">Записать</button>
        </form>
      )}
      <div className="pa-columns">
        <section className="pa-section">
          <h2>Могу ли я оплатить проект?</h2>
          <div className="pa-form">
            <label>
              Стоимость проекта сегодня, ₽
              <input
                type="number"
                min="0"
                step=".01"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                placeholder="0"
              />
            </label>
            <label>
              Учесть обязательства до
              <input
                type="date"
                min={s.today}
                value={horizon}
                onChange={(e) => setHorizon(e.target.value)}
              />
            </label>
            <label className="pa-check">
              <input
                type="checkbox"
                checked={expected}
                onChange={(e) => useExpected(e.target.checked)}
              />
              Включить ожидаемые поступления в прогноз
            </label>
          </div>
          {projection.error ? (
            <p role="alert">{String(projection.error)}</p>
          ) : !p?.known ? (
            <p>Укажи остаток и обязательные платежи для расчёта.</p>
          ) : (
            <div className="pa-forecast">
              <b>
                {p.unknownTax
                  ? "Для расчёта нужна ставка налога"
                  : p.lowest < 0
                    ? "Лучше подождать"
                    : "В пределах указанного бюджета"}
              </b>
              <p>
                Обязательные платежи до {dateLabel(horizon)} · {rub(p.bills)}.
                Ожидаемые поступления · {rub(p.expected)}.
              </p>
              <CashPath rows={p.rows} />
              <p>
                Неприкосновенный резерв · {rub(p.reserve)}. Минимальный
                свободный остаток после покупки · {rub(p.lowest)}.
              </p>
              {p.firstShort && (
                <small>Первый дефицит · {dateLabel(p.firstShort)}</small>
              )}
            </div>
          )}
        </section>
        <section className="pa-section">
          <h2>Платежи и поступления</h2>
          {!s.entries.length && (
            <p className="pa-empty">
              Добавь поступление, платёж или поручи ассистенту разобрать
              выписку.
            </p>
          )}
          {[...s.entries]
            .sort((a, b) =>
              a.stage === b.stage
                ? a.stage === "expected"
                  ? a.day.localeCompare(b.day)
                  : b.day.localeCompare(a.day)
                : a.stage === "expected"
                  ? -1
                  : 1,
            )
            .slice(0, 80)
            .map((e) => (
              <div className="pa-item" key={e.key}>
                <div className="pa-line">
                  <b>{e.title}</b>
                  <strong>
                    {e.kind === "income" ? "+" : "−"}
                    {rub(e.amount)}
                  </strong>
                </div>
                <small>
                  {dateLabel(e.day)} ·{" "}
                  {e.stage === "actual" ? "По факту" : "Ожидается"} ·{" "}
                  <TelegramText text={e.source} />
                </small>
                {e.stage === "actual" && e.kind === "income" && (
                  <button
                    onClick={() =>
                      act(() =>
                        rpc.call("classify", {
                          key: e.key,
                          kind: e.kind,
                          taxable: !e.taxable,
                          rate: e.taxable ? null : (b?.rate ?? null),
                        }),
                      )
                    }
                  >
                    {e.taxable
                      ? "Снять начисление налога"
                      : "Учесть для налога"}
                  </button>
                )}
                {e.stage === "expected" &&
                  s.entries.some(
                    (a) =>
                      a.stage === "actual" &&
                      a.amount === e.amount &&
                      (a.kind === "income") === (e.kind === "income"),
                  ) && (
                    <select
                      aria-label="Связать с операцией выписки"
                      value=""
                      onChange={(ev) => {
                        if (ev.target.value)
                          void act(
                            () =>
                              rpc.call("match", {
                                expected: e.key,
                                actual: ev.target.value,
                              }),
                            "Оплата сверена",
                          );
                      }}
                    >
                      <option value="">Связать с фактической операцией…</option>
                      {s.entries
                        .filter(
                          (a) =>
                            a.stage === "actual" &&
                            a.amount === e.amount &&
                            (a.kind === "income") === (e.kind === "income"),
                        )
                        .map((a) => (
                          <option key={a.key} value={a.key}>
                            {a.day} · {a.title}
                          </option>
                        ))}
                    </select>
                  )}
                {e.stage === "expected" && (
                  <button
                    onClick={() =>
                      act(
                        () => rpc.call("settle", { key: e.key, day: s.today }),
                        "Учтено по факту",
                      )
                    }
                  >
                    {e.kind === "income" ? "Получено" : "Оплачено"}
                  </button>
                )}
              </div>
            ))}
        </section>
      </div>
    </>
  );
}
export function RestSwitch({ s, act }: { s: Life; act: Act }) {
  const rpc = useRpc<typeof contract>();
  return (
    <div className="pa-rest">
      <div>
        <b>{s.rest ? "Сегодня день отдыха" : "Режим дня"}</b>
        {s.rest && (
          <small>Гибкие дела перенесены. Обещания и сроки видны ниже.</small>
        )}
      </div>
      <button
        onClick={() =>
          act(
            () => rpc.call("dayMode", { day: s.today, rest: !s.rest }),
            s.rest ? "Обычный день" : "Гибкие дела перенесены",
          )
        }
      >
        {s.rest ? "Вернуть обычный день" : "Сегодня отдыхаю"}
      </button>
    </div>
  );
}
export function Planner({ s, act }: { s: Life; act: Act }) {
  const rpc = useRpc<typeof contract>(),
    [form, open] = useState(""),
    [recording, record] = useState("");
  return (
    <>
      <RestSwitch s={s} act={act} />
      <div className="pa-buttons pa-fin-actions">
        {[
          ["plan", "Добавить дело"],
          ["birthday", "День рождения"],
          ["week", "Ориентир на неделю"],
        ].map(([k, v]) => (
          <button key={k} onClick={() => open(form === k ? "" : k)}>
            {v}
          </button>
        ))}
      </div>
      {form && (
        <form
          key={form}
          className="pa-form pa-box"
          onSubmit={(e) => {
            const f = get(e),
              source = "владелец · личный план",
              d = field(f, "day"),
              area = field(f, "area") as (typeof areas)[number];
            void act(async () => {
              if (form === "birthday") {
                const [month, day] = [
                  Number(field(f, "month")),
                  Number(field(f, "dom")),
                ];
                await rpc.call("birthday", {
                  person: field(f, "name"),
                  month,
                  day,
                  source,
                });
              }
              if (form === "week")
                await rpc.call("weekly", {
                  area,
                  minutes: Number(field(f, "minutes")),
                });
              if (form === "plan")
                await rpc.call("plan", {
                  key: id(),
                  title: field(f, "name"),
                  area,
                  day: d,
                  minutes: field(f, "minutes")
                    ? Number(field(f, "minutes"))
                    : null,
                  promise: f.has("promise"),
                  source,
                });
              open("");
            }, "Сохранено");
          }}
        >
          {form !== "week" && (
            <label>
              {form === "birthday" ? "Кого поздравить" : "Что хочу сделать"}
              <input name="name" required maxLength={200} />
            </label>
          )}
          {form !== "birthday" ? (
            <>
              <label>
                Область жизни
                <select name="area">
                  {areas.map((a) => (
                    <option value={a} key={a}>
                      {areaNames[a]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {form === "week"
                  ? "Ориентир, минут в неделю"
                  : "Длительность, если известна"}
                <input
                  name="minutes"
                  type="number"
                  min={0}
                  max={form === "week" ? 10080 : 1440}
                  placeholder="Минуты"
                  required={form === "week"}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                Месяц
                <select name="month">
                  {Array.from({ length: 12 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {new Date(2000, i, 1).toLocaleDateString("ru-RU", {
                        month: "long",
                      })}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                День
                <input name="dom" type="number" required min={1} max={31} />
              </label>
            </>
          )}
          {form === "plan" && (
            <>
              <label>
                Желаемая дата
                <input name="day" type="date" required defaultValue={s.today} />
              </label>
              <label className="pa-check">
                <input type="checkbox" name="promise" />Я это пообещал
              </label>
            </>
          )}
          <button className="pa-primary">Сохранить</button>
        </form>
      )}
      <div className="pa-columns">
        <section className="pa-section">
          <h2>Планы и обещания</h2>
          {!s.plans.some((p) => !p.done) && (
            <p className="pa-empty">
              Можно записать намерение без точного времени.
            </p>
          )}
          {s.plans
            .filter((p) => !p.done)
            .map((p) => (
              <article className="pa-item" key={p.key}>
                <b>
                  <TelegramText text={p.title} />
                </b>
                <small>
                  {dateLabel(p.day)} · {areaNames[p.area]} ·{" "}
                  {p.promise ? "Обещание" : "Гибкий план"}
                </small>
                <form
                  className="pa-inline"
                  onSubmit={(e) => {
                    const value = field(get(e), "minutes");
                    void act(async () => {
                      await rpc.call("planDone", {
                        key: p.key,
                        day: s.today,
                        minutes: value ? Number(value) : null,
                      });
                      record("");
                    }, "Дело выполнено");
                  }}
                >
                  <button>Готово</button>
                  {recording === p.key ? (
                    <label>
                      Уделил{" "}
                      <input
                        name="minutes"
                        aria-label="Фактическое время в минутах"
                        type="number"
                        min={0}
                        max={1440}
                        placeholder="мин"
                        autoFocus
                      />
                    </label>
                  ) : (
                    <button
                      type="button"
                      className="pa-more"
                      onClick={() => record(p.key)}
                    >
                      Указать время
                    </button>
                  )}
                </form>
              </article>
            ))}
        </section>
        <div>
          <section className="pa-section">
            <h2>Время за неделю</h2>
            <small>С {dateLabel(s.weekStart)} · по отмеченным делам</small>
            <WeekBalance life={s} />
            {areas
              .filter((a) => s.goals.some((g) => g.area === a && g.minutes > 0))
              .map((a) => {
                const used = s.plans
                    .filter(
                      (p) =>
                        p.area === a &&
                        p.done &&
                        p.finished &&
                        p.finished >= s.weekStart,
                    )
                    .reduce((n, p) => n + (p.actual ?? 0), 0),
                  goal = s.goals.find((g) => g.area === a)?.minutes || 0;
                return (
                  <div key={a} className="pa-area">
                    <span>{areaNames[a]}</span>
                    <span>
                      {used} мин{goal > 0 ? " из " + goal : ""}
                    </span>
                    {goal > 0 && (
                      <progress value={Math.min(used, goal)} max={goal} />
                    )}
                  </div>
                );
              })}
          </section>
          <section className="pa-section">
            <h2>Дни рождения</h2>
            {!s.people.length && (
              <p className="pa-empty">
                Можно назвать человека и дату или поручить проверить профиль в
                Telegram.
              </p>
            )}
            {s.people.map((p) => (
              <div className="pa-item" key={p.person}>
                <b>{p.person}</b>
                <small>
                  {String(p.day).padStart(2, "0")}.
                  {String(p.month).padStart(2, "0")} ·{" "}
                  <TelegramText text={p.source} />
                </small>
              </div>
            ))}
          </section>
        </div>
      </div>
    </>
  );
}
