import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PoolCatalog } from "./pool-model.ts";
import type { Link } from "./pool-files.ts";
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export const poolRootMigration="CREATE TABLE footage_roots(project TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,PRIMARY KEY(project,id),UNIQUE(project,path))";
export const poolMigration = [
  "CREATE TABLE pool_catalog(project TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(project,seq))",
  "CREATE TABLE pool_link(project TEXT NOT NULL,media TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(project,media))",
].join(";");
export function catalogStorage(db: DB) {
  const enabled = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='pool_catalog'")
    .get();
  const read = (project: string, seq: number): PoolCatalog | undefined => {
    if (!enabled) return;
    const row = db
      .prepare(
        "SELECT data FROM pool_catalog WHERE project=? AND seq<=? ORDER BY seq DESC LIMIT 1",
      )
      .get(project, seq) as { data: string } | undefined;
    return row && JSON.parse(row.data);
  };
  const prune = (p: string, seq: number) => {
    if (enabled)
      db.prepare("DELETE FROM pool_catalog WHERE project=? AND seq>?").run(
        p,
        seq,
      );
  };
  const write = (p: string, seq: number, c: PoolCatalog) =>
    db
      .prepare("INSERT INTO pool_catalog VALUES(?,?,?)")
      .run(p, seq, JSON.stringify(c));
  const links = (p: string): Record<string, Link> =>
    enabled
      ? Object.fromEntries(
          (
            db
              .prepare("SELECT media,data FROM pool_link WHERE project=?")
              .all(p) as { media: string; data: string }[]
          ).map((r) => [r.media, JSON.parse(r.data)]),
        )
      : {};
  const link = (p: string, id: string, l: Link) =>
    db
      .prepare(
        "INSERT INTO pool_link VALUES(?,?,?) ON CONFLICT(project,media) DO UPDATE SET data=excluded.data",
      )
      .run(p, id, JSON.stringify(l));
  return {
    read,
    prune,
    write,
    links,
    link,
    copy(source: string, dest: string, seq: number) {
      if (!enabled) return;
      const c = read(source, seq);
      if (c) write(dest, 0, c);
      db.prepare(
        "INSERT INTO pool_link SELECT ?,l.media,l.data FROM pool_link l JOIN pool p ON p.media=l.media AND p.project=l.project WHERE l.project=?",
      ).run(dest, source);
    },
  };
}
