import { getAudioFxRuntimeScript } from "@hyperframes/core/audio-fx-runtime";
import { parseAudioFxChain } from "@hyperframes/core/audio-fx";
import { launchOfflineBrowser } from "./motion-browser.ts";

// The DSP page receives only interleaved PCM and validated graph data. Composition
// JavaScript never enters this realm. AudioWorklet modules are created by the pinned runtime.
export async function motionDSP(signal: AbortSignal) {
  const lease = await launchOfflineBrowser({ signal });
  try {
    const page = await lease.browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      if (req.url() === "https://audio.invalid/" && req.isNavigationRequest())
        void req
          .respond({
            contentType: "text/html",
            body: "<!doctype html><title>Audio</title>",
            headers: {
              "content-security-policy":
                "default-src 'none'; script-src 'unsafe-inline' data: blob:; worker-src data: blob:",
            },
          })
          .catch(() => {});
      else void req.abort().catch(() => {});
    });
    await page.goto("https://audio.invalid/", { waitUntil: "load" });
    await page.evaluate(getAudioFxRuntimeScript());
    const run = async (
      input: Float32Array,
      fx: string,
      automation?: string,
      elapsed = 0,
    ) => {
      parseAudioFxChain(fx);
      const bytes = Buffer.from(
        input.buffer,
        input.byteOffset,
        input.byteLength,
      );
      await page.evaluate(
        "globalThis.pcm=new Uint8Array(" + bytes.length + ")",
      );
      const chunk = 256 * 1024;
      for (let i = 0; i < bytes.length; i += chunk) {
        signal.throwIfAborted();
        await page.evaluate(
          (b: string, pos: number) => {
            const s = atob(b),
              a = (globalThis as any).pcm;
            for (let i = 0; i < s.length; i++) a[pos + i] = s.charCodeAt(i);
          },
          bytes.subarray(i, i + chunk).toString("base64"),
          i,
        );
      }
      const length = await page.evaluate(
        async (fx: string, aut: string | undefined, elapsed: number) => {
          const w = globalThis as any,
            source = new Float32Array(w.pcm.buffer),
            n = source.length / 2;
          const a = new Float32Array(n),
            b = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            a[i] = source[i * 2];
            b[i] = source[i * 2 + 1];
          }
          const result = await w.__HF_AUDIO_FX.render(
            [a, b],
            48000,
            fx,
            aut,
            elapsed,
          );
          const out = new Float32Array(result[0].length * 2);
          for (let i = 0; i < result[0].length; i++) {
            out[i * 2] = result[0][i];
            out[i * 2 + 1] = result[1][i];
          }
          w.pcm = new Uint8Array(out.buffer);
          return out.byteLength;
        },
        fx,
        automation,
        elapsed,
      );
      const result = new Float32Array(length / 4),
        out = Buffer.from(result.buffer);
      for (let i = 0; i < length; i += chunk) {
        signal.throwIfAborted();
        const b = await page.evaluate(
          (pos: number, n: number) => {
            const a = (globalThis as any).pcm.subarray(pos, pos + n);
            let s = "";
            for (let j = 0; j < a.length; j += 8192)
              s += String.fromCharCode(...a.subarray(j, j + 8192));
            return btoa(s);
          },
          i,
          chunk,
        );
        Buffer.from(b, "base64").copy(out, i);
      }
      await page.evaluate("delete globalThis.pcm");
      return result;
    };
    return { run, close: lease.close };
  } catch (e) {
    await lease.close();
    throw e;
  }
}
