import { validateTelegramLength } from "./telegram-signature";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Integrations } from "./connections";
import {
  inspectMessageInput,
  inspectMessageMaterial,
  listedMessage,
  materialOutput,
  materialView,
} from "./message-materials";
import { readAttachment } from "./attachments";
import { sharedAccounts } from "./connections";
import {
  addFile,
  draftDigest,
  getDraft,
  notice,
  settings,
  type DB,
} from "./db";
import {
  draftInput,
  eventInput,
  periodInput,
  memoryInput,
  noteInput,
  taskInput,
  id,
  iso,
} from "./contract";
import { searchMail, readMail, importFile, putEvent } from "./google";
import type { LifeStore } from "./life";
import {
  classifyInput,
  matchInput,
  entryInput,
  billInput,
  birthdayInput,
  planInput,
  modeInput,
  finishInput,
  goalsInput,
  scenarioInput,
  balanceInput,
} from "./life-contract";
import { putPeriod, putPeriodShift } from "./calendar-periods";
import { calendarEntries } from "./calendar-entries";
import { matchingPlan, sameActionTitle } from "./owner-actions";
import { boardHistory } from "./board-history";
import { handoffRules } from "./routing";
import { reportInstructions } from "./reports";
import { tasks, selectLane } from "./tasks";

export function reminder(
  db: DB,
  n: z.infer<typeof noteInput>,
  fixedId?: string,
) {
  const due = new Date(n.due).toISOString(),
    key = fixedId || randomUUID();
  db.prepare(
    "INSERT OR IGNORE INTO reminders(id,title,detail,due,important,source) VALUES(?,?,?,?,?,?)",
  ).run(key, n.title, n.detail, due, +n.important, n.source);
  return (
    db
      .prepare(
        "SELECT id FROM reminders WHERE id=? OR (title=? AND due=? AND source=?) LIMIT 1",
      )
      .get(key, n.title, due, n.source) as { id: string }
  ).id;
}
export function remember(db: DB, n: z.infer<typeof memoryInput>) {
  db.prepare("INSERT OR REPLACE INTO facts VALUES(?,?,?)").run(
    n.name,
    n.value,
    n.source,
  );
}
export function planReminders(db: DB) {
  const plans = db
    .prepare(
      "SELECT p.*,e.title,e.place,e.start FROM shifts p LEFT JOIN events e ON e.id=p.event AND e.sync NOT IN ('gone','remove')",
    )
    .all() as {
    event: string;
    minutes: number;
    buffer: number;
    source: string;
    start: string | null;
    title: string;
    place: string;
  }[];
  for (const p of plans) {
    const prefix = "shift:" + p.event + ":";
    if (!p.start || Date.parse(p.start) <= Date.now()) {
      db.prepare("UPDATE reminders SET done=1 WHERE id IN (?,?,?)").run(
        prefix + "leave",
        prefix + "alarm",
        prefix + "brief",
      );
      continue;
    }
    const start = Date.parse(p.start),
      leave = start - (p.minutes + p.buffer) * 60000;
    const day = new Date(start + 10800000).toISOString().slice(0, 10),
      evening = Date.parse(day + "T21:00:00+03:00") - 86400000;
    const display = (t: number) =>
      new Date(t).toLocaleTimeString("ru-RU", {
        timeZone: "Europe/Moscow",
        hour: "2-digit",
        minute: "2-digit",
      });
    const items = [
      {
        key: "alarm",
        at: evening,
        title: "Поставить будильник · " + p.title,
        detail:
          "Смена в " + display(start) + ". Выезд в " + display(leave) + ".",
      },
      {
        key: "leave",
        at: leave,
        title: "Пора выезжать · " + p.title,
        detail:
          p.place +
          ". Дорога " +
          p.minutes +
          " мин, запас " +
          p.buffer +
          " мин. " +
          p.source,
      },
      {
        key: "brief",
        at: Math.min(
          Date.parse(day + "T" + settings(db).morning + ":00+03:00"),
          leave - 30 * 60000,
        ),
        title: "К смене · " + p.title,
        detail:
          "Начало " +
          display(start) +
          ". " +
          p.place +
          ". Выезд " +
          display(leave) +
          ".",
      },
    ];
    for (const a of items) {
      const due = new Date(a.at).toISOString(),
        key = prefix + a.key;
      const scheduled = db
        .prepare("SELECT due,detail FROM reminders WHERE id=?")
        .get(key) as { due: string; detail: string } | undefined;
      if (!scheduled) {
        if (a.key === "alarm" && Date.now() > leave) continue;
        reminder(
          db,
          {
            title: a.title,
            detail: a.detail,
            due,
            important: true,
            source: p.source,
          },
          key,
        );
      } else if (scheduled.due !== due || scheduled.detail !== a.detail)
        db.prepare(
          "UPDATE reminders SET title=?,detail=?,due=?,done=0,delivery='waiting',next=0 WHERE id=?",
        ).run(a.title, a.detail, due, key);
    }
  }
}
export function installWork(
  bb: BbPluginApi,
  db: DB,
  api: Integrations,
  team: ReturnType<typeof tasks>,
  changed: () => void,
  life: LifeStore,
) {
  const names: string[] = [];
  const history = boardHistory(db);
  function tool<S extends z.ZodObject, R>(
    name: string,
    description: string,
    schema: S,
    fn: (args: z.output<S>, thread: string, signal: AbortSignal) => R,
    render?: (result: Awaited<R>) => ReturnType<typeof materialOutput>,
  ) {
    names.push(name);
    bb.agents.registerTool({
      name,
      description,
      parameters: schema,
      async execute(raw, ctx) {
        const args = schema.parse(raw);
        if (name !== "assistant_delegate") {
          const worker = db
            .prepare("SELECT 1 FROM jobs WHERE thread=?")
            .get(ctx.threadId);
          if (!worker && ctx.projectId !== team.workspace())
            throw Error("Инструмент доступен в рабочем треде ассистента");
        }
        const result = await fn(args, ctx.threadId, ctx.signal);
        changed();
        return render ? render(result) : JSON.stringify(result ?? { ok: true });
      },
    });
  }
  tool(
    "assistant_delegate",
    "Передать поручение (start), посмотреть результат (status с jobId) или продолжить то же дело (reply с jobId и text). Покажи previewDirective отдельной строкой.",
    taskInput.extend({
      text: taskInput.shape.text.optional(),
      jobId: id.optional(),
      operation: z.enum(["start", "status", "reply"]).default("start"),
    }),
    async (p, origin) => {
      let j;
      if (p.operation === "start") {
        if (!p.text || p.jobId)
          throw Error("Для нового поручения нужен текст без jobId");
        j = await team.startHandoff(
          origin,
          p.text,
          p.lane || selectLane(p.text),
          p.key,
        );
      } else {
        j = p.jobId && team.fromOrigin(origin, p.jobId);
        if (!j) throw Error("В этом разговоре такого поручения нет");
        if (p.operation === "reply") {
          if (!p.text) throw Error("Нужен текст уточнения");
          team.addReply(j.id, p.key || p.text, p.text);
          await team.dispatch();
        }
      }
      return {
        ...team.fetchJob(j.id),
        previewDirective: '::assistant-handoff{id="' + j.id + '"}',
      };
    },
  );
  tool(
    "assistant_context",
    "Прочитать память, правила, активные обещания и расписание.",
    z.object({}),
    () => ({
      prefs: settings(db),
      boardChanges: history.recent(50),
      personalPlans: life.activePlans(),
      commitments: team.commitments.search("", false, 70),
      facts: db
        .prepare("SELECT * FROM facts ORDER BY rowid DESC LIMIT 100")
        .all(),
      reminders: db
        .prepare(
          "SELECT title,detail,due,source FROM open_reminders ORDER BY due LIMIT 70",
        )
        .all(),
      events: calendarEntries(db, new Date().toISOString().slice(0, 10), 70),
      sources: {
        telegram: !!sharedAccounts(db).telegram,
        gmail: !!sharedAccounts(db).gmail,
        calendar: sharedAccounts(db).calendar,
        drive: sharedAccounts(db).drive,
        routes: !!sharedAccounts(db).routes,
      },
    }),
  );
  tool(
    "secretary_chats",
    "Найти диалог по имени среди последних диалогов Telegram.",
    z.object({ query: z.string().max(100) }),
    async ({ query }) =>
      (await api.chats())
        .filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 50),
  );
  tool(
    "secretary_messages",
    "Прочитать историю или одно сообщение по message, в том числе контекст по replyToId. В ответе для владельца используй [chatName](sourceUrl) вместо служебного chat.",
    z.object({
      chat: id,
      message: z.number().int().positive().optional(),
      search: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(60).default(30),
      after: z.number().int().min(0).optional(),
    }),
    async (p) => {
      const watches = settings(db).watches;
      if (p.message) {
        const m = await api.messageById(p.chat, p.message);
        return m ? [listedMessage(m, watches)] : [];
      }
      return (await api.messages(p.chat, p.after, p.search, p.limit)).map((m) =>
        listedMessage(m, watches),
      );
    },
  );
  tool(
    "secretary_inspect_message",
    "Прочитать содержимое конкретного файла, фото, голосового или ссылки из сообщения Telegram. Укажи цель, для ссылки — linkIndex из secretary_messages. Параметр page выбирает страницу PDF, sheet и find выбирают лист и строки XLSX. Для разового запроса согласия в ручном поручении выставь requestReview.",
    inspectMessageInput,
    (p, threadId, signal) =>
      inspectMessageMaterial(api, p, {
        watches: settings(db).watches,
        transcribe: (file) => bb.sdk.system.transcribeVoice({ file, signal }),
        approve: async (review) => {
          const answer = await bb.ui.requestInput(
            {
              threadId,
              rendererId: "read-material-link",
              title: "Прочитать ссылку из Telegram?",
              payload: review,
            },
            { signal },
          );
          return answer.outcome === "submitted" && answer.value === true;
        },
      }),
    (result) => result,
  );
  tool(
    "secretary_telegram_file",
    "Сохранить оригинал в BB для вложения в согласуемый черновик. Для просмотра используй secretary_inspect_message.",
    z.object({ chat: id, message: z.number().int().positive() }),
    (p) => api.telegramFile(p.chat, p.message),
  );
  tool(
    "secretary_file_text",
    "Прочитать сохранённый документ или посмотреть изображение. Укажи ID файла.",
    z.object({ file: id, ...materialView }),
    (p) =>
      readAttachment(db, p.file, {
        page: p.page,
        sheet: p.sheet,
        find: p.find,
      }),
    ({ image, ...value }) => materialOutput(value, image),
  );
  tool(
    "secretary_mail_search",
    "Найти письма Gmail по запросу.",
    z.object({ query: id, page: id.optional() }),
    (p) => searchMail(api, p.query, p.page),
  );
  tool(
    "secretary_mail_read",
    "Прочитать письмо с перечнем вложений.",
    z.object({ message: id }),
    (p) => readMail(api, p.message),
  );
  tool(
    "secretary_mail_file",
    "Сохранить оригинальное вложение из письма для черновика.",
    z.object({ message: id, index: z.number().int().min(0) }),
    (p) => importFile(db, api, p.message, p.index),
  );
  tool(
    "secretary_csv",
    "Создать таблицу CSV с заголовками и строками, вернуть ID вложения.",
    z.object({
      name: id,
      headers: z.array(id).min(1).max(30),
      rows: z.array(z.array(z.string().max(1000)).max(30)).max(1000),
    }),
    (p) => {
      if (p.rows.some((r) => r.length !== p.headers.length))
        throw Error("Проверь число столбцов");
      const cell = (s: string) =>
        '"' +
        (/^[\s]*[=+@-]/.test(s) ? "'" : "") +
        s.replaceAll('"', '""') +
        '"';
      return addFile(
        db,
        p.name.replace(/\.csv$/i, "") + ".csv",
        Buffer.from(
          "\ufeff" +
            [p.headers, ...p.rows]
              .map((r) => r.map(cell).join(";"))
              .join("\r\n"),
        ),
      );
    },
  );
  tool(
    "secretary_commitments",
    "Найти обязательства владельца по заголовку и получить ID, состояние и источник. Пустой запрос вернёт список.",
    z.object({
      query: z.string().max(300).default(""),
      includeDone: z.boolean().default(false),
      limit: z.number().int().min(1).max(70).default(30),
      offset: z.number().int().nonnegative().default(0),
    }),
    (p) => team.commitments.search(p.query, p.includeDone, p.limit, p.offset),
  );
  tool(
    "secretary_board_priority",
    "Установить важность существующей карточки по ID. Учитывай явную просьбу владельца, последствия пропуска и срок.",
    z.object({
      entity: z.enum(["plan", "commitment"]),
      id,
      important: z.boolean(),
    }),
    (p) =>
      p.entity === "plan"
        ? life.setImportant(p.id, p.important)
        : team.commitments.setImportant(p.id, p.important),
  );
  tool(
    "secretary_complete_commitment",
    "По сообщению владельца о выполнении закрыть найденное обязательство и его напоминания. Для отмены отметки передай done=false. При нескольких совпадениях уточни выбор.",
    z.object({ id, done: z.boolean().default(true) }),
    (p) => team.commitments.set(p.id, p.done),
  );
  tool(
    "secretary_commitment",
    "Записать подтверждённое обещание (action) или требуемый выбор (decision), с первичным источником и устойчивым ключом пункта в нём. due укажи только при подтверждённом точном времени напоминания. Сверь с личными планами и завершёнными карточками. existingId связывает новый источник того же результата с выбранной карточкой.",
    z.object({
      kind: z.enum(["action", "decision"]),
      title: noteInput.shape.title,
      detail: noteInput.shape.detail,
      source: noteInput.shape.source,
      key: id,
      due: iso.optional(),
      existingId: id.optional(),
      existingPlanKey: planInput.shape.key.optional(),
      important: z.boolean().optional(),
    }),
    (p, thread) =>
      db.transaction(() => {
        if (p.existingId && p.existingPlanKey)
          throw Error("Укажи одну карточку.");
        if (!p.existingId) {
          const plan = matchingPlan(db, p.title, [p.source], p.existingPlanKey);
          if (p.existingPlanKey && plan?.key !== p.existingPlanKey)
            throw Error("Проверь ключ и заголовок личного плана.");
          if (plan) {
            if (p.source !== plan.source)
              db.prepare(
                "INSERT OR IGNORE INTO plan_sources(plan,source) VALUES(?,?)",
              ).run(plan.key, p.source);
            if (p.due && !plan.done)
              life.attachReminder(
                plan.key,
                reminder(db, {
                  ...p,
                  due: p.due,
                  important: p.important ?? false,
                }),
              );
            return { planKey: plan.key, done: !!plan.done };
          }
        }
        const commitmentId = team.commitments.record(p, thread);
        if (p.due) {
          const reminderId = reminder(db, {
            ...p,
            due: p.due,
            important: p.important ?? true,
          });
          team.commitments.attachReminder(reminderId, commitmentId);
        }
        return { id: commitmentId };
      })(),
  );
  tool(
    "secretary_remind",
    "Записать напоминание с точным сроком и источником. Для существующего обязательства передай commitmentId.",
    noteInput,
    (p) =>
      db.transaction(() => {
        const reminderId = reminder(db, p);
        team.commitments.attachReminder(reminderId, p.commitmentId);
        if (!p.commitmentId) team.commitments.promoteReminder(reminderId);
        return reminderId;
      })(),
  );
  tool(
    "secretary_memory",
    "Запомнить или уточнить устойчивый факт с проверяемым источником.",
    memoryInput,
    (p) => remember(db, p),
  );
  tool(
    "secretary_calendar_period",
    "Сохранить единый период проекта. firstDay и lastDay включительны по Москве. Сначала проверь events в assistant_context. Передай existingEventId уже существующего периода из BB, особенно если он был создан вручную. Ключ относится ко всему мероприятию. Новый вызывной продлевает тот же период.",
    periodInput,
    (p) => putPeriod(db, p),
  );
  tool(
    "secretary_calendar",
    "Внести событие с подтверждённым временем. Для смены или встречи внутри проекта передай periodId из secretary_calendar_period и стабильный key. Если timed-событие уже есть, передай также existingEventId. meeting=true публикует самостоятельную встречу в Google. Вызывной хранит время внутри проекта. Отдельная встреча без проекта использует key своего источника.",
    eventInput,
    (p) => {
      if (p.periodId)
        return putPeriodShift(db, {
          ...p,
          periodId: p.periodId,
          publish: p.meeting,
        });
      if (p.existingEventId)
        throw Error("Для привязки существующего события нужен periodId");
      return putEvent(db, p);
    },
  );
  tool(
    "secretary_board_changes",
    "Прочитать изменения статусов доски после seq. actor=owner означает решение владельца. Для более свежей версии при повторном чтении продолжай после последнего seq.",
    z.object({
      after: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(100).default(50),
    }),
    (p) => history.after(p.after, p.limit),
  );
  tool(
    "secretary_route",
    "Оценить дорогу на автомобиле с учётом трафика на время отправления.",
    z.object({ from: z.string().max(350).optional(), to: id, departure: iso }),
    (p) => api.route(p.from || settings(db).home, p.to, p.departure),
  );
  tool(
    "secretary_shift",
    "Назначить выезд, вечернее напоминание о будильнике и утреннюю сводку к смене. Используй подтверждённую оценку или маршрут.",
    z.object({
      event: id,
      minutes: z.number().int().positive().max(1440),
      buffer: z.number().int().min(0).max(180).optional(),
      source: id,
    }),
    (p) => {
      if (
        !db
          .prepare("SELECT 1 FROM events WHERE id=? AND allDay=0 AND start>?")
          .get(p.event, new Date().toISOString())
      )
        throw Error("Нужна предстоящая смена с точным временем");
      db.prepare("INSERT OR REPLACE INTO shifts VALUES(?,?,?,?)").run(
        p.event,
        p.minutes,
        p.buffer ?? settings(db).buffer,
        p.source,
      );
      planReminders(db);
      return db
        .prepare("SELECT title,due FROM reminders WHERE id LIKE ?")
        .all("shift:" + p.event + ":%");
    },
  );
  tool(
    "secretary_draft",
    "Подготовить черновик конкретному адресату. Владелец может отредактировать текст перед согласованием. Упоминая диалог Telegram в черновике, указывай его имя и проверенную ссылку из sourceUrl; числовой chat оставляй в параметрах инструмента. Для Gmail файлы — ID ранее сохранённых вложений. Отправка — только после личного согласования.",
    draftInput,
    async (p) => {
      const c = sharedAccounts(db);
      let recipient = p.recipient,
        label = recipient,
        account = "";
      if (p.channel === "telegram") {
        if (!c.telegram) throw Error("Личный Telegram ещё не подключён");
        if (p.files.length || p.body.length > 4096 || p.subject)
          throw Error(
            "Для Telegram подготовь текст до 4096 символов без темы и вложений",
          );
        const peer = await api.peer(recipient);
        recipient = peer.id;
        label = peer.name;
        account = c.telegram;
      } else {
        recipient = z.email().parse(recipient);
        if (!p.subject || /[\r\n]/.test(p.subject))
          throw Error("Укажи тему письма в одну строку");
        account = await api.google.email();
      }
      const files = p.files.map((id) => {
        const f = db
          .prepare("SELECT id,name,bytes FROM files WHERE id=?")
          .get(id) as { id: string; name: string; bytes: number } | undefined;
        if (!f) throw Error("Вложение не найдено");
        return f;
      });
      if (files.reduce((n, f) => n + f.bytes, 0) > 18 * 1024 * 1024)
        throw Error("Вложения превышают 18 МБ");
      const prefs = settings(db);
      const d = {
        signature:
          p.channel === "telegram" && prefs.signTelegram
            ? prefs.telegramSignature
            : undefined,
        channel: p.channel,
        recipient,
        label,
        account,
        subject: p.subject,
        body: p.body,
        files,
      };
      validateTelegramLength(d);
      const digest = draftDigest(d),
        existing = db
          .prepare("SELECT id FROM drafts WHERE digest=? AND status='pending'")
          .get(digest) as { id: string } | undefined;
      if (existing) return getDraft(db, existing.id);
      const draftId = randomUUID().replaceAll("-", "").slice(0, 20);
      db.prepare(
        "INSERT INTO drafts(id,channel,recipient,label,account,subject,body,files,status,created,digest,signature) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        draftId,
        p.channel,
        recipient,
        label,
        account,
        p.subject,
        p.body,
        JSON.stringify(files),
        "pending",
        Date.now(),
        digest,
        d.signature ?? null,
      );
      notice(
        db,
        "На согласование · " + label,
        p.subject || p.body.slice(0, 180),
        "draft:" + draftId,
      );
      return getDraft(db, draftId);
    },
  );
  tool(
    "secretary_personal",
    "Прочитать личный план, дни рождения, режим отдыха и финансовые записи.",
    z.object({}),
    () => life.snapshot(),
  );
  tool(
    "secretary_classify",
    "Исправить налоговую категорию подтверждённой операции.",
    classifyInput,
    (p) => life.writes.classify(p),
  );
  tool(
    "secretary_match",
    "Сверить существующую оплату по выписке с ожидаемым обязательством без двойного списания.",
    matchInput,
    (p) => life.writes.match(p),
  );
  tool(
    "secretary_money",
    "Записать операцию в рублях, amount — целые копейки; key — стабильный идентификатор операции в источнике. Факты и ожидания раздельно.",
    entryInput,
    (p) => life.writes.entry(p),
  );
  tool(
    "secretary_balance",
    "Записать подтверждённые владельцем начальный остаток на начало дня, резерв, остаток налога и его ставку. Деньги в копейках.",
    balanceInput,
    (p) => life.writes.cashSettings(p),
  );
  tool(
    "secretary_bill",
    "Внести обязательный налоговый или бытовой платёж, разовый или ежемесячный. Сумма в копейках.",
    billInput,
    (p) => life.writes.bill(p),
  );
  tool(
    "secretary_settle",
    "Пометить ожидаемую операцию оплаченной или полученной по подтверждению владельца или выписке.",
    z.object({ key: id, day: z.iso.date() }),
    (p) => life.writes.settle(p),
  );
  tool(
    "secretary_forecast",
    "Проверить доступность покупки сегодня с резервами, налогом, платежами и кассовым разрывом до даты. cost в копейках.",
    scenarioInput,
    (p) => life.forecast(p),
  );
  tool(
    "secretary_birthday",
    "Запомнить день рождения важного человека с источником и ежегодным напоминанием.",
    birthdayInput,
    (p) => life.writes.birthday(p),
  );
  tool(
    "secretary_telegram_birthday",
    "Проверить опубликованную дату рождения конкретного близкого в личном Telegram.",
    z.object({ person: id }),
    (p) => api.birthday(p.person),
  );
  tool(
    "secretary_plan",
    "Записать мягкий план или явное обещание с областью жизни. Дата без времени.",
    planInput,
    (p) => {
      const existing = matchingPlan(db, p.title, [p.source], p.key);
      if (existing && (existing.day === p.day || existing.key === p.key))
        return { planKey: existing.key, done: !!existing.done };
      const matches = team.commitments
        .search(p.title.replace(/[.!]$/u, ""), true, 70)
        .filter(
          (c) =>
            sameActionTitle(c.title, p.title) &&
            (c.source === p.source || c.evidence?.includes(p.source)),
        );
      if (
        matches.length === 1 &&
        (!matches[0].plannedDay || matches[0].plannedDay === p.day)
      ) {
        team.commitments.schedule(matches[0].id, p.day);
        return { id: matches[0].id, done: matches[0].done };
      }
      life.writes.plan(p);
      return { planKey: p.key };
    },
  );
  tool(
    "secretary_rest",
    "Включить или выключить день отдыха. При включении переносит гибкие дела, сохраняет обещания.",
    modeInput,
    (p) => life.writes.dayMode(p),
  );
  tool(
    "secretary_time",
    "Отметить реальное время, уделённое делу.",
    finishInput,
    (p) => life.writes.planDone(p),
  );
  tool(
    "secretary_week",
    "Сохранить названный владельцем мягкий недельный ориентир в минутах по сфере жизни.",
    goalsInput,
    (p) => life.writes.weekly(p),
  );
  bb.agents.configure((ctx) =>
    ctx.pluginMetadata.assistantJob || ctx.project.id === team.workspace()
      ? {
          tools: names.filter((n) => n !== "assistant_delegate"),
          skills: ["personal-assistant"],
          instructions:
            team.policy +
            "\nВ этом проекте поручение выполняй прямо в текущем треде. Подготовленные результаты сохраняй в общей папке проекта. Входящие материалы Telegram просматривай через secretary_inspect_message. Для запрошенного отчёта: " +
            reportInstructions,
        }
      : {
          tools: ["assistant_delegate"],
          skills: ["personal-assistant"],
          instructions: handoffRules,
        },
  );
}
