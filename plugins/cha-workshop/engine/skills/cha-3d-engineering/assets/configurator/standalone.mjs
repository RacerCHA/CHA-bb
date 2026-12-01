import { readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
// Package the pinned JS libraries and WASM for a double-click preview without a server.
const root = fileURLToPath(new URL(".", import.meta.url));
const get = name => readFile(root + name);
const pack = async name => gzipSync(await get(name), {level:9}).toString("base64");
const target = process.argv[2];
if (!target) throw new Error("node standalone.mjs new-output.html");
let page = (await get("index.html")).toString();
page = page.replace(/<script src=.*?<\/script>/,'');
const model = (await get("model.mjs")).toString().replaceAll("export function","function");
const libs = {};
for (const [key,p] of Object.entries({
  cad:"node_modules/replicad/dist/replicad.umd.cjs",
  kernel:"node_modules/replicad-opencascadejs/dist/replicad_single.js",
  wasm:"node_modules/replicad-opencascadejs/dist/replicad_single.wasm"
})) libs[key] = await pack(p);
const boot = [
  "const libs="+JSON.stringify(libs)+";",
  "const unpack=async s=>new Response(new Blob([Uint8Array.from(atob(s),c=>c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip')));",
  "const cadSource=await (await unpack(libs.cad)).text(); const tag=document.createElement('script');tag.textContent=cadSource;document.head.append(tag);",
  "const kernelUrl=URL.createObjectURL(await (await unpack(libs.kernel)).blob().then(b=>new Blob([b],{type:'text/javascript'})));",
  "const setup=(await import(kernelUrl)).default;const wasm=URL.createObjectURL(new Blob([await (await unpack(libs.wasm)).arrayBuffer()],{type:'application/wasm'}));const init=async()=>setup({locateFile:()=>wasm});",model
].join("\n");
page = page.replace(/import init[^;]+;\s*import \{makePart\}[^;]+;/,()=>boot);
page=page.replace('await fetch("./parameters.json").then(r=>r.json())',JSON.stringify(JSON.parse(await get("parameters.json"))));
const notices = (await Promise.all(["replicad","replicad-opencascadejs"].map(async pkg => pkg+"\n"+await get("node_modules/"+pkg+"/LICENSE")))).join("\n");
page = page.replace("</html>",()=>"<details><summary>Лицензии CAD-библиотек</summary><pre>"+notices.replaceAll("&","&amp;").replaceAll("<","&lt;")+"</pre></details></html>");
await writeFile(target,page,{flag:"wx"});
