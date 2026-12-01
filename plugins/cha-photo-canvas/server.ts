import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID, createHash } from "node:crypto";
import { codexRender, detectFaceRegions, naturalSize } from "./engine.mjs";

const uuid = /^[0-9a-f-]{36}$/i;
const string = (v: any, n: number) =>
  typeof v === "string" ? v.slice(0, n) : "";
function number(v: any, min: number, max: number) {
  if (!Number.isFinite(v) || v < min || v > max)
    throw Error("Недопустимые координаты или размер холста.");
  return v;
}
function imageType(b: Buffer) {
  if (b.length > 35 * 1024 * 1024) throw Error("Лимит файла — 35 МБ.");
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (
    b.toString("ascii", 0, 4) === "RIFF" &&
    b.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  throw Error("Поддерживаются PNG, JPEG и WebP.");
}
export default function photo(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE assets(id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, bytes BLOB NOT NULL)",
    "CREATE TABLE jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL, request TEXT UNIQUE NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL, result TEXT, review TEXT, error TEXT, created INTEGER NOT NULL)",
    "CREATE INDEX jobs_doc ON jobs(doc,created)",
    "CREATE TABLE covers(doc TEXT PRIMARY KEY, job TEXT NOT NULL)",
    "CREATE TABLE card_choices(anchor TEXT PRIMARY KEY, job TEXT NOT NULL)",
    "CREATE TABLE vision(id TEXT PRIMARY KEY, faces INTEGER NOT NULL)",
    "CREATE TABLE face_regions(id TEXT PRIMARY KEY, boxes TEXT NOT NULL)",
  ]);
  db.prepare(
    "UPDATE jobs SET state='error',error='BB перезапустился. Можно повторить генерацию.' WHERE state='running'",
  ).run();
  let closing = false;
  const active = new Map<string, AbortController>();
  bb.onDispose(() => {
    closing = true;
    for (const c of active.values()) c.abort();
  });
  function put(bytes: Buffer) {
    const mime = imageType(bytes),
      hash = createHash("sha256").update(bytes).digest("hex");
    const old = db
      .prepare("SELECT id FROM assets WHERE hash=?")
      .get(hash) as any;
    if (old) return old.id;
    const id = randomUUID();
    db.prepare("INSERT INTO assets VALUES(?,?,?,?)").run(id, hash, mime, bytes);
    return id;
  }
  function asset(id: string) {
    const row = db
      .prepare("SELECT mime,bytes FROM assets WHERE id=?")
      .get(id) as any;
    if (!row) throw Error("Файл холста не найден.");
    return row;
  }
  const detecting = new Map<string, Promise<any>>();
  async function regions(id: string) {
    const known = db
      .prepare("SELECT boxes FROM face_regions WHERE id=?")
      .get(id) as any;
    if (known) return JSON.parse(known.boxes);
    if (detecting.has(id)) return detecting.get(id);
    const task = detectFaceRegions(asset(id).bytes)
      .then((boxes) => {
        if (!closing)
          db.prepare("INSERT OR REPLACE INTO face_regions VALUES(?,?)").run(
            id,
            JSON.stringify(boxes),
          );
        return boxes;
      })
      .finally(() => detecting.delete(id));
    detecting.set(id, task);
    return task;
  }
  function validated(id: any) {
    if (!id) return null;
    if (
      !uuid.test(id) ||
      !db.prepare("SELECT 1 FROM assets WHERE id=?").get(id)
    )
      throw Error("Вложение недоступно.");
    return id;
  }
  function job(id: string) {
    const row = db
      .prepare(
        "SELECT id,doc,spec,state,result,review,error,created FROM jobs WHERE id=?",
      )
      .get(id) as any;
    if (!row) throw Error("Версия не найдена.");
    return {
      ...row,
      spec: JSON.parse(row.spec),
      review: JSON.parse(row.review || "null"),
    };
  }
  function start(raw: any, doc: string, request: string) {
    if (!uuid.test(doc) || !uuid.test(request))
      throw Error("Неверный идентификатор холста.");
    const previous = db
      .prepare("SELECT id FROM jobs WHERE request=?")
      .get(request) as any;
    if (previous) return job(previous.id);
    if (active.size >= 3)
      throw Error(
        "Сейчас идут три генерации. Дождись завершения одной из них.",
      );
    const w = number(raw.w, 32, 4096),
      h = number(raw.h, 32, 4096);
    if (!Number.isInteger(w) || !Number.isInteger(h) || w * h > 13000000)
      throw Error("Слишком большой холст.");
    const refs = (raw.refs || []).slice(0, 8).map((r: any) => ({
      id: validated(r.id),
      role: string(r.role, 70) || "auto",
      note: string(r.note, 300),
      name: string(r.name, 120),
      originalRole: string(r.originalRole || r.role, 70) || "auto",
      guess: string(r.guess, 70) || "auto",
    }));
    const texts = (raw.texts || []).slice(0, 16).map((t: any) => ({
      text: string(t.text, 500),
      style: string(t.style, 400),
      x: number(t.x, 0, 1),
      y: number(t.y, 0, 1),
      size: number(t.size, 0.005, 1),
      scale: number(t.scale ?? 1, 0.25, 4),
      rotation: number(t.rotation ?? 0, -180, 180),
    }));
    const poses = (raw.poses || []).slice(0, 6).map((p: any) => ({
      ref: number(p.ref || 0, 0, refs.length),
      preset: string(p.preset, 90),
      points: (p.points || [])
        .slice(0, 25)
        .map((a: any) => [number(a[0], 0, 1), number(a[1], 0, 1)]),
    }));
    const areas = (raw.areas || []).map((a: any) => {
      if (
        !Number.isInteger(a.number) ||
        !/^#[a-f0-9]{6}$/i.test(a.color) ||
        !Array.isArray(a.bounds) ||
        a.bounds.length !== 4
      )
        throw Error("Неверная карта выделений.");
      return {
        number: number(a.number, 1, 8),
        color: a.color,
        comment: string(a.comment, 700),
        bounds: a.bounds.map((v) => number(v, 0, 1)),
      };
    });
    if (
      areas.length > 8 ||
      new Set(areas.map((a) => a.number)).size !== areas.length
    )
      throw Error("Неверные номера областей.");
    const s = {
      schemaVersion: 2,
      areas,
      areaMap: validated(raw.areaMap),
      w,
      h,
      base: validated(raw.base),
      guide: validated(raw.guide),
      mask: validated(raw.mask),
      prompt: string(raw.prompt, 7000),
      refs,
      texts,
      poses,
      mode: raw.mode === "strict" ? "strict" : "blend",
    };
    if (s.areas.length > 1 && !s.areaMap)
      throw Error("Не найдена карта областей.");
    if (
      !s.prompt.trim() &&
      !s.guide &&
      !(s.areaMap && areas.some((a) => a.comment.trim()))
    )
      throw Error("Добавь описание или эскиз.");
    if (s.mode === "strict" && (!s.base || !s.mask))
      throw Error("Для точной правки нужны исходник и выделенная область.");
    const id = randomUUID(),
      c = new AbortController();
    active.set(id, c);
    db.prepare(
      "INSERT INTO jobs(id,doc,request,spec,state,created) VALUES(?,?,?,?,'running',?)",
    ).run(id, doc, request, JSON.stringify(s), Date.now());
    void codexRender(s, asset, c.signal, regions)
      .then(({ bytes, textReview }) => {
        if (closing) return;
        db.transaction(() => {
          const result = put(bytes);
          db.prepare(
            "UPDATE jobs SET result=?, review=?,state='done' WHERE id=?",
          ).run(result, JSON.stringify(textReview), id);
        })();
      })
      .catch((e) => {
        if (!closing)
          db.prepare("UPDATE jobs SET state='error',error=? WHERE id=?").run(
            string(e.message, 950),
            id,
          );
      })
      .finally(() => active.delete(id));
    return job(id);
  }
  const route = (method: string, path: string, fn: any) =>
    bb.http.route(method, path, async (c) => {
      try {
        return await fn(c);
      } catch (e: any) {
        return c.json({ error: string(e.message, 1100) }, 400);
      }
    });
  route("POST", "/upload", async (c) => {
    const j = await c.req.json();
    if (typeof j.data !== "string" || j.data.length > 49_000_000)
      throw Error("Файл слишком большой.");
    return c.json({ id: put(Buffer.from(j.data, "base64")) });
  });
  route("GET", "/image", (c) => {
    const a = asset(c.req.query("id") || "");
    return new Response(a.bytes, {
      headers: {
        "Content-Type": a.mime,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
  route("POST", "/recognize", async (c) => {
    const { id } = await c.req.json();
    return c.json({ faces: (await regions(id)).length });
  });
  route("POST", "/start", async (c) => {
    const j = await c.req.json();
    return c.json(start(j.spec, j.doc, j.request));
  });
  route("GET", "/job", (c) => {
    const id = c.req.query("id") || "";
    let row = job(id);
    if (c.req.query("cover") === "1") {
      const cover = db
        .prepare("SELECT job FROM card_choices WHERE anchor=?")
        .get(id) as any;
      if (cover) row = job(cover.job);
    }
    return c.json(row);
  });
  route("GET", "/history", (c) =>
    c.json(
      db
        .prepare(
          "SELECT id,result,state,created FROM jobs WHERE doc=? ORDER BY created DESC LIMIT 60",
        )
        .all(c.req.query("doc") || ""),
    ),
  );
  route("POST", "/cover", async (c) => {
    const body = await c.req.json(),
      j = job(body.job),
      anchor = job(body.anchor || body.job);
    if (j.doc !== anchor.doc)
      throw Error("Эта версия принадлежит другому холсту.");
    if (j.state !== "done") throw Error("Изображение ещё не готово.");
    db.prepare("INSERT OR REPLACE INTO card_choices VALUES(?,?)").run(
      anchor.id,
      j.id,
    );
    return c.json({ ok: true });
  });
  route("POST", "/cancel", async (c) => {
    const j = await c.req.json();
    active.get(j.id)?.abort();
    return c.json({ ok: true });
  });
  bb.agents.configure(() => ({ tools: ["photo_canvas_generate"] }));
  bb.agents.registerTool({
    name: "photo_canvas_generate",
    description:
      "Create an actual image or edit an earlier Photo Canvas image for this chat. Returns a live inline media card immediately. Accepts BB project image attachments as source or reference. Use for requests to draw, generate a cover, or edit a photo.",
    instructions:
      "For a user request to generate or edit an image, use photo_canvas_generate. Copy the returned ::photo-canvas directive verbatim into your reply as its own paragraph immediately, without a code block. The card shows progress and then the image. To revise a card pass its job UUID in previous. Do not create another job just to check progress.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        previous: { type: "string", description: "UUID from a prior card" },
        source: {
          type: "string",
          description:
            "Optional BB uploaded image attachment path in this project",
        },
        references: {
          type: "array",
          items: { type: "string" },
          description: "Optional project attachment paths of references",
        },
        width: { type: "integer" },
        height: { type: "integer" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    async execute(a: any, ctx: any) {
      let prev = a.previous ? job(a.previous) : null;
      if (prev) {
        const cover = db
          .prepare("SELECT job FROM card_choices WHERE anchor=?")
          .get(prev.id) as any;
        if (cover) prev = job(cover.job);
        if (!prev.result) throw Error("Предыдущая картинка ещё не готова.");
      }
      async function fromAttachment(p: string) {
        if (
          !ctx.projectId ||
          !p ||
          p.startsWith("/") ||
          p.split(/[\\/]/).includes("..")
        )
          throw Error("Передай путь вложения проекта BB.");
        const x: any = await bb.sdk.projects.attachments.read({
          projectId: ctx.projectId,
          path: p,
        });
        const data =
          x instanceof Uint8Array
            ? x
            : x instanceof ArrayBuffer
              ? new Uint8Array(x)
              : typeof x.arrayBuffer === "function"
                ? new Uint8Array(await x.arrayBuffer())
                : x.bytes || x.contentBase64 || x.base64 || x.content || x.data;
        if (!data) throw Error("Не удалось прочитать вложение проекта.");
        return put(
          Buffer.from(data, typeof data === "string" ? "base64" : undefined),
        );
      }
      const base = a.source ? await fromAttachment(a.source) : prev?.result;
      const refs = a.references
        ? await Promise.all(
            a.references.slice(0, 8).map(async (p: string) => ({
              id: await fromAttachment(p),
              role: "auto",
              note: "",
            })),
          )
        : prev?.spec.refs || [];
      const [nativeW, nativeH] =
        a.source && base
          ? await naturalSize(asset(base).bytes)
          : [prev?.spec.w || 1024, prev?.spec.h || 1024];
      const j = start(
        {
          w: a.width || nativeW,
          h: a.height || nativeH,
          prompt: a.prompt,
          base,
          refs,
        },
        prev?.doc || randomUUID(),
        randomUUID(),
      );
      return '::photo-canvas{id="' + j.id + '"}';
    },
  });
}
