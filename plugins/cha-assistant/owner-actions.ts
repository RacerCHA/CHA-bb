import type { DB } from "./db";

// Calendar participation describes where the owner will be. A task must have
// a separate outcome, even when it mentions the same project or shift.
const word = (value: string) =>
  value.normalize("NFKC").toLowerCase().replaceAll("ё", "е").trim();
const infinitive =
  /(?:^|[^а-я])(?:[а-я-]+(?:ать|ять|еть|ить|нуть|сти|зти|йти|чь)(?:ся)?|взять|выбрать)(?=$|[^а-я])/u;
export function hasAction(title: string) {
  return infinitive.test(word(title));
}

export function attendanceOnly(title: string, projectNames: string[] = []) {
  const text = word(title).replace(/[.!]$/u, "");
  const projects = projectNames
    .map((name) => word(name).replace(/^проект\s*[-—–:]\s*/u, ""))
    .filter(Boolean);
  const words = (s: string) =>
    " " + s.replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  const namesProject = projects.some((name) =>
    words(text).includes(words(name)),
  );
  const attendance = namesProject
    ? /(?:^|[^а-я])(?:быть (?:на|в) |присутствовать на |участвовать в |выйти на смену|отработать смену|работать на |прийти на (?:смену|площадку))/u
    : /(?:^|[^а-я])(?:быть на (?:смене|площадке|мероприятии)|присутствовать на (?:смене|мероприятии)|выйти на смену|отработать смену|прийти на смену)/u;
  const rest = text.replace(attendance, " ");
  if (hasAction(rest)) return false;
  if (rest !== text) return true;
  if (
    /^(?:(?:рабочая|дневная|ночная) )?смена(?:$|\s+(?:на|с|в|до|по|к)\s|\s*[—–:,])/u.test(
      text,
    )
  )
    return true;
  if (
    /^.{1,130}\s[—–-]\s*(?:старший по|куратор|дежурный по|назначен на)(?:\s|$)/u.test(
      text,
    )
  )
    return true;
  if (namesProject) {
    return (
      projects.some((name) => text === name || text === "проект — " + name) ||
      /(?:^|[\s—–:-])(?:старший по|куратор|дежурный|смена|на смене|в смене|работаю|работает|участие в|присутствие на|буду на|работа на)(?:\s|$)/u.test(
        text,
      )
    );
  }
  return false;
}

export const actionReview =
  "Перед записью сверь источники и отчёт с assistant_context. Для каждого пункта определи, кто берёт на себя действие, какой отдельный результат должен появиться и из какого сообщения это следует. Период проекта, смена, назначение на роль, подтверждённое присутствие и будильник относятся к расписанию. Участие уже подтверждено — достаточно календаря. Запрос подтвердить участие, забрать пропуск или подготовить файл — самостоятельное действие. Применяй то же правило к личным делам. Объединяй упоминания одного результата для того же адресата, проекта и срока. Сначала сравни с personalPlans и secretary_commitments, включая завершённые. При повторе используй исходный заголовок и ID; новый источник того же обязательства присоедини через secretary_commitment с existingId. Для повторного упоминания личного плана в другом источнике передай existingPlanKey и его заголовок. Личный план обозначь в сводке его ключом <!-- plan:KEY -->. Отдельные результаты и повторяющиеся платежи разных периодов сохраняй раздельно. Сохраняй выбор важности и колонки владельцем.";

export function projectNamesOn(db: DB, day: string) {
  return (
    db
      .prepare(
        `SELECT e.title FROM calendar_periods p JOIN events e ON p.event=e.id
    WHERE e.start<=? AND e.end>? AND e.sync NOT IN ('remove','gone')`,
      )
      .all(day, day) as { title: string }[]
  ).map((p) => p.title);
}
export function sameActionTitle(a: string, b: string) {
  const clean = (s: string) =>
    word(s).replace(/\s+/gu, " ").replace(/[.!]$/u, "");
  return clean(a) === clean(b);
}
export function matchingPlan(
  db: DB,
  title: string,
  sources: string[],
  key?: string,
) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='plans'",
      )
      .get()
  )
    return;
  type Plan = {
    key: string;
    title: string;
    source: string;
    done: number;
    day: string;
  };
  if (key) {
    const named = db
      .prepare("SELECT key,title,source,done,day FROM plans WHERE key=?")
      .get(key) as Plan | undefined;
    if (named && sameActionTitle(named.title, title)) return named;
  }
  if (!sources.length) return;
  const hasEvidence = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='plan_sources'",
    )
    .get();
  const extra = hasEvidence
    ? " OR key IN (SELECT plan FROM plan_sources WHERE source IN (SELECT value FROM json_each(@sources)))"
    : "";
  const rows = db
    .prepare(
      "SELECT key,title,source,done,day FROM plans WHERE source IN (SELECT value FROM json_each(@sources))" +
        extra,
    )
    .all({ sources: JSON.stringify(sources) }) as Plan[];
  const matches = rows.filter((p) => sameActionTitle(p.title, title));
  if (matches.length === 1) return matches[0];
}
