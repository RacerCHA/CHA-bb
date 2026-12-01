import { profile } from "./profile";
import { socialService } from "./social-service";
import { repository } from "./platforms";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { contract, type Channel, type Relevance } from "./contract";

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  db.exec(`
    CREATE TABLE IF NOT EXISTS marks (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pins (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
  `);
  const changed = () => {
    bb.rpc.experimental_invalidate(["organizer"]);
    return null;
  };
  bb.events.on("thread.deleted", ({ thread }) => {
    db.prepare("DELETE FROM marks WHERE id=?").run(thread.id);
    changed();
  });
  const repoSchema = z.array(
    z.object({
      name: z.string(),
      html_url: z.string().url(),
      pushed_at: z.string(),
      language: z.string().nullable(),
      default_branch: z.string(),
      stargazers_count: z.number(),
      forks_count: z.number(),
    }),
  );
  let repoCache:
    | { time: number; data: z.infer<typeof repository>[] }
    | undefined;
  bb.rpc.register(contract, {
    ...socialService(bb),
    async repositories() {
      if (!profile.github) return [];
      if (repoCache && Date.now() - repoCache.time < 300_000)
        return repoCache.data;
      const response = await fetch(
        `https://api.github.com/users/${encodeURIComponent(profile.github)}/repos?sort=pushed&per_page=3`,
        {
          headers: { "User-Agent": "CHA-Home" },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!response.ok) throw new Error("GitHub HTTP " + response.status);
      const data = repoSchema
        .parse(await response.json())
        .map((r) => ({
          name: r.name,
          url: r.html_url,
          pushed: r.pushed_at,
          language: r.language,
          branch: r.default_branch,
          stars: r.stargazers_count,
          forks: r.forks_count,
        }));
      repoCache = { time: Date.now(), data };
      return data;
    },
    organizer() {
      const prefs = db.prepare("SELECT key,value FROM preferences").all() as {
        key: string;
        value: number;
      }[];
      const flags = Object.fromEntries(
        prefs.map((p) => [p.key, Boolean(p.value)]),
      );
      const marks = db.prepare("SELECT id,value FROM marks").all() as {
        id: string;
        value: Relevance;
      }[];
      const pins = db.prepare("SELECT id FROM pins ORDER BY rowid").all() as {
        id: string;
      }[];
      return {
        marks: Object.fromEntries(marks.map((row) => [row.id, row.value])),
        pinnedGroups: pins.map((row) => row.id),
        showProject: flags.showProject ?? true,
        showStatus: flags.showStatus ?? true,
        hideAssistantThreads: flags.hideAssistantThreads ?? false,
      };
    },
    mark({ id, value }) {
      if (value === "neutral")
        db.prepare("DELETE FROM marks WHERE id=?").run(id);
      else
        db.prepare("INSERT OR REPLACE INTO marks VALUES (?,?)").run(id, value);
      return changed();
    },
    pinGroup({ id, pinned }) {
      db.prepare(
        pinned
          ? "INSERT OR IGNORE INTO pins VALUES (?)"
          : "DELETE FROM pins WHERE id=?",
      ).run(id);
      return changed();
    },
    preference({ key, value }) {
      db.prepare("INSERT OR REPLACE INTO preferences VALUES (?,?)").run(
        key,
        Number(value),
      );
      return changed();
    },
    async media({ source }) {
      return (await bb.storage.kv.get<Channel>("channel-" + source)) ??
        { videos: [], checked: null, failed: false };
    },
  });
}
