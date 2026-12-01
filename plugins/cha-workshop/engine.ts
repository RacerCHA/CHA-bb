import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Project, Revision } from "./types";

interface Engine {
  dataRoot: string;
  pluginRoot: string;
  store: {
    listProjects(): Promise<Project[]>;
    createProject(input: Partial<Project>): Promise<Project>;
    getProject(id: string): Promise<Project>;
    getRevision(id: string, rev: string): Promise<Revision>;
    listRevisions(id: string): Promise<Revision[]>;
    filePath(id: string, rev: string, name: string): Promise<string>;
  };
  dispatch(action: string, args: Record<string, unknown>): Promise<any>;
}
let loaded: Promise<Engine> | undefined;
async function resolveEngine(): Promise<Engine> {
  const candidates = [path.join(import.meta.dirname, "engine"), path.join(import.meta.dirname, "../engine")];
  let root = process.env.CAD_PLUGIN_ROOT;
  if (!root) {
    for (const dir of candidates) {
      try { await fs.access(path.join(dir, "src/server/service.mjs")); root = dir; break; }
      catch { continue; }
    }
  }
  if (!root) throw Error("Задайте CAD_PLUGIN_ROOT в окружении сервера BB.");
  return import(pathToFileURL(path.join(root, "src/server/service.mjs")).href);
}
export function engine() {
  return (loaded ??= resolveEngine().catch((error) => {
    loaded = undefined;
    throw error;
  }));
}
