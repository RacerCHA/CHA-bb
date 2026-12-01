// Adapted from the project's MTQ_CAD_V3_R2 offline Three.js review.js (OrbitControls, named geometry, saved views).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const $ = (id) => document.getElementById(id);
const data = JSON.parse($("data").textContent);
const revisions = data.revisions;
const names = {
  reference: "Как в концепте",
  front: "Спереди",
  side: "Сбоку",
  top: "Сверху",
};
const fileNames = {
  source: "Исходник",
  step: "STEP",
  stl: "STL",
  mesh: "Сетка сборки",
};
const statusNames = {
  pass: "пройдено",
  passed: "пройдено",
  fail: "отклонение",
  failed: "отклонение",
  unverified: "не проверено",
  not_checked: "не проверено",
  stale: "устарело",
  current: "актуально",
};
const value = (v) =>
  v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
function el(tag, text, parent) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (parent) parent.append(e);
  return e;
}
function clear(id) {
  const e = $(id);
  e.replaceChildren();
  return e;
}
function link(parent, url, label) {
  const a = el("a", label, parent);
  a.href = url;
  a.className = "file";
  return a;
}
const scene = new THREE.Scene();
scene.background = new THREE.Color("#eff1ed");
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 1e7);
const meshes = new Map(),
  ghosts = new Map(),
  hidden = new Set();
let index = 0,
  pid = null,
  currentView = "reference",
  renderer,
  controls,
  cameraHeight = 1,
  dragging = false;
let renderPending = false;
function draw() {
  if (!renderer || renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    renderer.render(scene, camera);
  });
}
function resize() {
  if (!renderer) return;
  const r = $("stage").getBoundingClientRect();
  renderer.setSize(r.width, r.height);
  const h = cameraHeight * Math.max(1, 840 / 620 / (r.width / r.height));
  camera.left = (-h * r.width) / r.height / 2;
  camera.right = -camera.left;
  camera.top = h / 2;
  camera.bottom = -camera.top;
  camera.updateProjectionMatrix();
  draw();
}
function setView(key) {
  currentView = key;
  const preset = data.cameras[key];
  cameraHeight = preset.height;
  if (controls) {
    camera.position.set(...preset.eye);
    camera.up.set(...preset.up);
    camera.zoom = 1;
    controls.target.set(...preset.target);
    camera.near = 0.0001;
    camera.far = Math.max(
      1,
      camera.position.distanceTo(controls.target) + cameraHeight * 100,
    );
    controls.update();
    resize();
  }
  for (const b of $("views").children)
    b.setAttribute("aria-pressed", String(b.dataset.key === key));
}
function initializeScene() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  } catch (e) {
    $("scene-status").textContent =
      "WebGL недоступен. Фиксированные виды приведены ниже.";
    return;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  $("stage").prepend(renderer.domElement);
  renderer.domElement.setAttribute("aria-label", "Вращаемая модель сборки");
  controls = new OrbitControls(camera, renderer.domElement);
  controls.addEventListener("change", draw);
  controls.enablePan = true;
  renderer.domElement.addEventListener("pointerdown", (e) => {
    dragging = [e.clientX, e.clientY];
  });
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (
      !dragging ||
      Math.hypot(e.clientX - dragging[0], e.clientY - dragging[1]) > 4
    ) {
      dragging = false;
      return;
    }
    dragging = false;
    const r = renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      1 - ((e.clientY - r.top) / r.height) * 2,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects(
      [...meshes.values()].filter((m) => m.visible),
    )[0];
    if (hit) select(hit.object.name);
  });
  scene.add(new THREE.HemisphereLight(0xffffff, 0xbbc6b9, 1.8));
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(1, -2, 3);
  scene.add(key);
  new ResizeObserver(resize).observe($("stage"));
}
function buildMeshes(rev, target, ghost) {
  for (const [id, p] of Object.entries(rev.parts)) {
    if (!p.triangles) continue;
    const bytes = Uint8Array.from(atob(p.triangles), (c) => c.charCodeAt(0));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(bytes.buffer), 3),
    );
    geo.computeVertexNormals();
    const mat = ghost
      ? new THREE.MeshBasicMaterial({
          color: "#e37337",
          wireframe: true,
          transparent: true,
          opacity: 0.44,
          depthTest: false,
        })
      : new THREE.MeshStandardMaterial({
          color: p.color,
          roughness: 0.78,
          side: THREE.DoubleSide,
        });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = id;
    mesh.renderOrder = ghost ? 2 : 0;
    scene.add(mesh);
    target.set(id, mesh);
  }
}
function changeRevision(i) {
  for (const group of [meshes, ghosts]) {
    for (const m of group.values()) {
      scene.remove(m);
      m.geometry.dispose();
      m.material.dispose();
    }
    group.clear();
  }
  index = i;
  const rev = revisions[index];
  hidden.clear();
  if (renderer) {
    buildMeshes(rev, meshes, false);
    if (revisions.length === 2) buildMeshes(revisions[1 - index], ghosts, true);
  }
  document.title = `${rev.name} · ${rev.revision}`;
  $("project").textContent = rev.project_id;
  $("title").textContent = rev.name;
  $("revision").value = String(i);
  if (!Object.hasOwn(rev.parts, pid)) pid = Object.keys(rev.parts)[0];
  select(pid);
  gallery();
  if (renderer)
    $("scene-status").textContent = meshes.size
      ? ""
      : "Для этой ревизии отсутствует сетка сборки";
}
function updateScene() {
  for (const [id, m] of meshes) {
    m.visible = !hidden.has(id);
    m.material.emissive.set(id === pid ? "#23493b" : "#000000");
  }
  for (const [id, m] of ghosts)
    m.visible = $("compare").checked && !hidden.has(id);
  draw();
}
function select(id) {
  pid = id;
  const rev = revisions[index],
    part = rev.parts[pid];
  const list = clear("parts");
  for (const [key, p] of Object.entries(rev.parts)) {
    const li = el("li", null, list);
    const cb = el("input", null, li);
    cb.type = "checkbox";
    cb.checked = !hidden.has(key);
    cb.disabled = !p.triangles;
    cb.setAttribute("aria-label", `Показать ${p.name}`);
    cb.onchange = () => {
      if (cb.checked) hidden.delete(key);
      else hidden.add(key);
      updateScene();
    };
    const btn = el("button", p.name, li);
    btn.dataset.part = key;
    btn.setAttribute("aria-pressed", String(key === id));
    btn.onclick = () => select(key);
  }
  if (!part) return;
  $("feedback").textContent = "";
  $("part-id").textContent = `${rev.revision} / ${id}`;
  $("part-name").textContent = part.name;
  const params = clear("params");
  for (const [k, v] of Object.entries(part.parameters)) {
    const row = el("div", null, params);
    el("dt", k, row);
    el("dd", value(v), row);
  }
  if (!params.children.length) el("p", "Нет заданных параметров", params);
  const checks = clear("checks");
  for (const c of rev.checks) {
    const applicable =
      c.part_id != null
        ? c.part_id === id || c.part_id === "*"
        : !Array.isArray(c.depends_on) || c.depends_on.includes(id);
    if (!applicable) continue;
    const box = el("div", null, checks);
    box.className = "check";
    if (c.id) box.dataset.checkId = c.id;
    el(
      "strong",
      [
        c.name || c.id || c.check_id || "Проверка",
        statusNames[c.status] || value(c.status),
        c.freshness && (statusNames[c.freshness] || c.freshness),
      ]
        .filter(Boolean)
        .join(" · "),
      box,
    );
    el(
      "p",
      `Ожидание ${value(c.expected)} / Замер ${value(c.measured)}${c.unit ? " " + c.unit : ""}`,
      box,
    );
    el("p", [c.method, c.reason].filter(Boolean).join(" · "), box);
  }
  if (!checks.children.length)
    el("p", "Результаты для детали отсутствуют", checks);
  const files = clear("files");
  for (const [k, v] of Object.entries(part.links)) {
    link(files, v, fileNames[k]);
  }
  link(files, rev.manifest, "Манифест");
  updateScene();
}
function gallery() {
  const box = clear("gallery"),
    rev = revisions[index];
  const grid = el("div", null, box);
  grid.className = "grid";
  function picture(src, label, parent, href) {
    const f = el("figure", null, parent);
    const a = el("a", null, f);
    a.href = href || src;
    const img = el("img", null, a);
    img.src = src;
    img.alt = label;
    el("figcaption", label, f);
  }
  for (const ref of rev.references) {
    if (ref.image) picture(ref.image, ref.label, grid, ref.link);
    else link(box, ref.link, ref.label);
  }
  if (data.gallery) {
    picture(
      data.gallery[index].reference,
      `${rev.revision} · ${names.reference}`,
      grid,
    );
    if (revisions.length === 2) {
      const pair = el("details", null, box);
      el("summary", "Обе ревизии в одинаковых ракурсах", pair);
      for (const key of Object.keys(names)) {
        const g = el("div", null, pair);
        g.className = "grid";
        revisions.forEach((r, i) =>
          picture(data.gallery[i][key], `${r.revision} · ${names[key]}`, g),
        );
      }
    } else {
      for (const k of ["front", "side", "top"])
        picture(data.gallery[index][k], names[k], grid);
    }
  }
  if (rev.visual_review) {
    const v = rev.visual_review.findings;
    el("h3", `Разбор формы · проход ${rev.visual_review.pass}`, box);
    const list = el("ul", null, box);
    for (const difference of v.differences) el("li", difference, list);
    const more = el("details", null, box);
    el("summary", "Изменения, допущения и четыре оценки", more);
    const labels = {
      known: "Размерные привязки",
      assumptions: "Допущения",
      silhouette_changes: "Изменения силуэта",
    };
    for (const [k, title] of Object.entries(labels)) {
      el("h3", title, more);
      for (const text of v[k]) el("p", text, more);
    }
    const titles = {
      reference_match: "Сходство с концептом",
      dimensions: "Размеры",
      constructability: "Сборка",
      manufacturing: "Изготовление",
    };
    for (const [k, title] of Object.entries(titles)) {
      el("h3", title, more);
      el("p", v.assessments[k], more);
    }
    el(
      "p",
      {
        revise_blockout: "Следующий шаг — исправление крупных объёмов.",
        hold_detail:
          "Детализация отложена до разрешения оставшихся расхождений.",
        release_to_detail: "Форма допущена к детализации.",
      }[v.decision],
      box,
    );
  }
  $("evidence").hidden = !box.textContent && !grid.children.length;
}
function requestBody() {
  const rev = revisions[index],
    part = rev.parts[pid];
  return JSON.stringify(
    {
      schema: "cha.part-request.v1",
      project_id: rev.project_id,
      revision: rev.revision,
      part_id: pid,
      manifest_sha256: rev.manifest_sha256,
      asset_sha256: part.hashes,
      dependency_signature: part.dependency_signature,
      instruction: $("instruction").value.trim(),
    },
    null,
    2,
  );
}
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(requestBody());
    $("feedback").textContent = "Запрос с идентификаторами скопирован.";
  } catch {
    const t = el("textarea", null, $("details"));
    t.readOnly = true;
    t.value = requestBody();
    t.select();
    $("feedback").textContent =
      "Скопируйте выделенный запрос или сохраните JSON.";
  }
};
function downloadJson(text, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("download").onclick = () => {
  downloadJson(
    requestBody(),
    `${revisions[index].project_id}-${revisions[index].revision}-${pid}.json`,
  );
  $("feedback").textContent = "Запрос подготовлен для передачи.";
};
$("save-camera").onclick = () => {
  if (!controls) return;
  const presets = {
    ...data.cameras,
    reference: {
      eye: camera.position.toArray(),
      target: controls.target.toArray(),
      up: new THREE.Vector3(0, 1, 0)
        .applyQuaternion(camera.quaternion)
        .toArray(),
      height: (camera.top - camera.bottom) / camera.zoom,
    },
  };
  downloadJson(JSON.stringify(presets, null, 2), "cameras.json");
};
for (const [key, name] of Object.entries(names)) {
  const b = el("button", name, $("views"));
  b.dataset.key = key;
  b.onclick = () => setView(key);
}
revisions.forEach((r, i) => {
  const option = el("option", r.revision, $("revision"));
  option.value = i;
});
$("revision").onchange = (e) => changeRevision(Number(e.target.value));
$("compare-label").hidden = revisions.length < 2;
$("compare").onchange = updateScene;
initializeScene();
$("save-camera").disabled = !renderer;
changeRevision(0);
setView("reference");
document.documentElement.dataset.ready = renderer ? "3d" : "static";
