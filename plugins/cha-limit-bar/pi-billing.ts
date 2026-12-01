import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const accountSchema = z.object({
  id: z.enum(["openrouter", "deepseek", "gigachat"]),
  status: z.enum(["connected", "missing", "denied", "unavailable"]),
  spent: z.number().nullable(), balance: z.number().nullable(), paidBalance: z.number().nullable(),
  packages: z.array(z.object({ usage: z.string(), value: z.number().finite() })).optional(),
  source: z.enum(["account", "key", "funding", "tokens"]), note: z.string(),
});
export type PiAccount = z.infer<typeof accountSchema>;
type Provider = PiAccount["id"];
const origins = { openrouter: "https://openrouter.ai/api/v1", deepseek: "https://api.deepseek.com", gigachat: "http://127.0.0.1:49837" };

class ApiError extends Error {
  constructor(readonly status: number) { super("Billing request failed"); }
}
async function get(provider: Provider, path: string, key: string) {
  const response = await fetch(origins[provider] + path, {
    headers: { Authorization: "Bearer " + key }, redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new ApiError(response.status);
  return response.json();
}
const number = z.number().finite();
const balanceValue = z.string().trim().regex(/^-?\d+(?:\.\d+)?$/).transform(Number).pipe(number);
const credits = z.object({ data: z.object({ total_usage: number, total_credits: number }) });
const keyUsage = z.object({ data: z.object({ usage: number }) });
const wallet = z.object({ balance_infos: z.array(z.object({
  currency: z.string(), total_balance: balanceValue, topped_up_balance: balanceValue,
})) });
async function collectAccount(id: Provider, key: string | undefined): Promise<PiAccount> {
  const account: PiAccount = { id, status: "missing", spent: null, balance: null, paidBalance: null,
    source: id === "gigachat" ? "tokens" : id === "openrouter" ? "account" : "funding", note: "Ключ в Pi не настроен." };
  if (!key) return account;
  try {
    if (id === "gigachat") {
      const result = z.object({ balance: accountSchema.shape.packages.unwrap().nullable() }).parse(await get(id, "/bb/balance", key));
      return { ...account, status: "connected", packages: result.balance ?? [],
        note: result.balance?.length ? "Остатки по пакетам GigaChat API." : "Проект доступен. Сбер не предоставил остатки пакетов." };
    }
    if (id === "openrouter") {
      try {
        const { total_usage, total_credits } = credits.parse(await get(id, "/credits", key)).data;
        return { ...account, status: "connected", spent: total_usage, balance: total_credits - total_usage,
          note: "Расход и остаток всего аккаунта по данным OpenRouter." };
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 403)) throw error;
        const { usage } = keyUsage.parse(await get(id, "/key", key)).data;
        return { ...account, status: "connected", source: "key", spent: usage,
          note: "Доступен расход этого ключа. Для баланса аккаунта требуется доступ к кредитам." };
      }
    }
    const usd = wallet.parse(await get(id, "/user/balance", key)).balance_infos.find(w => w.currency === "USD");
    return { ...account, status: "connected", balance: usd?.total_balance ?? null, paidBalance: usd?.topped_up_balance ?? null,
      note: usd ? "Остаток получен от DeepSeek. Расход рассчитан по сумме пополнений и остатку платных средств." : "DeepSeek не вернул баланс в USD." };
  } catch (error) {
    const denied = error instanceof ApiError && [401, 403].includes(error.status);
    return { ...account, status: denied ? "denied" : "unavailable",
      note: denied ? "Провайдер отклонил ключ." : "Данные провайдера временно недоступны." };
  }
}

async function readAccounts() {
  const authPath = join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "auth.json");
  let auth: Record<string, unknown> = {};
  try {
    auth = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(authPath, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Не удалось прочитать подключения Pi.");
  }
  return Promise.all((["openrouter", "deepseek", "gigachat"] as const).map(id => {
    const saved = z.object({ type: z.literal("api_key"), key: z.string() }).safeParse(auth[id]);
    const value = saved.success ? saved.data.key : (id === "gigachat" ? undefined : process.env[id.toUpperCase() + "_API_KEY"]);
    // Only literal credentials or environment references. Never run commands from Pi configuration.
    const key = value && (/^[A-Z][A-Z0-9_]+$/.test(value) ? process.env[value] : value.startsWith("!") ? undefined : value);
    return collectAccount(id, key);
  }));
}

export function billingReader() {
  let pending: Promise<PiAccount[]> | undefined;
  let last: { time: number; accounts: PiAccount[] } | undefined;
  return () => {
    if (last && Date.now() - last.time < 55_000) return Promise.resolve(last.accounts);
    pending ??= readAccounts().then(accounts => {
      last = { time: Date.now(), accounts };
      return accounts;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
