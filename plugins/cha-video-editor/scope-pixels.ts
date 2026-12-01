export type SignalPipeline = "delivery8" | "master10";
export type SignalSamples = Uint8Array | Uint8ClampedArray | Uint16Array;

// FFmpeg's packed RGB48LE uses six bytes per pixel even on a big-endian JS host.
export function unpackRGB(
  bytes: Uint8Array,
  pipeline: SignalPipeline,
): SignalSamples {
  if (pipeline === "delivery8") return bytes;
  if (bytes.byteLength % 6 !== 0) throw Error("Неполный кадр RGB48LE");
  const words = new Uint16Array(bytes.byteLength / 2),
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < words.length; i++) words[i] = view.getUint16(2 * i, true);
  return words;
}
export function unpackBase64RGB(
  encoded: string,
  pipeline: SignalPipeline = "delivery8",
) {
  const bytes = Uint8Array.from(atob(encoded), (s) => s.charCodeAt(0));
  return unpackRGB(bytes, pipeline);
}
export function displayImage(
  samples: SignalSamples,
  width: number,
  height: number,
) {
  const out = new ImageData(width, height),
    max = samples instanceof Uint16Array ? 65535 : 255;
  for (let i = 0; i < width * height; i++) {
    for (let ch = 0; ch < 3; ch++)
      out.data[i * 4 + ch] = Math.round((samples[i * 3 + ch] * 255) / max);
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

// Convert the actual limited-range Rec.709 10-bit composite, before codec/chroma
// subsampling. swscale's packed high-depth RGB conversion on some builds maps
// nominal 10-bit white to 65283 instead of 65535, biasing legal-range codes.
export function masterRGB48(
  yuv: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const samples = width * height;
  if (yuv.byteLength !== samples * 6)
    throw Error("Неполная 10-битная проба программы");
  const src = new DataView(yuv.buffer, yuv.byteOffset, yuv.byteLength);
  const bytes = new Uint8Array(samples * 6),
    out = new DataView(bytes.buffer);
  const word = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 65535);
  for (let i = 0; i < samples; i++) {
    const y = (src.getUint16(i * 2, true) - 64) / 876,
      cb = (src.getUint16((samples + i) * 2, true) - 512) / 896,
      cr = (src.getUint16((samples * 2 + i) * 2, true) - 512) / 896;
    const r = y + 1.5748 * cr,
      b = y + 1.8556 * cb,
      g = (y - 0.2126 * r - 0.0722 * b) / 0.7152;
    out.setUint16(i * 6, word(r), true);
    out.setUint16(i * 6 + 2, word(g), true);
    out.setUint16(i * 6 + 4, word(b), true);
  }
  return bytes;
}
