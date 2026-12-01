import {
  type BbPluginApi,
  defineRpcContract,
  type PluginAgentToolContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  randomUUID,
  createHmac,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, realpath, copyFile, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { ZipFile } from "yazl";
import {
  channels,
  formats,
  formatSchema,
  prepareSchema,
  type Asset,
  type Delivery,
} from "./model.ts";
import { Library, extensions } from "./media.ts";
import { Queue, showRelease, visible } from "./queue.ts";
import {
  deliver,
  message,
  type Config,
  type HandlerContext,
} from "./providers.ts";
import { InstagramWeb } from "./instagram-web.ts";
import { OAuth, importGoogleClient } from "./oauth.ts";
import {
  networks,
  callbackPath,
  connectionPath,
  type Diagnostic,
} from "./connection-model.ts";
import {
  testFormat,
  observationKeys,
  describe,
  fingerprint,
  unverified,
  failure,
} from "./connections.ts";
import { PublicPostLimit } from "./providers.ts";
const exec = promisify(execFile),
  empty = z.strictObject({}),
  id = z.uuid();
const secret = (label: string) =>
  ({ type: "string", label, secret: true }) as const;
const cmd = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("state") }),
  z.strictObject({ action: z.literal("renders") }),
  z.strictObject({ action: z.literal("connections") }),
  z.strictObject({ action: z.literal("instagramWebProbe") }),
  z.strictObject({ action: z.literal("importRender"), job: id }),
  z.strictObject({
    action: z.literal("frame"),
    asset: id,
    seconds: z.number().nonnegative(),
  }),
  z.strictObject({ action: z.literal("prepare"), plan: prepareSchema }),
  z.strictObject({
    action: z.literal("submit"),
    keys: z.array(z.string().min(1)).min(1).max(60).optional(),
    release: z.string(),
    revision: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.enum(["move", "cancel", "reconcile", "retry"]),
    id,
    time: z.string().optional(),
    zone: z.string().optional(),
  }),
  z.strictObject({ action: z.literal("check"), format: formatSchema }),
]);
export function mediaResponse(
  file: string,
  a: Asset,
  range: string | undefined,
  head = false,
) {
  const headers = new Headers({
    "Content-Type": a.mime,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=300",
  });
  let start = 0,
    end = a.bytes - 1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (!m[1] && !m[2]))
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": "bytes */" + a.bytes },
      });
    start = m[1] ? Number(m[1]) : Math.max(0, a.bytes - Number(m[2]));
    end = m[1] && m[2] ? Math.min(end, Number(m[2])) : end;
    if (start > end || start >= a.bytes)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": "bytes */" + a.bytes },
      });
    headers.set("Content-Range", "bytes " + start + "-" + end + "/" + a.bytes);
  }
  headers.set("Content-Length", String(end - start + 1));
  return new Response(
    head
      ? null
      : (Readable.toWeb(
          createReadStream(file, { start, end }),
        ) as ReadableStream),
    { status: range ? 206 : 200, headers },
  );
}
export default function publisher(bb: BbPluginApi) {
  const settings = bb.settings.define({
    webDesktop: {
      type: "string",
      label: "Редактор Reels · ID окна BB на этом Mac",
    },
    webThread: {
      type: "string",
      label: "Редактор Reels · ID чата BB для видимых вкладок",
    },
    webSend: {
      type: "boolean",
      label:
        "Разрешить отправку Reels в видимом браузере по явному выбору этого режима в задании",
      default: false,
    },
    googleRedirects: {
      type: "string",
      label: "Redirect URI импортированного Google Web-клиента",
    },
    youtubeStudioObservation: {
      type: "string",
      label: "Наблюдение при выборе канала YouTube в Studio",
    },
    instagramBrowserObservation: {
      type: "string",
      label: "Наблюдение при входе в Instagram или Meta Business Suite",
    },
    tiktokBrowserObservation: {
      type: "string",
      label: "Наблюдение при входе в TikTok",
    },
    oauthOrigin: {
      type: "string",
      label: "Публичный HTTPS-адрес этого BB для OAuth",
      default: "",
    },
    igAppId: { type: "string", label: "Instagram Login · App ID" },
    igAppSecret: secret("Instagram Login · App Secret"),
    fbConfigId: {
      type: "string",
      label:
        "Facebook Login for Business · Configuration ID (User access token)",
    },
    fbAppId: { type: "string", label: "Facebook Login · App ID" },
    fbAppSecret: secret("Facebook Login · App Secret"),
    tikAppId: { type: "string", label: "TikTok · Client Key" },
    tikAppSecret: secret("TikTok · Client Secret"),
    youtubeGrant: secret("Google · авторизация OAuth (управляет плагин)"),
    instagramGrant: secret("Instagram · авторизация OAuth (управляет плагин)"),
    tiktokGrant: secret("TikTok · авторизация OAuth (управляет плагин)"),
    igLogin: {
      type: "select",
      label: "Instagram · способ входа",
      options: ["instagram", "facebook"],
      default: "instagram",
    },
    igToken: secret("Instagram · токен с правом публикации"),
    igId: { type: "string", label: "ID Instagram Business для Facebook Login" },
    mediaBase: {
      type: "string",
      label: "Публичный HTTPS URL маршрута /media для Meta",
    },
    signing: secret("Ключ подписи медиа · создаётся автоматически"),
    youtubeToken: secret("YouTube · OAuth access token"),
    googleId: { type: "string", label: "Google OAuth · Client ID" },
    googleSecret: secret("Google OAuth · Client Secret"),
    googleRefresh: secret("Google OAuth · refresh token"),
    telegramToken: secret(
      "Telegram · токен бота (по умолчанию общий личный Telegram BB)",
    ),
    tiktokToken: secret("TikTok · access token с video.publish"),
    tiktokAudited: {
      type: "boolean",
      label: "TikTok одобрил клиент для публичного Direct Post",
      default: false,
    },
    twitchToken: secret("Twitch · user access token с правами чата"),
  });
  const db = bb.storage.database(),
    lib = new Library(db),
    life = new AbortController();
  bb.onDispose(() => life.abort());
  const sign = (key: string, id: string, expires: string) =>
    createHmac("sha256", key)
      .update(id + "|" + expires)
      .digest("hex");
  const oauth = new OAuth(
    db,
    () => settings.get(),
    (patch) => settings.experimental_set(patch),
  );
  const web = new InstagramWeb(bb, () => settings.get());
  db.exec(
    "CREATE TABLE IF NOT EXISTS web_probe(id INTEGER PRIMARY KEY CHECK(id=1),result TEXT NOT NULL)",
  );
  async function webProbe() {
    let result;
    try {
      result = await web.probe(life.signal);
    } catch (e) {
      result = { ok: false, detail: message(e), at: new Date().toISOString() };
    }
    db.prepare("INSERT OR REPLACE INTO web_probe VALUES(1,?)").run(
      JSON.stringify(result),
    );
    return result;
  }
  async function context(
    s: Delivery,
    signal: AbortSignal,
    arm: HandlerContext["arm"],
    candidate?: Config,
  ): Promise<HandlerContext> {
    const ch = formats[s.format][0];
    const cfg =
      candidate ||
      ((ch === "tiktok" || ch === "instagram" || ch === "youtube") &&
      s.format !== "web_reel"
        ? await oauth.config(ch)
        : await settings.get());
    // A resumable upload URL is a bearer capability. Only ciphertext goes in SQLite.
    const sessionKey = () => {
      if (!cfg.signing) throw Error("Серверный ключ ещё не готов");
      return createHmac("sha256", String(cfg.signing))
        .update("cha-publisher/upload-session/" + s.id)
        .digest();
    };
    let local = s;
    if (s.checkpoint?.sealed) {
      const blob = Buffer.from(s.checkpoint.sealed, "base64"),
        decrypt = createDecipheriv(
          "aes-256-gcm",
          sessionKey(),
          blob.subarray(0, 12),
        );
      decrypt.setAuthTag(blob.subarray(12, 28));
      local = {
        ...s,
        checkpoint: {
          session: Buffer.concat([
            decrypt.update(blob.subarray(28)),
            decrypt.final(),
          ]).toString(),
        },
      };
    }
    return {
      s: local,
      signal,
      arm: (phase, data) => {
        if (!data?.session) {
          arm(phase, data);
          return;
        }
        const iv = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", sessionKey(), iv);
        const ciphertext = Buffer.concat([
          cipher.update(data.session, "utf8"),
          cipher.final(),
        ]);
        arm(phase, {
          sealed: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
            "base64",
          ),
        });
      },
      webReel: (c, check) => web.deliver(c, check),
      http: fetch,
      config: cfg as Config,
      asset: s.asset ? lib.asset(s.asset) : undefined,
      cover: s.cover ? lib.asset(s.cover) : undefined,
      file: (a) => lib.path(a),
      mediaUrl: (a) => {
        if (!cfg.mediaBase || !cfg.signing)
          throw Error(
            "Для Meta настройте публичный HTTPS URL маршрута /media в настройках «Публикации».",
          );
        const u = new URL(String(cfg.mediaBase));
        if (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          u.search ||
          u.hash ||
          ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
        )
          throw Error("Нужен публичный HTTPS URL медиа");
        const expires = String(Date.now() + 48 * 3600000);
        u.search = new URLSearchParams({
          id: a.id,
          expires,
          sig: sign(String(cfg.signing), a.id, expires),
        }).toString();
        return u.href;
      },
      telegram: async (input) =>
        bb.sdk.plugins.callRpc({
          pluginId: "cha-telegram",
          method: "publisherChannel",
          input: z
            .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
            .parse(input),
          outputSchema: z.object({
            username: z.string(),
            canPost: z.boolean(),
            id: z.number().optional(),
          }),
        }),
    };
  }
  const queue = new Queue(db, lib, context);
  db.exec(
    "CREATE TABLE IF NOT EXISTS diagnostics(channel TEXT PRIMARY KEY, result TEXT NOT NULL)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS oauth_notes(network TEXT PRIMARY KEY, note TEXT NOT NULL)",
  );
  const savedCheck = (channel: string) => {
    const row = db
      .prepare("SELECT result FROM diagnostics WHERE channel=?")
      .get(channel) as { result: string } | undefined;
    return row && JSON.parse(row.result);
  };
  async function origins() {
    const cfg = await settings.get();
    const values = [new URL(bb.server.loopbackBaseUrl).origin];
    for (const url of [cfg.oauthOrigin, bb.server.experimental_appUrl]) {
      if (!url) continue;
      try {
        const u = new URL(url);
        if (u.protocol === "https:" && !u.username && !u.password)
          values.push(u.origin);
      } catch {}
    }
    return [...new Set(values)];
  }
  async function views(origin?: string) {
    const cfg = await settings.get(),
      trusted = await origins();
    return networks.map((n) => {
      const old = savedCheck(n),
        { stamp, ...last } = old || {};
      const d =
        stamp === fingerprint(n, cfg)
          ? (last as Diagnostic)
          : unverified(n, cfg);
      const row = db
        .prepare("SELECT note FROM oauth_notes WHERE network=?")
        .get(n) as { note: string } | undefined;
      let base =
        origin &&
        trusted.includes(origin) &&
        (n === "youtube" || origin.startsWith("https://"))
          ? origin
          : trusted.find((o) => o.startsWith("https://")) || trusted[0];
      if (n === "youtube" && cfg.googleRedirects) {
        const uris = cfg.googleRedirects.split(" ");
        if (!uris.includes(base + callbackPath(n)))
          base =
            trusted.find((o) => uris.includes(o + callbackPath(n))) || base;
      }
      const view = describe(
        n,
        cfg,
        d,
        n === "telegram" ? undefined : base + callbackPath(n),
        row?.note,
      );
      if (n === "instagram") {
        const saved = db
          .prepare("SELECT result FROM web_probe WHERE id=1")
          .pluck()
          .get();
        view.webEditor = {
          sendEnabled: cfg.webSend === true,
          configured: !!cfg.webDesktop && !!cfg.webThread,
          ...(saved ? { last: JSON.parse(String(saved)) } : {}),
        };
      }
      return view;
    });
  }
  async function check(format: keyof typeof formats): Promise<Diagnostic> {
    if (format === "web_reel")
      throw Error(
        "Для проверки редактора используйте instagramWebProbe с синтетическим файлом",
      );
    const ch = formats[format][0],
      cfg = await settings.get();
    const priority = networks.find((n) => n === ch);
    const stamp = priority && fingerprint(priority, cfg);
    let account: string | undefined, result: Diagnostic;
    const initial = priority && unverified(priority, cfg);
    if (initial && initial.state !== "unchecked")
      result = { ...initial, at: new Date().toISOString() };
    else
      try {
        const ctx = await context(
          { format } as Delivery,
          life.signal,
          () => {},
        );
        ctx.observeAccount = (a) => {
          account = a;
        };
        await deliver(ctx, true);
        if (priority && priority !== "telegram") {
          const key = observationKeys[priority];
          if (cfg[key]) await settings.experimental_set({ [key]: "" });
        }
        result = {
          ok: true,
          state: "ready",
          detail:
            ch === "telegram"
              ? "Telegram подтвердил право отправлять сообщения и видео в канал."
              : "API подтвердил аккаунт и доступ к публикации.",
          ...(account ? { account } : {}),
          at: new Date().toISOString(),
        };
      } catch (e) {
        result = failure(priority || "telegram", e, account);
      }
    db.prepare("INSERT OR REPLACE INTO diagnostics VALUES(?,?)").run(
      ch,
      JSON.stringify({ ...result, stamp }),
    );
    return priority ? describe(priority, cfg, result).result : result;
  }
  async function frame(asset: string, seconds: number) {
    const a = lib.asset(asset);
    if (a.mime !== "video/mp4" || seconds >= a.seconds)
      throw Error("Выберите кадр внутри ролика");
    const temp = path.join(lib.dir, randomUUID() + ".jpg");
    try {
      const bin =
        ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(
          existsSync,
        ) || "ffmpeg";
      await exec(
        bin,
        [
          "-nostdin",
          "-loglevel",
          "error",
          "-ss",
          String(seconds),
          "-i",
          lib.path(a),
          "-frames:v",
          "1",
          "-q:v",
          "2",
          temp,
        ],
        { timeout: 45000 },
      );
      return await lib.finish(
        temp,
        a.name.replace(/\.mp4$/i, "") + " · " + seconds + " с.jpg",
        {
          project: a.project,
          revision: a.revision,
          sourceAsset: a.id,
          frameTime: seconds,
        },
      );
    } finally {
      await rm(temp, { force: true });
    }
  }
  async function run(raw: unknown) {
    const v = cmd.parse(raw);
    switch (v.action) {
      case "state":
        return {
          releases: queue.list().map(showRelease),
          assets: lib.all(),
          connections: Object.fromEntries(
            (
              db.prepare("SELECT channel,result FROM diagnostics").all() as {
                channel: string;
                result: string;
              }[]
            ).map((r) => {
              const { stamp, ...result } = JSON.parse(r.result);
              return [r.channel, result];
            }),
          ),
        };
      case "renders":
        return lib.renders();
      case "importRender":
        return lib.importRender(v.job);
      case "frame":
        return frame(v.asset, v.seconds);
      case "prepare":
        return showRelease(queue.prepare(v.plan));
      case "submit":
        return showRelease(queue.submit(v.release, v.revision, v.keys));
      case "instagramWebProbe":
        return webProbe();
      case "connections":
        return views();
      case "check":
        return check(v.format);
      default:
        return visible(queue.change(v.id, v.action, v.time, v.zone));
    }
  }
  const rpc = defineRpcContract({ command: { input: cmd, output: z.any() } });
  bb.rpc.register(
    rpc,
    { command: run },
    {
      experimental_discoverable: true,
      experimental_description: "Комплекты, календарь и очередь публикаций BB",
    },
  );
  const names: string[] = [];
  function tool<S extends z.ZodObject>(
    name: string,
    description: string,
    schema: S,
    fn: (input: z.infer<S>, ctx: PluginAgentToolContext) => Promise<unknown>,
  ) {
    names.push(name);
    bb.agents.registerTool({
      name,
      description,
      parameters: z.toJSONSchema(schema) as Record<string, unknown>,
      execute: async (raw, ctx) =>
        JSON.stringify(await fn(schema.parse(raw), ctx)),
    });
  }
  tool(
    "cha_publisher",
    "Посмотреть комплекты, импортировать готовый Deliver, извлечь обложку, проверить подключение, подготовить план, запустить, перенести или отменить. submit только по явной команде пользователя с материалами, каналами и временем. Подготовка ничего не отправляет. instagramWebProbe проверяет редактор только синтетическим MP4 до кнопки отправки. web_reel — отдельный способ отправки Instagram Reels, его выбирают явно.",
    z.object({ request: cmd }),
    (v) => run(v.request),
  );
  tool(
    "cha_publisher_file",
    "Добавить готовый MP4/JPEG/PNG из рабочей папки текущего треда в комплект.",
    z.object({ file: z.string().min(1).max(1000) }),
    async (v, ctx) => {
      const t = await bb.sdk.threads.get({ threadId: ctx.threadId });
      if (!t.environmentId) throw Error("Нет рабочей папки");
      const env = await bb.sdk.environments.get({
        environmentId: t.environmentId,
      });
      const host = (
        await readFile(
          path.join(bb.server.experimental_dataDir, "host-id"),
          "utf8",
        )
      ).trim();
      if (!env.path || host !== env.hostId)
        throw Error("Используйте загрузку файла в панели BB");
      const root = await realpath(env.path),
        f = await realpath(path.resolve(root, v.file)),
        rel = path.relative(root, f);
      if (
        rel.startsWith(".." + path.sep) ||
        rel === ".." ||
        path.isAbsolute(rel)
      )
        throw Error("Файл за пределами проекта");
      const temp = path.join(lib.dir, randomUUID() + ".part");
      try {
        await copyFile(f, temp);
        return await lib.finish(temp, path.basename(f));
      } finally {
        await rm(temp, { force: true });
      }
    },
  );
  bb.agents.configure(() => ({ tools: names, skills: ["cha-publisher"] }));
  bb.http.route("POST", "/command", async (c) => {
    try {
      return c.json(await run(await c.req.json()));
    } catch (e) {
      return c.json({ error: message(e) }, 400);
    }
  });
  async function trustedRequest(req: Request) {
    if (
      req.headers.get("content-type")?.split(";")[0].trim() !==
      "application/json"
    )
      throw Error("Требуется application/json");
    const allowed = await origins();
    const origin = req.headers.get("origin") || new URL(req.url).origin;
    if (!allowed.includes(origin))
      throw Error("Откройте страницу через настроенный адрес BB.");
    return { origin, allowed };
  }
  bb.http.route("POST", "/connections", async (c) => {
    try {
      return c.json(await views((await trustedRequest(c.req.raw)).origin));
    } catch (e) {
      return c.json({ error: message(e) }, 400);
    }
  });
  bb.http.route("POST", "/oauth/youtube/client", async (c) => {
    try {
      const { allowed } = await trustedRequest(c.req.raw);
      const data = await c.req.json(),
        patch = importGoogleClient(data, allowed);
      const redirects = allowed
        .map((o) => o + callbackPath("youtube"))
        .filter((u) => data.web.redirect_uris.includes(u));
      await settings.experimental_set({
        ...patch,
        googleRedirects: redirects.join(" "),
      });
      return c.json({ ok: true });
    } catch (e) {
      return c.json(
        {
          error:
            e instanceof SyntaxError
              ? "Нужен файл JSON OAuth-клиента Google"
              : message(e),
        },
        400,
      );
    }
  });
  const appInput = z.discriminatedUnion("mode", [
    z.object({
      mode: z.literal("tiktok"),
      id: z.string().trim().min(1).max(500),
      secret: z.string().trim().min(1).max(1000),
      audited: z.boolean(),
    }),
    z.object({
      mode: z.enum(["instagram", "facebook"]),
      id: z.string().regex(/^\d+$/),
      secret: z.string().trim().min(1).max(1000),
    }),
  ]);
  bb.http.route("POST", "/oauth/client", async (c) => {
    try {
      await trustedRequest(c.req.raw);
      const v = appInput.safeParse(await c.req.json());
      if (!v.success)
        throw Error("Проверьте идентификатор и секрет приложения.");
      const a = v.data;
      if (a.mode === "tiktok")
        await settings.experimental_set({
          tikAppId: a.id,
          tikAppSecret: a.secret,
          tiktokAudited: a.audited,
        });
      else if (a.mode === "facebook")
        await settings.experimental_set({
          igLogin: a.mode,
          fbAppId: a.id,
          fbAppSecret: a.secret,
        });
      else
        await settings.experimental_set({
          igLogin: a.mode,
          igAppId: a.id,
          igAppSecret: a.secret,
        });
      return c.json({ ok: true });
    } catch (e) {
      return c.json(
        {
          error:
            e instanceof SyntaxError ? "Неверный формат настроек" : message(e),
        },
        400,
      );
    }
  });
  for (const n of ["youtube", "instagram", "tiktok"] as const) {
    const cookie = "cha_pub_flow_" + n;
    bb.http.route("POST", "/oauth/" + n + "/start", async (c) => {
      try {
        const { origin } = await trustedRequest(c.req.raw);
        const cfg = await settings.get();
        if (
          n === "youtube" &&
          cfg.googleRedirects &&
          !cfg.googleRedirects.split(" ").includes(origin + callbackPath(n))
        )
          throw Error(
            "Откройте BB по адресу, зарегистрированному в клиенте Google.",
          );
        const start = await oauth.begin(n, origin);
        c.header("Cache-Control", "no-store");
        c.header(
          "Set-Cookie",
          cookie +
            "=" +
            start.browser +
            "; Path=" +
            callbackPath(n) +
            "; HttpOnly; SameSite=Lax; Max-Age=900" +
            (origin.startsWith("https://") ? "; Secure" : ""),
        );
        return c.json({ url: start.url });
      } catch (e) {
        return c.json({ error: message(e) }, 400);
      }
    });
    bb.http.route("GET", "/oauth/" + n + "/callback", async (c) => {
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      const state = c.req.query("state") || "";
      const browser =
        (c.req.header("Cookie") || "")
          .split(/;\s*/)
          .find((x) => x.startsWith(cookie + "="))
          ?.slice(cookie.length + 1) || "";
      let pending;
      try {
        pending = oauth.consume(n, state, browser);
      } catch {
        return c.redirect(connectionPath + "#oauth-expired", 303);
      }
      c.header(
        "Set-Cookie",
        cookie +
          "=; Path=" +
          callbackPath(n) +
          "; HttpOnly; SameSite=Lax; Max-Age=0" +
          (pending.uri.startsWith("https://") ? "; Secure" : ""),
      );
      let note;
      try {
        const code = c.req.query("code");
        if (c.req.query("error") || !code)
          throw Error("Площадка не выдала код доступа. Вход можно повторить.");
        await oauth.finish(n, pending, state, code, async (candidate) => {
          const ctx = await context(
            { format: testFormat[n] } as Delivery,
            life.signal,
            () => {},
            candidate,
          );
          let seen = "";
          ctx.observeAccount = (a) => {
            seen = a;
          };
          try {
            await deliver(ctx, true);
          } catch (e) {
            if (!(n === "tiktok" && e instanceof PublicPostLimit))
              throw Error(message(e) + (seen ? " · аккаунт " + seen : ""));
          }
        });
        note = "Вход завершён. Привязка к аккаунту проверена.";
        await check(testFormat[n]);
      } catch (e) {
        note = "Подключение не завершено. " + message(e);
      }
      db.prepare("INSERT OR REPLACE INTO oauth_notes VALUES(?,?)").run(
        n,
        new Date().toISOString() + " " + note,
      );
      return c.redirect(
        new URL(connectionPath, new URL(pending.uri).origin).href,
        303,
      );
    });
  }
  bb.http.route("POST", "/upload", async (c) => {
    try {
      const p = z
        .strictObject({
          name: z.string().min(1).max(220),
          bytes: z.number().int().positive(),
        })
        .parse(await c.req.json());
      return c.json({ id: await lib.uploadStart(p.name, p.bytes) });
    } catch (e) {
      return c.json({ error: message(e) }, 400);
    }
  });
  bb.http.route("POST", "/chunk", async (c) => {
    try {
      const p = z
        .strictObject({
          id,
          offset: z.number().int().nonnegative(),
          data: z.string().max(1398104),
        })
        .parse(await c.req.json());
      return c.json(await lib.chunk(p.id, p.offset, p.data));
    } catch (e) {
      return c.json({ error: message(e) }, 400);
    }
  });
  bb.http.route("GET", "/preview", (c) => {
    const a = lib.asset(id.parse(c.req.query("id")));
    return mediaResponse(lib.path(a), a, c.req.header("range"));
  });
  for (const method of ["GET", "HEAD"])
    bb.http.route(
      method,
      "/media",
      async (c) => {
        const { signing } = await settings.get(),
          q = c.req.query(),
          expected = signing ? sign(signing, q.id || "", q.expires || "") : "";
        if (
          !expected ||
          !/^\d{13}$/.test(q.expires) ||
          Number(q.expires) < Date.now() ||
          !/^[\da-f]{64}$/.test(q.sig || "") ||
          !timingSafeEqual(Buffer.from(q.sig), Buffer.from(expected))
        )
          return new Response(null, { status: 403 });
        const a = lib.asset(id.parse(q.id));
        return mediaResponse(
          lib.path(a),
          a,
          c.req.header("range"),
          method === "HEAD",
        );
      },
      { auth: "none" },
    );
  bb.http.route("GET", "/package", (c) => {
    const s = queue.read(id.parse(c.req.query("id"))),
      zip = new ZipFile();
    const manifest = {
      ...visible(s),
      target: channels[formats[s.format][0]].url,
      files: [] as Asset[],
    };
    for (const [role, key] of [
      ["media", s.asset],
      ["cover", s.cover],
    ])
      if (key) {
        const a = lib.asset(key);
        zip.addFile(lib.path(a), role + "." + extensions[a.mime], {
          compress: false,
        });
        manifest.files.push(a);
      }
    zip.addBuffer(
      Buffer.from([s.title, s.text].filter(Boolean).join("\n\n")),
      "description.txt",
    );
    zip.addBuffer(
      Buffer.from(JSON.stringify(manifest, null, 2)),
      "manifest.json",
    );
    zip.end();
    return new Response(
      Readable.toWeb(zip.outputStream as Readable) as ReadableStream,
      {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition":
            'attachment; filename="CHA-' + s.format + '.zip"',
        },
      },
    );
  });
  bb.background.service("publisher-queue", {
    async start(signal) {
      if (!(await settings.get()).signing)
        await settings.experimental_set({
          signing: randomBytes(32).toString("hex"),
        });
      const lane = async () => {
        while (!signal.aborted) {
          if (!(await queue.tick(signal)))
            await delay(1000, undefined, { signal }).catch(() => {});
        }
      };
      const maintain = async () => {
        while (!signal.aborted) {
          for (const n of ["youtube", "instagram", "tiktok"] as const) {
            if (signal.aborted) return;
            if (
              (await settings.get())[
                n === "youtube"
                  ? "youtubeGrant"
                  : n === "tiktok"
                    ? "tiktokGrant"
                    : "instagramGrant"
              ]
            ) {
              try {
                await oauth.config(n);
              } catch {
                await check(testFormat[n]);
              }
            }
          }
          await delay(30 * 60000, undefined, { signal }).catch(() => {});
        }
      };
      await Promise.all([lane(), lane(), lane(), maintain()]);
    },
  });
}
