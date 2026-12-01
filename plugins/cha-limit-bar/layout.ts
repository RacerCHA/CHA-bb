import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { BarLayout, rpcContract } from "./server";

export function useBarLayout() {
  const rpc = useRpc<typeof rpcContract>();
  const [layout, setLayout] = useState<BarLayout>();
  const newest = useRef(0);
  const accept = useCallback((next: BarLayout) => {
    if (next.revision < newest.current) return;
    newest.current = next.revision;
    setLayout(next);
  }, []);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    try { accept(await rpc.call("barLayout")); setFailed(false); }
    catch { setFailed(true); }
  }, [rpc, accept]);
  useRealtime("bar-layout", () => { void refresh(); });
  useEffect(() => {
    void refresh();
    const onFocus = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => document.removeEventListener("visibilitychange", onFocus);
  }, [refresh]);
  return { layout, failed, accept, refresh };
}
