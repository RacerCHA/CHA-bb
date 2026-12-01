import { atFrame, parameters, type AnimParam } from "./finishing.ts";
import {
  emptyGraph,
  channelNames,
  gradePointList,
  blendModes,
  neutralQualifier,
  neutralWindow,
  zeroWheel,
} from "./grade-graph.ts";
import { fonts, textStyle } from "./typography.ts";
import { titleDefaults } from "./title-style.ts";
import type { Project } from "./model.ts";
export const gradingContract = {
  space: "SDR Rec.709 primaries, sRGB transfer; decoded full RGB [0,1]",
  input:
    "Inherited camera/clip LUT, then legacy brightness, contrast and saturation. User graph begins at input.",
  coordinates:
    "Window x/y [0,1] in original image, origin top left, before project framing",
  wheels: {
    channels: ["red", "green", "blue", "master"],
    range: [-1, 1],
    default: zeroWheel,
  },
  primary: {
    temperature: [-1, 1, 0],
    tint: [-1, 1, 0],
    contrast: [0, 4, 1],
    pivot: [0, 1, 0.5],
    saturation: [0, 4, 1],
  },
  nodes: {
    kinds: ["serial", "parallel", "layer"],
    opacity: [0, 1, 1],
    blend: blendModes,
    inputs:
      "For mixers, first entry is background, followed by the ordered branches. Maximum 32 nodes.",
  },
  curves: {
    channels: channelNames,
    x: "input signal [0,1], hue in turns",
    y: "output [0,1]; selective channels neutral at .5",
    points: "[x,y], first x=0, last x=1, sorted, hue endpoints must match",
  },
  qualifier: neutralQualifier,
  window: neutralWindow,
};
export function readInspector(
  project: Project,
  clipId: string | undefined,
  frame: number,
  transitionId?: string | null,
) {
  const tl = project.timeline,
    clip = tl.clips.find((c) => c.id === clipId),
    transition = tl.transitions?.find((v) => v.id === transitionId);
  if (!clip && !transition)
    throw Error("Выберите клип или переход, либо укажите его ID");
  const track = tl.tracks.find((t) => t.id === clip?.track),
    src = project.media.find((m) => m.id === clip?.media);
  if (!clip) return { revision: project.revision, frame, transition };
  const local = frame - clip.start,
    name = src?.name ?? clip.text,
    visual = track?.kind !== "audio",
    isText = !clip.media;
  const graph = src && visual ? (clip.gradeGraph ?? emptyGraph()) : null;
  const groups = Object.entries(parameters).filter(([p]) => {
    if (p in titleDefaults || p === "size") return isText;
    if (p === "gain") return !!src?.hasAudio;
    if (["brightness", "contrast", "saturation"].includes(p))
      return !!src && visual;
    return visual;
  });
  return {
    revision: project.revision,
    clip: clip.id,
    name,
    track: track?.id,
    locked: !!track?.locked,
    kind: isText
      ? clip.speech
        ? "subtitle"
        : "title"
      : track?.kind === "audio"
        ? "audio"
        : src?.kind,
    frame,
    visible: local >= 0 && local < clip.duration && !track?.muted,
    keyframeSourceFrame: clip.source + local,
    transition,
    geometry: {
      projectPixels: [tl.width, tl.height],
      origin: "project centre; +X right, +Y down; clockwise degrees",
      positionAndAnchor: "fractions of project width/height",
      crop: "fractions from each edge before transform",
      zoomLinked: clip.zoomLinked ?? true,
      flipX: !!clip.flipX,
      flipY: !!clip.flipY,
    },
    parameters: Object.fromEntries(
      groups.map(([id, meta]) => [
        id,
        {
          ...meta,
          value: atFrame(clip, id as AnimParam, local),
          keys: (clip.curves?.[id as AnimParam] ?? []).map((k) => ({
            ...k,
            id: clip.id + "/" + id + "/" + k.frame,
          })),
        },
      ]),
    ),
    text: isText
      ? {
          value: clip.text,
          style: textStyle(clip),
          defaults: titleDefaults,
          fonts,
          localOverrides: clip.captionOverrides,
          trackStyle: track?.captionStyle,
        }
      : null,
    grade: graph,
    gradePoints:
      graph &&
      Object.fromEntries(
        graph.nodes
          .filter((n) => n.kind === "serial")
          .map((n) => [
            n.id,
            Object.fromEntries(
              channelNames.map((channel) => [
                channel,
                gradePointList(n, channel),
              ]),
            ),
          ]),
      ),
  };
}
