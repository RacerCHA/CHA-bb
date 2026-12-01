import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import {
  editDraft,
  beginDraftReview,
  confirmDraft,
  cancelDraftReview,
  rejectDraft,
  invalidateDraftReview,
} from "./draft-approval";
import { calendarEntries } from "./calendar-entries";
import { contract, job } from "./contract";
import {
  init,
  settings,
  meta,
  setMeta,
  getDraft,
  refreshTelegramSignatures,
} from "./db";
import { sharedAccounts, integrations } from "./connections";
import { registerAssistantMention } from "./routing";
import { tasks, selectLane } from "./tasks";
import { workCounter } from "./work-counts";
import { readHomePriorities } from "./home-brief";
import { installWork, reminder, remember } from "./work";
import { serverMode } from "./server-mode";
import { lifeStore } from "./life";
import { scheduler } from "./scheduler";
import { observeActivity, ownerActivity, sleepSchedule } from "./sleep";
function ownerClient(kind: string) {
  if (kind !== "client")
    throw new experimental_PluginRpcRefusal({
      code: "forbidden",
      message: "Согласование доступно владельцу в BB.",
    });
}
export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  init(db);
  serverMode(bb, db);
  const changed = () => bb.rpc.experimental_invalidate(["desk"]);
  const api = integrations(db, bb);
  const workspaceSettings = bb.settings.define({
    workspace: { type: "project", label: "Проект личного ассистента" },
  });
  let workspace: string | null = null;
  const ready = workspaceSettings.get().then((value) => {
    workspace = value.workspace || null;
  });
  workspaceSettings.onChange((value) => {
    workspace = value.workspace || null;
    changed();
  });
  registerAssistantMention(bb);
  const team = tasks(bb, db, changed, () => workspace);
  const life = lifeStore(db, team.commitments);
  db.transaction(() => {
    const outstanding = db
      .prepare(
        `SELECT r.id FROM reminders r WHERE r.done=0
        AND (instr(r.id,':')=0 OR r.id GLOB 'bill:*')
        AND NOT EXISTS(SELECT 1 FROM commitment_reminders l WHERE l.reminder=r.id)`,
      )
      .all() as { id: string }[];
    for (const r of outstanding) team.commitments.promoteReminder(r.id);
  })();
  observeActivity(bb, db, team.captureDispatch);
  const workCounts = workCounter(bb, db, changed);
  installWork(bb, db, api, team, changed, life);
  const service = scheduler(bb, db, api, team, changed, life);
  function count(sql: string) {
    return (db.prepare(sql).get() as { n: number }).n;
  }
  function metrics() {
    return {
      important: count(
        "SELECT count(*) n FROM open_reminders WHERE important=1",
      ),
      unread: count("SELECT count(*) n FROM notices WHERE seen=0"),
      pending: count("SELECT count(*) n FROM drafts WHERE status='pending'"),
      running:
        count(
          "SELECT count(*) n FROM jobs WHERE status IN ('running','starting')",
        ) +
        service.active.size +
        meta(db, "agents", 0),
    };
  }
  const ok = () => {
    changed();
    return null;
  };
  bb.rpc.register(contract, {
    activity() {
      ownerActivity(db);
      return null;
    },
    async telegramWizard({ bot }) {
      return bb.sdk.plugins.callRpc({
        pluginId: "cha-telegram",
        method: "wizard",
        input: { bot },
        outputSchema: contract.telegramWizard.output,
      });
    },
    async checkConnections() {
      await api.refreshAccounts(true);
      return ok();
    },
    telegramApprovedDraft(
      { draftId, digest },
      { experimental_caller: caller },
    ) {
      if (caller.kind !== "plugin" || caller.pluginId !== "cha-telegram")
        throw new experimental_PluginRpcRefusal({
          code: "forbidden",
          message: "Требуется вызов коннектора Telegram",
        });
      const d = getDraft(db, draftId);
      if (
        d.status !== "sending" ||
        d.channel !== "telegram" ||
        d.digest !== digest
      )
        throw Error("Отправка этого черновика не согласована");
      return d;
    },
    statement(p) {
      const r = life.statement(p);
      if (p.apply) changed();
      return r;
    },
    classify(p) {
      life.writes.classify(p);
      return ok();
    },
    match(p) {
      life.writes.match(p);
      return ok();
    },
    life: life.snapshot,
    forecast: life.forecast,
    cashSettings(p) {
      life.writes.cashSettings(p);
      return ok();
    },
    entry(p) {
      life.writes.entry(p);
      return ok();
    },
    bill(p) {
      life.writes.bill(p);
      return ok();
    },
    settle(p) {
      life.writes.settle(p);
      return ok();
    },
    birthday(p) {
      life.writes.birthday(p);
      return ok();
    },
    plan(p) {
      life.writes.plan(p);
      return ok();
    },
    dayMode(p) {
      life.writes.dayMode(p);
      return ok();
    },
    movePlan(p) {
      life.writes.movePlan(p);
      return ok();
    },
    planDone(p) {
      life.writes.planDone(p, "owner");
      return ok();
    },
    weekly(p) {
      life.writes.weekly(p);
      return ok();
    },
    metrics,
    homeBrief() {
      return { workspace, ...readHomePriorities(db), metrics: metrics() };
    },
    completeCommitment({ id, done }) {
      team.commitments.set(id, done, "owner");
      return ok();
    },
    moveCommitment({ id, column }) {
      team.commitments.move(id, column);
      return ok();
    },
    reportTask({ reportId, text, done }) {
      const report = team.reports().find((r) => r.id === reportId);
      const ids = new Set(
        report?.sections
          .flatMap((s) => s.items)
          .filter((item) => item.text === text && item.commitmentId)
          .map((item) => item.commitmentId!),
      );
      if (ids.size !== 1)
        throw Error("Карточка изменилась. Открой свежую сводку.");
      team.commitments.set([...ids][0], done, "owner", "report");
      return ok();
    },
    submitMarked({ origin, token }) {
      return team.submitMarked(origin, token);
    },
    handoff({ origin, id }) {
      return team.fromOrigin(origin, id);
    },
    boardPriority({ entity, id, important }) {
      if (entity === "plan") life.setImportant(id, important);
      else team.commitments.setImportant(id, important);
      return ok();
    },
    boardArchive() {
      return { commitments: team.commitments.archive(), plans: life.archive() };
    },
    async refreshCalendar() {
      await service.refreshCalendar();
      return ok();
    },
    overview() {
      const c = sharedAccounts(db);
      const health = Object.fromEntries(
        (
          db
            .prepare(
              "SELECT key,value FROM meta WHERE key LIKE 'health:%' AND value!='\"\"'",
            )
            .all() as { key: string; value: string }[]
        ).map((r) => [r.key.slice(7), JSON.parse(r.value)]),
      );
      return contract.overview.output.parse({
        workspace,
        settings: settings(db),
        sleep: sleepSchedule(db),
        reports: team.reports(),
        commitments: team.commitments.board(),
        jobs: db
          .prepare(
            "SELECT j.*,r.origin FROM jobs j LEFT JOIN requests r USING(id) ORDER BY j.created DESC LIMIT 80",
          )
          .all(),
        reminders: db
          .prepare("SELECT * FROM open_reminders ORDER BY due LIMIT 300")
          .all(),
        events: calendarEntries(
          db,
          new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10),
          3000,
        ),
        memory: db.prepare("SELECT * FROM facts ORDER BY name").all(),
        drafts: (
          db
            .prepare(
              "SELECT id FROM drafts ORDER BY (status='pending') DESC,created DESC LIMIT 80",
            )
            .all() as { id: string }[]
        ).map((r) => getDraft(db, r.id)),
        metrics: metrics(),
        workCounts: workCounts(),
        notices: db
          .prepare("SELECT * FROM notices ORDER BY seen,created DESC LIMIT 80")
          .all(),
        accounts: c,
        lastTick: meta(db, "lastTick", 0),
        health,
        background: [
          ...service.active,
          ...(meta(db, "agents", 0)
            ? ["Субагенты · " + meta(db, "agents", 0)]
            : []),
        ],
      });
    },
    async models() {
      const r = await bb.sdk.providers.models({
        providerId: "codex",
        preferCached: true,
      });
      return r.models.map((m) => m.model);
    },
    async task(p) {
      ownerActivity(db);
      const j = team.queue(
        p.text,
        p.lane || selectLane(p.text),
        "ui:" + (p.key || randomUUID()),
      );
      await team.dispatch();
      return job.parse(team.fetchJob(j.id));
    },
    remind(p) {
      const id = db.transaction(() => {
        const reminderId = reminder(db, p);
        team.commitments.attachReminder(reminderId, p.commitmentId);
        if (!p.commitmentId) team.commitments.promoteReminder(reminderId);
        return reminderId;
      })();
      changed();
      return id;
    },
    done({ id }) {
      team.commitments.finishReminder(id, "owner");
      return ok();
    },
    save(p) {
      db.transaction(() => {
        const before = settings(db);
        setMeta(db, "preferences", p);
        if (
          p.signTelegram !== before.signTelegram ||
          p.telegramSignature !== before.telegramSignature
        )
          refreshTelegramSignatures(db, p, invalidateDraftReview);
      })();
      return ok();
    },
    forget({ name }) {
      db.prepare("DELETE FROM facts WHERE name=?").run(name);
      return ok();
    },
    remember(p) {
      remember(db, p);
      return ok();
    },
    read({ id }) {
      db.prepare("UPDATE notices SET seen=1 WHERE id=?").run(id);
      return ok();
    },
    async sync() {
      await service.run(true);
      return ok();
    },
    editDraft({ id, digest, body, subject }, ctx) {
      ownerClient(ctx.experimental_caller.kind);
      const next = editDraft(db, id, digest, subject, body);
      changed();
      return next;
    },
    beginDraftReview({ id, digest }, ctx) {
      ownerClient(ctx.experimental_caller.kind);
      return beginDraftReview(db, id, digest, "bb");
    },
    cancelDraftReview({ id, token }, ctx) {
      ownerClient(ctx.experimental_caller.kind);
      cancelDraftReview(db, id, "bb", token);
      return null;
    },
    async decide(p, ctx) {
      ownerClient(ctx.experimental_caller.kind);
      if (!p.send) {
        rejectDraft(db, p.id, p.digest);
        return ok();
      }
      try {
        await confirmDraft(db, p.id, p.digest, "bb", p.token, api.send);
      } finally {
        changed();
      }
      return null;
    },
    chatDirectory: ({ addresses }) => api.directory(addresses),
    chats: api.chats,
    attachment({ id }) {
      const f = db.prepare("SELECT name,data FROM files WHERE id=?").get(id) as
        { name: string; data: Buffer } | undefined;
      if (!f) throw Error("Файл не найден");
      return { name: f.name, base64: f.data.toString("base64") };
    },
  });
  return ready;
}
