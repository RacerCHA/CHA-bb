import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CatalogItem } from "./creative-library-catalog.ts";
import { digest } from "./creative-library-catalog.ts";
import { publicResource } from "./creative-library-brand.ts";
const exec = promisify(execFile);
export async function loadCatalogFont(
  item: CatalogItem,
  text: string,
  signal: AbortSignal,
) {
  const source = item.remote?.[0],
    license = item.fontLicense;
  if (
    item.mode !== "remote-font" ||
    !source?.sha256 ||
    !source.name ||
    !license?.sha256
  )
    throw Error("Файл или лицензия шрифта отсутствуют");
  const [font, notice] = await Promise.all([
    publicResource(source.url, signal, 40 * 1024 * 1024),
    publicResource(license.url, signal, 16000),
  ]);
  if (
    digest(font.body) !== source.sha256 ||
    digest(notice.body) !== license.sha256
  )
    throw Error(
      "Контрольные суммы шрифта и лицензии должны совпасть с каталогом",
    );
  let bytes = font.body;
  if (bytes.length > 2 * 1024 * 1024) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cha-font-"));
    try {
      await fs.writeFile(path.join(dir, "font.ttf"), bytes);
      const chars = [
        ...new Set(Array.from(text, (c) => c.codePointAt(0)!.toString(16))),
      ];
      const unicode = [
        "0020-007E",
        "00A0-00FF",
        "0400-052F",
        "2000-206F",
        ...chars,
      ].join(",");
      await exec(
        "hb-subset",
        ["font.ttf", "--unicodes=" + unicode, "--output-file=subset.ttf"],
        { cwd: dir, signal, timeout: 20000 },
      );
      bytes = await fs.readFile(path.join(dir, "subset.ttf"));
    } catch (e) {
      signal.throwIfAborted();
      throw Error(
        "Для крупного начертания нужен HarfBuzz hb-subset: " +
          String(e).slice(0, 120),
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  const filename = "fonts/" + source.sha256.slice(0, 12) + ".ttf";
  return {
    filename,
    bytes,
    license: notice.body.toString(),
    source: source.url,
    sha256: source.sha256,
    subsetSha256: digest(bytes),
    family: item.name,
  };
}
