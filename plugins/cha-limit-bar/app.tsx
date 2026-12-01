import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { definePluginApp, experimental_Icon as Icon, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { Connection, rpcContract } from "./server";
import type { PiAccount } from "./pi-billing";
import { connectionColors, dialogCount, fallback, percentText, remaining, severity, windowLabel } from "./display";
import { BarPopover } from "./popover";
import { useBarLayout } from "./layout";
import { BarOrder } from "./bar-order";
import { applyOrder, piKey, providerKey } from "./order";
import { PiChip, labels, accountStatus, usePiAccounts } from "./pi-accounts";
import { ModelPickerTheme } from "./model-picker";
import "./app.css";

const statusText: Record<string, string> = {
  unsupported: "Подключение не передаёт квоту в BB.",
  not_installed: "BB не обнаружил CLI провайдера.",
  unauthenticated: "Для получения квоты требуется вход.",
  expired: "Срок авторизации истёк. Войдите в аккаунт снова.",
  error: "Провайдер вернул ошибку при чтении квоты.",
};

function HistoryDetails({ history }: { history: Connection["history"] }) {
  if (!history) return <p>История BB недоступна.</p>;
  const { tokens, context } = history;
  const format = (n: number) => n.toLocaleString("ru-RU");
  return <section className="clb-history" aria-label="История провайдера в BB">
    <small>История провайдера в BB · {dialogCount(history.threads)}</small>
    {tokens !== null && <p><b>{format(tokens)} токенов</b><small>Сумма последних отчётов о расходе в сохранённых диалогах, включая архив. Учтено сессий: {history.sessions}.</small></p>}
    {context && <p><b>{context.estimated && "≈ "}{format(context.used)}{context.capacity !== null && " из " + format(context.capacity)}</b>
      <small>Токенов в контексте · {new Date(context.at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small></p>}
  </section>;
}

function Indicator({ row, color, threshold, duplicate, failed, accounts }: {
  row: Connection; color: string; threshold: number; duplicate: boolean; failed: boolean; accounts: PiAccount[] | null;
}) {
  const windows = row.windows;
  const lowest = windows.length ? Math.min(...windows.map(w => remaining(w.usedPercent))) : null;
  const state = severity(lowest, threshold);
  const name = duplicate && row.scope ? row.name + " · " + row.scope : row.name;
  const stale = failed || row.stale;
  const info = fallback(row);
  const text = lowest === null ? info.value : percentText(lowest);
  const why = statusText[row.status] ?? "Данные о лимите пока недоступны.";
  return <BarPopover name={name} color={color} level={state}
    label={[name, text, lowest === null ? info.label : "осталось", stale ? "данные устарели" : ""].filter(Boolean).join(" · ")}
    chip={<>
      <span className="clb-line"><i className="clb-dot"/><span className="clb-name">{name}</span>
        <span className="clb-value">{stale ? "≈ " : ""}{text}</span></span>
      {lowest === null ? <span className="clb-caption">{info.label}</span> :
        <span className="clb-track" aria-hidden="true"><i style={{ width: lowest + "%" }}/></span>}
    </>}>
      {row.providerId === "pi" && accounts && <div className="clb-facts">{accounts.map(a =>
        <div key={a.id}><span>{labels[a.id]}</span><b>{accountStatus[a.status]}</b></div>)}</div>}
      {row.scope && <small>{row.scope}</small>}
      {stale && <p>Обновление не удалось. Показаны последние доступные данные.</p>}
      {lowest === null ? (row.providerId !== "pi" && <p>{why}</p>) : windows.map((w, index) => {
        const value = remaining(w.usedPercent);
        const reset = w.resetsAt && new Date(w.resetsAt);
        return <div key={index} className="clb-window" data-level={severity(value, threshold)}>
          <div className="clb-line"><span>{windowLabel(w.label)}</span><b>{percentText(value)}</b></div>
          <span className="clb-track"><i style={{ width: value + "%" }}/></span>
          {reset && Number.isFinite(+reset) && <small>Сброс {reset.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small>}
        </div>;
      })}
      <HistoryDetails history={row.history}/>
  </BarPopover>;
}

type BarElement =
  | { key: string; kind: "pi"; account: PiAccount }
  | { key: string; kind: "provider"; row: Connection };

function LimitBar() {
  const { values, isLoading } = useSettings();
  const rpc = useRpc<typeof rpcContract>();
  const pi = usePiAccounts();
  const { layout } = useBarLayout();
  const visible = !isLoading && values?.visible !== false;
  const [rows, setRows] = useState<Connection[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout>;
    let last = 0;
    async function refresh() {
      if (disposed || busy || document.hidden) return;
      clearTimeout(timer);
      busy = true;
      try {
        const result = await rpc.call("connections");
        if (!disposed) { setRows(result); setFailed(false); }
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        busy = false;
        last = Date.now();
        if (!disposed) timer = setTimeout(refresh, 60000);
      }
    }
    function onVisible() {
      if (document.hidden || busy) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, Math.max(0, 60000 - (Date.now() - last)));
    }
    void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [visible, rpc]);
  if (!visible) return null;
  const all = rows ?? [];
  const colors = connectionColors(all);
  const shown = all.filter(r => values?.showUnknown !== false || r.windows.length);
  const showWallets = values?.showPiAccounts !== false && (rows === null || all.some(r => r.providerId === "pi"));
  const walletAccounts = showWallets && pi.accounts ? pi.accounts.filter(a => a.status !== "missing") : [];
  const elements: BarElement[] = [
    ...walletAccounts.map(account => ({ key: piKey(account.id), kind: "pi" as const, account })),
    ...shown.map(row => ({ key: providerKey(row.id), kind: "provider" as const, row })),
  ];
  const ordered = applyOrder(layout?.order, elements).filter(e => !layout?.hidden.includes(e.key));
  const loading = rows === null || (showWallets && pi.accounts === null);
  const emptyMessage = (failed || (showWallets && pi.failed && pi.accounts === null))
    ? "Не удалось обновить лимиты" : loading ? "Загрузка…" : elements.length ? "Все элементы скрыты" : all.length ? "Нет доступных квот" : "Нет подключений";
  return createPortal(<footer id="cha-limit-bar" data-bb-plugin-root="" data-bb-plugin="cha-limit-bar"
    aria-label="Остаток лимитов подключений" data-pulse={values?.pulse !== false}>
    <style>{`body.bb-app-shell:has(#cha-limit-bar) #root {height:calc(100% - 40px - env(safe-area-inset-bottom, 0px))}`}</style>
    <span className="clb-label"><Icon name="Gauge" className="size-4"/><span>Лимиты</span></span>
    <div className="clb-list">
      {ordered.map(element => element.kind === "pi"
        ? <PiChip key={element.key} account={element.account} failed={pi.failed} funding={pi.funding} digits={pi.digits}/>
        : <Indicator key={element.key} row={element.row} accounts={pi.accounts} color={colors.get(element.row.id)!} failed={failed}
            duplicate={all.some(other => other.id !== element.row.id && other.name === element.row.name)}
            threshold={Number(values?.yellow ?? 20)}/>)}
      {!ordered.length && <span className="clb-empty">{emptyMessage}</span>}
    </div>
    <a className="clb-setup" href="/settings/plugins/cha-limit-bar#clb-pi" title="Настройки панели лимитов" aria-label="Настройки панели лимитов"><Icon name="Settings" className="size-4"/></a>
  </footer>, document.body);
}
export default definePluginApp(app => {
  app.slots.experimental_appOverlay({ id: "model-picker-theme", component: ModelPickerTheme });
  app.slots.experimental_appOverlay({ id: "limit-bar", component: LimitBar });
  app.slots.settingsSection({ id: "element-order", title: "Элементы панели",
    description: "Потяните за рукоятку, чтобы изменить порядок. Нажмите на подключение Pi, чтобы посмотреть счёт и модели.", component: BarOrder });
});
