import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Lookup } from "./finishing.ts";
import type { Project, Timeline } from "./model.ts";

export const lutMigration =
  "CREATE TABLE lut_content(digest TEXT PRIMARY KEY, cube TEXT NOT NULL)";
export const scopeContentMigration =
  "CREATE TABLE scope_content(digest TEXT PRIMARY KEY, rgb BLOB NOT NULL)";
type Database = ReturnType<BbPluginApi["storage"]["database"]>;
type StoredLookup = Omit<Lookup, "cube"> &
  ({ digest: string } | { cube: string });
type Ref = NonNullable<Timeline["scopeReference"]>;
type StoredReference = Ref | (Omit<Ref, "rgb"> & { digest: string });
type StoredTimeline = Omit<Timeline, "luts" | "scopeReference"> & {
  luts?: StoredLookup[];
  scopeReference?: StoredReference;
};

export function lutStorage(db: Database) {
  function compact(t: Timeline): StoredTimeline {
    if(t.sequences){
      const {sequences,...body}=t;
      const others=Object.fromEntries(Object.entries(sequences.others).map(([id,seq])=>[id,compact(seq)]));
      return {...compact(body), sequences:{...sequences,others:others as Record<string,Timeline>}};
    }
    if(t.looks?.some(l=>l.image)){
      const looks=t.looks.map(l=>{
        if(!l.image)return l;
        const {image,...info}=l,bytes=Buffer.from(image,"base64"),imageDigest=createHash("sha256").update(bytes).digest("hex");
        db.prepare("INSERT OR IGNORE INTO scope_content(digest,rgb) VALUES(?,?)").run(imageDigest,bytes);
        return {...info,imageDigest};
      });
      t={...t,looks};
    }
    if (!t.luts?.length && !t.scopeReference) return t;
    let ref: StoredReference | undefined = t.scopeReference;
    if (ref) {
      const { rgb, ...info } = ref,
        bytes = Buffer.from(rgb, "base64"),
        digest = createHash("sha256").update(bytes).digest("hex");
      db.prepare(
        "INSERT OR IGNORE INTO scope_content(digest,rgb) VALUES(?,?)",
      ).run(digest, bytes);
      ref = { ...info, digest };
    }
    const luts = t.luts?.map(({ id, name, cube }) => {
      const digest = createHash("sha256").update(cube).digest("hex");
      if (!db.prepare("SELECT 1 FROM lut_content WHERE digest=?").get(digest))
        db.prepare(
          "INSERT OR IGNORE INTO lut_content(digest,cube) VALUES(?,?)",
        ).run(digest, cube);
      return { id, name, digest };
    });
    return { ...t, luts, scopeReference: ref };
  }
  function hydrate(t: StoredTimeline): Timeline {
    if(t.sequences){
      const {sequences,...body}=t;
      return {...hydrate(body),sequences:{...sequences,others:Object.fromEntries(Object.entries(sequences.others).map(([id,seq])=>[id,hydrate(seq)]))}};
    }
    if(t.looks?.some(l=>"imageDigest" in l)){
      const looks=t.looks.map(l=>{
        if(!("imageDigest" in l))return l;
        const {imageDigest,...info}=l;
        const row=db.prepare("SELECT rgb FROM scope_content WHERE digest=?").get(imageDigest) as {rgb:Buffer}|undefined;
        if(!row)throw Error("Изображение стилла отсутствует: "+l.name);
        return {...info,image:row.rgb.toString("base64")};
      });
      t={...t,looks};
    }
    if (!t.luts?.length && !t.scopeReference) return t as Timeline;
    const stored = t.scopeReference;
    let ref: Ref | undefined;
    if (stored && "digest" in stored) {
      const { digest, ...info } = stored;
      const row = db
        .prepare("SELECT rgb FROM scope_content WHERE digest=?")
        .get(digest) as { rgb: Buffer } | undefined;
      if (!row) throw Error("Не найден сохранённый референс " + stored.name);
      ref = { ...info, rgb: row.rgb.toString("base64") };
    } else ref = stored;
    const luts = t.luts?.map((l) => {
      if ("cube" in l) return l;
      const row = db
        .prepare("SELECT cube FROM lut_content WHERE digest=?")
        .get(l.digest) as { cube: string } | undefined;
      if (!row)
        throw Error("В хранилище отсутствуют данные LUT «" + l.name + "»");
      return { id: l.id, name: l.name, cube: row.cube };
    });
    return { ...t, luts, scopeReference: ref };
  }
  return {
    encodeTimeline: (t: Timeline) => JSON.stringify(compact(t)),
    decodeTimeline: (json: string) => hydrate(JSON.parse(json)),
    encodeSnapshot: (p: Project) =>
      JSON.stringify({ ...p, timeline: compact(p.timeline) }),
    decodeSnapshot: (json: string): Project => {
      const p = JSON.parse(json);
      return { ...p, timeline: hydrate(p.timeline) };
    },
  };
}
