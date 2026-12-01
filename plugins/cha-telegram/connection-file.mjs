import lockfile from "proper-lockfile";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const fileName = "connections.private.json";
const privateFields = z
  .object({
    tg: z
      .object({
        id: z.number().int().positive(),
        hash: z.string().min(1),
        session: z.string().min(1),
        owner: z.string().regex(/^\d+$/),
      })
      .optional(),
    bot: z
      .object({
        token: z.string().regex(/^\d+:[\w-]+$/),
        owner: z.string().regex(/^\d+$/),
      })
      .optional(),
  })
  .refine((c) => !c.bot || c.bot.owner === c.tg?.owner);
export async function readPrivate(file) {
  try {
    return privateFields.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw Error("Проверь файл подключений Telegram на сервере.");
  }
}
async function locked(file, fn) {
  const release = await lockfile.lock(file, {
    realpath: false,
    retries: { retries: 8, minTimeout: 40, maxTimeout: 300 },
  });
  try {
    return await fn();
  } finally {
    await release();
  }
}
export async function updatePrivate(dir, fn) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, fileName);
  return locked(target, async () => {
    const before = await readPrivate(target);
    const updated = privateFields.parse(await fn(before));
    if (isDeepStrictEqual(before, updated)) return;
    const tmp = target + "." + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(updated), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(tmp, target);
    } finally {
      await rm(tmp, { force: true });
    }
  });
}
export async function migrateLegacy(pluginsDir) {
  const source = join(pluginsDir, "cha-assistant", fileName);
  const dest = join(pluginsDir, "cha-telegram");
  await locked(source, async () => {
    const previous = await readPrivate(source);
    if (!previous.tg)
      throw Error("В cha-assistant нет личной сессии Telegram.");
    await updatePrivate(dest, (current) => {
      for (const key of ["tg", "bot"]) {
        if (
          current[key] &&
          previous[key] &&
          !isDeepStrictEqual(current[key], previous[key])
        )
          throw Error(
            "В общем коннекторе уже есть другое подключение Telegram.",
          );
      }
      return { ...current, ...previous };
    });
  });
}
export function sameBinding(a, b) {
  return isDeepStrictEqual(a, b);
}
