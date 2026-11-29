"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prodToDev = exports.devToProd = void 0;
exports.estimateTransform = estimateTransform;
const MIN_INLIERS = 4;
const COMMON_SCALES = [1, 2, 0.5, 1.5, 1 / 1.5, 1.25, 0.8, 3, 1 / 3, 1.75, 1 / 1.75];
const median = (ns) => {
    const s = [...ns].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
};
/** Confidently read words that occur exactly once on this side. */
function uniqueWords(side) {
    const seen = new Map();
    for (const l of side.lines)
        for (const w of l.words) {
            const k = w.text.toLowerCase().replace(/[.,;:]+$/, '');
            if (k.length < 2 || w.conf < 60)
                continue;
            seen.set(k, seen.has(k) ? null : w);
        }
    const out = new Map();
    for (const [k, w] of seen)
        if (w)
            out.set(k, w);
    return out;
}
function estimateTransform(dev, prod) {
    const a = uniqueWords(dev), b = uniqueWords(prod);
    const pairs = [];
    for (const [k, w] of a) {
        const p = b.get(k);
        if (p)
            pairs.push({
                dx: w.bbox.x + w.bbox.width / 2, dy: w.bbox.y + w.bbox.height / 2,
                px: p.bbox.x + p.bbox.width / 2, py: p.bbox.y + p.bbox.height / 2,
            });
    }
    if (pairs.length < MIN_INLIERS)
        return null;
    const ratios = [];
    for (let i = 0; i < pairs.length; i++)
        for (let j = i + 1; j < pairs.length; j++) {
            const d = Math.hypot(pairs[i].dx - pairs[j].dx, pairs[i].dy - pairs[j].dy);
            if (d >= 40)
                ratios.push(Math.hypot(pairs[i].px - pairs[j].px, pairs[i].py - pairs[j].py) / d);
        }
    if (!ratios.length)
        return null;
    let scale = median(ratios);
    if (!(scale > 0.2 && scale < 5))
        return null;
    const common = COMMON_SCALES.find((c) => Math.abs(scale / c - 1) < 0.01);
    if (common)
        scale = common;
    // the offset most landmarks agree on
    const off = pairs.map((p) => ({ x: p.px - p.dx * scale, y: p.py - p.dy * scale }));
    const tol = Math.max(4, 4 * scale);
    let best = [];
    for (const o of off) {
        const n = off.filter((q) => Math.abs(q.x - o.x) <= tol && Math.abs(q.y - o.y) <= tol);
        if (n.length > best.length)
            best = n;
    }
    if (best.length < MIN_INLIERS || best.length < pairs.length * 0.5)
        return null;
    const round = (v) => (scale === 1 ? Math.round(v) : v);
    return { scale, dx: round(median(best.map((o) => o.x))), dy: round(median(best.map((o) => o.y))), inliers: best.length, total: pairs.length };
}
const devToProd = (r, t) => ({ x: r.x * t.scale + t.dx, y: r.y * t.scale + t.dy, width: r.width * t.scale, height: r.height * t.scale });
exports.devToProd = devToProd;
const prodToDev = (r, t) => ({ x: (r.x - t.dx) / t.scale, y: (r.y - t.dy) / t.scale, width: r.width / t.scale, height: r.height / t.scale });
exports.prodToDev = prodToDev;
