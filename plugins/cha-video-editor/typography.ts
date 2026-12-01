import type { AnimParam } from "./finishing.ts";
import { titleDefaults, type ExtendedTextStyle } from "./title-style.ts";
import type { Clip, Timeline } from "./model.ts";
export const fonts = [
  "Arial",
  "Georgia",
  "Verdana",
  "Times New Roman",
  "Courier New",
] as const;
export type TextStyle = Partial<ExtendedTextStyle> & {
  font: (typeof fonts)[number];
  align: "left" | "center" | "right";
  size: number;
  color: string;
  panX: number;
  panY: number;
};
export type TextOperation =
  | { op: "captionInherit"; id: string }
  | { op: "saveTextStyle"; id: string; name: string; clip: string }
  | { op: "applyTextStyle"; id: string; clip: string }
  | { op: "captionStyle"; track: string; style: TextStyle }
  | {
      op: "captionSplit";
      id: string;
      frame: number;
      character: number;
      rightId: string;
    }
  | { op: "captionMerge"; id: string; next: string };

export function textStyle(c: Clip): TextStyle {
  const { size, color, panX, panY } = c;
  const extended = Object.fromEntries(
    Object.entries(titleDefaults).map(([key, value]) => [
      key,
      c[key as keyof ExtendedTextStyle] ?? value,
    ]),
  );
  return {
    ...extended,
    font: c.font ?? "Arial",
    align: c.align ?? "center",
    size,
    color,
    panX,
    panY,
  };
}
export function captionKeys(
  c: Clip,
  previous?: TextStyle,
): (keyof TextStyle)[] {
  if (c.captionOverrides) return c.captionOverrides;
  const current = textStyle(c),
    shared = { ...titleDefaults, ...previous };
  return (Object.keys(current) as (keyof TextStyle)[]).filter(
    (k) =>
      Boolean(c.curves?.[k as AnimParam]?.length) ||
      Boolean(previous && current[k] !== shared[k]),
  );
}
export function markCaptionOverrides(
  c: Clip,
  old: TextStyle,
  patch: Partial<Clip>,
) {
  const local = new Set(captionKeys(c, old)),
    style = textStyle({ ...c, ...patch }),
    shared = { ...titleDefaults, ...old };
  for (const k of Object.keys(style) as (keyof TextStyle)[]) {
    const p = k as AnimParam;
    if (
      !Object.hasOwn(patch, k) &&
      (!patch.curves || patch.curves[p] === c.curves?.[p])
    )
      continue;
    if (style[k] !== shared[k] || (patch.curves ?? c.curves)?.[p]?.length)
      local.add(k);
    else local.delete(k);
  }
  c.captionOverrides = [...local];
}
export function editText(t: Timeline, a: TextOperation) {
  const lane = (id: string) => {
    const tr = t.tracks.find((v) => v.id === id && v.kind === "title");
    if (!tr) throw Error("Укажите дорожку графики или субтитров");
    if (tr.locked) throw Error("Дорожка текста заблокирована");
    return tr;
  };
  const cue = (id: string) => {
    const c = t.clips.find((v) => v.id === id && !v.media);
    if (!c) throw Error("Текстовый клип не найден: " + id);
    lane(c.track);
    return c;
  };
  switch (a.op) {
    case "saveTextStyle": {
      const presets = (t.textStyles ??= []);
      const preset = { id: a.id, name: a.name, style: textStyle(cue(a.clip)) };
      const index = presets.findIndex((v) => v.id === a.id);
      if (index >= 0) presets[index] = preset;
      else if (presets.length < 128) presets.push(preset);
      else throw Error("В проекте уже 128 стилей");
      break;
    }
    case "applyTextStyle": {
      const preset = t.textStyles?.find((v) => v.id === a.id);
      if (!preset) throw Error("Стиль отсутствует в проекте");
      const c = cue(a.clip),
        shared = lane(c.track).captionStyle;
      if (shared) markCaptionOverrides(c, shared, preset.style);
      Object.assign(c, titleDefaults, preset.style);
      break;
    }
    case "captionStyle": {
      const track = lane(a.track),
        old = track.captionStyle;
      const style = { ...titleDefaults, ...a.style };
      for (const c of t.clips.filter((c) => c.track === a.track)) {
        const keys = captionKeys(c, old),
          preserved = Object.fromEntries(keys.map((k) => [k, c[k]]));
        Object.assign(c, style, preserved, { captionOverrides: keys });
      }
      track.captionStyle = style;
      break;
    }
    case "captionInherit": {
      const c = cue(a.id),
        style = lane(c.track).captionStyle;
      if (!style) throw Error("На дорожке ещё нет общего стиля");
      if (c.curves) {
        const curves = { ...c.curves };
        for (const key of Object.keys(textStyle(c)))
          delete curves[key as AnimParam];
        c.curves = curves;
      }
      Object.assign(c, titleDefaults, style, { captionOverrides: [] });
      break;
    }
    case "captionSplit": {
      const c = cue(a.id);
      const chars = Array.from(c.text);
      const first = chars.slice(0, a.character).join("").trimEnd();
      const last = chars.slice(a.character).join("").trimStart();
      const duration = a.frame - c.start;
      if (!first || !last || duration <= 0 || duration >= c.duration)
        throw Error(
          "Разделите реплику внутри текста и её интервала на таймлайне",
        );
      if (duration < c.fadeIn || c.duration - duration < c.fadeOut)
        throw Error("Точка разделения попала в переход");
      t.clips.push({
        ...c,
        id: a.rightId,
        text: last,
        source: c.source + duration,
        start: a.frame,
        duration: c.duration - duration,
        fadeIn: 0,
      });
      Object.assign(c, { text: first, duration, fadeOut: 0 });
      break;
    }
    case "captionMerge": {
      const c = cue(a.id),
        next = cue(a.next);
      const following = t.clips
        .filter((v) => v.track === c.track && v.start > c.start)
        .sort((x, y) => x.start - y.start)[0];
      if (following?.id !== next.id)
        throw Error("Выберите следующую реплику этой дорожки");
      const text = c.text + " " + next.text;
      if (text.length > 800)
        throw Error("Объединённая реплика длиннее 800 символов");
      Object.assign(c, {
        text,
        duration: next.start + next.duration - c.start,
        fadeOut: next.fadeOut,
      });
      t.clips = t.clips.filter((v) => v.id !== next.id);
      break;
    }
  }
}
