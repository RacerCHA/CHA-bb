import { mskDay } from "./calendar-layout";
import type { State } from "./contract";
import { areaNames, type Life } from "./life-contract";

export type Column = "plan" | "answer" | "done";
type Reminder = State["reminders"][number];
type Plan = Life["plans"][number];
type Commitment = State["commitments"][number];
export type BoardTask = {
  id: string;
  title: string;
  column: Column;
  label: string;
  important?: boolean;
  day?: string;
  at?: string;
  detail?: string;
  links?: Commitment["links"];
  thread?: string | null;
  planKey?: string;
  commitmentId?: string;
  reminders?: Reminder[];
  source?: string;
  evidence?: string[];
};

export const columns = [
  { id: "plan", title: "В плане", empty: "Пока нет дел" },
  { id: "answer", title: "Нужен ответ", empty: "Вопросов нет" },
  {
    id: "done",
    title: "Готово сегодня",
    empty: "Сегодня ещё ничего не завершено",
  },
] as const;

function planTask(p: Plan): BoardTask {
  return {
    id: "plan:" + p.key,
    column: p.done ? "done" : (p.boardColumn ?? "plan"),
    planKey: p.key,
    title: p.title,
    day: p.done ? (p.finished ?? undefined) : p.day,
    label: p.promise ? "Обещание" : areaNames[p.area],
    important: p.important,
    source: p.source,
    links: p.evidence
      ?.filter((source) => /^(?:https?|tg):\/\//iu.test(source))
      .map((url) => ({ label: "Источник", url })),
    evidence: p.evidence,
  };
}

function commitmentTask(c: Commitment): BoardTask {
  return {
    id: "commitment:" + c.id,
    commitmentId: c.id,
    title: c.title,
    column: c.column,
    label: c.kind === "decision" ? "Решение" : "Дело",
    important: c.important,
    // c.day is the date of the source, not a deadline.
    day: c.done ? (c.finished ?? undefined) : (c.plannedDay ?? undefined),
    detail: c.detail,
    source: c.source,
    evidence: c.evidence,
    thread: c.thread,
    links: c.links,
  };
}

export function archiveTasks(
  archive: { plans: Plan[]; commitments: Commitment[] },
  today: string,
) {
  return [
    ...archive.plans
      .filter((p) => p.done && (!p.finished || p.finished < today))
      .map(planTask),
    ...archive.commitments
      .filter((c) => c.done && (!c.finished || c.finished < today))
      .map(commitmentTask),
  ].sort(
    (a, b) =>
      (b.day ?? "").localeCompare(a.day ?? "") ||
      a.title.localeCompare(b.title, "ru"),
  );
}

export const dayOnlyReminder = (id: string) =>
  /^(promise|birthday|birthday-prep|bill):/.test(id);

export function dayTasks(
  s: State,
  life: Life | undefined,
  now: Date,
): BoardTask[] {
  const today = mskDay(now);
  const items: BoardTask[] = [];
  const byReminder = new Map<string, BoardTask>();
  for (const p of life?.plans ?? []) {
    const task = planTask(p);
    for (const id of p.reminderIds ?? []) byReminder.set(id, task);
    if (p.promise) byReminder.set("promise:" + p.key, task);
    if (!p.done || p.finished === today) items.push(task);
  }
  for (const c of s.commitments ?? []) {
    const task = commitmentTask(c);
    for (const id of c.reminderIds) byReminder.set(id, task);
    if (!c.done || c.finished === today) items.push(task);
  }

  const dateRank = (day?: string, at?: string) => {
    if (!day) return 4;
    if (day === today) return at && Date.parse(at) >= now.getTime() ? 0 : 1;
    return day < today ? 2 : 3;
  };
  const reminders = s.reminders
    .filter((r) => !r.done && !/^shift:.*:brief$/.test(r.id))
    .map((r) => ({
      r,
      day: mskDay(new Date(r.due)),
      at: dayOnlyReminder(r.id) ? undefined : r.due,
    }))
    .sort(
      (a, b) =>
        dateRank(a.day, a.at) - dateRank(b.day, b.at) ||
        Date.parse(a.r.due) - Date.parse(b.r.due),
    );
  for (const { r, day, at } of reminders) {
    const owner = byReminder.get(r.id);
    if (owner) {
      if (owner.column === "done") continue;
      if (!owner.reminders) {
        owner.day = day;
        owner.at = at;
        owner.reminders = [];
      }
      owner.reminders.push(r);
      if (owner.important === undefined && r.important) owner.important = true;
    }
  }
  return items.sort(
    (a, b) =>
      Number(!!b.important) - Number(!!a.important) ||
      dateRank(a.day, a.at) - dateRank(b.day, b.at) ||
      (a.day ?? "").localeCompare(b.day ?? "") ||
      (a.at ? Date.parse(a.at) : Infinity) -
        (b.at ? Date.parse(b.at) : Infinity) ||
      a.title.localeCompare(b.title, "ru"),
  );
}

export function canMoveTask(task: BoardTask, target: Column) {
  return task.column !== target && !!(task.planKey || task.commitmentId);
}

export function lastJobResult(jobs: State["jobs"]) {
  return jobs
    .filter((j) => j.status === "done" && j.result.trim())
    .sort(
      (a, b) => (b.finishedAt ?? b.created) - (a.finishedAt ?? a.created),
    )[0];
}
