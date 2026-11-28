// The seven shapes: four continuous chaotic flows and three iterated function systems.

export type Params = Record<string, number>;

export interface ParamSpec {
  value: number;
  min: number; // drift never pushes the value outside [min, max]
  max: number;
  label: string;
}

export interface FlowSystem {
  kind: "flow";
  id: string;
  name: string;
  params: Record<string, ParamSpec>;
  /** integration step and steps per animation frame */
  dt: number;
  substeps: number;
  init: [number, number, number];
  /** per-axis display stretch for shapes much flatter on one axis */
  stretch?: [number, number, number];
  /** derivative; writes dx, dy, dz into out[0..2] */
  deriv(x: number, y: number, z: number, p: Params, out: Float64Array): void;
  equations: string[];
}

export interface AffineMap {
  m: number[]; // 3x3 row-major
  t: number[]; // translation
  w: number; // selection probability (unnormalised)
}

export interface IfsSystem {
  kind: "ifs";
  id: string;
  name: string;
  maps: AffineMap[];
  equations: string[];
}

export type Shape = FlowSystem | IfsSystem;

// ---------- flows ----------

export const lorenz: FlowSystem = {
  kind: "flow",
  id: "lorenz",
  name: "Lorenz",
  params: {
    sigma: { value: 10, min: 8, max: 12, label: "σ" },
    rho: { value: 28, min: 22, max: 36, label: "ρ" },
    beta: { value: 8 / 3, min: 2.2, max: 3.2, label: "β" },
  },
  dt: 0.004,
  substeps: 3,
  init: [0.1, 0, 20],
  deriv(x, y, z, p, o) {
    o[0] = p.sigma! * (y - x);
    o[1] = x * (p.rho! - z) - y;
    o[2] = x * y - p.beta! * z;
  },
  equations: ["ẋ = σ(y − x)", "ẏ = x(ρ − z) − y", "ż = xy − βz"],
};

export const rossler: FlowSystem = {
  kind: "flow",
  id: "rossler",
  name: "Rössler",
  params: {
    a: { value: 0.2, min: 0.15, max: 0.25, label: "a" },
    b: { value: 0.2, min: 0.15, max: 0.3, label: "b" },
    c: { value: 5.7, min: 4.8, max: 6.6, label: "c" },
  },
  dt: 0.012,
  substeps: 3,
  init: [1, 1, 0],
  deriv(x, y, z, p, o) {
    o[0] = -y - z;
    o[1] = x + p.a! * y;
    o[2] = p.b! + z * (x - p.c!);
  },
  equations: ["ẋ = −y − z", "ẏ = x + ay", "ż = b + z(x − c)"],
};

export const halvorsen: FlowSystem = {
  kind: "flow",
  id: "halvorsen",
  name: "Halvorsen",
  params: {
    a: { value: 1.89, min: 1.45, max: 2.1, label: "a" },
  },
  dt: 0.003,
  substeps: 3,
  init: [-1.48, -1.51, 2.04],
  deriv(x, y, z, p, o) {
    const a = p.a!;
    o[0] = -a * x - 4 * y - 4 * z - y * y;
    o[1] = -a * y - 4 * z - 4 * x - z * z;
    o[2] = -a * z - 4 * x - 4 * y - x * x;
  },
  equations: ["ẋ = −ax − 4y − 4z − y²", "ẏ = −ay − 4z − 4x − z²", "ż = −az − 4x − 4y − x²"],
};

/**
 * Chua's circuit with a sine nonlinearity (Tang, Zhong, Chen & Man, 2001):
 * the sine term creates one scroll per hump, so N scrolls come from the
 * width c and the phase d of the sine region.
 */
export const chua: FlowSystem = {
  kind: "flow",
  id: "chua",
  name: "Chua multi-scroll",
  params: {
    alpha: { value: 10.814, min: 10.5, max: 11.1, label: "α" },
    beta: { value: 14, min: 13.6, max: 14.4, label: "β" },
    a: { value: 1.3, min: 1.3, max: 1.3, label: "a" },
    b: { value: 0.11, min: 0.105, max: 0.115, label: "b" },
    c: { value: 1.5, min: 0, max: 10, label: "c" },
    d: { value: Math.PI, min: 0, max: Math.PI, label: "d" },
  },
  dt: 0.008,
  substeps: 3,
  init: [0.1, 0.1, 0.1],
  stretch: [1, 5, 1.6],
  deriv(x, y, z, p, o) {
    o[0] = p.alpha! * (y - chuaF(x, p));
    o[1] = x - y + z;
    o[2] = -p.beta! * y;
  },
  equations: [
    "ẋ = α(y − f(x))",
    "ẏ = x − y + z",
    "ż = −βy",
    "f(x) = −b·sin(πx/2a + d) for |x| < 2ac",
  ],
};

export function chuaF(x: number, p: Params): number {
  const a = p.a!, b = p.b!, c = p.c!, d = p.d!;
  const edge = 2 * a * c;
  const slope = (b * Math.PI) / (2 * a);
  if (x >= edge) return slope * (x - edge);
  if (x <= -edge) return slope * (x + edge);
  return -b * Math.sin((Math.PI * x) / (2 * a) + d);
}

/** c and d that give N scrolls (2..5); counted by eye from x–y projections during the build */
export const CHUA_SCROLLS: Record<number, { c: number; d: number }> = {
  2: { c: 1.5, d: 0 },
  3: { c: 1.5, d: Math.PI },
  4: { c: 2.5, d: 0 },
  5: { c: 3.5, d: Math.PI },
};

// ---------- iterated function systems ----------

const s = 0.5;
const tetra = [
  [0, 1, 0],
  [0.943, -0.333, 0],
  [-0.471, -0.333, 0.816],
  [-0.471, -0.333, -0.816],
];

export const sierpinski: IfsSystem = {
  kind: "ifs",
  id: "sierpinski",
  name: "Sierpinski",
  maps: tetra.map((v) => ({
    m: [s, 0, 0, 0, s, 0, 0, 0, s],
    t: [v[0]! * (1 - s), v[1]! * (1 - s), v[2]! * (1 - s)],
    w: 1,
  })),
  equations: ["pₙ₊₁ = ½(pₙ + vₖ)", "k picked at random from 4 corners", "the chaos game"],
};

// Barnsley fern, lifted into 3D with a slight curl in z
export const fern: IfsSystem = {
  kind: "ifs",
  id: "fern",
  name: "Barnsley fern",
  maps: [
    { m: [0, 0, 0, 0, 0.16, 0, 0, 0, 0.1], t: [0, 0, 0], w: 0.01 },
    { m: [0.85, 0.04, 0, -0.04, 0.85, 0, 0, 0.03, 0.85], t: [0, 1.6, 0], w: 0.85 },
    { m: [0.2, -0.26, 0, 0.23, 0.22, 0, 0, 0, 0.2], t: [0, 1.6, 0.05], w: 0.07 },
    { m: [-0.15, 0.28, 0, 0.26, 0.24, 0, 0, 0, 0.2], t: [0, 0.44, -0.05], w: 0.07 },
  ],
  equations: ["pₙ₊₁ = Aₖ pₙ + bₖ", "4 maps, weights .01 / .85 / .07 / .07", "Barnsley, 1988"],
};

// Heighway dragon: two rotate-and-scale maps, given depth by a small z shift per map
export const dragon: IfsSystem = {
  kind: "ifs",
  id: "dragon",
  name: "Dragon curve",
  maps: [
    { m: [0.5, -0.5, 0, 0.5, 0.5, 0, 0, 0, 0.6], t: [0, 0, 0.12], w: 1 },
    { m: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0, 0.6], t: [1, 0, -0.12], w: 1 },
  ],
  equations: ["f₁(z) = (1+i)z / 2", "f₂(z) = 1 − (1−i)z / 2", "Heighway dragon"],
};

export const SHAPES: Shape[] = [lorenz, rossler, halvorsen, chua, sierpinski, fern, dragon];

export function defaultParams(f: FlowSystem): Params {
  const p: Params = {};
  for (const [k, v] of Object.entries(f.params)) p[k] = v.value;
  return p;
}

// ---------- numerics ----------

const k1 = new Float64Array(3), k2 = new Float64Array(3), k3 = new Float64Array(3), k4 = new Float64Array(3);

/** one RK4 step of state[i..i+2] in place */
export function rk4(f: FlowSystem, p: Params, st: Float32Array | Float64Array, i: number, h: number): void {
  const x = st[i]!, y = st[i + 1]!, z = st[i + 2]!;
  f.deriv(x, y, z, p, k1);
  f.deriv(x + 0.5 * h * k1[0]!, y + 0.5 * h * k1[1]!, z + 0.5 * h * k1[2]!, p, k2);
  f.deriv(x + 0.5 * h * k2[0]!, y + 0.5 * h * k2[1]!, z + 0.5 * h * k2[2]!, p, k3);
  f.deriv(x + h * k3[0]!, y + h * k3[1]!, z + h * k3[2]!, p, k4);
  st[i] = x + (h / 6) * (k1[0]! + 2 * k2[0]! + 2 * k3[0]! + k4[0]!);
  st[i + 1] = y + (h / 6) * (k1[1]! + 2 * k2[1]! + 2 * k3[1]! + k4[1]!);
  st[i + 2] = z + (h / 6) * (k1[2]! + 2 * k2[2]! + 2 * k3[2]! + k4[2]!);
}

/** apply one IFS map to p[i..i+2] in place */
export function applyMap(mp: AffineMap, st: Float32Array | Float64Array, i: number): void {
  const x = st[i]!, y = st[i + 1]!, z = st[i + 2]!, m = mp.m;
  st[i] = m[0]! * x + m[1]! * y + m[2]! * z + mp.t[0]!;
  st[i + 1] = m[3]! * x + m[4]! * y + m[5]! * z + mp.t[1]!;
  st[i + 2] = m[6]! * x + m[7]! * y + m[8]! * z + mp.t[2]!;
}

export function pickMap(maps: AffineMap[], u: number): AffineMap {
  let total = 0;
  for (const m of maps) total += m.w;
  let acc = 0;
  for (const m of maps) {
    acc += m.w / total;
    if (u < acc) return m;
  }
  return maps[maps.length - 1]!;
}

/** deterministic PRNG */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Sample n points of a shape in its own coordinates, in path order for flows
 * (one long trajectory, so neighbouring particles are neighbours on the path).
 */
export function samplePath(shape: Shape, p: Params, n: number, rand: () => number): Float32Array {
  const out = new Float32Array(n * 3);
  if (shape.kind === "flow") {
    const st = new Float64Array([
      shape.init[0] + (rand() - 0.5) * 0.2,
      shape.init[1] + (rand() - 0.5) * 0.2,
      shape.init[2] + (rand() - 0.5) * 0.2,
    ]);
    for (let i = 0; i < 4000; i++) rk4(shape, p, st, 0, shape.dt); // settle onto the attractor
    const stride = Math.max(1, Math.round(60000 / n)); // ~60k steps covers the whole attractor
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < stride; k++) rk4(shape, p, st, 0, shape.dt);
      out[i * 3] = st[0]!;
      out[i * 3 + 1] = st[1]!;
      out[i * 3 + 2] = st[2]!;
    }
  } else {
    const st = new Float64Array([0, 0, 0]);
    for (let i = 0; i < 50; i++) applyMap(pickMap(shape.maps, rand()), st, 0);
    for (let i = 0; i < n; i++) {
      applyMap(pickMap(shape.maps, rand()), st, 0);
      out[i * 3] = st[0]!;
      out[i * 3 + 1] = st[1]!;
      out[i * 3 + 2] = st[2]!;
    }
  }
  return out;
}

/** centre and scale that fit a point set into a sphere of radius R */
export function fitTransform(pts: Float32Array, R: number): { cx: number; cy: number; cz: number; scale: number } {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i]!, y = pts[i + 1]!, z = pts[i + 2]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const half = Math.max(maxX - minX, maxY - minY, maxZ - minZ) / 2 || 1;
  return { cx, cy, cz, scale: R / half };
}
