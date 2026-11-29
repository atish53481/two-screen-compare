"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.frameScore = frameScore;
exports.detectToggle = detectToggle;
exports.controlKind = controlKind;
exports.enclosingControl = enclosingControl;
exports.detectGraphics = detectGraphics;
exports.boxDifference = boxDifference;
const at = (img, x, y) => {
    const i = (y * img.width + x) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const inImg = (img, r) => r.x >= 0 && r.y >= 0 && r.x + r.width <= img.width && r.y + r.height <= img.height;
const grow = (r, p) => ({ x: r.x - p, y: r.y - p, width: r.width + 2 * p, height: r.height + 2 * p });
/** Most common color (4-bit buckets) among sampled pixels. */
function dominant(img, r, step = 1) {
    const n = new Map();
    for (let y = Math.max(0, r.y); y < Math.min(img.height, r.y + r.height); y += step)
        for (let x = Math.max(0, r.x); x < Math.min(img.width, r.x + r.width); x += step) {
            const c = at(img, x, y);
            const k = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
            const b = n.get(k);
            if (b) {
                b[0]++;
                b[1] += c[0];
                b[2] += c[1];
                b[3] += c[2];
            }
            else
                n.set(k, [1, c[0], c[1], c[2]]);
        }
    let best = [1, 255, 255, 255];
    for (const b of n.values())
        if (b[0] > best[0])
            best = b;
    return [best[1] / best[0], best[2] / best[0], best[3] / best[0]];
}
/** Share of each side of `r` that is inked (differs from bg) within `band` px of the edge: the weakest side. */
function frameScore(img, r, bg, band, tol = 40) {
    if (!inImg(img, r) || r.width < 3 || r.height < 3)
        return 0;
    const side = (len, probe) => {
        let n = 0;
        for (let k = 0; k < len; k++)
            for (let d = 0; d < band; d++)
                if (dist(at(img, ...probe(k, d)), bg) > tol) {
                    n++;
                    break;
                }
        return n / len;
    };
    return Math.min(side(r.width, (k, d) => [r.x + k, r.y + d]), side(r.width, (k, d) => [r.x + k, r.y + r.height - 1 - d]), side(r.height, (k, d) => [r.x + d, r.y + k]), side(r.height, (k, d) => [r.x + r.width - 1 - d, r.y + k]));
}
function inkShare(img, r, bg, tol = 40) {
    if (!inImg(img, r) || r.width < 1 || r.height < 1)
        return 0;
    let n = 0;
    for (let y = r.y; y < r.y + r.height; y++)
        for (let x = r.x; x < r.x + r.width; x++)
            if (dist(at(img, x, y), bg) > tol)
                n++;
    return n / (r.width * r.height);
}
/**
 * Checkbox/radio whose mark changed: an empty ring/box on one side and a filled or marked one on the other, around a
 * small roughly square changed area. Returns which side looks checked and the box of the control.
 */
function detectToggle(dev, prod, changed) {
    if (Math.max(changed.width, changed.height) > 30)
        return null;
    for (let p = 0; p <= 6; p++) {
        const r = grow(changed, p);
        const size = Math.max(r.width, r.height);
        if (size < 9 || size > 32 || Math.min(r.width, r.height) / size < 0.75)
            continue;
        const o = grow(r, 1);
        if (!inImg(dev, o) || !inImg(prod, o))
            continue;
        const inset = Math.max(3, Math.round(size * 0.28));
        const state = (img) => {
            const bg = dominant(img, { x: o.x, y: o.y, width: o.width, height: 1 }); // just outside the control
            return { frame: frameScore(img, r, bg, 3), inner: inkShare(img, grow(r, -inset), bg) };
        };
        const d = state(dev), q = state(prod);
        const empty = (s) => s.frame >= 0.7 && s.inner <= 0.1;
        const marked = (s) => s.frame >= 0.7 && s.inner >= 0.25;
        if (empty(d) && marked(q))
            return { checked: 'prod', rect: r };
        if (empty(q) && marked(d))
            return { checked: 'dev', rect: r };
    }
    return null;
}
/** Does this box (present on one screenshot only) look like a form control? */
function controlKind(img, r, bg) {
    if (frameScore(img, r, bg, 3) < 0.7)
        return null;
    const inner = inkShare(img, grow(r, -3), bg);
    const aspect = r.width / r.height;
    if (Math.max(r.width, r.height) <= 30 && aspect > 0.75 && aspect < 1.33 && r.width >= 9 && inner <= 0.1)
        return 'checkbox/radio';
    if (r.height < 20 || r.height > 64 || r.width < 40 || r.width > 720 || aspect < 1.5)
        return null;
    if (inner < 0.3)
        return 'input/select';
    return inner >= 0.7 && inner < 0.98 ? 'button' : null; // a solid block with lighter/darker glyphs in it
}
/**
 * The outlined input/select around a piece of text, or null. Needs a thin border on all four sides that does not
 * continue into a grid (a table cell is not a form control).
 */
function enclosingControl(img, text) {
    const x0 = Math.max(1, Math.floor(text.x)), x1 = Math.min(img.width - 2, Math.ceil(text.x + text.width));
    const y0 = Math.floor(text.y), y1 = Math.ceil(text.y + text.height);
    if (x1 - x0 < 3)
        return null;
    const bg = dominant(img, { x: x0 - 2, y: y0 - 2, width: x1 - x0 + 4, height: y1 - y0 + 4 });
    const ink = (x, y) => x >= 0 && y >= 0 && x < img.width && y < img.height && dist(at(img, x, y), bg) > 30;
    const rowShare = (y) => {
        let n = 0;
        for (let x = x0; x < x1; x++)
            if (ink(x, y))
                n++;
        return n / (x1 - x0);
    };
    const findRow = (from, step) => {
        for (let k = 1; k <= 24; k++) {
            const y = from + step * k;
            if (y < 1 || y >= img.height - 1)
                return -1;
            if (rowShare(y) < 0.95)
                continue;
            // thin: a few px further out the border color is gone
            for (let t = 1; t <= 4; t++) {
                const o = y + step * t;
                if (o >= 0 && o < img.height && rowShare(o) < 0.5)
                    return y;
            }
            return -1;
        }
        return -1;
    };
    const top = findRow(y0, -1), bottom = findRow(y1 - 1, 1);
    if (top < 0 || bottom < 0 || bottom - top < 20 || bottom - top > 64)
        return null;
    const trace = (y, step) => {
        let x = step < 0 ? x0 : x1 - 1;
        while (ink(x + step, y))
            x += step;
        return x;
    };
    const lt = trace(top, -1), rt = trace(top, 1), lb = trace(bottom, -1), rb = trace(bottom, 1);
    if (Math.abs(lt - lb) > 6 || Math.abs(rt - rb) > 6)
        return null;
    const left = Math.min(lt, lb), right = Math.max(rt, rb);
    if (right - left < 40 || right - left > 720)
        return null;
    const mid = [];
    for (let y = top + 8; y <= bottom - 8; y++)
        mid.push(y);
    if (!mid.length)
        return null;
    const sideHas = (x, dir) => mid.filter((y) => {
        for (let k = -8; k <= 3; k++)
            if (ink(x + dir * k, y))
                return true;
        return false;
    }).length / mid.length;
    if (sideHas(left, 1) < 0.7 || sideHas(right, -1) < 0.7)
        return null;
    // grid: a side line continues above/below, or a full-height line splits the inside
    for (const x of [left, left + 1, right, right - 1]) {
        if ([3, 4, 5, 6, 7].every((k) => ink(x, top - k)) || [3, 4, 5, 6, 7].every((k) => ink(x, bottom + k)))
            return null;
    }
    for (let x = left + 8; x <= right - 8; x++)
        if ((x < x0 || x >= x1) && mid.every((y) => ink(x, y)))
            return null;
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
/** Candidate chart/diagram/image areas: groups of solid (not text-thin, not rule-thin) ink, with nearby legend swatches. */
function detectGraphics(img, textBoxes) {
    const W = img.width, H = img.height;
    const bg = dominant(img, { x: 0, y: 0, width: W, height: H }, Math.max(1, Math.floor(Math.sqrt((W * H) / 120_000))));
    const ink = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
        const p = i * 4;
        if (Math.hypot(img.data[p] - bg[0], img.data[p + 1] - bg[1], img.data[p + 2] - bg[2]) > 48)
            ink[i] = 1;
    }
    for (const b of textBoxes)
        for (let y = Math.max(0, Math.floor(b.y) - 1); y < Math.min(H, b.y + b.height + 1); y++)
            for (let x = Math.max(0, Math.floor(b.x) - 1); x < Math.min(W, b.x + b.width + 1); x++)
                ink[y * W + x] = 0;
    // keep pixels in runs of at least 5px both ways: drops rules, borders and most leftover glyph strokes
    const RUN = 5;
    const h = new Uint8Array(W * H);
    for (let y = 0; y < H; y++)
        for (let x = 0, s = -1; x <= W; x++) {
            const on = x < W && ink[y * W + x];
            if (on && s < 0)
                s = x;
            if (!on && s >= 0) {
                if (x - s >= RUN)
                    h.fill(1, y * W + s, y * W + x);
                s = -1;
            }
        }
    const C = 8;
    const gw = Math.ceil(W / C), gh = Math.ceil(H / C);
    const cells = new Uint16Array(gw * gh);
    for (let x = 0; x < W; x++)
        for (let y = 0, s = -1; y <= H; y++) {
            const on = y < H && h[y * W + x];
            if (on && s < 0)
                s = y;
            if (!on && s >= 0) {
                if (y - s >= RUN)
                    for (let k = s; k < y; k++)
                        cells[((k / C) | 0) * gw + ((x / C) | 0)]++;
                s = -1;
            }
        }
    const comps = [];
    const seen = new Uint8Array(gw * gh);
    const LINK = 4;
    const MIN_CELL = 10;
    for (let start = 0; start < cells.length; start++) {
        if (cells[start] < MIN_CELL || seen[start])
            continue;
        const c = { x0: Infinity, y0: Infinity, x1: -1, y1: -1, n: 0, colors: [] };
        const stack = [start];
        seen[start] = 1;
        while (stack.length) {
            const i = stack.pop();
            const cx = i % gw, cy = (i / gw) | 0;
            c.n += cells[i];
            c.x0 = Math.min(c.x0, cx);
            c.y0 = Math.min(c.y0, cy);
            c.x1 = Math.max(c.x1, cx);
            c.y1 = Math.max(c.y1, cy);
            if (c.colors.length < 64) {
                const col = at(img, Math.min(W - 1, cx * C + 4), Math.min(H - 1, cy * C + 4));
                if (dist(col, bg) > 48 && !c.colors.some((k) => dist(k, col) < 24))
                    c.colors.push(col);
            }
            for (let ny = Math.max(0, cy - LINK); ny <= Math.min(gh - 1, cy + LINK); ny++)
                for (let nx = Math.max(0, cx - LINK); nx <= Math.min(gw - 1, cx + LINK); nx++) {
                    const k = ny * gw + nx;
                    if (cells[k] >= MIN_CELL && !seen[k]) {
                        seen[k] = 1;
                        stack.push(k);
                    }
                }
        }
        comps.push(c);
    }
    const rect = (c) => ({
        x: c.x0 * C, y: c.y0 * C, width: Math.min(W, (c.x1 + 1) * C) - c.x0 * C, height: Math.min(H, (c.y1 + 1) * C) - c.y0 * C,
    });
    const big = comps.filter((c) => {
        const r = rect(c);
        const share = c.n / (r.width * r.height);
        if (r.width < 90 || r.height < 60 || share < 0.05)
            return false;
        if (r.width * r.height > 0.7 * W * H)
            return false;
        return !(share > 0.85 && (r.width > 0.6 * W || c.colors.length < 2)); // a banner or a plain colored panel
    });
    return big.map((c) => {
        const r = rect(c);
        const u = { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
        for (const s of comps) {
            const q = rect(s);
            if (big.includes(s) || q.width > 48 || q.height > 48)
                continue;
            const gap = Math.max(q.x - (r.x + r.width), r.x - (q.x + q.width), q.y - (r.y + r.height), r.y - (q.y + q.height));
            // a small swatch in one of the chart's colors: part of its legend
            if (gap <= 64 && s.colors.some((a) => c.colors.some((b) => dist(a, b) < 40))) {
                u.x0 = Math.min(u.x0, s.x0);
                u.y0 = Math.min(u.y0, s.y0);
                u.x1 = Math.max(u.x1, s.x1);
                u.y1 = Math.max(u.y1, s.y1);
            }
        }
        return rect(u);
    });
}
/** Mean absolute RGB difference (0-255) of two boxes, sampled on a shared grid. */
function boxDifference(a, ra, b, rb) {
    const nx = Math.min(48, ra.width), ny = Math.min(48, ra.height);
    let s = 0;
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            const fx = (i + 0.5) / nx, fy = (j + 0.5) / ny;
            const p = at(a, Math.min(a.width - 1, Math.floor(ra.x + fx * ra.width)), Math.min(a.height - 1, Math.floor(ra.y + fy * ra.height)));
            const q = at(b, Math.min(b.width - 1, Math.floor(rb.x + fx * rb.width)), Math.min(b.height - 1, Math.floor(rb.y + fy * rb.height)));
            s += (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2])) / 3;
        }
    return s / (nx * ny);
}
