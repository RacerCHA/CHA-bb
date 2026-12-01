import { createHash } from "node:crypto";
import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { approved, immutableDraft } from "./contract";

export function assistantOnly(caller: { kind: string; pluginId?: string }) {
  if (caller.kind !== "plugin" || caller.pluginId !== "cha-assistant")
    throw new experimental_PluginRpcRefusal({
      code: "forbidden",
      message: "Доступ разрешён только серверу cha-assistant.",
    });
}
export function verifyApproved(
  input: z.infer<typeof approved>,
  raw: unknown,
  owner: string,
) {
  const draft = immutableDraft.parse(raw);
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        draft.channel,
        draft.account,
        draft.recipient,
        draft.label,
        draft.subject,
        draft.body,
        draft.files,
        ...(draft.signature ? [draft.signature] : []),
      ]),
    )
    .digest("hex");
  if (
    !owner ||
    draft.account !== owner ||
    draft.id !== input.draftId ||
    draft.digest !== digest ||
    input.digest !== digest
  )
    throw Error("Аккаунт или содержимое утверждённого черновика изменились.");
  return draft;
}
