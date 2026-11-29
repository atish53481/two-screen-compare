"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OcrUnavailableError = exports.OCR_ENGINE = void 0;
exports.ocrStatus = ocrStatus;
exports.shutdownOcr = shutdownOcr;
exports.removeRules = removeRules;
exports.invertDarkAreas = invertDarkAreas;
exports.binarize = binarize;
exports.mergePasses = mergePasses;
exports.dropEdgeGlyphs = dropEdgeGlyphs;
exports.findFilledBoxes = findFilledBoxes;
exports.ocrImage = ocrImage;
/**
 * Local OCR for the Two Screen Comparison tab (Data & Text scope).
 *
 * Tesseract (tesseract.js, WASM) runs inside this server process with the English model shipped in
 * node_modules/@tesseract.js-data/eng — no network, no third party. Screenshots are preprocessed for UI text:
 * grayscale, 2x upscale for small UI fonts, local inversion of dark areas (headers, buttons, dark mode), removal
 * of thin table rules/borders (which otherwise make Tesseract drop whole table rows), Sauvola binarization, plus a
 * second pass on the fully inverted image for light text on mid-tone backgrounds. Word boxes are returned in the
 * ORIGINAL image's pixels.
 *
 * Disable with QA_VISION_OCR=off. Override the model folder with QA_VISION_TESSDATA.
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const sharp_1 = __importDefault(require("sharp"));
const tesseract_js_1 = require("tesseract.js");
const screenshot_ink_1 = require("./screenshot-ink");
exports.OCR_ENGINE = 'Tesseract (tesseract.js, local, eng)';
const IDLE_MS = 60_000;
const JOB_TIMEOUT_MS = 45_000;
class OcrUnavailableError extends Error {
    constructor(message) {
        super(message);
        this.name = 'OcrUnavailableError';
    }
}
exports.OcrUnavailableError = OcrUnavailableError;
function langDir() {
    const rel = path_1.default.join('node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int');
    const candidates = [
        process.env.QA_VISION_TESSDATA,
        path_1.default.join(process.cwd(), rel),
        path_1.default.join(process.cwd(), 'qa-vision', rel),
        path_1.default.resolve(__dirname, '..', '..', rel), // engine-dist/engine -> qa-vision
        path_1.default.resolve(__dirname, '..', '..', '..', rel),
    ].filter((c) => !!c);
    for (const c of candidates) {
        try {
            if (fs_1.default.existsSync(path_1.default.join(c, 'eng.traineddata.gz')) || fs_1.default.existsSync(path_1.default.join(c, 'eng.traineddata')))
                return c;
        }
        catch {
            /* try next */
        }
    }
    return null;
}
/** Whether OCR can run on this server (no side effects). */
function ocrStatus() {
    if ((process.env.QA_VISION_OCR || '').toLowerCase() === 'off')
        return { available: false, engine: null, note: 'OCR disabled by QA_VISION_OCR=off.' };
    if (!langDir())
        return { available: false, engine: null, note: 'OCR model not found (npm install @tesseract.js-data/eng, or set QA_VISION_TESSDATA).' };
    return { available: true, engine: exports.OCR_ENGINE, note: 'Local OCR available; screenshots never leave this server.' };
}
let workerP = null;
let idleTimer = null;
let chain = Promise.resolve();
async function getWorker() {
    if (!workerP) {
        const dir = langDir();
        if (!dir)
            throw new OcrUnavailableError(ocrStatus().note);
        const gz = fs_1.default.existsSync(path_1.default.join(dir, 'eng.traineddata.gz'));
        workerP = (async () => {
            const w = await (0, tesseract_js_1.createWorker)('eng', 1, {
                langPath: dir,
                gzip: gz,
                cacheMethod: 'none', // never write model caches into the working directory
                logger: () => { },
                errorHandler: () => { },
            });
            await w.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1', classify_enable_learning: '0' }); // no learning: a result never depends on earlier images
            return w;
        })();
        workerP.catch(() => {
            workerP = null;
        });
    }
    return workerP;
}
/** Terminate the OCR worker (tests, shutdown). Safe to call when none is running. */
async function shutdownOcr() {
    if (idleTimer)
        clearTimeout(idleTimer);
    idleTimer = null;
    const p = workerP;
    workerP = null;
    if (p) {
        try {
            await (await p).terminate();
        }
        catch {
            /* already gone */
        }
    }
}
function touchIdle() {
    if (idleTimer)
        clearTimeout(idleTimer);
    idleTimer = setTimeout(() => void shutdownOcr(), IDLE_MS);
    idleTimer.unref();
}
/**
 * Whiten thin horizontal/vertical rules (table grid lines, card borders). A dark run longer than ~4% of the image
 * that is at most `thick` px thick is a rule, not a glyph; filled areas (buttons, badges) are kept because their
 * pixels a few px above/below are also dark.
 */
function removeRules(g, W, H, scale) {
    const dark = (i) => g[i] < 215;
    const thick = 3 * scale + 1;
    const minH = Math.max(40 * scale, W * 0.04);
    const minV = Math.max(30 * scale, H * 0.04);
    const kill = [];
    for (let y = 0; y < H; y++) {
        let s = -1;
        for (let x = 0; x <= W; x++) {
            const d = x < W && dark(y * W + x);
            if (d && s < 0)
                s = x;
            if (!d && s >= 0) {
                if (x - s >= minH)
                    for (let k = s; k < x; k++) {
                        const up = y - thick >= 0 && dark((y - thick) * W + k);
                        const down = y + thick < H && dark((y + thick) * W + k);
                        if (!(up && down))
                            kill.push(y * W + k);
                    }
                s = -1;
            }
        }
    }
    for (let x = 0; x < W; x++) {
        let s = -1;
        for (let y = 0; y <= H; y++) {
            const d = y < H && dark(y * W + x);
            if (d && s < 0)
                s = y;
            if (!d && s >= 0) {
                if (y - s >= minV)
                    for (let k = s; k < y; k++) {
                        const left = x - thick >= 0 && dark(k * W + x - thick);
                        const right = x + thick < W && dark(k * W + x + thick);
                        if (!(left && right))
                            kill.push(k * W + x);
                    }
                s = -1;
            }
        }
    }
    for (const i of kill)
        g[i] = 255;
}
/**
 * Light text on dark/colored areas (headers, buttons, badges) -> dark on light, which Tesseract reads far better.
 * A pixel is inverted when most pixels in the (2r+1)^2 window around it are dark (window counts via an integral
 * image, O(pixels)).
 */
function invertDarkAreas(g, W, H, r) {
    const I = new Uint32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
        let row = 0;
        for (let x = 0; x < W; x++) {
            row += g[y * W + x] < 128 ? 1 : 0;
            I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
        }
    }
    const frac = (x, y, rr) => {
        const y0 = Math.max(0, y - rr), y1 = Math.min(H, y + rr + 1), x0 = Math.max(0, x - rr), x1 = Math.min(W, x + rr + 1);
        return (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    };
    // two scales: the small window catches buttons/badges, the large one keeps big bold glyphs inside a dark header
    // from being split (their thick strokes make a small window look "light")
    const big = r * 3;
    const flip = new Uint8Array(W * H);
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
            if (frac(x, y, r) > 0.6 || frac(x, y, big) > 0.55)
                flip[y * W + x] = 1;
    for (let i = 0; i < W * H; i++)
        if (flip[i])
            g[i] = 255 - g[i];
}
/**
 * Sauvola local binarization: text black, any background (white, grey header, tinted card) white. Global
 * thresholds lose mid-grey areas; this keeps them readable.
 */
function binarize(g, W, H, r, k = 0.2) {
    const S = new Float64Array((W + 1) * (H + 1));
    const Q = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
        let rs = 0, rq = 0;
        for (let x = 0; x < W; x++) {
            const v = g[y * W + x];
            rs += v;
            rq += v * v;
            S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + rs;
            Q[(y + 1) * (W + 1) + x + 1] = Q[y * (W + 1) + x + 1] + rq;
        }
    }
    const out = Buffer.alloc(W * H);
    for (let y = 0; y < H; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
        for (let x = 0; x < W; x++) {
            const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
            const n = (x1 - x0) * (y1 - y0);
            const a = y1 * (W + 1) + x1, b = y0 * (W + 1) + x1, c = y1 * (W + 1) + x0, d = y0 * (W + 1) + x0;
            const m = (S[a] - S[b] - S[c] + S[d]) / n;
            const sd = Math.sqrt(Math.max(0, (Q[a] - Q[b] - Q[c] + Q[d]) / n - m * m));
            const t = m * (1 + k * (sd / 128 - 1));
            out[y * W + x] = g[y * W + x] < t ? 0 : 255;
        }
    }
    out.copy(g);
}
/** Checkbox/radio outlines and table bars that OCR reads as "[J", "[]", "(J", "|": not text. */
function isGlyphNoise(text, conf) {
    if (/^[\[\](){}|]+[A-Za-z0-9]?$|^[A-Za-z0-9]?[\[\](){}|]+$/.test(text))
        return true;
    if (conf < 10)
        return true; // Tesseract's "I saw something" placeholder readings
    return text.length <= 2 && conf < 60;
}
/**
 * Contrast against the local background, in any color: text becomes dark on white whatever the theme (white on a
 * green button, green on black, tinted banners). The background is a median filter wider than any glyph stroke.
 */
async function contrastRendering(img, scale) {
    const W = img.width, H = img.height, N = W * H;
    const rgb = Buffer.alloc(N * 3);
    for (let i = 0; i < N; i++)
        for (let c = 0; c < 3; c++)
            rgb[i * 3 + c] = img.data[i * 4 + c];
    const bg = await (0, screenshot_ink_1.localBackground)(rgb, W, H, scale === 1 ? 61 : 41);
    const g = Buffer.alloc(N);
    for (let i = 0; i < N; i++) {
        let d = 0;
        for (let c = 0; c < 3; c++)
            d = Math.max(d, Math.abs(rgb[i * 3 + c] - bg[i * 3 + c]));
        g[i] = 255 - Math.min(255, Math.round(d * 1.6));
    }
    const b = await (0, sharp_1.default)(g, { raw: { width: W, height: H, channels: 1 } }).resize(W * scale, H * scale, { kernel: 'lanczos3' }).toColourspace('b-w').raw().toBuffer();
    removeRules(b, W * scale, H * scale, scale);
    return (0, sharp_1.default)(b, { raw: { width: W * scale, height: H * scale, channels: 1 } }).png().toBuffer();
}
/**
 * Three renderings; the third is contrastRendering() above. The first two are binarized: (1) the main pass with dark areas locally inverted (reads dark headers, colored buttons
 * and dark mode), and (2) the fully inverted image, which catches light text on mid-tone backgrounds such as a
 * greyed-out button. Each pass removes thin rules and applies Sauvola binarization.
 */
async function preprocess(img) {
    const scale = img.width < 1600 && img.width * img.height * 4 <= 16_777_216 ? 2 : 1;
    const W = img.width * scale, H = img.height * scale;
    const { data, info } = await (0, sharp_1.default)(img.data, { raw: { width: img.width, height: img.height, channels: 4 } })
        .removeAlpha()
        .toColourspace('b-w')
        .resize(W, H, { kernel: 'lanczos3' })
        .raw()
        .toBuffer({ resolveWithObject: true });
    let g = data;
    if (info.channels !== 1) {
        g = Buffer.alloc(W * H);
        for (let i = 0; i < W * H; i++)
            g[i] = data[i * info.channels];
    }
    const inv = Buffer.alloc(g.length);
    for (let i = 0; i < g.length; i++)
        inv[i] = 255 - g[i];
    const finish = async (b) => {
        removeRules(b, W, H, scale);
        binarize(b, W, H, 15 * scale);
        return (0, sharp_1.default)(b, { raw: { width: W, height: H, channels: 1 } }).png().toBuffer();
    };
    const normal = Buffer.from(g);
    invertDarkAreas(normal, W, H, 10 * scale); // dark headers/buttons/dark mode -> dark text on light
    return { normal: await finish(normal), inverted: await finish(inv), contrast: await contrastRendering(img, scale), scale };
}
const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const i = ix * iy;
    return i / Math.max(1, a.width * a.height + b.width * b.height - i);
};
/** Intersection over the smaller box. */
const contain = (a, b) => {
    const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    return (ix * iy) / Math.max(1, Math.min(a.width * a.height, b.width * b.height));
};
/** Merge the two passes: per overlapping word keep the more confident reading; the inverted pass only adds
 *  confidently read words (it sees white page areas as dark blocks and can hallucinate in them). */
function mergePasses(normal, inverted, minAddConf = 75, minReplaceConf = 0) {
    const all = normal.flatMap((l) => l.words);
    const out = normal.map((l) => ({ words: [...l.words] }));
    for (const l of inverted) {
        const add = [];
        for (const w of l.words) {
            // overlap measured as containment, so one garbled word spanning two real words still clashes with both
            const clash = all.filter((n) => iou(n.bbox, w.bbox) > 0.2 || contain(n.bbox, w.bbox) > 0.5);
            if (!clash.length) {
                if (w.conf >= minAddConf)
                    add.push(w);
                continue;
            }
            if (w.conf >= minReplaceConf && clash.every((n) => w.conf > n.conf + 5)) {
                for (const line of out)
                    line.words = line.words.filter((n) => !clash.includes(n));
                add.push(w);
            }
        }
        if (add.length) {
            out.push({ words: add });
            all.push(...add);
        }
    }
    return out.filter((l) => l.words.length);
}
/**
 * The contrast pass also sees outlines: rounded corners and icons come out as lone "J", "r", "hd". Keep runs of close
 * words that contain a real word or number, without one-letter words at their ends.
 */
function dropEdgeGlyphs(lines) {
    const strong = (w) => /\p{L}{3}/u.test(w.text) || (/\d/.test(w.text) && w.text.length >= 2 && w.conf >= 88);
    const out = [];
    for (const l of lines) {
        let run = [];
        const flush = () => {
            while (run.length && /^\p{L}$/u.test(run[0].text) && !/^[AI]$/.test(run[0].text))
                run.shift();
            while (run.length && /^\p{L}$/u.test(run[run.length - 1].text))
                run.pop();
            if (run.some(strong))
                out.push({ words: run });
            run = [];
        };
        for (const w of l.words) {
            const p = run[run.length - 1];
            if (p && w.bbox.x - (p.bbox.x + p.bbox.width) > 1.2 * Math.max(p.bbox.height, w.bbox.height))
                flush();
            run.push(w);
        }
        flush();
    }
    return out;
}
/** Solid filled boxes the size of a button, badge or chip (smooth fill, gradients included). */
function findFilledBoxes(img) {
    const W = img.width, H = img.height, d = img.data;
    const seen = new Uint8Array(W * H);
    const stack = new Int32Array(W * H);
    const close = (i, j) => Math.abs(d[i * 4] - d[j * 4]) + Math.abs(d[i * 4 + 1] - d[j * 4 + 1]) + Math.abs(d[i * 4 + 2] - d[j * 4 + 2]) <= 6;
    const out = [];
    for (let s = 0; s < W * H; s++) {
        if (seen[s])
            continue;
        let n = 0, area = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
        stack[n++] = s;
        seen[s] = 1;
        while (n) {
            const i = stack[--n];
            const x = i % W, y = (i - x) / W;
            area++;
            if (x < x0)
                x0 = x;
            if (x > x1)
                x1 = x;
            if (y < y0)
                y0 = y;
            if (y > y1)
                y1 = y;
            if (x > 0 && !seen[i - 1] && close(i, i - 1)) {
                seen[i - 1] = 1;
                stack[n++] = i - 1;
            }
            if (x < W - 1 && !seen[i + 1] && close(i, i + 1)) {
                seen[i + 1] = 1;
                stack[n++] = i + 1;
            }
            if (y > 0 && !seen[i - W] && close(i, i - W)) {
                seen[i - W] = 1;
                stack[n++] = i - W;
            }
            if (y < H - 1 && !seen[i + W] && close(i, i + W)) {
                seen[i + W] = 1;
                stack[n++] = i + W;
            }
        }
        const w = x1 - x0 + 1, h = y1 - y0 + 1;
        if (h >= 16 && h <= 160 && w >= 36 && w >= h && w <= 900 && area >= 0.5 * w * h && area < 0.99 * w * h)
            out.push({ x: x0, y: y0, width: w, height: h });
    }
    return out.sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 40);
}
/** Text on filled boxes the page passes did not read, one crop at a time. */
async function readFilledBoxes(img, worker, known, deadline) {
    const words = known.flatMap((l) => l.words).filter((w) => w.conf >= 70);
    const out = [];
    const todo = findFilledBoxes(img).filter((b) => !words.some((w) => contain(w.bbox, b) > 0.5));
    if (!todo.length)
        return out;
    await worker.setParameters({ tessedit_pageseg_mode: '7' });
    try {
        for (const b of todo) {
            if (Date.now() > deadline - 5000)
                break;
            const px = Math.min(Math.round(b.height * 0.25), Math.floor(b.width / 5)), py = Math.min(4, Math.floor(b.height / 6));
            const left = b.x + px, top = b.y + py, width = b.width - 2 * px, height = b.height - 2 * py;
            if (width < 12 || height < 10)
                continue;
            // distance from the fill color: text black on white whatever the colors
            const hist = new Map();
            const at = (x, y) => ((top + y) * img.width + left + x) * 4;
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++) {
                    const i = at(x, y);
                    const k = ((img.data[i] >> 3) << 10) | ((img.data[i + 1] >> 3) << 5) | (img.data[i + 2] >> 3);
                    hist.set(k, (hist.get(k) || 0) + 1);
                }
            const fill = [...hist].sort((p, q) => q[1] - p[1])[0][0];
            const f = [((fill >> 10) & 31) * 8 + 4, ((fill >> 5) & 31) * 8 + 4, (fill & 31) * 8 + 4];
            const g = Buffer.alloc(width * height);
            let max = 1;
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++) {
                    const i = at(x, y);
                    const v = Math.max(Math.abs(img.data[i] - f[0]), Math.abs(img.data[i + 1] - f[1]), Math.abs(img.data[i + 2] - f[2]));
                    g[y * width + x] = v;
                    if (v > max)
                        max = v;
                }
            if (max < 24)
                continue; // nothing drawn on it
            for (let i = 0; i < g.length; i++)
                g[i] = 255 - Math.round((g[i] * 255) / max);
            const k = height < 60 ? 3 : 2, pad = 20;
            const png = await (0, sharp_1.default)(g, { raw: { width, height, channels: 1 } })
                .resize(width * k, height * k, { kernel: 'lanczos3' })
                .extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#ffffff' })
                .png()
                .toBuffer();
            const data = (await worker.recognize(png, {}, { blocks: true })).data;
            for (const l of dropEdgeGlyphs(toLines(data, 1))) {
                if (!l.words.every((w) => w.conf >= 80))
                    continue;
                out.push({
                    words: l.words.map((w) => ({
                        ...w,
                        bbox: {
                            x: left + Math.max(0, Math.round((w.bbox.x - pad) / k)),
                            y: top + Math.max(0, Math.round((w.bbox.y - pad) / k)),
                            width: Math.max(1, Math.round(w.bbox.width / k)),
                            height: Math.max(1, Math.round(w.bbox.height / k)),
                        },
                    })),
                });
            }
        }
    }
    finally {
        await worker.setParameters({ tessedit_pageseg_mode: '3' });
    }
    return out;
}
/**
 * The colors around a mark differ: it is the edge of a filled shape. Each corner's color is the median along a short
 * outward diagonal, so a thin grid line or frame next to a character is not an edge.
 */
function onEdge(img, g) {
    const color = (x0, y0, sx, sy) => {
        const px = [];
        for (let d = 2; d <= 10; d++) {
            const x = x0 + sx * d, y = y0 + sy * d;
            if (x >= 0 && y >= 0 && x < img.width && y < img.height)
                px.push((y * img.width + x) * 4);
        }
        if (px.length < 5)
            return null; // cut off by the image edge
        return [0, 1, 2].map((k) => px.map((i) => img.data[i + k]).sort((a, b) => a - b)[px.length >> 1]);
    };
    const r = g.x + g.width - 1, b = g.y + g.height - 1;
    const cs = [color(g.x, g.y, -1, -1), color(r, g.y, 1, -1), color(g.x, b, -1, 1), color(r, b, 1, 1)].filter((q) => !!q);
    return cs.some((p) => cs.some((q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > 40));
}
/** Barely legible readings lying on top of clearly read words. */
function dropGhosts(lines) {
    const clear = lines.flatMap((l) => l.words).filter((w) => w.conf >= 80);
    return lines
        .map((l) => ({ words: l.words.filter((w) => w.conf >= 40 || !clear.some((q) => contain(q.bbox, w.bbox) > 0.5)) }))
        .filter((l) => l.words.length);
}
const MAX_INK = 150;
/** Read the marks the other passes skipped, one crop at a time. Two segmentation modes must agree: icons do not. */
async function readInk(img, worker, known, deadline) {
    const words = known.flatMap((l) => l.words);
    const W = img.width, H = img.height;
    const gray = await (0, screenshot_ink_1.inkMap)(img);
    const todo = (0, screenshot_ink_1.findInk)(gray, W, H).filter((g) => !words.some((w) => contain(w.bbox, g) > 0.3));
    const lines = [], unread = todo.slice(MAX_INK);
    const read = async (png, psm) => {
        await worker.setParameters({ tessedit_pageseg_mode: psm });
        const d = (await worker.recognize(png, {}, { blocks: true })).data;
        const ws = (d.blocks || []).flatMap((b) => b.paragraphs.flatMap((q) => q.lines.flatMap((l) => l.words)));
        const text = ws.map((w) => w.text.trim()).join('');
        // a lone l/I/| or O is a digit far more often than a letter
        return { text: text.length === 1 ? text.replace(/[lI|!]/, '1').replace(/[Oo]/, '0') : text, conf: ws.length ? Math.min(...ws.map((w) => w.confidence)) : 0 };
    };
    try {
        for (const g of todo.slice(0, MAX_INK)) {
            if (Date.now() > deadline - 4000) {
                unread.push(g);
                continue;
            }
            const png = await (0, screenshot_ink_1.inkCrop)(gray, W, H, g);
            const a = await read(png, '7');
            const b = await read(png, g.width < 1.1 * g.height ? '10' : '8');
            const conf = Math.round(Math.max(a.conf, b.conf));
            // not characters: corners of filled shapes ("J", "4") and square outlines such as a checkbox ("0")
            if (a.text.length === 1 && (onEdge(img, g) || (/[\d]/.test(a.text) && g.width >= 0.9 * g.height)))
                continue;
            const wordLike = /^[-+(]?[$€£₹]?[\p{L}\p{N}][\p{L}\p{N}.,:%/)-]*$/u.test(a.text);
            if (a.text === b.text && wordLike && conf >= (/\d/.test(a.text) ? 60 : 85))
                lines.push({ words: [{ text: a.text, conf: Math.min(100, conf), bbox: g }] });
            else
                unread.push(g);
        }
    }
    finally {
        await worker.setParameters({ tessedit_pageseg_mode: '3' });
    }
    return { lines, unread };
}
/** Read visible text with word boxes (original-image pixels). Throws OcrUnavailableError or a timeout error. */
async function ocrImage(img) {
    const st = ocrStatus();
    if (!st.available)
        throw new OcrUnavailableError(st.note);
    const run = async () => {
        const t0 = Date.now();
        const { normal, inverted, contrast, scale } = await preprocess(img);
        const worker = await getWorker();
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`OCR timed out after ${JOB_TIMEOUT_MS / 1000}s`)), JOB_TIMEOUT_MS);
        });
        let dn, di, dc;
        try {
            const both = (async () => {
                const a = (await worker.recognize(normal, {}, { blocks: true })).data;
                const b = (await worker.recognize(inverted, {}, { blocks: true })).data;
                await worker.setParameters({ tessedit_pageseg_mode: '11' }); // sparse: finds isolated values in cards/badges
                const c = (await worker.recognize(contrast, {}, { blocks: true })).data;
                await worker.setParameters({ tessedit_pageseg_mode: '3' });
                return [a, b, c];
            })();
            [dn, di, dc] = await Promise.race([both, timeout]);
        }
        catch (e) {
            await shutdownOcr(); // a stuck worker is replaced on the next call
            throw e;
        }
        finally {
            if (timer)
                clearTimeout(timer);
            touchIdle();
        }
        let lines = mergePasses(mergePasses(toLines(dn, scale), toLines(di, scale)), dropEdgeGlyphs(toLines(dc, scale)), 80, 80);
        const filled = await readFilledBoxes(img, worker, lines, t0 + JOB_TIMEOUT_MS);
        if (filled.length)
            lines = mergePasses(lines, filled, 80, 80);
        const ink = await readInk(img, worker, lines, t0 + JOB_TIMEOUT_MS);
        lines = dropGhosts([...lines, ...ink.lines]);
        return { lines, width: img.width, height: img.height, durationMs: Date.now() - t0, unread: ink.unread };
    };
    // one job at a time on the shared worker
    const p = chain.then(run, run);
    chain = p.catch(() => undefined);
    return p;
}
function toLines(data, scale) {
    const lines = [];
    for (const b of data.blocks || [])
        for (const p of b.paragraphs || [])
            for (const l of p.lines || []) {
                const words = [];
                const ws = l.words || [];
                for (let k = 0; k < ws.length; k++) {
                    const w = ws[k];
                    let text = String(w.text || '').trim();
                    // a button/badge edge read as an unbalanced bracket: "(Add" -> "Add" (balanced "(1,250)" is kept)
                    if (/^[(\[{]/.test(text) && !/[)\]}]/.test(text))
                        text = text.slice(1);
                    if (/[)\]}]$/.test(text) && !/[(\[{]/.test(text))
                        text = text.slice(0, -1);
                    if (!text || !/[\p{L}\p{N}]/u.test(text))
                        continue; // table bars, bullets, stray punctuation
                    if (isGlyphNoise(text, w.confidence))
                        continue;
                    // an empty checkbox/radio read as "O"/"0"/"o" right before a label
                    const bw = w.bbox.x1 - w.bbox.x0, bh = w.bbox.y1 - w.bbox.y0;
                    if (k === 0 && ws.length > 1 && /^[OoQ0D]$/.test(text) && bw / Math.max(1, bh) > 0.75 && bw / Math.max(1, bh) < 1.35)
                        continue;
                    const x = Math.max(0, Math.floor(w.bbox.x0 / scale)), y = Math.max(0, Math.floor(w.bbox.y0 / scale));
                    words.push({
                        text,
                        conf: Math.max(0, Math.min(100, Math.round(w.confidence))),
                        bbox: { x, y, width: Math.max(1, Math.ceil(w.bbox.x1 / scale) - x), height: Math.max(1, Math.ceil(w.bbox.y1 / scale) - y) },
                    });
                }
                if (words.length)
                    lines.push({ words });
            }
    return lines;
}
