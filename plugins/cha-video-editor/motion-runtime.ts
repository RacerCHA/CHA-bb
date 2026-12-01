// Host-local dependency for the virtual /cha-runtime/gsap.js URL. Project archives retain the reference.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, readFile, stat, rm, writeFile } from "node:fs/promises";
import path from "node:path";
const pinned =
  "c174bfce53a729418d57a8ad8625e7247c793a22fef8e2851e3cfa3de9cd8280";
let directory: string | undefined;
let cache: { key: string; bytes: Buffer; sha256: string } | undefined;
export function configureMotionRuntime(dbFile: string) {
  directory = path.join(path.dirname(dbFile), "library", "dependencies");
  cache = undefined;
}
const target = () =>
  directory ? path.join(directory, "gsap-3.14.2.min.js") : undefined;
export async function runtimeInfo() {
  const environment = process.env.CHA_GSAP_RUNTIME,
    file = environment || target();
  if (file) {
    const s = await stat(file).catch(() => null);
    if (s?.isFile() && s.size <= 4 * 1024 * 1024) {
      const key = file + ":" + s.size + ":" + s.mtimeMs;
      if (cache?.key !== key) {
        const bytes = await readFile(file);
        cache = {
          key,
          bytes,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      }
      return {
        available: true,
        source: environment ? "environment" : "bb",
        sha256: cache.sha256,
        version: cache.sha256 === pinned ? "3.14.2" : null,
        expectedSha256: pinned,
      };
    }
  }
  cache = undefined;
  return {
    available: false,
    source: environment ? "environment" : "bb",
    sha256: null,
    version: null,
    expectedSha256: pinned,
  };
}
export async function runtimeBytes() {
  return (await runtimeInfo()).available ? cache?.bytes : undefined;
}
export async function attachMotionRuntime(file: string) {
  if (!directory) throw Error("Хранилище BB недоступно");
  if (process.env.CHA_GSAP_RUNTIME)
    throw Error("Runtime задан через CHA_GSAP_RUNTIME в окружении BB");
  const info = await stat(file);
  if (!info.isFile() || info.size > 4 * 1024 * 1024)
    throw Error("Выберите исходный gsap.min.js версии 3.14.2");
  const bytes = await readFile(file);
  if (createHash("sha256").update(bytes).digest("hex") !== pinned)
    throw Error(
      "Контрольная сумма отличается от зафиксированной версии GSAP 3.14.2",
    );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const tmp = path.join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, target()!);
  } finally {
    await rm(tmp, { force: true });
  }
  cache = undefined;
  return runtimeInfo();
}
export async function detachMotionRuntime() {
  if (process.env.CHA_GSAP_RUNTIME)
    throw Error("Отключите CHA_GSAP_RUNTIME в окружении BB");
  if (target()) await rm(target()!, { force: true });
  cache = undefined;
  return runtimeInfo();
}
