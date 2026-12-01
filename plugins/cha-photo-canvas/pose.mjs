// Angles are measured from the downward vertical. Each pair describes the two
// bones of a limb, in the order left arm, right arm, left leg, right leg.
export const poseFolders = [
  [
    "Селфи",
    [
      ["На вытянутой руке", -6, [-111, -127, 15, -27, -8, 4, 12, 4]],
      ["В зеркале", 5, [-25, 68, 62, -147, 5, 9, 20, -15]],
      ["Верхний ракурс", -12, [-150, -166, 26, -36, -12, 4, 15, 0]],
      ["Сидя с телефоном", 4, [-48, 72, 94, -136, -59, 4, 71, 10]],
    ],
  ],
  [
    "Позирование",
    [
      ["Нейтральная стойка", 0, [-16, -7, 16, 7, -6, -2, 6, 2]],
      ["Руки на поясе", -3, [-60, 110, 60, -110, -8, 2, 17, -9]],
      ["Руки скрещены", 3, [-18, 112, 18, -112, 4, 8, 13, -6]],
      ["Шаг перед камерой", 8, [-25, 19, 28, -17, -33, 9, 22, -20]],
      ["Сидя на стуле", 0, [-16, 57, 25, -49, -67, 6, 70, 13]],
    ],
  ],
  [
    "Арт-ню · 18+",
    [
      ["Контрапост", -9, [-22, 32, 36, -74, -7, 3, 25, -18]],
      ["Руки над головой", 10, [-151, 128, 153, -128, -10, 2, 22, -13]],
      ["Этюд со спины", -4, [-38, 77, 24, -40, -6, 2, 18, -13]],
      ["Сидя в профиль", 18, [-19, 64, 42, -82, 75, 12, 59, -7]],
      ["Лёжа на боку", 76, [-127, -116, 27, -75, -8, -3, 44, -35]],
    ],
  ],
  [
    "Действие",
    [
      ["Победа", 0, [-145, -163, 143, 164, -15, -5, 17, 9]],
      ["Боль", 23, [-50, 112, 14, -87, -27, 13, 21, -14]],
      ["Прыжок", -9, [-117, -146, 124, 151, -76, 58, 76, -68]],
      ["Бег", 22, [-53, -122, 55, -33, -55, 45, 54, -53]],
      ["Старт с места", 40, [-44, 54, 61, -48, -69, 13, 47, -21]],
      ["Приземление", 13, [-68, -24, 69, 32, -67, 25, 58, -28]],
    ],
  ],
];
export const edges = [
  [8, 1],
  [1, 0],
  [1, 2],
  [2, 3],
  [3, 4],
  [1, 5],
  [5, 6],
  [6, 7],
  [8, 9],
  [9, 10],
  [10, 11],
  [8, 12],
  [12, 13],
  [13, 14],
];
const chains = [
  [2, 3, 4],
  [5, 6, 7],
  [9, 10, 11],
  [12, 13, 14],
];
const radians = Math.PI / 180;
const bound = (v, a, b) => Math.max(a, Math.min(b, v));
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const direction = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const pixels = (pose, w, h) => pose.points.map(([x, y]) => [x * w, y * h]);
function rotate(q, p, theta) {
  const x = q[0] - p[0],
    y = q[1] - p[1],
    c = Math.cos(theta),
    s = Math.sin(theta);
  return [p[0] + c * x - s * y, p[1] + s * x + c * y];
}
function fit(points, w, h) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const l = Math.min(...xs),
    r = Math.max(...xs),
    t = Math.min(...ys),
    b = Math.max(...ys);
  const k = Math.min(1, w / Math.max(r - l, 0.001), h / Math.max(b - t, 0.001));
  const pivot = points[8],
    dx = bound(
      0,
      -(pivot[0] + (l - pivot[0]) * k),
      w - (pivot[0] + (r - pivot[0]) * k),
    ),
    dy = bound(
      0,
      -(pivot[1] + (t - pivot[1]) * k),
      h - (pivot[1] + (b - pivot[1]) * k),
    );
  return {
    points: points.map((p) => [
      bound((pivot[0] + (p[0] - pivot[0]) * k + dx) / w, 0, 1),
      bound((pivot[1] + (p[1] - pivot[1]) * k + dy) / h, 0, 1),
    ]),
    factor: k,
  };
}
function rig(origin, length, preset) {
  const [, tilt, angles] = preset,
    at = (p, angle, n) => [
      p[0] + Math.sin(angle * radians) * n,
      p[1] + Math.cos(angle * radians) * n,
    ];
  const out = Array(15);
  out[8] = origin;
  out[1] = at(origin, 180, length(8, 1));
  out[0] = at(out[1], 180, length(1, 0));
  for (const [i, [root, mid, end]] of chains.entries()) {
    const spine = i < 2 ? 1 : 8,
      axis = i < 2 ? 80 : 68;
    out[root] = at(out[spine], i % 2 ? axis : -axis, length(spine, root));
    out[mid] = at(out[root], angles[i * 2], length(root, mid));
    out[end] = at(out[mid], angles[i * 2 + 1], length(mid, end));
  }
  return out.map((p) => rotate(p, origin, tilt * radians));
}
const neutral = poseFolders[1][1][0];
export function createPose(w, h, index = 0) {
  const unit = Math.min(w, h),
    lengths = [
      0.235, 0.109, 0.086, 0.14, 0.124, 0.086, 0.14, 0.124, 0.055, 0.17, 0.163,
      0.055, 0.17, 0.163,
    ];
  const proportions = new Map(
    edges.map(([a, b], i) => [a + "-" + b, lengths[i] * unit]),
  );
  const a = rig(
    [w * (0.5 + (index % 3) * 0.075), h * (0.54 - (index % 2) * 0.045)],
    (i, j) => proportions.get(i + "-" + j),
    neutral,
  );
  return { points: fit(a, w, h).points, scale: 1, ref: 0, preset: "" };
}
export function applyPosePreset(p, w, h, preset) {
  const q = pixels(p, w, h),
    f = fit(
      rig(q[8], (i, j) => distance(q[i], q[j]), preset),
      w,
      h,
    );
  return {
    ...p,
    points: f.points,
    scale: (p.scale || 1) * f.factor,
    preset: preset[0],
  };
}
export function scalePose(p, w, h, scale) {
  const q = pixels(p, w, h),
    k = scale / (p.scale || 1),
    o = q[8];
  const f = fit(
    q.map(([x, y]) => [o[0] + k * (x - o[0]), o[1] + k * (y - o[1])]),
    w,
    h,
  );
  return { ...p, points: f.points, scale: scale * f.factor };
}
export function dragPose(
  p,
  w,
  h,
  joint,
  target,
  whole = false,
  delta = [0, 0],
) {
  const q = pixels(p, w, h),
    dest = [target[0] * w, target[1] * h];
  if (whole || joint === 8) {
    const pts = q.map(([x, y]) => [x + delta[0] * w, y + delta[1] * h]);
    return { ...p, points: fit(pts, w, h).points };
  }
  const chain = chains.find(([, mid, end]) => mid === joint || end === joint);
  function solve(to) {
    const out = q.map((v) => [...v]);
    if (chain) {
      const [root, mid, end] = chain,
        a = q[root],
        b = q[mid],
        c = q[end];
      if (joint === mid) {
        const turn = direction(a, to) - direction(a, b);
        out[mid] = rotate(b, a, turn);
        out[end] = rotate(c, a, turn);
      } else if (distance(b, to) > 0) {
        const turn = direction(b, to) - direction(b, c);
        out[end] = rotate(c, b, turn);
      }
    } else {
      const pivot = joint === 0 ? q[1] : q[8];
      const turn = direction(pivot, to) - direction(pivot, q[joint]);
      const indices =
        joint === 0
          ? [0]
          : joint === 9 || joint === 12
            ? [9, 10, 11, 12, 13, 14]
            : [0, 1, 2, 3, 4, 5, 6, 7];
      for (const i of indices) out[i] = rotate(q[i], pivot, turn);
    }
    return out;
  }
  const inside = (a) =>
    a.every(
      ([x, y]) => x >= -1e-7 && x <= w + 1e-7 && y >= -1e-7 && y <= h + 1e-7,
    );
  let result = solve(dest);
  if (!inside(result)) {
    let lo = 0,
      hi = 1;
    result = q;
    for (let i = 0; i < 18; i++) {
      const k = (lo + hi) / 2;
      const trial = solve(q[joint].map((x, n) => x + (dest[n] - x) * k));
      if (inside(trial)) {
        lo = k;
        result = trial;
      } else hi = k;
    }
  }
  return {
    ...p,
    preset: "",
    points: result.map(([x, y]) => [bound(x / w, 0, 1), bound(y / h, 0, 1)]),
  };
}
