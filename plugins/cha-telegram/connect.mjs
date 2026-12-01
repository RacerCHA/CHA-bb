import { input, password, select } from "@inquirer/prompts";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  migrateLegacy,
  readPrivate,
  sameBinding,
  updatePrivate,
} from "./connection-file.mjs";
const ask = (message) => input({ message, required: true });
const secret = (message) => password({ message, mask: "•" });
async function authorize() {
  const { TelegramClient, sessions, Logger } = await import("teleproto");
  console.log(
    "API ID и API hash своего приложения доступны на https://my.telegram.org/apps",
  );
  const id = Number(await ask("API ID")),
    hash = await secret("API hash");
  if (!Number.isSafeInteger(id) || id <= 0 || !/^[0-9a-f]{32}$/i.test(hash))
    throw Error("Проверь API ID и API hash.");
  const logger = new Logger();
  logger.handler = () => {};
  const client = new TelegramClient(new sessions.StringSession(""), id, hash, {
    connectionRetries: 2,
    baseLogger: logger,
  });
  try {
    await client.start({
      phoneNumber: () => ask("Телефон с кодом страны"),
      phoneCode: () => secret("Код Telegram"),
      password: () => secret("Пароль 2FA"),
      emailAddress: () => ask("Email"),
      emailVerification: async () => ({ code: await secret("Код из письма") }),
      onError: () => {
        throw Error(
          "Telegram не подтвердил вход. Проверь код и параметры своего приложения.",
        );
      },
    });
    const me = await client.getMe();
    if (me.bot) throw Error("Войди под личным аккаунтом Telegram.");
    return {
      id,
      hash,
      session: client.session.save(),
      owner: me.id.toString(),
    };
  } finally {
    await client.destroy();
  }
}
async function bindBot(token, owner) {
  if (!/^\d+:[\w-]+$/.test(token)) throw Error("Неверный формат токена бота.");
  const get = async (method) => {
    const r = await fetch(
      "https://api.telegram.org/bot" + token + "/" + method,
      { signal: AbortSignal.timeout(18000) },
    );
    if (!r.ok) throw Error("Telegram не принял токен или недоступен.");
    const data = await r.json();
    if (!data.ok) throw Error("Telegram отклонил запрос.");
    return data.result;
  };
  const me = await get("getMe");
  if (!me.is_bot || !me.username || (await get("getWebhookInfo")).url)
    throw Error("Выбери отдельного бота без webhook.");
  console.log(
    "Для личных уведомлений открой https://t.me/" +
      me.username +
      " со своего аккаунта и нажми Старт.",
  );
  return { token, owner };
}
async function main() {
  const arg = process.argv[2];
  if (arg === "--help") {
    console.log("npm run connect -- [--account|--bot|--migrate-assistant]");
    return;
  }
  const pluginsDir = join(
    JSON.parse(execFileSync("bb", ["status", "--json"], { encoding: "utf8" }))
      .dataDir,
    "plugins",
  );
  const dir = join(pluginsDir, "cha-telegram");
  if (arg === "--migrate-assistant") {
    await migrateLegacy(pluginsDir);
    console.log(
      "Telegram перенесён в общий коннектор. Исходный файл сохранён.",
    );
    return;
  }
  const op =
    arg ??
    (await select({
      message: "Что подключить?",
      choices: [
        { name: "Личный аккаунт Telegram", value: "--account" },
        { name: "Бот для связи с владельцем", value: "--bot" },
      ],
    }));
  const before = await readPrivate(join(dir, "connections.private.json"));
  if (op === "--account") {
    const tg = await authorize();
    await updatePrivate(dir, (current) => {
      if (
        !sameBinding(current.tg, before.tg) ||
        (current.tg && current.tg.owner !== tg.owner)
      )
        throw Error(
          "В общем коннекторе уже настроен другой аккаунт или сессия изменилась.",
        );
      return { ...current, tg };
    });
  } else if (op === "--bot") {
    if (!before.tg) throw Error("Сначала подключи личный аккаунт Telegram.");
    const bot = await bindBot(
      await secret("Токен бота от @BotFather"),
      before.tg.owner,
    );
    await updatePrivate(dir, (current) => {
      if (
        current.tg?.owner !== bot.owner ||
        !sameBinding(current.bot, before.bot)
      )
        throw Error("Данные подключения изменились.");
      return { ...current, bot };
    });
  } else throw Error("Неизвестный аргумент. Используй --help.");
  console.log("Сохранено в общем коннекторе Telegram.");
}
main().catch((e) => {
  console.error(
    e.name === "ExitPromptError" ? "Настройка отменена." : e.message,
  );
  process.exitCode = 1;
});
