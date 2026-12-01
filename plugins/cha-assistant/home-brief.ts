import type { HomeBrief } from "./contract";
import type { DB } from "./db";

export function readHomePriorities(
  db: DB,
  now = new Date().toISOString(),
): Pick<HomeBrief, "next" | "decision"> {
  type Next = NonNullable<HomeBrief["next"]>;
  // Alarm and briefing reminders prepare for the same shift. The departure
  // itself is the useful time on the home card.
  const reminder = db.prepare(`
    SELECT CASE WHEN id GLOB 'shift:*:leave' THEN 'departure' ELSE 'reminder' END kind,
           substr(title, 1, 220) title, due at
    FROM open_reminders WHERE due>=?
      AND id NOT GLOB 'shift:*:alarm' AND id NOT GLOB 'shift:*:brief'
    ORDER BY due, important DESC, id LIMIT 1
  `).get(now) as Next | undefined;
  // The calendar also contains mirrors of reminders. A dismissed reminder
  // must not reappear here as a calendar event.
  const event = db.prepare(`
    SELECT 'event' kind, substr(title, 1, 220) title, start at FROM events
    WHERE allDay=0 AND start>=? AND sync NOT IN ('gone','remove')
      AND (key IS NULL OR key NOT LIKE 'reminder:%')
    ORDER BY start, id LIMIT 1
  `).get(now) as Next | undefined;
  let next = reminder && (!event || reminder.at <= event.at) ? reminder : event;
  if (!next) {
    next = db.prepare(`
      SELECT 'overdue' kind, substr(title, 1, 220) title, due at FROM open_reminders
      WHERE important=1 AND due<? AND id NOT GLOB 'shift:*'
      ORDER BY due DESC, id LIMIT 1
    `).get(now) as Next | undefined;
  }
  if (next?.kind === "departure")
    next.title = next.title.replace(/^Пора выезжать · /u, "");

  const decision = db.prepare(`
    SELECT kind, substr(title, 1, 220) title FROM (
      SELECT CASE status WHEN 'unknown' THEN 'delivery' ELSE 'approval' END kind,
             coalesce(nullif(trim(subject), ''), label) title,
             CASE status WHEN 'unknown' THEN 0 ELSE 1 END priority, created, id
      FROM drafts WHERE status IN ('pending','unknown')
      UNION ALL
      SELECT 'decision', title, 1, created, id FROM commitments WHERE done=0 AND scheduleOnly=0 AND openColumn='answer'
      UNION ALL
      SELECT 'question', title, 2, created, id FROM jobs WHERE status='waiting'
    ) ORDER BY priority, created, id LIMIT 1
  `).get() as HomeBrief["decision"] | undefined;
  return { next: next ?? null, decision: decision ?? null };
}
