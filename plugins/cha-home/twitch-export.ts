import { parse } from "csv-parse/sync";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "puppeteer-core";
import type { MonthReport } from "./platforms";

// Twitch's own daily export includes Live Views, independently of which
// metric is currently displayed in the Overview chart.
export function twitchReport(
  csv: string,
  now = new Date(),
): MonthReport | null {
  const headings = csv.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0];
  const rows = parse(csv, {
    bom: true,
    columns: true,
    skip_empty_lines: true,
    delimiter: headings.includes(";") ? ";" : ",",
  }) as Record<string, string>[];
  const headers = Object.keys(rows[0] ?? {});
  const views = headers.find((h) =>
    /^(?:live views|просмотры (?:прямых трансляций|в прямом эфире))$/i.test(
      h.trim(),
    ),
  );
  const date = headers.find((h) => /^(?:date|дата)$/i.test(h.trim()));
  if (!date || !views) return null;
  const days = new Map<number, number>();
  for (const row of rows) {
    const raw = row[date].trim();
    let stamp: number;
    if (/^\d{4}-\d\d-\d\d$/.test(raw)) stamp = Date.parse(raw + "T00:00:00Z");
    else {
      const d = /^(\d\d?)([./])(\d\d?)\2(\d{4})$/.exec(raw);
      if (!d) return null;
      stamp =
        d[2] === "."
          ? Date.UTC(+d[4], +d[3] - 1, +d[1])
          : Date.UTC(+d[4], +d[1] - 1, +d[3]);
    }
    const n = row[views]?.trim();
    if (!Number.isFinite(stamp) || !/^\d+$/.test(n) || days.has(stamp))
      return null;
    days.set(stamp, Number(n));
  }
  const ordered = [...days.keys()].sort((a, b) => a - b);
  if (!ordered.length) return null;
  const first = ordered[0],
    last = ordered.at(-1)!,
    day = 86400000;
  if (last - first !== (ordered.length - 1) * day) return null;
  const calendar =
    new Date(first).getUTCDate() === 1 &&
    new Date(last + day).getUTCDate() === 1 &&
    ordered.length >= 28 &&
    ordered.length <= 31;
  if (ordered.length !== 30 && !calendar) return null;
  if (
    last > now.valueOf() + day ||
    now.valueOf() - last > (calendar ? 33 : 7) * day
  )
    return null;
  return {
    views: [...days.values()]
      .reduce((n, v) => n + v, 0)
      .toLocaleString("ru-RU"),
    period:
      new Date(first).toISOString().slice(0, 10) +
      " — " +
      new Date(last).toISOString().slice(0, 10),
    checked: now.valueOf(),
  };
}
export async function readTwitchExport(
  page: Page,
): Promise<MonthReport | null> {
  const dir = await mkdtemp(join(tmpdir(), "cha-twitch-"));
  const session = await page.createCDPSession();
  try {
    await session.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: dir,
    });
    const clicked = await page.evaluate(() => {
      const button = Array.from(
        document.querySelectorAll<HTMLElement>('a,button,[role="button"]'),
      ).find(
        (e) =>
          e.getClientRects().length &&
          /^(export data|экспортировать данные|экспорт данных)$/i.test(
            e.innerText.trim(),
          ),
      );
      if (button) button.click();
      return !!button;
    });
    if (!clicked) return null;
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 350));
      const file = (await readdir(dir)).find((n) => /\.csv$/i.test(n));
      if (file) {
        const path = join(dir, file);
        if ((await stat(path)).size > 4e6) return null;
        return twitchReport(await readFile(path, "utf8"));
      }
    }
    return null;
  } finally {
    await session.detach().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}
