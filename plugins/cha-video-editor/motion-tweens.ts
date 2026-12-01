import { parseGsapScriptAcorn } from "@hyperframes/parsers/gsap-parser-acorn";
import {
  updateAnimationInScript,
  copyAnimationsInScript,
  removeAnimationFromScript,
} from "@hyperframes/parsers/gsap-writer-acorn";
import { attribute, elements, editRange } from "./motion-source.ts";
export type TweenPatch = {
  duration?: number;
  ease?: string;
  position?: number;
};
function scripts(file: string, source: string) {
  if (/\.m?js$/i.test(file) && !/(^|\/)gsap[^/]*\.js$/i.test(file))
    return [{ start: 0, end: source.length }];
  if (!/\.html?$/i.test(file)) return [];
  return elements(source)
    .filter(
      (e) =>
        e.tagName === "script" &&
        !attribute(e, "src") &&
        (!attribute(e, "type") ||
          /javascript|module/.test(attribute(e, "type"))),
    )
    .map((e) => ({
      start: e.sourceCodeLocation!.startTag!.endOffset,
      end: e.sourceCodeLocation!.endTag!.startOffset,
    }));
}
export function readTweens(files: Record<string, string>) {
  return Object.entries(files).flatMap(([file, source]) =>
    scripts(file, source).flatMap(({ start, end }, block) => {
      const js = source.slice(start, end);
      if (!js.includes("gsap")) return [];
      try {
        return parseGsapScriptAcorn(js)
          .animations.slice(0, 500)
          .map((a) => ({
            id: a.id,
            file,
            block,
            selector: a.targetSelector,
            method: a.method,
            duration: a.duration,
            ease: a.ease,
            start: a.resolvedStart ?? a.position,
            unresolved: !!(a.durationUnresolved || a.hasUnresolvedSelector),
            properties: a.properties,
          }));
      } catch {
        return [];
      }
    }),
  );
}
export function patchTween(
  source: string,
  file: string,
  block: number,
  id: string,
  patch: TweenPatch,
) {
  const s = scripts(file, source)[block];
  if (!s) throw Error("GSAP-блок отсутствует");
  const code = source.slice(s.start, s.end);
  if (!parseGsapScriptAcorn(code).animations.some((a) => a.id === id))
    throw Error("GSAP-анимация отсутствует");
  return editRange(
    source,
    s.start,
    s.end,
    updateAnimationInScript(code, id, patch),
  );
}
export function cloneTweens(
  source: string,
  file: string,
  from: string,
  to?: string,
) {
  for (const { start, end } of scripts(file, source).reverse()) {
    let code = source.slice(start, end);
    if (!code.includes("gsap")) continue;
    if (to) code = copyAnimationsInScript(code, "#" + from, "#" + to, 0);
    else {
      for (const a of parseGsapScriptAcorn(code).animations.reverse())
        if (a.targetSelector === "#" + from)
          code = removeAnimationFromScript(code, a.id);
    }
    source = editRange(source, start, end, code);
  }
  return source;
}
