import {textureUpload} from "./texture-upload";
import { useLayoutEffect, useRef } from "react";
import type { CSSProperties, RefObject } from "react";
import { lookupPixel, parseCube, type Cube, type Lookup } from "./finishing";
type Source = HTMLImageElement | HTMLVideoElement;
const vertex = `#version 300 es
out vec2 uv;void main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));uv=p;gl_Position=vec4(p*2.-1.,0.,1.);}`;
const fragment = `#version 300 es
precision highp float;precision highp sampler3D;
in vec2 uv;out vec4 pixel;uniform sampler2D source;uniform sampler3D lut;uniform vec3 lo,hi;uniform float edge;
void main(){vec4 s=texture(source,uv);vec3 p=clamp((s.rgb-lo)/(hi-lo),0.,1.)*(edge-1.);
ivec3 i=ivec3(min(floor(p),vec3(edge-2.)));vec3 t=p-vec3(i);
vec3 a=mix(texelFetch(lut,i,0).rgb,texelFetch(lut,i+ivec3(1,0,0),0).rgb,t.x);
vec3 b=mix(texelFetch(lut,i+ivec3(0,1,0),0).rgb,texelFetch(lut,i+ivec3(1,1,0),0).rgb,t.x);
vec3 c=mix(texelFetch(lut,i+ivec3(0,0,1),0).rgb,texelFetch(lut,i+ivec3(1,0,1),0).rgb,t.x);
vec3 d=mix(texelFetch(lut,i+ivec3(0,1,1),0).rgb,texelFetch(lut,i+ivec3(1,1,1),0).rgb,t.x);
pixel=vec4(mix(mix(a,b,t.y),mix(c,d,t.y),t.z),s.a);}`;

function renderer(canvas: HTMLCanvasElement, cube: Cube) {
  const gl = canvas.getContext("webgl2", {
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
      draw(el: Source) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height),
          p = frame.data;
        for (let i = 0; i < p.length; i += 4)
          lookupPixel(cube, p[i], p[i + 1], p[i + 2], p, i);
        ctx.putImageData(frame, 0, 0);
      },
      dispose() {},
    };
  }
  gl.drawingBufferColorSpace = "srgb";
  if ("unpackColorSpace" in gl) gl.unpackColorSpace = "srgb";
  const program = gl.createProgram()!;
  const shaders = [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ].map(([kind, code]) => {
    const sh = gl.createShader(Number(kind))!;
    gl.shaderSource(sh, String(code));
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(sh) ?? "LUT shader");
    gl.attachShader(program, sh);
    return sh;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error("Не удалось запустить 3D LUT");
  gl.useProgram(program);
  const table = gl.createTexture(),
    source = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, table);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  textureUpload(gl,"table");
  gl.texImage3D(
    gl.TEXTURE_3D,
    0,
    gl.RGB32F,
    cube.size,
    cube.size,
    cube.size,
    0,
    gl.RGB,
    gl.FLOAT,
    cube.values,
  );
  gl.uniform1i(gl.getUniformLocation(program, "lut"), 1);
  gl.uniform1i(gl.getUniformLocation(program, "source"), 0);
  gl.uniform1f(gl.getUniformLocation(program, "edge"), cube.size);
  gl.uniform3fv(gl.getUniformLocation(program, "lo"), cube.min);
  gl.uniform3fv(gl.getUniformLocation(program, "hi"), cube.max);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  textureUpload(gl,"image");
  return {
    draw(el: Source) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteTexture(source);
      gl.deleteTexture(table);
      gl.deleteProgram(program);
      for (const sh of shaders) gl.deleteShader(sh);
    },
  };
}
export function LutPicture({
  source,
  lut,
  style,
  width,
  height,
}: {
  source: RefObject<Source | null>;
  lut: Lookup;
  style: CSSProperties;
  width: number;
  height: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current,
      el = source.current;
    if (!el || !canvas) return;
    const r = renderer(canvas, parseCube(lut.cube));
    let frame = 0;
    const draw = () => {
      if (
        el instanceof HTMLVideoElement
          ? el.readyState < 2
          : !el.complete || !el.naturalWidth
      )
        return;
      r.draw(el);
      canvas.dataset.sourceTime =
        el instanceof HTMLVideoElement ? String(el.currentTime) : "still";
    };
    const video = el instanceof HTMLVideoElement ? el : null;
    const tick = () => {
      draw();
      if (video) frame = video.requestVideoFrameCallback(tick);
    };
    tick();
    el.addEventListener("load", draw);
    el.addEventListener("seeked", draw);
    el.addEventListener("loadeddata", draw);
    return () => {
      if (video) video.cancelVideoFrameCallback(frame);
      el.removeEventListener("load", draw);
      el.removeEventListener("seeked", draw);
      el.removeEventListener("loadeddata", draw);
      r.dispose();
    };
  }, [source, lut.cube, width, height]);
  const ratio = Math.min(1, 960 / Math.max(width, height));
  return (
    <canvas
      ref={ref}
      width={Math.max(1, Math.round(width * ratio))}
      height={Math.max(1, Math.round(height * ratio))}
      style={style}
      className="cha-monitor-source"
      aria-label={"LUT · " + lut.name}
    />
  );
}
