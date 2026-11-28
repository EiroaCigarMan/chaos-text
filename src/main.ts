import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { AfterimagePass } from "three/addons/postprocessing/AfterimagePass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import {
  SHAPES, CHUA_SCROLLS, applyMap, defaultParams, fitTransform, hashString, mulberry32, pickMap, rk4, samplePath,
  type AffineMap, type Params, type Shape,
} from "./systems";
import { MAX_CHARS, textPoints } from "./text";

// ---------- device sizing ----------
const coarse = matchMedia("(pointer: coarse)").matches || Math.min(innerWidth, innerHeight) < 600;
const N = coarse ? 8000 : 30000;
const TWIN_MAX = coarse ? 1200 : 4000;
const TOUR_MS = 60_000;
const FIRST_TOUR_MS = 6_000; // time on the text before the tour's first shape
const STAGGER = 1.6; // seconds for the peel to sweep across all particles
const RAMP = 1.1;
const TWIN_LIFE = 25;
const CAM_DIST = 5;
const FOV = 50;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- renderer ----------
const canvas = $<HTMLCanvasElement>("scene");
let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
} catch {
  $("nogl").hidden = false;
  $("ui").hidden = true;
  throw new Error("WebGL unavailable");
}
const pixelRatio = Math.min(devicePixelRatio, coarse ? 2 : 1.75);
renderer.setPixelRatio(pixelRatio);
renderer.setClearColor(0x000000, 1);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 100);
camera.position.set(0, 0, CAM_DIST);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 2.2;
controls.maxDistance = 12;
controls.autoRotateSpeed = 0.55;
let userDragging = false;
controls.addEventListener("start", () => (userDragging = true));
controls.addEventListener("end", () => (userDragging = false));

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const afterimage = new AfterimagePass(0.82);
composer.addPass(afterimage);
composer.addPass(new OutputPass());

// ---------- palettes ----------
// Six single colours, or Rainbow, which steps through them every 7 s.
// Speed is shown as shades of the current colour: slow is deep, fast is near white.
const COLOURS = [
  { name: "Red", hex: "#ff2a2a" },
  { name: "Orange", hex: "#ff7a00" },
  { name: "Yellow", hex: "#ffd400" },
  { name: "Green", hex: "#22e05a" },
  { name: "Blue", hex: "#2f6bff" },
  { name: "Purple", hex: "#9b3dff" },
];
const PALETTES: { name: string; hex?: string }[] = [...COLOURS, { name: "Rainbow" }];
const RAINBOW_STEP_MS = 7000;
const WAVE_MS = 1500; // the last 1.5 s of each step: the next colour speckles in, particle by particle
const storedPal = PALETTES.findIndex((p) => p.name === localStorage.getItem("chaos-text:colour"));
let paletteIdx = storedPal >= 0 ? storedPal : PALETTES.length - 1;

// ---------- particle material ----------
const vert = /* glsl */ `
  attribute float aSpeed;
  attribute float aRand;
  varying float vOrder;
  uniform float uSize;
  uniform float uScale;
  varying float vSpeed;
  void main() {
    vSpeed = aSpeed;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = max(1.5, uSize * uScale / -mv.z);
    vOrder = aRand;
  }`;
const frag = /* glsl */ `
  uniform vec3 uFrom; uniform vec3 uTo; uniform float uWave;
  uniform float uAlpha;
  varying float vSpeed;
  varying float vOrder;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    // speckle: each particle switches at its own random moment, so the colours mix like dye
    float w = clamp((uWave * 1.15 - vOrder) / 0.15, 0.0, 1.0);
    vec3 base = mix(uFrom, uTo, w * w * (3.0 - 2.0 * w));
    vec3 col = mix(base * 0.28, base, smoothstep(0.0, 0.45, vSpeed));
    col = mix(col, mix(base, vec3(1.0), 0.7), smoothstep(0.45, 1.0, vSpeed));
    gl_FragColor = vec4(col * a * uAlpha, a * uAlpha);
  }`;

function makeMaterial(size: number, alpha: number) {
  return new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uSize: { value: size },
      uScale: { value: 1 },
      uAlpha: { value: alpha },
      uFrom: { value: new THREE.Color() },
      uTo: { value: new THREE.Color() },
      uWave: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

// main cloud
const disp = new Float32Array(N * 3);
const vel = new Float32Array(N * 3);
const speed = new Float32Array(N);
const state = new Float64Array(N * 3); // position in the shape's own coordinates
const home = new Float32Array(N * 3); // a clean sample, used to rescue any particle that escapes
const textTarget = new Float32Array(N * 3);
const release = new Float32Array(N);
// Path order k lives at particle perm[k]. Shuffling keeps the peel in reading
// order while any tail of the arrays (dropped when a device is slow) is a random subset.
const perm = new Int32Array(N).map((_, i) => i);
for (let i = N - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = perm[i]!; perm[i] = perm[j]!; perm[j] = t; }
const geo = new THREE.BufferGeometry();
geo.setAttribute("position", new THREE.BufferAttribute(disp, 3).setUsage(THREE.DynamicDrawUsage));
geo.setAttribute("aSpeed", new THREE.BufferAttribute(speed, 1).setUsage(THREE.DynamicDrawUsage));
const mat = makeMaterial(coarse ? 0.05 : 0.032, coarse ? 0.9 : 0.7);
const points = new THREE.Points(geo, mat);
points.frustumCulled = false;
scene.add(points);

// twin cloud: copies of touched particles nudged by 1e-4, left to drift apart
const twinState = new Float64Array(TWIN_MAX * 3);
const twinDisp = new Float32Array(TWIN_MAX * 3);
const twinVel = new Float32Array(TWIN_MAX * 3);
const twinSpeed = new Float32Array(TWIN_MAX).fill(1);
const twinSrc = new Int32Array(TWIN_MAX);
let twinCount = 0;
let twinBorn = -1e9;
const twinGeo = new THREE.BufferGeometry();
twinGeo.setAttribute("position", new THREE.BufferAttribute(twinDisp, 3).setUsage(THREE.DynamicDrawUsage));
twinGeo.setAttribute("aSpeed", new THREE.BufferAttribute(twinSpeed, 1));
const twinMat = makeMaterial(coarse ? 0.06 : 0.04, 0);
// twins stay pale white whatever the palette, so they stand out
(twinMat.uniforms.uFrom!.value as THREE.Color).set("#ffffff");
(twinMat.uniforms.uTo!.value as THREE.Color).set("#ffffff");
const twinPoints = new THREE.Points(twinGeo, twinMat);
twinPoints.frustumCulled = false;
scene.add(twinPoints);


// a random switch moment per particle for the speckle blend
geo.setAttribute("aRand", new THREE.BufferAttribute(Float32Array.from({ length: N }, () => Math.random()), 1));
twinGeo.setAttribute("aRand", new THREE.BufferAttribute(new Float32Array(TWIN_MAX), 1));

const palCols = COLOURS.map((c) => new THREE.Color(c.hex));
let rainbowEpoch = performance.now();
let pickAt = -1e9;
const pickFrom = new THREE.Color();
const uFrom = mat.uniforms.uFrom!.value as THREE.Color;
const uTo = mat.uniforms.uTo!.value as THREE.Color;
const uWave = mat.uniforms.uWave!;

/** Sets the colour uniforms for this moment. */
function colourFrame(ms: number) {
  const p = PALETTES[paletteIdx]!;
  if (p.hex) { uFrom.set(p.hex); uTo.set(p.hex); uWave.value = 0; }
  else {
    const t = ms - rainbowEpoch;
    const k = Math.floor(t / RAINBOW_STEP_MS);
    uFrom.copy(palCols[k % 6]!);
    uTo.copy(palCols[(k + 1) % 6]!);
    uWave.value = Math.max(0, (t - k * RAINBOW_STEP_MS - (RAINBOW_STEP_MS - WAVE_MS)) / WAVE_MS);
  }
  // right after a pick, the chosen colour sweeps in over the old one
  const pt = (ms - pickAt) / WAVE_MS;
  if (pt < 1) { uTo.copy(uFrom); uFrom.copy(pickFrom); uWave.value = pt; }
}

const palPop = $("palPop");
function renderPalette() {
  const p = PALETTES[paletteIdx]!;
  $("palDot").style.background = p.hex ?? "";
  $("palDot").classList.toggle("rainbow", !p.hex);
  $("palBtn").title = `Colour: ${p.name}`;
  palPop.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(i === paletteIdx)));
}
function pickPalette(i: number) {
  const ms = performance.now();
  // start the sweep from whatever colour most of the shape shows now
  pickFrom.copy(uWave.value > 0.5 ? uTo : uFrom);
  paletteIdx = i;
  pickAt = ms;
  rainbowEpoch = ms; // Rainbow always starts at red
  localStorage.setItem("chaos-text:colour", PALETTES[i]!.name);
  renderPalette();
}
PALETTES.forEach((p, i) => {
  const b = document.createElement("button");
  b.className = "swatch" + (p.hex ? "" : " rainbow");
  if (p.hex) b.style.background = p.hex;
  b.title = p.name;
  b.setAttribute("aria-label", p.name);
  b.addEventListener("click", () => { pickPalette(i); palPop.hidden = true; $("palBtn").setAttribute("aria-expanded", "false"); });
  palPop.append(b);
});
renderPalette();
colourFrame(performance.now());

// ---------- app state ----------
type Mode = { kind: "text" } | { kind: "shape"; shape: Shape };
let mode: Mode = { kind: "text" };
let params: Params = {};
let baseParams: Params = {};
let maps: AffineMap[] = [];
let baseMaps: AffineMap[] = [];
let fit = { cx: 0, cy: 0, cz: 0, scale: 1 };
let stretch: [number, number, number] = [1, 1, 1];
let fitHalf = 1; // half-extent of the shape, so resize can refit
let rand = mulberry32(1);
let chaosTaps = 0;
let active = N; // particles simulated and drawn (lowered if the device struggles)
let now = 0; // seconds
let tourOn = true;
let tourIdx = -1;
/** wall-clock ms; tour and reform timing must not slow down with the frame rate */
const clockMs = () => performance.now();
let tourNextAt = clockMs() + FIRST_TOUR_MS;
let scrollCount = 3;
// every REFORM_MS the particles return to the text and hold it for HOLD_MS
const REFORM_MS = 5 * 60_000;
const HOLD_MS = 20_000;
let nextReformAt = clockMs() + REFORM_MS;
let holdUntil = 0; // > 0 while an automatic reform is holding the text
let resumeShape: Shape | null = null;
let shownText = "";

const textInput = $<HTMLInputElement>("text");
const params0 = new URLSearchParams(location.search).get("t");
if (params0) textInput.value = params0.slice(0, MAX_CHARS);

/** typed text wins; an empty box shows a snapshot of the browser's date and time */
function currentText(): string {
  const typed = textInput.value.trim();
  if (typed) return typed;
  const d = new Date();
  const day = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  // non-breaking spaces inside "Nov 28," and "11:53 AM" keep each group on one line
  const glue = (t: string) => t.replace(/(\S) (?=\S)/g, (m, c: string) => (/[,]/.test(c) ? m : `${c}\u00a0`));
  return `${glue(day)} ${time.replace(/\s/g, "\u00a0")}`.slice(0, MAX_CHARS);
}

function viewBox() {
  const halfH = CAM_DIST * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  const halfW = halfH * camera.aspect;
  return { halfW, halfH };
}
function shapeRadius() {
  const { halfW, halfH } = viewBox();
  return Math.min(1.75, Math.min(halfW, halfH * 0.72) * 0.82);
}

function buildText() {
  const { halfW, halfH } = viewBox();
  shownText = currentText();
  const pts = textPoints(shownText, N, halfW * 2 * 0.86, halfH * 2 * 0.5, mulberry32(hashString(shownText)));
  for (let k = 0; k < N; k++) {
    const i = perm[k]! * 3;
    textTarget[i] = pts[k * 3]!; textTarget[i + 1] = pts[k * 3 + 1]!; textTarget[i + 2] = pts[k * 3 + 2]!;
  }
}

function startTransition() {
  for (let k = 0; k < N; k++) release[perm[k]!] = now + (k / N) * STAGGER;
}

function showText() {
  mode = { kind: "text" };
  buildText();
  startTransition();
  controls.autoRotate = false;
  updateShapeButtons();
  updatePanel(true);
}

function setShape(shape: Shape) {
  mode = { kind: "shape", shape };
  rand = mulberry32(hashString(shownText) ^ (SHAPES.indexOf(shape) * 7919));
  if (shape.kind === "flow") {
    params = defaultParams(shape);
    if (shape.id === "chua") Object.assign(params, CHUA_SCROLLS[scrollCount]);
    baseParams = { ...params };
  } else {
    maps = shape.maps.map((m) => ({ m: [...m.m], t: [...m.t], w: m.w }));
    baseMaps = shape.maps;
  }
  const pts = samplePath(shape, params, N, rand);
  home.set(pts);
  for (let k = 0; k < N; k++) {
    const i = perm[k]! * 3;
    state[i] = pts[k * 3]!; state[i + 1] = pts[k * 3 + 1]!; state[i + 2] = pts[k * 3 + 2]!;
  }
  stretch = shape.kind === "flow" && shape.stretch ? shape.stretch : [1, 1, 1];
  const stretched = pts.map((v, i) => v * stretch[i % 3]!);
  fit = fitTransform(stretched, 1);
  fit.cx /= stretch[0]; fit.cy /= stretch[1]; fit.cz /= stretch[2];
  fitHalf = 1 / fit.scale;
  fit.scale = shapeRadius() / fitHalf;
  startTransition();
  controls.autoRotate = true;
  twinCount = 0;
  updateShapeButtons();
  updatePanel(true);
}

// ---------- chaos ----------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const tmp = new THREE.Vector3();

function injectChaos(clientX: number, clientY: number) {
  chaosTaps++;
  ripple(clientX, clientY);
  const rect = canvas.getBoundingClientRect();
  ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const R = 0.75;
  const touched: number[] = [];
  const kick = mode.kind === "text" ? 0.11 : 0.07;
  for (let i = 0; i < active; i++) {
    const px = disp[i * 3]!, py = disp[i * 3 + 1]!, pz = disp[i * 3 + 2]!;
    const t = (px - o.x) * d.x + (py - o.y) * d.y + (pz - o.z) * d.z;
    const qx = px - (o.x + d.x * t), qy = py - (o.y + d.y * t), qz = pz - (o.z + d.z * t);
    const dist = Math.hypot(qx, qy, qz);
    if (dist > R) continue;
    touched.push(i);
    const f = (1 - dist / R) ** 2 * kick;
    const inv = 1 / (dist || 1e-6);
    const kx = qx * inv + (Math.random() - 0.5) * 0.6;
    const ky = qy * inv + (Math.random() - 0.5) * 0.6;
    const kz = qz * inv + (Math.random() - 0.5) * 0.6;
    vel[i * 3] += kx * f;
    vel[i * 3 + 1] += ky * f;
    vel[i * 3 + 2] += kz * f;
    if (mode.kind === "shape") {
      // push the true state too, so the flow itself has to recover
      const s = (f * 2.5) / fit.scale;
      state[i * 3] += (kx * s) / stretch[0];
      state[i * 3 + 1] += (ky * s) / stretch[1];
      state[i * 3 + 2] += (kz * s) / stretch[2];
    }
  }
  driftParams();
  spawnTwin(touched);
  updatePanel(true);
}

function driftParams() {
  if (mode.kind !== "shape") return;
  const shape = mode.shape;
  if (shape.kind === "flow") {
    for (const [k, spec] of Object.entries(shape.params)) {
      if (spec.min === spec.max || (shape.id === "chua" && (k === "c" || k === "d"))) continue;
      const v = params[k]! + (Math.random() - 0.5) * 0.12 * (spec.max - spec.min);
      params[k] = Math.min(spec.max, Math.max(spec.min, v));
    }
  } else {
    maps.forEach((mp, j) => {
      const b = baseMaps[j]!;
      for (let e = 0; e < 9; e++) {
        if (b.m[e] === 0 && (e === 2 || e === 5 || e === 6)) continue; // keep the shape mostly planar where it was
        mp.m[e] = clamp(mp.m[e]! + (Math.random() - 0.5) * 0.03, b.m[e]! - 0.08, b.m[e]! + 0.08);
      }
      for (let e = 0; e < 3; e++) mp.t[e] = clamp(mp.t[e]! + (Math.random() - 0.5) * 0.04, b.t[e]! - 0.12, b.t[e]! + 0.12);
    });
  }
}

function spawnTwin(touched: number[]) {
  if (!touched.length) return;
  // spread the twins across the touched set
  const n = Math.min(TWIN_MAX, touched.length);
  const step = touched.length / n;
  for (let k = 0; k < n; k++) {
    const i = touched[Math.floor(k * step)]!;
    twinSrc[k] = i;
    for (let a = 0; a < 3; a++) {
      twinState[k * 3 + a] = state[i * 3 + a]! + (Math.random() - 0.5) * 2e-4;
      twinDisp[k * 3 + a] = disp[i * 3 + a]!;
      twinVel[k * 3 + a] = (Math.random() - 0.5) * 0.004;
    }
  }
  twinCount = n;
  twinBorn = now;
  twinGeo.setDrawRange(0, n);
}

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

function ripple(x: number, y: number) {
  const el = document.createElement("div");
  el.className = "ripple";
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 800);
}

// tap = chaos, drag = rotate
const downs = new Map<number, { x: number; y: number; t: number }>();
canvas.addEventListener("pointerdown", (e) => downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() }));
canvas.addEventListener("pointerup", (e) => {
  const d = downs.get(e.pointerId);
  downs.delete(e.pointerId);
  if (!d) return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 10 && performance.now() - d.t < 450) {
    injectChaos(e.clientX, e.clientY);
    hideHint();
  }
});
canvas.addEventListener("pointercancel", (e) => downs.delete(e.pointerId));

// ---------- simulation ----------
let speedEma = 0.01;

function step(dt: number) {
  // a frame with no elapsed time would divide by zero below and poison speedEma with NaN for good
  if (!(dt > 0)) return;
  now += dt;
  const frameScale = Math.min(2.5, dt * 60); // keeps motion speed steady at 30 or 120 fps
  const shape = mode.kind === "shape" ? mode.shape : null;

  if (shape?.kind === "flow") {
    const h = shape.dt * frameScale;
    for (let s = 0; s < shape.substeps; s++) for (let i = 0; i < active; i++) rk4(shape, params, state, i * 3, h);
    for (let i = 0; i < active; i++) {
      const x = state[i * 3]!;
      if (!Number.isFinite(x) || Math.abs(x) > 1e4 || !Number.isFinite(state[i * 3 + 2]!)) {
        const j = Math.floor(Math.random() * N) * 3;
        state[i * 3] = home[j]!; state[i * 3 + 1] = home[j + 1]!; state[i * 3 + 2] = home[j + 2]!;
      }
    }
  } else if (shape?.kind === "ifs") {
    const hops = Math.ceil(active * 0.02 * frameScale);
    for (let k = 0; k < hops; k++) {
      const i = Math.floor(Math.random() * active);
      applyMap(pickMap(maps, Math.random()), state, i * 3);
    }
  }

  const { cx, cy, cz } = fit;
  const sx = fit.scale * stretch[0], sy = fit.scale * stretch[1], sz = fit.scale * stretch[2];
  let sum = 0;
  const shimmer = mode.kind === "text" ? 0.0025 : 0;
  for (let i = 0; i < active; i++) {
    const i3 = i * 3;
    let tx: number, ty: number, tz: number;
    if (shape) {
      tx = (state[i3]! - cx) * sx;
      ty = (state[i3 + 1]! - cy) * sy;
      tz = (state[i3 + 2]! - cz) * sz;
    } else {
      tx = textTarget[i3]! + Math.sin(now * 1.3 + i) * shimmer;
      ty = textTarget[i3 + 1]! + Math.cos(now * 1.7 + i * 0.7) * shimmer;
      tz = textTarget[i3 + 2]!;
    }
    const r = (now - release[i]!) / RAMP;
    const follow = r <= 0 ? 0 : 0.012 + Math.min(1, r) ** 2 * (shape ? 0.4 : 0.16);
    const ox = disp[i3]!, oy = disp[i3 + 1]!, oz = disp[i3 + 2]!;
    const nx = ox + (tx - ox) * follow * frameScale + vel[i3]! * frameScale;
    const ny = oy + (ty - oy) * follow * frameScale + vel[i3 + 1]! * frameScale;
    const nz = oz + (tz - oz) * follow * frameScale + vel[i3 + 2]! * frameScale;
    disp[i3] = nx; disp[i3 + 1] = ny; disp[i3 + 2] = nz;
    const damp = Math.pow(0.9, frameScale);
    vel[i3] *= damp; vel[i3 + 1] *= damp; vel[i3 + 2] *= damp;
    const sp = Math.hypot(nx - ox, ny - oy, nz - oz) / frameScale;
    speed[i] = sp;
    sum += sp;
  }
  speedEma += (sum / active - speedEma) * 0.05;
  const norm = 1 / Math.max(speedEma * 2.6, 0.004);
  for (let i = 0; i < active; i++) speed[i] = Math.min(1, speed[i]! * norm);
  geo.attributes.position!.needsUpdate = true;
  geo.attributes.aSpeed!.needsUpdate = true;

  stepTwin(dt, frameScale, shape);
}

function stepTwin(dt: number, frameScale: number, shape: Shape | null) {
  const age = now - twinBorn;
  const alpha = twinCount && age < TWIN_LIFE ? 0.9 * (1 - age / TWIN_LIFE) : 0;
  twinMat.uniforms.uAlpha!.value = alpha;
  if (!alpha) return;
  const { cx, cy, cz } = fit;
  const sx = fit.scale * stretch[0], sy = fit.scale * stretch[1], sz = fit.scale * stretch[2];
  if (shape?.kind === "flow") {
    const h = shape.dt * frameScale;
    for (let s = 0; s < shape.substeps; s++) for (let k = 0; k < twinCount; k++) rk4(shape, params, twinState, k * 3, h);
  } else if (shape?.kind === "ifs") {
    const hops = Math.ceil(twinCount * 0.02 * frameScale);
    for (let k = 0; k < hops; k++) applyMap(pickMap(maps, Math.random()), twinState, Math.floor(Math.random() * twinCount) * 3);
  }
  for (let k = 0; k < twinCount; k++) {
    const k3 = k * 3;
    if (shape) {
      const f = 0.45 * frameScale;
      twinDisp[k3] += ((twinState[k3]! - cx) * sx - twinDisp[k3]!) * f;
      twinDisp[k3 + 1] += ((twinState[k3 + 1]! - cy) * sy - twinDisp[k3 + 1]!) * f;
      twinDisp[k3 + 2] += ((twinState[k3 + 2]! - cz) * sz - twinDisp[k3 + 2]!) * f;
    } else {
      // text has no dynamics of its own, so the twin wanders on a random walk
      for (let a = 0; a < 3; a++) {
        twinVel[k3 + a] = twinVel[k3 + a]! * 0.98 + (Math.random() - 0.5) * 0.0012;
        twinDisp[k3 + a] += twinVel[k3 + a]! * frameScale;
      }
    }
  }
  twinGeo.attributes.position!.needsUpdate = true;
}

// ---------- UI ----------
const shapesNav = $("shapes");
for (const s of SHAPES) {
  const b = document.createElement("button");
  b.textContent = s.name;
  b.dataset.id = s.id;
  b.setAttribute("aria-pressed", "false");
  b.addEventListener("click", () => {
    stopTour();
    cancelHold();
    setShape(s);
  });
  shapesNav.appendChild(b);
}
function updateShapeButtons() {
  const id = mode.kind === "shape" ? mode.shape.id : "";
  for (const b of shapesNav.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.id === id));
  $("chuaCtl").hidden = id !== "chua";
  shapesNav.querySelector<HTMLElement>(`[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
}

const scrolls = $<HTMLInputElement>("scrolls");
scrolls.addEventListener("input", () => {
  scrollCount = Number(scrolls.value);
  $("scrollsOut").textContent = String(scrollCount);
  if (mode.kind === "shape" && mode.shape.id === "chua") setShape(mode.shape);
});

const countEl = $("count");
const syncCount = () => (countEl.textContent = `${textInput.value.length}/${MAX_CHARS}`);
syncCount();
let typeTimer = 0;
textInput.addEventListener("input", () => {
  syncCount();
  clearTimeout(typeTimer);
  typeTimer = window.setTimeout(() => {
    showText();
    if (tourOn) scheduleTour(clockMs() + 8000);
  }, 500);
});
$("textForm").addEventListener("submit", (e) => {
  e.preventDefault();
  textInput.blur();
  reform(false);
});

/**
 * Bring the particles back to the text. An automatic reform holds the text for
 * HOLD_MS and then returns to the shape it left; a manual one stays on the text
 * until the tour (if on) moves on. Either way the 5-minute clock restarts.
 */
function reform(auto: boolean) {
  const ms = clockMs();
  const from = mode.kind === "shape" ? mode.shape : null;
  showText();
  nextReformAt = ms + REFORM_MS;
  if (auto) {
    holdUntil = ms + HOLD_MS;
    resumeShape = from ?? resumeShape;
  } else {
    cancelHold();
    if (tourOn) scheduleTour(ms + TOUR_MS);
  }
}
function cancelHold() {
  holdUntil = 0;
  resumeShape = null;
}
function tickReform() {
  const ms = clockMs();
  if (holdUntil && ms >= holdUntil) {
    const back = resumeShape;
    cancelHold();
    if (back) {
      setShape(back);
      if (tourOn) scheduleTour(ms + TOUR_MS);
    } else if (tourOn) scheduleTour(ms); // was already on the text: let the tour move on
  }
  if (ms >= nextReformAt) reform(true);
}

$("palBtn").addEventListener("click", () => {
  palPop.hidden = !palPop.hidden;
  $("palBtn").setAttribute("aria-expanded", String(!palPop.hidden));
  if (!palPop.hidden && !eqPanel.hidden) $("eqBtn").click();
});

const eqPanel = $("eq");
$("eqBtn").addEventListener("click", () => {
  eqPanel.hidden = !eqPanel.hidden;
  if (!eqPanel.hidden) { palPop.hidden = true; $("palBtn").setAttribute("aria-expanded", "false"); }
  $("eqBtn").setAttribute("aria-expanded", String(!eqPanel.hidden));
  updatePanel(true);
});

function reformNote() {
  if (holdUntil) return `back to the shape in ${Math.ceil((holdUntil - clockMs()) / 1000)}s`;
  const left = Math.max(0, Math.ceil((nextReformAt - clockMs()) / 1000));
  return `text returns in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}
function updatePanel(force = false) {
  if (eqPanel.hidden && !force) return;
  const name = $("eqName"), lines = $("eqLines"), dl = $("eqParams"), note = $("eqNote");
  if (mode.kind === "text") {
    name.textContent = "Your text";
    lines.innerHTML = "<li>particles rest on the letters</li>";
    dl.innerHTML = "";
    note.textContent = `${active.toLocaleString()} particles · chaos taps: ${chaosTaps} · ${reformNote()}`;
    return;
  }
  const s = mode.shape;
  name.textContent = s.name;
  lines.innerHTML = s.equations.map((e) => `<li>${e}</li>`).join("");
  if (s.kind === "flow") {
    dl.innerHTML = Object.entries(s.params)
      .map(([k, spec]) => {
        const v = params[k]!;
        const moved = Math.abs(v - baseParams[k]!) > 1e-9;
        const shown = k === "d" ? (v > 1 ? "π" : "0") : v.toFixed(3);
        return `<dt>${spec.label}</dt><dd class="${moved ? "moved" : ""}">${shown}</dd>`;
      })
      .join("");
  } else {
    const drift = maps.reduce((acc, mp, j) => acc + mp.m.reduce((a, v, e) => a + Math.abs(v - baseMaps[j]!.m[e]!), 0), 0);
    dl.innerHTML = `<dt>maps</dt><dd>${maps.length}</dd><dt>drift</dt><dd class="${drift > 0 ? "moved" : ""}">${drift.toFixed(3)}</dd>`;
  }
  note.textContent = `${active.toLocaleString()} particles · chaos taps: ${chaosTaps} · ${reformNote()}${chaosTaps ? " · orange = drifted by your taps" : ""}`;
}

// ---------- tour ----------
const tourBtn = $<HTMLButtonElement>("tourBtn");
let tourSpan = FIRST_TOUR_MS;
function stopTour() {
  tourOn = false;
  renderTour();
}
function startTour() {
  tourOn = true;
  // continue from the shape on screen, or start at the first one
  tourIdx = mode.kind === "shape" ? SHAPES.indexOf(mode.shape) : tourIdx;
  scheduleTour(clockMs() + (mode.kind === "shape" ? TOUR_MS : FIRST_TOUR_MS));
  renderTour();
}
tourBtn.addEventListener("click", () => (tourOn ? stopTour() : startTour()));

function tickTour() {
  if (!tourOn) return;
  const ms = clockMs();
  if (holdUntil) {
    if (tourNextAt < holdUntil) scheduleTour(holdUntil); // the tour waits out a reform hold
  } else if (ms >= tourNextAt) {
    tourIdx = (tourIdx + 1) % SHAPES.length;
    setShape(SHAPES[tourIdx]!);
    scheduleTour(ms + TOUR_MS);
  }
  renderTour();
}
function scheduleTour(atMs: number) {
  tourNextAt = atMs;
  tourSpan = Math.max(1, atMs - clockMs());
}
function renderTour() {
  tourBtn.setAttribute("aria-pressed", String(tourOn));
  const ms = clockMs();
  if (!tourOn) {
    $("tourLabel").textContent = "Tour off";
    $("tourBar").style.width = "0";
    return;
  }
  const left = Math.max(0, tourNextAt - ms);
  $("tourLabel").textContent = holdUntil ? "Tour · holding text" : `Tour · next in ${Math.ceil(left / 1000)}s`;
  $("tourBar").style.width = `${100 * (1 - left / Math.max(1, tourSpan))}%`;
}

let hintTimer = window.setTimeout(hideHint, 9000);

// ---------- idle fade: after 10 s with no input the controls fade so the animation is the focus ----------
const IDLE_MS = 10_000;
const uiEl = $("ui");
let idleTimer = 0;
function wake() {
  uiEl.classList.remove("idle");
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(goIdle, IDLE_MS);
}
function goIdle() {
  // never hide the box while someone is typing in it
  if (document.activeElement === textInput) return wake();
  uiEl.classList.add("idle");
}
for (const ev of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"]) addEventListener(ev, wake, { passive: true });
wake();
function hideHint() {
  clearTimeout(hintTimer);
  $("hint").classList.add("gone");
}

// ---------- resize ----------
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const sc = (h * pixelRatio) / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
  mat.uniforms.uScale!.value = sc;
  twinMat.uniforms.uScale!.value = sc;
  if (mode.kind === "shape") fit.scale = shapeRadius() / fitHalf;
  else buildText();
}
let resizeTimer = 0;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(resize, 120);
});

// ---------- loop ----------
const clock = new THREE.Clock();
let fpsAcc = 0, fpsFrames = 0, panelAcc = 0;
const front = new THREE.Vector3(0, 0, CAM_DIST);

function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  step(dt);
  tickReform();
  tickTour();
  colourFrame(clockMs());
  if (mode.kind === "text" && !userDragging) {
    // drift the camera back to a straight-on view so the words read
    tmp.copy(camera.position).normalize().multiplyScalar(CAM_DIST);
    camera.position.lerp(tmp.lerp(front, 0.04), 0.06);
  }
  controls.update();
  composer.render();

  // adaptive quality: drop particles if the device can't hold ~45 fps
  fpsAcc += dt; fpsFrames++; panelAcc += dt;
  if (fpsAcc > 2) {
    const fps = fpsFrames / fpsAcc;
    if (fps < 42 && active > N * 0.35) {
      active = Math.floor(active * 0.82);
      geo.setDrawRange(0, active);
    }
    fpsAcc = 0; fpsFrames = 0;
  }
  if (panelAcc > 0.25) { panelAcc = 0; updatePanel(); }
  requestAnimationFrame(frame);
}

resize();
// start scattered, then gather into the text
for (let i = 0; i < N * 3; i++) disp[i] = (Math.random() - 0.5) * 6;
showText();
const linked = SHAPES.find((sh) => sh.id === new URLSearchParams(location.search).get("shape"));
if (linked) { stopTour(); setShape(linked); }
if (new URLSearchParams(location.search).has("eq")) $("eqBtn").click();
(window as unknown as { __chaos: unknown }).__chaos = { get mode() { return mode.kind === "text" ? "text" : mode.shape.id; }, get active() { return active; }, get tourOn() { return tourOn; }, get twins() { return twinCount; }, get params() { return params; }, get taps() { return chaosTaps; }, get text() { return shownText; }, get holding() { return holdUntil > 0; }, get reformIn() { return nextReformAt - clockMs(); }, get tourNextIn() { return tourNextAt - clockMs(); },
  get colour() { return { name: PALETTES[paletteIdx]!.name, from: "#" + uFrom.getHexString(), to: "#" + uTo.getHexString(), wave: uWave.value as number }; },
  pickPalette,
  get idle() { return uiEl.classList.contains("idle"); }, goIdle,
  /** test hook: jump the 5-minute clock to "now" */ reformSoon() { nextReformAt = clockMs(); },
  get holdLeft() { return holdUntil ? holdUntil - clockMs() : 0; },
  /** test hook: end a reform hold now */ endHold() { if (holdUntil) holdUntil = clockMs(); } };
renderTour();
requestAnimationFrame(frame);
