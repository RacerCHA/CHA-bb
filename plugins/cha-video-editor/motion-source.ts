import { parse, type DefaultTreeAdapterMap as Tree } from "parse5";

export type MotionElement = Tree["element"];
export const attribute = (el: MotionElement, name: string) =>
  el.attrs.find((a) => a.name === name)?.value ?? "";
export const layerId = (el: MotionElement) =>
  attribute(el, "data-hf-id") || attribute(el, "id");
export function elements(html: string, includeTemplates = true) {
  const doc = parse(html, { sourceCodeLocationInfo: true }),
    result: MotionElement[] = [];
  function visit(node: Tree["node"]) {
    if ("tagName" in node && node.sourceCodeLocation?.startTag)
      result.push(node);
    if ("childNodes" in node) node.childNodes.forEach(visit);
    if (includeTemplates && "content" in node) visit(node.content);
  }
  visit(doc);
  return result;
}
export function escaped(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export function editRange(
  source: string,
  start: number,
  end: number,
  value: string,
) {
  return source.slice(0, start) + value + source.slice(end);
}
export function setAttr(
  source: string,
  el: MotionElement,
  name: string,
  value: string,
) {
  const tag = el.sourceCodeLocation!,
    a = tag.attrs?.[name],
    v = name + '="' + escaped(value) + '"';
  if (a) return editRange(source, a.startOffset, a.endOffset, v);
  const pos =
    tag.startTag!.endOffset -
    (source[tag.startTag!.endOffset - 2] === "/" ? 2 : 1);
  return editRange(source, pos, pos, " " + v);
}
export const readText = (el: MotionElement): string =>
  el.childNodes.map((n) => ("value" in n ? n.value : "")).join("");
export function localPath(name: string) {
  if (
    name.length > 240 ||
    !name ||
    name.startsWith("/") ||
    /[\\?#:\x00-\x1f]/.test(name) ||
    name
      .split("/")
      .some(
        (s) =>
          !s ||
          s === "." ||
          s === ".." ||
          ["__proto__", "constructor", "prototype"].includes(s),
      )
  )
    throw Error("Недопустимый путь пакета Motion");
  return name;
}
export function resolvePath(file: string, name: string) {
  const resolved = new URL(name, new URL(file, "https://composition.invalid/"));
  if (
    resolved.origin !== "https://composition.invalid" ||
    resolved.search ||
    resolved.hash
  )
    throw Error("Композиция принимает только локальные пути");
  return localPath(decodeURIComponent(resolved.pathname.slice(1)));
}
export function layerRows(files: Record<string, string>) {
  return Object.entries(files)
    .filter(([path]) => /\.html?$/i.test(path))
    .flatMap(([file, source]) => {
      const all = elements(source),
        seen = new Set<string>();
      return all
        .filter(
          (el) =>
            layerId(el) &&
            ![
              "script",
              "link",
              "style",
              "meta",
              "head",
              "html",
              "body",
            ].includes(el.tagName),
        )
        .map((el) => {
          const id = layerId(el);
          if (seen.has(id))
            throw Error("Повтор идентификатора слоя " + id + " в " + file);
          seen.add(id);
          let parent = el.parentNode;
          while (parent && !("tagName" in parent && layerId(parent)))
            parent = "parentNode" in parent ? parent.parentNode : null;
          return {
            file,
            id,
            parent: parent && "tagName" in parent ? layerId(parent) : null,
            tag: el.tagName,
            text: readText(el),
            style: attribute(el, "style"),
            startExpression: attribute(el,"data-start"),
            start: Number(attribute(el, "data-start") || 0),
            duration: Number(attribute(el, "data-duration")) || null,
            speed: Number(attribute(el, "data-playback-rate") || 1),
            mediaStart: Number(
              attribute(el, "data-media-start") ||
                attribute(el, "data-playback-start") ||
                0,
            ),
            fx:attribute(el,"data-fx-chain"),automation:attribute(el,"data-automation"),master:!!attribute(el,"data-composition-id")||(el.attrs.some(a=>a.name==="data-canvas-content") && (!!attribute(el,"data-fx-chain")||!!attribute(el,"data-automation"))),
            volume: Number(attribute(el, "data-volume") || 1),
            fadeIn: Number(attribute(el, "data-fade-in") || 0),
            fadeOut: Number(attribute(el, "data-fade-out") || 0),
            src: attribute(el, "data-composition-src") || attribute(el, "src"),
            locked: el.attrs.some((a) => a.name === "data-timeline-locked"),
            hidden: el.attrs.some(
              (a) => a.name === "hidden" || a.name === "data-hidden",
            ),
          };
        });
    });
}

// A HyperFrames fragment can be a single template with its own style/script
// siblings. Materialize the original bytes before Chrome parses the document.
export function visibleTemplate(html: string) {
  const t = elements(html).find((e) => e.tagName === "template"),
    loc = t?.sourceCodeLocation;
  if (!loc?.startTag || !loc.endTag) return html;
  const outside = html.slice(0, loc.startOffset) + html.slice(loc.endOffset);
  if (
    elements(outside, false).some((e) => !["html", "body", "head", "meta", "title", "script", "link", "style", "template"].includes(e.tagName) || e.attrs.some((a) => a.name === "data-composition-id"))
  )
    return html;
  return (
    html.slice(0, loc.startOffset) +
    html.slice(loc.startTag.endOffset, loc.endTag.startOffset) +
    html.slice(loc.endOffset)
  );
}
