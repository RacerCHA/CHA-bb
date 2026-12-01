import type { Database } from "better-sqlite3";
import { z } from "zod";
import { restricted, pollUpdate } from "./contract";
import type { readConfig } from "./transport";

const updateId = z.object({ update_id: z.number().int() });
export function filterUpdate(
  value: unknown,
  owner: string,
): z.infer<typeof pollUpdate> {
  const cursor = updateId.parse(value);
  const full = pollUpdate.safeParse(value);
  if (!full.success) return cursor;
  const row = full.data,
    m = row.callback_query?.message ?? row.message;
  const author = row.callback_query?.from ?? m?.from;
  if (
    m?.chat.type !== "private" ||
    String(m.chat.id) !== owner ||
    !author ||
    author.is_bot ||
    String(author.id) !== owner
  )
    return cursor;
  // The assistant should only see the branch authenticated above.
  return row.callback_query
    ? { ...cursor, callback_query: row.callback_query }
    : { ...cursor, message: m };
}
export function privateBot(
  config: () => ReturnType<typeof readConfig>,
  db: Database,
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS bot_callbacks (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL)",
  );
  function binding() {
    const c = config();
    if (!c.bot || !c.tg || c.bot.owner !== c.tg.owner)
      throw Error("Личный бот ещё не привязан к владельцу Telegram.");
    return c.bot;
  }
  type Bot = ReturnType<typeof binding>;
  async function request(
    b: Bot,
    method: "getUpdates" | "sendMessage" | "answerCallbackQuery",
    params: object,
  ): Promise<unknown> {
    const response = await fetch(
      "https://api.telegram.org/bot" + b.token + "/" + method,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(18000),
      },
    );
    if (!response.ok)
      throw Error("Telegram Bot API вернул HTTP " + response.status);
    const body = z
      .object({ ok: z.literal(true), result: z.unknown() })
      .parse(await response.json());
    return body.result;
  }
  async function updates(offset: number) {
    const b = binding();
    const values = z.array(z.unknown()).parse(
      await request(b, "getUpdates", {
        offset,
        limit: 100,
        timeout: 0,
        allowed_updates: ["callback_query", "message"],
      }),
    );
    const rows = values.map((value) => filterUpdate(value, b.owner));
    db.transaction(() => {
      const now = Date.now();
      db.prepare("DELETE FROM bot_callbacks WHERE expires<=?").run(now);
      for (const row of rows) {
        if (row.callback_query)
          db.prepare("INSERT OR REPLACE INTO bot_callbacks VALUES(?,?,?)").run(
            row.callback_query.id,
            b.owner,
            now + 60000,
          );
      }
    })();
    return rows;
  }
  async function notice(p: z.infer<typeof restricted.ownerNotice.input>) {
    const b = binding();
    return restricted.ownerNotice.output.parse(
      await request(b, "sendMessage", {
        chat_id: b.owner,
        text: p.message,
        entities: p.entities,
        reply_markup: p.buttons,
        disable_web_page_preview: true,
      }),
    );
  }
  async function answer(p: z.infer<typeof restricted.botAnswer.input>) {
    const b = binding();
    if (
      !db
        .prepare(
          "DELETE FROM bot_callbacks WHERE id=? AND owner=? AND expires>?",
        )
        .run(p.callback_query_id, b.owner, Date.now()).changes
    )
      throw Error("Нет действующего запроса от владельца.");
    return z.boolean().parse(await request(b, "answerCallbackQuery", p));
  }
  return { updates, notice, answer };
}
