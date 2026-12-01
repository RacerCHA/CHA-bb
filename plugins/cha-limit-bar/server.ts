import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { historyReader, historySchema, summarize } from "./history";

import { accountSchema, billingReader } from "./pi-billing";

const windowSchema = z.object({
  label: z.string(), usedPercent: z.number(), resetsAt: z.string().nullable(),
});
const reportSchema = z.object({
  machines: z.array(z.object({
    id: z.string(), displayName: z.string(), status: z.string(), error: z.string().nullable(),
    providers: z.array(z.object({
      id: z.string(), providerId: z.string(), accountLabel: z.string().nullable(),
      usage: z.object({ status: z.string(), windows: z.array(windowSchema).optional() }).nullable(),
    })),
  })),
});
const connectionSchema = z.object({
  id: z.string(), providerId: z.string(), name: z.string(), scope: z.string(),
  status: z.string(), windows: z.array(windowSchema), stale: z.boolean(), history: historySchema.nullable(),
});
export type Connection = z.infer<typeof connectionSchema>;
const keys = z.array(z.string().min(1).max(1024)).max(1024);
const layoutSchema = z.object({ order: keys, hidden: keys, revision: z.number().int().nonnegative() });
export type BarLayout = z.infer<typeof layoutSchema>;
export const rpcContract = defineRpcContract({
  barLayout: { input: z.null(), output: layoutSchema },
  saveLayout: { input: layoutSchema, output: layoutSchema },
  piAccounts: { input: z.null(), output: z.array(accountSchema) },
  piModels: { input: z.null(), output: z.array(z.object({ id: z.string(), name: z.string() })) },
  connections: { input: z.null(), output: z.array(connectionSchema) },
});

export default function plugin(bb: BbPluginApi) {
  bb.settings.define({
    visible: { type: "boolean", label: "Показывать нижнюю панель", default: true },
    showPiAccounts: { type: "boolean", label: "Показывать расходы подключений Pi внизу", default: true },
    usdDigits: { type: "number", label: "Знаков после запятой в USD", default: 2,
      experimental_schema: z.number().int().min(2).max(3) },
    deepseekFunding: { type: "number", label: "DeepSeek · сумма всех пополнений, USD", default: 0,
      description: "Обновите сумму после пополнения. При нуле отображается только остаток.",
      experimental_schema: z.number().finite().nonnegative() },
    yellow: { type: "number", label: "Жёлтый порог, %", default: 20,
      description: "От 5 до 100. Остаток ниже 5% всегда выделяется красным.",
      experimental_schema: z.number().int().min(5).max(100) },
    pulse: { type: "boolean", label: "Мигание при низком остатке", default: true,
      description: "Учитывает системную настройку уменьшения движения." },
    showUnknown: { type: "boolean", label: "Показывать подключения без данных о квоте", default: true },
  });

  const readHistory = historyReader(bb.sdk.threads);
  async function collect(): Promise<Connection[]> {
    // These providers have their own wallet indicators below the composer.
    const wallets = new Set(["openrouter", "deepseek", "gigachat"]);
    const providers = (await bb.sdk.providers.list()).filter(provider => !wallets.has(provider.id));
    const [history, report] = await Promise.all([readHistory().catch(() => null), bb.sdk.plugins.callRpc({
      pluginId: "bb--provider-usage", method: "getUsage",
      input: { force: false, machineIds: null, providerIds: providers.map(p => p.id), maxAgeMs: 60000 },
      outputSchema: reportSchema, signal: AbortSignal.timeout(50000),
    }).catch(() => null)]);

    return providers.flatMap(p => {
      const base = { providerId: p.id, name: p.displayName };
      const resources = (report?.machines ?? []).filter(m => m.status === "connected")
        .flatMap(m => m.providers.filter(r => r.providerId === p.id).map(r => ({
          ...base, id: JSON.stringify([m.id, r.id]), scope: r.accountLabel || m.displayName,
          status: r.usage?.status ?? "unavailable", windows: r.usage?.windows ?? [],
          stale: Boolean(m.error),
          history: summarize(history, p.id, m.id.startsWith("source:") ? undefined : m.id),
        })));
      if (resources.length) return resources;
      return [{ ...base, id: p.id, scope: "", history: summarize(history, p.id), windows: [], stale: false,
        status: p.maintenance?.usage ? "unavailable" : "unsupported" }];
    });
  }

  let pending: Promise<Connection[]> | undefined;
  const db = bb.storage.database();
  db.exec("CREATE TABLE IF NOT EXISTS bar_layout (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)");
  const readLayout = (): BarLayout => {
    const row = db.prepare("SELECT data FROM bar_layout WHERE id=1").get() as { data: string } | undefined;
    return row ? layoutSchema.parse(JSON.parse(row.data)) : { order: [], hidden: [], revision: 0 };
  };
  bb.rpc.register(rpcContract, {
    barLayout: readLayout,
    saveLayout: input => {
      const next = db.transaction(() => {
        const current = readLayout();
        if (current.revision !== input.revision) throw new Error("Порядок изменился в другом окне.");
        const value = { order: [...new Set(input.order)], hidden: [...new Set(input.hidden)], revision: current.revision + 1 };
        db.prepare("INSERT OR REPLACE INTO bar_layout(id,data) VALUES (1,?)").run(JSON.stringify(value));
        return value;
      })();
      bb.realtime.publish("bar-layout", { revision: next.revision });
      return next;
    },
    piAccounts: billingReader(),
    piModels: async () => {
      const result = await bb.sdk.providers.models({ providerId: "pi", preferCached: true });
      if (result.modelLoadError && !result.models.length) throw new Error("Каталог Pi недоступен.");
      return result.models.filter(m => /^(openrouter|deepseek|gigachat)\//.test(m.id)).map(m => ({ id: m.id, name: m.displayName }));
    },
    connections: () => {
    pending ??= collect().finally(() => { pending = undefined; });
    return pending;
  } });
}
