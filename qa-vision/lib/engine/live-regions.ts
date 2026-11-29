/**
 * Images & Diagrams for a live step: the Two Screen pixel/region check on the two viewport screenshots. The pages' own
 * words are passed in, so no OCR runs and changed text is never reported as a changed image.
 */
import { compareScreenshots } from './screenshot-compare';
import type { OcrResult } from './screenshot-ocr';
import type { FindingDraft } from './types';

export interface RegionRead {
  dev: OcrResult;
  prod: OcrResult;
}

export async function compareRegions(devPng: Buffer, prodPng: Buffer, read: RegionRead): Promise<FindingDraft[]> {
  const r = await compareScreenshots(devPng, prodPng, { scope: ['data_text', 'images_diagrams'], read, ocr: false, includeEvidence: false, alignment: 'top-left' });
  return r.findings
    .filter((f) => f.number > 0 && f.scope === 'images_diagrams')
    .slice(0, 30)
    .map((f) => ({
      type: 'Visual' as const,
      component: f.title.slice(0, 80),
      devValue: f.devObservation.slice(0, 200),
      prodValue: f.prodObservation.slice(0, 200),
      severity: f.severitySuggestion,
      confidence: f.confidence,
      description: `${f.title}. ${f.evidence}`.slice(0, 600),
      scope: 'images_diagrams' as const,
      devBox: f.devBbox && { x: f.devBbox.x, y: f.devBbox.y, width: f.devBbox.width, height: f.devBbox.height },
      prodBox: f.prodBbox && { x: f.prodBbox.x, y: f.prodBbox.y, width: f.prodBbox.width, height: f.prodBbox.height },
    }));
}
