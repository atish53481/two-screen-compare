"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applyReadingEdit = applyReadingEdit;
exports.summarizeFindings = summarizeFindings;
/**
 * Reviewer corrections of OCR readings (Two Screen Comparison). Pure and dependency-free apart from the value
 * comparison, so the browser can re-evaluate a finding without another server round trip. The raw OCR reading is kept.
 */
const screenshot_data_1 = require("./screenshot-data");
const screenshot_types_1 = require("./screenshot-types");
const HIGH = ['number', 'currency', 'percent', 'identifier', 'date'];
function applyReadingEdit(f, edit, opts) {
    if (!edit || f.devValue === undefined || f.prodValue === undefined)
        return f;
    const val = (e, raw) => (e === undefined ? raw : e.trim() || null);
    const devValue = val(edit.dev, f.devValue), prodValue = val(edit.prod, f.prodValue);
    if (devValue === f.devValue && prodValue === f.prodValue)
        return f;
    const equal = devValue === prodValue || (devValue !== null && prodValue !== null && (0, screenshot_data_1.valuesEqual)(devValue, prodValue, opts, f.field));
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
function summarizeFindings(findings, scope) {
    const byScope = Object.fromEntries(screenshot_types_1.SHOT_SCOPES.map((s) => [s, { checked: scope.includes(s), findings: 0, mismatches: 0, uncertain: 0 }]));
    const t = { byScope, byCategory: {}, confirmedMismatches: 0, uncertainItems: 0, correctedMatches: 0 };
    for (const f of findings) {
        if (f.number <= 0 || !f.scope)
            continue;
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
        }
        else {
            s.mismatches++;
            t.confirmedMismatches++;
        }
    }
    return t;
}
