import type {
  BbPluginApi,
  MessageDispatchHookContext,
} from "@get-bb/plugin-sdk";
import { meta, settings, setMeta, type DB } from "./db";
import { today } from "./life";

const hour = 3600000;
const day = 24 * hour;
export const localTime = (date: string, hm: string) =>
  Date.parse(date + "T" + hm + ":00+03:00");

export function nightOf(ms: number) {
  const date = today(ms);
  return ms >= localTime(date, "23:00") ? today(ms + day) : date;
}

export function ownerActivity(db: DB, at = Date.now()) {
  if (!Number.isFinite(at) || at > Date.now() || at < Date.now() - day) return;
  const night = nightOf(at);
  if (at >= localTime(night, "07:30")) return;
  const last = meta(db, "lastLateActivity", 0);
  if (at > last) setMeta(db, "lastLateActivity", at);
}

export function observeActivity(
  bb: BbPluginApi,
  db: DB,
  capture?: (ctx: MessageDispatchHookContext) => void,
) {
  bb.experimental_hooks.on("message.dispatch", (ctx) => {
    if (
      ctx.initiator === "user" &&
      !ctx.senderThreadId &&
      !ctx.originPluginId &&
      ctx.origin !== "plugin" &&
      ctx.origin !== "sdk" &&
      !ctx.queuedMessages.length
    )
      ownerActivity(db);
    capture?.(ctx);
    return { action: "proceed" };
  });
}

export function sleepSchedule(db: DB, now = Date.now()) {
  const date = nightOf(now);
  const base = localTime(date, "07:30");
  let wake = base;
  let reason = "Обычное утро";
  const last = meta(db, "lastLateActivity", 0);
  if (
    settings(db).adaptiveWake &&
    last &&
    nightOf(last) === date &&
    last + 8 * hour > base
  ) {
    const from = new Date(
      Math.max(last, localTime(date, "05:00")),
    ).toISOString();
    const until = new Date(localTime(date, "12:00")).toISOString();
    const appointment = db
      .prepare(
        "SELECT title FROM events WHERE sync NOT IN ('gone','remove') AND allDay=0 AND (key IS NULL OR key NOT LIKE 'reminder:%') AND start<? AND end>? ORDER BY start LIMIT 1",
      )
      .get(until, from) as { title: string } | undefined;
    // System-generated nine o'clock dates for bills and birthdays carry no appointment time.
    const commitment = db
      .prepare(
        "SELECT title FROM reminders WHERE done=0 AND important=1 AND due>=? AND due<? AND id NOT LIKE 'birthday:%' AND id NOT LIKE 'birthday-prep:%' AND id NOT LIKE 'bill:%' AND id NOT LIKE 'promise:%' AND id NOT GLOB 'shift:*:brief' AND id NOT GLOB 'shift:*:alarm' ORDER BY due LIMIT 1",
      )
      .get(from, until) as { title: string } | undefined;
    const obligation = appointment ?? commitment;
    if (meta(db, "calendarUncertainDay", "") === date)
      reason = "Календарь недоступен";
    else if (obligation) reason = obligation.title;
    else {
      wake = Math.min(
        localTime(date, "11:30"),
        Math.ceil((last + 8 * hour) / 60000) * 60000,
      );
      reason = "После поздней активности";
    }
  }
  return {
    date,
    wake,
    base,
    quiet: now < wake && meta(db, "awakeDay", "") !== date,
    reason,
  };
}
