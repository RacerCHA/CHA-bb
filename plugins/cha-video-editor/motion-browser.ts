// Project scripts run in a disposable OS-restricted process and never in the BB page.
import puppeteer, { type Browser } from "puppeteer-core";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

async function launchIsolated(
  options: { signal?: AbortSignal; width?: number; height?: number } = {},
): Promise<{ browser: Browser; close: () => Promise<void> }> {
  options.signal?.throwIfAborted();
  const darwin = process.platform === "darwin";
  const chrome = [
    process.env.CHA_CHROME,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    ...(darwin
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [
          "/usr/bin/chromium",
          "/usr/bin/google-chrome",
          "/usr/bin/chromium-browser",
        ]),
  ].find((p): p is string => !!p && existsSync(p));
  if (!chrome)
    throw Error("Для автономной композиции требуется локальный Chromium.");
  const wrapper = darwin ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
  if (!existsSync(wrapper))
    throw Error(
      "Недоступна изоляция сети: установите bubblewrap или используйте системный sandbox macOS.",
    );
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "cha-motion-")));
  const flags = await puppeteer.defaultArgs({
    headless: true,
    userDataDir: darwin ? scratch : "/tmp/profile",
  });
  // Chromium cannot nest its Seatbelt in an already restricted Seatbelt process. Both
  // the browser and all children are instead confined by the outer network boundary.
  flags.push(
    "--no-sandbox",
    "--disable-breakpad",
    "--disable-crash-reporter",
    "--disable-background-networking",
    "--disable-extensions",
    "--no-proxy-server",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--remote-debugging-pipe",
  );
  const profile =
    "(version 1)(allow default)(deny network*)(allow network-bind (local unix-socket))(allow network-inbound (local unix-socket))" +
    '(deny file-read-data (subpath "/Users")(subpath "/Volumes")(subpath "/private/tmp"))(deny file-write*)' +
    "(allow file-write* (subpath " +
    JSON.stringify(scratch) +
    ') (regex #"/com[.]google[.]Chrome[.][^/]+(/|$)") (literal "/dev/null"))';
  const prefix = darwin
    ? ["-p", profile, chrome]
    : [
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        ...["/usr", "/opt", "/lib", "/lib64", "/etc/fonts", "/etc/ld.so.cache"]
          .filter(existsSync)
          .flatMap((p) => ["--ro-bind", p, p]),
        "--",
        chrome,
      ];
  let browser: Browser;
  try {
    browser = await puppeteer.launch({
      executablePath: wrapper,
      ignoreDefaultArgs: true,
      args: [...prefix, ...flags],
      pipe: true,
      headless: true,
      protocolTimeout: 45000,
      timeout: 50000,
      signal: options.signal,
      defaultViewport: {
        width: options.width ?? 960,
        height: options.height ?? 540,
        deviceScaleFactor: 1,
      },
      env: {
        HOME: darwin ? scratch : "/tmp",
        TMPDIR: darwin ? scratch : "/tmp",
        LANG: "en_US.UTF-8",
        PATH: dirname(chrome) + ":/usr/bin:/bin",
      },
    });
  } catch (e) {
    await rm(scratch, { recursive: true, force: true });
    throw e;
  }
  const stop = () => {
    browser.process()?.kill("SIGKILL");
  };
  options.signal?.addEventListener("abort", stop, { once: true });
  const close = async () => {
    options.signal?.removeEventListener("abort", stop);
    await browser.close().catch(stop);
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  };
  if (options.signal?.aborted) {
    stop();
    await close();
    options.signal.throwIfAborted();
  }
  return { browser, close };
}

// A renderer can request multiple clips during a long Deliver job. Queue Chromium
// instances before launch, release capacity even on a failed startup or cancellation.
let running = 0;
const waiters: Array<() => void> = [];
export async function launchOfflineBrowser(
  options: { signal?: AbortSignal; width?: number; height?: number } = {},
) {
  options.signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const take = () => {
      options.signal?.removeEventListener("abort", abort);
      running++;
      resolve();
    };
    const abort = () => {
      const i = waiters.indexOf(take);
      if (i >= 0) waiters.splice(i, 1);
      reject(options.signal?.reason ?? Error("Отменено"));
    };
    if (running < 2) take();
    else {
      waiters.push(take);
      options.signal?.addEventListener("abort", abort, { once: true });
    }
  });
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      running--;
      waiters.shift()?.();
    }
  };
  try {
    const lease = await launchIsolated(options);
    return {
      browser: lease.browser,
      close: async () => {
        try {
          await lease.close();
        } finally {
          release();
        }
      },
    };
  } catch (e) {
    release();
    throw e;
  }
}
