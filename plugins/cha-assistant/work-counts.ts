import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Lane, WorkCounts } from "./contract";
import type { DB } from "./db";

// finish() keeps a dated notice on each successful completion. A reopened or
// deleted thread can therefore still identify a job that finished at least once.
const jobHistory = `
  SELECT thread, lane, (status = 'done' OR id IN (
    SELECT substr(id, 5, instr(substr(id, 5), ':') - 1)
    FROM notices WHERE id GLOB 'job:*:done:[0-9]*'
  )) AS completed FROM jobs`;

type Job = { thread: string | null; lane: Lane; completed: number };
type History = { model: string | null; agents: number };
type Entry = {
  history?: History;
  state: "pending" | "reading" | "ready" | "unavailable";
  checkedAt: number;
  revision: number;
  deferred?: boolean;
};

async function readHistory(
  bb: BbPluginApi,
  threadId: string,
  signal: AbortSignal,
) {
  const agents = new Set<string>();
  let model: string | null = null;
  let cursor = 0;
  while (!signal.aborted) {
    const events = await bb.sdk.threads.events.list({
      threadId,
      types: [
        "client/turn/requested",
        "item/completed",
        "item/delegation/completed",
      ],
      order: "asc",
      afterSeq: String(cursor),
      limit: "50",
      signal,
    });
    if (!events.length) {
      if (!cursor) throw Error("Нет записей об исполнении");
      return { model, agents: agents.size };
    }
    for (const event of events) {
      if (
        event.type === "client/turn/requested" &&
        event.data.source === "spawn"
      )
        model ??= event.data.execution.model.trim() || null;
      if (
        event.type !== "item/completed" &&
        event.type !== "item/delegation/completed"
      )
        continue;
      const item = event.data.item;
      if (
        item.type === "delegation" &&
        item.status === "completed" &&
        item.childRef
      )
        agents.add(item.childRef);
    }
    const next = events[events.length - 1].seq;
    if (next <= cursor) throw Error("Не удалось прочитать продолжение истории");
    cursor = next;
  }
  throw signal.reason;
}

export function workCounter(bb: BbPluginApi, db: DB, changed: () => void) {
  const jobs = db.prepare(jobHistory);
  const threads = new Map<string, Entry>();
  const controller = new AbortController();
  let reading = false;
  bb.onDispose(() => controller.abort());

  // History is read only for the assistant's own job threads. An active thread
  // may append events every second; refresh on the next read, at most twice a
  // minute during a turn, and immediately when BB announces the idle state.
  bb.events.on("experimental_thread.events", ({ thread }) => {
    const entry = threads.get(thread.id);
    if (!entry) return;
    if (thread.status === "active" && Date.now() - entry.checkedAt < 30_000) {
      entry.deferred = true;
      return;
    }
    entry.revision++;
    if (entry.state !== "pending") {
      entry.state = "pending";
      changed();
    }
  });
  bb.events.on("thread.idle", ({ thread }) => {
    const entry = threads.get(thread.id);
    if (entry?.deferred) {
      entry.revision++;
      entry.state = "pending";
      changed();
    }
  });

  async function refresh() {
    reading = true;
    let checked = 0;
    try {
      for (const [id, entry] of threads) {
        if (controller.signal.aborted) return;
        if (entry.state !== "pending") continue;
        entry.state = "reading";
        entry.deferred = false;
        entry.checkedAt = Date.now();
        const revision = entry.revision;
        try {
          entry.history = await readHistory(bb, id, controller.signal);
          entry.state = "ready";
        } catch {
          entry.state = "unavailable";
        }
        if (controller.signal.aborted) return;
        // Preserve a refresh requested while the SDK was reading older pages.
        if (revision !== entry.revision) entry.state = "pending";
        if (++checked % 5 === 0) changed();
      }
    } finally {
      reading = false;
      if (checked && !controller.signal.aborted) changed();
    }
  }

  return function snapshot(): WorkCounts {
    const counts: WorkCounts = {
      completed: 0,
      byLane: { check: 0, draft: 0, analysis: 0 },
      byExecutor: [],
      subagents: { completed: 0, pendingThreads: 0, unavailableThreads: 0 },
    };
    const executors = new Map<string, number>();
    const now = Date.now();
    for (const job of jobs.all() as Job[]) {
      if (!job.thread && !job.completed) continue;
      let entry: Entry | undefined;
      if (job.thread) {
        entry = threads.get(job.thread);
        if (!entry) {
          entry = { state: "pending", checkedAt: 0, revision: 0 };
          threads.set(job.thread, entry);
        }
        if (entry.state === "unavailable" && now - entry.checkedAt >= 60_000)
          entry.state = "pending";
        if (
          entry.deferred &&
          entry.state === "ready" &&
          now - entry.checkedAt >= 30_000
        )
          entry.state = "pending";
      }
      const verified = entry?.state === "ready" ? entry.history : undefined;
      if (verified) counts.subagents.completed += verified.agents;
      if (!entry || entry.state === "unavailable")
        counts.subagents.unavailableThreads++;
      else if (entry.state !== "ready") counts.subagents.pendingThreads++;
      if (!job.completed) continue;
      counts.completed++;
      counts.byLane[job.lane]++;
      const name = verified?.model || "Исполнитель не указан";
      executors.set(name, (executors.get(name) || 0) + 1);
    }
    counts.byExecutor = Array.from(executors, ([name, count]) => ({
      name,
      count,
    })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"));
    if (counts.subagents.pendingThreads && !reading) void refresh();
    return counts;
  };
}
