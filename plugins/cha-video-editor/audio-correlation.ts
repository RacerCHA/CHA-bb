import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const hz = 100,
  sampleRate = 8000;
export const fftBinary =
  ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ??
  "ffmpeg";
export async function audioEnvelope(file: string, signal: AbortSignal) {
  const proc = spawn(
    fftBinary,
    [
      "-nostdin",
      "-v",
      "error",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-vn",
      "-af",
      "highpass=f=130",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-f",
      "s16le",
      "pipe:1",
    ],
    { signal, stdio: ["ignore", "pipe", "pipe"] },
  );
  const finish = new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(Error("Не удалось извлечь камеру для синхронизации")),
    );
  });
  void finish.catch(() => {});
  proc.stderr.resume();
  let n = 0,
    sum = 0;
  let carry: Buffer = Buffer.alloc(0);
  const blocks: number[] = [];
  for await (const part of proc.stdout) {
    const b = carry.length ? Buffer.concat([carry, part]) : (part as Buffer);
    let i = 0;
    for (; i + 1 < b.length; i += 2) {
      const v = b.readInt16LE(i);
      sum += v * v;
      if (++n === sampleRate / hz) {
        blocks.push(Math.log1p(Math.sqrt(sum / n)));
        n = 0;
        sum = 0;
      }
    }
    carry = b.subarray(i);
  }
  await finish;
  return Float32Array.from(blocks);
}
function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const arg = ((inverse ? 2 : -2) * Math.PI) / size,
      wr = Math.cos(arg),
      wi = Math.sin(arg);
    for (let pos = 0; pos < n; pos += size) {
      let cr = 1,
        ci = 0;
      for (let j = 0; j < size / 2; j++) {
        const a = pos + j,
          b = a + size / 2,
          tr = cr * re[b] - ci * im[b],
          ti = cr * im[b] + ci * re[b];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}
function statistics(data: Float32Array) {
  const sum = new Float64Array(data.length + 1),
    square = new Float64Array(data.length + 1);
  for (let i = 0; i < data.length; i++) {
    sum[i + 1] = sum[i] + data[i];
    square[i + 1] = square[i] + data[i] * data[i];
  }
  return { sum, square };
}
function windowScore(a: Float32Array, b: Float32Array, lag: number) {
  const start = Math.max(0, lag),
    n = Math.min(a.length - start, b.length + Math.min(0, lag));
  let x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0;
  for (let i = 0; i < n; i++) {
    const u = a[start + i],
      v = b[start - lag + i];
    x += u;
    y += v;
    xx += u * u;
    yy += v * v;
    xy += u * v;
  }
  return (
    (xy - (x * y) / n) /
    Math.sqrt(Math.max(1e-12, (xx - (x * x) / n) * (yy - (y * y) / n)))
  );
}
function coarse(a: Float32Array) {
  const result = new Float32Array(Math.floor(a.length / 10));
  for (let i = 0; i < result.length; i++) {
    let sum = 0;
    for (let j = 0; j < 10; j++) sum += a[i * 10 + j];
    result[i] = sum / 10;
  }
  return result;
}
// Positive lag means the camera begins later than the master's original recording.
export function correlateEnvelopes(master: Float32Array, camera: Float32Array) {
  const a = coarse(master),
    b = coarse(camera);
  const shorter = Math.min(a.length, b.length),
    minimum = Math.min(120, Math.max(10, Math.ceil(shorter * 0.45)));
  if (shorter < minimum)
    return { seconds: 0, confidence: 0, matched: false, overlap: 0 };
  let n = 1;
  while (n < a.length + b.length) n *= 2;
  const real = new Float64Array(n),
    imag = new Float64Array(n),
    br = new Float64Array(n),
    bi = new Float64Array(n);
  real.set(a);
  br.set(b);
  fft(real, imag, false);
  fft(br, bi, false);
  for (let i = 0; i < n; i++) {
    const r = real[i],
      j = imag[i];
    real[i] = r * br[i] + j * bi[i];
    imag[i] = j * br[i] - r * bi[i];
  }
  fft(real, imag, true);
  const A = statistics(a),
    B = statistics(b);
  let peak = -1,
    lag = 0;
  const scores = new Float32Array(a.length + b.length);
  for (let k = minimum - b.length; k <= a.length - minimum; k++) {
    const x = Math.max(k, 0),
      y = Math.max(-k, 0),
      m = Math.min(a.length - x, b.length - y);
    const sx = A.sum[x + m] - A.sum[x],
      sy = B.sum[y + m] - B.sum[y];
    const va = A.square[x + m] - A.square[x] - (sx * sx) / m,
      vb = B.square[y + m] - B.square[y] - (sy * sy) / m;
    const score =
      va / m > 0.001 && vb / m > 0.001
        ? (real[(k + n) % n] - (sx * sy) / m) / Math.sqrt(va * vb)
        : 0;
    scores[k + b.length] = score;
    if (score > peak) {
      peak = score;
      lag = k;
    }
  }
  let alternate = 0;
  for (let k = minimum - b.length; k <= a.length - minimum; k++)
    if (Math.abs(k - lag) > 5)
      alternate = Math.max(alternate, scores[k + b.length]);
  let fineLag = lag * 10,
    fineScore = -1;
  for (let k = lag * 10 - 10; k <= lag * 10 + 10; k++) {
    const score = windowScore(master, camera, k);
    if (score > fineScore) {
      fineScore = score;
      fineLag = k;
    }
  }
  const separation = Math.max(0, peak - alternate);
  const confidence = Math.min(
    1,
    Math.max(0, Math.min(peak, fineScore)) * Math.min(1, separation / 0.14),
  );
  return {
    seconds: fineLag / hz,
    confidence,
    matched: confidence >= 0.52,
    overlap:
      Math.min(
        master.length - Math.max(0, fineLag),
        camera.length - Math.max(0, -fineLag),
      ) / hz,
  };
}
