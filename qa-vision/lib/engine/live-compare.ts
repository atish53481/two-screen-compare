/**
 * Live Comparison step: the Two Screen Comparison checks on two live pages. Text and data go through the same engine
 * (screenshot-data.ts) with words read from the DOM; styling, layout and form states use the pages' real values instead
 * of estimates from pixels. Pure: page reads in, finding drafts out.
 */
import { pairElements, diffDom } from './dom-diff';
import { diffCss } from './css-diff';
import { diffA11y } from './a11y-diff';
import { diffData, type DataItem } from './screenshot-data';
import { redactSecrets } from './runtime-diff';
import { toOcrLines, type LivePageText, type LiveWord } from './live-text';
import type { ElementSnapshot, FindingDraft, LiveBox, LiveScope } from './types';
import type { ShotRect, ShotTextOptions } from './screenshot-types';

export const LIVE_SCOPES: LiveScope[] = ['data_text', 'images_diagrams', 'css_styling', 'alignment_layout', 'form_states', 'network_console', 'accessibility'];
export const DEFAULT_LIVE_SCOPE: LiveScope[] = ['data_text'];

/** Valid, de-duplicated scopes in priority order; null when the input is not a list. */
export function sanitizeLiveScope(input: unknown): LiveScope[] | null {
  if (!Array.isArray(input)) return null;
  return LIVE_SCOPES.filter((s) => input.includes(s));
}

const MISSING_DEV = '(missing on DEV)', MISSING_PROD = '(missing on PROD)';
const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Page px -> the step's viewport screenshot; null when it is scrolled out of view. */
export function toView(b: ShotRect | null, p: LivePageText): LiveBox | null {
  if (!b) return null;
  const x = b.x - p.view.x, y = b.y - p.view.y;
  if (x + b.width <= 0 || y + b.height <= 0 || x >= p.view.width || y >= p.view.height) return null;
  const l = Math.max(0, x), t = Math.max(0, y);
  return { x: l, y: t, width: Math.min(p.view.width, x + b.width) - l, height: Math.min(p.view.height, y + b.height) - t };
}

const inside = (w: LiveWord, b: ShotRect) => {
  const cx = w.bbox.x + w.bbox.width / 2, cy = w.bbox.y + w.bbox.height / 2;
  return cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height;
};
const selectorAt = (p: LivePageText, b: ShotRect | null) => (b && p.words.find((w) => w.sel && inside(w, b))?.sel) || undefined;

export interface LiveTextResult {
  drafts: FindingDraft[];
  matched: number;
  devItems: number;
  prodItems: number;
}

/** Data & Text: every visible word of both pages, matched by content. */
export function compareLiveText(dev: LivePageText, prod: LivePageText, text: ShotTextOptions): LiveTextResult {
  const r = diffData({
    dev: { lines: toOcrLines(dev.words), width: dev.width, height: dev.height },
    prod: { lines: toOcrLines(prod.words), width: prod.width, height: prod.height },
    opts: text,
  });
  const drafts = r.items.map((it): FindingDraft => {
    const missing = it.devValue === null, extra = it.prodValue === null;
    const dv = it.devValue === null ? MISSING_DEV : redactSecrets(it.devValue);
    const pv = it.prodValue === null ? MISSING_PROD : redactSecrets(it.prodValue);
    const value = it.prodValue ?? it.devValue ?? '';
    const strong = ['number', 'currency', 'percent', 'date', 'identifier'].includes(it.valueType);
    return {
      type: strong || it.record || it.valueType === 'status' ? 'Data' : 'Text',
      component: short(componentOf(it, value, dev, prod)),
      property: it.kind === 'mismatch' || it.kind === 'uncertain' ? undefined : it.kind,
      devValue: dv,
      prodValue: pv,
      severity: strong || it.record ? 'high' : 'medium',
      classification: it.kind === 'uncertain' ? 'NOT_COMPARABLE' : undefined,
      description: missing
        ? `${it.record ? 'Record' : 'Text'} shown on PROD is missing on DEV: “${short(pv, 200)}”.`
        : extra
          ? `${it.record ? 'Record' : 'Text'} shown on DEV is not on PROD: “${short(dv, 200)}”.`
          : redactSecrets(it.explanation),
      devSelector: selectorAt(dev, it.devBox),
      prodSelector: selectorAt(prod, it.prodBox),
      scope: 'data_text',
      devBox: toView(it.devBox, dev),
      prodBox: toView(it.prodBox, prod),
    };
  });
  return { drafts, matched: r.matched, devItems: r.devItems, prodItems: r.prodItems };
}

/** The text right below or above a value: the label of a figure on a card. */
function labelNear(p: LivePageText, b: ShotRect | null): string {
  if (!b) return '';
  const h = Math.max(10, b.height);
  const near = p.words.filter((w) => {
    const over = Math.min(w.bbox.x + w.bbox.width, b.x + b.width) - Math.max(w.bbox.x, b.x);
    const gap = w.bbox.y >= b.y + b.height - 2 ? w.bbox.y - (b.y + b.height) : b.y >= w.bbox.y + w.bbox.height - 2 ? b.y - (w.bbox.y + w.bbox.height) : -1;
    return over > 0 && gap >= -2 && gap < 1.2 * h && /\p{L}{2}/u.test(w.text);
  });
  const below = near.find((w) => w.bbox.y >= b.y + b.height - 2) || near[0];
  if (!below) return '';
  const text = p.words.filter((w) => w.cell === below.cell).map((w) => w.text).join(' ');
  return text.length <= 40 ? text : '';
}

function componentOf(it: DataItem, value: string, dev: LivePageText, prod: LivePageText): string {
  // plain text is its own name; a label above it is only guessed from the layout
  if (it.valueType === 'text' && !it.record) return value;
  if (!it.field && !it.record && it.valueType !== 'status') return labelNear(prod, it.prodBox) || labelNear(dev, it.devBox) || value;
  const row = it.section?.match(/Row “([^”]+)”/)?.[1];
  if (it.field && row && row !== it.field) return `${row} / ${it.field}`;
  return it.field || value;
}

/** Images & Diagrams, the part the DOM knows: missing, extra and broken images. */
export function compareLiveImages(dev: LivePageText, prod: LivePageText): FindingDraft[] {
  const out: FindingDraft[] = [];
  const group = (p: LivePageText) => {
    const m = new Map<string, LivePageText['images']>();
    for (const i of p.images) m.set(i.key, [...(m.get(i.key) || []), i]);
    return m;
  };
  const d = group(dev), p = group(prod);
  for (const key of new Set([...d.keys(), ...p.keys()])) {
    const a = d.get(key) || [], b = p.get(key) || [];
    for (let k = 0; k < Math.max(a.length, b.length); k++) {
      const x = a[k], y = b[k];
      const base = {
        type: 'Visual' as const,
        component: short(`Image ${(x || y).label}`),
        scope: 'images_diagrams' as const,
        devSelector: x?.sel,
        prodSelector: y?.sel,
        devBox: x ? toView(x.box, dev) : null,
        prodBox: y ? toView(y.box, prod) : null,
      };
      if (!x || !y)
        out.push({ ...base, property: 'presence', devValue: x ? 'image shown' : MISSING_DEV, prodValue: y ? 'image shown' : MISSING_PROD, severity: 'medium', description: `Image “${(x || y).label}” is shown only on ${x ? 'DEV' : 'PROD'}.` });
      else if (x.loaded !== y.loaded)
        out.push({ ...base, property: 'loaded', devValue: x.loaded ? 'loaded' : 'broken', prodValue: y.loaded ? 'loaded' : 'broken', severity: 'high', description: `Image “${x.label}” is broken on ${x.loaded ? 'PROD' : 'DEV'}.` });
    }
  }
  return out;
}

const CONTROL_TAGS = new Set(['input', 'select', 'textarea', 'button']);
const CONTROL_ROLES = new Set(['button', 'checkbox', 'radio', 'switch', 'combobox', 'textbox', 'tab', 'menuitem', 'option', 'slider', 'spinbutton']);
const isControl = (e?: ElementSnapshot) => !!e && (CONTROL_TAGS.has(e.tag) || CONTROL_ROLES.has(e.role));

/** Elements whose name differs (so their keys do) but that sit at the same place in the page are the same element. */
function alignKeys(dev: ElementSnapshot[], prod: ElementSnapshot[]): ElementSnapshot[] {
  const { devOnly, prodOnly } = pairElements(dev, prod);
  const byPath = new Map(devOnly.map((e) => [`${e.tag}|${e.path}`, e]));
  const renamed = new Map<ElementSnapshot, string>();
  for (const e of prodOnly) {
    const d = byPath.get(`${e.tag}|${e.path}`);
    if (!d) continue;
    renamed.set(e, d.key);
    byPath.delete(`${e.tag}|${e.path}`);
  }
  return renamed.size ? prod.map((e) => (renamed.has(e) ? { ...e, key: renamed.get(e)! } : e)) : prod;
}

const GROUP_AT = 4;
const MAX_PER_SCOPE = 40;

/** The same difference on many elements is one finding that names them, so a theme change never floods the report. */
function grouped(drafts: FindingDraft[], keyOf: (d: FindingDraft) => string, say: (n: number, d: FindingDraft) => string): FindingDraft[] {
  const m = new Map<string, FindingDraft[]>();
  for (const d of drafts) m.set(keyOf(d), [...(m.get(keyOf(d)) || []), d]);
  const out: FindingDraft[] = [];
  for (const list of m.values()) {
    if (list.length < GROUP_AT) {
      out.push(...list);
      continue;
    }
    const names = [...new Set(list.map((d) => d.component))];
    out.push({
      ...list[0],
      component: say(list.length, list[0]),
      description: `${list[0].description.split(' on ')[0]} on ${list.length} elements: ${names.slice(0, 12).map((n) => short(n, 40)).join(', ')}${names.length > 12 ? '…' : ''}.`,
    });
  }
  return out;
}

const capped = (drafts: FindingDraft[], what: string, scope: LiveScope): FindingDraft[] =>
  drafts.length <= MAX_PER_SCOPE
    ? drafts
    : [
        ...drafts.slice(0, MAX_PER_SCOPE),
        { type: drafts[0].type, component: `More ${what} differences`, property: 'more', devValue: `${drafts.length - MAX_PER_SCOPE} more`, prodValue: '(not listed)', severity: 'low', description: `${drafts.length - MAX_PER_SCOPE} further ${what} differences on this page are not listed.`, scope },
      ];

/** CSS & Styling, Alignment & Layout, Form Elements & States, Accessibility: from the pages' real elements. */
export function compareLiveElements(
  devEls: ElementSnapshot[],
  prodEls: ElementSnapshot[],
  scope: LiveScope[],
  opts: { layoutTolerancePx: number },
  view: { dev: LivePageText | null; prod: LivePageText | null },
): FindingDraft[] {
  const has = (s: LiveScope) => scope.includes(s);
  const prod = alignKeys(devEls, prodEls);
  const { pairs } = pairElements(devEls, prod);
  const out: FindingDraft[] = [];

  if (has('css_styling') || has('alignment_layout')) {
    // an element that holds other text is allowed to have another size; its position and style still count
    const sameText = new Set(pairs.filter(([d, p]) => d.text === p.text).map(([d]) => d.selector));
    const all = diffCss(pairs, { layoutTolerancePx: opts.layoutTolerancePx });
    if (has('css_styling')) {
      const css = all.filter((d) => d.type === 'CSS').map((d) => ({ ...d, scope: 'css_styling' as const }));
      const shared = grouped(css, (d) => `${d.property}|${d.devValue}|${d.prodValue}`, (n, d) => `${d.property} on ${n} elements`);
      // what is left is particular to one element: one finding with all its properties
      const single = new Map<string, FindingDraft[]>();
      const rest: FindingDraft[] = [];
      for (const d of shared) {
        if (/ on \d+ elements$/.test(d.component)) rest.push(d);
        else single.set(d.devSelector || d.component, [...(single.get(d.devSelector || d.component) || []), d]);
      }
      for (const list of single.values()) {
        const line = (v: 'devValue' | 'prodValue') => list.map((d) => `${d.property}: ${d[v] || '(none)'}`).join('; ');
        rest.push(
          list.length === 1
            ? list[0]
            : { ...list[0], property: 'styles', devValue: line('devValue'), prodValue: line('prodValue'), severity: list.some((d) => d.severity === 'medium') ? 'medium' : 'low', description: `${list.length} styles differ on ${list[0].component}: ${list.map((d) => d.property).join(', ')}` }
        );
      }
      out.push(...capped(rest, 'styling', 'css_styling'));
    }
    if (has('alignment_layout')) {
      const px = (s: string) => Number.parseFloat(s) || 0;
      // an element that merely moves along with its container is not misplaced itself
      const byPath = new Map(pairs.map(([d, p]) => [d.path, { x: d.box.x - p.box.x, y: d.box.y - p.box.y }]));
      const pathOf = new Map(pairs.map(([d]) => [d.selector, d.path]));
      const carried = (d: FindingDraft) => {
        const f = d.property === 'box.x' ? 'x' : d.property === 'box.y' ? 'y' : null;
        let path = pathOf.get(d.devSelector || '') || '';
        if (!f || !path) return false;
        const own = byPath.get(path)![f];
        while (path.includes(' > ')) {
          path = path.slice(0, path.lastIndexOf(' > '));
          const up = byPath.get(path);
          if (up) return Math.abs(own - up[f]) <= opts.layoutTolerancePx;
        }
        return false;
      };
      const boxes = all.filter((d) => d.type === 'Layout' && !carried(d) && (!/box\.[wh]/.test(d.property || '') || sameText.has(d.devSelector || '')));
      // one finding per element (position and size together), then equal shifts together
      const per = new Map<string, FindingDraft[]>();
      for (const d of boxes) per.set(d.devSelector || '', [...(per.get(d.devSelector || '') || []), d]);
      const merged = [...per.values()].map((list): FindingDraft => {
        const part = (d: FindingDraft) => (d.property || '').replace('box.', '');
        return {
          ...list[0],
          scope: 'alignment_layout',
          property: 'box',
          devValue: list.map((d) => `${part(d)} ${d.devValue}`).join(', '),
          prodValue: list.map((d) => `${part(d)} ${d.prodValue}`).join(', '),
          description: `Position or size differs on ${list[0].component}: ${list.map((d) => `${part(d)} by ${Math.abs(px(d.devValue) - px(d.prodValue))}px`).join(', ')}`,
        };
      });
      const shift = (d: FindingDraft) =>
        (per.get(d.devSelector || '') || []).map((q) => `${q.property}:${px(q.devValue) - px(q.prodValue)}`).join('|');
      out.push(...capped(grouped(merged, shift, (n) => `${n} elements shifted alike`), 'layout', 'alignment_layout'));
    }
  }

  if (has('form_states')) {
    const byDev = new Map(devEls.map((e) => [e.selector, e])), byProd = new Map(prod.map((e) => [e.selector, e]));
    const forms = diffDom(devEls, prod).filter((d) => {
      if (d.property === 'order' || d.property === 'tag' || d.property === 'attr:href') return false;
      return isControl(byDev.get(d.devSelector || '')) || isControl(byProd.get(d.prodSelector || ''));
    });
    out.push(...capped(forms.map((d) => ({ ...d, scope: 'form_states' as const })), 'form', 'form_states'));
  }

  if (has('accessibility')) out.push(...capped(diffA11y(pairs).map((d) => ({ ...d, scope: 'accessibility' as const })), 'accessibility', 'accessibility'));

  // where each finding is in the screenshots
  const box = (els: ElementSnapshot[], sel: string | undefined, p: LivePageText | null): LiveBox | null => {
    const e = sel ? els.find((q) => q.selector === sel) : undefined;
    return e && p ? toView({ x: e.box.x, y: e.box.y, width: e.box.w, height: e.box.h }, p) : null;
  };
  const named = (d: FindingDraft) => {
    if (!d.component.startsWith('path:')) return d.component;
    const last = d.component.split(' > ').pop() || '';
    return `<${last.replace(/^path:/, '').replace(/:nth-of-type\(\d+\)/, '')}>`;
  };
  return out.map((d) => ({ ...d, component: named(d), devBox: box(devEls, d.devSelector, view.dev), prodBox: box(prod, d.prodSelector, view.prod) }));
}

/** Words inside the viewport, in screenshot pixels: what OCR would read in the step's screenshot. */
export function viewportWords(p: LivePageText): LiveWord[] {
  return p.words
    .map((w) => ({ ...w, bbox: { ...w.bbox, x: w.bbox.x - p.view.x, y: w.bbox.y - p.view.y } }))
    .filter((w) => w.bbox.x >= 0 && w.bbox.y >= 0 && w.bbox.x + w.bbox.width <= p.view.width && w.bbox.y + w.bbox.height <= p.view.height);
}
