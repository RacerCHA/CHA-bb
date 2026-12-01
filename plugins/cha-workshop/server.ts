import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { engine } from "./engine";
import { libraryMigrations, referenceLibrary, refMimes } from "./library";
import { stages, type Stage } from "./types";
import type { Asset, Workspace, CameraView, Review } from "./types";

const formats: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".pdf": "application/pdf",
};
const isImage = (name: string) =>
  formats[path.extname(name).toLowerCase()]?.startsWith("image/");
const str = (value: unknown, limit: number) => {
  if (typeof value !== "string" || value.length > limit)
    throw Error("Недопустимое значение поля");
  return value;
};
async function readUpload(c: Context, limit: number) {
  const { data } = await c.req.json();
  const max = limit * 1024 * 1024;
  if (
    typeof data !== "string" ||
    !data.length ||
    data.length > 4 * Math.ceil(max / 3) ||
    data.length % 4 !== 0
  )
    throw Error("Некорректная загрузка или превышен предел " + limit + " МБ");
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > max)
    throw Error("Некорректный размер файла");
  return bytes;
}
type Note = {
  brief: string | null;
  pinned: number;
  thread: string | null;
  view: string | null;
  camera: string | null;
  approved: string | null;
};
type Draft = Asset & { path: string };
export default function workshop(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE notes(id TEXT PRIMARY KEY, brief TEXT, pinned INTEGER NOT NULL DEFAULT 0, thread TEXT UNIQUE, view TEXT)",
    "CREATE TABLE materials(project TEXT, name TEXT, title TEXT, role TEXT, bytes INTEGER, path TEXT NOT NULL, PRIMARY KEY(project,name))",
    "ALTER TABLE notes ADD COLUMN camera TEXT",
    "CREATE TABLE reviews(project TEXT, revision TEXT, created TEXT, shape TEXT, dimensions TEXT, assembly TEXT, fabrication TEXT)",
    ...libraryMigrations,
  ]);
  const library = referenceLibrary(db);
  const note = (id: string) =>
    db.prepare("SELECT * FROM notes WHERE id=?").get(id) as Note | undefined;
  const ensure = (id: string) =>
    db.prepare("INSERT OR IGNORE INTO notes(id) VALUES(?)").run(id);
  const drafts = (id: string) =>
    db
      .prepare("SELECT * FROM materials WHERE project=? ORDER BY rowid DESC")
      .all(id) as Draft[];
  const route = (
    method: "GET" | "POST",
    url: string,
    fn: (c: Context) => Promise<Response>,
  ) =>
    bb.http.route(method, url, async (c) => {
      try {
        return await fn(c as Context);
      } catch (e) {
        return c.json(
          { error: e instanceof Error ? e.message : String(e) },
          400,
        );
      }
    });
  function approved(id: string): Asset | null {
    return JSON.parse(note(id)?.approved ?? "null");
  }
  async function conceptPath(project: string, f: Asset) {
    if (f.draft) {
      const row = drafts(project).find(
        (a) => a.name === f.name && a.role === "concept",
      );
      if (!row) throw Error("Исходник концепта недоступен");
      return row.path;
    }
    return (await engine()).store.filePath(project, f.sourceRevision!, f.name);
  }
  route("GET", "/library", async (c) =>
    c.json(await library.list(c.req.query("p"))),
  );
  route("GET", "/library/file", async (c) => {
    const f = await library.location(c.req.query("key") ?? "");
    const headers: Record<string, string> = {
      "Content-Type": refMimes[path.extname(f.name).toLowerCase()],
      "X-Content-Type-Options": "nosniff",
      "Content-Length": String(f.bytes),
      "Cache-Control": "private, no-cache",
    };
    if (c.req.query("download") === "1")
      headers["Content-Disposition"] =
        "attachment; filename*=UTF-8''" +
        encodeURIComponent(f.number ? f.title + path.extname(f.name) : f.title);
    return new Response(
      Readable.toWeb(createReadStream(f.path)) as ReadableStream,
      { headers },
    );
  });
  route("POST", "/library/upload", async (c) =>
    c.json({
      key: await library.add(
        c.req.query("name") ?? "",
        await readUpload(c, 64),
        c.req.query("p"),
      ),
    }),
  );
  route("POST", "/library/select", async (c) => {
    const { id, key, stages } = await c.req.json();
    await library.select(id, key, stages);
    return c.json({ ok: true });
  });
  route("POST", "/library/remove", async (c) => {
    const { key } = await c.req.json();
    await library.remove(key);
    return c.json({ ok: true });
  });
  type Approval = {
    id: string;
    r: string | null;
    name: string | null;
    draft: boolean;
    previous: string | null;
  };
  async function setApproval({ id, r, name, draft, previous }: Approval) {
    const { store } = await engine();
    const p = await store.getProject(id);
    if (p.latestRevision !== r)
      throw Error("Откройте актуальную ревизию для утверждения концепта");
    let pinned: Asset | null = null;
    if (name !== null) {
      const files = draft
        ? drafts(id)
        : r
          ? (await store.getRevision(id, r)).files
          : [];
      const f = files.find(
        (f) => f.name === name && f.role === "concept" && isImage(f.name),
      );
      if (!f) throw Error("Выберите изображение из концептов проекта");
      pinned = {
        name: f.name,
        title: f.title,
        role: f.role,
        bytes: f.bytes,
        ...(draft ? { draft: true } : { sourceRevision: r! }),
      };
    }
    if ((approved(id)?.name ?? null) !== previous)
      throw Error("Закреплённый концепт уже изменился. Обновите выбор.");
    ensure(id);
    db.prepare("UPDATE notes SET approved=? WHERE id=?").run(
      pinned ? JSON.stringify(pinned) : null,
      id,
    );
  }
  route("POST", "/approve", async (c) => {
    await setApproval(await c.req.json());
    return c.json({ ok: true });
  });
  async function workspace(
    id: string,
    revisionId?: string,
  ): Promise<Workspace> {
    const { store } = await engine(),
      project = await store.getProject(id),
      history = await store.listRevisions(id);
    const revision = revisionId
      ? history.find((r) => r.id === revisionId)
      : history[0];
    if (revisionId && !revision) throw Error("Ревизия не найдена");
    const n = note(id);
    const reviews = revision
      ? (db
          .prepare(
            "SELECT revision,created,shape,dimensions,assembly,fabrication FROM reviews WHERE project=? AND revision=? ORDER BY rowid DESC",
          )
          .all(id, revision.id) as Review[])
      : [];
    return {
      project,
      revision: revision ?? null,
      approvedConcept: approved(id),
      references: (await library.list(id)).filter((f) => f.stages.length),
      camera: JSON.parse(n?.camera ?? "null"),
      reviews,
      history: history.map(({ id, number, label }) => ({ id, number, label })),
      brief: n?.brief ?? project.description,
      thread: n?.thread ?? null,
      drafts: drafts(id).map(({ path: _, ...f }) => ({ ...f, draft: true })),
    };
  }
  route("GET", "/projects", async (c) => {
    const { store } = await engine();
    const projects = await store.listProjects();
    return c.json(
      await Promise.all(
        projects.map(async (p) => {
          const r = p.latestRevision
            ? await store.getRevision(p.id, p.latestRevision)
            : null;
          const files = [
            ...drafts(p.id).map((f) => ({ ...f, draft: true })),
            ...(r?.files ?? []),
          ].filter((f) => isImage(f.name));
          const f =
            approved(p.id) ??
            files.find((f) => f.role === "concept") ??
            files[0];
          return {
            ...p,
            pinned: !!note(p.id)?.pinned,
            cover: f && {
              name: f.name,
              role: f.role,
              title: f.title,
              draft: !!f.draft,
              sourceRevision: f.sourceRevision,
            },
            parts: r?.objects.length ?? 0,
            number: r?.number ?? 0,
          };
        }),
      ),
    );
  });
  route("POST", "/project", async (c) => {
    const { name, description, profile } = await c.req.json();
    return c.json(
      await (
        await engine()
      ).store.createProject({
        name,
        description: str(description ?? "", 20000),
        profile,
      }),
    );
  });
  route("GET", "/workspace", async (c) =>
    c.json(await workspace(c.req.query("p") ?? "", c.req.query("r"))),
  );
  route("POST", "/pin", async (c) => {
    const { id, value } = await c.req.json();
    await (await engine()).store.getProject(id);
    ensure(id);
    db.prepare("UPDATE notes SET pinned=? WHERE id=?").run(
      value === true ? 1 : 0,
      id,
    );
    return c.json({ ok: true });
  });
  route("POST", "/brief", async (c) => {
    const { id, brief, previous } = await c.req.json(),
      { store } = await engine(),
      p = await store.getProject(id);
    ensure(id);
    if ((note(id)?.brief ?? p.description) !== previous)
      throw Error(
        "ТЗ уже изменилось в другом окне. Откройте проект заново и сверьте текст.",
      );
    db.prepare("UPDATE notes SET brief=? WHERE id=?").run(
      str(brief, 20000),
      id,
    );
    return c.json({ ok: true });
  });
  route("POST", "/camera", async (c) => {
    const { id, r, camera } = (await c.req.json()) as {
      id: string;
      r: string;
      camera: CameraView;
    };
    await (await engine()).store.getRevision(id, r);
    if (
      !camera ||
      !["iso", "front", "top", "side"].includes(camera.view) ||
      ![camera.camera, camera.target].every(
        (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite),
      ) ||
      !Number.isFinite(camera.zoom) ||
      camera.zoom <= 0 ||
      (camera.orthoSize !== undefined &&
        (!Number.isFinite(camera.orthoSize) || camera.orthoSize <= 0))
    )
      throw Error("Некорректная камера");
    ensure(id);
    db.prepare("UPDATE notes SET camera=? WHERE id=?").run(
      JSON.stringify(camera),
      id,
    );
    return c.json({ ok: true });
  });
  route("GET", "/asset", async (c) => {
    const p = c.req.query("p") ?? "",
      r = c.req.query("r") ?? "",
      name = c.req.query("name") ?? "";
    const { store } = await engine();
    let file: string, title: string;
    if (c.req.query("draft") === "1") {
      const f = drafts(p).find((f) => f.name === name);
      if (!f) throw Error("Файл не найден");
      file = f.path;
      title = f.title || name;
    } else {
      const rev = await store.getRevision(p, r),
        f = rev.files.find((f) => f.name === name);
      if (!f) throw Error("Файл отсутствует в ревизии");
      file = await store.filePath(p, r, name);
      title = /\.[a-z0-9]+$/i.test(f.title || "")
        ? f.title!
        : path.basename(name);
    }
    const headers: Record<string, string> = {
      "Content-Type":
        formats[path.extname(name).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": String((await fs.stat(file)).size),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=86400",
    };
    if (c.req.query("download") === "1")
      headers["Content-Disposition"] =
        "attachment; filename*=UTF-8''" + encodeURIComponent(title);
    return new Response(
      Readable.toWeb(createReadStream(file)) as ReadableStream,
      { headers },
    );
  });
  // Imports and exports go through 3Dcad's revision lock and geometry checks.
  route("POST", "/upload", async (c) => {
    const id = c.req.query("p") ?? "",
      rev = c.req.query("r") || null,
      role = c.req.query("role"),
      { store, dispatch, dataRoot } = await engine();
    const project = await store.getProject(id);
    if (project.latestRevision !== rev)
      throw Error("Откройте актуальную ревизию перед добавлением файла");
    const title = path.basename(str(c.req.query("name"), 220)),
      ext = path.extname(title).toLowerCase();
    const allowed =
      role === "model"
        ? [".blend", ".obj", ".glb", ".step", ".stp", ".fcstd"]
        : role === "concept"
          ? [".png", ".webp", ".jpg", ".jpeg"]
          : role === "reference"
            ? [".png", ".webp", ".jpg", ".jpeg", ".pdf"]
            : [];
    if (!allowed.includes(ext)) throw Error("Неподдерживаемый формат файла");
    const bytes = await readUpload(c, 250);
    if (role === "reference")
      return c.json({ ok: true, key: await library.add(title, bytes, id) });
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "bb-cad-")),
      src = path.join(temp, title);
    try {
      await fs.writeFile(src, bytes);
      if (role === "model") {
        const units = c.req.query("units") ?? "mm";
        if (!["mm", "cm", "m"].includes(units))
          throw Error("Неизвестные единицы");
        const result = await dispatch("cad.import_model", {
          projectId: id,
          baseRevision: rev,
          sourcePath: src,
          label: title,
          units,
        });
        return c.json({ id: result.revision.id });
      }
      if (rev) {
        await dispatch("cad.add_file", {
          projectId: id,
          revisionId: rev,
          sourcePath: src,
          title,
          role,
        });
        return c.json({ ok: true });
      }
      const name = randomUUID() + ext,
        dir = path.join(dataRoot, "projects", id, "workshop-materials"),
        file = path.join(dir, name);
      await fs.mkdir(dir, { recursive: true });
      await fs.copyFile(src, file);
      try {
        db.prepare("INSERT INTO materials VALUES(?,?,?,?,?,?)").run(
          id,
          name,
          title,
          role,
          bytes.length,
          file,
        );
      } catch (e) {
        await fs.unlink(file);
        throw e;
      }
      return c.json({ ok: true });
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  });
  route("POST", "/print", async (c) => {
    const { id, r, selected } = await c.req.json();
    const { store, dispatch } = await engine();
    const rev = await store.getRevision(id, r);
    if (
      !Array.isArray(selected) ||
      !selected.length ||
      !selected.every((n) =>
        rev.objects.some((o) => o.name === n && (!o.role || o.role === "part")),
      )
    )
      throw Error("Выберите печатные детали");
    const result = await dispatch("cad.export_stl", {
      projectId: id,
      baseRevision: r,
      objectNames: selected,
    });
    return c.json({ id: result.revision.id });
  });
  async function view(id: string, r: string | null, selected: string[]) {
    const { store } = await engine();
    const p = await store.getProject(id);
    const rev = r ? await store.getRevision(id, r) : null;
    if (
      !Array.isArray(selected) ||
      !selected.every((n) => rev?.objects.some((o) => o.name === n))
    )
      throw Error("Выбор отсутствует в ревизии");
    ensure(id);
    db.prepare("UPDATE notes SET view=? WHERE id=?").run(
      JSON.stringify({ revision: r, selected }),
      id,
    );
    return p;
  }
  route("POST", "/view", async (c) => {
    const { id, r, selected } = await c.req.json();
    await view(id, r, selected);
    return c.json({ ok: true });
  });
  route("GET", "/bb-projects", async (c) => {
    const all = await bb.sdk.projects.list();
    const id = c.req.query("p");
    const source = id
      ? (await (await engine()).store.getProject(id)).sourceProject
      : null;
    const projects = all.map((p) => ({
      id: p.id,
      name: p.name,
      match: Math.max(
        0,
        ...(p.sources ?? []).map((s) =>
          s.type === "local_path" &&
          source &&
          (source === s.path || source.startsWith(s.path + path.sep))
            ? s.path.length
            : 0,
        ),
      ),
    }));
    return c.json(projects.sort((a, b) => b.match - a.match));
  });
  const spawning = new Set<string>();
  route("POST", "/chat", async (c) => {
    const { id, bbProject, prompt, r, selected } = await c.req.json();
    if (spawning.has(id)) throw Error("Чат уже открывается");
    spawning.add(id);
    try {
      const p = await view(id, r, selected);
      const existing = note(id)?.thread;
      if (existing) return c.json({ thread: existing });
      const message = str(prompt, 20000).trim();
      if (!message) throw Error("Введите задачу для агента");
      const thread = await bb.sdk.threads.spawn({
        projectId: bbProject,
        environment: { type: "project-default" },
        title: p.name,
        prompt: message,
        pluginMetadata: { cadProject: id },
      });
      db.prepare("UPDATE notes SET thread=? WHERE id=?").run(thread.id, id);
      return c.json({ thread: thread.id });
    } finally {
      spawning.delete(id);
    }
  });
  const guidance =
    "Для работы с деталью в CHA 3D Engineering сначала вызови cha_workshop_context. Прочитай CHA 3D Engineering и нужные references. Используй выбранную ревизию и ТЗ. При переходе к компоновке, концепту, CAD, проверке и печати вызывай cha_workshop_references с этапом layout, concept, cad, review или print. Открывай применимые файлы через open до принятия решения. Учитывай назначение материала: визуальный пример задаёт форму, размеры бери из подтверждённого чертежа. При наличии approvedConcept используй его для силуэта в CAD и при сверке модели, открой approved. Концепт утверждает пользователь. При явной просьбе пользователя закрепить конкретный вариант в чате используй cha_workshop_approve_concept. Если выбор неоднозначен, уточни вариант. Если для нового концепта ещё ничего не выбрано, подбери подходящие примеры CHA из доступных кандидатов. При отчёте укажи использованные материалы и что сравнил. Для моделирования используй cad.cad_edit или cad.blender_edit из 3Dcad, для существующего мастера сохрани тип геометрии. Сверяй latestRevision перед изменением. Открытие панели ChatGPT здесь не требуется. Если CAD MCP недоступен, локальный модуль service.mjs возвращается в контексте и предоставляет те же методы через dispatch. После изменения сверь реальную геометрию. После прохода сравнения запиши четыре вывода по конкретной ревизии через cha_workshop_review; для непроверенных требований укажи недостающие данные.";
  bb.agents.configure((ctx) => {
    const id = ctx.pluginMetadata?.cadProject;
    return {
      skills: [],
      tools:
        typeof id === "string"
          ? [
              "cha_workshop_context",
              "cha_workshop_references",
              "cha_workshop_approve_concept",
              "cha_workshop_review",
            ]
          : [],
      skills: typeof id === "string" ? ["cha-3d-engineering", "3dcad-workspace"] : [],
      instructions:
        typeof id === "string"
          ? guidance + " projectId=" + JSON.stringify(id)
          : "",
    };
  });
  bb.agents.registerTool({
    name: "cha_workshop_approve_concept",
    description:
      "Закрепить конкретный концепт по явному утверждению пользователя. Название файла, актуальную ревизию и прежнее закрепление бери из cha_workshop_context.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        r: { type: ["string", "null"] },
        draft: { type: "boolean" },
        previous: { type: ["string", "null"] },
      },
      required: ["name", "r", "draft", "previous"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const { cadProject: id } = await bb.sdk.threads.getPluginMetadata({
        threadId: ctx.threadId,
      });
      if (typeof id !== "string") throw Error("Проект не привязан");
      const args = input as Omit<Approval, "id">;
      if (typeof args.name !== "string" || typeof args.draft !== "boolean")
        throw Error("Выберите конкретный концепт");
      await setApproval({ ...args, id });
      return "Концепт утверждён и закреплён.";
    },
  });
  bb.agents.registerTool({
    name: "cha_workshop_references",
    description:
      "Получить материалы текущего этапа. Передай open с ключом результата или approved, чтобы посмотреть конкретный файл.",
    parameters: {
      type: "object",
      properties: {
        stage: { type: "string", enum: Object.keys(stages) },
        open: { type: "string" },
      },
      required: ["stage"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const { stage, open } = input as { stage: Stage; open?: string };
      if (!Object.hasOwn(stages, stage)) throw Error("Неизвестный этап");
      const { cadProject: id } = await bb.sdk.threads.getPluginMetadata({
        threadId: ctx.threadId,
      });
      if (typeof id !== "string") throw Error("Проект не привязан");
      const ws = await workspace(
        id,
        JSON.parse(note(id)?.view ?? "{}").revision ?? undefined,
      );
      const pool = await library.list(id),
        selected = ws.references.filter((f) => f.stages.includes(stage));
      const candidates =
        stage === "concept" && !ws.references.length && !ws.approvedConcept
          ? pool.filter((f) => f.number !== null && f.defaults.includes(stage))
          : [];
      const pin = ws.approvedConcept;
      const brief = (f: (typeof pool)[number]) => ({
        key: f.libraryId,
        title: f.title,
        number: f.number,
        stages: f.stages,
      });
      if (!open)
        return JSON.stringify({
          stage: stages[stage],
          selected: selected.map(brief),
          suggestions: candidates.map(brief),
          approvedConcept: pin ? { key: "approved", title: pin.title } : null,
        });
      let file: string, title: string;
      if (open === "approved" && pin) {
        file = await conceptPath(id, pin);
        title = pin.title || pin.name;
      } else {
        if (![...selected, ...candidates].some((f) => f.libraryId === open))
          throw Error("Референс отсутствует на выбранном этапе");
        const f = await library.location(open);
        file = f.path;
        title = f.title;
      }
      const mime = refMimes[path.extname(file).toLowerCase()];
      const info = {
        type: "text" as const,
        text: JSON.stringify({
          title,
          path: file,
          stage,
          approved: open === "approved",
        }),
      };
      if (
        !mime?.startsWith("image/") ||
        (await fs.stat(file)).size > 4 * 1024 * 1024
      )
        return { content: [info] };
      return {
        content: [
          info,
          {
            type: "image" as const,
            mimeType: mime,
            data: (await fs.readFile(file)).toString("base64"),
          },
        ],
      };
    },
  });
  bb.agents.registerTool({
    name: "cha_workshop_review",
    description:
      "Сохранить результат инженерного ревью в открытом CAD-проекте. Передай ID проверенной ревизии и четыре вывода с основанием.",
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        ["revision", "shape", "dimensions", "assembly", "fabrication"].map(
          (k) => [k, { type: "string" }],
        ),
      ),
      required: ["revision", "shape", "dimensions", "assembly", "fabrication"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const meta = await bb.sdk.threads.getPluginMetadata({
        threadId: ctx.threadId,
      });
      if (typeof meta.cadProject !== "string")
        throw Error("Проект не привязан");
      const a = input as Review;
      await (await engine()).store.getRevision(meta.cadProject, a.revision);
      const values = [a.shape, a.dimensions, a.assembly, a.fabrication].map(
        (t) => str(t, 4800).trim(),
      );
      if (values.some((t) => !t)) throw Error("Заполните все четыре вывода");
      db.prepare("INSERT INTO reviews VALUES(?,?,?,?,?,?,?)").run(
        meta.cadProject,
        a.revision,
        new Date().toISOString(),
        ...values,
      );
      return "Ревью сохранено.";
    },
  });
  bb.agents.registerTool({
    name: "cha_workshop_context",
    description:
      "Прочитать ТЗ, выбранную ревизию и детали текущего CAD-проекта.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_, ctx) {
      const meta = await bb.sdk.threads.getPluginMetadata({
        threadId: ctx.threadId,
      });
      const id = meta.cadProject;
      if (typeof id !== "string")
        throw Error("Для этого треда не выбран проект");
      const n = note(id),
        v = JSON.parse(n?.view ?? "{}"),
        ws = await workspace(id, v.revision ?? undefined),
        eng = await engine();
      return JSON.stringify({
        name: ws.project.name,
        projectId: id,
        profile: ws.project.profile,
        latestRevision: ws.project.latestRevision,
        revisionId: ws.revision?.id ?? null,
        selectedObjects: v.selected ?? [],
        brief: ws.brief,
        revisionFiles: ws.revision?.files,
        projectMaterials: drafts(id),
        selectedReferences: ws.references.map((f) => ({
          key: f.libraryId,
          title: f.title,
          stages: f.stages,
        })),
        approvedConcept: ws.approvedConcept
          ? {
              ...ws.approvedConcept,
              path: await conceptPath(id, ws.approvedConcept),
            }
          : null,
        camera: ws.camera,
        reviews: ws.reviews,
        skill: path.join(eng.pluginRoot, "skills/cha-3d-engineering/SKILL.md"),
        service: path.join(eng.pluginRoot, "src/server/service.mjs"),
      });
    },
  });
}
