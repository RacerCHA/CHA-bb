import { textureUpload } from "./texture-upload";
import { parseCube, type Lookup, type Cube } from "./finishing.ts";
import {
  inputNode,
  type Blend,
  type GradeWindow,
  type Qualifier,
  type GradeGraph,
  type RGB,
} from "./grade-graph.ts";
import { prepareGrade, evaluatePlan } from "./grade-pixels.ts";
import { legacyPixel, type GradeView } from "./grade-preview.ts";
import type { Clip } from "./model.ts";
type Source = HTMLVideoElement | HTMLImageElement;
const vertex = `#version 300 es
out vec2 uv;void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));uv=p;gl_Position=vec4(p*2.-1.,0.,1.);}`;
const fragment = `#version 300 es
precision highp float;precision highp int;uniform sampler2D src,atlas;uniform int aw;uniform vec3 basic;uniform int preview,matte;uniform float aspect;in vec2 uv;out vec4 pixel;
struct Signal {vec3 rgb;vec3 top;float key;};
vec4 fetchAt(int i){return texelFetch(atlas,ivec2(i%aw,i/aw),0);}
vec4 table(vec3 rgb,int n,int start){
 vec3 p=clamp(rgb,0.,1.)*float(n-1);ivec3 a=ivec3(min(floor(p),vec3(n-2)));vec3 f=p-vec3(a);
 int k=start+a.x+n*(a.y+n*a.z),s=n*n;
 return mix(mix(mix(fetchAt(k),fetchAt(k+1),f.x),mix(fetchAt(k+n),fetchAt(k+n+1),f.x),f.y),mix(mix(fetchAt(k+s),fetchAt(k+s+1),f.x),mix(fetchAt(k+s+n),fetchAt(k+s+n+1),f.x),f.y),f.z);
}
float ramp(float d,float soft){if(d<=0.)return 1.;if(soft<=0.)return 0.;return smoothstep(0.,1.,1.-d/soft);}
float qualify(vec3 c,vec3 hue,vec4 bounds,float soft,bool inv){
 float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b)),d=hi-lo,l=(hi+lo)*.5;
 float h=0.,s=0.;if(d>0.){s=d/(1.-abs(2.*l-1.));h=fract((hi==c.r?(c.g-c.b)/d:hi==c.g?2.+(c.b-c.r)/d:4.+(c.r-c.g)/d)/6.+1.);}
 float dist=abs(h-hue.x);float k=ramp(min(dist,1.-dist)-hue.y*.5,hue.z)*ramp(max(bounds.x-s,s-bounds.y),soft)*ramp(max(bounds.z-l,l-bounds.w),soft);
 return inv?1.-k:k;
}
float win(vec2 pos,vec2 size,float rotation,float feather,bool ellipse,bool inv){
 vec2 p=(vec2(uv.x,1.-uv.y)-pos)*vec2(aspect,1.);float a=radians(rotation),c=cos(a),s=sin(a);
 vec2 q=2.*vec2(p.x*c+p.y*s,p.y*c-p.x*s)/(size*vec2(aspect,1.));float d=ellipse?length(q):max(abs(q.x),abs(q.y));
 float k=feather>0.?smoothstep(0.,1.,(1.-d)/feather):float(d<=1.);return inv?1.-k:k;
}`;
const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const vec = (a: number[]) => "vec" + a.length + "(" + a.map(f).join(",") + ")";
function windowCode(w?: GradeWindow | null) {
  return !w
    ? "1.0"
    : `win(${vec([w.x, w.y])},${vec([w.width, w.height])},${f(w.rotation)},${f(w.feather)},${w.shape === "ellipse"},${w.invert})`;
}
function qualifierCode(q: Qualifier | null | undefined, rgb: string) {
  return q
    ? `qualify(${rgb},${vec([q.hue, q.width, q.hueSoft])},${vec([q.satMin, q.satMax, q.lumMin, q.lumMax])},${f(q.soft)},${q.invert})`
    : "1.0";
}
function blend(a: string, b: string, mode: Blend = "normal") {
  switch (mode) {
    case "multiply":
      return `(${a}*${b})`;
    case "screen":
      return `(1.-(1.-${a})*(1.-${b}))`;
    case "overlay":
      return `mix(2.*${a}*${b},1.-2.*(1.-${a})*(1.-${b}),greaterThan(${a},vec3(.5)))`;
    case "add":
      return `min(vec3(1.),${a}+${b})`;
    case "difference":
      return `abs(${a}-${b})`;
    default:
      return b;
  }
}
export function gradeRenderer(
  canvas: HTMLCanvasElement,
  graph: GradeGraph,
  luts: Lookup[],
  legacy?: Lookup,
  forceCPU = false,
) {
  const plan = prepareGrade(graph, luts),
    cube = legacy ? parseCube(legacy.cube) : undefined;
  const gl = forceCPU
    ? null
    : canvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
        antialias: false,
      });
  if (!gl) {
    const ctx = canvas.getContext("2d", {
      colorSpace: "srgb",
      willReadFrequently: true,
    })!;
    return {
      draw(el: Source, c: Clip, v: GradeView) {
        const w = canvas.width,
          h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(el, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h),
          p = data.data;
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            if (
              graph.bypass ||
              v.mode === "before" ||
              (v.mode === "split" && x < w / 2)
            )
              continue;
            const i = 4 * (w * y + x),
              raw: RGB = [p[i] / 255, p[i + 1] / 255, p[i + 2] / 255],
              rgb = evaluatePlan(
                plan,
                legacyPixel(raw, c, cube),
                (x + 0.5) / w,
                (y + 0.5) / h,
                w / h,
                v.mode === "matte" ? v.selected : undefined,
              );
            for (let k = 0; k < 3; k++) p[i + k] = 255 * rgb[k];
          }
        ctx.putImageData(data, 0, 0);
      },
      dispose() {},
    };
  }
  gl.drawingBufferColorSpace = "srgb";
  if ("unpackColorSpace" in gl) gl.unpackColorSpace = "srgb";
  const glsl = [
    fragment,
    "void main(){vec4 raw=texture(src,uv);vec3 base=raw.rgb;",
  ];
  const tables: Float32Array[] = [],
    offsets = new Map<Float32Array, number>();
  let total = 0;
  function add(data: Float32Array) {
    const old = offsets.get(data);
    if (old !== undefined) return old;
    const at = total;
    total += data.length / 4;
    tables.push(data);
    offsets.set(data, at);
    return at;
  }
  if (cube) {
    const rgba = new Float32Array(cube.size ** 3 * 4);
    for (let i = 0; i < rgba.length / 4; i++)
      for (let ch = 0; ch < 3; ch++) rgba[i * 4 + ch] = cube.values[i * 3 + ch];
    glsl.push(
      `base=clamp(table((base-${vec(cube.min)})/(${vec(cube.max)}-${vec(cube.min)}),${cube.size},${add(rgba)}).rgb,0.,1.);`,
    );
  }
  glsl.push(
    "base=clamp((base-.5)*basic.y+.5+basic.x,0.,1.);float Y=dot(base,vec3(.213,.715,.072));base=clamp(vec3(Y)+(base-Y)*basic.z,0.,1.);Signal s0=Signal(base,base,1.);float mask=1.;",
  );
  const ids = new Map([[inputNode, 0]]),
    nodeById = new Map(plan.order.map((n) => [n.id, n]));
  for (const [idx, n] of plan.order.entries()) {
    const i = idx + 1,
      src = n.inputs.map((id) => "s" + ids.get(id)),
      a = src[0],
      out = "s" + i;
    ids.set(n.id, i);
    glsl.push(`Signal ${out};{`);
    if (n.bypass) glsl.push(`${out}=Signal(${a}.rgb,${a}.rgb,0.);`);
    else {
      let key = f(n.strength ?? 1);
      if (n.kind === "serial") {
        const t = plan.tables.get(n.id)!;
        glsl.push(
          `vec4 val=table(${a}.rgb,${t.size},${add(t.data)});vec3 top=val.rgb;`,
        );
        key +=
          "*" +
          qualifierCode(n.correction?.qualifier, a + ".rgb") +
          "*" +
          windowCode(n.correction?.window);
      } else if (n.kind === "parallel") {
        const active = src
          .slice(1)
          .filter((_, j) => !nodeById.get(n.inputs[j + 1])?.bypass);
        glsl.push(
          `vec3 top=${active.length ? "(" + active.map((v) => v + ".rgb").join("+") + ")/" + f(active.length) : a + ".rgb"};`,
        );
      } else {
        glsl.push(`vec3 top=${a}.rgb;`);
        src
          .slice(1)
          .forEach((v, j) =>
            glsl.push(
              `top=mix(top,${blend("top", v + ".top", nodeById.get(n.inputs[j + 1])?.blend)},${v}.key);`,
            ),
          );
      }
      glsl.push(`float k=${key};${out}=Signal(mix(${a}.rgb,top,k),top,k);`);
    }
    glsl.push(`if(matte==${i})mask=${out}.key;}`);
  }
  glsl.push(
    `vec3 rgb=s${ids.get(graph.output) ?? 0}.rgb;if(preview==3)rgb=vec3(mask);if(${graph.bypass ? "true" : "false"}||preview==1||(preview==2&&uv.x<.5))rgb=raw.rgb;pixel=vec4(rgb,raw.a);}`,
  );
  const program = gl.createProgram()!;
  const shaders = [vertex, glsl.join("\n")].map((s, i) => {
    const sh = gl.createShader(
      i === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER,
    )!;
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(sh) ?? "Grade shader");
    gl.attachShader(program, sh);
    return sh;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error(gl.getProgramInfoLog(program) ?? "Grade shader");
  gl.useProgram(program);
  const textures = [gl.createTexture()!, gl.createTexture()!];
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    w = Math.min(max, Math.max(1, Math.ceil(Math.sqrt(total)))),
    h = Math.max(1, Math.ceil(total / w)),
    atlas = new Float32Array(w * h * 4);
  if (h > max) throw Error("Недостаточно видеопамяти для таблиц грейда");
  let at = 0;
  for (const t of tables) {
    atlas.set(t, at);
    at += t.length;
  }
  textures.forEach((t, j) => {
    gl.activeTexture(gl.TEXTURE0 + j);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, p, j ? gl.NEAREST : gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  });
  textureUpload(gl, "table");
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA32F,
    w,
    h,
    0,
    gl.RGBA,
    gl.FLOAT,
    atlas,
  );
  const loc = (s: string) => gl.getUniformLocation(program, s);
  gl.uniform1i(loc("src"), 0);
  gl.uniform1i(loc("atlas"), 1);
  gl.uniform1i(loc("aw"), w);
  const basic = loc("basic"),
    preview = loc("preview"),
    matte = loc("matte"),
    aspect = loc("aspect");
  gl.activeTexture(gl.TEXTURE0);
  textureUpload(gl, "image");
  return {
    draw(el: Source, c: Clip, v: GradeView) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(aspect, canvas.width / canvas.height);
      gl.uniform3f(basic, c.brightness, c.contrast, c.saturation);
      gl.uniform1i(
        preview,
        v.mode === "before"
          ? 1
          : v.mode === "split"
            ? 2
            : v.mode === "matte"
              ? 3
              : 0,
      );
      gl.uniform1i(matte, ids.get(v.selected ?? "") ?? -1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      for (const t of textures) gl.deleteTexture(t);
      for (const s of shaders) gl.deleteShader(s);
      gl.deleteProgram(program);
    },
  };
}
