import type { Page, ElementHandle } from "puppeteer-core";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { channels } from "./model.ts";
import type { Config, HandlerContext, Outcome } from "./providers.ts";

const profile = channels.instagram.handle.slice(1),
  base = "https://www.instagram.com";
const exec = promisify(execFile);
const expectedOrigin = (page: Page) => {
  if (new URL(page.url()).origin !== base)
    throw Error(
      "Instagram открыл другую страницу. Проверьте вход в профиле BB.",
    );
};

export function browserIssue(stage: string, error: unknown) {
  const e = error as {
    name?: string;
    message?: string;
    cause?: { name?: string; message?: string };
  };
  const detail = [e?.name, e?.message, e?.cause?.name, e?.cause?.message]
    .filter(Boolean)
    .join(" · ")
    .replace(/(?:ws|wss|https?):\/\/[^\s)]+/gi, "[адрес]")
    .slice(0, 300);
  return Error("Instagram · " + stage + " · " + detail);
}

// Only inspect the rendered controls in the owned desktop tab.
function findControl(scope: string, selector: string, labels: string[]) {
  const roots = Array.from(document.querySelectorAll(scope)).filter(
    (el) => el.getBoundingClientRect().width > 0,
  );
  const root = roots.at(-1);
  if (!root || location.origin !== "https://www.instagram.com") return null;
  const matches = Array.from(
    root.querySelectorAll<HTMLElement>(selector),
  ).filter((el) => {
    if (
      !el.getBoundingClientRect().width ||
      el.getAttribute("aria-disabled") === "true" ||
      el.hasAttribute("disabled")
    )
      return false;
    const names = [
      el.getAttribute("aria-label"),
      el.innerText,
      el.querySelector("svg[aria-label]")?.getAttribute("aria-label"),
      el.querySelector("img[alt]")?.getAttribute("alt"),
    ];
    return (
      !labels.length ||
      names.some((value) =>
        labels.includes((value || "").trim().replace(/\s+/g, " ")),
      )
    );
  });
  const leaves = matches.filter(
    (el) => !matches.some((other) => el !== other && el.contains(other)),
  );
  return leaves.length === 1 ? leaves[0] : null;
}
const buttons = "button,[role=button]",
  links = "a,[role=link]",
  dialog = "[role=dialog]";
async function control(
  page: Page,
  scope: string,
  selector: string,
  labels: string[],
  stage: string,
  timeout = 12000,
) {
  expectedOrigin(page);
  try {
    const handle = await page.waitForFunction(
      findControl,
      { timeout, polling: 200 },
      scope,
      selector,
      labels,
    );
    return handle.asElement() as ElementHandle<HTMLElement>;
  } catch (e) {
    throw browserIssue(stage, e);
  }
}
async function click(
  page: Page,
  scope: string,
  selector: string,
  labels: string[],
  stage: string,
) {
  const el = await control(page, scope, selector, labels, stage);
  await el.click();
  await el.dispose();
}
async function ownProfile(page: Page) {
  await control(
    page,
    "body",
    'a[href="/accounts/edit/"]',
    ["Редактировать профиль", "Edit profile"],
    "профиль не принадлежит вошедшему пользователю",
  );
  const names = ["Фото профиля " + profile, profile + "'s profile picture"];
  await control(
    page,
    "body",
    'a[href="/' + profile + '/"]',
    names,
    "не подтверждён профиль @" + profile,
  );
  if (new URL(page.url()).pathname.replace(/\/$/, "") !== "/" + profile)
    throw Error("Instagram открыл другой профиль");
}
export async function prepareEditor(
  page: Page,
  file: string,
  caption: string,
  cover?: string,
) {
  await click(
    page,
    "body",
    links,
    ["Новая публикация", "Create", "New post", "Создать"],
    "кнопка создания недоступна",
  );
  await click(
    page,
    "body",
    links,
    ["Публикация", "Post"],
    "пункт публикации недоступен",
  );
  await control(
    page,
    dialog,
    buttons,
    ["Выбрать на компьютере", "Select from computer"],
    "ожидался официальный выбор файла",
  );
  const files = await page.$$(
    dialog + ' input[type=file][accept*="video/mp4"]',
  );
  if (files.length !== 1) throw Error("Instagram · неоднозначное поле видео");
  await (files[0] as ElementHandle<HTMLInputElement>).uploadFile(file);
  // The first video can show a one-time explanation about Reels.
  await page
    .waitForFunction(
      () =>
        Array.from(
          document.querySelectorAll(
            "[role=dialog] h1,[role=dialog] h2,[role=dialog] [role=heading]",
          ),
        ).some((h) =>
          /Обрезать|Crop|видео.*Reels|videos.*reels/i.test(h.textContent || ""),
        ),
      { timeout: 45000, polling: 200 },
    )
    .catch((e) => {
      throw browserIssue("импорт видео и переход к обрезке", e);
    });
  const notice = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        "[role=dialog] h2,[role=dialog] [role=heading]",
      ),
    ).some((h) => /видео.*Reels|videos?.*reels/i.test(h.textContent || "")),
  );
  if (notice)
    await click(
      page,
      dialog,
      buttons,
      ["OK", "ОК"],
      "не удалось закрыть подсказку Reels",
    );
  await click(
    page,
    dialog,
    buttons,
    ["Выбрать размер и обрезать", "Select crop", "Select aspect ratio"],
    "нет настройки пропорций",
  );
  await click(
    page,
    dialog,
    buttons,
    ["Оригинал", "Original"],
    "редактор не предложил пропорции оригинала",
  );
  await click(
    page,
    dialog,
    buttons,
    ["Далее", "Next"],
    "нет перехода к редактированию",
  );
  await control(
    page,
    dialog,
    "h1,[role=heading]",
    ["Редактировать", "Edit"],
    "нет экрана редактирования",
  );
  if (cover) {
    const inputs = await page.$$(
      dialog + ' input[type=file][accept*="image/"]:not([accept*="video/"])',
    );
    if (inputs.length !== 1)
      throw Error("Instagram · не найден выбор фото обложки");
    await (inputs[0] as ElementHandle<HTMLInputElement>).uploadFile(cover);
  }
  await click(
    page,
    dialog,
    buttons,
    ["Далее", "Next"],
    "нет перехода к подписи",
  );
  await control(
    page,
    dialog,
    "h1,[role=heading]",
    ["Новое видео Reels", "New reel"],
    "открыт неизвестный формат публикации",
  );
  const box = await control(
    page,
    dialog,
    "[contenteditable=true][role=textbox]",
    ["Добавить подпись…", "Write a caption…", "Write a caption..."],
    "нет поля подписи",
  );
  if (caption) {
    await box.click();
    await page.keyboard.sendCharacter(caption);
  }
  const actual = await box.evaluate((e) =>
    e.innerText.replace(/\r\n/g, "\n").trim(),
  );
  if (actual !== caption.trim())
    throw Error("Instagram · подпись отличается от задания");
  return finalControl(page, caption);
}
// Instagram renders this accordion as a heading button followed by its destination list.
async function verifyDestinations(page: Page) {
  const header = await control(
    page,
    dialog,
    buttons,
    ["Где поделиться:", "Где поделиться", "Where to share:", "Where to share"],
    "не найден список дополнительных площадок",
  );
  const expanded = () =>
    header.evaluate((el) => {
      const attr = el.getAttribute("aria-expanded"),
        icon =
          el.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "";
      if (attr === "true" || /стрелка вверх|chevron up|up chevron/i.test(icon))
        return true;
      if (
        attr === "false" ||
        /стрелка вниз|chevron down|down chevron/i.test(icon)
      )
        return false;
      return null;
    });
  if ((await expanded()) === false) await header.click();
  if ((await expanded()) !== true)
    throw Error(
      "Instagram · невозможно проверить, куда будет отправлен Reels.",
    );
  const safe = await header.evaluate((el) => {
    const list = el.nextElementSibling as HTMLElement | null;
    if (
      !list ||
      list.tagName !== "DIV" ||
      list.querySelector("[contenteditable=true]")
    )
      return false;
    const items = Array.from(
      list.querySelectorAll<HTMLElement>(
        "input[type=checkbox],input[type=radio],[role=switch],[role=checkbox],[role=radio],[role=option],[aria-pressed],[aria-selected]",
      ),
    ).filter((x) => x.getBoundingClientRect().width > 0);
    if (!items.length)
      return (
        list.innerText.trim() === "" &&
        !list.querySelector("button,[role=button],a[href]")
      );
    const otherControls = Array.from(
      list.querySelectorAll<HTMLElement>(
        'a[href],button,input,select,[role=button],[aria-current],[tabindex="0"]',
      ),
    ).filter(
      (x) =>
        x.getBoundingClientRect().width > 0 &&
        !items.some((i) => i === x || x.contains(i) || i.contains(x)),
    );
    if (otherControls.length) return false;
    const states = items.map((x) =>
      x.matches("input")
        ? String((x as HTMLInputElement).checked)
        : (x.getAttribute("aria-checked") ??
          x.getAttribute("aria-pressed") ??
          x.getAttribute("aria-selected")),
    );
    return states.every((state) => state === "false");
  });
  if (!safe)
    throw Error(
      "Instagram · в «Где поделиться» включён дополнительный канал или редактор не показывает его состояние. Отправка остановлена.",
    );
}
async function finalControl(page: Page, caption: string) {
  expectedOrigin(page);
  await verifyDestinations(page);
  const share = await control(
    page,
    dialog,
    buttons,
    ["Поделиться", "Share"],
    "нет кнопки отправки сейчас",
  );
  const state = await page.evaluate((who) => {
    const d = Array.from(
      document.querySelectorAll<HTMLElement>("[role=dialog]"),
    )
      .filter((e) => e.getBoundingClientRect().width > 0)
      .at(-1);
    if (!d) return null;
    const lines = d.innerText.split(/\n/).map((s) => s.trim());
    const account =
      Array.from(d.querySelectorAll("img[alt]")).some((img) =>
        [who + "'s profile picture", "Фото профиля " + who].includes(
          img.getAttribute("alt") || "",
        ),
      ) && lines.includes(who);
    const timing = Array.from(d.querySelectorAll("[role=switch]")).filter(
      (el) =>
        /^(Запланируйте публикацию контента|Schedule this (post|reel)|Schedule content)$/i.test(
          el.parentElement?.parentElement?.parentElement?.innerText.trim() ||
            "",
        ),
    );
    return {
      account,
      immediate:
        timing.length === 1 &&
        timing[0].getAttribute("aria-checked") === "false",
      caption: d
        .querySelector<HTMLElement>("[role=textbox][contenteditable=true]")
        ?.innerText.trim(),
    };
  }, profile);
  if (!state?.account)
    throw Error("В финальном редакторе не подтверждён @" + profile);
  if (!state.immediate)
    throw Error(
      "Проверьте расписание и дополнительные площадки в редакторе Instagram",
    );
  if (state.caption !== caption.trim())
    throw Error("Подпись в редакторе изменилась");
  return share;
}

export async function shareOnce(
  page: Page,
  caption: string,
  arm: () => void,
  signal: AbortSignal,
): Promise<Outcome> {
  const button = await finalControl(page, caption);
  signal.throwIfAborted();
  arm(); // Durable boundary before the only irreversible gesture.
  await button.click();
  try {
    const confirmed = await page.waitForFunction(
      () => {
        if (location.origin !== "https://www.instagram.com") return false;
        const modal = Array.from(document.querySelectorAll("[role=dialog]"))
          .filter((el) => el.getBoundingClientRect().width > 0).at(-1);
        if (!modal) return false;
        const receipt = Array.from(modal.querySelectorAll("h1,h2,[role=heading]")).some((el) =>
          el.getBoundingClientRect().width > 0 &&
          /^(Ваше видео Reels опубликовано[.!]?|Видео Reels опубликовано[.!]?|Your reel has been shared[.!]?|Reel shared[.!]?|Публикация опубликована[.!]?)$/i.test(
            (el.textContent || "").trim(),
          ),
        );
        if (!receipt) return false;
        const links = Array.from(modal.querySelectorAll<HTMLAnchorElement>("a[href]"))
          .filter((a) => a.getBoundingClientRect().width > 0 &&
            a.origin === location.origin && /^\/(?:p|reel)\/[\w-]+\/?$/.test(a.pathname))
          .map((a) => a.origin + a.pathname);
        const unique = [...new Set(links)];
        return { url: unique.length === 1 ? unique[0] : null };
      },
      { timeout: 60000, polling: 250 },
    );
    const receipt = await confirmed.jsonValue();
    await confirmed.dispose();
    return receipt && receipt.url
      ? { status: "published", url: receipt.url }
      : {
          status: "unverified",
          error:
            "Instagram подтвердил отправку. Однозначная ссылка на Reels отсутствует. Проверьте профиль.",
        };
  } catch {
    return {
      status: "uncertain",
      error:
        "Кнопка отправки нажата. Подтверждение Instagram не получено. Проверьте профиль перед любыми дальнейшими действиями.",
    };
  }
}
export class InstagramWeb {
  private previous: Promise<void> = Promise.resolve();
  constructor(privateApi: BbPluginApi, getConfig: () => Promise<Config>) {
    this.bb = privateApi;
    this.settings = getConfig;
  }
  private bb: BbPluginApi;
  private settings: () => Promise<Config>;
  private async withPage<T>(
    signal: AbortSignal,
    task: (page: Page) => Promise<T>,
    cleanupWarning: (detail: string) => void,
  ): Promise<T> {
    const before = this.previous;
    let release!: () => void;
    this.previous = new Promise<void>((resolve) => {
      release = resolve;
    });
    await before;

    const api = this.bb.sdk.experimental_desktopBrowsers;
    try {
      const cfg = await this.settings(),
        threadId = String(cfg.webThread || ""),
        instanceId = String(cfg.webDesktop || "");
      if (!threadId || !instanceId)
        throw Error(
          "Укажите окно BB и чат для вкладок в настройках «Публикации»",
        );
      const hostId = (
        await readFile(
          join(this.bb.server.experimental_dataDir, "host-id"),
          "utf8",
        )
      ).trim();
      const { instances } = await api.listInstances({ hostId });
      const instance = instances.find((i) => i.instanceId === instanceId);
      if (!instance)
        throw Error(
          "Выбранное окно BB на Mac закрыто или изменилось. Откройте его или выберите окно заново.",
        );
      const scope = {
        hostId,
        instanceId,
        generation: instance.generation,
        threadId,
      };
      signal.throwIfAborted();
      const editorUrl = base + "/" + profile + "/#bb-publisher-" + randomUUID();
      const { tab } = await api.createTab({
        ...scope,
        url: editorUrl,
        presentation: "reveal",
      });
      try {
        const lease = await api.acquireControl({
          ...scope,
          tabIds: [tab.tabId],
          controllerLabel: "Публикации · Instagram Reels",
          ttlMs: 300000,
        });
        const owned = { ...scope, leaseId: lease.leaseId };
        try {
          const connection = await api.openConnection(owned);
          const source = await this.bb.sdk.plugins.getSource({
            pluginId: this.bb.pluginId,
          });
          if (!source.resolved?.startsWith("path:"))
            throw Error(
              "Редактор требует локальной установки плагина с зависимостями npm",
            );
          // Puppeteer serializes functions into the renderer. Load its upstream build without BB's minification.
          const { connect } = createRequire(
            join(source.resolved.slice(5), "package.json"),
          )("puppeteer-core") as typeof import("puppeteer-core");
          let browser;
          try {
            browser = await connect({
              browserWSEndpoint: connection.wsEndpoint,
              defaultViewport: null,
              protocolTimeout: 75000,
            });
          } catch {
            throw Error("Не удалось подключиться к выделенной вкладке BB");
          }
          const abort = () => {
            void browser.disconnect().catch(() => {});
          };
          signal.addEventListener("abort", abort, { once: true });
          try {
            signal.throwIfAborted();
            let target;
            try {
              target = await browser.waitForTarget(
                (t) => t.type() === "page" && t.url() === editorUrl,
                { timeout: 20000 },
              );
            } catch {
              throw Error(
                "BB не предоставил вкладку редактора Instagram. Проверьте вход и окно браузера.",
              );
            }
            const page = await target.page();
            if (!page) throw Error("BB не предоставил страницу редактора");
            await page
              .waitForFunction(
                () => location.hostname === "www.instagram.com",
                { timeout: 20000, polling: 200 },
              )
              .catch((e) => {
                throw browserIssue("загрузка профиля", e);
              });
            await ownProfile(page);
            return await task(page);
          } finally {
            signal.removeEventListener("abort", abort);
            await browser.disconnect().catch(() => {});
          }
        } finally {
          await api.releaseControl(owned).catch(() => {});
        }
      } finally {
        await api
          .closeTab({ ...scope, tabId: tab.tabId })
          .catch(() =>
            cleanupWarning(
              "BB не подтвердил закрытие тестовой или рабочей вкладки Instagram.",
            ),
          );
      }
    } finally {
      release();
    }
  }
  async probe(signal: AbortSignal) {
    let warning = "";
    const result = await this.withPage(
      signal,
      async (page) => {
        const dir = await mkdtemp(join(tmpdir(), "cha-web-probe-"));
        try {
          const file = join(dir, "BB-neutral.mp4"),
            bin =
              ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(
                existsSync,
              ) || "ffmpeg";
          await exec(
            bin,
            [
              "-v",
              "error",
              "-nostdin",
              "-f",
              "lavfi",
              "-i",
              "testsrc2=size=360x640:rate=24",
              "-f",
              "lavfi",
              "-i",
              "anullsrc=r=44100:cl=stereo",
              "-c:a",
              "aac",
              "-t",
              "3",
              "-c:v",
              "libx264",
              "-pix_fmt",
              "yuv420p",
              "-movflags",
              "+faststart",
              file,
            ],
            { signal, timeout: 25000 },
          );
          const cover = join(dir, "BB-neutral-cover.jpg");
          await exec(
            bin,
            [
              "-v",
              "error",
              "-nostdin",
              "-ss",
              "1",
              "-i",
              file,
              "-frames:v",
              "1",
              cover,
            ],
            { signal, timeout: 20000 },
          );
          await prepareEditor(
            page,
            file,
            "Проверка BB · Instagram, Facebook и Threads в тексте подписи",
            cover,
          );
          return {
            account: "@" + profile,
            at: new Date().toISOString(),
            ok: true,
            detail:
              "Нейтральный MP4 360×640, обложка и подпись дошли до кнопки «Поделиться». Вкладка закрыта без отправки.",
          };
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
      (detail) => {
        warning = detail;
      },
    );
    if (warning)
      result.detail =
        "Редактор достиг кнопки «Поделиться». Отправка не запускалась. " +
        warning;
    return result;
  }
  async deliver(c: HandlerContext, check: boolean): Promise<Outcome> {
    if (!(await this.settings()).webSend)
      throw Error(
        "Отправка Reels через браузер выключена в настройках «Публикации»",
      );
    if (!c.asset) throw Error("Для веб-редактора нужен MP4");
    const file = c.file(c.asset);
    let warning = "";
    const result = await this.withPage<Outcome>(
      c.signal,
      async (page) => {
        if (check) return { status: "processing" };
        await prepareEditor(page, file, c.s.text, c.cover && c.file(c.cover));
        if (!(await this.settings()).webSend)
          throw Error("Отправка через браузер выключена");
        return shareOnce(page, c.s.text, () => c.arm("one-shot"), c.signal);
      },
      (detail) => {
        warning = detail;
      },
    );
    return warning
      ? { ...result, error: [result.error, warning].filter(Boolean).join(" ") }
      : result;
  }
}
