import { parseHTML } from "linkedom/worker";
import { parseStartExpression } from "@hyperframes/parsers/composition-contract";
import { createRuntimeStartTimeResolver } from "@hyperframes/core/runtime/start-resolver";
import { attribute, elements, setAttr } from "./motion-source.ts";

// Keep stable editing offsets and the original named references in the saved file.
// Only ephemeral playback/inspection copies receive resolved local seconds.
export function resolveMotionStarts(
  html: string,
  natural?: (source: string) => number | undefined,
) {
  if (!/data-start\s*=\s*["']?\s*[a-zA-Z_]/i.test(html)) return html;
  const named = elements(html).filter(
    (e) =>
      parseStartExpression(attribute(e, "data-start"))?.kind === "reference",
  );
  if (!named.length) return html;
  let marked = html;
  for (let i = named.length - 1; i >= 0; i--)
    marked = setAttr(marked, named[i], "data-cha-start-index", String(i));
  const { document: doc } = parseHTML(marked);
  for (const e of doc.querySelectorAll("video,audio")) {
    const src =
      e.getAttribute("src") ||
      e.querySelector("source")?.getAttribute("src") ||
      "";
    const length =
      natural?.(src) ?? Number(e.getAttribute("data-source-duration"));
    if (length > 0)
      Object.defineProperty(e, "duration", {
        value: length,
        configurable: true,
      });
  }
  const r = createRuntimeStartTimeResolver({
    documentRef: doc as unknown as Document,
    includeAuthoredTimingAttrs: true,
  });
  for (let i = named.length - 1; i >= 0; i--) {
    const el = doc.querySelector(
      '[data-cha-start-index="' + i + '"]',
    ) as unknown as Element | null;
    if (!el) continue;
    const start =
      r.resolveStartForElement(el) - r.resolveHostStartForElement(el);
    html = setAttr(html, named[i], "data-start", String(start));
  }
  return html;
}
