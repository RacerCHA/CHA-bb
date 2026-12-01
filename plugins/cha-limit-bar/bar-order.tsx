import { useEffect, useRef, useState, type PointerEvent } from "react";
import { experimental_Icon as Icon, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { AccountDetails, accountStatus, amounts, labels, usePiAccounts } from "./pi-accounts";
import { applyOrder, piKey, providerKey } from "./order";
import { useBarLayout } from "./layout";
import type { BarLayout, Connection, rpcContract } from "./server";
import type { PiAccount } from "./pi-billing";

type Item = { key: string; name: string; detail: string; account?: PiAccount; suppressed: boolean };

export function BarOrder() {
  const { values } = useSettings();
  const rpc = useRpc<typeof rpcContract>();
  const { layout, failed, accept, refresh } = useBarLayout();
  const pi = usePiAccounts();
  const [rows, setRows] = useState<Connection[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string>();
  const [drag, setDrag] = useState<{ key: string; over: string } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    let active = true;
    rpc.call("connections").then(data => { if (active) setRows(data); }).catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [rpc]);

  const wallets = (pi.accounts ?? []).map(account => ({
    key: piKey(account.id), name: labels[account.id], account, detail: "Pi · " + accountStatus[account.status],
    suppressed: values?.showPiAccounts === false || account.status === "missing" || Boolean(rows && !rows.some(r => r.providerId === "pi")),
  }));
  const items: Item[] = applyOrder(layout?.order, [...wallets, ...(rows ?? []).map(row => ({
    key: providerKey(row.id), name: row.name,
    detail: rows?.some(r => r.id !== row.id && r.name === row.name) ? row.scope : "",
    suppressed: values?.showUnknown === false && !row.windows.length,
  }))]);
  const locked = !layout || busy || !rows || !pi.accounts;
  async function save(change: Partial<Pick<BarLayout, "order" | "hidden">>) {
    if (!layout || busy) return;
    setBusy(true); setError("");
    try { accept(await rpc.call("saveLayout", { ...layout, ...change })); }
    catch { setError("Изменения не сохранены. Повторите после обновления списка."); await refresh(); }
    finally { setBusy(false); }
  }
  function move(key: string, over: string) {
    const keys = items.map(i => i.key);
    const start = keys.indexOf(key), end = keys.indexOf(over);
    if (start < 0 || end < 0 || start === end || locked) return;
    keys.splice(start, 1);
    keys.splice(end, 0, key);
    void save({ order: [...keys, ...(layout?.order ?? []).filter(k => !keys.includes(k))] });
  }
  function target(event: PointerEvent<HTMLButtonElement>) {
    if (!list.current) return;
    const bounds = list.current.getBoundingClientRect();
    if (event.clientX < bounds.left - 24 || event.clientX > bounds.right + 24) return;
    const rows = Array.from(list.current.children) as HTMLElement[];
    return (rows.find(row => event.clientY <= row.getBoundingClientRect().bottom) ?? rows.at(-1))?.dataset.key;
  }
  return <div id="clb-pi" className="clb-editor">
    <ol ref={list}>{items.map((item, index) => {
      const hidden = layout?.hidden.includes(item.key) ?? false;
      const isOpen = expanded === item.key;
      const account = item.account;
      const cash = account && amounts(account, pi.funding, pi.digits);
      const summary = account?.source === "tokens" ? (account.packages?.length ? "Пакеты · " + account.packages.length : "") : cash?.balance;
      return <li key={item.key} data-key={item.key} data-provider={account?.id} data-hidden={hidden || item.suppressed}
        data-dragging={drag?.key === item.key} data-drop={drag && drag.over === item.key && drag.key !== item.key
          ? (index < items.findIndex(i => i.key === drag.key) ? "before" : "after") : undefined}>
        <div className="clb-editor-row">
          <button className="clb-handle" type="button" disabled={locked}
            aria-label={"Переместить " + item.name} title="Перетащите или используйте стрелки ↑ ↓"
            onKeyDown={e => {
              const delta = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
              if (delta) { e.preventDefault(); if (items[index + delta]) move(item.key, items[index + delta].key); }
            }}
            onPointerDown={e => {
              if (locked || !e.isPrimary || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId); setDrag({ key: item.key, over: item.key });
            }}
            onPointerMove={e => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              setDrag({ key: item.key, over: target(e) ?? item.key });
            }}
            onPointerUp={e => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              e.currentTarget.releasePointerCapture(e.pointerId);
              move(item.key, target(e) ?? item.key); setDrag(null);
            }} onLostPointerCapture={() => setDrag(null)}><span className="clb-grip" aria-hidden="true"/></button>
          {account ? <button type="button" className="clb-provider" aria-expanded={isOpen}
            onClick={() => setExpanded(isOpen ? undefined : item.key)}>
            <Icon name={isOpen ? "ChevronDown" : "ChevronRight"} className="size-4"/>
            <span><b>{item.name}</b><small>{item.detail}</small></span>
          </button> : <div className="clb-provider clb-static"><span><b>{item.name}</b>{item.detail && <small>{item.detail}</small>}</span></div>}
          {summary && <span className="clb-row-value">{summary}</span>}
          <button type="button" className="clb-eye" disabled={locked || item.suppressed} aria-pressed={!hidden && !item.suppressed}
            aria-label={(hidden ? "Показать " : "Скрыть ") + item.name}
            title={item.suppressed ? "Скрыто настройками панели или подключения" : hidden ? "Показать в строке" : "Скрыть из строки"}
            onClick={() => void save({ hidden: hidden ? layout!.hidden.filter(k => k !== item.key) : [...layout!.hidden, item.key] })}>
            <Icon name={hidden || item.suppressed ? "EyeOff" : "Eye"} className="size-4"/></button>
        </div>
        {account && isOpen && <AccountDetails account={account} funding={pi.funding} digits={pi.digits} stale={pi.failed}/>}
      </li>;
    })}</ol>
    {(pi.failed || failed || loadFailed || error) && <small role="status">{error || "Часть настроек недоступна. Обновите страницу."}</small>}
    {!items.length && !loadFailed && <small>{locked ? "Загрузка подключений…" : "Нет подключений"}</small>}
    {!!layout?.order.length && <button className="clb-reset" type="button" disabled={locked} onClick={() => void save({ order: [] })}>Вернуть исходный порядок</button>}
  </div>;
}
