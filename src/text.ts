// Turns a string into n points on its letterforms, ordered in reading order.

export const MAX_CHARS = 100;

export function wrap(text: string, maxPerLine: number): string[] {
  // break only at plain spaces, so non-breaking spaces keep groups like "11:53 AM" together
  const words = text.split(/[ \t\n]+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (let w of words) {
    while (w.length > maxPerLine) {
      if (cur) { lines.push(cur); cur = ""; }
      lines.push(w.slice(0, maxPerLine));
      w = w.slice(maxPerLine);
    }
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxPerLine) cur += " " + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [" "];
}

/**
 * Points in world units, centred on the origin, fitted inside a box of
 * width boxW and height boxH. Order: line by line, left to right.
 */
export function textPoints(text: string, n: number, boxW: number, boxH: number, rand: () => number): Float32Array {
  const clean = text.slice(0, MAX_CHARS).trim() || "chaos";
  const aspect = boxW / boxH;
  // pick the line length whose layout best fills the box
  let best: string[] = [clean];
  let bestScore = -Infinity;
  // never break inside a word unless the word alone is longer than 14 characters
  const longestWord = Math.max(...clean.split(/[ \t\n]+/).map((w) => w.length));
  for (let per = Math.min(Math.max(4, longestWord), 14); per <= Math.max(4, clean.length); per++) {
    const lines = wrap(clean, per);
    const longest = Math.max(...lines.map((l) => l.length));
    const layoutAspect = (longest * 0.62) / (lines.length * 1.15);
    const score = -Math.abs(Math.log(layoutAspect / aspect));
    if (score > bestScore) { bestScore = score; best = lines; }
  }

  const fontPx = 120;
  const lineH = fontPx * 1.15;
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d", { willReadFrequently: true })!;
  const font = `900 ${fontPx}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  ctx.font = font;
  const widest = Math.max(...best.map((l) => ctx.measureText(l).width));
  cv.width = Math.ceil(widest + fontPx * 0.4);
  cv.height = Math.ceil(best.length * lineH + fontPx * 0.4);
  ctx.font = font;
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  best.forEach((l, i) => ctx.fillText(l, cv.width / 2, fontPx * 0.2 + lineH * (i + 0.5)));

  const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
  const filled: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((cv.width * cv.height) / (n * 6))));
  for (let y = 0; y < cv.height; y += step)
    for (let x = 0; x < cv.width; x += step) if (data[(y * cv.width + x) * 4 + 3]! > 128) filled.push(x, y);

  const scale = Math.min(boxW / cv.width, boxH / cv.height);
  const count = filled.length / 2;
  const picks: { x: number; y: number; line: number }[] = [];
  for (let i = 0; i < n; i++) {
    const k = count ? Math.floor(rand() * count) : 0;
    const px = (filled[k * 2] ?? cv.width / 2) + (rand() - 0.5) * step;
    const py = (filled[k * 2 + 1] ?? cv.height / 2) + (rand() - 0.5) * step;
    picks.push({ x: px, y: py, line: Math.floor((py - fontPx * 0.2) / lineH) });
  }
  picks.sort((a, b) => a.line - b.line || a.x - b.x);

  const out = new Float32Array(n * 3);
  picks.forEach((p, i) => {
    out[i * 3] = (p.x - cv.width / 2) * scale;
    out[i * 3 + 1] = -(p.y - cv.height / 2) * scale;
    out[i * 3 + 2] = (rand() - 0.5) * 0.08;
  });
  return out;
}
