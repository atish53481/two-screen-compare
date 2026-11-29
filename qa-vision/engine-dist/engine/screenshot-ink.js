"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.localBackground = localBackground;
exports.inkMap = inkMap;
exports.findInk = findInk;
exports.inkCrop = inkCrop;
/**
 * Finds character-sized marks in a screenshot, in any color, grouped into words. Page OCR skips isolated short text
 * (a single digit in a spreadsheet cell); these boxes are then read one by one. No OCR here.
 */
const sharp_1 = __importDefault(require("sharp"));
/** Contrast that counts as a solid mark, and the weaker one that counts as part of a line. */
const MARK = 60, FAINT = 14;
/** Straight runs at least this long are grid lines, borders or cell selections (longer than a 40px glyph's strokes). */
const LONG = 40;
/**
 * Local background color (RGB): a median wider than any glyph stroke. Mirrored at the edges, because repeating the edge
 * pixels would turn a border cut off by the crop into "background" and hide the text next to it.
 */
async function localBackground(rgb, W, H, size) {
    const e = Math.min(size, W - 1, H - 1);
    if (e < 1)
        return (0, sharp_1.default)(rgb, { raw: { width: W, height: H, channels: 3 } }).median(3).raw().toBuffer();
    const PW = W + 2 * e, PH = H + 2 * e;
    const big = await (0, sharp_1.default)(rgb, { raw: { width: W, height: H, channels: 3 } }).extend({ top: e, bottom: e, left: e, right: e, extendWith: 'mirror' }).raw().toBuffer();
    const med = await (0, sharp_1.default)(big, { raw: { width: PW, height: PH, channels: 3 } }).median(size).raw().toBuffer();
    return (0, sharp_1.default)(med, { raw: { width: PW, height: PH, channels: 3 } }).extract({ left: e, top: e, width: W, height: H }).raw().toBuffer();
}
/** Distance from the local background, 0-255, with long straight lines removed. */
async function inkMap(img) {
    const W = img.width, H = img.height, N = W * H;
    const rgb = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++)
        for (let k = 0; k < 3; k++)
            rgb[i * 3 + k] = img.data[i * 4 + k];
    const bg = await localBackground(rgb, W, H, W < 1600 ? 41 : 61);
    const gray = Buffer.alloc(N);
    for (let i = 0; i < N; i++)
        for (let k = 0; k < 3; k++)
            gray[i] = Math.max(gray[i], Math.abs(rgb[i * 3 + k] - bg[i * 3 + k]));
    const line = new Uint8Array(N);
    /** Runs of at least `min` px; with `joined`, only those whose ends both meet a line already found (or the edge). */
    const scan = (outer, inner, at, min, joined) => {
        const meets = (o, n, dir) => {
            for (let k = 0; k <= 2; k++) {
                const q = n + dir * k;
                if (q < 0 || q >= inner || line[at(o, q)])
                    return true;
            }
            return false;
        };
        for (let o = 0; o < outer; o++) {
            let st = -1;
            for (let n = 0; n <= inner; n++) {
                const on = n < inner && gray[at(o, n)] > FAINT && !(joined && line[at(o, n)]);
                if (on && st < 0)
                    st = n;
                if (!on && st >= 0) {
                    if (n - st >= min && (!joined || (meets(o, st - 1, -1) && meets(o, n, 1))))
                        for (let k = st; k < n; k++)
                            line[at(o, k)] = 1;
                    st = -1;
                }
            }
        }
    };
    const rowAt = (o, n) => o * W + n, colAt = (o, n) => n * W + o;
    scan(H, W, rowAt, LONG, false);
    scan(W, H, colAt, LONG, false);
    // sides of small frames (a selected cell, an input) between lines already found
    scan(W, H, colAt, 12, true);
    scan(H, W, rowAt, 12, true);
    // what is left of frames: slivers and small solid blocks (corner handles) touching a line
    for (let i = 0; i < N; i++)
        if (line[i])
            gray[i] = 0;
    for (const m of marks(gray, W, H)) {
        const thin = Math.min(m.width, m.height) <= 2, block = m.width <= 9 && m.height <= 9 && m.area >= 0.8 * m.width * m.height;
        if (!thin && !block)
            continue;
        let touch = m.x <= 1 || m.y <= 1 || m.x + m.width >= W - 1 || m.y + m.height >= H - 1;
        for (let y = Math.max(0, m.y - 2); !touch && y < Math.min(H, m.y + m.height + 2); y++)
            for (let x = Math.max(0, m.x - 2); x < Math.min(W, m.x + m.width + 2); x++)
                if (line[y * W + x])
                    touch = true;
        if (!touch)
            continue;
        for (let y = m.y; y < m.y + m.height; y++)
            for (let x = m.x; x < m.x + m.width; x++)
                gray[y * W + x] = 0;
    }
    return gray;
}
function marks(gray, W, H) {
    const seen = new Uint8Array(W * H);
    const stack = [];
    const out = [];
    for (let s = 0; s < W * H; s++) {
        if (seen[s] || gray[s] < MARK)
            continue;
        let x0 = W, x1 = 0, y0 = H, y1 = 0, area = 0;
        stack.push(s);
        seen[s] = 1;
        while (stack.length) {
            const i = stack.pop();
            area++;
            const x = i % W, y = (i - x) / W;
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= W || ny >= H)
                        continue;
                    const j = ny * W + nx;
                    if (!seen[j] && gray[j] >= MARK) {
                        seen[j] = 1;
                        stack.push(j);
                    }
                }
        }
        const width = x1 - x0 + 1, height = y1 - y0 + 1;
        if (width <= 60 && height <= 48)
            out.push({ x: x0, y: y0, width, height, area });
    }
    return out;
}
const grow = (g, a) => {
    const r = Math.max(g.x + g.width, a.x + a.width), b = Math.max(g.y + g.height, a.y + a.height);
    g.x = Math.min(g.x, a.x);
    g.y = Math.min(g.y, a.y);
    g.width = r - g.x;
    g.height = b - g.y;
};
function findInk(gray, W, H) {
    const parts = marks(gray, W, H).sort((a, b) => a.x - b.x);
    const groups = [];
    for (const a of parts.filter((q) => q.height >= 5)) {
        const g = groups.find((b) => {
            const tall = Math.max(a.height, b.height), small = Math.min(a.height, b.height);
            const over = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
            return over > 0.5 * small && tall < 2.2 * small && a.x - (b.x + b.width) <= Math.max(3, 0.6 * tall);
        });
        if (g)
            grow(g, a);
        else
            groups.push({ x: a.x, y: a.y, width: a.width, height: a.height });
    }
    // dots, commas and minus signs belong to the word next to them
    for (const a of parts.filter((q) => q.height < 5 && q.width <= 14)) {
        const g = groups.find((b) => a.y >= b.y - 1 && a.y <= b.y + b.height + 3 && a.x + a.width >= b.x - 5 && a.x <= b.x + b.width + 5);
        if (g)
            grow(g, a);
    }
    return groups.filter((g) => g.width >= 2 && g.height >= 6 && g.height <= 48);
}
/** One group, dark on white, enlarged to the size Tesseract reads best. */
async function inkCrop(gray, W, H, g) {
    const x = Math.max(0, g.x - 2), y = Math.max(0, g.y - 2);
    const width = Math.min(W - x, g.width + 4), height = Math.min(H - y, g.height + 4);
    const buf = Buffer.alloc(width * height);
    let max = 1;
    for (let r = 0; r < height; r++)
        for (let c = 0; c < width; c++) {
            const v = gray[(y + r) * W + x + c];
            buf[r * width + c] = v;
            if (v > max)
                max = v;
        }
    for (let i = 0; i < buf.length; i++)
        buf[i] = 255 - Math.round((buf[i] * 255) / max);
    const k = Math.max(1, Math.round(40 / height));
    return (0, sharp_1.default)(buf, { raw: { width, height, channels: 1 } })
        .resize(width * k, height * k, { kernel: 'cubic' })
        .extend({ top: 24, bottom: 24, left: 24, right: 24, background: '#ffffff' })
        .png()
        .toBuffer();
}
