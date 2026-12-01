import { createHash } from "node:crypto";
import type { DB } from "./db";
import type { Report } from "./report-contract";

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export function reportTaskMarks(db: DB) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS report_task_marks (report TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(report,item))",
  );
  function apply(reports: Report[]) {
    const rows = db
      .prepare(
        "SELECT report,item FROM report_task_marks WHERE report IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(reports.map((r) => r.id))) as {
      report: string;
      item: string;
    }[];
    if (!rows.length) return reports;
    const done = new Set(rows.map((r) => r.report + ":" + r.item));
    return reports.map((r) => ({
      ...r,
      sections: r.sections.map((s) => ({
        ...s,
        items: s.items.map((item) =>
          done.has(r.id + ":" + digest(item.text))
            ? { ...item, done: true }
            : item,
        ),
      })),
    }));
  }
  function set(report: Report | undefined, text: string, done: boolean) {
    if (
      !report?.sections.some((section) =>
        section.items.some(
          (item) =>
            item.text === text &&
            (item.kind === "action" || item.kind === "decision"),
        ),
      )
    )
      throw Error("Карточка изменилась. Открой свежую сводку.");
    if (done)
      db.prepare(
        "INSERT OR IGNORE INTO report_task_marks(report,item) VALUES(?,?)",
      ).run(report.id, digest(text));
    else
      db.prepare("DELETE FROM report_task_marks WHERE report=? AND item=?").run(
        report.id,
        digest(text),
      );
  }
  return { apply, set };
}
