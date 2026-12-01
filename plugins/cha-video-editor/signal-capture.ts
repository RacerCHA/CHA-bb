import type { Project } from "./model";
import { cleanGradeCanvas, renderGradeImage } from "./grade-preview";

export type SignalTarget = {
  stage: "media" | "node" | "program";
  clipId?: string;
  nodeId?: string;
  project?: Project;
};
type Picture = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement;
const sampleSize = (width: number, height: number, edge: number) => {
  const ratio = Math.min(edge / width, edge / height, 1);
  return [
    Math.max(1, Math.round(width * ratio)),
    Math.max(1, Math.round(height * ratio)),
  ];
};
function context(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" })!;
}
function dimensions(el: Picture) {
  if (el instanceof HTMLVideoElement)
    return el.readyState < 2 ? [0, 0] : [el.videoWidth, el.videoHeight];
  return el instanceof HTMLImageElement
    ? [el.naturalWidth, el.naturalHeight]
    : [el.width, el.height];
}
function length(value: string | undefined, span: number) {
  if (!value || value === "none") return 0;
  return (parseFloat(value) || 0) * (value.endsWith("%") ? span / 100 : 1);
}
function drawLayer(
  ctx: CanvasRenderingContext2D,
  el: Picture,
  width: number,
  height: number,
) {
  const [sw, sh] = dimensions(el);
  if (!sw || !sh) return;
  const st = getComputedStyle(el);
  if (st.visibility === "hidden" || st.display === "none" || el.hidden) return;
  ctx.save();
  const transformOrigin = st.transformOrigin.split(" "),
    originX = length(transformOrigin[0], width),
    originY = length(transformOrigin[1], height);
  ctx.translate(originX, originY);
  const [dx, dy] = st.translate.split(" ");
  ctx.translate(length(dx, width), length(dy, height));
  if (st.rotate !== "none") ctx.rotate((parseFloat(st.rotate) * Math.PI) / 180);
  if (st.scale !== "none") {
    const [a, b] = st.scale.split(" ").map(Number);
    ctx.scale(a, b ?? a);
  }
  if (st.transform !== "none") {
    const m = new DOMMatrix(st.transform);
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
  }
  ctx.translate(-originX, -originY);
  ctx.globalAlpha = Number(st.opacity);
  const inset = /^inset\(([^)]+)\)/.exec(st.clipPath);
  if (inset) {
    const sides = inset[1].split(/\s+/),
      top = length(sides[0], height),
      right = length(sides[1] ?? sides[0], width);
    const bottom = length(sides[2] ?? sides[0], height),
      left = length(sides[3] ?? sides[1] ?? sides[0], width);
    ctx.beginPath();
    ctx.rect(
      left,
      top,
      Math.max(0, width - left - right),
      Math.max(0, height - top - bottom),
    );
    ctx.clip();
  }
  let source: CanvasImageSource =
    el instanceof HTMLCanvasElement ? cleanGradeCanvas(el) : el;
  const filterRef = st.filter.match(/#([\w-]+)/);
  if (filterRef) {
    const svg = document.getElementById(filterRef[1]);
    if (svg) {
      const [w, h] = sampleSize(sw, sh, 384),
        temp = context(w, h);
      temp.drawImage(el, 0, 0, w, h);
      const pixels = temp.getImageData(0, 0, w, h),
        rgb = pixels.data;
      const func = svg.querySelector("feFuncR"),
        slope = Number(func?.getAttribute("slope") ?? 1),
        intercept = Number(func?.getAttribute("intercept") ?? 0) * 255;
      const sat = Number(
        svg.querySelector("feColorMatrix")?.getAttribute("values") ?? 1,
      );
      for (let k = 0; k < rgb.length; k += 4) {
        const r = Math.min(255, Math.max(0, rgb[k] * slope + intercept)),
          g = Math.min(255, Math.max(0, rgb[k + 1] * slope + intercept)),
          b = Math.min(255, Math.max(0, rgb[k + 2] * slope + intercept));
        const y = 0.213 * r + 0.715 * g + 0.072 * b;
        rgb[k] = y + (r - y) * sat;
        rgb[k + 1] = y + (g - y) * sat;
        rgb[k + 2] = y + (b - y) * sat;
      }
      temp.putImageData(pixels, 0, 0);
      source = temp.canvas;
    }
  }
  const brightness = st.filter.match(/brightness\([^)]+\)/)?.[0];
  if (brightness) ctx.filter = brightness;
  const pos = st.objectPosition.split(" "),
    fit = st.objectFit;
  const ratio =
    fit === "cover"
      ? Math.max(width / sw, height / sh)
      : Math.min(width / sw, height / sh);
  const dw = fit === "fill" ? width : sw * ratio,
    dh = fit === "fill" ? height : sh * ratio;
  ctx.drawImage(
    source,
    length(pos[0], width - dw),
    length(pos[1], height - dh),
    dw,
    dh,
  );
  ctx.restore();
}
export function captureSignal(
  target: SignalTarget = { stage: "program" },
  edge = 192,
): ImageData | null {
  const monitor = document.querySelector<HTMLElement>(".cha-monitor-picture");
  if (!monitor?.clientWidth || !monitor.clientHeight) return null;
  if (target.stage !== "program") {
    const raw = Array.from(
      monitor.querySelectorAll<HTMLImageElement | HTMLVideoElement>(
        "img[data-signal-clip],video[data-signal-clip]",
      ),
    ).find((el) => el.dataset.signalClip === target.clipId);
    if (!raw) return null;
    const [sw, sh] = dimensions(raw);
    if (!sw || !sh) return null;
    const [w, h] = sampleSize(sw, sh, edge),
      ctx = context(w, h);
    ctx.drawImage(raw, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    if (target.stage === "node") {
      const tl = target.project?.timeline,
        clip = tl?.clips.find((c) => c.id === target.clipId);
      if (!clip || !tl || !target.nodeId) return null;
      return renderGradeImage(
        data,
        clip,
        tl,
        Number(monitor.dataset.signalFrame) - clip.start,
        target.nodeId,
      );
    }
    return data;
  }
  const width = monitor.clientWidth,
    height = monitor.clientHeight;
  const [w, h] = sampleSize(width, height, edge),
    ctx = context(w, h);
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, w, h);
  ctx.scale(w / width, h / height);
  for (const el of monitor.querySelectorAll<Picture>(
    "img.cha-monitor-source,video.cha-monitor-source,canvas.cha-monitor-source,canvas[data-signal-layer],img[data-signal-layer],canvas.cha-monitor-title",
  )) {
    drawLayer(ctx, el, width, height);
  }
  return ctx.getImageData(0, 0, w, h);
}
export function sampleSignalPoint(
  x: number,
  y: number,
  target: SignalTarget = { stage: "program" },
) {
  const d = captureSignal(target, 384);
  if (!d) return null;
  const i =
    4 *
    (Math.max(0, Math.min(d.height - 1, Math.floor(y * d.height))) * d.width +
      Math.max(0, Math.min(d.width - 1, Math.floor(x * d.width))));
  return { r: d.data[i], g: d.data[i + 1], b: d.data[i + 2] };
}
