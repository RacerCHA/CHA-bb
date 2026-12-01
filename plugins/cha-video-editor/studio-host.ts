import {
  attachMotionRuntime,
  detachMotionRuntime,
  runtimeInfo,
} from "./motion-runtime.ts";
import { z } from "zod";
import type { mediaService } from "./media-service.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { Conflict, type projectStore } from "./store.ts";
import { sequenceId } from "./sequences.ts";
import { createSchema } from "./timeline.ts";
type Store = ReturnType<typeof projectStore>;
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export const hostRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("runtimeStatus") }),
  z.strictObject({
    action: z.literal("attachGsap"),
    upload: z.uuid(),
    revision: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal("detachGsap"),
    revision: z.number().int().positive(),
  }),
  z.strictObject({ action: z.literal("uploads") }),
  z.strictObject({ action: z.literal("cancelUpload"), upload: z.uuid() }),
  z.strictObject({
    action: z.literal("listProjects"),
    archived: z.boolean().default(false),
    query: z.string().max(200).default(""),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(100).default(30),
  }),
  z.strictObject({
    action: z.literal("open"),
    studio: z
      .enum([
        "direct",
        "motion",
        "library",
        "design",
        "game",
        "speech",
        "scenarios",
        "platform",
        "host",
      ])
      .optional(),
    object: z
      .string()
      .regex(/^[\w-]{1,96}$/)
      .optional(),
    frame: z.number().int().nonnegative().optional(),
    clip: z.string().max(96).optional(),
  }),
  z.strictObject({
    action: z.literal("create"),
    revision: z.number().int().positive(),
    requestId: z.uuid(),
    settings: createSchema,
  }),
  z.strictObject({
    action: z.literal("delete"),
    revision: z.number().int().positive(),
    confirmProject: z.uuid(),
  }),
]);
export function hostService(
  bb: BbPluginApi,
  db: DB,
  store: Store,
  changed: (id: string) => void,
  media: Pick<
    ReturnType<typeof mediaService>,
    "imports" | "abortUpload" | "consumeUpload"
  >,
) {
  const receipt = db.prepare(
    "SELECT hash,data FROM production_receipts WHERE project=? AND token=?",
  );
  async function run(id: string, input: unknown) {
    const a = hostRequest.parse(input),
      p = store.get(id),
      href = "/plugins/cha-video-editor/studio/edit/" + id;
    if (a.action === "runtimeStatus") return runtimeInfo();
    if (a.action === "attachGsap" || a.action === "detachGsap") {
      if (store.status(id).revision !== a.revision) throw new Conflict();
      const status =
        a.action === "attachGsap"
          ? await media.consumeUpload(id, a.upload, attachMotionRuntime)
          : await detachMotionRuntime();
      changed(id);
      return status;
    }
    if (a.action === "uploads") return { imports: media.imports(id) };
    if (a.action === "cancelUpload") return media.abortUpload(id, a.upload);
    if (a.action === "listProjects") {
      const q = a.query.trim().toLocaleLowerCase();
      const found = store
        .list(a.archived)
        .filter((x) => x.name.toLocaleLowerCase().includes(q));
      return {
        total: found.length,
        projects: found.slice(a.offset, a.offset + a.limit),
        offset: a.offset,
        limit: a.limit,
      };
    }
    if (a.action === "open") {
      if (
        a.object &&
        !p.timeline.interactive?.objects.some(
          (o) => o.id === a.object && !o.trash,
        )
      )
        throw Error("Объект отсутствует в открытом проекте");
      if (a.clip && !p.timeline.clips.some((c) => c.id === a.clip))
        throw Error("Клип отсутствует в активной секвенции");
      const params = new URLSearchParams();
      if (a.studio) params.set("studio", a.studio);
      if (a.object) params.set("interactive", a.object);
      if (a.frame !== undefined) params.set("frame", String(a.frame));
      if (a.clip) params.set("clip", a.clip);
      return {
        project: id,
        revision: p.revision,
        sequence: sequenceId(p.timeline),
        href: href + (params.size ? "?" + params : ""),
        thread: p.thread,
      };
    }
    if (a.action === "status") {
      const { plugins } = await bb.sdk.plugins.list(),
        keep = [
          "cha-video-editor",
          "cha-photo-canvas",
          "voice-input",
          "image-studio",
          "mcp",
          "mcp-hub",
          "codex-provider",
          "claude-code-provider",
          "acp-provider",
          "pi-provider",
          "browser-automation",
        ];
      const variants = store.variants(id);
      return {
        project: id,
        revision: p.revision,
        href,
        thread: p.thread,
        variants,
        plugins: plugins
          .filter((v) => keep.includes(v.id))
          .map((v) => ({ id: v.id, version: v.version, enabled: v.enabled })),
        motionRuntime: await runtimeInfo(),
        entrypoints: {
          project: "BB → CHA-Video-Editor → Проекты",
          chat: "Редактор → Монтажёр CHA-ve",
          clientConnection: "Настройки BB → MCP",
          sharedTools: "BB → Настройки → Инструменты агентов",
          models: "Студия → Библиотека → Cinema и Sound",
          preview: href,
          artifacts: "Редактор → Экспорт",
          diagnostics: "bb plugin list · bb plugin logs cha-video-editor",
        },
        units: "Кадры от 0 активной секвенции",
      };
    }
    if (a.action === "create") {
      const key = "host-create/" + JSON.stringify(a.settings);
      const result = db.transaction(() => {
        const prior = receipt.get(id, a.requestId) as
          { hash: string; data: string } | undefined;
        if (prior) {
          if (prior.hash !== key) throw Error("ID запроса занят");
          return JSON.parse(prior.data);
        }
        if (store.status(id).revision !== a.revision) throw new Conflict();
        const v = store.create(a.settings),
          root =
            (
              db.prepare("SELECT root FROM variants WHERE id=?").get(id) as
                { root: string } | undefined
            )?.root ?? id;
        db.prepare("INSERT INTO variants(root,id,title) VALUES(?,?,?)").run(
          root,
          v.id,
          v.timeline.name,
        );
        const r = {
          project: v.id,
          revision: v.revision,
          href: "/plugins/cha-video-editor/studio/edit/" + v.id,
        };
        db.prepare("INSERT INTO production_receipts VALUES(?,?,?,?)").run(
          id,
          a.requestId,
          key,
          JSON.stringify(r),
        );
        return r;
      })();
      changed(id);
      return result;
    }
    if (a.confirmProject !== id) throw Error("Подтвердите точный ID проекта");
    db.transaction(() => {
      if (store.status(id).revision !== a.revision) throw new Conflict();
      const archived = db
        .prepare("SELECT archived FROM projects WHERE id=?")
        .get(id) as { archived: number };
      if (archived.archived !== 1)
        throw Error("Сначала поместите проект в архив");
      if (db.prepare("SELECT 1 FROM variants WHERE root=?").get(id))
        throw Error(
          "У проекта есть связанные версии. Сначала сохраните или удалите их по отдельности",
        );
      const pending = [
        ["jobs", "status"],
        ["creative_job", "state"],
        ["production_job", "state"],
        ["speech_jobs", "status"],
      ].some(
        ([table, column]) =>
          db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            )
            .get(table) &&
          db
            .prepare(
              `SELECT 1 FROM ${table} WHERE project=? AND ${column} IN ('running','queued')`,
            )
            .get(id),
      );
      if (pending)
        throw Error(
          "В проекте выполняются задания. Завершите или отмените их перед удалением",
        );
      db.prepare("DELETE FROM variants WHERE id=?").run(id);
      for (const table of [
        "versions",
        "pool",
        "pool_catalog",
        "pool_link",
        "focus",
        "footage_roots",
        "production_receipts",
      ])
        db.prepare("DELETE FROM " + table + " WHERE project=?").run(id);
      db.prepare("DELETE FROM projects WHERE id=?").run(id);
    })();
    changed(id);
    return { project: id, deleted: true, sharedMediaPreserved: true };
  }
  return { run };
}
