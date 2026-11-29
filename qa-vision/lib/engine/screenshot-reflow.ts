/**
 * Layout-independent text matching for the Data & Text scope. Fonts, widths and spacing decide where a paragraph
 * wraps, so comparing line by line turns a pure CSS change into "data" differences. Before rows are matched, this
 * module pairs text that is the same once line breaks are ignored, and compares re-wrapped prose as whole paragraphs.
 * Pure (segments in, pairs out).
 */
import type { Row, Seg } from './screenshot-data';
import type { ShotRect } from './screenshot-types';

const MAX_LINES = 10;

/** Comparable form of a word. Short words also fold I/l/| ("UI" vs "Ul"), which OCR cannot tell apart; digits never fold. */
function foldWord(w: string, caseSensitive: boolean): string {
  let t = w.normalize('NFKC').replace(/[−–—]/g, '-').replace(/[‘’´]/g, "'").replace(/[“”]/g, '"');
  if (!caseSensitive) t = t.toLowerCase();
  return t.length <= 4 && !/\d/.test(t) ? t.replace(caseSensitive ? /[I|]/g : /[i|]/g, 'l') : t;
}

/** Comparable words of a text: edge punctuation does not count, signs, currency and percent characters do. */
export function textTokens(s: string, caseSensitive = false): string[] {
  return s
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}$€£₹¥#+\-(]+|[^\p{L}\p{N}%$€£₹¥)]+$/gu, ''))
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .map((w) => foldWord(w, caseSensitive));
}

export interface Run {
  segs: Seg[];
  tokens: string[];
  key: string;
}
export interface ParagraphDiff {
  dev: Run;
  prod: Run;
  /** Indexes of the words that differ. */
  devChanged: number[];
  prodChanged: number[];
}

const xOver = (a: ShotRect, b: ShotRect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));

/** The text line directly below `s` that looks like its continuation. */
function nextLine(s: Seg, all: Seg[]): Seg | null {
  let best: Seg | null = null;
  for (const t of all) {
    if (t === s || t.bbox.y <= s.bbox.y) continue;
    const sc = s.words[0].cell, tc = t.words[0].cell;
    if (sc !== undefined && tc !== undefined && sc !== tc) continue; // another block of a live page
    const gap = t.bbox.y - (s.bbox.y + s.bbox.height);
    const h = Math.min(s.bbox.height, t.bbox.height);
    if (gap < -0.35 * h || gap > 1.4 * h) continue;
    if (Math.max(s.bbox.height, t.bbox.height) > 1.7 * h) continue;
    if (xOver(s.bbox, t.bbox) < 0.3 * Math.min(s.bbox.width, t.bbox.width)) continue;
    if (!best || t.bbox.y < best.bbox.y) best = t;
  }
  return best;
}

function runsOf(rows: Row[], caseSensitive: boolean): Run[] {
  const all = rows.flatMap((r) => r.segs);
  const out: Run[] = [];
  for (const s of all) {
    const segs: Seg[] = [];
    for (let cur: Seg | null = s; cur && segs.length < MAX_LINES; cur = nextLine(cur, all)) {
      segs.push(cur);
      const tokens = segs.flatMap((x) => textTokens(x.text, caseSensitive));
      out.push({ segs: [...segs], tokens, key: tokens.join(' ') });
    }
  }
  return out;
}

function lcs(a: string[], b: string[]): Array<[number, number]> {
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let x = a.length - 1; x >= 0; x--)
    for (let y = b.length - 1; y >= 0; y--) L[x][y] = a[x] === b[y] ? L[x + 1][y + 1] + 1 : Math.max(L[x + 1][y], L[x][y + 1]);
  const out: Array<[number, number]> = [];
  for (let x = 0, y = 0; x < a.length && y < b.length; ) {
    if (a[x] === b[y]) out.push([x++, y++]);
    else if (L[x + 1][y] >= L[x][y + 1]) x++;
    else y++;
  }
  return out;
}

/** Words the two bags share (an upper bound for the LCS). */
function shared(a: string[], b: string[]): number {
  const m = new Map<string, number>();
  for (const w of b) m.set(w, (m.get(w) || 0) + 1);
  let n = 0;
  for (const w of a) {
    const c = m.get(w) || 0;
    if (c) {
      n++;
      m.set(w, c - 1);
    }
  }
  return n;
}

const isProse = (r: Run) => r.tokens.length >= 6 && r.tokens.length / r.segs.length >= 3.5;

/**
 * Pairs re-wrapped text. `same`: identical words, different line breaks. `changed`: the same paragraph with some
 * different words. Text whose line breaks did not change is left to the normal row matching.
 */
export function matchReflowed(devRows: Row[], prodRows: Row[], caseSensitive: boolean): { same: Array<[Run, Run]>; changed: ParagraphDiff[] } {
  const D = runsOf(devRows, caseSensitive), P = runsOf(prodRows, caseSensitive);
  const used = new Set<Seg>();
  const free = (r: Run) => r.segs.every((s) => !used.has(s));
  const take = (a: Run, b: Run) => [...a.segs, ...b.segs].forEach((s) => used.add(s));
  const lineKeys = (r: Run) => r.segs.map((s) => textTokens(s.text, caseSensitive).join(' ')).join('\n');
  const rewrapped = (a: Run, b: Run) => (a.segs.length > 1 || b.segs.length > 1) && lineKeys(a) !== lineKeys(b);

  // whole text unchanged, only the line breaks moved (longest first)
  const same: Array<[Run, Run]> = [];
  const byKey = new Map<string, Run[]>();
  for (const r of P) if (r.tokens.length >= 2) byKey.set(r.key, [...(byKey.get(r.key) || []), r]);
  for (const a of [...D].sort((x, y) => y.tokens.length - x.tokens.length)) {
    if (a.tokens.length < 2 || !free(a)) continue;
    const at = (r: Run) => Math.abs(r.segs[0].bbox.y - a.segs[0].bbox.y);
    const b = (byKey.get(a.key) || []).filter((r) => free(r) && rewrapped(a, r)).sort((x, y) => at(x) - at(y))[0];
    if (!b) continue;
    same.push([a, b]);
    take(a, b);
  }

  // same paragraph, some words changed: prefer the pairs with the most common words per extra word
  const cand: Array<{ a: Run; b: Run; score: number }> = [];
  const prose = (rs: Run[]) => rs.filter((r) => isProse(r) && free(r));
  const PP = prose(P);
  for (const a of prose(D))
    for (const b of PP) {
      if (a.segs.length === 1 && b.segs.length === 1) continue;
      const total = a.tokens.length + b.tokens.length;
      if (3 * shared(a.tokens, b.tokens) - total <= 0) continue;
      const score = 3 * lcs(a.tokens, b.tokens).length - total; // > 0: more than two thirds of the words are common
      if (score > 0) cand.push({ a, b, score });
    }
  cand.sort((x, y) => y.score - x.score);
  const changed: ParagraphDiff[] = [];
  for (const { a, b } of cand) {
    if (!free(a) || !free(b)) continue;
    const m = lcs(a.tokens, b.tokens);
    const md = new Set(m.map((x) => x[0])), mp = new Set(m.map((x) => x[1]));
    const devChanged = a.tokens.map((_, i) => i).filter((i) => !md.has(i));
    const prodChanged = b.tokens.map((_, i) => i).filter((i) => !mp.has(i));
    take(a, b);
    if (!devChanged.length && !prodChanged.length) same.push([a, b]);
    else changed.push({ dev: a, prod: b, devChanged, prodChanged });
  }

  // a paragraph replaced by another one at the same place: one finding, not one per (unrelated) line
  const lines = (rs: Run[]) => new Set(rs.filter((r) => r.segs.length === 1).map((r) => r.key));
  const dLines = lines(D), pLines = lines(P);
  const whole = (rs: Run[], other: Set<string>) =>
    rs
      .filter((r) => r.tokens.length >= 8 && r.tokens.length / r.segs.length >= 3.5 && free(r))
      .filter((r) => r.segs.every((s) => !other.has(textTokens(s.text, caseSensitive).join(' '))))
      .sort((x, y) => y.tokens.length - x.tokens.length);
  const mid = (r: Run) => (r.segs[0].bbox.y + r.segs[r.segs.length - 1].bbox.y + r.segs[r.segs.length - 1].bbox.height) / 2;
  const h = (r: Run) => r.segs[0].bbox.height;
  for (const a of whole(D, pLines)) {
    if (!free(a)) continue;
    const b = whole(P, dLines).find(
      (r) => a.segs.length + r.segs.length > 2 && Math.abs(mid(a) - mid(r)) <= 6 * h(a) && xOver(a.segs[0].bbox, r.segs[0].bbox) > 0.3 * Math.min(a.segs[0].bbox.width, r.segs[0].bbox.width)
    );
    if (!b) continue;
    const m = lcs(a.tokens, b.tokens);
    const md = new Set(m.map((x) => x[0])), mp = new Set(m.map((x) => x[1]));
    take(a, b);
    changed.push({ dev: a, prod: b, devChanged: a.tokens.map((_, i) => i).filter((i) => !md.has(i)), prodChanged: b.tokens.map((_, i) => i).filter((i) => !mp.has(i)) });
  }
  return { same, changed };
}
