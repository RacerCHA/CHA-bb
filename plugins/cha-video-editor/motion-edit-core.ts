import { projectEditInputs } from "./vendor/openmotion/packages/edit-core/project-inputs.ts";
import { z } from "zod";
import { commandSchemas } from "./vendor/openmotion/packages/edit-core/schema.ts";
import {
  applyProjectEdit,
  type CompositionEdit,
} from "./vendor/openmotion/packages/edit-core/commands.ts";
import { stampHfIdsInPlace } from "@hyperframes/parsers/hf-ids";
import { elements, attribute, setAttr, localPath } from "./motion-source.ts";
import type { MotionDocument } from "./motion-schema.ts";

// OpenMotion's schemas and handlers are pinned together. Only the checked-in
// snapshot is exposed to the upstream resolver. It never accesses the filesystem.
export const editCoreKinds = commandSchemas.map(
  (schema) => (schema.properties.kind as { enum: string[] }).enum[0],
);
const parsers = new Map(
  commandSchemas.map((schema, i) => [
    editCoreKinds[i],
    z.fromJSONSchema(
      schema as unknown as Parameters<typeof z.fromJSONSchema>[0],
    ),
  ]),
);
export const editCoreCommandSchema = z
  .object({ kind: z.enum(editCoreKinds as [string, ...string[]]) })
  .catchall(z.json())
  .superRefine((value, ctx) => {
    const parsed = parsers.get(value.kind)!.safeParse(value);
    if (!parsed.success)
      ctx.addIssue({ code: "custom", message: parsed.error.message });
  });
export function editCoreDefinition(kind?: string) {
  return kind ? commandSchemas[editCoreKinds.indexOf(kind)] : editCoreKinds;
}
function stampStableIds(html: string) {
  const nodes = elements(html),
    used = new Set(
      nodes.map((el) => attribute(el, "data-hf-id")).filter(Boolean),
    );
  for (const el of nodes.reverse()) {
    const id = attribute(el, "id");
    if (!id || attribute(el, "data-hf-id") || used.has(id)) continue;
    used.add(id);
    html = setAttr(html, el, "data-hf-id", id);
  }
  return stampHfIdsInPlace(html);
}
export async function applyEditCore(doc: MotionDocument, requested: unknown[]) {
  const files = new Map(Object.entries(doc.files)),
    changes: Record<string, string> = {};
  const batch = requested.map(
    (value) => editCoreCommandSchema.parse(value) as unknown as CompositionEdit,
  );
  const plan = projectEditInputs({ kind: "batch", commands: batch });
  for (const [path, kind] of plan.requested) {
    localPath(path);
    if (
      (kind === "text" && !files.has(path)) ||
      (kind === "asset" &&
        !files.has(path) &&
        !Object.hasOwn(doc.assets, path) &&
        !Object.hasOwn(doc.embedded ?? {}, path))
    )
      throw Error("Файл команды отсутствует: " + path);
  }
  for (const cmd of plan.commands) {
    const file = localPath(cmd.compositionPath);
    if (cmd.kind !== "setBeatGrid" && !files.has(file))
      throw Error("Файл команды отсутствует: " + file);
    if ("assetPath" in cmd) {
      const key = localPath(cmd.assetPath);
      if (!(key in doc.assets || key in (doc.embedded ?? {}) || files.has(key)))
        throw Error("Неизвестный ассет: " + key);
    }
    const before = files.get(file) ?? "";
    const html = /\.html?$/i.test(file);
    const result = await applyProjectEdit(
      html ? stampStableIds(before) : before,
      cmd,
      files,
    );
    if (result.content !== before) {
      const after = html ? stampHfIdsInPlace(result.content) : result.content;
      files.set(file, after);
      changes[file] = after;
    }
  }
  return changes;
}
