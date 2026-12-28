// Builds alley.glb from the downloaded assets. Usage: node build-alley.mjs [assets folder] [output]
// It needs FFmpeg, and the packages of this repository (run "pnpm install" first).
// The same assets give the same alley: x across (road is |x| < 2.1), y up, z along; the sun sets at -z and the robot walks to +z.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
const req = createRequire(new URL("../../../packages/cli/package.json", import.meta.url)),
  load = (n) => import(pathToFileURL(req.resolve(n)).href);
const { NodeIO, Document } = await load("@gltf-transform/core");
const { ALL_EXTENSIONS, KHRMaterialsEmissiveStrength } = await load("@gltf-transform/extensions");
const { mergeDocuments, simplifyPrimitive, weldPrimitive, prune, dedup, unpartition } = await load(
  "@gltf-transform/functions"
);
const { MeshoptSimplifier } = await load("meshoptimizer");
await MeshoptSimplifier.ready;
const O = process.argv[2] ?? "assets",
  OUT = process.argv[3] ?? "alley.glb",
  io = new NodeIO().registerExtensions(ALL_EXTENSIONS),
  doc = new Document(),
  buf = doc.createBuffer(),
  scene = doc.createScene("alley"),
  strength = doc.createExtension(KHRMaterialsEmissiveStrength);
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
  pick = (a) => a[Math.floor(rnd() * a.length)],
  R = (a, b) => a + (b - a) * rnd();

// ---- materials: a scan with a tint, or a plain colour, or light
const png = (n, f) => {
  const b = Buffer.alloc(n * n * 3);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      f((x + 0.5) / n, (y + 0.5) / n).forEach((v, k) => {
        b[(y * n + x) * 3 + k] = Math.max(0, Math.min(255, v * 255));
      });
  return execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-s",
      `${n}x${n}`,
      "-i",
      "-",
      "-f",
      "image2pipe",
      "-c:v",
      "png",
      "-",
    ],
    { input: b, maxBuffer: 1e8 }
  );
};
const tex = {},
  scan = (id, part) =>
    (tex[id + part] ??= doc
      .createTexture(id + part)
      .setImage(readFileSync(`${O}/${id}/${part}.jpg`))
      .setMimeType("image/jpeg")),
  mats = {},
  geo = {};
const mat = (
  name,
  { id, size = 1, tint = [1, 1, 1], rough = 1, metal = 0, light, power = 1, image, print }
) => {
  const m = doc
    .createMaterial(name)
    .setBaseColorFactor([...tint, 1])
    .setRoughnessFactor(rough)
    .setMetallicFactor(metal);
  if (id)
    m.setBaseColorTexture(scan(id, "Diffuse"))
      .setNormalTexture(scan(id, "nor_gl"))
      .setMetallicRoughnessTexture(scan(id, "Rough"));
  if (print)
    m.setBaseColorTexture(doc.createTexture(name).setImage(print).setMimeType("image/png"));
  if (light) {
    m.setEmissiveFactor(light).setExtension(
      "KHR_materials_emissive_strength",
      strength.createEmissiveStrength().setEmissiveStrength(power)
    );
    if (image)
      m.setEmissiveTexture(doc.createTexture(name).setImage(image).setMimeType("image/png"));
  }
  mats[name] = { m, size };
  geo[name] = { p: [], n: [], u: [], c: [], i: [] };
};
mat("brick", { id: "brick_wall_006", size: 3, tint: [0.62, 0.5, 0.46] });
mat("brickDark", { id: "brick_wall_006", size: 3, tint: [0.4, 0.37, 0.38] });
mat("concrete", { id: "concrete_wall_007", size: 2.2, tint: [0.62, 0.62, 0.62] });
mat("trim", { id: "concrete_wall_007", size: 1.6, tint: [0.45, 0.45, 0.46] });
mat("plaster", { id: "plastered_wall_04", size: 3.2, tint: [0.55, 0.52, 0.47] });
mat("plasterBlue", { id: "plastered_wall_04", size: 3.2, tint: [0.36, 0.43, 0.47] });
mat("pave", { id: "concrete_pavement", size: 1.8, tint: [0.5, 0.5, 0.52], rough: 0.75 });
mat("shutter", {
  id: "painted_metal_shutter",
  size: 2,
  tint: [0.55, 0.58, 0.6],
  rough: 0.8,
  metal: 0.2,
});
mat("shutterGreen", {
  id: "painted_metal_shutter",
  size: 2,
  tint: [0.28, 0.42, 0.38],
  rough: 0.8,
  metal: 0.2,
});
mat("metal", { tint: [0.09, 0.095, 0.1], rough: 0.45, metal: 0.7 });
mat("pipe", {
  id: "painted_metal_shutter",
  size: 0.8,
  tint: [0.38, 0.4, 0.42],
  rough: 0.8,
  metal: 0.3,
});
mat("cable", { tint: [0.012, 0.012, 0.014], rough: 0.6 });
mat("wood", { tint: [0.2, 0.12, 0.075], rough: 0.6 });
mat("door", { tint: [0.1, 0.2, 0.22], rough: 0.5 });
mat("glass", { tint: [0.012, 0.016, 0.022], rough: 0.06 });
mat("cloth", { tint: [0.42, 0.12, 0.05], rough: 0.9 });
mat("clothDark", { tint: [0.06, 0.16, 0.16], rough: 0.9 });
mat("white", { tint: [0.6, 0.6, 0.58], rough: 0.5 });
mat("far", { tint: [0.05, 0.05, 0.065], rough: 1 });
const curtain = png(256, (x, y) => {
  const f = 0.62 + 0.3 * Math.sin(x * 60 + Math.sin(x * 17) * 2) * 0.5 + 0.08 * Math.sin(x * 143),
    g = 1 - 0.55 * y,
    gap = Math.abs(x - 0.5) < 0.035 ? 1.25 : 1;
  return [f * g * gap, f * g * 0.62 * gap, f * g * 0.3 * gap];
});
const blind = png(256, (x, y) => {
  const s = (y * 26) % 1 < 0.75 ? 1 : 0.35,
    g = 0.55 + 0.45 * Math.exp(-((x - 0.4) ** 2 + (y - 0.3) ** 2) * 6);
  return [s * g, s * g * 0.74, s * g * 0.46];
});
mat("litCurtain", { tint: [0.1, 0.07, 0.04], light: [1, 1, 1], power: 0.8, image: curtain });
mat("litBlind", { tint: [0.1, 0.08, 0.06], light: [1, 1, 1], power: 0.65, image: blind });
mat("litFar", { tint: [0.1, 0.08, 0.06], light: [1, 0.55, 0.22], power: 0.5 });
mat("shopWall", {
  id: "plastered_wall_04",
  size: 3,
  tint: [0.7, 0.5, 0.3],
  light: [0.03, 0.014, 0.005],
  power: 1,
});
mat("shopWood", { tint: [0.35, 0.18, 0.08], rough: 0.5, light: [0.02, 0.009, 0.003], power: 1 });
mat("lamp", { tint: [1, 0.9, 0.7], light: [1, 0.66, 0.32], power: 5 });
mat("tube", { tint: [1, 1, 1], light: [0.8, 0.92, 1], power: 4 });
for (const [n, c] of Object.entries({
  jarA: [0.5, 0.12, 0.05],
  jarB: [0.1, 0.3, 0.28],
  jarC: [0.55, 0.4, 0.12],
  jarD: [0.55, 0.5, 0.42],
}))
  mat(n, { tint: c, rough: 0.35, light: c.map((v) => v * 0.12), power: 1 });
mat("neonCoral", { tint: [0.2, 0.05, 0.04], light: [1, 0.13, 0.07], power: 4.5 });
mat("neonTeal", { tint: [0.03, 0.2, 0.18], light: [0.05, 0.9, 0.7], power: 2.6 });
mat("neonAmber", { tint: [0.2, 0.1, 0.02], light: [1, 0.42, 0.07], power: 3.5 });
// Signs carry shapes only, never letters.
const disc = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) < r,
  base = [0.95, 0.93, 0.86];
const signs = {
  cup: (x, y) =>
    (y > 0.42 && y < 0.72 && Math.abs(x - 0.47) < 0.19 - 0.08 * Math.max(0, y - 0.6)) ||
    Math.abs(Math.hypot(x - 0.68, y - 0.54) - 0.09) < 0.025
      ? [0.75, 0.22, 0.08]
      : [0.3, 0.42, 0.54].some((q) => Math.abs(x - q - 0.02 * Math.sin(y * 40)) < 0.013) &&
          y > 0.24 &&
          y < 0.37
        ? [0.75, 0.22, 0.08]
        : base,
  waves: (x, y) => {
    const k = (y + 0.045 * Math.sin(x * 14)) * 5;
    return k > 1 && k < 4 && k % 1 < 0.55 ? [0.03, 0.42, 0.45] : base;
  },
  leaf: (x, y) =>
    disc(x, y, 0.32, 0.5, 0.32) && disc(x, y, 0.68, 0.5, 0.32) && Math.abs(x - 0.5) > 0.012
      ? [0.12, 0.42, 0.16]
      : base,
  moon: (x, y) =>
    disc(x, y, 0.47, 0.5, 0.3) && !disc(x, y, 0.6, 0.42, 0.26)
      ? [1, 0.72, 0.2]
      : [0.05, 0.08, 0.26],
};
for (const [k, f] of Object.entries(signs))
  (mats["print_" + k] ?? mat("print_" + k, { tint: [1, 1, 1], rough: 0.7, print: png(256, f) }),
    mat("sign_" + k, {
      tint: [0.2, 0.2, 0.2],
      rough: 0.4,
      light: [1, 1, 1],
      power: 1.0,
      image: png(256, f),
    }));

// ---- geometry, collected by material
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  norm = (a) => {
    const l = Math.hypot(...a) || 1;
    return a.map((v) => v / l);
  };
const grime = (y) => 0.45 + 0.55 * Math.min(1, Math.max(0, y / 0.9)); // walls are darker where rain splashes
function quad(name, p, n, uv) {
  const g = geo[name],
    s = mats[name].size,
    b = g.p.length / 3;
  const flip = dot(cross(sub(p[1], p[0]), sub(p[2], p[0])), n) < 0;
  p.forEach((q, k) => {
    g.p.push(...q);
    g.n.push(...n);
    const c = grime(q[1]);
    g.c.push(c, c, c);
    g.u.push(
      ...(uv
        ? uv[k]
        : Math.abs(n[0]) > 0.7
          ? [(q[2] * Math.sign(n[0])) / s, -q[1] / s]
          : Math.abs(n[1]) > 0.7
            ? [q[0] / s, q[2] / s]
            : [(q[0] * Math.sign(n[2] || 1)) / s, -q[1] / s])
    );
  });
  g.i.push(...(flip ? [b, b + 2, b + 1, b, b + 3, b + 2] : [b, b + 1, b + 2, b, b + 2, b + 3]));
}
function box(name, x0, x1, y0, y1, z0, z1) {
  if (x0 > x1) [x0, x1] = [x1, x0];
  quad(
    name,
    [
      [x0, y0, z0],
      [x0, y0, z1],
      [x0, y1, z1],
      [x0, y1, z0],
    ],
    [-1, 0, 0]
  );
  quad(
    name,
    [
      [x1, y0, z0],
      [x1, y0, z1],
      [x1, y1, z1],
      [x1, y1, z0],
    ],
    [1, 0, 0]
  );
  quad(
    name,
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
    ],
    [0, 0, -1]
  );
  quad(
    name,
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [0, 0, 1]
  );
  quad(
    name,
    [
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [0, 1, 0]
  );
  quad(
    name,
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [0, -1, 0]
  );
}
function tube(name, pts, r, seg = 8) {
  const g = geo[name],
    b = g.p.length / 3,
    n = pts.length;
  for (let i = 0; i < n; i++) {
    const t = norm(sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)])),
      a = norm(cross(t, Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])),
      c = cross(t, a);
    for (let k = 0; k <= seg; k++) {
      const q = (k / seg) * 2 * Math.PI,
        d = a.map((v, j) => v * Math.cos(q) + c[j] * Math.sin(q));
      g.p.push(...pts[i].map((v, j) => v + d[j] * r));
      g.n.push(...d);
      g.u.push(k / seg, i * 0.3);
      g.c.push(1, 1, 1);
    }
  }
  for (let i = 0; i < n - 1; i++)
    for (let k = 0; k < seg; k++) {
      const a = b + i * (seg + 1) + k,
        d = a + seg + 1;
      g.i.push(a, a + 1, d, a + 1, d + 1, d);
    }
}
const sag = (a, b, drop, n = 24) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t - drop * 4 * t * (1 - t),
      a[2] + (b[2] - a[2]) * t,
    ];
  });

// ---- one house front: s is the side (+1 right), d is depth into the wall
const lights = [],
  inside = [];
function house(s, z0, z1, h, xf, wall, holes, o = {}) {
  const X = (d) => s * (xf + d),
    b = (m, d0, d1, y0, y1, a, c) => box(m, X(d0), X(d1), y0, y1, a, c),
    n = [-s, 0, 0],
    floor = 2.85,
    upper = o.upper ?? wall;
  const zs = [...new Set([z0, z1, ...holes.flatMap((q) => [q.z0, q.z1])])].sort((a, c) => a - c),
    ys = [...new Set([0, 0.45, 0.9, floor, h, ...holes.flatMap((q) => [q.y0, q.y1])])].sort(
      (a, c) => a - c
    );
  for (let i = 0; i + 1 < zs.length; i++)
    for (let j = 0; j + 1 < ys.length; j++) {
      const cz = (zs[i] + zs[i + 1]) / 2,
        cy = (ys[j] + ys[j + 1]) / 2;
      if (holes.some((q) => cz > q.z0 && cz < q.z1 && cy > q.y0 && cy < q.y1)) continue;
      quad(
        cy > floor ? upper : wall,
        [
          [X(0), ys[j], zs[i]],
          [X(0), ys[j], zs[i + 1]],
          [X(0), ys[j + 1], zs[i + 1]],
          [X(0), ys[j + 1], zs[i]],
        ],
        n
      );
    }
  for (const [z, d] of [
    [z0, -1],
    [z1, 1],
  ])
    quad(
      upper,
      [
        [X(0), 0, z],
        [X(7), 0, z],
        [X(7), h, z],
        [X(0), h, z],
      ],
      [0, 0, d]
    );
  quad(
    "trim",
    [
      [X(0), h, z0],
      [X(7), h, z0],
      [X(7), h, z1],
      [X(0), h, z1],
    ],
    [0, 1, 0]
  );
  b("trim", -0.1, 0.12, h - 0.12, h + 0.16, z0, z1);
  b("trim", -0.16, 0.0, floor, floor + 0.26, z0, z1);
  b("trim", -0.03, 0, 0, 0.3, z0, z1); // parapet, floor band, plinth
  for (const q of holes) {
    const D = q.kind === "shop" ? 0.1 : 0.2,
      w = q.z1 - q.z0,
      u = q.y1 - q.y0;
    for (const [y, d] of [
      [q.y0, 1],
      [q.y1, -1],
    ])
      quad(
        "trim",
        [
          [X(0), y, q.z0],
          [X(D), y, q.z0],
          [X(D), y, q.z1],
          [X(0), y, q.z1],
        ],
        [0, d, 0]
      );
    for (const [z, d] of [
      [q.z0, 1],
      [q.z1, -1],
    ])
      quad(
        "trim",
        [
          [X(0), q.y0, z],
          [X(D), q.y0, z],
          [X(D), q.y1, z],
          [X(0), q.y1, z],
        ],
        [0, 0, d]
      );
    if (q.kind === "shutter") {
      const m = q.mat ?? "shutter";
      b("metal", -0.02, 0.22, q.y1 - 0.28, q.y1, q.z0, q.z1);
      for (const z of [q.z0, q.z1 - 0.07]) b("metal", 0.02, 0.2, q.y0, q.y1, z, z + 0.07);
      for (let y = q.y0; y < q.y1 - 0.28; y += 0.085) {
        const e = Math.min(y + 0.085, q.y1 - 0.28),
          c = y + 0.03;
        quad(
          m,
          [
            [X(0.17), y, q.z0],
            [X(0.17), y, q.z1],
            [X(0.125), c, q.z1],
            [X(0.125), c, q.z0],
          ],
          norm([-s * 0.55, -0.83, 0])
        );
        quad(
          m,
          [
            [X(0.125), c, q.z0],
            [X(0.125), c, q.z1],
            [X(0.17), e, q.z1],
            [X(0.17), e, q.z0],
          ],
          norm([-s * 0.78, 0.62, 0])
        );
      }
      b("metal", 0.08, 0.17, q.y0, q.y0 + 0.09, q.z0, q.z1);
    }
    if (q.kind === "window") {
      const m = q.lit ?? "glass";
      const y0 = q.y0,
        y1 = q.y1;
      quad(
        m,
        [
          [X(0.14), y0, q.z0],
          [X(0.14), y0, q.z1],
          [X(0.14), y1, q.z1],
          [X(0.14), y1, q.z0],
        ],
        n,
        [
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ]
      );
      for (const z of [q.z0, (q.z0 + q.z1) / 2 - 0.025, q.z1 - 0.05])
        b("metal", 0.08, 0.15, y0, y1, z, z + 0.05);
      for (const y of [y0, y1 - 0.05]) b("metal", 0.08, 0.15, y, y + 0.05, q.z0, q.z1);
      b("trim", -0.07, 0.1, y0 - 0.07, y0, q.z0 - 0.06, q.z1 + 0.06);
      if (q.bars) {
        for (let z = q.z0 + 0.06; z < q.z1; z += 0.13)
          tube(
            "metal",
            [
              [X(-0.05), y0, z],
              [X(-0.05), y1, z],
            ],
            0.009,
            6
          );
        for (const y of [y0 + 0.1, (y0 + y1) / 2, y1 - 0.1])
          tube(
            "metal",
            [
              [X(-0.05), y, q.z0],
              [X(-0.05), y, q.z1],
            ],
            0.011,
            6
          );
      }
    }
    if (q.kind === "door") {
      b("door", 0.12, 0.17, q.y0, q.y1, q.z0, q.z1);
      b("door", 0.1, 0.12, q.y0 + 0.15, q.y0 + 0.5, q.z0 + 0.12, q.z1 - 0.12);
      b("door", 0.1, 0.12, q.y0 + 0.58, q.y0 + 0.95, q.z0 + 0.12, q.z1 - 0.12);
      for (const [a, c] of [
        [q.z0, q.z0 + 0.06],
        [q.z1 - 0.06, q.z1],
      ])
        b("wood", -0.02, 0.14, q.y0, q.y1, a, c);
      b("wood", -0.02, 0.14, q.y1 - 0.06, q.y1, q.z0, q.z1);
      for (const k of [0.36, 0.64])
        b(
          "door",
          0.09,
          0.118,
          q.y0 + 1.1,
          q.y1 - 0.2,
          q.z0 + 0.9 * k - 0.02,
          q.z0 + 0.9 * k + 0.02
        );
      b(
        "metal",
        -0.14,
        0,
        q.y1 + 0.12,
        q.y1 + 0.2,
        (q.z0 + q.z1) / 2 - 0.07,
        (q.z0 + q.z1) / 2 + 0.07
      );
      b(
        "lamp",
        -0.12,
        -0.02,
        q.y1 + 0.07,
        q.y1 + 0.12,
        (q.z0 + q.z1) / 2 - 0.05,
        (q.z0 + q.z1) / 2 + 0.05
      );
      quad(
        "glass",
        [
          [X(0.115), q.y0 + 1.1, q.z0 + 0.18],
          [X(0.115), q.y0 + 1.1, q.z1 - 0.18],
          [X(0.115), q.y1 - 0.2, q.z1 - 0.18],
          [X(0.115), q.y1 - 0.2, q.z0 + 0.18],
        ],
        n
      );
      tube(
        "white",
        [
          [X(0.08), q.y0 + 0.95, q.z1 - 0.1],
          [X(0.08), q.y0 + 1.15, q.z1 - 0.1],
        ],
        0.012
      );
      b("trim", -0.3, 0.1, 0, 0.16, q.z0 - 0.1, q.z1 + 0.1);
    }
    if (q.kind === "shop") {
      const B = 1.7;
      quad(
        "shopWall",
        [
          [X(B), 0, q.z0 - 0.3],
          [X(B), 0, q.z1 + 0.3],
          [X(B), q.y1 + 0.2, q.z1 + 0.3],
          [X(B), q.y1 + 0.2, q.z0 - 0.3],
        ],
        n
      );
      for (const [z, d] of [
        [q.z0 - 0.3, 1],
        [q.z1 + 0.3, -1],
      ])
        quad(
          "shopWall",
          [
            [X(0.1), 0, z],
            [X(B), 0, z],
            [X(B), q.y1 + 0.2, z],
            [X(0.1), q.y1 + 0.2, z],
          ],
          [0, 0, d]
        );
      quad(
        "shopWall",
        [
          [X(0.1), q.y1 + 0.2, q.z0 - 0.3],
          [X(B), q.y1 + 0.2, q.z0 - 0.3],
          [X(B), q.y1 + 0.2, q.z1 + 0.3],
          [X(0.1), q.y1 + 0.2, q.z1 + 0.3],
        ],
        [0, -1, 0]
      );
      quad(
        "shopWood",
        [
          [X(0.1), q.y0 - 0.02, q.z0 - 0.3],
          [X(B), q.y0 - 0.02, q.z0 - 0.3],
          [X(B), q.y0 - 0.02, q.z1 + 0.3],
          [X(0.1), q.y0 - 0.02, q.z1 + 0.3],
        ],
        [0, 1, 0]
      );
      for (const y of [0.62, 0.98, 1.34, 1.7, 2.06]) {
        b("shopWood", 1.38, 1.7, y, y + 0.035, q.z0 - 0.2, q.z1 + 0.2);
        for (let z = q.z0 - 0.1; z < q.z1 + 0.1; z += R(0.1, 0.16)) {
          const r = R(0.03, 0.06);
          if (rnd() < 0.85)
            tube(
              pick(["jarA", "jarB", "jarC", "jarD"]),
              [
                [X(1.52), y + 0.035, z],
                [X(1.52), y + 0.035 + R(0.1, 0.25), z],
              ],
              r,
              12
            );
        }
      }
      b("shopWood", 0.75, 1.1, q.y0, 1.0, q.z0 + 0.2, q.z1 - 0.8);
      b("trim", 0.7, 1.14, 1.0, 1.04, q.z0 + 0.15, q.z1 - 0.75);
      for (let z = q.z0 + 0.35; z < q.z1 - 0.9; z += R(0.16, 0.3)) {
        const c = R(0.03, 0.055);
        tube(
          pick(["jarA", "jarB", "jarC", "jarD"]),
          [
            [X(0.9), 1.04, z],
            [X(0.9), 1.04 + R(0.08, 0.24), z],
          ],
          c,
          14
        );
      }
      for (let z = q.z0 + 0.5; z < q.z1 - 0.9; z += 0.7) {
        tube(
          "metal",
          [
            [X(0.42), q.y0, z],
            [X(0.42), 0.82, z],
          ],
          0.02
        );
        tube(
          "shopWood",
          [
            [X(0.42), 0.82, z],
            [X(0.42), 0.87, z],
          ],
          0.15,
          20
        );
      }
      {
        const k = pick(["cup", "leaf", "moon"]),
          z = q.z1 - 0.38;
        b("wood", 1.62, 1.69, 1.22, 1.9, z - 0.3, z + 0.3);
        quad(
          "print_" + k,
          [
            [X(1.615), 1.26, z - 0.26],
            [X(1.615), 1.26, z + 0.26],
            [X(1.615), 1.86, z + 0.26],
            [X(1.615), 1.86, z - 0.26],
          ],
          n,
          [
            [0, 1],
            [1, 1],
            [1, 0],
            [0, 0],
          ]
        );
      }
      inside.push([X(0.95), 1.04, q.z1 - 1.0], [X(0.35), q.y0, q.z1 - 0.15]);
      for (let z = q.z0 + 0.45; z < q.z1; z += 0.85) {
        tube(
          "cable",
          [
            [X(0.75), q.y1 + 0.2, z],
            [X(0.75), 1.98, z],
          ],
          0.006,
          6
        );
        b("lamp", 0.69, 0.81, 1.86, 1.98, z - 0.06, z + 0.06);
      }
      const mull = Math.max(2, Math.round(w / 0.75));
      for (let k = 0; k <= mull; k++) {
        const z = q.z0 + (w - 0.05) * (k / mull);
        b("wood", 0.02, 0.09, q.y0, q.y1, z, z + 0.05);
      }
      for (const y of [q.y0, q.y0 + u * 0.72, q.y1 - 0.06])
        b("wood", 0.02, 0.09, y, y + 0.06, q.z0, q.z1);
      if (q.y0 > 0.1) b("wood", -0.02, 0.1, 0, q.y0, q.z0, q.z1);
      lights.push([X(-0.5), 1.7, (q.z0 + q.z1) / 2]);
    }
    if (q.awning) {
      const m = q.awning,
        y = q.y1 + 0.32,
        L = 0.85,
        za = q.z0 - 0.15,
        zb = q.z1 + 0.15;
      quad(
        m,
        [
          [X(-0.17), y, za],
          [X(-0.17), y, zb],
          [X(-0.17 - L), y - 0.38, zb],
          [X(-0.17 - L), y - 0.38, za],
        ],
        norm([-s * 0.38, 0.85, 0])
      );
      quad(
        m,
        [
          [X(-0.17), y - 0.015, za],
          [X(-0.17), y - 0.015, zb],
          [X(-0.17 - L), y - 0.395, zb],
          [X(-0.17 - L), y - 0.395, za],
        ],
        norm([s * 0.38, -0.85, 0])
      );
      for (let z = za; z < zb - 0.01; z += (zb - za) / 14) {
        const e = z + (zb - za) / 14,
          c = (z + e) / 2,
          xx = X(-0.17 - L);
        for (const d of [-s, s]) {
          quad(
            m,
            [
              [xx, y - 0.38, z],
              [xx, y - 0.38, e],
              [xx, y - 0.5, e],
              [xx, y - 0.5, z],
            ],
            [d, 0, 0]
          );
          quad(
            m,
            [
              [xx, y - 0.5, z],
              [xx, y - 0.5, e],
              [xx, y - 0.54, c + 0.03],
              [xx, y - 0.54, c - 0.03],
            ],
            [d, 0, 0]
          );
        }
      }
      for (const z of [za + 0.03, zb - 0.03])
        tube(
          "metal",
          [
            [X(0), y - 0.65, z],
            [X(-0.17 - L), y - 0.39, z],
          ],
          0.012
        );
    }
  }
  if (o.pipe !== undefined) {
    const z = o.pipe;
    tube(
      "pipe",
      [
        [X(-0.09), 0.25, z],
        [X(-0.09), h - 0.2, z],
      ],
      0.045,
      12
    );
    tube(
      "pipe",
      [
        [X(-0.3), 0.1, z],
        [X(-0.12), 0.16, z],
        [X(-0.09), 0.28, z],
      ],
      0.045,
      12
    );
    for (const y of [0.7, 2.1, 3.6, 5])
      if (y < h) b("metal", -0.15, 0, y, y + 0.04, z - 0.06, z + 0.06);
  }
}
const W = (z0, w, y0, h, x = {}) => ({ kind: "window", z0, z1: z0 + w, y0, y1: y0 + h, ...x }),
  Sh = (z0, w, x = {}) => ({ kind: "shutter", z0, z1: z0 + w, y0: 0.06, y1: 2.55, ...x }),
  Dr = (z0, x = {}) => ({ kind: "door", z0, z1: z0 + 0.9, y0: 0.16, y1: 2.25, ...x }),
  Shop = (z0, w, x = {}) => ({ kind: "shop", z0, z1: z0 + w, y0: 0.5, y1: 2.4, ...x });
const L = "litCurtain",
  Bl = "litBlind";
// left (-x), from the camera's end to the sun
house(-1, 1.5, 7, 6.6, 2.75, "concrete", [Sh(2.2, 3.4)], {});
house(
  -1,
  -3.6,
  1.5,
  6.4,
  2.7,
  "concrete",
  [Sh(-3.1, 3.3), W(-2.6, 1.3, 3.8, 1.3), W(-0.4, 1.3, 3.8, 1.3, { lit: Bl })],
  { pipe: 1.2, upper: "plaster" }
);
house(
  -1,
  -8.8,
  -3.6,
  7.4,
  2.85,
  "brick",
  [
    Dr(-4.9),
    W(-6.6, 1.1, 1.05, 1.15, { bars: 1 }),
    W(-8.4, 1.1, 1.05, 1.15, { bars: 1, lit: L }),
    W(-5.3, 1.2, 3.8, 1.35),
    W(-7.9, 1.2, 3.8, 1.35, { lit: L }),
  ],
  { pipe: -3.85 }
);
house(
  -1,
  -14.6,
  -8.8,
  5.6,
  2.65,
  "plasterBlue",
  [
    Shop(-13.9, 3, { awning: "clothDark" }),
    Dr(-10.3),
    W(-13.4, 1.2, 3.7, 1.2),
    W(-10.8, 1.2, 3.7, 1.2, { lit: Bl }),
  ],
  { pipe: -9.1 }
);
house(
  -1,
  -20.8,
  -14.6,
  7.8,
  2.8,
  "brickDark",
  [
    Sh(-20.2, 2.8, { mat: "shutterGreen" }),
    W(-16.8, 1.2, 1.05, 1.15, { bars: 1 }),
    W(-19.6, 1.2, 3.8, 1.3, { lit: L }),
    W(-16.8, 1.2, 3.8, 1.3),
  ],
  { pipe: -14.9 }
);
house(
  -1,
  -28,
  -20.8,
  6.2,
  2.7,
  "plaster",
  [
    Sh(-23.9, 2.6),
    W(-27, 1.3, 1, 1.2, { lit: L }),
    W(-26.5, 1.2, 3.8, 1.2),
    W(-23, 1.2, 3.8, 1.2, { lit: Bl }),
  ],
  { pipe: -21.1 }
);
house(
  -1,
  -37,
  -28,
  8.6,
  2.8,
  "concrete",
  [
    Sh(-32, 3),
    W(-35.5, 1.3, 1, 1.2, { lit: L }),
    W(-31, 1.3, 3.9, 1.3, { lit: L }),
    W(-35, 1.3, 3.9, 1.3),
  ],
  {}
);
// right (+x)
house(1, 2, 7, 6.8, 2.75, "plaster", [Sh(2.6, 3.2)], {});
house(
  1,
  -4.2,
  2,
  6.9,
  2.75,
  "concrete",
  [
    Sh(-1.9, 3.3, { mat: "shutterGreen" }),
    W(-3.7, 1.1, 1.05, 1.15, { bars: 1 }),
    W(-3.4, 1.3, 3.8, 1.3, { lit: L }),
    W(-0.6, 1.3, 3.8, 1.3),
  ],
  { pipe: -2.3 }
);
house(
  1,
  -10.2,
  -4.2,
  5.7,
  2.65,
  "plaster",
  [
    Shop(-9.3, 3.4, { awning: "cloth" }),
    Dr(-5.5),
    W(-8.8, 1.2, 3.7, 1.2, { lit: Bl }),
    W(-6, 1.2, 3.7, 1.2),
  ],
  { pipe: -4.5, upper: "brick" }
);
house(
  1,
  -15.6,
  -10.2,
  7.6,
  2.8,
  "brickDark",
  [
    Sh(-13.2, 2.5),
    W(-15.1, 1.2, 1.05, 1.15, { bars: 1, lit: L }),
    W(-14.5, 1.3, 3.8, 1.3),
    W(-12.1, 1.3, 3.8, 1.3, { lit: L }),
  ],
  { pipe: -10.5 }
);
house(
  1,
  -22.4,
  -15.6,
  6,
  2.7,
  "concrete",
  [
    Shop(-21.6, 2.8, { awning: "clothDark" }),
    Dr(-17.4),
    W(-21, 1.2, 3.7, 1.2),
    W(-18, 1.2, 3.7, 1.2, { lit: L }),
  ],
  { pipe: -15.9 }
);
house(
  1,
  -30,
  -22.4,
  8,
  2.8,
  "brick",
  [
    Sh(-26, 2.8),
    W(-29, 1.3, 1, 1.2, { lit: L }),
    W(-28.4, 1.3, 3.8, 1.3),
    W(-25, 1.3, 3.8, 1.3, { lit: Bl }),
  ],
  {}
);
house(
  1,
  -38,
  -30,
  6.4,
  2.75,
  "plasterBlue",
  [Sh(-34, 3), W(-37, 1.3, 1, 1.2, { lit: L }), W(-33, 1.3, 3.8, 1.2, { lit: L })],
  {}
);
// pavement, kerb and drain
for (const s of [-1, 1]) {
  for (let z = -38; z < 7; z += 1.5) {
    box("pave", s * 2.22, s * 3.0, 0, 0.1 + R(-0.004, 0.004), z, z + 1.493);
    box("trim", s * 2.1, s * 2.215, 0, 0.115 + R(-0.004, 0.004), z, z + 1.49);
  }
}
// the town behind, with a gap for the sun
for (let k = 0; k < 44; k++) {
  const x = k < 9 ? -9 + k * 2.3 : R(-36, 36),
    z = k < 9 ? R(-60, -45) : R(-84, -46),
    w = R(2.6, 5.5),
    h = Math.abs(x - z * 0.1) < 7.5 ? R(1.6, 2.9) : R(5, 11),
    f = z + 2.5;
  box("far", x - w / 2, x + w / 2, 0, h, z - 2.5, f);
  box("far", x - w / 2 - 0.12, x + w / 2 + 0.12, h - 0.3, h - 0.12, f - 0.2, f + 0.15);
  if (rnd() < 0.7) {
    const a = x + R(-w / 4, w / 4);
    box("far", a - 0.8, a + 0.8, h, h + R(0.9, 1.5), z - 1, z + 1.2);
  }
  if (rnd() < 0.5) {
    const a = x + R(-w / 3, w / 3);
    tube(
      "far",
      [
        [a, h, z + 1],
        [a, h + 0.5, z + 1],
      ],
      0.05
    );
    tube(
      "far",
      [
        [a, h + 0.5, z + 1],
        [a, h + 1.25, z + 1],
      ],
      0.42,
      16
    );
  }
  if (rnd() < 0.7) {
    const a = x + R(-w / 3, w / 3),
      t = h + R(1.2, 2.4);
    tube(
      "far",
      [
        [a, h, f - 0.4],
        [a, t, f - 0.4],
      ],
      0.025,
      5
    );
    for (const y of [0.1, 0.3, 0.5])
      tube(
        "far",
        [
          [a - 0.35 + y * 0.3, t - y, f - 0.4],
          [a + 0.35 - y * 0.3, t - y, f - 0.4],
        ],
        0.018,
        5
      );
  }
  for (let y = 1; y < h - 0.9; y += 1.5)
    for (let a = x - w / 2 + 0.45; a < x + w / 2 - 0.7; a += 1.05)
      if (rnd() < 0.28)
        quad(
          "litFar",
          [
            [a, y, f + 0.02],
            [a + 0.5, y, f + 0.02],
            [a + 0.5, y + 0.6, f + 0.02],
            [a, y + 0.6, f + 0.02],
          ],
          [0, 0, 1]
        );
}
// signs: a lit box on an arm, facing along the alley
const sign = (k, s, xf, z, y, w = 0.62, h = 0.62) => {
  const a = s * (xf - 0.25),
    c = a - s * w,
    [x0, x1] = [Math.min(a, c), Math.max(a, c)];
  box("metal", x0 - 0.025, x1 + 0.025, y - 0.025, y + h + 0.025, z - 0.07, z + 0.07);
  for (const d of [1, -1])
    quad(
      "sign_" + k,
      [
        [x0, y, z + d * 0.075],
        [x1, y, z + d * 0.075],
        [x1, y + h, z + d * 0.075],
        [x0, y + h, z + d * 0.075],
      ],
      [0, 0, d],
      d > 0
        ? [
            [0, 1],
            [1, 1],
            [1, 0],
            [0, 0],
          ]
        : [
            [1, 1],
            [0, 1],
            [0, 0],
            [1, 0],
          ]
    );
  for (const q of [0.12, h - 0.12])
    box("metal", s * xf, a, y + q - 0.015, y + q + 0.015, z - 0.015, z + 0.015);
};
sign("cup", 1, 2.65, -9.75, 2.75);
sign("waves", -1, 2.65, -14.2, 2.8, 0.55, 0.85);
sign("leaf", 1, 2.7, -22, 2.8);
sign("moon", -1, 2.7, -21.2, 3.0, 0.6, 0.8);
sign("waves", 1, 2.8, -26.3, 3.1);
sign("cup", -1, 2.8, -28.6, 3.1);
// neon outlines on the walls
const ring = (n, f) => Array.from({ length: n + 1 }, (_, i) => f((i / n) * 2 * Math.PI)),
  rr = (s, xf, z, y, a, b, p = 5) =>
    ring(64, (t) => {
      const c = Math.cos(t),
        q = Math.sin(t);
      return [
        s * (xf - 0.1),
        y + b * Math.sign(q) * Math.abs(q) ** (2 / p),
        z + a * Math.sign(c) * Math.abs(c) ** (2 / p),
      ];
    });
tube("neonTeal", rr(-1, 2.65, -12.4, 3.35, 1.35, 0.13, 8), 0.014);
tube("neonCoral", rr(1, 2.8, -13.1, 3.25, 0.8, 0.1, 8), 0.014);
tube("neonAmber", rr(1, 2.7, -20.2, 3.35, 1.2, 0.12, 8), 0.014);
tube("neonCoral", rr(-1, 2.8, -18.8, 3.4, 0.42, 0.42, 2), 0.014);
tube("neonCoral", rr(-1, 2.8, -18.8, 3.4, 0.28, 0.28, 2), 0.012);
for (const [s, xf, z] of [
  [-1, 2.7, -1.45],
  [1, 2.75, -0.25],
  [1, 2.8, -11.95],
]) {
  box("metal", s * (xf - 0.16), s * xf, 2.66, 2.72, z - 0.62, z + 0.62);
  tube(
    "tube",
    [
      [s * (xf - 0.11), 2.635, z - 0.55],
      [s * (xf - 0.11), 2.635, z + 0.55],
    ],
    0.014
  );
}
// wires over the alley
const poles = [
  [-2.32, -6.9],
  [2.36, -16.2],
  [-2.32, -25.5],
  [2.36, -34],
];
for (let i = 0; i + 1 < poles.length; i++)
  for (let k = 0; k < 5; k++)
    tube(
      "cable",
      sag(
        [poles[i][0] + R(-0.4, 0.4), 5.75 - 0.28 * k, poles[i][1]],
        [poles[i + 1][0] + R(-0.4, 0.4), 5.75 - 0.28 * k, poles[i + 1][1]],
        R(0.25, 0.6)
      ),
      R(0.007, 0.012),
      6
    );
for (let k = 0; k < 6; k++)
  tube(
    "cable",
    sag(
      [poles[0][0] + R(-0.3, 0.3), 5.7 - 0.2 * k, poles[0][1]],
      [pick([-2.6, 2.7]), R(4.6, 6.3), R(1, 5)],
      R(0.2, 0.5)
    ),
    R(0.007, 0.011),
    6
  );
for (let k = 0; k < 16; k++) {
  const p = pick(poles),
    s = pick([-1, 1]);
  tube(
    "cable",
    sag([p[0], R(4.5, 5.6), p[1]], [s * 2.75, R(3.1, 5), p[1] + R(-6, 6)], R(0.12, 0.45)),
    R(0.005, 0.009),
    6
  );
}
for (const [s, xf, a, c, y] of [
  [-1, 2.7, -3.5, 1.4, 3.35],
  [-1, 2.85, -8.7, -3.7, 3.4],
  [1, 2.75, -4.1, 1.9, 3.35],
  [1, 2.8, -15.5, -10.3, 3.45],
  [-1, 2.8, -20.7, -14.7, 3.5],
])
  for (let k = 0; k < 3; k++) {
    const n = 5,
      pts = [];
    for (let i = 0; i < n; i++)
      pts.push(
        ...sag(
          [s * (xf - 0.03), y + 0.05 * k, a + ((c - a) * i) / n],
          [s * (xf - 0.03), y + 0.05 * k, a + ((c - a) * (i + 1)) / n],
          R(0.03, 0.12),
          8
        ).slice(i ? 1 : 0)
      );
    tube("cable", pts, 0.008, 6);
  }

for (const [name, g] of Object.entries(geo)) {
  if (!g.i.length) continue;
  const A = (t, a) => doc.createAccessor().setBuffer(buf).setType(t).setArray(a);
  scene.addChild(
    doc.createNode(name).setMesh(
      doc.createMesh(name).addPrimitive(
        doc
          .createPrimitive()
          .setMaterial(mats[name].m)
          .setAttribute("POSITION", A("VEC3", new Float32Array(g.p)))
          .setAttribute("NORMAL", A("VEC3", new Float32Array(g.n)))
          .setAttribute("TEXCOORD_0", A("VEC2", new Float32Array(g.u)))
          .setAttribute("COLOR_0", A("VEC3", new Float32Array(g.c)))
          .setIndices(A("SCALAR", new Uint32Array(g.i)))
      )
    )
  );
}

// ---- scanned props: each picked part is a prefab, standing on y = 0 with its middle at x = z = 0
const fabs = {};
async function prefab(key, id, want = () => true, thin = {}) {
  const src = await io.read(`${O}/${id}/model.gltf`);
  const map = mergeDocuments(doc, src);
  const parts = [];
  let lo = [9e9, 9e9, 9e9],
    hi = [-9e9, -9e9, -9e9];
  for (const n of src.getRoot().listNodes()) {
    if (!n.getMesh() || !want(n.getName())) continue;
    const mesh = map.get(n.getMesh()),
      M = n.getWorldMatrix();
    const r = Object.entries(thin).find(([k]) => n.getName().includes(k));
    for (const p of mesh.listPrimitives()) {
      if (r) {
        weldPrimitive(p);
        simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio: r[1], error: 0.02 });
      }
      const a = p.getAttribute("POSITION"),
        v = [0, 0, 0];
      for (let i = 0; i < a.getCount(); i++) {
        a.getElement(i, v);
        for (let k = 0; k < 3; k++) {
          const w = M[k] * v[0] + M[4 + k] * v[1] + M[8 + k] * v[2] + M[12 + k];
          lo[k] = Math.min(lo[k], w);
          hi[k] = Math.max(hi[k], w);
        }
      }
    }
    parts.push([mesh, M]);
  }
  for (const s of src.getRoot().listScenes()) map.get(s)?.dispose();
  fabs[key] = { parts, lo, hi };
}
function put(key, x, y, z, yaw = 0, sc = 1) {
  const { parts, lo, hi } = fabs[key],
    a = (yaw * Math.PI) / 360,
    root = doc
      .createNode(key)
      .setTranslation([x, y, z])
      .setRotation([0, Math.sin(a), 0, Math.cos(a)])
      .setScale([sc, sc, sc]);
  scene.addChild(root);
  const off = doc.createNode().setTranslation([-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2]);
  root.addChild(off);
  for (const [mesh, M] of parts) off.addChild(doc.createNode().setMesh(mesh).setMatrix(M));
}
const eq = (n) => (x) => x === n;
await prefab("ac", "exterior_aircon_unit", eq("exterior_aircon_unit"));
await prefab("acRust", "exterior_aircon_unit", eq("exterior_aircon_unit_rusted"));
await prefab("crateA", "plastic_crate_01", undefined, { crate: 0.5 });
await prefab("crateB", "plastic_crate_02");
await prefab("plantBig", "potted_plant_01", undefined, { pebbles: 0.05, leaves: 0.35 });
await prefab("plant", "potted_plant_02", undefined, { dirt: 0.05 });
await prefab("plantSmall", "potted_plant_04");
await prefab(
  "pole",
  "modular_electricity_poles",
  (n) => /^preset_01/.test(n) && !/fastener/.test(n)
);
await prefab("poleB", "modular_electricity_poles", (n) => /^preset_02/.test(n));
await prefab("meterA", "utility_box_01");
await prefab("meterB", "utility_box_02");
await prefab("streetLamp", "street_lamp_01", undefined, { lamp: 0.5 });
await prefab("carton", "cardboard_box_01", undefined, { box: 0.3 });
await prefab("bag", "trashbag");
await prefab("can", "metal_trash_can", (n) => /rust/.test(n) && !/lid/.test(n));
poles.forEach(([x, z], i) => put(i % 2 ? "poleB" : "pole", x, 0, z, i % 2 ? 90 : -90));
const G = 0.1; // the pavement's top
const wallAC = (s, xf, y, z, k = "ac") => put(k, s * (xf - 0.24), y, z, -s * 90);
wallAC(-1, 2.7, 3.3, 0.75, "acRust");
wallAC(1, 2.75, 3.1, -1.45);
wallAC(-1, 2.85, 3.25, -6.15);
wallAC(1, 2.65, 3.2, -7.05, "acRust");
wallAC(-1, 2.65, 3.15, -11.7, "acRust");
wallAC(1, 2.8, 3.3, -10.9);
wallAC(-1, 2.8, 3.2, -17.9);
wallAC(1, 2.7, 3.2, -19.4);
wallAC(-1, 2.7, 3.2, -25);
wallAC(1, 2.8, 3.3, -26.8, "acRust");
// standing on the pavement, near the camera first
wallAC(1, 2.73, G, -2.95, "acRust");
put("plantSmall", 2.45, G + 0.93, -3.15, 40, 1.5);
put("plantSmall", 2.5, G + 0.93, -2.75, 160, 1.3);
put("plant", 2.42, G, -3.85, 30, 0.9);
put("plant", 2.45, G, -4.6, 200, 0.75);
put("meterB", 2.7, 0.95, 1.75, -90, 0.7);
put("crateB", -2.45, G, -3.85, 92);
put("crateB", -2.46, G + 0.25, -3.86, 86);
put("crateB", -2.44, G + 0.5, -3.83, 95);
put("crateA", -2.42, G, -0.05, 4, 1.15);
put("crateA", -2.42, G + 0.3, -0.05, -6, 1.15);
put("carton", -2.44, G, -0.6, 24);
put("plantBig", -2.48, G, -5.6, 70, 0.85);
put("plant", -2.45, G, -6.05, 10, 0.7);
put("meterA", -2.78, 1.25, -3.3, 90, 0.55);
wallAC(-1, 2.83, G, -7.5);
put("plantSmall", -2.6, G + 0.93, -7.6, 0, 1.6);
put("bag", -2.4, G, -8.9, 20);
put("bag", -2.45, G, -9.35, 130, 0.85);
put("can", 2.45, G, -10.6, 0, 0.9);
put("bag", 2.4, G, -11.15, 60);
put("plant", 2.4, G, -5.95, 0, 0.8);
put("plant", 2.42, G, -10.05, 90, 0.8);
put("plantBig", 2.45, G, -14.1, 10, 0.8);
put("crateB", 2.45, G, -15.3, 85);
put("crateB", 2.45, G + 0.25, -15.3, 94);
put("plant", -2.42, G, -10.75, 0, 0.8);
put("plantBig", -2.45, G, -15.6, 0, 0.85);
put("carton", -2.42, G, -16.4, 60, 1.2);
put("crateA", -2.45, G, -17.3, 0, 1.2);
wallAC(1, 2.68, G, -18.8);
put("plant", 2.42, G, -19.6, 0, 0.9);
put("can", -2.45, G, -21.3, 40);
put("plantBig", 2.45, G, -23.3, 0, 0.9);
put("streetLamp", -2.33, 0.1, -13.95 + -5.5, 0, 1.1);
for (const [x, y, z] of inside)
  put(y > 0.9 ? "plantSmall" : "plant", x, y, z, R(0, 360), y > 0.9 ? 1.4 : 0.7);
await doc.transform(dedup(), prune(), unpartition());
await io.write(OUT, doc);
let t = 0;
for (const n of doc.getRoot().listNodes())
  if (n.getMesh()) for (const p of n.getMesh().listPrimitives()) t += p.getIndices().getCount() / 3;
console.log(
  "triangles",
  Math.round(t),
  "MB",
  (readFileSync(OUT).length / 1e6).toFixed(1),
  "shops",
  JSON.stringify(lights)
);
