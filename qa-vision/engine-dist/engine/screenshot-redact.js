"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.redactShotText = redactShotText;
exports.redactionBoxes = redactionBoxes;
exports.redactFinding = redactFinding;
exports.redactResult = redactResult;
/**
 * Redaction of text read from screenshots, applied to every finding before it reaches a report, a log or an AI
 * prompt. Secrets (passwords, tokens, keys) are always removed; personal data (emails, phone numbers, card and
 * social security numbers) only when the user turns it on. Returns boxes so exports can mask the pixels too.
 */
const runtime_diff_1 = require("./runtime-diff");
const SECRET_FIELD_RE = /pass(word|code|phrase)|\bsecret|api.?key|access.?(token|key)|\bcvv\b|\bcvc\b|\bpin\b|\bssn\b/i;
const TOKENS = [
    /\beyJ[\w-]{8,}\.[\w-]{4,}\.[\w-]{4,}/g, // JWT
    /\b(?:sk|pk|rk)[-_][\w-]{16,}/g,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
    /\bxox[abprs]-[\w-]{10,}/g,
];
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const SSN = /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g;
const CARD = /(?<![\w.,-])\d(?:[ -]?\d){12,18}(?![\w.,-]?\d)/g;
const PHONE = /\+\d[\d\s().-]{7,}\d|(?<![\w.,$-])(?:\(\d{2,4}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?!\w)/g;
function luhn(s) {
    const d = s.replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
        let n = Number(d[d.length - 1 - i]);
        if (i % 2)
            n = n * 2 > 9 ? n * 2 - 9 : n * 2;
        sum += n;
    }
    return sum % 10 === 0;
}
function redactShotText(text, personalData) {
    let t = (0, runtime_diff_1.redactSecrets)(String(text ?? ''));
    for (const re of TOKENS)
        t = t.replace(re, '[redacted secret]');
    if (personalData) {
        t = t.replace(EMAIL, '[redacted email]').replace(SSN, '[redacted id number]');
        t = t.replace(CARD, (m) => (luhn(m) ? '[redacted card number]' : m));
        t = t.replace(PHONE, '[redacted phone]');
    }
    return t;
}
/** Value shown under a label/column such as "Password" is a secret even without "label:" in the same text. */
function redactValue(value, field, personalData) {
    return field && SECRET_FIELD_RE.test(field) ? '[redacted secret]' : redactShotText(value, personalData);
}
/** Boxes of text that contains something to redact (source pixels of that image). */
function redactionBoxes(rows, personalData) {
    const out = [];
    for (const r of rows)
        for (const s of r.segs)
            if (redactValue(s.value, s.label || s.field, personalData) !== s.value || redactShotText(s.text, personalData) !== s.text)
                out.push(s.bbox);
    return out;
}
function redactFinding(f, personalData) {
    const devValue = f.devValue ? redactValue(f.devValue, f.field, personalData) : f.devValue;
    const prodValue = f.prodValue ? redactValue(f.prodValue, f.field, personalData) : f.prodValue;
    const hide = [devValue !== f.devValue ? f.devValue : null, prodValue !== f.prodValue ? f.prodValue : null].filter((v) => !!v);
    const scrub = (s) => redactShotText(hide.reduce((t, v) => t.split(v).join('[redacted]'), s), personalData);
    return {
        ...f,
        title: scrub(f.title),
        ...(f.field !== undefined ? { field: scrub(f.field) } : {}),
        ...(f.pageSection !== undefined ? { pageSection: scrub(f.pageSection) } : {}),
        ...(f.devValue !== undefined ? { devValue } : {}),
        ...(f.prodValue !== undefined ? { prodValue } : {}),
        devObservation: scrub(f.devObservation),
        prodObservation: scrub(f.prodObservation),
        evidence: scrub(f.evidence),
        ...(hide.length ? { reviewNote: `${f.reviewNote ? `${f.reviewNote} ` : ''}Values redacted; they were compared before redaction.` } : {}),
    };
}
/** Redacts every text in the result in place. Image pixels are masked by the exporters using result.redaction. */
function redactResult(r, personalData) {
    r.findings = r.findings.map((f) => redactFinding(f, personalData));
    r.ignoredFields = r.ignoredFields.map((f) => ({
        rule: f.rule,
        devItems: f.devItems.map((s) => redactShotText(s, personalData)),
        prodItems: f.prodItems.map((s) => redactShotText(s, personalData)),
    }));
    r.expectedNotes = redactShotText(r.expectedNotes, personalData);
}
