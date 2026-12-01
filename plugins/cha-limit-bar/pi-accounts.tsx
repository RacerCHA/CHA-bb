import { useEffect, useState } from "react";
import { useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { PiAccount } from "./pi-billing";
import type { rpcContract } from "./server";

import { BarPopover } from "./popover";

export const labels: Record<string, string> = { openrouter: "OpenRouter", deepseek: "DeepSeek", gigachat: "GigaChat" };
export const accountStatus = { connected: "Подключено", missing: "Нет ключа", denied: "Ключ отклонён", unavailable: "Нет связи" };


export function amounts(account: PiAccount, funding: number, digits: number) {
  const format = (n: number | null) => n === null ? "—" : "$" + n.toLocaleString("ru-RU", {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  const estimate = account.source === "funding";
  const paid = account.paidBalance;
  const spent = estimate ? (paid !== null && funding > 0 && funding >= paid ? funding - paid : null) : account.spent;
  return {
    spent: (estimate && spent !== null ? "≈ " : "") + format(spent), balance: format(account.balance),
    needsFunding: estimate && paid !== null && (funding === 0 || funding < paid),
  };
}

export function usePiAccounts() {
  const rpc = useRpc<typeof rpcContract>();
  const [accounts, setAccounts] = useState<PiAccount[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { values } = useSettings();
  useEffect(() => {
    let active = true;
    let busy = false;
    async function refresh() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const rows = await rpc.call("piAccounts");
        if (active) { setAccounts(rows); setFailed(false); }
      } catch {
        if (active) setFailed(true);
      } finally { busy = false; }
    }
    void refresh();
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { active = false; clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [rpc]);
  return { accounts, failed, funding: Number(values?.deepseekFunding ?? 0), digits: values?.usdDigits === 3 ? 3 : 2 };
}

export function PiChip({ account, failed, funding, digits }: {
  account: PiAccount; failed: boolean; funding: number; digits: number;
}) {
  const { spent, balance } = amounts(account, funding, digits);
  const packs = account.packages ?? [];
  const tokens = account.source === "tokens";
  const moneyLabel = tokens ? account.note : "баланс / расход";
  const caption = failed ? "данные устарели" : account.status === "connected" ? moneyLabel : accountStatus[account.status];
  const connected = account.status === "connected";
  const hasBalance = balance !== "—";
  const hasSpent = spent !== "—";
  return <BarPopover name={labels[account.id]} brand={account.id} label={labels[account.id] + " · " + caption}
    chip={<>
    <span className="clb-line"><i className="clb-dot"/><span>{labels[account.id]}</span></span>
    {connected && tokens ? <span className="clb-caption">{packs.length === 1
      ? packs[0].value.toLocaleString("ru-RU") + " ток." : packs.length ? "Пакеты · " + packs.length : "Квота недоступна"}</span> : connected ? <span className="clb-money">
      {hasBalance && <span className="clb-balance">{balance}</span>}
      {hasSpent && <span className="clb-spend">({spent})</span>}
    </span> : <span className="clb-caption">{caption}</span>}
    </>}>
    <AccountDetails account={account} funding={funding} digits={digits} stale={failed}/>
  </BarPopover>;
}

type Model = { id: string; name: string };

function ModelList({ account, models }: { account: PiAccount; models: Model[] | null | undefined }) {
  const [query, setQuery] = useState("");
  if (!models) return <small>{models === null ? "Каталог моделей недоступен" : "Загрузка моделей…"}</small>;
  const listed = models.filter(m => m.id.startsWith(account.id + "/"));
  const needle = query.trim().toLowerCase();
  const filtered = listed.filter(m => (m.id + " " + m.name).toLowerCase().includes(needle));
  return <details><summary>Модели в BB · {listed.length}</summary>
    {listed.length > 8 && <input type="search" aria-label={"Поиск моделей " + labels[account.id]}
      placeholder="Поиск по названию или ID" value={query} onChange={e => setQuery(e.target.value)}/>}
    {filtered.length ? <ul>{filtered.map(m => <li key={m.id}><b>{m.name}</b><small>{m.id}</small></li>)}</ul>
      : <small>{needle ? "Совпадений нет" : "В каталоге BB пока нет моделей"}</small>}
  </details>;
}

export function AccountDetails({ account, funding, digits, stale = false }: {
  account: PiAccount; funding: number; digits: number; stale?: boolean;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [models, setModels] = useState<Model[] | null>();
  useEffect(() => {
    let active = true;
    rpc.call("piModels").then(rows => { if (active) setModels(rows); }).catch(() => { if (active) setModels(null); });
    return () => { active = false; };
  }, [rpc]);
  const { balance, spent, needsFunding } = amounts(account, funding, digits);
  return <div className="clb-account-details">
    <small>Pi · {accountStatus[account.status]}{stale && " · данные устарели"}</small>
    <div className="clb-facts">{account.source === "tokens"
      ? account.packages?.map(item => <div key={item.usage}><span>{item.usage}</span><b>{item.value.toLocaleString("ru-RU")} ток.</b></div>)
      : <><div><span>Осталось</span><b>{balance}</b></div><div><span>{account.source === "key" ? "Расход ключа" : "Потрачено"}</span><b>{spent}</b></div></>}
    </div>
    <small>{needsFunding ? "Для расчёта расхода укажите сумму пополнений." :
      account.source === "funding" && account.status === "connected" && account.paidBalance !== null
      ? "Расход рассчитан от пополнений на $" + funding.toLocaleString("ru-RU") + "."
      : account.source === "tokens" && account.packages?.length ? "Остаток по пакетам" : account.note}</small>
    <ModelList account={account} models={models}/>
  </div>;
}
