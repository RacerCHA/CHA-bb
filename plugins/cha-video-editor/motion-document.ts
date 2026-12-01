import {writeMotionCaptions} from "./motion-captions.ts";
import {parseAutomation} from "@hyperframes/core/audio-automation";
import {parseAudioFxChain} from "@hyperframes/core/audio-fx";
import {parseStartExpression} from "@hyperframes/parsers/composition-contract";
import {resolveMotionStarts} from "./motion-start.ts";
import { recordedBeats } from "./motion-beats.ts";
import {
  compositionVariableValues,
  setBlockParameter,
} from "./vendor/openmotion/composition-variable.ts";
import {
  fontFamilyFromAssetPath,
  importedFontFaceCss,
} from "./vendor/openmotion/font-asset.ts";
import { patchTween, readTweens, cloneTweens } from "./motion-tweens.ts";
import type { Clip, Timeline, Media } from "./model.ts";
import {
  motionDocumentSchema,
  type MotionDocument,
  type MotionOperation,
  type MotionCommand,
  type MotionKey,
} from "./motion-schema.ts";
export {
  motionDocumentSchema,
  motionOperationSchema,
  type MotionDocument,
  type MotionOperation,
  type MotionCommand,
  type MotionKey,
} from "./motion-schema.ts";
import {
  attribute,
  editRange,
  elements,
  escaped,
  layerId,
  layerRows,
  localPath,
  readText,
  resolvePath,
  setAttr,
  type MotionElement,
} from "./motion-source.ts";
import {
  addUserBeat,
  mergeUserBeats,
  moveUserBeat,
  removeUserBeat,
  type BeatEditState,
} from "./vendor/openmotion/beat-grid.ts";

export const initialMotionHTML =
  '<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>:root{--accent:#77edbb}body{margin:0;font-family:Arial,sans-serif}#stage{position:absolute;inset:0;overflow:hidden}#title{position:absolute;left:8%;top:66%;font-size:8vh;font-weight:700;color:var(--accent)}</style></head><body><main id="stage" data-composition-id="main"><div id="title">Заголовок</div></main></body></html>';
function validate(doc: MotionDocument) {
  motionDocumentSchema.parse(doc);
  const paths = [
    ...Object.keys(doc.files),
    ...Object.keys(doc.assets),
    ...Object.keys(doc.embedded ?? {}),
  ];
  paths.forEach(localPath);
  if (
    Object.values(doc.embedded ?? {}).reduce((n, s) => n + s.length, 0) >
    12 * 1024 * 1024
  )
    throw Error("Встроенные ресурсы Motion превышают 9 МБ");
  if (
    paths.length > 180 ||
    Object.values(doc.files).reduce((n, s) => n + s.length, 0) > 1_800_000 ||
    !doc.files[doc.entry] ||
    !/[.]html?$/i.test(doc.entry)
  )
    throw Error("Проверьте входной HTML и размер пакета Motion");
  if (new Set(paths).size !== paths.length)
    throw Error("Файл и медиаресурс имеют одинаковый путь");
  if (
    (doc.history ?? []).reduce(
      (n, h) =>
        n +
        Object.values(h.before).reduce<number>(
          (v, s) => v + (s?.length ?? 0),
          0,
        ),
      0,
    ) > 2_000_000
  )
    throw Error("Слишком большая история исходников");
  const graph = new Map<string, string[]>();
  for (const [file, html] of Object.entries(doc.files).filter(([f]) =>
    /[.]html?$/i.test(f),
  )) {
    const refs = elements(html)
      .map((el) => attribute(el, "data-composition-src"))
      .filter(Boolean)
      .map((s) => resolvePath(file, s));
    for (const ref of refs)
      if (!doc.files[ref])
        throw Error("Отсутствует вложенная композиция " + ref);
    graph.set(file, refs);
  }
  function visit(file: string, stack: string[]) {
    if (stack.includes(file) || stack.length > 12)
      throw Error("Цикл или слишком большая глубина вложенных Motion-сцен");
    for (const next of graph.get(file) ?? []) visit(next, [...stack, file]);
  }
  for (const file of graph.keys()) visit(file, []);
  if (layerRows(doc.files).length > 1500)
    throw Error("Слишком много слоёв Motion");
  return doc;
}
export function makeMotionDocument(
  input: Pick<MotionDocument, "width" | "height" | "durationFrames"> &
    Partial<Pick<MotionDocument, "entry" | "files" | "assets" | "embedded">>,
): MotionDocument {
  return validate({
    format: "hyperframes",
    version: 1,
    entry: input.entry ?? "index.html",
    files: { ...(input.files ?? { "index.html": initialMotionHTML }) },
    assets: { ...input.assets },
    ...(input.embedded ? { embedded: { ...input.embedded } } : {}),
    width: input.width,
    height: input.height,
    durationFrames: input.durationFrames,
  });
}
function rootEl(source: string) {
  const all = elements(source);
  return (
    all.find((el) => el.attrs.some((a) => a.name === "data-composition-id")) ??
    all.find((el) => el.tagName === "body") ??
    all[0]
  );
}
function json<T>(el: MotionElement | undefined, name: string, otherwise: T): T {
  const v = el && attribute(el, name);
  return v ? JSON.parse(v) : otherwise;
}
export function readMotion(input: Clip | MotionDocument, fps = 24) {
  const doc = "format" in input ? input : input.motion;
  if (!doc) return;
  const ids = new Map(
    Object.entries(doc.files)
      .filter(([f]) => /\.html?$/i.test(f))
      .map(([f, s]) => [f, new Map(elements(s).map((e) => [layerId(e), e]))]),
  );
  const layers = layerRows(Object.fromEntries(Object.entries(doc.files).map(([key,value])=>[key,/\.html?$/i.test(key)?resolveMotionStarts(value):value]))).map((row) => {
    const el = ids.get(row.file)?.get(row.id);
    if(el)row.startExpression=attribute(el,"data-start");
    return { ...row, keys: json<MotionKey[]>(el, "data-cha-keys", []) };
  });
  const variables: Record<string, string> = Object.create(null);
  for (const source of Object.values(doc.files))
    for (const m of source.matchAll(
      /(--[a-zA-Z0-9_-]+)\s*:\s*([^;}"'<]+)\s*[;}"]/g,
    ))
      variables[m[1]] = m[2].trim();
  for (const [file, source] of Object.entries(doc.files))
    if (/\.html?$/i.test(file))
      for (const [name, val] of compositionVariableValues(source) ?? [])
        variables[name] = val;
  const root = rootEl(doc.files[doc.entry]),
    edits = json<BeatEditState | null>(root, "data-cha-beats", null);
  const detected = recordedBeats(doc, fps);
  return {
    ...doc,
    layers,
    variables,
    tweens: readTweens(doc.files),
    beats: mergeUserBeats(detected.times, detected.strengths, edits, doc.entry)
      .times,
  };
}
function changeAttr(html: string, id: string, name: string, value: string) {
  const el = elements(html).find((e) => layerId(e) === id);
  if (!el) throw Error("Слой не найден: " + id);
  return setAttr(html, el, name, value);
}
function checkedId(value: string) {
  if (!/^[\w-]+$/.test(value))
    throw Error("Для нового слоя нужен стабильный латинский ID");
  return value;
}
function writeStyle(
  html: string,
  el: MotionElement,
  property: string,
  value: string,
) {
  if (/[;{}]/.test(value)) throw Error("Введите одно CSS-значение");
  const old = attribute(el, "style").trim().replace(/;+$/, "");
  return setAttr(
    html,
    el,
    "style",
    (old ? old + ";" : "") + property + ":" + value + ";",
  );
}
function copyLayer(
  doc: MotionDocument,
  file: string,
  sourceFile: string,
  id: string,
  newId: string,
) {
  checkedId(newId);
  const original = doc.files[sourceFile],
    el = elements(original).find((e) => layerId(e) === id),
    target = doc.files[file];
  if (!el?.sourceCodeLocation) throw Error("Исходный слой буфера отсутствует");
  if (elements(target).some((e) => layerId(e) === newId))
    throw Error("ID нового слоя занят");
  const loc = el.sourceCodeLocation,
    chunk = original.slice(loc.startOffset, loc.endOffset);
  let copy = chunk;
  const members = elements(chunk)
    .filter((e) => layerId(e))
    .reverse();
  // Span offsets refer to the untouched fragment; patch it from the end.
  for (const node of members) {
    const v = layerId(node) === id ? newId : newId + "-" + layerId(node),
      positions = node.sourceCodeLocation!.attrs ?? {};
    for (const a of ["id", "data-hf-id"]
      .map((k) => ({ name: k, loc: positions[k] }))
      .filter((a) => a.loc)
      .sort((a, b) => b.loc.startOffset - a.loc.startOffset))
      copy = editRange(
        copy,
        a.loc.startOffset,
        a.loc.endOffset,
        a.name + '="' + escaped(v) + '"',
      );
  }
  const at =
    file === sourceFile
      ? loc.endOffset
      : rootEl(target)?.sourceCodeLocation?.endTag?.startOffset;
  if (at === undefined) throw Error("Невозможно вставить слой");
  return editRange(target, at, at, copy);
}
function applyCommand(
  doc: MotionDocument,
  cmd: MotionCommand,
  fps: number,
  media: Media[],
) {
  const file = cmd.file ?? doc.entry;
  let html = doc.files[file];
  if (html === undefined) throw Error("Файл Motion не найден");
  const root = rootEl(html),
    all = elements(html),
    el = "layer" in cmd ? all.find((e) => layerId(e) === cmd.layer) : undefined;
  if(cmd.kind==="captionSource"){doc.files[file]=writeMotionCaptions(doc,cmd,fps);return;}
  if (cmd.kind === "tween") {
    doc.files[file] = patchTween(html, file, cmd.block, cmd.id, cmd.patch);
    return;
  }
  if (cmd.kind === "font") {
    const path = resolvePath(file, cmd.path);
    if (cmd.media) {
      if (!media.some((m) => m.id === cmd.media))
        throw Error("Шрифт не привязан");
      doc.assets[path] = cmd.media;
    }
    if (!doc.assets[path] && !doc.files[path] && !doc.embedded?.[path])
      throw Error("Файл шрифта отсутствует");
    const family = cmd.family ?? fontFamilyFromAssetPath(path),
      style = importedFontFaceCss({ family, path, url: cmd.path });
    const at =
      all.find((e) => e.tagName === "head")?.sourceCodeLocation?.endTag
        ?.startOffset ?? 0;
    doc.files[file] = editRange(html, at, at, "<style>" + style + "</style>");
    return;
  }
  if (cmd.kind === "copy") {
    doc.files[file] = copyLayer(
      doc,
      file,
      cmd.sourceFile ?? file,
      cmd.layer,
      cmd.newId,
    );
    if (!cmd.sourceFile || cmd.sourceFile === file)
      doc.files[file] = cloneTweens(
        doc.files[file],
        file,
        cmd.layer,
        cmd.newId,
      );
    return;
  }
  if (cmd.kind === "variable") {
    if (!root) throw Error("Нет корневого элемента");
    const declared = compositionVariableValues(html, [cmd.name]);
    if (declared?.has(cmd.name) || !cmd.name.startsWith("--"))
      doc.files[file] = setBlockParameter(html, cmd.name, cmd.value, file);
    else doc.files[file] = writeStyle(html, root, cmd.name, cmd.value);
    return;
  }
  if (cmd.kind === "beat") {
    if (!root) throw Error("Нет корневого элемента");
    const prev = json<BeatEditState | null>(root, "data-cha-beats", null),
      b = { time: (cmd.to ?? cmd.frame) / fps, strength: cmd.strength ?? 1 };
    const detected = recordedBeats(doc, fps).times;
    const state = cmd.remove
      ? removeUserBeat(prev, file, detected, cmd.frame / fps)
      : cmd.to === undefined
        ? addUserBeat(prev, file, b, detected)
        : moveUserBeat(prev, file, detected, cmd.frame / fps, b);
    doc.files[file] = setAttr(
      html,
      root,
      "data-cha-beats",
      JSON.stringify(state),
    );
    return;
  }
  if (cmd.kind === "add") {
    checkedId(cmd.layer);
    if (el) throw Error("ID слоя занят");
    const parent = cmd.parent
        ? all.find((e) => layerId(e) === cmd.parent)
        : root,
      at = parent?.sourceCodeLocation?.endTag?.startOffset;
    if (
      at === undefined ||
      parent?.attrs.some((a) => a.name === "data-timeline-locked")
    )
      throw Error("Нельзя вставить в этот контейнер");
    doc.files[file] = editRange(
      html,
      at,
      at,
      "<" +
        cmd.tag +
        ' id="' +
        escaped(cmd.layer) +
        '" style="' +
        escaped(cmd.style ?? "") +
        '">' +
        (cmd.tag === "img"
          ? ""
          : escaped(cmd.text ?? "") + "</" + cmd.tag + ">"),
    );
    return;
  }
  if (!el?.sourceCodeLocation) throw Error("Слой отсутствует");
  const loc = el.sourceCodeLocation;
  if (
    el.attrs.some((a) => a.name === "data-timeline-locked") &&
    !(cmd.kind === "toggle" && cmd.property === "locked")
  )
    throw Error("Слой заблокирован");
  if (cmd.kind === "style")
    html = writeStyle(html, el, cmd.property, cmd.value);
  if (cmd.kind === "text") {
    if (el.childNodes.some((n) => "tagName" in n) || !loc.endTag)
      throw Error("Выберите текстовый лист дерева");
    html = editRange(
      html,
      loc.startTag!.endOffset,
      loc.endTag.startOffset,
      escaped(cmd.value),
    );
  }
  if(cmd.kind==="sound"){
    if(!["audio","video","hf-audio-group"].includes(el.tagName) && !attribute(el,"data-composition-id") && !el.attrs.some(a=>a.name==="data-canvas-content"))throw Error("Выберите звуковой слой, группу или мастер");
    if(cmd.fx!==undefined){parseAudioFxChain(cmd.fx);html=changeAttr(html,cmd.layer,"data-fx-chain",cmd.fx)}
    if(cmd.automation!==undefined){parseAutomation(cmd.automation);html=changeAttr(html,cmd.layer,"data-automation",cmd.automation)}
  }
  if (cmd.kind === "timing") {
    if(typeof cmd.start==="string" && !parseStartExpression(cmd.start))throw Error("Начало должно содержать время либо имя слоя с необязательным смещением");
    for (const [k, v] of [
      ["data-start", cmd.start],
      ["data-duration", cmd.duration],
      ["data-playback-rate", cmd.speed],
      ["data-media-start", cmd.source],
      ["data-volume", cmd.volume],
      ["data-fade-in", cmd.fadeIn],
      ["data-fade-out", cmd.fadeOut],
    ] as const)
      if (v !== undefined) html = changeAttr(html, cmd.layer, k, String(v));
  }
  if (cmd.kind === "asset") {
    const name = resolvePath(file, cmd.path);
    if (cmd.media) {
      if (!media.some((m) => m.id === cmd.media))
        throw Error("Медиа отсутствует");
      doc.assets[name] = cmd.media;
    }
    if (!doc.files[name] && !doc.assets[name] && !doc.embedded?.[name])
      throw Error("Ассет не привязан");
    html = setAttr(
      html,
      el,
      el.attrs.some((a) => a.name === "data-composition-src")
        ? "data-composition-src"
        : "src",
      cmd.path,
    );
  }
  if (cmd.kind === "remove")
    html = cloneTweens(
      editRange(html, loc.startOffset, loc.endOffset, ""),
      file,
      cmd.layer,
    );
  if (cmd.kind === "toggle") {
    const name = cmd.property === "locked" ? "data-timeline-locked" : "hidden",
      a = loc.attrs?.[name];
    if (cmd.value) html = setAttr(html, el, name, "");
    else if (a) html = editRange(html, a.startOffset, a.endOffset, "");
  }
  if (cmd.kind === "order") {
    const siblings = (el.parentNode?.childNodes ?? []).filter(
        (n): n is MotionElement => "tagName" in n && !!layerId(n),
      ),
      ix = siblings.indexOf(el),
      other =
        siblings[ix + (cmd.direction === "up" ? 1 : -1)]?.sourceCodeLocation;
    if (!other) throw Error("Слой уже на границе");
    const a = loc.startOffset < other.startOffset ? loc : other,
      b = a === loc ? other : loc;
    html =
      html.slice(0, a.startOffset) +
      html.slice(b.startOffset, b.endOffset) +
      html.slice(a.endOffset, b.startOffset) +
      html.slice(a.startOffset, a.endOffset) +
      html.slice(b.endOffset);
  }
  if (cmd.kind === "key") {
    const keys = json<MotionKey[]>(el, "data-cha-keys", []).filter(
      (v) => v.frame !== cmd.key.frame,
    );
    if (!cmd.remove) keys.push(cmd.key);
    html = setAttr(
      html,
      el,
      "data-cha-keys",
      JSON.stringify(keys.sort((a, b) => a.frame - b.frame)),
    );
  }
  if (cmd.kind === "split") {
    const start = Number(attribute(el, "data-start") || 0),
      end =
        start +
        Number(attribute(el, "data-duration") || doc.durationFrames / fps),
      cut = cmd.frame / fps;
    if (cut <= start || cut >= end)
      throw Error("Курсор вне внутреннего интервала");
    html = copyLayer(doc, file, file, cmd.layer, cmd.newId);
    html = changeAttr(html, cmd.layer, "data-duration", String(cut - start));
    html = changeAttr(html, cmd.newId, "data-start", String(cut));
    html = changeAttr(html, cmd.newId, "data-duration", String(end - cut));
    html = changeAttr(
      html,
      cmd.newId,
      "data-media-start",
      String(
        Number(attribute(el, "data-media-start") || 0) +
          (cut - start) * Number(attribute(el, "data-playback-rate") || 1),
      ),
    );
  }
  doc.files[file] = html;
}
export function applyMotion(
  t: Timeline,
  media: Media[],
  op: MotionOperation,
): void {
  const c = t.clips.find((c) => c.id === op.id),
    track = t.tracks.find(
      (v) => v.id === (op.action === "create" ? op.track : c?.track),
    );
  if (!track || track.locked || track.kind !== "video")
    throw Error("Выберите незаблокированную видеодорожку");
  if (op.action === "create") {
    if (c) throw Error("ID клипа занят");
    const doc = validate(structuredClone(op.document));
    if (Object.values(doc.assets).some((id) => !media.some((m) => m.id === id)))
      throw Error("Неизвестный медиаресурс Motion");
    t.clips.push({
      id: op.id,
      track: track.id,
      start: op.start,
      duration: doc.durationFrames,
      source: 0,
      media: null,
      text: "Motion",
      motion: doc,
      fit: "contain",
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
      brightness: 0,
      contrast: 1,
      saturation: 1,
      panX: 0,
      panY: 0,
      size: 7,
      color: "#ffffff",
    });
    return;
  }
  if (!c?.motion) throw Error("Motion-клип отсутствует");
  const doc = structuredClone(c.motion);
  if (doc.conflict && op.action !== "resolve")
    throw Error("Сначала согласуйте две сохранённые версии исходника");
  if (op.baseVersion > doc.version)
    throw Error("Переданная версия Motion новее проекта");
  if (op.action === "source") {
    let base = { ...doc.files };
    if (op.baseVersion !== doc.version) {
      const changes = (doc.history ?? [])
        .filter((v) => v.version >= op.baseVersion)
        .reverse();
      if (op.baseFiles) base = { ...op.baseFiles };
      else if (changes.at(-1)?.version !== op.baseVersion)
        throw Error(
          "Базовая версия больше не хранится: передайте baseFiles из исходного снимка",
        );
      else
        for (const change of changes)
          for (const [f, previous] of Object.entries(change.before)) {
            if (previous === null) delete base[f];
            else base[f] = previous;
          }
    }
    const incoming = { ...base };
    for (const [file, code] of Object.entries(op.files)) {
      localPath(file);
      if (code === null) delete incoming[file];
      else incoming[file] = code;
    }
    if (op.baseVersion !== doc.version)
      doc.conflict = {
        baseVersion: op.baseVersion,
        current: { ...doc.files },
        incoming,
      };
    else doc.files = incoming;
  } else {
    if (doc.version !== op.baseVersion)
      throw Error("Версия Motion изменилась. Повторно прочитайте слой.");
    if (op.action === "command") applyCommand(doc, op.command, t.fps, media);
    else {
      if (!doc.conflict) throw Error("Нет конфликта");
      const files = op.use === "merged" ? op.files : doc.conflict[op.use];
      if (!files) throw Error("Передайте объединённые исходники");
      doc.files = files;
      delete doc.conflict;
    }
  }
  // When a native timeline operation changes the authored root, its new extent
  // is also the length/dimensions of the derived asset in Program and Deliver.
  const original = c.motion;
  if (
    !doc.conflict &&
    doc.files[doc.entry] !== original.files[original.entry]
  ) {
    const oldRoot = rootEl(original.files[original.entry]),
      next = rootEl(doc.files[doc.entry]);
    if (next && oldRoot) {
      for (const [name, field] of [
        ["data-width", "width"],
        ["data-height", "height"],
        ["data-duration", "durationFrames"],
      ] as const) {
        const a = attribute(next, name),
          b = attribute(oldRoot, name);
        if (!a || a === b) continue;
        const n = Number(a);
        if (!Number.isFinite(n) || n <= 0)
          throw Error("Недопустимый размер или длительность Motion");
        doc[field] = Math.max(
          1,
          Math.round(field === "durationFrames" ? n * t.fps : n),
        );
      }
    }
    if (doc.durationFrames !== original.durationFrames) {
      if (c.source >= doc.durationFrames)
        throw Error("Исходная граница короче точки In клипа");
      const full = c.source === 0 && c.duration === original.durationFrames;
      c.duration = full
        ? doc.durationFrames
        : Math.min(c.duration, doc.durationFrames - c.source);
    }
  }
  const old = c.motion.files,
    before: Record<string, string | null> = Object.create(null);
  for (const path of new Set([...Object.keys(old), ...Object.keys(doc.files)]))
    if (old[path] !== doc.files[path]) before[path] = old[path] ?? null;
  const history = [
    ...(doc.history ?? []),
    { version: doc.version, before },
  ].slice(-24);
  let bytes = 0;
  doc.history = history
    .reverse()
    .filter((h) => {
      bytes += Object.values(h.before).reduce<number>(
        (n, s) => n + (s?.length ?? 0),
        0,
      );
      return bytes <= 1_800_000;
    })
    .reverse();
  doc.version++;
  c.motion = validate(doc);
}
