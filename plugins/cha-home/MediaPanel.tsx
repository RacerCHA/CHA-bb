import { useState, type CSSProperties } from "react";
import {
  experimental_useRpcQuery as useQuery,
  useRpc,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { useAppCatalog } from "./navigation";
import { contract } from "./contract";
import { brandPaths } from "./brand-icons";
import {
  platformId,
  networks,
} from "./platforms";

const dateLabel = (time: number) =>
  new Date(time).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
export function MediaPanel() {
  const catalog = useAppCatalog();
  const publisher = catalog?.items.find(i => i.id === "cha-publisher/calendar" && !i.isDisabled);
  const q = useQuery({ contract, method: "socials", input: {} });
  const rpc = useRpc<typeof contract>(),
    nav = useBbNavigate();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function refresh() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await rpc.call("syncSocials", {});
      await q.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка подключения");
    } finally {
      setBusy(false);
    }
  }
  const rows = q.data ?? [];
  return (
    <section className="cha-media">
      <header className="cha-app-head">
        <h2>Медиа</h2>
        {publisher && <button className="cha-link" onClick={() => catalog?.actions.activate(publisher.id,{target:"current"})}>Публикации ↗</button>}
        <button
          className="cha-link"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {busy ? "Обновляем…" : "Обновить ↻"}
        </button>
      </header>
      <div className="cha-social-grid">
        {platformId.options.map((p) => {
          const network = networks[p];
          const row = rows.find((r) => r.platform === p);
          return (
            <article
              key={p}
              className="cha-social"
              data-platform={p}
              style={{ "--network": network.color } as CSSProperties}
            >
              <header>
                <button
                  className="cha-network"
                  disabled={!network.url}
                  title={network.name + " · " + network.handle}
                  onClick={() => nav.openUrl(network.url)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="currentColor" d={brandPaths[p]} />
                  </svg>
                  <strong>{network.name}</strong>
                </button>
              </header>
              <dl>
                <div>
                  <dt>Подписчики</dt>
                  <dd
                    title={
                      row?.checked
                        ? "Обновлено " + dateLabel(row.checked)
                        : "Счётчик пока недоступен"
                    }
                  >
                    {network.handle ? (row?.followers ?? (row?.attempted ? "—" : "…")) : "—"}
                  </dd>
                </div>
              </dl>
            </article>
          );
        })}
      </div>
      {(error || q.error) && (
        <p role="alert">{error || "Не удалось загрузить статистику."}</p>
      )}
    </section>
  );
}
