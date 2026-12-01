import { useLayoutEffect, useRef, useState } from "react";
import { codeValue, type ScopePicture, type Scale } from "./signal-analysis";
export const plotNames = {
  wave: "Яркость",
  overlay: "RGB Overlay",
  parade: "RGB Parade",
  ycc: "Y′CbCr Parade",
  vectors: "Вектороскоп",
  histY: "Гистограмма Y",
  histRGB: "Гистограмма RGB",
  cie: "CIE xy",
};
export type PlotMode = keyof typeof plotNames;
type Options = {
  unit: "IRE" | "code";
  scale: Scale;
  targets: 75 | 100;
  zoom: 1 | 2 | 4;
  skin: boolean;
};
const colors = [
    [255, 96, 115],
    [99, 233, 153],
    [103, 165, 255],
  ],
  mint = [130, 238, 211];
function counts(text: string) {
  return Uint8Array.from(atob(text), (v) => v.charCodeAt(0));
}
export function ScopePlot({
  picture,
  mode,
  opts,
}: {
  picture: ScopePicture;
  mode: PlotMode;
  opts: Options;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [size,setSize]=useState({w:440,h:192});
  useLayoutEffect(()=>{
    if(!ref.current)return;
    const ro=new ResizeObserver(([e])=>{
      const w=Math.max(80,Math.round(e.contentRect.width)),h=Math.max(60,Math.round(e.contentRect.height));
      setSize(old=>old.w===w&&old.h===h?old:{w,h});
    });
    ro.observe(ref.current);return ()=>ro.disconnect();
  },[]);
  useLayoutEffect(() => {
    const c = ref.current!,
      g = c.getContext("2d")!,
      w = (c.width = size.w),
      h = (c.height = size.h);
    const left = 34,
      top = 8,
      right = 10,
      bottom = 18,
      pw = w - left - right,
      ph = h - top - bottom;
    g.fillStyle = "#101217";
    g.fillRect(0, 0, w, h);
    g.font = "11px system-ui";
    function line(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      color = "#343945",
    ) {
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
    }
    function label(s: string, x: number, y: number) {
      g.fillStyle = "#b8c4cb";
      g.fillText(s, x, y);
    }
    const special = mode === "vectors" || mode === "cie",
      histogram = mode === "histY" || mode === "histRGB";
    const plotGrid = (
      src: string,
      cols: number,
      rows: number,
      ch: number,
      stack: boolean,
      overlay: boolean,
    ) => {
      const data = counts(src),
        width = cols * (stack ? ch : 1),
        tile = document.createElement("canvas");
      tile.width = width;
      tile.height = rows;
      const t = tile.getContext("2d")!,
        im = t.createImageData(width, rows);
      for (let k = 0; k < ch; k++)
        for (let y = 0; y < rows; y++)
          for (let x = 0; x < cols; x++) {
            const n = data[(k * rows + y) * cols + x];
            if (!n) continue;
            const i = 4 * (y * width + (stack ? k * cols : 0) + x),
              color = ch > 1 ? colors[k] : mint;
            for (let j = 0; j < 3; j++)
              im.data[i + j] = Math.max(im.data[i + j], (n * color[j]) / 255);
            im.data[i + 3] = 255;
          }
      t.putImageData(im, 0, 0);
      g.imageSmoothingEnabled = overlay;
      if (special) {
        const sz = Math.min(pw, ph),
          x = left + (pw - sz) / 2,
          z = mode === "vectors" ? opts.zoom : 1;
        g.drawImage(
          tile,
          (cols * (1 - 1 / z)) / 2,
          (rows * (1 - 1 / z)) / 2,
          cols / z,
          rows / z,
          x,
          top,
          sz,
          sz,
        );
      } else g.drawImage(tile, left, top, pw, ph);
    };
    if (!special) {
      for (let i = 0; i <= 4; i++) {
        const y = top + (ph * i) / 4;
        line(left, y, left + pw, y);
        const v = 1 - i / 4;
        label(
          histogram
            ? v * 100 + "%"
            : String(opts.unit === "IRE" ? v * 100 : codeValue(v, opts.scale)),
          1,
          y + 4,
        );
      }
      if (histogram) {
        const hist = picture.histogram,
          series = mode === "histY" ? [hist.y] : [hist.r, hist.g, hist.b],
          peak = Math.max(...series.map((s) => Math.max(...s)), 1);
        for (let k = 0; k < series.length; k++) {
          const arr = series[k],
            col = series.length === 1 ? mint : colors[k];
          g.strokeStyle = "rgb(" + col.join(",") + ")";
          g.beginPath();
          arr.forEach((n, j) => {
            const x = left + (j / (hist.y.length - 1)) * pw,
              y = top + ph * (1 - n / peak);
            if (j === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
          });
          g.stroke();
        }
        for (let i = 0; i <= 4; i++)
          label(
            String(codeValue(i / 4, opts.scale)),
            left + (i / 4) * (pw - 20),
            h - 3,
          );
      } else {
        const stack = mode === "parade" || mode === "ycc",
          rgb = mode === "overlay";
        plotGrid(
          mode === "wave"
            ? picture.wave
            : mode === "ycc"
              ? picture.ycc
              : picture.parade,
          picture.cols,
          picture.rows,
          mode === "wave" ? 1 : 3,
          stack,
          rgb,
        );
        const names =
          mode === "parade"
            ? ["R", "G", "B"]
            : mode === "ycc"
              ? ["Y′", "Cb", "Cr"]
              : [mode === "wave" ? "Y′ · Rec.709" : "R + G + B"];
        names.forEach((s, i) => {
          const x = left + (i * pw) / names.length;
          if (i) line(x, top, x, top + ph);
          const chromaAxis = mode === "ycc" && i > 0 && opts.unit === "code";
          label(
            chromaAxis
              ? s +
                  " " +
                  codeValue(0, opts.scale, true) +
                  "–" +
                  codeValue(1, opts.scale, true)
              : s,
            x + 4,
            h - 3,
          );
          if (chromaAxis)
            label(
              String(codeValue(0.5, opts.scale, true)),
              x + 3,
              top + ph / 2 - 3,
            );
        });
      }
    } else {
      const sz = Math.min(pw, ph),
        l = left + (pw - sz) / 2;
      plotGrid(
        mode === "cie" ? picture.cie : picture.vectors,
        picture.vectorSize,
        picture.vectorSize,
        1,
        false,
        false,
      );
      const p = (x: number, y: number) =>
        [l + x * sz, top + (1 - y) * sz] as const;
      if (mode === "cie") {
        const xy = (x: number, y: number) => p(x / 0.8, y / 0.9),
          pts = [xy(0.64, 0.33), xy(0.3, 0.6), xy(0.15, 0.06)];
        pts.forEach((a, i) => {
          const b = pts[(i + 1) % 3];
          line(...a, ...b, "#8494a4");
          label("RGB"[i], a[0] + 3, a[1] - 2);
        });
        const [x, y] = xy(0.3127, 0.329);
        line(x - 4, y, x + 4, y, "#fff");
        line(x, y - 4, x, y + 4, "#fff");
        label("D65", x + 5, y + 10);
        label("x  0 → 0.8", l, h - 2);
        label("y 0.9", l - 30, 13);
      } else {
        const z = opts.zoom,
          center = p(0.5, 0.5);
        line(l, center[1], l + sz, center[1]);
        line(center[0], top, center[0], top + sz);
        g.strokeStyle = "#2d333d";
        for (const fraction of [0.25, 0.5, 0.75, 1]) {
          g.beginPath();
          g.arc(center[0], center[1], (sz * fraction) / 2, 0, 2 * Math.PI);
          g.stroke();
        }
        if (opts.skin) {
          const y = 0.2126 + (0.7152 * 84) / 255;
          const a = p(0.5 - (y / 1.8556) * z, 0.5 + ((1 - y) / 1.5748) * z);
          g.save();
          g.beginPath();
          g.rect(l, top, sz, sz);
          g.clip();
          line(...center, ...a, "#b08b72");
          g.restore();
        }
        for (const [s, r, gc, b] of [
          ["R", 1, 0, 0],
          ["Y", 1, 1, 0],
          ["G", 0, 1, 0],
          ["C", 0, 1, 1],
          ["B", 0, 0, 1],
          ["M", 1, 0, 1],
        ] as const) {
          const y = 0.2126 * r + 0.7152 * gc + 0.0722 * b,
            f = (opts.targets / 100) * z;
          const [x, yp] = p(
            0.5 + ((b - y) / 1.8556) * f,
            0.5 + ((r - y) / 1.5748) * f,
          );
          if (x < l - 1 || x > l + sz + 1 || yp < top - 1 || yp > top + sz + 1)
            continue;
          g.strokeStyle = "#9ba6b2";
          g.strokeRect(x - 3, yp - 3, 6, 6);
          label(s, x + 5, yp + 3);
        }
        label("Cb →   Cr ↑", l, h - 2);
      }
    }
  }, [picture, mode, opts, size]);
  return (
    <canvas
      ref={ref}
      className="cha-scopes-plot"
      aria-label={plotNames[mode]}
    />
  );
}
