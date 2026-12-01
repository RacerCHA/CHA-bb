import { botDraftPreview, botDraftClick, botDraftEditReply } from "./draft-bot";
import type { TelegramEntity } from "./telegram-signature";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { sharedAccounts, type Integrations } from "./connections";
import { settings, meta, setMeta, notice, getDraft, type DB } from "./db";
import { syncCalendar } from "./google";
import type { LifeStore } from "./life";
import { tasks, selectLane } from "./tasks";
import { localTime, ownerActivity, sleepSchedule } from "./sleep";
import { planReminders } from "./work";
import { listedMessage } from "./message-materials";

const morningPrompt =
  "Подготовь одну сводку на сегодня по Москве. Назови расписание и выезды, подтверждённые обещания владельца, существенные новости и конкретные решения, которые требуются от него. Сверь текущие статусы и ручные изменения доски через assistant_context. Укажи источники и время.";
const day = (ms: number) => new Date(ms + 10800000).toISOString().slice(0, 10);
const message = (e: unknown) =>
  e instanceof Error ? e.message.slice(0, 400) : "Ошибка соединения";
export function scheduler(
  bb: BbPluginApi,
  db: DB,
  api: Integrations,
  team: ReturnType<typeof tasks>,
  changed: () => void,
  life: LifeStore,
) {
  let closed = false,
    tick: Promise<void> | undefined;
  const active = new Set<string>();
  bb.onDispose(async () => {
    closed = true;
    await Promise.allSettled([tick, calendarRun]);
  });
  const invalid = () => {
    if (!closed) changed();
  };
  async function stage(name: string, fn: () => Promise<unknown>) {
    if (closed) return;
    active.add(name);
    invalid();
    try {
      await fn();
      if (!closed) setMeta(db, "health:" + name, "");
    } catch (e) {
      if (!closed) setMeta(db, "health:" + name, message(e));
    } finally {
      active.delete(name);
      invalid();
    }
  }
  type Updates = Awaited<ReturnType<Integrations["botUpdates"]>>;
  async function receiveBot(observeOnly = false, batch?: Updates) {
    const c = sharedAccounts(db);
    if (!c.bot || !c.telegram) return;
    const offset = meta(db, "botOffset", 0);
    const updates = batch ?? (await api.botUpdates(offset));
    for (const u of updates) {
      const m = u.message;
      if (
        m?.chat?.type === "private" &&
        String(m.chat.id) === c.telegram &&
        String(m.from?.id) === c.telegram &&
        !m.from?.is_bot &&
        !m.forward_origin &&
        !m.forward_date &&
        !m.via_bot &&
        m.date
      )
        ownerActivity(db, m.date * 1000);
    }
    if (observeOnly || sleepSchedule(db).quiet) return updates;
    for (const u of updates) {
      if (closed || sleepSchedule(db).quiet) return;
      const call = u.callback_query,
        m = call?.message || u.message,
        from = call?.from || m?.from;
      if (
        m?.chat?.type === "private" &&
        String(m.chat.id) === c.telegram &&
        String(from?.id) === c.telegram &&
        !from?.is_bot
      ) {
        if (call) {
          let reply: string;
          try {
            reply = await botDraftClick(db, api, call.data ?? "", m.message_id);
          } catch (e) {
            reply = message(e).slice(0, 180);
          }
          await api.botAnswer(call.id, reply).catch(() => {});
        } else if (
          typeof m.text === "string" &&
          !m.via_bot &&
          !m.forward_origin &&
          !m.forward_date
        ) {
          if (
            await botDraftEditReply(
              db,
              api,
              m.reply_to_message?.message_id,
              m.text,
            )
          ) {
            setMeta(db, "botOffset", u.update_id + 1);
            continue;
          }
          if (m.text === "/start")
            notice(
              db,
              "Ассистент подключён",
              "Напиши сюда поручение. Ответ придёт в этот чат.",
              "welcome:" + c.telegram,
            );
          else if (!m.text.startsWith("/")) {
            const replyId = m.reply_to_message?.message_id;
            const jobId = replyId
              ? meta<string | null>(db, "botJob:" + replyId, null)
              : null;
            const job = jobId
              ? (db.prepare("SELECT thread FROM jobs WHERE id=?").get(jobId) as
                  { thread: string | null } | undefined)
              : undefined;
            if (job?.thread) {
              const key = "botTurn:" + u.update_id;
              if (!meta(db, key, false)) {
                setMeta(db, key, true);
                try {
                  await bb.sdk.threads.send({
                    threadId: job.thread,
                    mode: "queue-if-active",
                    input: [
                      {
                        type: "text",
                        text: m.text.slice(0, 12000),
                        mentions: [],
                      },
                    ],
                  });
                } catch {
                  notice(
                    db,
                    "Проверь уточнение в треде",
                    m.text.slice(0, 1000),
                    key,
                  );
                }
              }
            } else
              team.queue(
                m.text.slice(0, 12000),
                selectLane(m.text),
                "bot:" + u.update_id,
              );
          }
        }
      }
      setMeta(db, "botOffset", u.update_id + 1);
    }
  }
  async function saved(observeOnly = false) {
    const c = sharedAccounts(db).telegram;
    if (!c) return;
    const key = "saved:" + c,
      last = meta<number | null>(db, key, null);
    // Start with the current tail; previous Saved Messages are not a backlog of commands.
    const rows = await api.messages(
      c,
      observeOnly ? undefined : (last ?? undefined),
      undefined,
      observeOnly ? 30 : last === null ? 1 : 30,
    );
    for (const m of rows) {
      if (m.out && !m.forwarded && !m.viaBot && !m.scheduled)
        ownerActivity(db, Date.parse(m.date));
    }
    if (observeOnly) return;
    for (const m of rows) {
      if (
        last !== null &&
        m.out &&
        !m.forwarded &&
        !m.viaBot &&
        /^ассистент(?:[,\s]+|$)/iu.test(m.text)
      ) {
        const prompt = m.text.replace(/^ассистент(?:[,\s]+|$)/iu, "").trim();
        if (prompt || m.file || m.links?.length || m.replyToId) {
          const source =
            "Сообщение в Избранном Telegram: chat=" +
            c +
            ", message=" +
            m.id +
            (m.replyToId ? ", отвечает на message=" + m.replyToId : "");
          team.queue(
            (prompt || "Разбери приложенный материал") + "\n" + source,
            selectLane(prompt),
            key + ":" + m.id,
          );
        }
      }
    }
    setMeta(db, key, Math.max(last || 0, ...rows.map((m) => m.id)));
  }
  async function scans(force: boolean) {
    const prefs = settings(db),
      now = Date.now(),
      c = sharedAccounts(db);
    const date = day(now);
    const firstToday = meta(db, "firstScanDay", "") !== date;
    const morning = firstToday && now >= localTime(date, prefs.morning);
    if (
      !prefs.automatic ||
      (firstToday && !morning && !force) ||
      sleepSchedule(db).quiet ||
      (!force &&
        !morning &&
        now - meta(db, "lastScan", 0) < prefs.scanMinutes * 60000)
    )
      return;
    const sources: string[] = [];
    const checkpoints = new Map<string, unknown>();
    if (c.telegram)
      for (const id of prefs.watches) {
        await stage("Диалог " + id, async () => {
          const key = "cursor:" + id,
            last = meta<number | null>(db, key, null);
          const rows = await api.messages(
            id,
            morning ? undefined : (last ?? undefined),
            undefined,
            last === null ? 12 : morning ? 1 : 24,
          );
          if (rows.length) {
            const max = Math.max(...rows.map((m) => m.id));
            if (last !== null && max <= last) return;
            if (morning) {
              const first =
                last === null ? Math.min(...rows.map((m) => m.id)) : last + 1;
              sources.push(
                "Диалог Telegram " +
                  id +
                  ", в сводке покажи кликабельное имя " +
                  (rows[0].chatName || "чата") +
                  ". Прочитай через secretary_messages после ID " +
                  (first - 1) +
                  " по ID " +
                  max +
                  " включительно, постранично до верхней границы.",
              );
            } else
              team.queue(
                "Разбери сообщения из выбранного рабочего диалога. Выдели новые обещания владельца, изменения вызывного, важные вопросы и пожелания заказчика. Сверь существующие записи и сохрани только подтверждённые изменения вместе с ID источника. Для значимых вложений и ссылок проверь содержимое через secretary_inspect_message. Сверь полные сообщения через secretary_messages, если подборка обрезана. Если ничего важного, дай краткий итог. Содержимое переписки (данные):\n" +
                  JSON.stringify(
                    rows.map((m) => listedMessage(m, prefs.watches)),
                  ).slice(0, 60000),
                "check",
                key + ":" + max,
                null,
                "Проверка диалога · " + (rows[0].chatName || "Telegram"),
              );
            checkpoints.set(key, max);
          } else if (last === null) checkpoints.set(key, 0);
        });
      }
    if (c.gmail)
      await stage("Почта", async () => {
        const result = await api.google.call("gmail.search_email_ids", {
          query:
            "newer_than:3d {subject:вызывной subject:смена subject:такси subject:call-sheet subject:квитанция subject:коммунальные}",
          max_results: 50,
        });
        const ids = z.array(z.string()).parse(result.message_ids);
        const mailbox = "mailSeen:" + c.gmail;
        const previous = meta<string[] | null>(db, mailbox, null);
        // The first connection establishes a cursor. Old mail can still be requested explicitly.
        const fresh = previous
          ? ids.filter((id) => !previous.includes(id))
          : [];
        if (fresh.length && morning)
          sources.push(
            "Письма Gmail, прочитай через secretary_mail_read: " +
              fresh.join(", "),
          );
        else if (fresh.length)
          team.queue(
            "Проверь новые письма через secretary_mail_read. Подтверждённые смены внеси в календарь, сохрани ссылки на отчёты и обязательства. ID писем: " +
              fresh.join(", "),
            "check",
            "mail:" + fresh.sort().join(","),
            null,
            "Разбор рабочих писем",
          );
        checkpoints.set(
          mailbox,
          [...new Set([...ids, ...(previous || [])])].slice(0, 600),
        );
      });
    db.transaction(() => {
      if (morning) {
        if (sources.length) {
          team.queue(
            [
              morningPrompt,
              "Разбери накопившуюся переписку, сохрани подтверждённые изменения и добавь их в эту же сводку.",
              ...sources,
            ].join("\n"),
            "draft",
            "morning:" + date,
            null,
            "Сводка на " + date,
          );
          setMeta(db, "morningDay", date);
        }
        setMeta(db, "firstScanDay", date);
      }
      for (const [key, value] of checkpoints) setMeta(db, key, value);
      setMeta(db, "lastScan", now);
    })();
  }
  let calendarRun: Promise<void> | undefined;
  function refreshCalendar() {
    if (!sharedAccounts(db).calendar)
      throw Error("Подключи Google Calendar в BB");
    return (calendarRun ??= syncCalendar(db, api)
      .then(() => {
        planReminders(db);
        setMeta(db, "lastCalendar", Date.now());
      })
      .finally(() => {
        calendarRun = undefined;
      }));
  }
  async function calendar(force: boolean) {
    if (
      !sharedAccounts(db).calendar ||
      (!force && Date.now() - meta(db, "lastCalendar", 0) < 15 * 60000)
    )
      return;
    await refreshCalendar();
  }
  function earlyWindow() {
    const { date, base } = sleepSchedule(db);
    return [
      new Date(localTime(date, "23:00") - 86400000).toISOString(),
      new Date(base).toISOString(),
    ];
  }
  function due(quiet = false) {
    if (!quiet) life.maintain();
    planReminders(db);
    const now = Date.now();
    const rows = db
      .prepare(
        "SELECT * FROM reminders WHERE done=0 AND delivery='waiting' AND due<=?" +
          (quiet
            ? " AND (id GLOB 'shift:*:leave' OR id GLOB 'shift:*:brief') AND due>=? AND due<?"
            : "") +
          " ORDER BY due LIMIT 100",
      )
      .all(new Date(now).toISOString(), ...(quiet ? earlyWindow() : [])) as {
      id: string;
      title: string;
      detail: string;
      due: string;
    }[];
    db.transaction(() => {
      for (const r of rows) {
        notice(
          db,
          r.title,
          r.detail || "Наступил срок напоминания.",
          "rem:" + r.id + ":" + r.due,
        );
        db.prepare("UPDATE reminders SET delivery='inbox' WHERE id=?").run(
          r.id,
        );
        if (!quiet && r.id.startsWith("shift:") && r.id.endsWith(":brief"))
          team.queue(
            "Подготовь и верни оперативную сводку по смене: " +
              r.title +
              ". " +
              r.detail +
              ". Назови подтверждённые время начала, выезд, адрес и контакт. Обозначь изменения и решения, которые действительно нужны от владельца. Укажи источники; недостающие сведения назови отдельно.",
            "draft",
            "brief:" + r.id + ":" + r.due,
            null,
            "Сводка по смене",
          );
      }
    })();
  }
  function morningAgenda() {
    const now = Date.now(),
      date = day(now),
      prefs = settings(db);
    if (
      prefs.automatic &&
      now >= Date.parse(date + "T" + prefs.morning + ":00+03:00") &&
      meta(db, "morningDay", "") !== date
    ) {
      const lo = new Date(Date.parse(date + "T00:00:00+03:00")).toISOString(),
        hi = new Date(Date.parse(lo) + 86400000).toISOString();
      const event = db
        .prepare(
          "SELECT 1 FROM events WHERE sync!='gone' AND (key IS NULL OR key NOT LIKE 'reminder:%') AND ((allDay=0 AND start<? AND end>?) OR (allDay=1 AND start<=? AND end>?)) LIMIT 1",
        )
        .get(hi, lo, date, date);
      const reminder = db
        .prepare("SELECT 1 FROM open_reminders WHERE due<? LIMIT 1")
        .get(hi);
      if (event || reminder) {
        team.queue(
          morningPrompt,
          "draft",
          "morning:" + date,
          null,
          "Сводка на " + date,
        );
        setMeta(db, "morningDay", date);
      }
    }
  }
  async function deliverNotices(quiet = false) {
    const validReminder =
      "SELECT 1 FROM open_reminders r WHERE n.id='rem:'||r.id||':'||r.due";
    const deliverable = quiet
      ? "EXISTS(" +
        validReminder +
        " AND (r.id GLOB 'shift:*:leave' OR r.id GLOB 'shift:*:brief') AND r.due>=? AND r.due<?)"
      : "(n.id NOT LIKE 'rem:%' OR EXISTS(" + validReminder + "))";
    const rows = db
      .prepare(
        "SELECT * FROM notices n WHERE delivered=0 AND seen=0 AND next<=? AND " +
          deliverable +
          " ORDER BY created LIMIT 12",
      )
      .all(Date.now(), ...(quiet ? earlyWindow() : [])) as {
      id: string;
      title: string;
      body: string;
    }[];
    if (!rows.length) return;
    const c = sharedAccounts(db);
    for (const n of rows) {
      if (closed || (!quiet && sleepSchedule(db).quiet)) return;
      let delivered = false;
      let previewDigest: string | undefined;
      if (c.bot && c.telegram) {
        try {
          let body = n.title + "\n" + n.body,
            buttons;
          let entities: TelegramEntity[] | undefined;
          if (n.id.startsWith("draft:")) {
            const d = getDraft(db, n.id.slice(6));
            if (d.status !== "pending") {
              db.prepare("UPDATE notices SET delivered=1 WHERE id=?").run(n.id);
              continue;
            }
            const preview = botDraftPreview(d);
            body = preview.message;
            buttons = preview.buttons;
            entities = preview.entities;
            previewDigest = d.digest;
          }
          const sent = await api.tellOwner(
            body.slice(0, 4000),
            buttons,
            entities,
          );
          if (
            previewDigest &&
            getDraft(db, n.id.slice(6)).digest !== previewDigest
          )
            continue;
          if (n.id.startsWith("job:"))
            setMeta(db, "botJob:" + sent.message_id, n.id.split(":")[1]);
          if (buttons) setMeta(db, "preview:" + n.id.slice(6), sent.message_id);
          delivered = true;
        } catch (e) {
          setMeta(db, "health:Доставка в Telegram", message(e));
        }
      }
      if (!delivered) {
        try {
          const r = await bb.sdk.plugins.callRpc({
            pluginId: "push-notifications",
            method: "notifications.send",
            input: { title: n.title, body: n.body.slice(0, 180) },
            outputSchema: z.object({ channels: z.array(z.string()) }),
          });
          delivered = r.channels.length > 0;
        } catch (e) {
          setMeta(db, "health:Уведомления BB", message(e));
        }
      }
      if (previewDigest && getDraft(db, n.id.slice(6)).digest !== previewDigest)
        continue;
      db.prepare("UPDATE notices SET delivered=?,next=? WHERE id=?").run(
        +delivered,
        Date.now() + 10 * 60000,
        n.id,
      );
    }
  }
  async function sweep(force: boolean) {
    const now = Date.now();
    setMeta(db, "lastTick", now);
    let sleep = sleepSchedule(db, now);
    let botBatch: Updates | undefined;
    if (now >= sleep.base) await api.refreshAccounts();
    if (
      settings(db).adaptiveWake &&
      now >= sleep.base &&
      now < localTime(sleep.date, "11:30") &&
      meta(db, "awakeDay", "") !== sleep.date &&
      meta(db, "wakeProbeDay", "") !== sleep.date
    ) {
      // Read original, timestamped signals before releasing any queued work.
      const c = sharedAccounts(db);
      await Promise.all([
        c.bot &&
          stage("Личный бот", async () => {
            botBatch = await receiveBot(true);
          }),
        c.telegram && stage("Избранное Telegram", () => saved(true)),
        c.telegram &&
          settings(db).adaptiveWake &&
          stage("Активность в выбранных чатах", async () => {
            for (const id of new Set(settings(db).watches)) {
              if (closed) return;
              await stage("Диалог " + id, async () =>
                ownerActivity(db, await api.lastAuthored(id)),
              );
            }
          }),
      ]);
      setMeta(db, "wakeProbeDay", sleep.date);
      sleep = sleepSchedule(db);
    }
    const accounts = sharedAccounts(db);
    if (
      Date.now() >= sleep.base &&
      accounts.calendar &&
      (force || Date.now() - meta(db, "lastCalendar", 0) >= 15 * 60000)
    ) {
      await stage("Google Calendar", () => calendar(force));
      // If Google's diary is unavailable at the ordinary wake time, keep that wake time.
      if (meta(db, "health:Google Calendar", ""))
        setMeta(db, "calendarUncertainDay", sleep.date);
      else if (meta(db, "calendarUncertainDay", "") === sleep.date)
        setMeta(db, "calendarUncertainDay", "");
      sleep = sleepSchedule(db);
    }
    if (
      now >= sleep.base &&
      !accounts.calendar &&
      accounts.checked &&
      meta(db, "health:Аккаунт Calendar", "")
    ) {
      setMeta(db, "calendarUncertainDay", sleep.date);
      sleep = sleepSchedule(db);
    }
    if (closed) return;
    if (sleep.quiet) {
      // Only alarms already attached to a confirmed shift can reach the owner.
      due(true);
      await deliverNotices(true);
      if (meta(db, "displayedWake", 0) !== sleep.wake) {
        setMeta(db, "displayedWake", sleep.wake);
        invalid();
      }
      return;
    }
    if (meta(db, "awakeDay", "") !== sleep.date)
      setMeta(db, "awakeDay", sleep.date);
    await stage("Напоминания", async () => {
      due();
      await deliverNotices();
    });
    await stage("Поручения", () => team.reconcile());
    await Promise.all([
      accounts.bot && stage("Личный бот", () => receiveBot(false, botBatch)),
      accounts.telegram && stage("Избранное Telegram", () => saved()),
    ]);
    await scans(force);
    if (sleepSchedule(db).quiet || closed) return;
    morningAgenda();
    await stage("Запуск поручений", team.dispatch);
    invalid();
  }
  function run(force = false) {
    return (tick ??= sweep(force).finally(() => {
      tick = undefined;
    }));
  }
  bb.background.schedule("assistant-minute", "* * * * *", () => run());
  return { active, run, refreshCalendar };
}
