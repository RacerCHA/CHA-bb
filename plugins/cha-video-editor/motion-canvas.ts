import * as css from "css-tree";
import { parseHTML } from "linkedom";
import {
  canvasStyleRewriter,
  compositionCanvasSource,
  type CanvasFit,
  type CanvasRatio,
} from "./vendor/openmotion/packages/edit-core/composition-canvas.ts";
import {
  elements,
  attribute,
  setAttr,
  visibleTemplate,
} from "./motion-source.ts";
import type { MotionDocument } from "./motion-schema.ts";
const rewriteStyles = canvasStyleRewriter(
  css as unknown as Parameters<typeof canvasStyleRewriter>[0],
);
export function reframeMotion(
  doc: MotionDocument,
  ratio: CanvasRatio,
  fit: CanvasFit,
) {
  const original = doc.files[doc.entry],
    flat = visibleTemplate(original);
  const loc =
    original !== flat
      ? elements(original).find((e) => e.tagName === "template")
          ?.sourceCodeLocation
      : null;
  const open = "<!--cha-motion-reframe-template-start-->",
    close = "<!--cha-motion-reframe-template-end-->";
  let html =
    loc?.startTag && loc.endTag
      ? original.slice(0, loc.startOffset) +
        open +
        original.slice(loc.startTag.endOffset, loc.endTag.startOffset) +
        close +
        original.slice(loc.endOffset)
      : original;
  for (const key of ["width", "height"] as const) {
    const root = elements(html).find((e) =>
      attribute(e, "data-composition-id"),
    );
    if (!root) throw Error("Для пресета требуется корень data-composition-id");
    if (!attribute(root, "data-" + key))
      html = setAttr(html, root, "data-" + key, String(doc[key]));
  }
  const result = compositionCanvasSource(
    html,
    { parseHTML, rewriteStyles },
    { ratio, fit },
  );
  // The format writer wraps the authored root so CSS selectors and GSAP keep
  // their targets. Sound buses belong to the new composition root in portable HTML.
  const { document } = parseHTML(result.content);
  const wrapper = document.querySelector("[data-composition-id]");
  const authored = wrapper?.querySelector("[data-canvas-content]");
  if (wrapper && authored) {
    if (!wrapper.id && !wrapper.getAttribute("data-hf-id")) {
      let id = "cha-motion-master",
        index = 2;
      while (
        document.getElementById(id) ||
        [...document.querySelectorAll("[data-hf-id]")].some(
          (e) => e.getAttribute("data-hf-id") === id,
        )
      )
        id = "cha-motion-master-" + index++;
      wrapper.id = id;
    }
    for (const key of ["data-fx-chain", "data-automation", "data-volume"]) {
      if (!wrapper.hasAttribute(key) && authored.hasAttribute(key)) {
        wrapper.setAttribute(key, authored.getAttribute(key)!);
        authored.removeAttribute(key);
      }
    }
  }
  const content = document.toString();
  if (!loc?.startTag || !loc.endTag) return content;
  return content
    .replace(open, () =>
      original.slice(loc.startOffset, loc.startTag!.endOffset),
    )
    .replace(close, () =>
      original.slice(loc.endTag!.startOffset, loc.endOffset),
    );
}
