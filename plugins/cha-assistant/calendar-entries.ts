import type { DB } from "./db";
import type { State } from "./contract";

export function calendarEntries(db: DB, since: string, limit: number) {
  const rows = db
    .prepare(
      `
    SELECT e.*, e.parentEvent AS projectId, EXISTS(
      SELECT 1 FROM calendar_periods p WHERE p.event=e.id
    ) AS isProject, EXISTS(SELECT 1 FROM shifts s WHERE s.event=e.id) AS isShift
    FROM events e
    WHERE e.end>=? AND e.sync NOT IN ('gone','remove')
      AND (e.key IS NULL OR e.key NOT LIKE 'reminder:%')
    ORDER BY e.start,e.id LIMIT ?
  `,
    )
    .all(since, limit) as (Omit<
    State["events"][number],
    "isProject" | "isShift"
  > & {
    isProject: number;
    isShift: number;
  })[];
  return rows.map((row) => ({
    ...row,
    isProject: !!row.isProject,
    isShift: !!row.isShift,
  }));
}
