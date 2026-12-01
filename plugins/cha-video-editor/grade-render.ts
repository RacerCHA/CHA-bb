import {keyExpression} from "./grade-motion.ts";
import type {NodeMotion} from "./look-model.ts";
import { createHash } from "node:crypto";
import { writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import {
  inputNode,
  type GradeGraph,
  type GradeWindow,
  type Qualifier,
  type Blend,
} from "./grade-graph.ts";
import { prepareGrade, type NodeTable } from "./grade-pixels.ts";
import type { Lookup } from "./finishing.ts";
function number(v: number) {
  return String(Number(v.toFixed(8)));
}
async function cubeFile(t: NodeTable, dir: string) {
  const hash = createHash("sha256")
      .update(
        new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength),
      )
      .digest("hex")
      .slice(0, 24),
    name = "grade-" + hash + ".cube",
    file = join(dir, name);
  try {
    await access(file);
    return name;
  } catch {}
  const rows = ["LUT_3D_SIZE " + t.size];
  for (let i = 0; i < t.data.length; i += 4) {
    rows.push(
      number(t.data[i]) +
        " " +
        number(t.data[i + 1]) +
        " " +
        number(t.data[i + 2]),
    );
  }
  await writeFile(file, rows.join("\n") + "\n");
  return name;
}
function qualifierExpr(q: Qualifier) {
  const ramp = (d: string, soft: number) =>
    soft === 0
      ? `lte(${d},0)`
      : `(st(9,clip(1-(${d})/${number(soft)},0,1));ld(9)*ld(9)*(3-2*ld(9)))`;
  const hue = ramp(
    `min(abs(ld(7)-${number(q.hue)}),1-abs(ld(7)-${number(q.hue)}))-${number(q.width / 2)}`,
    q.hueSoft,
  );
  const sat = ramp(
    `max(${number(q.satMin)}-ld(8),ld(8)-${number(q.satMax)})`,
    q.soft,
  );
  const lum = ramp(
    `max(${number(q.lumMin)}-ld(6),ld(6)-${number(q.lumMax)})`,
    q.soft,
  );
  const key = `(${hue}*${sat}*${lum})`;
  return [
    "st(0,r(X,Y)/65535)",
    "st(1,g(X,Y)/65535)",
    "st(2,b(X,Y)/65535)",
    "st(3,max(ld(0),max(ld(1),ld(2))))",
    "st(4,min(ld(0),min(ld(1),ld(2))))",
    "st(5,ld(3)-ld(4))",
    "st(6,(ld(3)+ld(4))/2)",
    "st(7,if(gt(ld(5),0),mod(1+if(eq(ld(3),ld(0)),(ld(1)-ld(2))/ld(5),if(eq(ld(3),ld(1)),2+(ld(2)-ld(0))/ld(5),4+(ld(0)-ld(1))/ld(5)))/6,1),0))",
    "st(8,if(gt(ld(5),0),ld(5)/(1-abs(2*ld(6)-1)),0))",
    `65535*(${q.invert ? "1-" : ""}${key})`,
  ].join(";");
}
function windowExpr(w: GradeWindow, aspect: number, strength: string, motion:NodeMotion|undefined, offset:number,count?:number) {
  const value=(p:keyof NodeMotion,v:number)=>keyExpression(motion?.[p],offset,v,count);
  const angle=value("windowRotation",w.rotation), c=motion?.windowRotation?"cos("+angle+"*PI/180)":number(Math.cos(w.rotation*Math.PI/180)),s=motion?.windowRotation?"sin("+angle+"*PI/180)":number(Math.sin(w.rotation*Math.PI/180));
  const dx=`(((X+0.5)/W-(${value("windowX",w.x)}))*${number(aspect)})`,dy=`((Y+0.5)/H-(${value("windowY",w.y)}))`;
  const x=`((${dx}*${c}+${dy}*${s})/(0.5*(${value("windowWidth",w.width)})*${number(aspect)}))`,y=`((-${dx}*${s}+${dy}*${c})/(0.5*(${value("windowHeight",w.height)})))`;
  const d=w.shape==="rect"?`max(abs(${x}),abs(${y}))`:`hypot(${x},${y})`;
  const f=value("windowFeather",w.feather);
  const val=motion?.windowFeather||w.feather?`if(gt(${f},0),st(0,clip((1-(${d}))/max(0.0000001,${f}),0,1));ld(0)*ld(0)*(3-2*ld(0)),lte(${d},1))`:`lte(${d},1)`;
  return `65535*(${strength})*(${w.invert?"1-":""}(${val}))`;
}
type Op = { inputs: number[]; filter: string };
type Signal = {
  rgb: number;
  top: number;
  key: { opacity: number; image?: number };
};

/** A bounded, acyclic FFmpeg subgraph. Fan-out gets an explicit split; unused outputs never allocate frames. */
export async function gradeFilter(
  g: GradeGraph,
  luts: Lookup[],
  dir: string,
  index: number,
  aspect: number,
  offset=0,count?:number,
) {
  if (g.bypass || g.output === inputNode) return "null";
  const plan = prepareGrade(g, luts),
    ops: Op[] = [{ inputs: [], filter: "format=gbrap16le" }];
  function op(inputs: number[], filter: string) {
    ops.push({ inputs, filter });
    return ops.length - 1;
  }
  const alpha = op([0], "alphaextract"),
    rgb = op([0], "format=gbrp16le");
  const signals = new Map<string, Signal>([
    [inputNode, { rgb, top: rgb, key: { opacity: 1 } }],
  ]);
  function compose(base: number, top: number, key: Signal["key"]) {
    if (key.opacity === 0) return base;
    const mask = key.image;
    if (mask !== undefined)
      return op([base, top, mask], "maskedmerge=planes=7");
    return key.opacity === 1
      ? top
      : op(
          [top, base],
          "blend=all_mode=normal:all_opacity=" + number(key.opacity),
        );
  }
  function mixMode(base: number, top: number, mode?: Blend) {
    if (!mode || mode === "normal") return top;
    // Overlay uses FFmpeg's first input as the base for its piecewise equation.
    return op(
      [base, top],
      "blend=all_mode=" + (mode === "add" ? "addition" : mode),
    );
  }
  for (const n of plan.order) {
    const inputs = n.inputs.map((id) => signals.get(id)!),
      base = inputs[0].rgb;
    if (n.bypass) {
      signals.set(n.id, { rgb: base, top: base, key: { opacity: 0 } });
      continue;
    }
    let top: number, mask: number | undefined;
    const strength = n.strength ?? 1;
    const amount=keyExpression(n.motion?.strength,offset,strength,count);
    if (n.kind === "serial") {
      const t = plan.tables.get(n.id)!;
      top = op([base], `lut3d=file=${await cubeFile(t, dir)}:interp=trilinear`);
      if (n.correction?.qualifier)
        mask = op(
          [base],
          `geq=r='${qualifierExpr(n.correction.qualifier)}':g=0:b=0:interpolation=nearest,extractplanes=r,scale=in_range=pc:out_range=pc,format=gbrp16le`,
        );
      if (n.correction?.window) {
        const expr = windowExpr(n.correction.window, aspect, amount,n.motion,offset,count);
        // Spatial keys are static in source coordinates, so calculate once and hold through framesync.
        const window = op(
          [rgb],
          `${n.motion?"":"trim=end_frame=1,"}geq=r='${expr}':g='${expr}':b='${expr}'`,
        );
        mask =
          mask === undefined
            ? window
            : op([mask, window], "blend=all_mode=multiply");
      } else if(n.motion?.strength){
        const field=op([rgb],`geq=r='65535*(${amount})':g='65535*(${amount})':b='65535*(${amount})'`);mask=mask===undefined?field:op([mask,field],"blend=all_mode=multiply");
      } else if (mask !== undefined && strength !== 1) {
        mask = op(
          [mask],
          `lutrgb=r=val*${number(strength)}:g=val*${number(strength)}:b=val*${number(strength)}`,
        );
      }
    } else if (n.kind === "parallel") {
      const active = inputs
        .slice(1)
        .filter(
          (_, i) => !g.nodes.find((q) => q.id === n.inputs[i + 1])?.bypass,
        );
      top =
        active.length > 1
          ? op(
              active.map((s) => s.rgb),
              `mix=inputs=${active.length}:scale=${number(1 / active.length)}`,
            )
          : (active[0]?.rgb ?? base);
    } else {
      top = base;
      for (let i = 1; i < inputs.length; i++) {
        const s = inputs[i],
          child = g.nodes.find((q) => q.id === n.inputs[i]);
        top = compose(top, mixMode(top, s.top, child?.blend), s.key);
      }
    }
    if(n.kind!=="serial"&&n.motion?.strength)mask=op([rgb],`geq=r='65535*(${amount})':g='65535*(${amount})':b='65535*(${amount})'`);
    const key = { opacity: n.motion?.strength?1:strength, image: mask };
    signals.set(n.id, { rgb: compose(base, top, key), top, key });
  }
  const final = op(
    [signals.get(g.output)!.rgb, alpha],
    "mergeplanes=0x00010210:gbrap16le",
  );
  const used = new Map<number, number>();
  function use(i: number) {
    const refs = used.get(i) ?? 0;
    used.set(i, refs + 1);
    if (!refs) for (const v of ops[i].inputs) use(v);
  }
  use(final);
  const emitted: string[] = [],
    sinks = new Map<number, string[]>(),
    prefix = "G" + index + "n";
  for (let i = 0; i < ops.length; i++) {
    const count = used.get(i);
    if (!count) continue;
    const consumers =
      i === final
        ? []
        : Array.from(
            { length: count },
            (_, j) => "[" + prefix + i + "x" + j + "]",
          );
    sinks.set(i, consumers.slice());
    emitted.push(
      ops[i].inputs.map((q) => sinks.get(q)!.shift()).join("") +
        ops[i].filter +
        (count > 1 ? ",split=" + count : "") +
        consumers.join(""),
    );
  }
  return emitted.join(";");
}
