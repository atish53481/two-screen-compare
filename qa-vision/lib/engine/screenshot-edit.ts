/**
 * Reviewer corrections of OCR readings (Two Screen Comparison). Pure and dependency-free apart from the value
 * comparison, so the browser can re-evaluate a finding without another server round trip. The raw OCR reading is kept.
 */
import { valuesEqual } from './screenshot-data';
import { SHOT_SCOPES, type ScreenshotFinding, type ShotScope, type ShotScopeSummary, type ShotTextOptions } from './screenshot-types';

/** undefined = not corrected; '' = the reviewer says nothing is visible on that side. */
export interface ReadingEdit {
  dev?: string;
  prod?: string;
}

const HIGH = ['number', 'currency', 'percent', 'identifier', 'date'];

export function applyReadingEdit(f: ScreenshotFinding, edit: ReadingEdit | undefined, opts: ShotTextOptions): ScreenshotFinding {
  if (!edit || f.devValue === undefined || f.prodValue === undefined) return f;
  const val = (e: string | undefined, raw: string | null) => (e === undefined ? raw : e.trim() || null);
  const devValue = val(edit.dev, f.devValue), prodValue = val(edit.prod, f.prodValue);
  if (devValue === f.devValue && prodValue === f.prodValue) return f;
  const equal = devValue === prodValue || (devValue !== null && prodValue !== null && valuesEqual(devValue, prodValue, opts, f.field));
  const status = equal ? 'matched' : devValue === null ? 'missing-in-dev' : prodValue === null ? 'extra-in-dev' : 'mismatch';
  return {
    ...f,
    devValue,
    prodValue,
    status,
    severitySuggestion: equal ? 'low' : HIGH.includes(f.valueType || 'text') ? 'high' : 'medium',
    devObservation: devValue === null ? 'Not found' : `“${devValue}”`,
    prodObservation: prodValue === null ? 'Not found' : `“${prodValue}”`,
    evidence: `Reading corrected by the reviewer (OCR read DEV “${f.devValue ?? '—'}”, PROD “${f.prodValue ?? '—'}”).`,
    ocrReading: { dev: f.devValue, prod: f.prodValue },
  };
}

export interface FindingTotals {
  byScope: Record<ShotScope, ShotScopeSummary>;
  byCategory: Record<string, number>;
  confirmedMismatches: number;
  uncertainItems: number;
  /** Findings that match after a reviewer corrected the reading. */
  correctedMatches: number;
}

export function summarizeFindings(findings: ScreenshotFinding[], scope: ShotScope[]): FindingTotals {
  const byScope = Object.fromEntries(SHOT_SCOPES.map((s) => [s, { checked: scope.includes(s), findings: 0, mismatches: 0, uncertain: 0 }])) as FindingTotals['byScope'];
  const t: FindingTotals = { byScope, byCategory: {}, confirmedMismatches: 0, uncertainItems: 0, correctedMatches: 0 };
  for (const f of findings) {
    if (f.number <= 0 || !f.scope) continue;
    if (f.status === 'matched') {
      t.correctedMatches++;
      continue;
    }
    const s = byScope[f.scope];
    s.findings++;
    t.byCategory[f.category] = (t.byCategory[f.category] || 0) + 1;
    if (f.status === 'uncertain') {
      s.uncertain++;
      t.uncertainItems++;
    } else {
      s.mismatches++;
      t.confirmedMismatches++;
    }
  }
  return t;
}
