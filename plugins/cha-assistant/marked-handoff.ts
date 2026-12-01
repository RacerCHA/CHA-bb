import type {
  BbPluginApi,
  MessageDispatchHookContext,
} from "@get-bb/plugin-sdk";
import type { DB } from "./db";
type Input = MessageDispatchHookContext["input"]["blocks"][number];
export const callToken =
  /^call-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function markedHandoffs(
  bb: BbPluginApi,
  db: DB,
  workspace: () => string | null,
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS marked_handoffs (origin TEXT,token TEXT,project TEXT,body TEXT,files TEXT,created INTEGER,PRIMARY KEY(origin,token))",
  );
  function capture(ctx: MessageDispatchHookContext) {
    if (
      ctx.initiator !== "user" ||
      ctx.senderThreadId ||
      ctx.originPluginId ||
      ctx.project.id === workspace()
    )
      return;
    // A drained batch can contain unrelated messages. Inspect each accepted draft separately.
    function remember(blocks: readonly Input[]) {
      const textBlocks = blocks.filter(
        (b) => b.type === "text" && b.visibility !== "agent-only",
      );
      const tokens = new Set<string>();
      const lines: string[] = [];
      for (const block of textBlocks) {
        if (block.type !== "text") continue;
        let value = block.text;
        for (const m of [...block.mentions].sort((a, b) => b.start - a.start)) {
          if (
            m.resource.kind !== "plugin" ||
            m.resource.pluginId !== bb.pluginId
          )
            continue;
          const [provider, token] = m.resource.itemId.split(":");
          if (provider === "assistant" && callToken.test(token || "")) {
            tokens.add(token);
            value = value.slice(0, m.start) + value.slice(m.end);
          }
        }
        if (value.trim()) lines.push(value.trim());
      }
      if (!tokens.size) return;
      const files = blocks
        .filter((b) => b.type !== "text" && b.visibility !== "agent-only")
        .map((b) =>
          (b.type === "localFile" || b.type === "localImage") &&
          !b.hostId &&
          !b.sourceProjectId
            ? { ...b, sourceProjectId: ctx.project.id }
            : b,
        );
      for (const token of tokens)
        db.prepare(
          "INSERT OR REPLACE INTO marked_handoffs VALUES(?,?,?,?,?,?)",
        ).run(
          ctx.thread.id,
          token,
          ctx.project.id,
          lines.join("\n"),
          JSON.stringify(files),
          Date.now(),
        );
      db.prepare("DELETE FROM marked_handoffs WHERE created < ?").run(
        Date.now() - 30 * 86400000,
      );
    }
    if (ctx.queuedMessages.length) {
      for (const row of ctx.queuedMessages)
        if (row.initiator === "user") remember(row.content);
    } else remember(ctx.input.blocks);
  }
  function read(origin: string, token: string) {
    const row = db
      .prepare(
        "SELECT project,body,files FROM marked_handoffs WHERE origin=? AND token=?",
      )
      .get(origin, token) as
      { project: string; body: string; files: string } | undefined;
    return row && { ...row, files: JSON.parse(row.files) as Input[] };
  }
  return { read, capture };
}
