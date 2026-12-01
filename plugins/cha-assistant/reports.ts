import { createHash } from "node:crypto";
import { attendanceOnly, actionReview, hasAction } from "./owner-actions";
import { Lexer, type Token, type Tokens } from "marked";
import { meta, setMeta, type DB } from "./db";
import { commitmentStore } from "./commitments";
import type { Report } from "./report-contract";

type Section = Report["sections"][number];
type Item = Section["items"][number];
type ReportJob = {
  id: string;
  key: string;
  title: string;
  prompt: string | null;
  created: number;
};

export const reportInstructions =
  actionReview +
  " " +
  "Перед составлением сводки проверь secretary_board_changes после последней прочитанной записи и актуальные статусы. " +
  "Верни один полный отчёт в финальном сообщении обычным Markdown для чтения в BB и Telegram. " +
  "Укажи в заголовке тему и дату, далее используй только подходящие непустые разделы: «Расписание», «Действия владельца», «Решения владельца», «К сведению». " +
  "Каждый факт, вопрос или следующий шаг оформи отдельным пунктом с подробностями, датой или временем по Москве и ссылкой [источник](URL), если она известна. Иначе назови реальный источник словами. " +
  "Пиши следующий шаг глаголом в неопределённой форме, например «Позвонить координатору». В действия включай только подтверждённые действия самого владельца; в решения — конкретный выбор, который требуется от него. Планы проверки ассистента, действия других людей, общие темы, завершённые события и отсутствие данных относятся к сведениям. " +
  "Для пункта из secretary_commitments сохрани точный заголовок и исходную ссылку. В конце пункта добавь скрытую ссылку на ID в виде <!-- commitment:UUID -->, подставив полученный ID. Оформляй заголовок пункта полужирным, заканчивай его точкой и затем добавляй детали. Не создавай напоминания или дела только из формулировок отчёта. Не выводи технические блоки UI, код или JSON.";

export function reportKind(
  key: string,
  prompt: string,
  result = "",
): Report["kind"] | null {
  if (key.startsWith("morning:")) return "morning";
  if (key.startsWith("brief:")) return "shift";
  if (!/^(?:button|handoff|ui|bot|saved):/.test(key)) return null;
  const request = prompt.toLowerCase().replaceAll("ё", "е");
  // Reading or reconciling an existing report is a different assignment.
  const deliverables = request.matchAll(
    /(?:^|[^а-я])(сводк[ау]|отчет|дайджест|брифинг|обзор)(?![а-я])/gu,
  );
  const direct =
    /^(?:мне|пожалуйста|нужна?|нужен|оперативн[а-я]+|утренн[а-я]+|вечерн[а-я]+|ежедневн[а-я]+|еженедельн[а-я]+|кратк[а-я]+|итогов[а-я]+)$/u;
  const asked =
    /(?:^|[^а-я])(?:подготовь|подготовить|составь|составить|собери|собрать|сформируй|сформировать|сделай|сделать|дай|покажи|пришли|напиши|предоставь)(?:\s+(?:мне|пожалуйста|для меня|по ним|по итогам|[а-я-]+(?:ый|ий|ую|ой)))*$/u;
  for (const deliverable of deliverables) {
    const before = request.slice(0, deliverable.index).trim();
    if (
      !before ||
      before.split(/\s+/u).every((word) => direct.test(word)) ||
      asked.test(before)
    )
      return "requested";
  }
  // Worker can identify a requested digest from the meaning of a free-form
  // assignment, e.g. “Что у меня нового за неделю?”.
  if (
    /^#{1,2}\s+(?:отч[её]т|сводка|обзор|дайджест)(?:$|[\s:—–])/iu.test(
      result.trimStart(),
    ) &&
    /^#{2,3}\s+(?:к сведению|расписание|действия владельца|решения владельца)\s*$/imu.test(
      result,
    )
  )
    return "requested";
  return null;
}

function category(title: string): Item["kind"] {
  const t = title.toLowerCase().replaceAll("ё", "е").trim();
  if (
    /^(?:действия владельца|задачи владельца|что сделать владельцу|обещания владельца)(?:$|[.:])/u.test(
      t,
    )
  )
    return "action";
  if (/^(?:решения владельца|что решить владельцу)(?:$|[.:])/u.test(t))
    return "decision";
  if (/^(?:расписание|выезды|календарь|тайминг)(?:$|[.,: ])/u.test(t))
    return "schedule";
  return "info";
}

function itemKind(title: string, text: string): Item["kind"] {
  const kind = category(title);
  const t = text.toLowerCase().replaceAll("ё", "е");
  if (
    /^(?:нет(?: |$)|ничего |никаких |все (?:решено|выполнено)|(?:действий|решений|задач|подтвержденных [а-я]+|выездов|событий) (?:нет|не |пока нет)|(?:ассистент[уа]?|агент[уа]?|мне как ассистенту)\s*[:—– -]|(?:проверю|соберу|уточню|запрошу|ждем|ожидаем) |если )/u.test(
      t,
    )
  )
    return "info";
  if (kind === "schedule" || attendanceOnly(t.split(/[.!?](?:\s|$)/u)[0]))
    return "schedule";
  if (/^к сведению(?:$|[.:])/iu.test(title.trim())) return "info";
  const owner =
    /^(?:владельцу (?:нужно|предстоит)|владелец (?:обещал|должен)|ты (?:обещал|должен))\s/u.test(
      t,
    );
  const nextStep =
    /(?:^|[—–:]\s+)(?:(?:нужно|необходимо) )?(?:[а-я-]+(?:ать|ять|еть|ить|нуть|сти|зти|йти|чь)(?:ся)?|иди|напиши|выбери|проверь|подтверди|реши)(?=$|[\s,.!?…:])/u.test(
      t,
    );
  if (kind === "action" || kind === "decision")
    return owner ||
      nextStep ||
      (kind === "decision" &&
        /(?:какой|который|ли|выбираешь|согласен).+\?/u.test(t))
      ? kind
      : "info";
  if (
    /^(?:важн[а-я]+ )?обещани[ея](?:$| владельца$)/iu.test(title.trim()) &&
    nextStep
  )
    return "action";
  // An open topic in an old report does not establish an owner's commitment.
  if (
    /^вопросы.*решени/u.test(title.toLowerCase()) &&
    /(?:^|[—–:]\s*)(?:подтвердить|решить|утвердить|согласовать|выбрать|ответить|уточнить|проверить)(?=$|[\s,.!?…:])/u.test(
      t,
    )
  )
    return "decision";
  return owner ? "action" : "info";
}

function safeLink(href: string) {
  try {
    return ["http:", "https:", "tg:"].includes(new URL(href).protocol);
  } catch {
    return false;
  }
}

function readable(tokens: Token[], links: Item["links"]): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case "space":
        case "br":
          return "\n";
        case "html":
        case "def":
        case "hr":
        case "checkbox":
          return "";
        case "code":
          return /^(?:ui|app|json|jsonl|javascript|html)\b/i.test(
            token.lang || "",
          )
            ? ""
            : token.text;
        case "link":
        case "image": {
          const label = readable(token.tokens ?? [], []) || token.text;
          if (safeLink(token.href) && !links.some((l) => l.url === token.href))
            links.push({ label, url: token.href });
          return label;
        }
        case "list":
          return (
            "\n" +
            (token as Tokens.List).items
              .map((item) => readable(item.tokens, links))
              .join("\n")
          );
        default:
          if ("tokens" in token && token.tokens)
            return readable(token.tokens, links);
          return "text" in token ? token.text : "";
      }
    })
    .join("");
}

function boardReference(
  tokens: Token[],
): Pick<Item, "commitmentId" | "planKey"> | undefined {
  for (const token of tokens) {
    if (token.type === "html") {
      const tag = token.raw.trim();
      const id =
        /^<!--\s*commitment:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s*-->$/iu.exec(
          tag,
        )?.[1];
      if (id) return { commitmentId: id };
      const key = /^<!--\s*plan:([^<>\r\n]{1,180}?)\s*-->$/u.exec(tag)?.[1];
      if (key) return { planKey: key };
    } else if ("tokens" in token && token.tokens) {
      const ref = boardReference(token.tokens);
      if (ref) return ref;
    }
  }
}

function isTechnical(text: string) {
  if (!/^[{[]/.test(text.trimStart())) return false;
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object";
  } catch {
    return false;
  }
}

export function projectReport(source: string, fallbackTitle: string) {
  const sections: Section[] = [];
  let title = fallbackTitle,
    heading = "Главное",
    firstBlock = true,
    hasReportHeading = false;
  const add = (value: string, links: Item["links"], tokens: Token[] = []) => {
    const text = value.trim();
    if (!text || isTechnical(text)) return;
    let current = sections.at(-1);
    if (!current || current.title !== heading) {
      current = { title: heading, items: [] };
      sections.push(current);
    }
    const item: Item = { text, links, kind: itemKind(heading, text) };
    Object.assign(item, boardReference(tokens));
    let lead: Token | undefined = tokens[0];
    while (
      (lead?.type === "text" || lead?.type === "paragraph") &&
      lead.tokens?.length
    )
      lead = lead.tokens[0];
    if (lead?.type === "strong") {
      const headline = readable([lead], []).trim();
      const detail = text.slice(headline.length).trim();
      if (
        (/[.!?…:]$/u.test(headline) ||
          (item.kind === "action" && hasAction(headline))) &&
        text.startsWith(headline)
      ) {
        item.headline = headline;
        item.detail = detail;
      }
    }
    if (
      !item.headline &&
      (item.kind === "action" || item.kind === "decision")
    ) {
      let summary = text.split(/\s+источник\s*[:—–-]/iu, 1)[0];
      for (const { label } of [...links].reverse())
        if (label && summary.endsWith(" " + label))
          summary = summary.slice(0, -label.length).trimEnd();
      const first =
        /^[^\n]+?[.!?](?=\s+[А-ЯЁA-Z]|$)/u.exec(summary)?.[0] ?? summary;
      if (first && first !== text) {
        item.headline = first;
        item.detail = text.slice(first.length).trim();
      }
    }
    current.items.push(item);
  };
  for (const token of Lexer.lex(source)) {
    if (["space", "hr", "def", "html"].includes(token.type)) continue;
    const inline: Token[] = ("tokens" in token && token.tokens) || [];
    // Older reports have standalone strong paragraphs instead of ATX headings.
    const strongHeading =
      token.type === "paragraph" &&
      inline[0]?.type === "strong" &&
      !/[.!?…]$/u.test(inline[0].text.trim()) &&
      (inline.length === 1 ||
        (inline.length === 2 && inline[1].raw.trim() === ":"));
    if (token.type === "heading" || strongHeading) {
      const name = readable(inline, []).trim().replace(/:$/, "");
      if (name) {
        if (
          firstBlock &&
          token.type === "heading" &&
          category(name) === "info" &&
          !/^(?:к сведению|вопросы|важное|источники)(?:$|[.,: ])/iu.test(name)
        )
          title = name;
        else heading = name;
        if (
          category(name) !== "info" ||
          /^(?:отч[её]т|сводка|обзор|дайджест|важное обещание|обещания|вопросы|к сведению)(?:$|[.,: —–])/iu.test(
            name,
          )
        )
          hasReportHeading = true;
      }
    } else if (token.type === "list") {
      for (const item of (token as Tokens.List).items) {
        const links: Item["links"] = [];
        add(readable(item.tokens, links), links, item.tokens);
      }
    } else if (token.type === "table") {
      const table = token as Tokens.Table;
      const headers = table.header.map((c) => readable(c.tokens, []));
      for (const row of table.rows) {
        const links: Item["links"] = [];
        add(
          row
            .map((cell, i) => {
              const value = readable(cell.tokens, links);
              return value && (headers[i] ? headers[i] + ": " + value : value);
            })
            .filter(Boolean)
            .join(" · "),
          links,
        );
      }
    } else {
      const links: Item["links"] = [];
      add(readable([token], links), links, [token]);
    }
    firstBlock = false;
  }
  return { title, sections, hasReportHeading };
}

const dayAt = (time: number) =>
  new Date(time + 10800000).toISOString().slice(0, 10);
function reportDay(job: ReportJob) {
  const morning = /^morning:(\d{4}-\d{2}-\d{2})$/.exec(job.key);
  if (morning) return morning[1];
  const brief = /^brief:.+:(\d{4}-\d{2}-\d{2}T.+)$/.exec(job.key);
  if (brief && Number.isFinite(Date.parse(brief[1])))
    return dayAt(Date.parse(brief[1]));
  return dayAt(job.created);
}

export function reportStore(db: DB) {
  // The source and its projection are committed together. A later agent turn
  // may clear jobs.result or answer a follow-up; neither destroys the report.
  db.exec(
    "CREATE TABLE IF NOT EXISTS report_versions (" +
      "seq INTEGER PRIMARY KEY, job TEXT NOT NULL, digest TEXT NOT NULL, kind TEXT NOT NULL," +
      "title TEXT NOT NULL, day TEXT NOT NULL, created INTEGER NOT NULL, notice TEXT, text TEXT NOT NULL, sections TEXT NOT NULL," +
      "UNIQUE(job,digest));" +
      "CREATE INDEX IF NOT EXISTS report_by_job ON report_versions(job,seq DESC);",
  );
  const commitments = commitmentStore(db);
  // Each archived version, including versions outside the board window, is
  // projected once. Migration and its checkpoints share the same transaction.
  db.transaction(() => {
    const versions = db
      .prepare(
        `SELECT v.seq,v.job AS id,v.title,v.day,v.created,v.sections,j.thread
      FROM report_versions v LEFT JOIN jobs j ON j.id=v.job
      WHERE NOT EXISTS(SELECT 1 FROM commitment_versions c WHERE c.seq=v.seq) ORDER BY v.seq`,
      )
      .all() as (Pick<Report, "id" | "title" | "day" | "thread" | "created"> & {
      seq: number;
      sections: string;
    })[];
    for (const v of versions)
      commitments.capture(
        v.seq,
        { ...v, sections: JSON.parse(v.sections) },
        true,
      );
  })();
  const capture = db.transaction(
    (
      job: ReportJob,
      text: string,
      created: number,
      notice: string | null,
      legacy = false,
    ) => {
      const kind = reportKind(job.key, job.prompt || job.title, text);
      if (!kind || !text.trim()) return null;
      const digest = createHash("sha256").update(text).digest("hex");
      const previous = db
        .prepare(
          "SELECT digest FROM report_versions WHERE job=? ORDER BY seq DESC LIMIT 1",
        )
        .get(job.id) as { digest: string } | undefined;
      const projection = projectReport(text, job.title);
      if (
        previous?.digest === digest ||
        !projection.sections.length ||
        (previous && !projection.hasReportHeading)
      )
        return {
          ...projection,
          inserted: false,
          replay: previous?.digest === digest,
        };
      const inserted = db
        .prepare(
          "INSERT OR IGNORE INTO report_versions(job,digest,kind,title,day,created,notice,text,sections) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .run(
          job.id,
          digest,
          kind,
          projection.title,
          reportDay(job),
          created,
          notice,
          text,
          JSON.stringify(projection.sections),
        );
      if (inserted.changes) {
        const jobThread = db
          .prepare("SELECT thread FROM jobs WHERE id=?")
          .get(job.id) as { thread: string | null } | undefined;
        commitments.capture(
          Number(inserted.lastInsertRowid),
          {
            id: job.id,
            title: projection.title,
            day: reportDay(job),
            created,
            thread: jobThread?.thread || null,
            sections: projection.sections,
          },
          legacy,
        );
      }
      return {
        ...projection,
        inserted: !!inserted.changes,
        replay: !inserted.changes,
      };
    },
  );
  if (!meta(db, "reportsBackfilled", false)) {
    db.transaction(() => {
      const rows = db
        .prepare(
          "SELECT j.*,r.prompt,n.id notice,n.created completed FROM jobs j LEFT JOIN requests r ON r.id=j.id " +
            "LEFT JOIN notices n ON n.id=(SELECT n1.id FROM notices n1 WHERE n1.id GLOB 'job:'||j.id||':done:*' " +
            "AND n1.body=substr(j.result,1,3500) ORDER BY n1.created DESC LIMIT 1) " +
            "WHERE j.status='done' AND j.result!=''",
        )
        .all() as (ReportJob & {
        result: string;
        notice: string | null;
        completed: number | null;
      })[];
      for (const row of rows)
        capture(
          row,
          row.result,
          row.completed ?? row.created,
          row.notice,
          true,
        );
      setMeta(db, "reportsBackfilled", true);
    })();
  }
  db.transaction(commitments.reconcileReminders)();
  function list(): Report[] {
    const rows = db
      .prepare(
        "SELECT v.seq,v.job id,j.thread,v.kind,v.title,v.day,v.created,v.text,v.sections, " +
          "(SELECT json_group_array(notice) FROM report_versions WHERE job=v.job AND notice IS NOT NULL) noticeIds " +
          "FROM report_versions v JOIN jobs j ON j.id=v.job " +
          "WHERE v.seq=(SELECT max(seq) FROM report_versions WHERE job=v.job) " +
          "ORDER BY v.created DESC,v.seq DESC LIMIT 32",
      )
      .all() as (Omit<Report, "sections" | "noticeIds"> & {
      seq: number;
      sections: string;
      noticeIds: string;
    })[];
    return rows.map(({ seq, ...row }) => ({
      ...row,
      noticeIds: JSON.parse(row.noticeIds),
      sections: commitments.apply(seq, JSON.parse(row.sections)),
    }));
  }
  return { capture, list, commitments };
}

// Telegram receives a human-readable copy. The complete Markdown remains on the board.
export function reportNotice(sections: Section[]) {
  const text = sections
    .map(
      (section) =>
        section.title +
        "\n" +
        section.items
          .map(
            (item) =>
              "• " +
              item.text +
              item.links
                .filter((l) => !item.text.includes(l.url))
                .map((l) => "\n" + l.url)
                .join(""),
          )
          .join("\n"),
    )
    .join("\n\n");
  return !text
    ? "Открой полный ответ в треде поручения."
    : text.length <= 3500
      ? text
      : text.slice(0, 3440).trimEnd() +
        "\n\nПолный отчёт — на доске ассистента.";
}
