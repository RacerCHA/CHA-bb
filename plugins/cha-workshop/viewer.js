import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
export class Viewer {
  constructor(container, onSelect, onCamera) {
    this.container = container;
    this.onSelect = onSelect;
    this.onCamera = onCamera;
    this.items = new Map();
    this.selected = new Set();
    this.scene = new THREE.Scene();
    this.selectionFrames = new THREE.Group();
    this.scene.add(this.selectionFrames);
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    container.prepend(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(37, 1, 0.0001, 10000);
    this.camera.position.set(2, 1.5, 2);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.addEventListener("end", () => onCamera?.());
    this.scene.add(new THREE.HemisphereLight(0xdceafd, 0x39424e, 1.8));
    for (const [pos, intensity] of [
      [[3, 5, 4], 2.4],
      [[-4, 2, -2], 1.4],
      [[-1, 5, 6], 1.0],
    ]) {
      const l = new THREE.DirectionalLight(0xffffff, intensity);
      l.position.set(...pos);
      this.scene.add(l);
    }
    this.grid = new THREE.GridHelper(3, 60, 0x64748b, 0x354151);
    this.scene.add(this.grid);
    this.renderer.domElement.addEventListener("pointerdown", (e) => {
      this.down = [e.clientX, e.clientY];
    });
    this.renderer.domElement.addEventListener("pointerup", (e) => {
      if (
        !this.down ||
        Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 5
      )
        return;
      const r = this.renderer.domElement.getBoundingClientRect(),
        ray = new THREE.Raycaster();
      ray.setFromCamera(
        new THREE.Vector2(
          ((e.clientX - r.left) / r.width) * 2 - 1,
          (-(e.clientY - r.top) / r.height) * 2 + 1,
        ),
        this.camera,
      );
      const hit = ray.intersectObjects(
        [...this.items.values()]
          .flatMap((x) => x.meshes)
          .filter((m) => m.visible),
        false,
      )[0];
      if (hit) {
        const name = hit.object.userData.cadName;
        onSelect(name, e.metaKey || e.ctrlKey || e.shiftKey);
      }
    });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.controls.addEventListener("change", () => this.draw());
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      if (this.dirty) {
        this.renderer.render(this.scene, this.camera);
        this.dirty = false;
      }
    });
  }
  draw() {
    this.dirty = true;
  }
  dispose() {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clear();
    this.grid.geometry.dispose();
    this.grid.material.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
  resize() {
    this.draw();
    const w = this.container.clientWidth,
      h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    if (this.camera.isPerspectiveCamera) {
      this.camera.aspect = w / h;
      this.camera.zoom = Math.min(1, w / h);
    } else {
      const hh = (this.orthoSize || 1) / Math.min(1, w / h);
      this.camera.left = (-hh * w) / h;
      this.camera.right = (hh * w) / h;
      this.camera.top = hh;
      this.camera.bottom = -hh;
    }
    this.camera.updateProjectionMatrix();
  }
  clear() {
    if (this.model) {
      this.scene.remove(this.model);
      this.model.traverse((o) => {
        o.geometry?.dispose();
        if (o.material)
          (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) =>
            m.dispose(),
          );
      });
    }
    this.clearSelectionFrames();
    this.items.clear();
    this.selected.clear();
  }
  async load(buffer, isCurrent = () => true) {
    const gltf = await new GLTFLoader().parseAsync(buffer, "");
    if (!isCurrent()) {
      gltf.scene.traverse((o) => {
        o.geometry?.dispose();
      });
      return false;
    }
    this.clear();
    this.model = gltf.scene;
    this.scene.add(this.model);
    this.model.updateMatrixWorld(true);
    this.model.traverse((m) => {
      if (!m.isMesh) return;
      let p = m,
        name;
      while (p && !name) {
        name = p.userData?.cad_object_name;
        p = p.parent;
      }
      name = name || m.name || "Деталь";
      m.userData.cadName = name;
      m.userData.startPosition = m.position.clone();
      m.material = (Array.isArray(m.material) ? m.material : [m.material]).map(
        (mat) => {
          const n = mat.clone();
          n.side = THREE.DoubleSide;
          return n;
        },
      );
      if (m.material.length === 1) m.material = m.material[0];
      if (!this.items.has(name)) this.items.set(name, { name, meshes: [] });
      this.items.get(name).meshes.push(m);
    });
    this.bounds = new THREE.Box3().setFromObject(this.model);
    this.center = this.bounds.getCenter(new THREE.Vector3());
    this.extent = Math.max(
      ...this.bounds.getSize(new THREE.Vector3()).toArray(),
      0.001,
    );
    this.grid.position.set(
      this.center.x,
      this.bounds.min.y - this.extent * 0.002,
      this.center.z,
    );
    this.grid.scale.setScalar(this.extent);
    this.fit();
    return [...this.items.keys()];
  }
  fit() {
    if (!this.bounds) return;
    const box = new THREE.Box3();
    for (const item of this.items.values())
      for (const mesh of item.meshes)
        if (mesh.visible) box.union(new THREE.Box3().setFromObject(mesh));
    if (!box.isEmpty()) {
      this.bounds = box;
      this.center = box.getCenter(new THREE.Vector3());
      this.extent = Math.max(
        ...box.getSize(new THREE.Vector3()).toArray(),
        0.001,
      );
    }
    this.setView("iso");
  }
  setView(view) {
    if (!this.bounds) return;
    this.view = view;
    const dir = {
      iso: [1, 0.75, 1],
      front: [0, 0, 1],
      side: [1, 0, 0],
      top: [0, 1, 0.0001],
    }[view] || [1, 0.75, 1];
    const distance = this.extent * 2.45;
    this.camera =
      view === "iso"
        ? new THREE.PerspectiveCamera(
            37,
            1,
            this.extent / 10000,
            this.extent * 100,
          )
        : new THREE.OrthographicCamera(
            -1,
            1,
            1,
            -1,
            this.extent / 10000,
            this.extent * 100,
          );
    this.orthoSize = this.extent * 0.7;
    this.camera.position
      .copy(this.center)
      .add(new THREE.Vector3(...dir).normalize().multiplyScalar(distance));
    this.camera.lookAt(this.center);
    this.controls.object = this.camera;
    this.controls.target.copy(this.center);
    this.controls.update();
    this.resize();
    this.onCamera?.();
  }
  highlight(selected) {
    this.draw();
    this.selected = selected;
    this.clearSelectionFrames();
    for (const name of selected) {
      const item = this.items.get(name);
      if (!item) continue;
      const bounds = new THREE.Box3();
      for (const mesh of item.meshes) bounds.expandByObject(mesh);
      const frame = new THREE.Box3Helper(bounds, 0x65baff);
      frame.material.toneMapped = false;
      this.selectionFrames.add(frame);
    }
  }
  clearSelectionFrames() {
    for (const frame of this.selectionFrames.children) frame.dispose();
    this.selectionFrames.clear();
  }
  visible(name, visible) {
    this.draw();
    for (const m of this.items.get(name)?.meshes || []) m.visible = visible;
  }
  isVisible(name) {
    return this.items.get(name)?.meshes.some((m) => m.visible);
  }
  showAll() {
    for (const n of this.items.keys()) this.visible(n, true);
  }
  isolate(selected) {
    for (const n of this.items.keys()) this.visible(n, selected.has(n));
  }
  restoreCamera(saved) {
    if (saved.view) this.setView(saved.view);
    if (this.camera.isOrthographicCamera) {
      this.camera.zoom = saved.zoom || 1;
      this.orthoSize = saved.orthoSize || this.orthoSize;
      this.resize();
    }
    if (
      Array.isArray(saved.camera) &&
      saved.camera.length === 3 &&
      saved.camera.every(Number.isFinite)
    )
      this.camera.position.fromArray(saved.camera);
    if (
      Array.isArray(saved.target) &&
      saved.target.length === 3 &&
      saved.target.every(Number.isFinite)
    )
      this.controls.target.fromArray(saved.target);
    this.controls.update();
  }
  context() {
    return {
      view: this.view || "iso",
      camera: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
      zoom: this.camera.zoom,
      orthoSize: this.orthoSize,
    };
  }
}
