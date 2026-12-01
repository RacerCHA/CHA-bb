import { resolveMotionStarts } from "./motion-start.ts";
import type { Media } from "./model.ts";
import type { MotionDocument } from "./motion-schema.ts";
import {
  attribute,
  elements,
  visibleTemplate,
  resolvePath,
  type MotionElement,
} from "./motion-source.ts";

export type MotionBus = {
  key: string;
  fx?: string;
  automation?: string;
  volume: number;
  scale: number;
  bias: number;
};
export type MotionAudioLayer = {
  fx?: string;
  automation?: string;
  inheritedVolume?: number;
  clockScale?: number;
  sourceOrigin?: number;
  buses?: MotionBus[];
  path: string;
  start: number;
  duration: number;
  source: number;
  speed: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  fadeOffset: number;
  fullDuration: number;
};
type Clock = {
  scale: number;
  bias: number;
  lo: number;
  hi: number;
  volume: number;
};
function number(el: MotionElement, key: string, fallback: number) {
  const raw = attribute(el, key);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value))
    throw Error(
      "Нечисловое время или уровень слоя " +
        (attribute(el, "id") || el.tagName),
    );
  return value;
}
export function motionAudioPlan(
  doc: MotionDocument,
  fps: number,
  media: readonly Media[] = [],
): MotionAudioLayer[] {
  const layers: MotionAudioLayer[] = [];
  let visits = 0;
  function scene(
    file: string,
    clock: Clock,
    depth: number,
    inheritedBuses: MotionBus[] = [],
  ) {
    if (depth > 12 || ++visits > 256)
      throw Error("Слишком много вложенных аудиосцен");
    const sceneId = visits;
    const dom = elements(
      resolveMotionStarts(visibleTemplate(doc.files[file] ?? "")),
      false,
    );
    const outer = dom.find((el) => attribute(el, "data-composition-id"));
    const root =
      (outer &&
      !attribute(outer, "data-fx-chain") &&
      !attribute(outer, "data-automation")
        ? dom.find(
            (el) =>
              el.attrs.some((a) => a.name === "data-canvas-content") &&
              (!!attribute(el, "data-fx-chain") ||
                !!attribute(el, "data-automation")),
          )
        : undefined) ?? outer;
    const master = root && attribute(root, "data-fx-chain");
    const masterAuto = root && attribute(root, "data-automation");
    const sceneBuses =
      master || masterAuto
        ? [
            {
              key: sceneId + ":master",
              volume: number(root!, "data-volume", 1),
              fx: master || undefined,
              scale: clock.scale,
              bias: clock.bias,
              automation: masterAuto || undefined,
            },
            ...inheritedBuses,
          ]
        : inheritedBuses;
    for (const el of dom) {
      const nested = attribute(el, "data-composition-src"),
        tag = el.tagName;
      if (!nested && tag !== "video" && tag !== "audio") continue;
      const chain: MotionElement[] = [];
      for (
        let a: MotionElement | undefined = el;
        a;
        a = a.parentNode && "tagName" in a.parentNode ? a.parentNode : undefined
      )
        chain.unshift(a);
      if (
        chain.some((a) =>
          a.attrs.some(
            (v) =>
              v.name === "muted" ||
              v.name === "data-hidden" ||
              v.name === "hidden",
          ),
        )
      )
        continue;
      let { scale, bias, lo, hi, volume } = clock,
        inheritedVolume = volume,
        clockScale = scale,
        sourceOrigin = 0,
        fullDuration = 0,
        origin = 0,
        fadeIn = 0,
        fadeOut = 0;
      for (const a of chain) {
        const start = number(a, "data-start", 0),
          end = number(a, "data-end", Infinity),
          duration = number(a, "data-duration", end - start),
          rate = number(a, "data-playback-rate", 1),
          offset = number(
            a,
            "data-media-start",
            number(a, "data-playback-start", 0),
          );
        if (rate <= 0 || rate > 64)
          throw Error("Скорость аудио Motion вне диапазона");
        origin = (start - bias) / scale;
        lo = Math.max(lo, origin);
        hi = Math.min(hi, (start + duration - bias) / scale);
        fullDuration = Math.min(duration / scale, clock.hi - origin);
        fadeIn = Math.max(0, number(a, "data-fade-in", 0) / scale);
        fadeOut = Math.max(0, number(a, "data-fade-out", 0) / scale);
        if (fadeIn + fadeOut > fullDuration && fullDuration > 0) {
          const k = fullDuration / (fadeIn + fadeOut);
          fadeIn *= k;
          fadeOut *= k;
        }
        inheritedVolume = volume;
        clockScale = scale;
        sourceOrigin = offset;
        if (a !== root || !(master || masterAuto))
          volume *= Math.max(0, Math.min(16, number(a, "data-volume", 1)));
        bias = (bias - start) * rate + offset;
        scale *= rate;
      }
      const automation = attribute(el, "data-automation") || undefined,
        fx = attribute(el, "data-fx-chain") || undefined;
      if (hi <= lo || (!volume && !automation)) continue;
      const groupId = attribute(el, "data-audio-group");
      const group =
        groupId &&
        dom.find(
          (n) =>
            n.tagName === "hf-audio-group" && attribute(n, "id") === groupId,
        );
      if (
        group &&
        group.attrs.some((a) => a.name === "hidden" || a.name === "data-hidden")
      )
        continue;
      const buses = group
        ? [
            {
              key: sceneId + ":" + groupId,
              volume: number(group, "data-volume", 1),
              fx: attribute(group, "data-fx-chain") || undefined,
              automation: attribute(group, "data-automation") || undefined,
              scale: clock.scale,
              bias: clock.bias,
            },
            ...sceneBuses,
          ]
        : sceneBuses;
      if (nested) {
        scene(
          resolvePath(file, nested),
          { lo, hi, scale, bias, volume },
          depth + 1,
          buses,
        );
        continue;
      }
      if (attribute(el, "data-has-audio") === "false") continue;
      const child = el.childNodes.find(
          (n): n is MotionElement => "tagName" in n && n.tagName === "source",
        ),
        src = attribute(el, "src") || (child && attribute(child, "src"));
      if (!src) continue;
      let path: string;
      try {
        path = resolvePath(file, src);
      } catch {
        continue;
      }
      if (!doc.assets[path] && !doc.embedded?.[path]) continue;
      const m = media.find((v) => v.id === doc.assets[path]);
      if (m && !m.hasAudio) continue;
      layers.push({
        path,
        fx,
        automation,
        inheritedVolume,
        clockScale,
        sourceOrigin,
        buses,
        start: lo,
        duration: hi - lo,
        source: Math.max(0, lo * scale + bias),
        speed: scale,
        volume,
        fadeIn,
        fadeOut,
        fadeOffset: lo - origin,
        fullDuration,
      });
      if (layers.length > 128)
        throw Error("Больше 128 вложенных звуковых слоёв Motion");
    }
  }
  scene(
    doc.entry,
    { lo: 0, hi: doc.durationFrames / fps, scale: 1, bias: 0, volume: 1 },
    0,
  );
  return layers;
}
