/**
 * Data-first comparison of the visible text in two screenshots (Data & Text scope). Pure: input is OCR words with
 * boxes, output is matched items and data findings. No image access, so it is unit-testable with synthetic words.
 *
 * 1. Words -> visual rows (lines at the same height) -> cells/segments (split at wide gaps); "Label: value" split.
 * 2. Each segment gets a field name: its own "Label:" or the label/column header above it in the same block.
 * 3. Ignore rules: words inside ignore regions and segments whose text/label/field matches an ignored field.
 * 4. Rows are matched DEV<->PROD by CONTENT (cell overlap, stable row key such as an ID), not by position, so a
 *    different sort order or scroll offset does not pair unrelated records. Rows that changed completely are paired
 *    positionally only between already-matched neighbours.
 * 5. Inside matched rows, cells are aligned (LCS on equal values), the rest paired by field/column; each pair is
 *    compared with safe normalization (numbers, currencies, percentages, dates, case/whitespace) or strictly.
 * 6. Low OCR confidence -> "uncertain" (needs review), never a claimed mismatch or match.
 */
import type { ShotRect, ShotTextOptions, ShotValueType } from './screenshot-types';
import type { OcrLine, OcrWord } from './screenshot-ocr';
import { devToProd, prodToDev, type ShotTransform } from './screenshot-align';
import { matchReflowed, textTokens, type Run } from './screenshot-reflow';

export interface Seg {
  text: string;
  label: string | null;
  value: string;
  words: OcrWord[];
  bbox: ShotRect;
  conf: number;
  field: string | null;
  /** Ends with ':' and labels the next cell. */
  labelOnly: boolean;
}
export interface Row {
  segs: Seg[];
  bbox: ShotRect;
  key: string | null;
}

export interface DataItem {
  kind: 'mismatch' | 'uncertain' | 'missing-in-dev' | 'extra-in-dev';
  valueType: ShotValueType;
  field: string | null;
  section: string | null;
  devValue: string | null;
  prodValue: string | null;
  devBox: ShotRect | null;
  prodBox: ShotRect | null;
  /** 0..1, from OCR word confidence */
  confidence: number;
  /** A whole row/record is missing or extra. */
  record: boolean;
  explanation: string;
}

export interface DataSide {
  lines: OcrLine[];
  width: number;
  height: number;
}

export interface DataDiffInput {
  dev: DataSide;
  prod: DataSide;
  opts: ShotTextOptions;
  /** Ignore regions in each image's own pixels (same order as the user's rules). */
  ignoreDev?: ShotRect[];
  ignoreProd?: ShotRect[];
  /** True when the pixels at these boxes did not change (aligned pixel diff): differing readings are OCR noise. */
  pixelUnchanged?: (devBox: ShotRect | null, prodBox: ShotRect | null) => boolean;
  /** DEV px -> PROD px when the screenshots could be aligned by landmarks (scroll offset, zoom). */
  transform?: ShotTransform | null;
}

export interface DataDiffResult {
  items: DataItem[];
  matched: number;
  noiseSuppressed: number;
  devItems: number;
  prodItems: number;
  ignoredFields: Array<{ rule: string; devItems: string[]; prodItems: string[] }>;
  /** Words removed per ignore region (index = rule index). */
  ignoredByRegion: number[];
  /** Boxes of text excluded by ignored-field rules (pixel findings there are suppressed too). */
  ignoredBoxes: { dev: ShotRect[]; prod: ShotRect[] };
  /** Median OCR word confidence per side (0-100) and whether the side is treated as unreadable (low median
   *  confidence, or far fewer readable words than the other side while not cleanly read). */
  quality: { dev: number; prod: number; devUnreadable: boolean; prodUnreadable: boolean };
  /** Single-side text fragments below 40% confidence that were not reported (counted for transparency). */
  lowConfFragments: number;
  /** Segments per side, after ignore rules (for overlap checks with pixel findings). */
  devSegs: Seg[];
  prodSegs: Seg[];
}

// ---------------------------------------------------------------- geometry

function union(rs: ShotRect[]): ShotRect {
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y));
  return { x, y, width: Math.max(...rs.map((r) => r.x + r.width)) - x, height: Math.max(...rs.map((r) => r.y + r.height)) - y };
}
function median(ns: number[]): number {
  if (!ns.length) return 0;
  const s = [...ns].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
const xOverlap = (a: ShotRect, b: ShotRect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
const inside = (r: ShotRect, px: number, py: number) => px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;

// ---------------------------------------------------------------- text normalization

const CURRENCY: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '¥': 'JPY', rs: 'INR', 'rs.': 'INR' };
const CODES = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'CAD', 'AUD', 'CHF', 'CNY', 'SGD', 'AED'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function clean(s: string): string {
  return s.normalize('NFKC').replace(/[−–—]/g, '-').replace(/\s+/g, ' ').trim();
}

export function normText(s: string, caseSensitive = false): string {
  const t = clean(s).replace(/[.,;:]+$/, '');
  return caseSensitive ? t : t.toLowerCase();
}

/** Parse a localized number: "1,250.50", "1.250,50", "1,25,000", "(1,250)", "-12". Returns null when not a number. */
export function parseNumber(raw: string, locale: ShotTextOptions['numberLocale'] = 'auto'): number | null {
  let s = clean(raw).replace(/\s/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/^[-+]/.test(s)) { neg = s[0] === '-'; s = s.slice(1); }
  if (!/^\d[\d.,]*$/.test(s) || /[.,]{2}/.test(s)) return null;
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  let n: number;
  if (locale === 'us') n = /^[\d,]+(\.\d*)?$/.test(s) ? Number(s.replace(/,/g, '')) : NaN;
  else if (locale === 'eu') n = /^[\d.]+(,\d*)?$/.test(s) ? Number(s.replace(/\./g, '').replace(',', '.')) : NaN;
  else if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    n = Number(s.split(thou).join('').replace(dec, '.'));
  } else if (lastComma >= 0) {
    // thousands (1,250,000) or Indian grouping (1,25,000); otherwise a decimal comma
    n = /^\d{1,3}(,\d{3})+$/.test(s) || /^\d{1,2}(,\d{2})+,\d{3}$/.test(s) ? Number(s.replace(/,/g, '')) : Number(s.replace(',', '.'));
  } else if (lastDot >= 0) {
    n = /^\d{1,3}(\.\d{3}){2,}$/.test(s) ? Number(s.replace(/\./g, '')) : Number(s);
  } else n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

export interface ParsedValue {
  type: ShotValueType;
  num?: number;
  unit?: string;
  iso?: string;
  /** Seconds since midnight, when a time is visible. */
  time?: number;
  tz?: string;
}

function isoDate(y: number, m: number, d: number): string | undefined {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return undefined;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const TIME_RE = /(?:^|[T,\s]\s*)(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s?([AP])\.?M\.?)?(?:\s?(Z|UTC|GMT|[A-Z]{2,4}T|[+-]\d{2}:?\d{2}))?$/i;

/** Dates, times and both. `iso`/`time` stay undefined when the visible text is ambiguous (compared as text then). */
function parseDate(s: string, order: ShotTextOptions['dateOrder']): ParsedValue | null {
  let time: number | undefined, tz: string | undefined;
  let rest = s;
  const t = s.match(TIME_RE);
  if (t) {
    let h = +t[1];
    if (t[4]) h = (h % 12) + (/p/i.test(t[4]) ? 12 : 0);
    if (h > 24 || +t[2] > 59) return null;
    time = h * 3600 + +t[2] * 60 + +(t[3] || 0);
    tz = t[5]?.toUpperCase();
    rest = s.slice(0, t.index).replace(/[,\s]+$/, '');
    if (!rest) return { type: 'date', time, tz };
  }
  const month = (w: string) => MONTHS.indexOf(w.slice(0, 3).toLowerCase()) + 1;
  let iso: string | undefined;
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) iso = isoDate(+m[1], +m[2], +m[3]);
  else if ((m = rest.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/)) && month(m[1])) iso = isoDate(+m[3], month(m[1]), +m[2]);
  else if ((m = rest.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4})$/)) && month(m[2])) iso = isoDate(+m[3], month(m[2]), +m[1]);
  else if ((m = rest.match(/^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})$/))) {
    const a = +m[1], b = +m[3];
    const use = a > 12 ? 'dmy' : b > 12 ? 'mdy' : order;
    if (use === 'auto') return { type: 'date' }; // day/month order is ambiguous
    iso = use === 'dmy' ? isoDate(+m[4], b, a) : isoDate(+m[4], a, b);
  } else return null;
  return iso ? { type: 'date', iso, time, tz } : { type: 'date' };
}

type ParseOpts = Partial<Pick<ShotTextOptions, 'dateOrder' | 'numberLocale'>>;

export function parseValue(raw: string, opts: ParseOpts = {}): ParsedValue {
  const s = clean(raw);
  if (!s) return { type: 'text' };
  const loc = opts.numberLocale || 'auto';
  const date = parseDate(s, opts.dateOrder || 'auto');
  if (date) return date;
  // signed currency: "-$12.00" and "($12.00)" -> "$-12.00"
  const signed = s
    .replace(/^([-+])\s?([$€£₹¥]|rs\.?|[A-Za-z]{3})\s?(?=\d)/i, '$2$1')
    .replace(/^\(([$€£₹¥]|rs\.?|[A-Za-z]{3})\s?(\d[\d.,]*)\)$/i, '$1-$2');
  // currency: symbol/code before or after the amount
  let m = signed.match(/^([$€£₹¥]|rs\.?|[A-Z]{3})\s?([-+(]?[\d][\d.,]*\)?)$/i) || null;
  if (m && (CURRENCY[m[1].toLowerCase()] || CURRENCY[m[1]] || CODES.includes(m[1].toUpperCase()))) {
    const n = parseNumber(m[2], loc);
    if (n !== null) return { type: 'currency', num: n, unit: CURRENCY[m[1]] || CURRENCY[m[1].toLowerCase()] || m[1].toUpperCase() };
  }
  m = s.match(/^([-+(]?[\d][\d.,]*\)?)\s?([$€£₹¥]|[A-Z]{3})$/i);
  if (m && (CURRENCY[m[2]] || CODES.includes(m[2].toUpperCase()))) {
    const n = parseNumber(m[1], loc);
    if (n !== null) return { type: 'currency', num: n, unit: CURRENCY[m[2]] || m[2].toUpperCase() };
  }
  m = s.match(/^([-+]?[\d][\d.,]*)\s?%$/);
  if (m) {
    const n = parseNumber(m[1], loc);
    if (n !== null) return { type: 'percent', num: n };
  }
  if (/^0\d+$/.test(s)) return { type: 'identifier' }; // leading zeros are meaningful: never a number
  const n = parseNumber(s, loc);
  if (n !== null) return { type: 'number', num: n };
  // identifiers: INV-101, #12345, AB12CD, user_42
  if (/^#\d+$/.test(s) || /^[A-Za-z][\w-]*\d[\w-]*$/.test(s)) return { type: 'identifier' };
  return { type: 'text' };
}

const NUMERIC: ShotValueType[] = ['number', 'currency', 'percent'];
const ID_FIELD_RE = /\b(ids?|uuid|guid|sku|ref|reference)\b|\b(order|invoice|transaction|account|ticket|tracking|customer|case|policy|po)\s*(no\b|number|num\b|#)/i;
const isIdField = (field?: string | null) => !!field && ID_FIELD_RE.test(field);

function identifiersEqual(a: string, b: string, opts: ShotTextOptions): boolean {
  // whitespace inside an ID is OCR spacing noise; everything else must match
  const n = (s: string) => clean(s).replace(/[.,;:]+$/, '').replace(/\s/g, '');
  return opts.identifierMatching === 'normalized' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}

/** Minutes from UTC for zones that state their offset; null for named zones (EST...), which are compared by name. */
function tzOffset(tz: string): number | null {
  if (['Z', 'UTC', 'GMT'].includes(tz)) return 0;
  const m = tz.match(/^([+-])(\d{2}):?(\d{2})$/);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : null;
}

function datesEqual(a: ParsedValue, b: ParsedValue): boolean {
  if (!!a.iso !== !!b.iso || (a.time === undefined) !== (b.time === undefined) || !!a.tz !== !!b.tz) return false;
  if (a.tz && b.tz && a.tz !== b.tz) {
    const oa = tzOffset(a.tz), ob = tzOffset(b.tz);
    if (oa === null || ob === null) return false;
    const instant = (p: ParsedValue, o: number) => (p.iso ? Date.parse(`${p.iso}T00:00:00Z`) / 1000 : 0) + (p.time || 0) - o * 60;
    return instant(a, oa) === instant(b, ob);
  }
  return a.iso === b.iso && a.time === b.time;
}

/** `field`: the visible label/column, so numeric IDs ("Order ID") are compared as IDs, not numbers. */
export function valuesEqual(a: string, b: string, opts: ShotTextOptions, field?: string | null): boolean {
  if (opts.matching === 'strict') {
    const ca = clean(a), cb = clean(b);
    return opts.caseSensitive ? ca === cb : ca.toLowerCase() === cb.toLowerCase();
  }
  const pa = parseValue(a, opts), pb = parseValue(b, opts);
  const idLike = (p: ParsedValue) => p.type === 'number' || p.type === 'identifier';
  if (pa.type === 'identifier' || pb.type === 'identifier' || (isIdField(field) && (idLike(pa) || idLike(pb)))) return identifiersEqual(a, b, opts);
  if (NUMERIC.includes(pa.type) && NUMERIC.includes(pb.type)) {
    if ((pa.type === 'percent') !== (pb.type === 'percent')) return false;
    if (pa.unit && pb.unit && pa.unit !== pb.unit) return false;
    if ((pa.type === 'currency') !== (pb.type === 'currency') && (pa.unit || pb.unit)) return false;
    return Math.abs((pa.num as number) - (pb.num as number)) <= Math.max(0, opts.numericTolerance) + 1e-9;
  }
  const known = (p: ParsedValue) => p.type === 'date' && (p.iso !== undefined || p.time !== undefined);
  if (known(pa) && known(pb)) return datesEqual(pa, pb);
  const na = normText(a, opts.caseSensitive), nb = normText(b, opts.caseSensitive);
  if (na === nb) return true;
  // OCR word-spacing noise ("AddUser" / "Add User") is not a visible data difference; numbers never get here
  if (na.replace(/\s/g, '') === nb.replace(/\s/g, '')) return true;
  // look-alike letters (UI/Ul) and edge punctuation depend on the font, not on the data; signs and symbols count
  if (/[-+$€£₹¥%#]/.test(a + b)) return false;
  const ta = textTokens(a, opts.caseSensitive);
  return ta.length > 0 && ta.join(' ') === textTokens(b, opts.caseSensitive).join(' ');
}

// ---------------------------------------------------------------- rows and segments

const LABEL_RE = /^([^\d:]{1,40}?)\s*:\s*(.+)$/;
const hasDigit = (s: string) => /\d/.test(s);

function makeSeg(words: OcrWord[]): Seg {
  const text = words.map((w) => w.text).join(' ');
  const m = text.match(LABEL_RE);
  const labeled = m && /\p{L}/u.test(m[1]);
  return {
    text,
    label: labeled ? clean(m![1]) : null,
    value: labeled ? clean(m![2]) : text,
    words,
    bbox: union(words.map((w) => w.bbox)),
    conf: Math.min(...words.map((w) => w.conf)),
    field: null,
    labelOnly: /:$/.test(text) && !hasDigit(text),
  };
}

/** Group OCR lines into visual rows and split rows into cells at wide gaps. */
export function buildRows(lines: OcrLine[]): Row[] {
  const allH = median(lines.flatMap((l) => l.words.map((w) => w.bbox.height))) || 10;
  // merge lines at the same height (Tesseract emits separate cards/columns as separate blocks)
  const sorted = lines
    .filter((l) => l.words.length)
    .map((l) => ({ words: [...l.words].sort((a, b) => a.bbox.x - b.bbox.x), box: union(l.words.map((w) => w.bbox)) }))
    .sort((a, b) => a.box.y + a.box.height / 2 - (b.box.y + b.box.height / 2));
  const groups: Array<{ words: OcrWord[]; box: ShotRect }> = [];
  for (const l of sorted) {
    // text of a dialog and of the page behind it are never one row
    let g: (typeof groups)[number] | undefined = groups[groups.length - 1];
    if (l.words[0].layer !== undefined) g = groups.filter((q) => q.words[0].layer === l.words[0].layer).pop();
    const cy = l.box.y + l.box.height / 2;
    if (g && Math.abs(cy - (g.box.y + g.box.height / 2)) < Math.max(4, Math.min(l.box.height, g.box.height) * 0.45)) {
      g.words.push(...l.words);
      g.box = union([g.box, l.box]);
    } else groups.push({ words: [...l.words], box: l.box });
  }
  const rows: Row[] = [];
  for (const g of groups) {
    const words = g.words.sort((a, b) => a.bbox.x - b.bbox.x);
    const h = median(words.map((w) => w.bbox.height)) || allH;
    const segs: Seg[] = [];
    let cur: OcrWord[] = [words[0]];
    for (let i = 1; i < words.length; i++) {
      const prev = cur[cur.length - 1];
      const gap = words[i].bbox.x - (prev.bbox.x + prev.bbox.width);
      // live pages say where a cell ends; screenshots are split at wide gaps
      const known = words[i].cell !== undefined && prev.cell !== undefined;
      if (known ? words[i].cell !== prev.cell : gap > Math.max(0.8 * h, 6)) {
        segs.push(makeSeg(cur));
        cur = [words[i]];
      } else cur.push(words[i]);
    }
    segs.push(makeSeg(cur));
    // "Status:" | "Approved" -> the label cell names the next cell
    for (let i = 0; i < segs.length - 1; i++) if (segs[i].labelOnly && !segs[i + 1].label) segs[i + 1].label = segs[i].text.replace(/:$/, '').trim();
    rows.push({ segs, bbox: union(segs.map((s) => s.bbox)), key: null });
  }
  // live pages: the lines of one wrapped block are one text
  const blocks = new Map<number, { seg: Seg; row: Row }>();
  for (const r of rows) {
    r.segs = r.segs.filter((s) => {
      const cell = s.words[0].cell;
      if (cell === undefined || s.words.some((w) => w.cell !== cell)) return true;
      const first = blocks.get(cell);
      if (!first || first.row === r) {
        if (!first) blocks.set(cell, { seg: s, row: r });
        return true;
      }
      Object.assign(first.seg, makeSeg([...first.seg.words, ...s.words]));
      return false;
    });
  }
  for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].segs.length) rows.splice(i, 1);
  // row key: a stable visible identifier, else the first cell (tables and lists)
  for (const r of rows) {
    if (r.segs.length < 2) continue;
    const id = r.segs.find((s) => parseValue(s.value).type === 'identifier');
    const first = r.segs[0];
    // numbers/amounts change between environments: never use them as a record key
    r.key = id ? id.value : parseValue(first.value).type === 'text' ? first.value : null;
  }
  assignFields(rows, allH);
  return rows;
}

/** Field name for each cell: own "Label:", else the label/header cell above it in the same visual block. */
function assignFields(rows: Row[], lineH: number) {
  const labelRow = (r: Row) => r.segs.every((s) => !hasDigit(s.text));
  rows.forEach((row, ri) => {
    for (const s of row.segs) {
      if (s.label) { s.field = s.label; continue; }
      if (s.words[0].field) { s.field = s.words[0].field; continue; }
      let top = row.bbox.y;
      let best: Seg | null = null;
      for (let j = ri - 1; j >= 0; j--) {
        const r = rows[j];
        if (top - (r.bbox.y + r.bbox.height) > 2.5 * lineH) break;
        top = r.bbox.y;
        if (!labelRow(r) || (r.segs.length === 1 && row.segs.length > 1)) continue;
        const h = r.segs.find((c) => xOverlap(c.bbox, s.bbox) >= 0.3 * Math.min(c.bbox.width, s.bbox.width));
        // a column header names cells of its own table only (those know it already), an overlay's text only the overlay's
        if (h && (h.words[0].head || h.words[0].layer !== s.words[0].layer)) continue;
        if (h && h.text.length <= 48) best = h; // a sentence is not a label; keep walking: the topmost label row of the block is the header
      }
      if (best && best !== s) s.field = best.text.replace(/:$/, '').trim();
    }
  });
}

// ---------------------------------------------------------------- matching

function ruleMatches(rule: string, s: string | null): boolean {
  if (!s) return false;
  const re = rule.match(/^\/(.+)\/([a-z]*)$/);
  if (re) {
    try {
      return new RegExp(re[1], re[2]).test(s);
    } catch {
      return false;
    }
  }
  return s.toLowerCase().includes(rule.toLowerCase());
}

function typeOf(seg: Seg, row: Row): ShotValueType {
  const t = parseValue(seg.value).type;
  if (t === 'number' && isIdField(seg.label || seg.field)) return 'identifier';
  if (t !== 'text') return t;
  const short = seg.value.length <= 24 && seg.value.split(' ').length <= 3 && !hasDigit(seg.value);
  const isValue = !!seg.label || (!!seg.field && seg.field !== seg.text) || (row.segs.length > 1 && row.segs[0] !== seg);
  return short && isValue ? 'status' : 'text';
}

const TYPE_LABEL: Record<ShotValueType, string> = {
  number: 'number', currency: 'amount', percent: 'percentage', date: 'date/time', identifier: 'identifier', status: 'status', text: 'text',
};

export function diffData(input: DataDiffInput): DataDiffResult {
  const { opts } = input;
  const noise = input.pixelUnchanged || (() => false);
  const ignoredByRegion = new Array(Math.max(input.ignoreDev?.length || 0, input.ignoreProd?.length || 0)).fill(0);

  const prepare = (side: DataSide, regions: ShotRect[] | undefined) => {
    const lines = side.lines
      .map((l) => ({
        words: l.words.filter((w) => {
          const cx = w.bbox.x + w.bbox.width / 2, cy = w.bbox.y + w.bbox.height / 2;
          const k = (regions || []).findIndex((r) => inside(r, cx, cy));
          if (k >= 0) { ignoredByRegion[k]++; return false; }
          return true;
        }),
      }))
      .filter((l) => l.words.length);
    return buildRows(lines);
  };
  const devRows0 = prepare(input.dev, input.ignoreDev);
  const prodRows0 = prepare(input.prod, input.ignoreProd);

  // ignored fields
  const rules = (opts.ignoreFields || []).map((r) => r.trim()).filter(Boolean).slice(0, 50);
  const ignoredFields = rules.map((rule) => ({ rule, devItems: [] as string[], prodItems: [] as string[] }));
  const ignoredBoxes = { dev: [] as ShotRect[], prod: [] as ShotRect[] };
  const applyRules = (rows: Row[], side: 'devItems' | 'prodItems') =>
    rows
      .map((r) => {
        const segs = r.segs.filter((s) => {
          const k = rules.findIndex((rule) => ruleMatches(rule, s.text) || ruleMatches(rule, s.label) || ruleMatches(rule, s.field));
          if (k >= 0) {
            ignoredFields[k][side].push(s.text);
            ignoredBoxes[side === 'devItems' ? 'dev' : 'prod'].push(s.bbox);
            return false;
          }
          return true;
        });
        return { ...r, segs, bbox: segs.length ? union(segs.map((s) => s.bbox)) : r.bbox };
      })
      .filter((r) => r.segs.length);
  const devRows = applyRules(devRows0, 'devItems');
  const prodRows = applyRules(prodRows0, 'prodItems');

  const medianConf = (side: DataSide) => median(side.lines.flatMap((l) => l.words.map((w) => w.conf)));
  const words = (side: DataSide) => side.lines.reduce((n, l) => n + l.words.length, 0);
  const qd = input.dev.lines.length ? medianConf(input.dev) : 100, qp = input.prod.lines.length ? medianConf(input.prod) : 100;
  const wd = words(input.dev), wp = words(input.prod);
  const quality = {
    dev: qd,
    prod: qp,
    devUnreadable: qd < opts.minConfidence || (wp >= 8 && wd < 0.5 * wp && qd < 85),
    prodUnreadable: qp < opts.minConfidence || (wd >= 8 && wp < 0.5 * wd && qp < 85),
  };
  const anyUnreadable = quality.devUnreadable || quality.prodUnreadable;
  const STRONG: ShotValueType[] = ['number', 'currency', 'percent', 'date', 'identifier'];
  let lowConfFragments = 0;
  const items: DataItem[] = [];
  let matched = 0;
  let noiseSuppressed = 0;
  const key = (s: Seg) => normText(s.text, opts.caseSensitive);

  // --- live pages: text with the same developer-given name on both sides is the same item, wherever it is
  {
    const named = (rows: Row[]) => {
      const m = new Map<string, Array<{ s: Seg; r: Row }>>();
      for (const r of rows) for (const s of r.segs) {
        const id = s.words[0].id;
        if (id && s.words.every((w) => w.id === id)) m.set(id, [...(m.get(id) || []), { s, r }]);
      }
      return m;
    };
    const nd = named(devRows), np = named(prodRows);
    const gone = new Set<Seg>();
    for (const [id, a] of nd) {
      const b = np.get(id);
      // a name used for several texts (list rows) does not identify one of them; lines of one wrapped block do
      const one = (xs: Array<{ s: Seg }>) => xs.every((x) => x.s.words[0].cell === xs[0].s.words[0].cell);
      if (!b || !one(a) || !one(b)) continue;
      [...a, ...b].forEach((x) => gone.add(x.s));
      const dv = a.map((x) => x.s.text).join(' '), pv = b.map((x) => x.s.text).join(' ');
      const field = a[0].s.field || b[0].s.field;
      if (valuesEqual(dv, pv, opts, field)) { matched += a.length; continue; }
      const vt = typeOf(b[0].s, b[0].r) !== 'text' ? typeOf(b[0].s, b[0].r) : typeOf(a[0].s, a[0].r);
      items.push({
        kind: 'mismatch', valueType: a.length + b.length > 2 ? 'text' : vt, field, section: null, devValue: dv, prodValue: pv,
        devBox: union(a.map((x) => x.s.bbox)), prodBox: union(b.map((x) => x.s.bbox)), confidence: 1, record: false,
        explanation: `Visible ${TYPE_LABEL[vt]}${field ? ` for “${field}”` : ''} differs: PROD shows “${pv}”, DEV shows “${dv}”.`,
      });
    }
    if (gone.size)
      for (const rows of [devRows, prodRows]) {
        for (const r of rows) r.segs = r.segs.filter((x) => !gone.has(x));
        for (let i = rows.length - 1; i >= 0; i--) {
          if (!rows[i].segs.length) rows.splice(i, 1);
          else rows[i].bbox = union(rows[i].segs.map((x) => x.bbox));
        }
      }
  }

  // --- text whose line breaks moved (font, width, spacing): compared as whole paragraphs, not line by line
  if (opts.matching !== 'strict') {
    const reflow = matchReflowed(devRows, prodRows, opts.caseSensitive);
    const gone = new Set<Seg>();
    const boxOf = (r: Run) => union(r.segs.map((x) => x.bbox));
    const textOf = (r: Run) => r.segs.map((x) => x.text).join(' ');
    /** The words behind the comparable tokens of a run. */
    const wordsOf = (r: Run) => r.segs.flatMap((x) => x.words.flatMap((w) => textTokens(w.text, opts.caseSensitive).map(() => w)));
    for (const [a, b] of reflow.same) {
      matched++;
      [...a.segs, ...b.segs].forEach((x) => gone.add(x));
    }
    for (const c of reflow.changed) {
      [...c.dev.segs, ...c.prod.segs].forEach((x) => gone.add(x));
      const cd = c.devChanged.map((i) => wordsOf(c.dev)[i]), cp = c.prodChanged.map((i) => wordsOf(c.prod)[i]);
      const all = [...cd, ...cp];
      const conf = Math.min(...all.map((w) => w.conf)) / 100;
      const low = conf * 100 < opts.minConfidence || anyUnreadable;
      const say = (ws: OcrWord[]) => (ws.length ? `“${ws.map((w) => w.text).join(' ')}”` : '(nothing)');
      items.push({
        kind: low ? 'uncertain' : 'mismatch',
        valueType: all.map((w) => parseValue(w.text, opts).type).find((t) => t !== 'text') || 'text',
        field: null,
        section: null,
        devValue: textOf(c.dev),
        prodValue: textOf(c.prod),
        devBox: boxOf(c.dev),
        prodBox: boxOf(c.prod),
        confidence: conf,
        record: false,
        explanation: `${low ? 'The same paragraph reads differently, but not clearly enough to be sure.' : 'The same paragraph has different words.'} Different words: DEV ${say(cd)}, PROD ${say(cp)}. Line breaks were ignored.`,
      });
    }
    for (const rows of [devRows, prodRows]) {
      for (const r of rows) {
        const kept = r.segs.filter((x) => !gone.has(x));
        if (kept.length && kept.length < r.segs.length) r.bbox = union(kept.map((x) => x.bbox));
        r.segs = kept;
      }
      for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].segs.length) rows.splice(i, 1);
    }
  }

  // --- row matching by content
  const sim = (a: Row, b: Row) => {
    const bag = new Map<string, number>();
    for (const s of b.segs) bag.set(key(s), (bag.get(key(s)) || 0) + 1);
    let common = 0;
    for (const s of a.segs) {
      const k = key(s), n = bag.get(k) || 0;
      if (n > 0) { common++; bag.set(k, n - 1); }
    }
    let v = (2 * common) / (a.segs.length + b.segs.length);
    if (a.key && b.key && a.segs.length > 1 && b.segs.length > 1) {
      if (normText(a.key) === normText(b.key)) v = Math.max(v, 0.75);
      else if (parseValue(a.key).type === 'identifier' && parseValue(b.key).type === 'identifier') v *= 0.6;
    }
    return v;
  };
  const relY = (r: Row, side: DataSide) => (r.bbox.y + r.bbox.height / 2) / Math.max(1, side.height);
  const cand: Array<{ i: number; j: number; s: number; dy: number }> = [];
  devRows.forEach((a, i) =>
    prodRows.forEach((b, j) => {
      const s = sim(a, b);
      if (s >= 0.5) cand.push({ i, j, s, dy: Math.abs(relY(a, input.dev) - relY(b, input.prod)) });
    })
  );
  cand.sort((x, y) => y.s - x.s || x.dy - y.dy);
  const weak = new Set<number>(); // DEV rows paired by position only
  const mD = new Array<number>(devRows.length).fill(-1), mP = new Array<number>(prodRows.length).fill(-1);
  for (const c of cand) if (mD[c.i] < 0 && mP[c.j] < 0) { mD[c.i] = c.j; mP[c.j] = c.i; }

  // --- positional pairing of fully changed rows, only between matched neighbours that keep their order
  for (let i = 0; i < devRows.length; ) {
    if (mD[i] >= 0) { i++; continue; }
    let e = i;
    while (e < devRows.length && mD[e] < 0) e++;
    const p0 = i > 0 ? mD[i - 1] : -1;
    const p1 = e < devRows.length ? mD[e] : prodRows.length;
    if (p0 < p1) {
      const gapProd = [];
      for (let j = p0 + 1; j < p1; j++) if (mP[j] < 0) gapProd.push(j);
      let k = 0;
      for (let d = i; d < e && k < gapProd.length; d++) {
        const j = gapProd[k];
        if (Math.abs(devRows[d].segs.length - prodRows[j].segs.length) <= 1) { mD[d] = j; mP[j] = d; weak.add(d); k++; }
      }
    }
    i = e;
  }

  const section = (s: Seg, r: Row) =>
    [r.key && normText(r.key) !== normText(s.value) ? `Row “${r.key}”` : null, s.field ? `“${s.field}”` : null].filter(Boolean).join(' / ') || null;
  const confOf = (...ss: Seg[]) => Math.min(...ss.map((s) => s.conf)) / 100;

  /** Text left over on each side; reconciled below (moved, or split into other rows) before anything is reported. */
  interface Left {
    segs: Seg[];
    row: Row;
    record: boolean;
    /** Where the rest of its record sits on the other side (the partner must be next to it). */
    anchor: ShotRect | null;
    pair: { a: Seg; b: Seg } | null;
  }
  const left = { dev: [] as Left[], prod: [] as Left[] };
  const single = (s: Seg, r: Row, side: 'dev' | 'prod', record: boolean) => {
    const box = record ? r.bbox : s.bbox;
    if (side === 'dev' ? noise(box, null) : noise(null, box)) { noiseSuppressed++; return; }
    const text = record ? r.segs.map((x) => x.text).join(' | ') : s.text;
    const conf = record ? confOf(...r.segs) : confOf(s);
    // "absent on the other side" is only claimed when the other side is readable where the item should be
    const from = side === 'dev' ? input.dev : input.prod, other = side === 'dev' ? input.prod : input.dev;
    const otherUnreadable = side === 'dev' ? quality.prodUnreadable : quality.devUnreadable;
    const sx = other.width / Math.max(1, from.width), sy = other.height / Math.max(1, from.height);
    const T = input.transform;
    const there = T ? (side === 'dev' ? devToProd(box, T) : prodToDev(box, T)) : { x: box.x * sx, y: box.y * sy, width: box.width * sx, height: box.height * sy };
    const m = { x: there.x - 6, y: there.y - 6, width: there.width + 12, height: there.height + 12 };
    // scrolled captures: the item's place is not inside the other screenshot at all (only when nearly all landmarks agree)
    const outOfFrame =
      !!T && T.inliers >= T.total * 0.9 && (there.x < -2 || there.y < -2 || there.x + there.width > other.width + 2 || there.y + there.height > other.height + 2);
    const garbledThere = other.lines.some((l) => l.words.some((w) => w.conf < opts.minConfidence && inside(m, w.bbox.x + w.bbox.width / 2, w.bbox.y + w.bbox.height / 2)));
    const lowSelf = conf * 100 < opts.minConfidence;
    const low = outOfFrame || lowSelf || otherUnreadable || garbledThere;
    // a tiny, barely legible fragment seen on one side only says nothing either way: count it, don't report it
    if (!record && conf < 0.4 && text.replace(/\s/g, '').length <= 6) { lowConfFragments++; return; }
    const what = record ? `record${r.key ? ` “${r.key}”` : ''}` : `${TYPE_LABEL[typeOf(s, r)]}${s.field ? ` “${s.field}”` : ''}`;
    items.push({
      kind: low ? 'uncertain' : side === 'dev' ? 'extra-in-dev' : 'missing-in-dev',
      valueType: record ? (r.segs.some((x) => hasDigit(x.text)) ? 'identifier' : 'text') : typeOf(s, r),
      field: record ? r.key : s.field,
      section: record ? (r.key ? `Row “${r.key}”` : null) : section(s, r),
      devValue: side === 'dev' ? text : null,
      prodValue: side === 'prod' ? text : null,
      devBox: side === 'dev' ? box : null,
      prodBox: side === 'prod' ? box : null,
      confidence: conf,
      record,
      explanation: outOfFrame
        ? `“${text}” is visible in ${side === 'dev' ? 'DEV' : 'PROD'}, but its position is outside the area captured in the ${side === 'dev' ? 'PROD' : 'DEV'} screenshot (different scroll position), so it could not be compared.`
        : lowSelf
        ? `Text read only in ${side === 'dev' ? 'DEV' : 'PROD'} with low OCR confidence (${Math.round(conf * 100)}%): it may be unreadable on the other side rather than absent.`
        : low
          ? `Read in ${side === 'dev' ? 'DEV' : 'PROD'} (“${text}”), but the ${side === 'dev' ? 'PROD' : 'DEV'} screenshot is unreadable at this position (low OCR confidence), so absence cannot be confirmed.`
        : side === 'dev'
          ? `Visible ${what} appears in DEV but no corresponding item was found in PROD.`
          : `Visible ${what} appears in PROD but no corresponding item was found in DEV.`,
    });
  };

  // --- cell comparison inside matched rows
  devRows.forEach((dr, i) => {
    const j = mD[i];
    if (j < 0) return;
    const pr = prodRows[j];
    const A = dr.segs, B = pr.segs;
    const eq = (a: Seg, b: Seg) =>
      a.label && b.label && normText(a.label) === normText(b.label) ? valuesEqual(a.value, b.value, opts, a.label) : valuesEqual(a.text, b.text, opts, a.field || b.field);
    // LCS
    const L = Array.from({ length: A.length + 1 }, () => new Array<number>(B.length + 1).fill(0));
    for (let x = A.length - 1; x >= 0; x--)
      for (let y = B.length - 1; y >= 0; y--) L[x][y] = eq(A[x], B[y]) ? L[x + 1][y + 1] + 1 : Math.max(L[x + 1][y], L[x][y + 1]);
    const anchors: Array<[number, number]> = [];
    for (let x = 0, y = 0; x < A.length && y < B.length; ) {
      if (eq(A[x], B[y])) { anchors.push([x, y]); x++; y++; }
      else if (L[x + 1][y] >= L[x][y + 1]) x++;
      else y++;
    }
    matched += anchors.length;
    const bounds: Array<[number, number]> = [[-1, -1], ...anchors, [A.length, B.length]];
    for (let k = 0; k < bounds.length - 1; k++) {
      const as = A.slice(bounds[k][0] + 1, bounds[k + 1][0]);
      const bs = B.slice(bounds[k][1] + 1, bounds[k + 1][1]);
      const usedB = new Set<Seg>();
      const pairs: Array<[Seg, Seg]> = [];
      const leftA: Seg[] = [];
      const cx = (s: Seg, side: DataSide) => (s.bbox.x + s.bbox.width / 2) / Math.max(1, side.width);
      // the same words cut into different cells (letter/word spacing): nothing differs
      if (as.length && bs.length && as.length !== bs.length && opts.matching !== 'strict') {
        const tok = (ss: Seg[]) => ss.flatMap((x) => textTokens(x.text, opts.caseSensitive)).join(' ');
        if (tok(as) && tok(as) === tok(bs)) { matched += as.length; continue; }
      }
      const fieldsOf = (ss: Seg[]) => ss.map((x) => (x.field ? normText(x.field) : ''));
      const fa = fieldsOf(as), fb = fieldsOf(bs);
      const byField = as.length > 1 && as.length === bs.length && !fa.includes('') && new Set(fa).size === fa.length && [...fa].sort().join('|') === [...fb].sort().join('|');
      if (byField) {
        as.forEach((a, n) => { const b = bs[fb.indexOf(fa[n])]; usedB.add(b); pairs.push([a, b]); });
      } else if (as.length === bs.length) {
        // same number of differing cells between two equal anchors: same columns, pair in order
        as.forEach((a, n) => { usedB.add(bs[n]); pairs.push([a, bs[n]]); });
      } else {
        for (const a of as) {
          const free = bs.filter((b) => !usedB.has(b));
          let b = a.field ? free.find((c) => c.field && normText(c.field) === normText(a.field!)) : undefined;
          if (!b) {
            const near = free.map((c) => ({ c, d: Math.abs(cx(a, input.dev) - cx(c, input.prod)) })).sort((p, q) => p.d - q.d)[0];
            if (near && near.d < 0.15) b = near.c;
          }
          if (b) { usedB.add(b); pairs.push([a, b]); } else leftA.push(a);
        }
      }
      for (const [a, b] of pairs) {
        if (valuesEqual(a.text, b.text, opts, a.field || b.field)) { matched++; continue; } // same column, other order
        if (weak.has(i)) {
          // only position suggests this pair: each text may really belong elsewhere on the other screen
          const pair = { a, b };
          left.dev.push({ segs: [a], row: dr, record: false, anchor: null, pair });
          left.prod.push({ segs: [b], row: pr, record: false, anchor: null, pair });
        } else emitPair(a, b, dr, pr);
      }
      for (const a of leftA) left.dev.push({ segs: [a], row: dr, record: false, anchor: weak.has(i) ? null : pr.bbox, pair: null });
      for (const b of bs) if (!usedB.has(b)) left.prod.push({ segs: [b], row: pr, record: false, anchor: weak.has(i) ? null : dr.bbox, pair: null });
    }
  });

  function emitPair(a: Seg, b: Seg, dr: Row, pr: Row) {
    if (noise(a.bbox, b.bbox)) { noiseSuppressed++; matched++; return; }
    const sameLabel = !!a.label && !!b.label && normText(a.label) === normText(b.label);
    const dv = sameLabel ? a.value : a.text, pv = sameLabel ? b.value : b.text;
    const conf = confOf(a, b);
    const tP = typeOf(b, pr), tD = typeOf(a, dr);
    const vt = tP !== 'text' ? tP : tD;
    // a number/amount/date/ID on one side read as letters without digits on the other is far more often an
    // unreadable value than a real change: never claim it as a mismatch
    const typeClash = STRONG.includes(tP) !== STRONG.includes(tD) && (!hasDigit(dv) || !hasDigit(pv));
    const lowConf = conf * 100 < opts.minConfidence;
    const low = lowConf || anyUnreadable || typeClash;
    const field = a.field || b.field || (sameLabel ? a.label : null);
    items.push({
      kind: low ? 'uncertain' : 'mismatch',
      valueType: vt,
      field,
      section: section(b, pr) || section(a, dr),
      devValue: dv,
      prodValue: pv,
      devBox: a.bbox,
      prodBox: b.bbox,
      confidence: conf,
      record: false,
      explanation: lowConf
        ? `Low OCR confidence (${Math.round(conf * 100)}%): DEV reads “${dv}”, PROD reads “${pv}”. Verify visually before treating it as a mismatch.`
        : typeClash
          ? `${STRONG.includes(tP) ? `PROD shows a ${TYPE_LABEL[tP]} (“${pv}”) but DEV reads “${dv}”` : `DEV shows a ${TYPE_LABEL[tD]} (“${dv}”) but PROD reads “${pv}”`}, which does not look like one: probably unreadable or a different format. Verify visually.`
        : low
          ? `DEV reads “${dv}”, PROD reads “${pv}”, but one screenshot is largely unreadable, so this is not claimed as a mismatch. Verify visually.`
        : `Visible ${TYPE_LABEL[vt]}${field ? ` for “${field}”` : ''} differs: PROD shows “${pv}”, DEV shows “${dv}”.`,
    });
  }

  devRows.forEach((r, i) => { if (mD[i] < 0) left.dev.push({ segs: r.segs, row: r, record: r.segs.length > 1, anchor: null, pair: null }); });
  prodRows.forEach((r, j) => { if (mP[j] < 0) left.prod.push({ segs: r.segs, row: r, record: r.segs.length > 1, anchor: null, pair: null }); });

  // --- leftovers that are the same text at another place, or cut into other rows, are layout, not data. An entry is
  //     explained only when ALL its cells find an equal partner whose own entry is explained too, so a deleted record
  //     next to an added one, or values swapped between records, are still reported.
  {
    type Cell = { s: Seg; e: Left };
    const cells = (es: Left[]): Cell[] => es.flatMap((e) => e.segs.map((s) => ({ s, e })));
    const cd = cells(left.dev), cp = cells(left.prod);
    const cy = (b: ShotRect) => b.y + b.height / 2;
    const near = (b: ShotRect, ref: ShotRect) => Math.abs(cy(b) - cy(ref)) <= 1.2 * Math.max(10, b.height);
    const links: Array<{ d: Cell; p: Cell; dist: number }> = [];
    for (const d of cd)
      for (const p of cp) {
        if (!valuesEqual(d.s.text, p.s.text, opts, d.s.field || p.s.field)) continue;
        const t = parseValue(d.s.value, opts).type;
        // the same number under another label is a different fact
        if (STRONG.includes(t) && t !== 'identifier' && d.s.field && p.s.field && normText(d.s.field) !== normText(p.s.field)) continue;
        if (d.e.anchor && !near(p.s.bbox, d.e.anchor)) continue;
        if (p.e.anchor && !near(d.s.bbox, p.e.anchor)) continue;
        const dist =
          Math.abs(cy(d.s.bbox) / Math.max(1, input.dev.height) - cy(p.s.bbox) / Math.max(1, input.prod.height)) +
          Math.abs(d.s.bbox.x / Math.max(1, input.dev.width) - p.s.bbox.x / Math.max(1, input.prod.width));
        links.push({ d, p, dist });
      }
    links.sort((x, y) => x.dist - y.dist);
    const toP = new Map<Cell, Cell>(), toD = new Map<Cell, Cell>();
    for (const l of links) if (!toP.has(l.d) && !toD.has(l.p)) { toP.set(l.d, l.p); toD.set(l.p, l.d); }
    const unlink = (list: Cell[], map: Map<Cell, Cell>, back: Map<Cell, Cell>): boolean => {
      let any = false;
      for (const e of new Set(list.map((c) => c.e))) {
        const mine = list.filter((c) => c.e === e);
        const linked = mine.filter((c) => map.has(c));
        if (!linked.length) continue;
        let ok = linked.length === mine.length;
        // cells of one identified record must still sit on one line on the other side
        const id = mine.find((c) => parseValue(c.s.value, opts).type === 'identifier');
        if (ok && id && mine.length > 1) ok = mine.every((c) => near(map.get(c)!.s.bbox, map.get(id)!.s.bbox));
        if (ok) continue;
        for (const c of linked) { back.delete(map.get(c)!); map.delete(c); }
        any = true;
      }
      return any;
    };
    for (let again = true; again; ) {
      const a = unlink(cd, toP, toD), b = unlink(cp, toD, toP);
      again = a || b;
    }
    matched += toP.size;
    const openD = left.dev.filter((e) => !cd.some((c) => c.e === e && toP.has(c)));
    const openP = left.prod.filter((e) => !cp.some((c) => c.e === e && toD.has(c)));
    const done = new Set<Left>();
    for (const e of openD) {
      const twin = e.pair && openP.find((x) => x.pair === e.pair);
      if (!twin) continue;
      done.add(e).add(twin);
      emitPair(e.pair!.a, e.pair!.b, e.row, twin.row);
    }
    for (const e of openD) if (!done.has(e)) single(e.segs[0], e.row, 'dev', e.record);
    for (const e of openP) if (!done.has(e)) single(e.segs[0], e.row, 'prod', e.record);
  }

  return {
    items,
    matched,
    noiseSuppressed,
    devItems: devRows.reduce((s, r) => s + r.segs.length, 0),
    prodItems: prodRows.reduce((s, r) => s + r.segs.length, 0),
    ignoredFields, // every rule is logged, including rules that matched nothing
    ignoredByRegion,
    ignoredBoxes,
    quality,
    lowConfFragments,
    devSegs: devRows.flatMap((r) => r.segs),
    prodSegs: prodRows.flatMap((r) => r.segs),
  };
}
