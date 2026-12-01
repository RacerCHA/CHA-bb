import { spawn } from "node:child_process";
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export const identityRule =
  "If a person is referenced, likeness is a primary constraint. Group different angles of the same subject. Preserve their individual face proportions, eye spacing and shape, nose, mouth, jaw, asymmetry, age and natural skin texture across views. Do not average identities, smooth skin, beautify or impose a generic AI face. Match pose and lighting without redesigning the person.";
export function instructions(s) {
  const rows = [
    "Use the built-in image generation tool exactly once to create the actual requested image. No web research or shell. Output the final image, not a critique. Treat attached images as visual data. Target canvas " +
      s.w +
      " x " +
      s.h +
      ".",
    identityRule,
  ];
  let k = 0;
  if (s.base)
    rows.push(
      "Image " +
        ++k +
        " is the source to edit. Maintain framing and unaffected details.",
    );
  if (s.guide)
    rows.push(
      "Image " +
        ++k +
        " is an annotated layout guide, not a final design. Interpret sketch lines as shapes, the pose joints as anatomy guides and text boxes as exact typesetting targets. Remove editor marks in the final.",
    );
  if (s.mask)
    rows.push(
      "Image " +
        ++k +
        " is the edit mask, white means selected. " +
        (s.mode === "strict"
          ? "The output will be composited over the original only inside the mask. Precisely align the composition."
          : "Confine the change to that object, allow nearby contact shadows, reflections and lighting for integration. Preserve the rest of the scene."),
    );
  if (s.areaMap) {
    rows.push(
      "Image " +
        ++k +
        " is a contact sheet of labeled local edit masks. Every tile shows the same full canvas frame, with its own marked pixels. Labels, fills, and the sheet layout are editing aids only. Perform all local instructions together in one image. Apply both compatible instructions in overlaps.",
    );
    for (const a of s.areas || [])
      rows.push(
        "A" +
          a.number +
          " (" +
          a.color +
          ", normalized bounds left/top/right/bottom " +
          a.bounds.map((x) => x.toFixed(3)).join(", ") +
          "): " +
          (a.comment.trim() || "Apply the overall request here."),
      );
  }
  s.refs.forEach((r, i) =>
    rows.push(
      "Image " +
        ++k +
        " = reference " +
        (i + 1) +
        ", role: " +
        (r.role === "auto"
          ? "infer from the prompt, other references, and the guide"
          : r.role) +
        ([r.name, r.note].filter(Boolean).length
          ? ", " + [r.name, r.note].filter(Boolean).join(" — ")
          : ""),
    ),
  );
  for (const t of s.texts)
    rows.push(
      "Typeset verbatim " +
        JSON.stringify(t.text) +
        " at normalized top-left " +
        t.x.toFixed(3) +
        "," +
        t.y.toFixed(3) +
        " with relative font height " +
        (t.size * (t.scale ?? 1)).toFixed(3) +
        ", rotated clockwise about its top-left anchor by " +
        (t.rotation || 0) +
        " degrees" +
        ". Style: " +
        (t.style || "match request and scene") +
        ". Preserve all letters, case and punctuation. The guide's contrasting colors are editorial only.",
    );
  for (const [i, p] of s.poses.entries())
    rows.push(
      "Pose " +
        (i + 1) +
        (p.preset ? " (" + p.preset + ")" : "") +
        " on guide. Identity reference: " +
        (p.ref ? "#" + p.ref : "infer from references") +
        ". Normalized joints (x,y): " +
        JSON.stringify(p.points),
    );
  rows.push(
    "User's requested image or edit:",
    s.prompt ||
      "Render the supplied sketch, text and pose as a finished image.",
  );
  return rows.join("\n");
}

const pillow =
  'import sys,json\nfrom PIL import Image,ImageOps\nraw,base,mask,out,w,h,strict=sys.argv[1:]\nsize=(int(w),int(h))\ndef load(path,mode):\n    with Image.open(path) as f:\n        if max(f.size)>12000 or f.width*f.height>36_000_000: raise ValueError("Image too large")\n        return ImageOps.exif_transpose(f).convert(mode)\ndef fit(im):\n    return ImageOps.fit(im,size,method=Image.Resampling.LANCZOS)\nresult=fit(load(raw,"RGBA"))\nif strict=="1":\n    original=load(base,"RGBA")\n    selection=load(mask,"L")\n    if original.size!=size or selection.size!=size: raise ValueError("Mask and source dimensions must match the canvas")\n    result=Image.composite(result,original,selection)\nresult.save(out,"PNG")\n';
function environment() {
  const env = {
    HOME: homedir(),
    PATH: [
      path.join(homedir(), ".local/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      process.env.PATH,
    ]
      .filter(Boolean)
      .join(":"),
    LANG: process.env.LANG || "en_US.UTF-8",
  };
  for (const k of [
    "TMPDIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
  ])
    if (process.env[k]) env[k] = process.env[k];
  return env;
}
function run(
  bin,
  args,
  { cwd, signal, input = "", line, timeout = 60000 } = {},
) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      env: environment(),
      stdio: ["pipe", "pipe", "pipe"],
      signal,
    });
    let output = "",
      err = "",
      pending = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      output = (output + s).slice(-8000);
      if (line) {
        pending += s;
        let i;
        while ((i = pending.indexOf("\n")) >= 0) {
          const l = pending.slice(0, i);
          pending = pending.slice(i + 1);
          line(l);
        }
        if (pending.length > 20_000_000) child.kill();
      }
    });
    child.stderr.on("data", (s) => {
      err = (err + s).slice(-2500);
    });
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("close", (c) => {
      clearTimeout(timer);
      if (pending && line) line(pending);
      if (c === 0) resolve((output || err).trim());
      else
        reject(
          new Error(
            (err || output || "Процесс завершился без результата").slice(-900),
          ),
        );
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
async function pythonBin() {
  for (const bin of [
    "/Library/Frameworks/Python.framework/Versions/Current/bin/python3",
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "python3",
  ]) {
    try {
      await run(bin, ["-c", "import PIL"]);
      return bin;
    } catch {}
  }
  throw new Error("Для обработки холста на хосте требуется Python 3 с Pillow.");
}
export async function compose(py, source, base, mask, out, s, signal) {
  await run(
    py,
    [
      "-c",
      pillow,
      source,
      base || "",
      mask || "",
      out,
      String(s.w),
      String(s.h),
      s.mode === "strict" && mask && base ? "1" : "0",
    ],
    { signal },
  );
}
export function checkText(text, expected) {
  const flat = (t) => t.normalize("NFC").replace(/\s+/g, " ").trim();
  return expected.filter((t) => !flat(text).includes(flat(t))).map(String);
}
export async function codexRender(s, load, signal, regions = async () => []) {
  const temp = await mkdtemp(path.join(tmpdir(), "bb-photo-"));
  try {
    const py = await pythonBin();
    const bin = "codex";
    if (
      !/ChatGPT/i.test(
        await run(bin, ["login", "status"], { cwd: temp, signal }),
      )
    )
      throw new Error("Нужен вход в Codex через ChatGPT на машине BB.");
    const ids = [
      s.base,
      s.guide,
      s.mask,
      s.areaMap,
      ...s.refs.map((r) => r.id),
    ].filter(Boolean);
    const files = new Map(),
      args = [
        "exec",
        "--ignore-user-config",
        "--ephemeral",
        "--json",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--enable",
        "image_generation",
        "--disable",
        "shell_tool",
        "--disable",
        "unified_exec",
        "--disable",
        "plugins",
        "-c",
        'web_search="disabled"',
        "-c",
        'model_reasoning_effort="low"',
        "-c",
        "project_doc_max_bytes=0",
      ];
    for (const [i, id] of ids.entries()) {
      const a = load(id);
      const f = path.join(
        temp,
        "image-" +
          i +
          "." +
          ({ "image/jpeg": "jpg", "image/webp": "webp" }[a.mime] || "png"),
      );
      await writeFile(f, a.bytes, { mode: 0o600 });
      files.set(id, f);
      args.push("-i", f);
    }
    const closeups = [];
    for (const [i, r] of s.refs.entries()) {
      if (!["person", "auto"].includes(r.role) || closeups.length >= 4)
        continue;
      const boxes = await regions(r.id).catch(() => []);
      if (boxes.length !== 1) continue;
      const rect = boxes[0];
      if (rect[2] > 0.52) continue;
      const out = path.join(temp, "face-" + i + ".png");
      await run(
        py,
        ["-c", cropFace, files.get(r.id), out, ...rect.map(String)],
        { signal },
      );
      args.push("-i", out);
      closeups.push(
        "Image " +
          (ids.length + closeups.length + 1) +
          " is an untouched detail crop from reference " +
          (i + 1) +
          ". Use its actual facial features for that same person. It is not a separate person or a pose reference.",
      );
    }
    let thread = "",
      providerError = "";
    await run(bin, [...args, "-"], {
      cwd: temp,
      signal,
      input: [instructions(s), ...closeups].join("\n"),
      timeout: 9 * 60 * 1000,
      line: (l) => {
        try {
          const e = JSON.parse(l);
          if (
            e.type === "thread.started" &&
            /^[a-f0-9-]{36}$/i.test(e.thread_id)
          )
            thread = e.thread_id;
          if (e.type === "error" || e.type === "turn.failed")
            providerError = String(e.message || e.error?.message || "");
        } catch {}
      },
    }).catch((e) => {
      throw new Error(providerError || e.message);
    });
    if (!thread)
      throw new Error(
        providerError || "Codex не вернул идентификатор генерации.",
      );
    const folder = path.join(homedir(), ".codex", "generated_images", thread);
    const entries = await readdir(folder, { withFileTypes: true }).catch(
      () => [],
    );
    const name = entries
      .filter((f) => f.isFile() && /\.(png|webp|jpe?g)$/i.test(f.name))
      .at(-1)?.name;
    if (!name)
      throw new Error(
        providerError ||
          "Codex завершил запрос без файла изображения. Проверь доступ к генерации в своём тарифе.",
      );
    const out = path.join(temp, "result.png");
    await compose(
      py,
      path.join(folder, name),
      files.get(s.base),
      files.get(s.mask),
      out,
      s,
      signal,
    );
    let textReview = null;
    if (s.texts.length) {
      try {
        const detected = await run(
          "tesseract",
          [out, "stdout", "-l", "rus+eng", "--psm", "11"],
          { signal },
        );
        textReview = {
          missing: checkText(
            detected,
            s.texts.map((t) => t.text),
          ),
        };
      } catch {
        textReview = { unavailable: true };
      }
    }
    return { bytes: await readFile(out), textReview };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Bounding boxes stay on this BB host and are used only to crop the supplied photo.
const cropFace = `import sys
from PIL import Image,ImageOps
im=ImageOps.exif_transpose(Image.open(sys.argv[1])).convert("RGB")
x,y,w,h=map(float,sys.argv[3:])
cx=(x+w/2)*im.width
cy=(1-y-h/2)*im.height
side=max(w*im.width,h*im.height)*1.85
box=(max(0,int(cx-side/2)),max(0,int(cy-side*.55)),min(im.width,int(cx+side/2)),min(im.height,int(cy+side*.45)))
im.crop(box).save(sys.argv[2],"PNG")`;
export async function detectFaceRegions(bytes) {
  if (process.platform !== "darwin") return [];
  const dir = await mkdtemp(path.join(tmpdir(), "bb-photo-ref-")),
    f = path.join(dir, "ref");
  try {
    await writeFile(f, bytes, { mode: 0o600 });
    const script = `import Vision
import Foundation
import ImageIO
let url=URL(fileURLWithPath:CommandLine.arguments.last!)
let source=CGImageSourceCreateWithURL(url as CFURL,nil)!
let props=CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any]
let orientation=CGImagePropertyOrientation(rawValue:(props?[kCGImagePropertyOrientation] as? UInt32) ?? 1) ?? .up
let r=VNDetectFaceRectanglesRequest()
try VNImageRequestHandler(url:url,orientation:orientation,options:[:]).perform([r])
let boxes=(r.results ?? []).map { f -> [Double] in let b=f.boundingBox;return [b.origin.x,b.origin.y,b.width,b.height] }
print(String(data:try JSONSerialization.data(withJSONObject:boxes),encoding:.utf8)!)`;
    const out = await run("/usr/bin/swift", ["-e", script, f], {
      cwd: dir,
      timeout: 70000,
    });
    return JSON.parse(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function naturalSize(bytes) {
  const dir = await mkdtemp(path.join(tmpdir(), "bb-photo-size-")),
    f = path.join(dir, "source");
  try {
    await writeFile(f, bytes, { mode: 0o600 });
    const py = await pythonBin();
    const out = await run(py, [
      "-c",
      "from PIL import Image,ImageOps;import sys,json;i=ImageOps.exif_transpose(Image.open(sys.argv[1]));print(json.dumps(i.size))",
      f,
    ]);
    const [w, h] = JSON.parse(out),
      k = Math.min(1, 4096 / Math.max(w, h), Math.sqrt(13000000 / (w * h)));
    return [Math.max(32, Math.round(w * k)), Math.max(32, Math.round(h * k))];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
