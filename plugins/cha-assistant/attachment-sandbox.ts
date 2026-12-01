import { spawn } from "node:child_process";
import { existsSync, realpathSync, readdirSync } from "node:fs";

type Tool = "ffmpeg" | "pdftotext" | "pdftoppm" | "python3";
const cltPython =
  "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework";
const unavailable = "Изолированное чтение этого формата недоступно на сервере.";
const limited = "Обработка вложения остановлена по лимиту ресурсов.";

// No user profile, network, Mach services, subprocesses, or writable files.
// Only the selected binary, system frameworks and package libraries are visible.
const macProfile = `(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-exec (literal (param "TOOL")))
(allow file-read* file-map-executable
  (literal (param "TOOL"))
  (subpath "/usr/lib")
  (subpath "/System/Library")
  (regex #"^/(opt/homebrew|usr/local)/Cellar/[^/]+/[^/]+/lib/.*[.]dylib$"))
(allow file-read-metadata
  (subpath "/usr") (subpath "/opt/homebrew") (subpath "/Library/Developer/CommandLineTools"))
(allow file-read* (literal "/dev/random") (literal "/dev/urandom")
  (subpath "/System/Library/Fonts")
  (regex #"^/(opt/homebrew|usr/local)/Cellar/poppler[^/]*/[^/]+/share/poppler/"))
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "machdep.cpu.")
  (sysctl-name "kern.ostype") (sysctl-name "kern.osrelease")
  (sysctl-name "kern.osversion") (sysctl-name "kern.osproductversion"))`;

function macCommand(tool: Tool, args: readonly string[]) {
  const candidates =
    tool === "python3"
      ? [
          cltPython +
            "/Versions/Current/Resources/Python.app/Contents/MacOS/Python",
        ]
      : ["/opt/homebrew/bin/" + tool, "/usr/local/bin/" + tool];
  const installed = candidates.find(existsSync);
  if (!installed || !existsSync("/usr/bin/sandbox-exec"))
    throw Error(unavailable);
  const binary = realpathSync(installed);
  // A locally installed symlink must still resolve to its package installation.
  if (
    !binary.startsWith(cltPython + "/") &&
    !/^\/(opt\/homebrew|usr\/local)\/Cellar\/[^/]+\/[^/]+\/bin\/[a-z0-9]+$/.test(
      binary,
    )
  )
    throw Error(unavailable);
  const profile =
    tool === "python3"
      ? macProfile +
        `(allow file-read* file-map-executable (subpath "${cltPython}"))`
      : macProfile;
  return [
    "/usr/sbin/taskpolicy",
    "-m",
    "384",
    "/usr/bin/sandbox-exec",
    "-p",
    profile,
    "-D",
    "TOOL=" + binary,
    binary,
    ...args,
  ];
}

function linuxCommand(tool: Tool, args: readonly string[]) {
  const binary = "/usr/bin/" + tool;
  if (!existsSync("/usr/bin/bwrap") || !existsSync(binary))
    throw Error(unavailable);
  const arch = { x64: "x86_64-linux-gnu", arm64: "aarch64-linux-gnu" }[
    process.arch as string
  ];
  if (!arch) throw Error(unavailable);
  const mounts: string[] = [];
  function bind(source: string, dest = source) {
    if (existsSync(source))
      mounts.push("--ro-bind", realpathSync(source), dest);
  }
  bind(binary);
  for (const root of ["/usr/lib/", "/lib/"]) bind(root + arch);
  for (const path of [
    "/lib64/ld-linux-x86-64.so.2",
    "/lib/ld-linux-aarch64.so.1",
    "/usr/share/fonts",
    "/usr/share/poppler",
  ])
    bind(path);
  if (tool === "python3") {
    for (const dir of readdirSync("/usr/lib"))
      if (/^python3[.]\d+$/.test(dir)) bind("/usr/lib/" + dir);
  }
  return [
    "/usr/bin/bwrap",
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    ...mounts,
    "--remount-ro",
    "/",
    "--chdir",
    "/",
    "--",
    binary,
    ...args,
  ];
}

let active = 0;
/** Call only with code-defined tools and arguments. Untrusted data enters only via stdin. */
export async function runAttachmentTool(
  tool: Tool,
  args: readonly string[],
  input: Buffer,
  options: { maxOutputBytes: number; timeoutMs: number },
): Promise<Buffer> {
  if (active >= 3)
    throw Error("Обработчик вложений занят. Повтори чтение позже.");
  const maxOutput = Math.min(options.maxOutputBytes, 24 * 1024 * 1024);
  const timeout = Math.min(options.timeoutMs, 30000);
  const mac = process.platform === "darwin";
  if (!mac && process.platform !== "linux") throw Error(unavailable);
  const command = mac ? macCommand(tool, args) : linuxCommand(tool, args);
  // The shell sees a constant program. Neither filenames nor attachment contents enter it.
  const limits =
    `ulimit -c 0 && ulimit -n 96 && ulimit -t ${Math.max(1, Math.ceil(timeout / 1000))} && ` +
    (mac ? "" : "ulimit -v 786432 && ") +
    'exec "$@"';
  active++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const child = spawn("/bin/sh", ["-c", limits, "attachment", ...command], {
        cwd: "/",
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: "/nonexistent" },
        stdio: ["pipe", "pipe", "ignore"],
      });
      const chunks: Buffer[] = [];
      let size = 0,
        stopped = false;
      const stop = () => {
        stopped = true;
        child.kill("SIGKILL");
      };
      const timer = setTimeout(stop, timeout);
      child.stdin.on("error", () => {});
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxOutput) stop();
        else if (!stopped) chunks.push(chunk);
      });
      child.on("error", () => reject(Error(unavailable)));
      child.on("close", (code) => {
        clearTimeout(timer);
        if (stopped) reject(Error(limited));
        else if (code !== 0)
          reject(Error("Изолированный обработчик не смог прочитать вложение."));
        else resolve(Buffer.concat(chunks));
      });
      child.stdin.end(input);
    });
  } finally {
    active--;
  }
}
