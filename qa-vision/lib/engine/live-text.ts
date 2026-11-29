/**
 * Live Comparison: reads what a page shows (words with their boxes, as OCR would return them for a screenshot) straight
 * from the DOM, so the Two Screen Comparison engine can compare two live pages with exact text and no OCR errors.
 */
import type { OcrLine, OcrWord } from './screenshot-ocr';
import type { ShotRect } from './screenshot-types';

export interface LiveWord extends OcrWord {
  /** Selector of the element that shows the word (for highlighting). */
  sel: string;
}
export interface LiveImage {
  key: string;
  label: string;
  sel: string;
  box: ShotRect;
  loaded: boolean;
}
export interface LivePageText {
  words: LiveWord[];
  images: LiveImage[];
  width: number;
  height: number;
  /** Viewport size and scroll offset: page px - scroll = screenshot px. */
  view: { width: number; height: number; x: number; y: number };
  truncated: boolean;
  /** Visible <canvas>/<video>/<object> areas whose text cannot be read from the DOM. */
  opaque: number;
}

export interface LiveTextArg {
  scopeSelector: string;
  sensitiveSource: string;
  maxWords: number;
}

/**
 * Runs inside the page via frame.evaluate: MUST stay self-contained (no imports, no outer references, no constructs
 * that make tsc emit helpers).
 */
export function readVisibleText(arg: LiveTextArg): LivePageText {
  const sensitiveRe = new RegExp(arg.sensitiveSource, 'i');
  const sx = window.scrollX, sy = window.scrollY, vw = window.innerWidth, vh = window.innerHeight;
  const root: Element = (arg.scopeSelector && document.querySelector(arg.scopeSelector)) || document.body || document.documentElement;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'OPTION', 'OPTGROUP', 'DATALIST', 'IFRAME', 'OBJECT', 'CANVAS', 'VIDEO', 'AUDIO']);
  const words: LiveWord[] = [];
  const images: LiveImage[] = [];
  let truncated = false, opaque = 0;

  const cellIds = new Map<Element, number>();
  const cellOf = (el: Element): Element => {
    let cur: Element | null = el;
    while (cur && cur !== root) {
      const d = getComputedStyle(cur).display;
      if (d !== 'inline' && d !== 'contents') {
        const p: Element | null = cur.parentElement;
        // inline-block inside a sentence (an icon, a badge) still starts its own cell
        if (p) return cur;
      }
      cur = cur.parentElement || ((cur.getRootNode() as ShadowRoot).host as Element | undefined) || null;
    }
    return root;
  };
  const cellId = (c: Element) => {
    let n = cellIds.get(c);
    if (n === undefined) {
      n = cellIds.size + 1;
      cellIds.set(c, n);
    }
    return n;
  };

  const selCache = new Map<Element, string>();
  const selectorOf = (el: Element): string => {
    const hit = selCache.get(el);
    if (hit) return hit;
    let out = '';
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur.tagName !== 'HTML') {
      const tid = cur.getAttribute('data-testid');
      let anchor = '';
      if (tid) anchor = '[data-testid="' + tid.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
      else if (cur.id) anchor = '#' + CSS.escape(cur.id);
      if (anchor && document.querySelectorAll(anchor).length === 1) {
        parts.unshift(anchor);
        break;
      }
      let k = 1;
      let sib: Element | null = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) k++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(cur.tagName.toLowerCase() + ':nth-of-type(' + k + ')');
      if (parts.length >= 8) break;
      cur = cur.parentElement;
    }
    out = parts.join(' > ');
    selCache.set(el, out);
    return out;
  };

  /** A name the developers gave the element, stable across environments. Generated ids are not. */
  const stableId = (el: Element): string => {
    let cur: Element | null = el;
    for (let n = 0; cur && n < 3; n++) {
      const t = cur.getAttribute('data-testid') || cur.getAttribute('data-test') || cur.getAttribute('data-qa') || cur.getAttribute('data-cy');
      if (t) return t;
      if (cur.id && !/\d|:/.test(cur.id)) return '#' + cur.id;
      // a name on a container says nothing about one of its several texts
      const p: Element | null = cur.parentElement;
      if (!p || p.childElementCount > 1) return '';
      cur = p;
    }
    return '';
  };

  /** Area in which an element can be seen: the page, cut by every ancestor that clips its content. */
  const clipCache = new Map<Element, { l: number; t: number; r: number; b: number }>();
  const clipOf = (el: Element): { l: number; t: number; r: number; b: number } => {
    const hit = clipCache.get(el);
    if (hit) return hit;
    const parent: Element | null = el.parentElement || ((el.getRootNode() as ShadowRoot).host as Element | undefined) || null;
    let c = parent ? clipOf(parent) : { l: -1e9, t: -1e9, r: 1e9, b: 1e9 };
    if (el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed') c = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 };
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const r = el.getBoundingClientRect();
        c = { l: Math.max(c.l, r.left), t: Math.max(c.t, r.top), r: Math.min(c.r, r.right), b: Math.min(c.b, r.bottom) };
      }
    }
    clipCache.set(el, c);
    return c;
  };

  const shownCache = new Map<Element, boolean>();
  const isShown = (el: Element): boolean => {
    const hit = shownCache.get(el);
    if (hit !== undefined) return hit;
    const cs = getComputedStyle(el);
    let ok = cs.display !== 'none' && Number(cs.opacity) > 0.02;
    const parent: Element | null = el.parentElement || ((el.getRootNode() as ShadowRoot).host as Element | undefined) || null;
    if (ok && parent && el !== document.documentElement) ok = isShown(parent);
    shownCache.set(el, ok);
    return ok;
  };

  /** Something opaque lies on top of this point (a dialog, a sticky header). Only testable inside the viewport. */
  const isCovered = (el: Element, x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= vw || y >= vh) return false;
    if (getComputedStyle(el).pointerEvents === 'none') return false;
    const scope = el.getRootNode() as Document | ShadowRoot;
    const stack = scope.elementsFromPoint ? scope.elementsFromPoint(x, y) : document.elementsFromPoint(x, y);
    for (const top of stack) {
      if (top === el || top.contains(el) || el.contains(top)) return false;
      const cs = getComputedStyle(top);
      if (Number(cs.opacity) < 0.95) continue;
      const m = cs.backgroundColor.match(/rgba?\(([^)]+)\)/);
      const p = m ? m[1].split(/[ ,/]+/).filter(Boolean) : [];
      const alpha = p.length === 4 ? Number(p[3]) : p.length === 3 ? 1 : 0;
      if (alpha >= 0.95 || /^(IMG|VIDEO|CANVAS)$/.test(top.tagName)) return true;
    }
    return false;
  };

  const add = (el: Element, text: string, r: { left: number; top: number; right: number; bottom: number }, cell: number, field: string, name: string) => {
    if (words.length >= arg.maxWords) {
      truncated = true;
      return;
    }
    const c = clipOf(el);
    const l = Math.max(r.left, c.l), t = Math.max(r.top, c.t), rr = Math.min(r.right, c.r), b = Math.min(r.bottom, c.b);
    // mostly cut off: not readable
    if (rr - l < 0.5 * (r.right - r.left) || b - t < 0.5 * (r.bottom - r.top)) return;
    if (r.right + sx <= 0 || r.bottom + sy <= 0) return; // off-screen "screen reader only" text
    if (isCovered(el, (l + rr) / 2, (t + b) / 2)) return;
    const w: LiveWord = {
      text,
      conf: 100,
      bbox: { x: Math.round(r.left + sx), y: Math.round(r.top + sy), width: Math.max(1, Math.round(r.right - r.left)), height: Math.max(1, Math.round(r.bottom - r.top)) },
      sel: selectorOf(el),
      cell,
      layer: layerOf(el),
    };
    if (el.closest('th,[role="columnheader"]')) w.head = true;
    if (field) w.field = field;
    if (name) w.id = name;
    words.push(w);
  };

  const layers = new Map<Element, number>();
  const layerCache = new Map<Element, number>();
  /** Dialogs, menus and other things on top of the page are read apart from it. */
  const layerOf = (el: Element): number => {
    const hit = layerCache.get(el);
    if (hit !== undefined) return hit;
    const parent: Element | null = el.parentElement || ((el.getRootNode() as ShadowRoot).host as Element | undefined) || null;
    let n = parent ? layerOf(parent) : 0;
    if (el !== document.body && el !== document.documentElement && (el.tagName === 'DIALOG' || /^(dialog|alertdialog|menu|listbox|tooltip|alert)$/.test(el.getAttribute('role') || '') || getComputedStyle(el).position === 'fixed')) {
      n = layers.size + 1;
      layers.set(el, n);
    }
    layerCache.set(el, n);
    return n;
  };

  const transform = (s: string, cs: CSSStyleDeclaration) =>
    cs.textTransform === 'uppercase' ? s.toUpperCase() : cs.textTransform === 'lowercase' ? s.toLowerCase() : s;

  const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  const isSensitive = (el: Element) => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    const hay = [el.getAttribute('name'), el.id, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('data-testid')].filter(Boolean).join(' ');
    return type === 'password' || sensitiveRe.test(hay);
  };
  const labelOf = (el: Element): string => {
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria.slice(0, 60);
    const ls = (el as HTMLInputElement).labels;
    if (ls && ls.length) return clean(ls[0].textContent).slice(0, 60);
    return clean(el.getAttribute('placeholder') || el.getAttribute('name')).slice(0, 60);
  };
  /** Column name of a table cell. */
  const columnOf = (el: Element): string => {
    const td = el.closest('td,[role="cell"],[role="gridcell"]');
    if (!td) return '';
    const row = td.closest('tr,[role="row"]');
    const table = td.closest('table,[role="table"],[role="grid"]');
    if (!row || !table) return '';
    const idx = Array.from(row.children).indexOf(td);
    const head = Array.from(table.querySelectorAll('tr,[role="row"]')).find((q) => q.querySelector('th,[role="columnheader"]'));
    if (!head || head === row || idx < 0 || !head.children[idx]) return '';
    return clean(head.children[idx].textContent).slice(0, 60);
  };

  const readField = (el: Element) => {
    const input = el as HTMLInputElement;
    const tag = el.tagName;
    const type = (input.type || '').toLowerCase();
    if (type === 'hidden' || type === 'checkbox' || type === 'radio' || type === 'range' || type === 'color' || type === 'file') return;
    let value = '';
    if (tag === 'SELECT') {
      const s = el as HTMLSelectElement;
      value = Array.from(s.selectedOptions).map((o) => clean(o.textContent)).join(', ');
    } else if (type === 'submit' || type === 'button' || type === 'reset') value = input.value;
    else if (isSensitive(el)) return; // secrets never leave the page, not even as a comparison
    else value = input.value || input.placeholder || '';
    value = clean(value).slice(0, 2000);
    if (!value) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const cell = cellId(el);
    const field = type === 'submit' || type === 'button' || type === 'reset' ? '' : labelOf(el);
    const name = el.getAttribute('data-testid') || el.getAttribute('data-test') || el.getAttribute('data-qa') || el.getAttribute('data-cy') || (input.name ? 'name=' + input.name : '');
    const parts = value.split(' ');
    const step = r.width / Math.max(parts.join(' ').length, 1);
    let x = r.left;
    const h = Math.min(r.height, 24);
    for (const w of parts) {
      add(el, w, { left: x, right: Math.min(x + step * w.length, r.right), top: r.top + (r.height - h) / 2, bottom: r.top + (r.height + h) / 2 }, cell, field, name);
      x += step * (w.length + 1);
    }
  };

  const range = document.createRange();
  // text of one cell may be spread over several inline elements: "$" + "12" is one word when nothing separates them
  let last: { cell: number; right: number; top: number; spaced: boolean } | null = null;
  const readText = (node: Text, el: Element) => {
    const src = node.data;
    if (!/\S/.test(src)) {
      if (last) last.spaced = true;
      return;
    }
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible' || parseFloat(cs.fontSize) < 2) return;
    const cell = cellId(cellOf(el));
    const field = columnOf(el);
    const name = stableId(el);
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) && !truncated) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      // a word broken over two lines is still one word: its box is the first part
      const r = rects[0];
      const text = transform(m[0], cs);
      const glued: boolean = m.index === 0 && !!last && !last.spaced && last.cell === cell && Math.abs(last.top - r.top) < r.height * 0.6 && r.left - last.right < 2 && r.left - last.right > -3;
      const before = words.length;
      if (glued && words.length) {
        const w = words[words.length - 1];
        w.text += text;
        w.bbox.width = Math.max(w.bbox.width, Math.round(r.right + sx) - w.bbox.x);
        if (w.id !== name) delete w.id;
      } else add(el, text, r, cell, field, name);
      if (words.length > before || glued) last = { cell, right: r.right, top: r.top, spaced: m.index + m[0].length < src.length };
      else last = null;
    }
  };

  const visit = (el: Element) => {
    if (truncated) return;
    const tag = el.tagName;
    if (tag === 'CANVAS' || tag === 'VIDEO' || tag === 'OBJECT') {
      const r = el.getBoundingClientRect();
      if (isShown(el) && r.width >= 60 && r.height >= 40) opaque++;
    }
    if (SKIP.has(tag)) return;
    if (!isShown(el)) return;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (getComputedStyle(el).visibility === 'visible') readField(el);
      last = null;
      return;
    }
    if (tag === 'IMG') {
      const img = el as HTMLImageElement;
      const r = img.getBoundingClientRect();
      if (r.width >= 12 && r.height >= 12 && getComputedStyle(el).visibility === 'visible') {
        let file = '';
        try {
          file = new URL(img.currentSrc || img.src, document.baseURI).pathname.split('/').pop() || '';
        } catch (e) {
          file = '';
        }
        // build hashes differ between environments: logo.3f9a1c22.png -> logo.png
        file = file.replace(/[.-][0-9a-f]{6,}(?=\.)/i, '');
        const alt = clean(img.alt || img.title).slice(0, 80);
        const tid = el.getAttribute('data-testid') || '';
        images.push({
          key: tid ? 'tid:' + tid : alt ? 'alt:' + alt.toLowerCase() : 'file:' + file.toLowerCase(),
          label: alt || file || 'image',
          sel: selectorOf(el),
          box: { x: Math.round(r.left + sx), y: Math.round(r.top + sy), width: Math.round(r.width), height: Math.round(r.height) },
          loaded: img.complete && img.naturalWidth > 0,
        });
      }
      return;
    }
    const kids = el.shadowRoot ? el.shadowRoot.childNodes : tag === 'SLOT' && (el as HTMLSlotElement).assignedNodes().length ? (el as HTMLSlotElement).assignedNodes() : el.childNodes;
    for (const n of Array.from(kids)) {
      if (n.nodeType === 3) readText(n as Text, el);
      else if (n.nodeType === 1) visit(n as Element);
    }
  };
  visit(root);

  const doc = document.documentElement;
  const at = root.getBoundingClientRect();
  const scoped = !!arg.scopeSelector && root !== document.body;
  return {
    words,
    images: images.slice(0, 300),
    width: Math.max(doc.scrollWidth, vw),
    height: Math.max(doc.scrollHeight, vh),
    view: scoped ? { width: at.width, height: at.height, x: at.left + sx, y: at.top + sy } : { width: vw, height: vh, x: sx, y: sy },
    truncated,
    opaque,
  };
}

/** Words as OCR lines. Rows are rebuilt from geometry by the data engine, so one line per cell row is enough. */
export function toOcrLines(words: LiveWord[]): OcrLine[] {
  const lines: OcrLine[] = [];
  let cur: LiveWord[] = [];
  const flush = () => {
    if (cur.length) lines.push({ words: cur });
    cur = [];
  };
  for (const w of words) {
    const p = cur[cur.length - 1];
    if (p && (p.cell !== w.cell || Math.abs(p.bbox.y + p.bbox.height / 2 - (w.bbox.y + w.bbox.height / 2)) > 0.6 * Math.min(p.bbox.height, w.bbox.height))) flush();
    cur.push(w);
  }
  flush();
  return lines;
}

/** Adds a child frame's words at the frame's place in the page. */
export function mergeFrame(page: LivePageText, frame: LivePageText, at: ShotRect, n: number): void {
  for (const w of frame.words) {
    const x = w.bbox.x - frame.view.x, y = w.bbox.y - frame.view.y;
    if (x < 0 || y < 0 || x > at.width || y > at.height) continue;
    page.words.push({ ...w, sel: '', cell: (w.cell || 0) + n * 1_000_000, bbox: { ...w.bbox, x: Math.round(at.x + x), y: Math.round(at.y + y) } });
  }
  page.opaque += frame.opaque;
  page.truncated = page.truncated || frame.truncated;
}
