import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { settings, type DB } from "./db";
export function serverMode(bb: BbPluginApi, db: DB) {
  if (process.platform !== "darwin") return;
  bb.background.service("server-on-ac", {
    async start(signal) {
      let child: ChildProcess | undefined;
      function stop() {
        child?.kill();
        child = undefined;
      }
      try {
        while (!signal.aborted) {
          if (settings(db).awakeOnAC) {
            if (!child) {
              const proc = spawn(
                "/usr/bin/caffeinate",
                ["-s", "-w", String(process.pid)],
                { stdio: "ignore" },
              );
              child = proc;
              proc.on("error", () =>
                bb.log.warn("Не удалось включить серверный режим питания"),
              );
              proc.once("exit", () => {
                if (child === proc) child = undefined;
              });
            }
          } else stop();
          await pause(5000, undefined, { signal }).catch(() => {});
        }
      } finally {
        stop();
      }
    },
  });
}
