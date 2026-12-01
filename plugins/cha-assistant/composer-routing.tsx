import { useEffect, useState } from "react";
import {
  useBbContext,
  useBbNavigate,
  useComposer,
  useRpc,
  useSettings,
  type ComposerDraftSnapshot,
  type ComposerMention,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { UserRoundCheck } from "lucide-react";
import { toast } from "sonner";
import { contract } from "./contract";

const isAssistant = (m: ComposerMention) =>
  m.kind === "plugin" &&
  m.pluginId === "cha-assistant" &&
  m.provider === "assistant" &&
  m.id.startsWith("call-");
function marker(c: PluginComposerApi) {
  return c.draft.mentions.find(isAssistant);
}
export function withoutMarker(draft: ComposerDraftSnapshot, id: string) {
  const own = draft.mentions.find(
    (m) => isAssistant(m) && m.kind === "plugin" && m.id === id,
  );
  if (!own) return draft;
  // The toggle inserts the pill at the end, preceded by one separator when needed.
  const from = own.from;
  const to = own.to;
  return {
    text: draft.text.slice(0, from) + draft.text.slice(to),
    mentions: draft.mentions
      .filter((m) => m !== own)
      .map((m) =>
        m.from >= to
          ? { ...m, from: m.from - (to - from), to: m.to - (to - from) }
          : m,
      ),
  };
}
const tracked = new Map<string, { key: string; dispose: () => void }>();
// BB remembers the project picker independently of a one-message mention.
type PickerReturn = { token: string; project: string };
const returnKey = "cha-assistant-new-chat-return";
let cachedReturn: PickerReturn | null = null;
function newChatReturn(): PickerReturn | null {
  try {
    const raw = sessionStorage.getItem(returnKey);
    if (!raw) return cachedReturn;
    const route = JSON.parse(raw);
    return typeof route.token === "string" && typeof route.project === "string"
      ? route
      : null;
  } catch {
    return cachedReturn;
  }
}
export function rememberNewChatReturn(route: PickerReturn | null) {
  cachedReturn = route;
  try {
    if (route) sessionStorage.setItem(returnKey, JSON.stringify(route));
    else sessionStorage.removeItem(returnKey);
  } catch {}
}
function AssistantToggle({ compact }: { compact: boolean }) {
  const composer = useComposer(),
    nav = useBbNavigate(),
    context = useBbContext(),
    rpc = useRpc<typeof contract>(),
    settings = useSettings();
  const dest = settings.values?.workspace;
  const [busy, setBusy] = useState(false);
  const own = marker(composer),
    token = own?.kind === "plugin" ? own.id : null;
  const origin =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const shown = compact === (composer.layout === "compact");
  function track(id: string) {
    const binding = tracked.get(id);
    if (!origin || binding?.key === composer.key) return;
    binding?.dispose();
    const sourcePath = window.location.pathname;
    const dispose = composer.onSubmitted(() => {
      tracked.get(id)?.dispose();
      if (context.projectId === dest) return;
      void (async () => {
        for (const delay of [0, 300, 1000, 2500, 5000, 10000]) {
          if (delay) await new Promise((r) => setTimeout(r, delay));
          const receipt = await rpc.call("submitMarked", { origin, token: id });
          if (!receipt) continue;
          if (receipt.job?.status === "error") throw Error(receipt.job.result);
          if (
            receipt.redirect &&
            receipt.job?.thread &&
            window.location.pathname === sourcePath
          )
            nav.toThread(receipt.job.thread);
          return;
        }
      })().catch((e) =>
        toast.error(e instanceof Error ? e.message : String(e)),
      );
    });
    tracked.set(id, {
      key: composer.key,
      dispose() {
        dispose();
        tracked.delete(id);
      },
    });
  }
  useEffect(() => {
    if (shown && token) track(token);
  }, [shown, token, origin]);
  useEffect(() => {
    if (
      !shown ||
      origin ||
      !dest ||
      token ||
      !composer.selection?.projectId ||
      composer.isSubmitting
    )
      return;
    const route = newChatReturn();
    if (!route) return;
    const timer = window.setTimeout(() => {
      if (
        composer.isSubmitting ||
        marker(composer) ||
        composer.scope.kind !== "new-thread" ||
        !composer.selection?.projectId
      )
        return;
      if (composer.selection.projectId !== dest) {
        rememberNewChatReturn(null);
        return;
      }
      void composer
        .setSelection({ projectId: route.project })
        .then(() => rememberNewChatReturn(null))
        .catch(() => {});
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    shown,
    origin,
    token,
    dest,
    composer.key,
    composer.selection?.projectId,
    composer.isSubmitting,
  ]);
  if (!shown) return null;
  const title = token
    ? "Отменить вызов ассистента"
    : "Поручить следующее сообщение ассистенту";
  async function toggle() {
    if (busy || typeof dest !== "string") return;
    setBusy(true);
    try {
      if (token) {
        composer.replace((d) => withoutMarker(d, token));
        tracked.get(token)?.dispose();
        const route = newChatReturn();
        const prev = route?.token === token ? route.project : null;
        if (
          prev &&
          composer.scope.kind === "new-thread" &&
          composer.selection?.projectId === dest
        )
          await composer.setSelection({ projectId: prev });
        if (prev) rememberNewChatReturn(null);
      } else {
        const next = "call-" + crypto.randomUUID();
        composer.insert(
          [{ provider: "assistant", id: next, label: "Ассистент" }],
          { at: "end" },
        );
        track(next);
        if (
          composer.scope.kind === "new-thread" &&
          composer.selection?.projectId !== dest
        ) {
          rememberNewChatReturn({
            token: next,
            project: composer.selection?.projectId || "proj_personal",
          });
          try {
            await composer.setSelection({ projectId: dest });
          } catch (e) {
            tracked.get(next)?.dispose();
            composer.replace((d) => withoutMarker(d, next));
            rememberNewChatReturn(null);
            throw e;
          }
        }
      }
      composer.focus();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="pa-assistant-toggle"
      aria-label={title}
      title={title}
      aria-pressed={!!token}
      disabled={busy || !dest}
      onClick={() => void toggle()}
    >
      <UserRoundCheck aria-hidden size={17} />
    </button>
  );
}
export const ComposerAssistant = () => <AssistantToggle compact={false} />;
export const CompactAssistant = () => <AssistantToggle compact />;
