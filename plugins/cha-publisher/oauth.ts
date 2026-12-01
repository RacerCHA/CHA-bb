import { createHash, createHmac, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { callbackPath, type OAuthNetwork } from "./connection-model.ts";
import type { Config } from "./providers.ts";
import { channels } from "./model.ts";

const minute = 60000,
  day = 1440 * minute;
const sha = (v: string) => createHash("sha256").update(v).digest("base64url");
const nonce = () => randomBytes(32).toString("base64url");
const google = "https://oauth2.googleapis.com/token";
const tik = "https://open.tiktokapis.com/v2/oauth/token/";
const fbGraph = "https://graph.facebook.com/v27.0/";
const endpoints = {
  youtube: "https://accounts.google.com/o/oauth2/v2/auth",
  instagram: "https://www.instagram.com/oauth/authorize",
  facebook: "https://www.facebook.com/v27.0/dialog/oauth",
  tiktok: "https://www.tiktok.com/v2/auth/authorize/",
};
const scope = {
  youtube:
    "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload",
  instagram: "instagram_business_basic,instagram_business_content_publish",
  facebook:
    "pages_show_list,pages_read_engagement,instagram_basic,instagram_content_publish",
  tiktok: "video.publish",
};
type Mode = keyof typeof endpoints;
type Grant = {
  id: string;
  secret: string;
  mode: Mode;
  access: string;
  refresh?: string;
  expires: number;
  subject?: string;
  igId?: string;
  binding: string;
};
const modes = (n: OAuthNetwork, cfg: Config): Mode =>
  n === "instagram" && cfg.igLogin === "facebook" ? "facebook" : n;
export function client(n: OAuthNetwork, cfg: Config) {
  const mode = modes(n, cfg);
  const prefix = {
    youtube: "google",
    instagram: "igApp",
    facebook: "fbApp",
    tiktok: "tikApp",
  }[mode];
  return {
    mode,
    id: String(cfg[prefix + "Id"] || ""),
    secret: String(cfg[prefix + "Secret"] || ""),
  };
}
const grantKey = (n: OAuthNetwork) => n + "Grant";
function readGrant(n: OAuthNetwork, cfg: Config): Grant | undefined {
  const value = cfg[grantKey(n)];
  if (typeof value !== "string" || !value) return;
  try {
    const g = JSON.parse(value);
    if (
      typeof g.access === "string" &&
      typeof g.id === "string" &&
      typeof g.binding === "string" &&
      (g.mode === n || (n === "instagram" && g.mode === "facebook"))
    )
      return g;
  } catch {}
  throw Error("Данные авторизации повреждены. Войдите снова через BB.");
}
export function binding(n: OAuthNetwork, cfg: Config) {
  try {
    return readGrant(n, cfg)?.binding;
  } catch {
    return "invalid";
  }
}
export function audited(cfg: Config) {
  if (!cfg.tiktokAudited) return false;
  try {
    const active = readGrant("tiktok", cfg);
    return !active || cfg.tikAppId === active.id;
  } catch {
    return false;
  }
}
export function applied(n: OAuthNetwork, cfg: Config, g: Grant): Config {
  if (n === "youtube")
    return { ...cfg, googleRefresh: "", youtubeToken: g.access };
  if (n === "instagram")
    return { ...cfg, igLogin: g.mode, igId: g.igId, igToken: g.access };
  return {
    ...cfg,
    tiktokToken: g.access,
    tiktokAudited: cfg.tiktokAudited === true && cfg.tikAppId === g.id,
  };
}
export function activeMode(n: OAuthNetwork, cfg: Config) {
  try {
    return readGrant(n, cfg)?.mode || modes(n, cfg);
  } catch {
    return modes(n, cfg);
  }
}
export function importGoogleClient(input: unknown, origins: string[]) {
  const web = (
    input as {
      web?: {
        client_id?: string;
        client_secret?: string;
        redirect_uris?: string[];
      };
    }
  )?.web;
  if (
    !web ||
    typeof web.client_id !== "string" ||
    !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(web.client_id) ||
    typeof web.client_secret !== "string" ||
    !web.client_secret.trim() ||
    web.client_secret.length > 1000
  )
    throw Error(
      "Выберите исходный JSON OAuth-клиента Google типа Web application.",
    );
  if (
    !Array.isArray(web.redirect_uris) ||
    !origins.some((o) =>
      web.redirect_uris!.includes(o + callbackPath("youtube")),
    )
  )
    throw Error(
      "В клиенте Google отсутствует redirect URI этого BB. Добавьте URI и скачайте JSON заново.",
    );
  return { googleId: web.client_id, googleSecret: web.client_secret };
}
interface Pending {
  uri: string;
  client: string;
  mode: Mode;
  browser: string;
  expires: number;
}
type FetchJson = (url: string, init?: RequestInit) => Promise<any>;
const post = (v: Record<string, string>): RequestInit => ({
  method: "POST",
  body: new URLSearchParams(v),
});
const withQuery = (url: string, v: Record<string, string>) =>
  url + "?" + new URLSearchParams(v);
const tokens = (v: any, fallback?: string) => {
  if (typeof v.access_token !== "string" || !v.access_token)
    throw Error("Площадка не выдала access token");
  const lifetime = Number(v.expires_in);
  if (!Number.isFinite(lifetime) || lifetime <= 0)
    throw Error("Площадка не указала срок токена");
  return {
    access: v.access_token,
    expires: Date.now() + lifetime * 1000,
    refresh: v.refresh_token || fallback,
  };
};
async function facebookPage(read: FetchJson, access: string) {
  let after = "";
  for (let page = 0; page < 50; page++) {
    const r = await read(
      withQuery(fbGraph + "me/accounts", {
        fields: "access_token,tasks,instagram_business_account{id,username}",
        limit: "100",
        ...(after ? { after } : {}),
      }),
      { headers: { Authorization: "Bearer " + access } },
    );
    for (const p of r.data || []) {
      const ig = p.instagram_business_account;
      if (
        ig?.username?.toLowerCase() !==
        channels.instagram.handle.slice(1).toLowerCase()
      )
        continue;
      if (
        !p.tasks?.some((x: string) =>
          [
            "CREATE_CONTENT",
            "MANAGE",
            "PROFILE_PLUS_CREATE_CONTENT",
            "PROFILE_PLUS_FULL_CONTROL",
          ].includes(x),
        )
      )
        throw Error(
          "Для связанной страницы Facebook нужно право создавать контент",
        );
      if (!/^\d+$/.test(ig.id) || !p.access_token)
        throw Error("Meta не вернула ID профиля и Page access token");
      return { igId: String(ig.id), access: String(p.access_token) };
    }
    if (!r.paging?.next || !r.paging?.cursors?.after) break;
    after = r.paging.cursors.after;
  }
  throw Error(
    "Среди доступных страниц Facebook отсутствует связанный профиль " +
      channels.instagram.handle,
  );
}
export class OAuth {
  private locks = new Map<OAuthNetwork, Promise<unknown>>();
  private db: Database.Database;
  private get: () => Promise<Config>;
  private set: (values: Record<string, string>) => Promise<unknown>;
  private read: FetchJson;
  constructor(
    db: Database.Database,
    get: () => Promise<Config>,
    set: (values: Record<string, string>) => Promise<unknown>,
    http: typeof fetch = fetch,
  ) {
    this.db = db;
    this.get = get;
    this.set = set;
    db.exec(
      "CREATE TABLE IF NOT EXISTS oauth_pending (state TEXT PRIMARY KEY, network TEXT, browser TEXT, uri TEXT, client TEXT, mode TEXT, expires INTEGER)",
    );
    this.read = async (url, opts) => {
      let r: Response;
      try {
        r = await http(url, {
          ...opts,
          redirect: "error",
          signal: AbortSignal.timeout(25000),
        });
      } catch {
        throw Error("OAuth · нет ответа от " + new URL(url).hostname);
      }
      const v = await r.json().catch(() => ({}));
      if (!r.ok || v.error) {
        const rawCode = typeof v.error === "string" ? v.error : v.error?.code;
        const code = /^[a-zA-Z0-9_]{1,50}$/.test(String(rawCode || ""))
          ? String(rawCode)
          : "HTTP " + r.status;
        throw Error("OAuth " + new URL(url).hostname + " · " + code);
      }
      return v;
    };
  }
  private async exclusive<T>(n: OAuthNetwork, work: () => Promise<T>) {
    const prev = this.locks.get(n);
    const next = (prev || Promise.resolve()).catch(() => {}).then(work);
    this.locks.set(n, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(n) === next) this.locks.delete(n);
    }
  }
  private verifier(cfg: Config, state: string) {
    if (!cfg.signing) throw Error("Ключ сервера BB ещё не готов");
    return createHmac("sha256", String(cfg.signing))
      .update("oauth-pkce/" + state)
      .digest("base64url");
  }
  async begin(n: OAuthNetwork, origin: string) {
    const cfg = await this.get(),
      c = client(n, cfg);
    if (!c.id || !c.secret) throw Error("Сначала настройте OAuth-клиент " + n);
    if (n !== "youtube" && !origin.startsWith("https://"))
      throw Error(
        "Откройте «Подключения» через HTTPS-адрес BB и зарегистрируйте его redirect URI",
      );
    const state = nonce(),
      browser = nonce(),
      uri = origin + callbackPath(n);
    const u = new URL(endpoints[c.mode]);
    u.search = new URLSearchParams({
      [n === "tiktok" ? "client_key" : "client_id"]: c.id,
      scope: scope[c.mode],
      state,
      response_type: "code",
      redirect_uri: uri,
    }).toString();
    if (n === "youtube") {
      u.searchParams.set("access_type", "offline");
      u.searchParams.set("prompt", "consent select_account");
      u.searchParams.set("code_challenge", sha(this.verifier(cfg, state)));
      u.searchParams.set("code_challenge_method", "S256");
    }
    if (n === "instagram" && c.mode === "instagram")
      u.searchParams.set("force_reauth", "true");
    if (c.mode === "facebook" && cfg.fbConfigId) {
      u.searchParams.delete("scope");
      u.searchParams.set("config_id", String(cfg.fbConfigId));
    }
    if (n === "tiktok") u.searchParams.set("disable_auto_auth", "1");
    this.db
      .prepare("DELETE FROM oauth_pending WHERE expires < ?")
      .run(Date.now());
    this.db
      .prepare(
        "INSERT INTO oauth_pending(state,network,browser,uri,client,mode,expires) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        sha(state),
        n,
        sha(browser),
        uri,
        c.id,
        c.mode,
        Date.now() + 15 * minute,
      );
    return { url: u.href, browser };
  }
  consume(n: OAuthNetwork, state: string, browser: string): Pending {
    const row = this.db
      .prepare(
        "DELETE FROM oauth_pending WHERE state=? AND network=? AND browser=? RETURNING *",
      )
      .get(sha(state), n, sha(browser)) as Pending | undefined;
    if (!row || row.expires < Date.now())
      throw Error(
        "Сеанс подключения истёк или открыт в другом браузере. Начните вход со страницы «Подключения».",
      );
    return row;
  }
  async finish(
    n: OAuthNetwork,
    pending: Pending,
    state: string,
    code: string,
    verify: (cfg: Config) => Promise<void>,
  ) {
    return this.exclusive(n, async () => {
      const cfg = await this.get(),
        c = client(n, cfg);
      if (c.mode !== pending.mode || c.id !== pending.client || !c.secret)
        throw Error("Настройки приложения изменились. Начните вход заново.");
      const form = {
        client_secret: c.secret,
        code,
        redirect_uri: pending.uri,
        grant_type: "authorization_code",
      };
      let grant: Grant = { ...c, access: "", expires: 0, binding: nonce() };
      if (n === "youtube" || n === "tiktok") {
        const v =
          n === "youtube"
            ? await this.read(
                google,
                post({
                  ...form,
                  client_id: c.id,
                  code_verifier: this.verifier(cfg, state),
                }),
              )
            : await this.read(tik, post({ ...form, client_key: c.id }));
        Object.assign(grant, tokens(v), { subject: v.open_id });
        if (!grant.refresh)
          throw Error(
            "Площадка не выдала refresh token. Повторите вход с согласием на длительный доступ.",
          );
      } else if (c.mode === "instagram") {
        const formData = new FormData();
        for (const [k, v] of Object.entries({ ...form, client_id: c.id }))
          formData.set(k, v);
        const v = await this.read(
          "https://api.instagram.com/oauth/access_token",
          { method: "POST", body: formData },
        );
        const auth = v.data?.[0] || v;
        const granted = auth.permissions;
        if (
          granted &&
          !String(granted)
            .split(/[,\s]+/)
            .includes("instagram_business_content_publish")
        )
          throw Error(
            "Instagram не выдал право instagram_business_content_publish. Повторите вход и предоставьте разрешение.",
          );
        const short = auth.access_token;
        if (!short) throw Error("Meta не выдала токен Instagram");
        Object.assign(
          grant,
          tokens(
            await this.read(
              withQuery("https://graph.instagram.com/access_token", {
                grant_type: "ig_exchange_token",
                client_secret: c.secret,
                access_token: short,
              }),
            ),
          ),
        );
      } else {
        const short = await this.read(
          withQuery(fbGraph + "oauth/access_token", {
            ...form,
            client_id: c.id,
          }),
        );
        const long = await this.read(
          withQuery(fbGraph + "oauth/access_token", {
            grant_type: "fb_exchange_token",
            client_id: c.id,
            client_secret: c.secret,
            fb_exchange_token: short.access_token,
          }),
        );
        const permissions = await this.read(fbGraph + "me/permissions", {
          headers: { Authorization: "Bearer " + long.access_token },
        });
        const granted = new Set(
          (permissions.data || [])
            .filter((p: { status: string }) => p.status === "granted")
            .map((p: { permission: string }) => p.permission),
        );
        const missing = scope.facebook
          .split(",")
          .filter((p) => !granted.has(p));
        if (missing.length)
          throw Error("Facebook не выдал права: " + missing.join(", "));
        Object.assign(grant, await facebookPage(this.read, long.access_token));
      }
      await verify(applied(n, cfg, grant));
      await this.set({ [grantKey(n)]: JSON.stringify(grant) });
    });
  }
  async config(n: OAuthNetwork) {
    return this.exclusive(n, async () => {
      const cfg = await this.get(),
        g = readGrant(n, cfg);
      if (!g) return cfg;
      const margin = g.mode === "instagram" ? 7 * day : 5 * minute;
      if (!g.expires || g.expires > Date.now() + margin)
        return applied(n, cfg, g);
      let v;
      if (g.mode === "instagram")
        v = await this.read(
          withQuery("https://graph.instagram.com/refresh_access_token", {
            grant_type: "ig_refresh_token",
            access_token: g.access,
          }),
        );
      else {
        if (!g.refresh) throw Error("Для продолжения работы войдите снова");
        const params = {
          grant_type: "refresh_token",
          refresh_token: g.refresh,
          client_secret: g.secret,
        };
        v =
          g.mode === "tiktok"
            ? await this.read(tik, post({ ...params, client_key: g.id }))
            : await this.read(google, post({ ...params, client_id: g.id }));
        if (g.subject && v.open_id && g.subject !== v.open_id)
          throw Error("TikTok вернул другой аккаунт при обновлении токена");
      }
      Object.assign(g, tokens(v, g.refresh));
      await this.set({ [grantKey(n)]: JSON.stringify(g) });
      return applied(n, cfg, g);
    });
  }
}
