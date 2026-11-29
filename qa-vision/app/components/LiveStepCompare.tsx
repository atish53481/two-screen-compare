'use client';

import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { LiveBox, LiveScope, LiveStep } from '../../lib/engine/types';
import { evidenceUrl, isExpected, SEVERITY_STYLE, type Finding } from './types';

export const LIVE_OPTIONS: Array<{ id: LiveScope; label: string; hint: string; color: string; code: string }> = [
  { id: 'data_text', label: 'Data & Text', hint: 'Numbers, amounts, dates, statuses, IDs, labels, table cells. Ignores color, font, size and position.', color: '#f43f5e', code: 'DATA' },
  { id: 'images_diagrams', label: 'Images & Diagrams', hint: 'Missing, broken or different images, icons and charts', color: '#a855f7', code: 'IMG' },
  { id: 'css_styling', label: 'CSS & Visual Styling', hint: 'Real computed colors, fonts, borders and spacing', color: '#f59e0b', code: 'CSS' },
  { id: 'alignment_layout', label: 'Alignment & Layout', hint: 'Moved or resized elements', color: '#38bdf8', code: 'LAY' },
  { id: 'form_states', label: 'Form Elements & States', hint: 'Checked, disabled, required or missing controls', color: '#10b981', code: 'FORM' },
  { id: 'network_console', label: 'Network & Console', hint: 'Live only: API responses and browser errors', color: '#94a3b8', code: 'NET' },
  { id: 'accessibility', label: 'Accessibility', hint: 'Live only: labels, alt texts, focus', color: '#84cc16', code: 'A11Y' },
];
const OPTION = new Map(LIVE_OPTIONS.map((o) => [o.id, o]));

interface Props {
  scope: LiveScope[];
  onScope: (s: LiveScope[]) => void;
  step: LiveStep | null;
  findings: Finding[];
  labelA: string;
  labelB: string;
  evidenceId: string | null;
  selectedId: string | null;
  onSelect: (f: Finding) => void;
  comparing: boolean;
}

interface Row {
  n: number;
  f: Finding;
  scope?: LiveScope;
  devBox: LiveBox | null;
  prodBox: LiveBox | null;
}

function Shot({ src, label, rows, side, active, onHover, onSelect }: { src: string; label: string; rows: Row[]; side: 'dev' | 'prod'; active: string | null; onHover: (id: string | null) => void; onSelect: (f: Finding) => void }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-700 bg-black">
      <div className="bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-300">{label}</div>
      <div className="relative">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={`${label} at this step`} data-testid={`step-shot-${side}`} className="block w-full" onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
        {size && (
          <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden="true">
            {rows.map((r) => {
              const b = side === 'dev' ? r.devBox : r.prodBox;
              if (!b) return null;
              const color = OPTION.get(r.scope as LiveScope)?.color || '#f43f5e';
              const on = active === r.f.id;
              return (
                <g key={r.f.id} data-testid={`step-box-${side}`} className="cursor-pointer" onClick={() => onSelect(r.f)} onMouseEnter={() => onHover(r.f.id)} onMouseLeave={() => onHover(null)}>
                  <rect x={b.x - 3} y={b.y - 3} width={b.width + 6} height={b.height + 6} fill={on ? `${color}44` : 'transparent'} stroke={color} strokeWidth={on ? 4 : 2} rx={4} />
                  <rect x={b.x - 3} y={Math.max(0, b.y - 22)} width={10 + String(r.n).length * 9} height={18} fill={color} rx={3} />
                  <text x={b.x + 2} y={Math.max(0, b.y - 22) + 14} fontSize={14} fontWeight={700} fill="#000">{r.n}</text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}

/** The Two Screen Comparison of the page that is open now: options, both screens with numbered boxes, exact values. */
export default function LiveStepCompare({ scope, onScope, step, findings, labelA, labelB, evidenceId, selectedId, onSelect, comparing }: Props) {
  const [hover, setHover] = useState<string | null>(null);
  const [showExpected, setShowExpected] = useState(false);
  const byId = new Map(findings.map((f) => [f.id, f]));
  const all = (step?.findings || []).flatMap((s) => {
    const f = byId.get(s.id);
    return f ? [{ f, scope: s.scope, devBox: s.devBox, prodBox: s.prodBox }] : [];
  });
  const order = (s?: LiveScope) => (s ? LIVE_OPTIONS.findIndex((o) => o.id === s) : 99);
  const expected = all.filter((r) => isExpected(r.f)).length;
  const rows: Row[] = all
    .filter((r) => showExpected || !isExpected(r.f))
    .sort((a, b) => order(a.scope) - order(b.scope) || (a.devBox?.y ?? a.prodBox?.y ?? 1e9) - (b.devBox?.y ?? b.prodBox?.y ?? 1e9))
    .map((r, i) => ({ ...r, n: i + 1 }));
  const active = hover || selectedId;

  const toggle = (id: LiveScope) => {
    const next = scope.includes(id) ? scope.filter((s) => s !== id) : LIVE_OPTIONS.map((o) => o.id).filter((s) => s === id || scope.includes(s));
    if (next.length) onScope(next);
  };

  return (
    <section data-testid="live-step" className="rounded-2xl border border-zinc-800 bg-zinc-900">
      <div className="border-b border-zinc-800 p-4" data-testid="live-scope">
        <div className="mb-2 text-sm font-semibold">What do you want to compare?</div>
        <div className="flex flex-wrap gap-2">
          {LIVE_OPTIONS.map((o) => {
            const on = scope.includes(o.id);
            return (
              <label key={o.id} title={o.hint} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${on ? 'border-zinc-500 bg-zinc-800 text-white' : 'border-zinc-800 text-zinc-400'}`}>
                <input type="checkbox" checked={on} disabled={on && scope.length === 1} onChange={() => toggle(o.id)} data-testid={`live-scope-${o.id}`} />
                <span className="h-2 w-2 rounded-full" style={{ background: o.color }} />
                {o.label}
              </label>
            );
          })}
        </div>
      </div>

      {!step ? (
        <div className="p-6 text-sm text-zinc-500" data-testid="live-step-empty">
          {comparing ? 'Comparing the page…' : 'Press Start Comparison. The page open in both panes is then compared after every action.'}
        </div>
      ) : (
        <div className="p-4">
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm" data-testid="live-step-summary" data-count={rows.length} data-comparable={step.comparable ? 'true' : 'false'}>
            {!step.comparable ? (
              <span className="flex items-center gap-2 font-semibold text-amber-300"><AlertTriangle className="h-5 w-5" /> Not compared</span>
            ) : rows.length === 0 ? (
              <span className="flex items-center gap-2 font-semibold text-emerald-300"><CheckCircle2 className="h-5 w-5" /> No differences on this page in the selected checks</span>
            ) : (
              <span className="font-semibold text-rose-300">{rows.length} difference{rows.length === 1 ? '' : 's'} on this page</span>
            )}
            <span className="font-mono text-xs text-zinc-500">{step.page} · {step.steps.join(', ')}</span>
            {step.comparable && step.scope.includes('data_text') && <span className="text-xs text-zinc-400">{step.matched} text items match</span>}
            {step.suppressed > 0 && <span className="text-xs text-zinc-400">{step.suppressed} hidden by ignore rules</span>}
            {expected > 0 && (
              <label className="flex items-center gap-1 text-xs text-zinc-400">
                <input type="checkbox" checked={showExpected} onChange={(e) => setShowExpected(e.target.checked)} /> Show {expected} expected
              </label>
            )}
          </div>
          {step.comparable && (
            <div className="mb-3 flex flex-wrap gap-2 text-xs">
              {LIVE_OPTIONS.map((o) => {
                const n = rows.filter((r) => r.scope === o.id).length;
                const on = step.scope.includes(o.id);
                return (
                  <span key={o.id} data-testid={`live-count-${o.id}`} className={`rounded-full border px-2.5 py-0.5 ${on ? (n ? 'border-rose-700 text-rose-200' : 'border-emerald-800 text-emerald-300') : 'border-zinc-800 text-zinc-600'}`}>
                    {o.label}: {on ? (n ? n : 'no differences') : 'not checked'}
                  </span>
                );
              })}
            </div>
          )}
          {step.notes.map((n) => (
            <div key={n} className="mb-2 text-xs text-amber-300">{n}</div>
          ))}
          {step.devShot && step.prodShot && evidenceId && (
            <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
              <Shot key={`d${step.stamp}`} src={evidenceUrl(evidenceId, step.devShot)} label={labelA} rows={rows} side="dev" active={active} onHover={setHover} onSelect={onSelect} />
              <Shot key={`p${step.stamp}`} src={evidenceUrl(evidenceId, step.prodShot)} label={labelB} rows={rows} side="prod" active={active} onHover={setHover} onSelect={onSelect} />
            </div>
          )}
          {rows.length > 0 && (
            <div className="max-h-[28rem] overflow-auto rounded-xl border border-zinc-800">
              <table className="w-full table-fixed text-left text-sm">
                <thead className="sticky top-0 bg-zinc-950 text-xs text-zinc-400">
                  <tr><th className="w-24 px-3 py-2">#</th><th className="px-3 py-2">What</th><th className="px-3 py-2">{labelA}</th><th className="px-3 py-2">{labelB}</th><th className="w-24 px-3 py-2">Severity</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const o = OPTION.get(r.scope as LiveScope);
                    return (
                      <tr key={r.f.id} data-testid="live-step-row" tabIndex={0} onClick={() => onSelect(r.f)} onKeyDown={(e) => { if (e.key === 'Enter') onSelect(r.f); }} onMouseEnter={() => setHover(r.f.id)} onMouseLeave={() => setHover(null)} className={`cursor-pointer border-t border-zinc-800 align-top ${active === r.f.id ? 'bg-zinc-800' : ''}`}>
                        <td className="px-3 py-2 font-mono text-xs"><span className="rounded px-1.5 py-0.5 font-bold text-black" style={{ background: o?.color || '#f43f5e' }}>{r.n}</span> {o?.code || ''}</td>
                        <td className="break-words px-3 py-2">{r.f.component}{r.f.property ? <span className="block font-mono text-xs text-zinc-500">{r.f.property}</span> : null}</td>
                        <td className="break-words px-3 py-2 font-mono text-xs text-emerald-300">{r.f.devValue}</td>
                        <td className="break-words px-3 py-2 font-mono text-xs text-rose-300">{r.f.prodValue}</td>
                        <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs ${SEVERITY_STYLE[r.f.severity] || SEVERITY_STYLE.low}`}>{r.f.severity}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {rows.some((r) => !r.devBox && !r.prodBox) && <div className="mt-2 text-xs text-zinc-500">Differences without a box are outside the visible part of the page, or have no position (for example network calls).</div>}
        </div>
      )}
    </section>
  );
}
