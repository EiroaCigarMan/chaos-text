import { expect, test } from "bun:test";
import { CHUA_SCROLLS, SHAPES, chua, defaultParams, mulberry32, samplePath } from "../src/systems";

for (const shape of SHAPES) {
  test(`${shape.name} samples stay finite and bounded`, () => {
    const p = shape.kind === "flow" ? defaultParams(shape) : {};
    const pts = samplePath(shape, p, 3000, mulberry32(42));
    let max = 0;
    for (const v of pts) {
      expect(Number.isFinite(v)).toBe(true);
      max = Math.max(max, Math.abs(v));
    }
    expect(max).toBeLessThan(200);
    expect(max).toBeGreaterThan(0.1); // did not collapse to a point
  });
}

for (const [n, cd] of Object.entries(CHUA_SCROLLS)) {
  test(`Chua ${n}-scroll setting stays bounded and spreads wider with more scrolls`, () => {
    const pts = samplePath(chua, { ...defaultParams(chua), ...cd }, 4000, mulberry32(7));
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < pts.length; i += 3) { lo = Math.min(lo, pts[i]!); hi = Math.max(hi, pts[i]!); }
    expect(Number.isFinite(hi - lo)).toBe(true);
    // each scroll is about 2.6 wide in x (2a with a = 1.3)
    expect(hi - lo).toBeGreaterThan(2.6 * (Number(n) - 1));
  });
}
