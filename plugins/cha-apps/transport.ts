import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";

type Data = Record<string, unknown>;
type Catalog = Record<string, { annotations?: { readOnlyHint?: boolean } }>;
type ToolResponse = { isError?: boolean; content?: unknown[]; structuredContent?: unknown };

function isObject(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function launch() {
  // Desktop BB may have a shorter PATH than the user's login shell.
  const path = [process.env.PATH, join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
    .filter(Boolean).join(delimiter);
  return spawn("codex", ["app-server", "--listen", "stdio://"], {
    cwd: homedir(), env: { ...process.env, PATH: path }, stdio: ["pipe", "pipe", "ignore"],
  });
}

class Session {
  private child = launch();
  private lines = createInterface({ input: this.child.stdout });
  readonly stopped = new Promise<void>((resolve) => this.child.once("close", () => resolve()));
  private sequence = 0;
  private pending?: { id: number; accept(value: unknown): void; reject(error: Error): void };
  private threadId?: string;
  private catalog: Catalog = {};
  private closed?: Error;

  get ended() { return Boolean(this.closed); }

  constructor() {
    this.lines.on("line", (line) => {
      let message;
      try { message = JSON.parse(line); } catch {
        this.close(new Error("Codex Apps returned invalid protocol data."));
        return;
      }
      if (!isObject(message)) return;
      if (typeof message.method === "string") {
        if (message.id != null) {
          // Never supply an approval, a credential, or a user response.
          this.send({ id: message.id, error: { code: -32601, message: "Interactive requests are unsupported." } });
          this.close(new Error("Codex Apps requires interactive authorization or input."));
        }
        return;
      }
      const pending = this.pending;
      if (!pending || pending.id !== message.id) return;
      this.pending = undefined;
      if (message.error) {
        // Provider errors can contain arguments and account data.
        const code = isObject(message.error) && typeof message.error.code === "number" ? message.error.code : "unknown";
        pending.reject(new Error(`Codex Apps RPC failed (code ${code}).`));
      } else {
        pending.accept(message.result);
      }
    });
    this.child.stdin.on("error", () => this.close(new Error("Codex Apps connection closed.")));
    this.child.stdout.on("error", () => this.close(new Error("Codex Apps connection closed.")));
    this.child.once("error", () => this.close(new Error("Could not start the installed Codex app-server.")));
    this.child.once("close", () => this.close(new Error("Codex app-server exited.")));
  }

  private send(message: Data) {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private rpc<T>(method: string, params: Data) {
    if (this.closed) return Promise.reject<T>(this.closed);
    return new Promise<T>((resolve, reject) => {
      const id = ++this.sequence;
      this.pending = { id, accept: (value) => resolve(value as T), reject };
      this.send({ id, method, params });
    });
  }

  async call(tool: string, args: Data, mode: "read" | "write") {
    if (!this.threadId) {
      await this.rpc("initialize", {
        clientInfo: { name: "cha-apps", title: "BB CHA Apps", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      this.send({ method: "initialized" });
      const { thread } = await this.rpc<{ thread: { id: string } }>("thread/start", {
        ephemeral: true, cwd: homedir(), sandbox: "read-only", approvalPolicy: "never",
      });
      const status = await this.rpc<{ data: Array<{ name: string; tools: Catalog }> }>("mcpServerStatus/list", {
        threadId: thread.id, serverName: "codex_apps",
      });
      const server = status.data.find((s) => s.name === "codex_apps");
      if (!server?.tools || !Object.keys(server.tools).length) throw new Error("Codex Apps catalog is unavailable.");
      this.catalog = server.tools;
      this.threadId = thread.id;
    }
    const registered = this.catalog[tool];
    if (!registered) throw new Error(`Connector method ${tool} is unavailable in this Codex account.`);
    if (mode === "read" && registered.annotations?.readOnlyHint !== true) {
      throw new Error(`Codex Apps does not identify ${tool} as read-only.`);
    }
    try {
      const result = await this.rpc<ToolResponse>("mcpServer/tool/call", {
        threadId: this.threadId, server: "codex_apps", tool, arguments: args,
      });
      if (result?.isError) {
        const first = result.content?.[0];
        if (mode === "read" && tool === "google_calendar.read_event" && isObject(first) && typeof first.text === "string") {
          const missing = /^HTTPError:\s*(404|410)\b/.exec(first.text);
          if (missing) throw new Error(`Google Calendar event not found (${missing[1]})`);
        }
        throw new Error(`Codex Apps reported an error for ${tool}.`);
      }
      if (!isObject(result?.structuredContent)) throw new Error(`Missing structured response from ${tool}.`);
      return result.structuredContent;
    } catch (error) {
      if (mode === "write") {
        const message = error instanceof Error ? error.message : "Codex Apps call failed.";
        throw new Error(message + " Write outcome unconfirmed. Check the service before any further action.");
      }
      throw error;
    }
  }

  close(reason: Error) {
    if (this.closed) return;
    this.closed = reason;
    this.pending?.reject(reason);
    this.pending = undefined;
    this.lines.close();
    this.child.stdin.end();
    if (this.child.pid && this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGTERM");
      const force = setTimeout(() => this.child.kill("SIGKILL"), 2000);
      force.unref();
      this.child.once("close", () => clearTimeout(force));
    }
  }
}

export class AppsTransport {
  private session?: Session;
  private tail: Promise<void> = Promise.resolve();
  private idle?: NodeJS.Timeout;
  private disposed = false;

  call(tool: string, args: Data, mode: "read" | "write", callerSignal: AbortSignal) {
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(60_000)]);
    // A provider interaction belongs to the single active call. Queued calls
    // check their deadline again before opening or submitting anything.
    const result = this.tail.then(async () => {
      signal.throwIfAborted();
      if (this.disposed) throw new Error("CHA Apps was unloaded.");
      clearTimeout(this.idle);
      if (!this.session || this.session.ended) this.session = new Session();
      const session = this.session;
      const abort = () => session.close(new Error("Codex Apps call timed out or was cancelled."));
      signal.addEventListener("abort", abort, { once: true });
      try {
        return await session.call(tool, args, mode);
      } catch (error) {
        session.close(new Error("Codex Apps session closed after a failed call."));
        throw error;
      } finally {
        signal.removeEventListener("abort", abort);
        if (!this.disposed && !session.ended) {
          this.idle = setTimeout(() => session.close(new Error("Codex Apps session expired.")), 120_000);
          this.idle.unref();
        }
      }
    });
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.idle);
    this.session?.close(new Error("CHA Apps was unloaded."));
    return this.session?.stopped;
  }
}
