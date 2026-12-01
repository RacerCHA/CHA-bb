import { edges } from "./pose.mjs";
export const roles = {
  auto: "Определить автоматически",
  person: "Внешность человека",
  scene: "Сцена / основа",
  object: "Предмет",
  style: "Стиль",
  pose: "Поза",
};
export const inkColors = [
  "#152235",
  "#ffffff",
  "#49a7ff",
  "#ff785c",
  "#40dcaa",
  "#ffd266",
];
export const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
export function newScene(w = 1024, h = 1024) {
  return {
    w,
    h,
    base: null,
    prompt: "",
    mode: "blend",
    areas: selectionAreas({}),
    strokes: [],
    texts: [],
    poses: [],
    refs: [],
  };
}
export function guessedRole(name, faces = 0) {
  if (/cockpit|кокпит|интерьер|background|сцена|interior/i.test(name))
    return "scene";
  if (/креплен|деталь|кронштейн|bracket|mount|hardware/i.test(name))
    return "object";
  if (
    faces > 0 ||
    /portrait|портрет|selfie|персонаж|лицо|face|профиль/i.test(name)
  )
    return "person";
  if (/палитра|стиль|palette|moodboard/i.test(name)) return "style";
  return "auto";
}
export const api = "/api/v1/plugins/cha-photo-canvas/http";
export const imageUrl = (id) => api + "/image?id=" + encodeURIComponent(id);
export async function request(path, data, signal) {
  const r = await fetch(api + path, {
    method: data === undefined ? "GET" : "POST",
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal,
  });
  const out = await r.json();
  if (!r.ok) throw Error(out.error || "Не удалось связаться с BB.");
  return out;
}
export function decode(src) {
  return new Promise((ok, fail) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => fail(Error("Изображение недоступно."));
    i.src = src;
  });
}
export function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
export async function upload(blob) {
  if (blob.size > 35 * 1024 * 1024) throw Error("Лимит изображения — 35 МБ.");
  const data = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result.split(",")[1]);
    r.onerror = () => rej(Error("Не удалось прочитать файл."));
    r.readAsDataURL(blob);
  });
  return (await request("/upload", { data })).id;
}
export const png = (c) =>
  new Promise((res, rej) =>
    c.toBlob(
      (b) => (b ? res(b) : rej(Error("Не удалось сохранить холст."))),
      "image/png",
    ),
  );
function line(ctx, s, w, h, col) {
  const p = s.points;
  if (!p.length) return;
  ctx.strokeStyle = ctx.fillStyle = col;
  ctx.lineWidth = Math.max(1, s.size * Math.min(w, h));
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(p[0][0] * w, p[0][1] * h);
  for (const [x, y] of p.slice(1)) ctx.lineTo(x * w, y * h);
  if (p.length === 1) {
    ctx.arc(p[0][0] * w, p[0][1] * h, ctx.lineWidth / 2, 0, 2 * Math.PI);
    ctx.fill();
  } else ctx.stroke();
}
export const selectionColors = [
  "#438cff",
  "#fa7055",
  "#23c5a1",
  "#e99c21",
  "#b482f5",
  "#e768aa",
  "#28afcf",
  "#96bf3a",
];
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20),
  ].join("-");
}
export function nextArea(areas) {
  const color = selectionColors.find((c) => !areas.some((a) => a.color === c));
  if (!color) return null;
  return { id: uuid(), color, comment: "" };
}
export function selectionAreas(s) {
  return s.areas || [{ id: "default", color: selectionColors[0], comment: "" }];
}
function layer(ctx, s, area, w, h) {
  ctx.clearRect(0, 0, w, h);
  for (const st of s.strokes) {
    if (
      (st.kind !== "mask" && st.kind !== "eraseMask") ||
      (st.area || "default") !== area.id
    )
      continue;
    ctx.globalCompositeOperation =
      st.kind === "eraseMask" ? "destination-out" : "source-over";
    line(ctx, st, w, h, area.color);
  }
  ctx.globalCompositeOperation = "source-over";
}
const previews = new Map();
function layerPreview(s, area, w, h) {
  const strokes = s.strokes.filter(
    (st) => st.kind !== "sketch" && (st.area || "default") === area.id,
  );
  let value = previews.get(area.id);
  if (
    value &&
    value.w === w &&
    value.h === h &&
    value.color === area.color &&
    value.strokes.length === strokes.length &&
    strokes.every((st, i) => st === value.strokes[i])
  )
    return value.img;
  const img = value?.w === w && value?.h === h ? value.img : canvas(w, h);
  layer(img.getContext("2d"), { strokes }, area, w, h);
  if (previews.size >= 8 && !value)
    previews.delete(previews.keys().next().value);
  previews.set(area.id, { img, w, h, color: area.color, strokes });
  return img;
}
export function exportAreas(s) {
  const areas = selectionAreas(s),
    w = s.w,
    h = s.h,
    tmp = canvas(w, h),
    ctx = tmp.getContext("2d", { willReadFrequently: true });
  const union = canvas(w, h),
    u = union.getContext("2d");
  u.fillStyle = "black";
  u.fillRect(0, 0, w, h);
  const labels = [],
    tiles = [];
  const k = Math.min(1, 640 / Math.max(w, h)),
    tw = Math.max(1, Math.round(w * k)),
    th = Math.max(1, Math.round(h * k));
  for (const [index, area] of areas.entries()) {
    layer(ctx, s, area, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    let xmin = w,
      xmax = -1,
      ymin = h,
      ymax = -1;
    for (let y = 0; y < h; y++) {
      let rowMin = w,
        rowMax = -1;
      for (let x = 0, i = 4 * y * w + 3; x < w; x++, i += 4)
        if (rgba[i]) {
          if (rowMin === w) rowMin = x;
          rowMax = x;
        }
      if (rowMax >= 0) {
        xmin = Math.min(xmin, rowMin);
        xmax = Math.max(xmax, rowMax);
        ymin = Math.min(ymin, y);
        ymax = y;
      }
    }
    if (xmax < 0) continue;
    const tile = canvas(tw, th),
      tc = tile.getContext("2d");
    tc.fillStyle = "#151a21";
    tc.fillRect(0, 0, tw, th);
    tc.drawImage(tmp, 0, 0, tw, th);
    tiles.push(tile);
    labels.push({
      number: index + 1,
      color: area.color,
      comment: area.comment || "",
      bounds: [xmin / w, ymin / h, (xmax + 1) / w, (ymax + 1) / h],
    });
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "source-over";
    u.drawImage(tmp, 0, 0);
  }
  if (!labels.length) return null;
  const columns =
      tw >= th ? Math.min(2, tiles.length) : Math.min(4, tiles.length),
    header = 34;
  const sheet = canvas(
      columns * (tw + 8),
      Math.ceil(tiles.length / columns) * (th + header + 8),
    ),
    context = sheet.getContext("2d");
  context.fillStyle = "#26303c";
  context.fillRect(0, 0, sheet.width, sheet.height);
  context.font = "bold 20px sans-serif";
  labels.forEach((a, i) => {
    const x = (i % columns) * (tw + 8) + 4,
      y = Math.floor(i / columns) * (th + header + 8) + 4;
    context.fillStyle = a.color;
    context.fillRect(x + 4, y + 7, 16, 16);
    context.fillStyle = "white";
    context.fillText("A" + a.number, x + 28, y + 23);
    context.drawImage(tiles[i], x, y + header);
  });
  return { union, sheet, labels };
}
const font = (s, t) =>
  "600 " + Math.max(6, t.size * s.h) + "px system-ui, sans-serif";
function metrics(ctx, s, t) {
  ctx.font = font(s, t);
  return {
    w: Math.max(10, ...t.text.split("\n").map((l) => ctx.measureText(l).width)),
    h: t.text.split("\n").length * t.size * s.h * 1.19,
  };
}
export function textCoords(s, t, x, y, invert = false) {
  const a = ((t.rotation || 0) * Math.PI) / 180,
    c = Math.cos(a),
    sin = Math.sin(a),
    k = t.scale || 1;
  if (invert) {
    x -= t.x * s.w;
    y -= t.y * s.h;
    return [(c * x + sin * y) / k, (-sin * x + c * y) / k];
  }
  return [t.x * s.w + k * (c * x - sin * y), t.y * s.h + k * (sin * x + c * y)];
}
function handles(ctx, s, t, unit) {
  const b = metrics(ctx, s, t);
  return [
    ["scale", ...textCoords(s, t, b.w, b.h)],
    ["rotate", ...textCoords(s, t, b.w / 2, (-24 * unit) / (t.scale || 1))],
  ];
}
export function textHandle(s, t, c, pt) {
  if (!t) return null;
  const unit = s.w / Math.max(1, c.getBoundingClientRect().width),
    x = pt[0] * s.w,
    y = pt[1] * s.h;
  const h = handles(c.getContext("2d"), s, t, unit).find(
    ([, a, b]) => Math.hypot(a - x, b - y) < 12 * unit,
  );
  return h ? h[0] : null;
}
export function transformText(s, t, start, now, type) {
  const ax = (start[0] - t.x) * s.w,
    ay = (start[1] - t.y) * s.h,
    bx = (now[0] - t.x) * s.w,
    by = (now[1] - t.y) * s.h;
  if (type === "scale")
    return {
      ...t,
      scale: clamp(
        ((t.scale || 1) * Math.hypot(bx, by)) / Math.max(1, Math.hypot(ax, ay)),
        0.25,
        4,
      ),
    };
  const turn = ((Math.atan2(by, bx) - Math.atan2(ay, ax)) * 180) / Math.PI;
  return {
    ...t,
    rotation: Math.round((((t.rotation || 0) + turn + 540) % 360) - 180),
  };
}
export function nearText(s, pt, c) {
  const ctx = c.getContext("2d"),
    pad = (8 * s.w) / Math.max(1, c.getBoundingClientRect().width);
  for (let i = s.texts.length - 1; i >= 0; i--) {
    const t = s.texts[i],
      p = textCoords(s, t, pt[0] * s.w, pt[1] * s.h, true),
      b = metrics(ctx, s, t),
      margin = pad / (t.scale || 1);
    if (
      p[0] >= -margin &&
      p[1] >= -margin &&
      p[0] <= b.w + margin &&
      p[1] <= b.h + margin
    )
      return i;
  }
  return -1;
}

export function paint(
  c,
  s,
  base,
  { editor = true, tool = "", active = -1 } = {},
) {
  const { w, h } = s;
  const box = editor ? c.getBoundingClientRect() : null;
  const k = box?.width
    ? Math.min(1, ((window.devicePixelRatio || 1) * box.width) / w)
    : 1;
  const dw = Math.max(1, Math.round(w * k)),
    dh = Math.max(1, Math.round(h * k));
  if (c.width !== dw) c.width = dw;
  if (c.height !== dh) c.height = dh;
  const unit = box?.width ? w / box.width : 1;
  const x = c.getContext("2d");
  x.setTransform(dw / w, 0, 0, dh / h, 0, 0);
  x.clearRect(0, 0, w, h);
  if (base) x.drawImage(base, 0, 0, w, h);
  else {
    x.fillStyle = "#fff";
    x.fillRect(0, 0, w, h);
  }
  for (const st of s.strokes)
    if (st.kind === "sketch") line(x, st, w, h, st.color);
  if (editor && s.strokes.some((st) => st.kind === "mask")) {
    x.save();
    x.globalAlpha = 0.5;
    for (const area of selectionAreas(s)) {
      x.drawImage(layerPreview(s, area, dw, dh), 0, 0, w, h);
    }
    x.restore();
  }
  s.poses.forEach((p, i) => {
    const a = p.points,
      scale = Math.min(w, h);
    x.lineCap = "round";
    x.lineWidth = Math.max(2, scale * 0.006);
    for (const [j, k] of edges) {
      x.strokeStyle = j >= 8 ? "#f59a4e" : j >= 5 ? "#26c9b7" : "#567def";
      x.beginPath();
      x.moveTo(a[j][0] * w, a[j][1] * h);
      x.lineTo(a[k][0] * w, a[k][1] * h);
      x.stroke();
    }
    a.forEach(([xx, yy], j) => {
      x.beginPath();
      x.arc(xx * w, yy * h, scale * (j === 0 ? 0.027 : 0.009), 0, 2 * Math.PI);
      x.fillStyle = i === active && tool === "pose" ? "#fff" : "#d9edff";
      x.fill();
      x.strokeStyle = "#293c59";
      x.lineWidth = Math.max(1, scale * 0.002);
      x.stroke();
    });
  });
  s.texts.forEach((t, i) => {
    const activeText = editor && tool === "text" && i === active;
    const b = metrics(x, s, t);
    x.save();
    x.translate(t.x * w, t.y * h);
    x.rotate(((t.rotation || 0) * Math.PI) / 180);
    x.scale(t.scale || 1, t.scale || 1);
    x.textBaseline = "top";
    x.lineJoin = "round";
    x.strokeStyle = "#131625";
    x.lineWidth = Math.max(2, h * t.size * 0.11);
    x.fillStyle = "#fff";
    t.text.split("\\n").forEach((l, k) => {
      const y = k * t.size * h * 1.19;
      x.strokeText(l, 0, y);
      x.fillText(l, 0, y);
    });
    if (activeText) {
      x.lineWidth = (unit * 1.4) / (t.scale || 1);
      x.strokeStyle = "#438cff";
      x.strokeRect(0, 0, b.w, b.h);
      x.beginPath();
      x.moveTo(b.w / 2, 0);
      x.lineTo(b.w / 2, (-24 * unit) / (t.scale || 1));
      x.stroke();
    }
    x.restore();
    if (activeText)
      for (const [kind, hx, hy] of handles(x, s, t, unit)) {
        x.fillStyle = kind === "scale" ? "#fff" : "#438cff";
        x.strokeStyle = "#294165";
        x.lineWidth = unit * 1.4;
        x.beginPath();
        if (kind === "scale")
          x.rect(hx - 5 * unit, hy - 5 * unit, 10 * unit, 10 * unit);
        else x.arc(hx, hy, 5.5 * unit, 0, 2 * Math.PI);
        x.fill();
        x.stroke();
      }
  });
}
