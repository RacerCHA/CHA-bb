import type { DB } from "./db";
import { mskDay } from "./calendar-layout";
import type { CommitmentColumn } from "./report-contract";

export type BoardActor = "owner" | "assistant";
export type BoardVia = "board" | "report" | "reminder" | "completion";
export type BoardEvent = {
  seq: number;
  entity: "plan" | "commitment";
  entityId: string;
  title: string;
  source: string;
  fromColumn: CommitmentColumn;
  toColumn: CommitmentColumn;
  actor: BoardActor;
  via: BoardVia;
  at: number;
  day: string;
};

export function boardHistory(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS board_history (
    seq INTEGER PRIMARY KEY, entity TEXT NOT NULL, entityId TEXT NOT NULL,
    title TEXT NOT NULL, source TEXT NOT NULL, fromColumn TEXT NOT NULL, toColumn TEXT NOT NULL,
    actor TEXT NOT NULL, via TEXT NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS board_history_by_card ON board_history(entity,entityId,toColumn)`);
  const insert = db.prepare(`INSERT INTO board_history
    (entity,entityId,title,source,fromColumn,toColumn,actor,via,at,day)
    VALUES(@entity,@entityId,@title,@source,@fromColumn,@toColumn,@actor,@via,@at,@day)`);
  return {
    record(event: Omit<BoardEvent, "seq" | "day">) {
      insert.run({ ...event, day: mskDay(new Date(event.at)) });
    },
    recent(limit = 50) {
      return db
        .prepare("SELECT * FROM board_history ORDER BY seq DESC LIMIT ?")
        .all(limit) as BoardEvent[];
    },
    after(seq: number, limit = 100) {
      return db
        .prepare("SELECT * FROM board_history WHERE seq>? ORDER BY seq LIMIT ?")
        .all(seq, limit) as BoardEvent[];
    },
  };
}
