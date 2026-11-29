/**
 * Landmark alignment for the Two Screen Comparison tab: finds how PROD is scrolled/zoomed relative to DEV from words
 * that are readable and unique on both sides. Pure (OCR words in, transform out); no image access.
 *
 * The transform is a uniform scale plus an offset: PROD px = DEV px * scale + (dx, dy). It never stretches unevenly,
 * and it is only returned when several landmarks agree on it.
 */
import type { OcrLine, OcrWord } from './screenshot-ocr';
import type { ShotRect } from './screenshot-types';

export interface ShotTransform {
  scale: number;
  dx: number;
  dy: number;
  /** Landmarks that agree with the transform, out of all landmarks found. */
  inliers: number;
  total: number;
}

export interface LandmarkSide {
  lines: OcrLine[];
  width: number;
  height: number;
}

const MIN_INLIERS = 4;
const COMMON_SCALES = [1, 2, 0.5, 1.5, 1 / 1.5, 1.25, 0.8, 3, 1 / 3, 1.75, 1 / 1.75];

const median = (ns: number[]) => {
  const s = [...ns].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Confidently read words that occur exactly once on this side. */
function uniqueWords(side: LandmarkSide): Map<string, OcrWord> {
  const seen = new Map<string, OcrWord | null>();
  for (const l of side.lines)
    for (const w of l.words) {
      const k = w.text.toLowerCase().replace(/[.,;:]+$/, '');
      if (k.length < 2 || w.conf < 60) continue;
      seen.set(k, seen.has(k) ? null : w);
    }
  const out = new Map<string, OcrWord>();
  for (const [k, w] of seen) if (w) out.set(k, w);
  return out;
}

export function estimateTransform(dev: LandmarkSide, prod: LandmarkSide): ShotTransform | null {
  const a = uniqueWords(dev), b = uniqueWords(prod);
  const pairs: Array<{ dx: number; dy: number; px: number; py: number }> = [];
  for (const [k, w] of a) {
    const p = b.get(k);
    if (p)
      pairs.push({
        dx: w.bbox.x + w.bbox.width / 2, dy: w.bbox.y + w.bbox.height / 2,
        px: p.bbox.x + p.bbox.width / 2, py: p.bbox.y + p.bbox.height / 2,
      });
  }
  if (pairs.length < MIN_INLIERS) return null;

  const ratios: number[] = [];
  for (let i = 0; i < pairs.length; i++)
    for (let j = i + 1; j < pairs.length; j++) {
      const d = Math.hypot(pairs[i].dx - pairs[j].dx, pairs[i].dy - pairs[j].dy);
      if (d >= 40) ratios.push(Math.hypot(pairs[i].px - pairs[j].px, pairs[i].py - pairs[j].py) / d);
    }
  if (!ratios.length) return null;
  let scale = median(ratios);
  if (!(scale > 0.2 && scale < 5)) return null;
  const common = COMMON_SCALES.find((c) => Math.abs(scale / c - 1) < 0.01);
  if (common) scale = common;

  // the offset most landmarks agree on
  const off = pairs.map((p) => ({ x: p.px - p.dx * scale, y: p.py - p.dy * scale }));
  const tol = Math.max(4, 4 * scale);
  let best: typeof off = [];
  for (const o of off) {
    const n = off.filter((q) => Math.abs(q.x - o.x) <= tol && Math.abs(q.y - o.y) <= tol);
    if (n.length > best.length) best = n;
  }
  if (best.length < MIN_INLIERS || best.length < pairs.length * 0.5) return null;
  const round = (v: number) => (scale === 1 ? Math.round(v) : v);
  return { scale, dx: round(median(best.map((o) => o.x))), dy: round(median(best.map((o) => o.y))), inliers: best.length, total: pairs.length };
}

export const devToProd = (r: ShotRect, t: ShotTransform): ShotRect => ({ x: r.x * t.scale + t.dx, y: r.y * t.scale + t.dy, width: r.width * t.scale, height: r.height * t.scale });
export const prodToDev = (r: ShotRect, t: ShotTransform): ShotRect => ({ x: (r.x - t.dx) / t.scale, y: (r.y - t.dy) / t.scale, width: r.width / t.scale, height: r.height / t.scale });
