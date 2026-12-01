import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "puppeteer-core";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  networks,
  type MonthReport,
  type Platform,
  type SocialRow,
} from "./platforms";
import { readTwitchExport } from "./twitch-export";
import { countLabel } from "./audience";

const metricNames: Record<Platform, string[]> = {
  telegram: [
    "Просмотры за 30 дней",
    "Просмотры публикаций за месяц",
    "Views in the last 30 days",
  ],
  twitch: [
    "Live Views",
    "Просмотры прямых трансляций",
    "Просмотры в прямом эфире",
  ],
  boosty: [
    "Просмотры блога",
    "Просмотры страницы блога",
    "Blog views",
    "Просмотры",
    "Views",
  ],
  youtube: ["Views", "Просмотры"],
  instagram: ["Views", "Просмотры"],
  tiktok: [
    "Post views",
    "Просмотры публикаций",
    "Video views",
    "Просмотры видео",
  ],
};
const monthNames = [
  "январ",
  "феврал",
  "март",
  "апрел",
  "ма[йя]",
  "июн",
  "июл",
  "август",
  "сентябр",
  "октябр",
  "ноябр",
  "декабр",
];
export function reportPeriod(lines: string[], now: Date): string | null {
  const day = 86400000;
  // Resolve relative labels only on the account overview. Store actual dates so
  // a cached report still describes the same dates after a failed refresh.
  const end = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - 1),
  );
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const range = (a: Date, b: Date) => iso(a) + " — " + iso(b);
  if (
    lines.some((v) =>
      /^(?:(?:last|past) 30 days|просмотры за 30 дней|(?:за )?(?:последние )?30 дней)$/i.test(
        v,
      ),
    )
  )
    return "Последние 30 дней · " + now.toLocaleDateString("ru-RU");
  const monthName = (d: Date, lang: string) =>
    d
      .toLocaleDateString(lang, { month: "long", timeZone: "UTC" })
      .toLowerCase();
  const previousMonthEnd = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), 0),
  );
  const previousMonthStart = new Date(
    Date.UTC(
      previousMonthEnd.getUTCFullYear(),
      previousMonthEnd.getUTCMonth(),
      1,
    ),
  );
  const lastMonth = range(previousMonthStart, previousMonthEnd);
  const monthLabels = [
    "last month",
    "previous month",
    "прошлый месяц",
    "предыдущий месяц",
    ...["ru-RU", "en-US"].map(
      (lang) =>
        monthName(previousMonthStart, lang) +
        " " +
        previousMonthStart.getUTCFullYear(),
    ),
  ];
  if (lines.some((v) => monthLabels.includes(v.toLowerCase())))
    return lastMonth;
  const parse = (val: string, year: number) => {
    const s = val
      .trim()
      .replace(/(\p{L})\./gu, "$1")
      .replace(/\s*г\.?$/, "");
    const isoDate = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
    if (isoDate) return Date.UTC(+isoDate[1], +isoDate[2] - 1, +isoDate[3]);
    const numeric = /^(\d{1,2})([./])(\d{1,2})\2(\d{4})$/.exec(s);
    if (numeric)
      return numeric[2] === "."
        ? Date.UTC(+numeric[4], +numeric[3] - 1, +numeric[1])
        : Date.UTC(+numeric[4], +numeric[1] - 1, +numeric[3]);
    const ru = /^(\d{1,2})\s+([а-яё]+)(?:,?\s+(\d{4}))?$/i.exec(s);
    if (ru) {
      const m = monthNames.findIndex((n) =>
        new RegExp("^" + (n === "ма[йя]" ? n : n.slice(0, 3)), "i").test(ru[2]),
      );
      if (m >= 0) return Date.UTC(ru[3] ? +ru[3] : year, m, +ru[1]);
    }
    if (!/[A-Za-z]{3}/.test(s)) return NaN;
    return Date.parse((/\d{4}/.test(s) ? s : s + ", " + year) + " UTC");
  };
  for (const text of lines) {
    const parts = text.split(/\s*[–—]\s*|\s+-\s+/);
    if (parts.length !== 2 || text.length > 62) continue;
    const year = Number(
      text.match(/\b(20\d{2})\b/)?.[1] ?? end.getUTCFullYear(),
    );
    if (/^\d{1,2}$/.test(parts[0]))
      parts[0] += " " + (parts[1].match(/[а-яё]+/i)?.[0] ?? "");
    if (/^\d{1,2}(?:,? \d{4})?$/.test(parts[1]))
      parts[1] = (parts[0].match(/[a-z]{3,}/i)?.[0] ?? "") + " " + parts[1];
    let a = parse(parts[0], year),
      b = parse(parts[1], year);
    if (!Number.isFinite(a + b)) continue;
    if (a > b && !/\d{4}/.test(parts[0])) {
      const first = new Date(a);
      first.setUTCFullYear(new Date(b).getUTCFullYear() - 1);
      a = first.valueOf();
    }
    const first = new Date(a),
      last = new Date(b);
    const span = Math.round((b - a) / day) + 1;
    const calendar =
      first.getUTCDate() === 1 &&
      new Date(b + day).getUTCDate() === 1 &&
      span >= 28 &&
      span <= 31;
    if (
      (span === 30 || calendar) &&
      b <= end.valueOf() + day &&
      b >= end.valueOf() - (calendar ? 32 : 6) * day
    )
      return range(first, last);
  }
  return null;
}
export function allowedStudio(p: Platform, raw: string) {
  try {
    const url = new URL(raw),
      base = new URL(networks[p].studio);
    if (
      url.protocol !== "https:" ||
      url.hostname !== base.hostname ||
      url.username ||
      url.password
    )
      return false;
    if (p === "boosty" || p === "telegram") {
      const suffixes = p === "boosty" ? ["", "/visits", "/activity"] : ["", "/views"];
      return suffixes.some(suffix => url.pathname.replace(/\/$/, "") === base.pathname + suffix);
    }
    if (p === "youtube") return url.pathname.startsWith(base.pathname);
    return url.pathname.replace(/\/$/, "") === base.pathname.replace(/\/$/, "");
  } catch {
    return false;
  }
}
// Keep only period parameters observed on a verified studio overview. Advance
// absolute reporting windows on the next visit instead of re-reading a fixed month.
export function recurringStudioUrl(
  platform: Platform,
  raw: string,
  now = new Date(),
): string {
  if (!allowedStudio(platform, raw)) return networks[platform].studio;
  const url = new URL(raw),
    query = new URLSearchParams(url.search);
  url.search = "";
  url.hash = "";
  const end = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - 1),
    start = end - 29 * 86400000;
  const format = (original: string, ms: number) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(original))
      return new Date(ms).toISOString().slice(0, 10);
    if (/^20\d{6}$/.test(original))
      return new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");
    if (/^1\d{9}$/.test(original)) return String(ms / 1000);
    if (/^1\d{12}$/.test(original)) return String(ms);
    return null;
  };
  for (const [a, b] of [
    ["startDate", "endDate"],
    ["start_date", "end_date"],
    ["start", "end"],
    ["from", "to"],
  ]) {
    const first = query.get(a),
      last = query.get(b);
    if (first && last) {
      const x = format(first, start),
        y = format(last, end);
      if (x && y) {
        url.searchParams.set(a, x);
        url.searchParams.set(b, y);
      }
    }
  }
  for (const name of ["range", "dateRange", "period"]) {
    const v = query.get(name);
    if (v && /^(?:last[_-]?(?:30[_-]?days|month)|30d)$/i.test(v))
      url.searchParams.set(name, v);
  }
  if (platform === "youtube")
    url.pathname = url.pathname.replace(
      /period-(\d{8}|\d{13}),(\d{8}|\d{13})$/,
      (match, a, b) => {
        const x = format(a, start),
          y = format(b, end);
        return x && y ? "period-" + x + "," + y : match;
      },
    );
  return url.href;
}
export type StudioRead = {
  status: SocialRow["status"];
  report?: MonthReport;
  followers?: string;
  url?: string;
};
export async function readOverview(
  page: Page,
  p: Platform,
): Promise<StudioRead> {
  if (!allowedStudio(p, page.url())) return { status: "reconnect" };
  const data = await page.evaluate((labels) => {
    const clean = (t: string) => (t || "").trim().replace(/\s+/g, " ");
    const visible = (el: HTMLElement) =>
      Boolean(
        el.getClientRects().length &&
        getComputedStyle(el).visibility !== "hidden" &&
        !el.closest(
          '[hidden],[aria-hidden="true"],[role="listbox"],[role="menu"]',
        ),
      );
    const elements = Array.from(
      document.querySelectorAll<HTMLElement>("body *"),
    ).filter((e) => e.children.length === 0 && visible(e));
    const lines = elements.map((e) => clean(e.innerText)).filter(Boolean);
    function lookup(names: string[]) {
      const values = new Set<string>();
      for (const e of elements.filter((e) =>
        names.some((n) => clean(e.innerText).toLowerCase() === n.toLowerCase()),
      )) {
        let parent = e.parentElement;
        for (
          let depth = 0;
          parent && depth < 4;
          depth++, parent = parent.parentElement
        ) {
          if (
            parent.matches("body,table,tr,main,section") ||
            parent.innerText.length > 165
          )
            break;
          const numbers = Array.from(parent.querySelectorAll<HTMLElement>("*"))
            .filter((child) => child.children.length === 0 && visible(child))
            .map((child) => clean(child.innerText))
            .filter((t) =>
              /^(?:\d[\d .,\u202f\u00a0]*)(?:[KMB]|\s*(?:тыс\.?|млн))?$/i.test(
                t,
              ),
            );
          if (numbers.length === 1) {
            values.add(numbers[0]);
            break;
          }
          if (numbers.length > 1) break;
        }
      }
      return values.size === 1 ? [...values][0] : null;
    }
    return {
      lines: lines.filter(
        (t) => t.length < 70 && (/\d/.test(t) || /month|месяц/i.test(t)),
      ),
      views: lookup(labels),
      followers: lookup([
        "Followers",
        "Подписчики",
        "Total followers",
        "Всего подписчиков",
      ]),
      identity: document.body.innerText.toLowerCase().slice(0, 25000),
      links: Array.from(
        document.querySelectorAll("a[href]"),
        (a) => (a as HTMLAnchorElement).pathname,
      ),
    };
  }, metricNames[p]);
  const account = networks[p].handle.replace(/^@/, "").toLowerCase();
  if (
    (p === "instagram" || p === "tiktok") &&
    !data.links.some(
      (s) => s.toLowerCase().replace(/^\/@?|\/$/g, "") === account,
    ) &&
    !data.identity.split(/[^a-z0-9_]+/).includes(account)
  )
    return { status: "reconnect" };
  const checked = Date.now();
  const period = reportPeriod(data.lines, new Date(checked));
  const followers = countLabel(data.followers) ?? undefined;
  if (!period) return { status: "period", followers };
  if (!data.views) return { status: "metric", followers };
  return {
    status: "ready",
    followers,
    report: { views: data.views, period, checked },
    url: page.url(),
  };
}

async function selectMonthlyPeriod(page: Page) {
  const opened = await page.evaluate(() => {
    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button,[role="combobox"],[aria-haspopup="listbox"],ytcp-dropdown-trigger',
      ),
    );
    const current = controls.find(
      (el) =>
        el.getClientRects().length &&
        /^(?:last (?:7|28|90) days|(?:последние |за последние )?(?:7|28|90) дней)$/i.test(
          el.innerText.trim(),
        ),
    );
    if (current) current.click();
    return !!current;
  });
  if (!opened) return;
  try {
    await page.waitForSelector(
      '[role="option"],[role="menuitemradio"],tp-yt-paper-item',
      { visible: true, timeout: 1800 },
    );
    const previous = new Date();
    previous.setDate(0);
    const clicked = await page.evaluate(
      (months) => {
        const options = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[role="option"],[role="menuitemradio"],tp-yt-paper-item',
          ),
        ).filter((n) => n.getClientRects().length);
        const names = [
          "last 30 days",
          "последние 30 дней",
          "30 дней",
          "last month",
          "прошлый месяц",
          "предыдущий месяц",
          ...months,
        ];
        for (const name of names) {
          const option = options.find(
            (o) => o.innerText.trim().toLowerCase() === name,
          );
          if (option) {
            option.click();
            return true;
          }
        }
        return false;
      },
      ["ru-RU", "en-US"].map((l) =>
        previous.toLocaleDateString(l, { month: "long" }).toLowerCase(),
      ),
    );
    if (!clicked) await page.keyboard.press("Escape");
  } catch {
    await page.keyboard.press("Escape").catch(() => {});
  }
}
export function studioSessions(bb: BbPluginApi) {
  const open = new Map<Platform, Browser>();
  const launching = new Map<Platform, Promise<Browser>>();
  let disposed = false;
  async function launch(p: Platform, interactive: boolean) {
    const installed = (await bb.sdk.plugins.list()).plugins.find(
      (i) => i.id === bb.pluginId,
    );
    if (!installed) throw Error("Не найдена установка рабочего стола");
    const driver = createRequire(join(installed.rootDir, "package.json"))(
      "puppeteer-core",
    ) as typeof import("puppeteer-core");
    const dir = join(
      homedir(),
      "Library",
      "Application Support",
      "CHA Home",
      "Analytics",
      p,
    );
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const browser = await driver.launch({
      channel: "chrome",
      userDataDir: dir,
      headless: !interactive,
      pipe: true,
      defaultViewport: null,
      args: [
        "--lang=ru-RU",
        "--disable-background-networking",
        "--no-first-run",
      ],
    });
    if (disposed) {
      await browser.close();
      throw Error("Плагин перезагружен");
    }
    open.set(p, browser);
    browser.on("disconnected", () => {
      if (open.get(p) === browser) open.delete(p);
    });
    return browser;
  }
  const starting = (p: Platform, interactive: boolean) => {
    const existing = open.get(p);
    if (existing) return Promise.resolve(existing);
    const pending = launching.get(p);
    if (pending) return pending;
    const call = launch(p, interactive).finally(() => launching.delete(p));
    launching.set(p, call);
    return call;
  };
  const foreground = new Set<Platform>();
  async function connect(p: Platform) {
    if (launching.has(p)) throw Error("Окно статистики уже открывается");
    const existing = open.get(p);
    if (existing && !foreground.has(p))
      throw Error("Идёт обновление. Повтори через несколько секунд.");
    foreground.add(p);
    try {
      const browser = await starting(p, true);
      const pages = await browser.pages();
      const page =
        pages.find((pg) => allowedStudio(p, pg.url())) ??
        pages[0] ??
        (await browser.newPage());
      if (page.url() === "about:blank")
        void page
          .goto(networks[p].studio, {
            waitUntil: "domcontentloaded",
            timeout: 20000,
          })
          .catch(() => {});
      await page.bringToFront();
    } catch (e) {
      foreground.delete(p);
      throw e;
    }
  }
  async function read(
    p: Platform,
    url: string,
    setup: boolean,
  ): Promise<StudioRead> {
    const hasWindow = open.has(p) && foreground.has(p);
    const interactive = hasWindow && setup;
    if (!hasWindow) foreground.delete(p);
    const browser = await starting(p, hasWindow);
    let backgroundTab: Page | undefined;
    try {
      const pages = await browser.pages();
      const page =
        hasWindow && !setup
          ? (backgroundTab = await browser.newPage())
          : (pages.find((pg) => allowedStudio(p, pg.url())) ??
            pages[0] ??
            (await browser.newPage()));
      if (!interactive)
        await page.goto(recurringStudioUrl(p, url), {
          waitUntil: "domcontentloaded",
          timeout: 20000,
        });
      if (!allowedStudio(p, page.url())) return { status: "reconnect" };
      // Only the studio's visible period control is changed, never a report or post.
      if (!interactive)
        await page.evaluate(() => {
          for (const select of Array.from(
            document.querySelectorAll("select"),
          )) {
            if (!select.getClientRects().length) continue;
            const option = Array.from(select.options).find((o) =>
              /^(last 30 days|последние 30 дней|30 дней)$/i.test(o.text.trim()),
            );
            if (option && select.value !== option.value) {
              select.value = option.value;
              select.dispatchEvent(new Event("change", { bubbles: true }));
              break;
            }
          }
        });
      let result = await readOverview(page, p);
      for (let i = 0; i < 3 && result.status !== "ready"; i++) {
        if (!interactive && i === 1 && result.status === "period")
          await selectMonthlyPeriod(page);
        await new Promise((r) => setTimeout(r, 900));
        result = await readOverview(page, p);
      }
      if (
        !interactive &&
        p === "twitch" &&
        result.status !== "ready" &&
        allowedStudio(p, page.url())
      ) {
        const report = await readTwitchExport(page);
        if (report) return { status: "ready", report, url: page.url() };
      }
      return result;
    } finally {
      if (backgroundTab) await backgroundTab.close().catch(() => {});
      if (!hasWindow) await browser.close();
    }
  }
  bb.onDispose(async () => {
    disposed = true;
    await Promise.allSettled([...open.values()].map((b) => b.close()));
  });
  return {
    connect,
    read,
    interactive: (p: Platform) => Boolean(open.has(p) && foreground.has(p)),
  };
}
