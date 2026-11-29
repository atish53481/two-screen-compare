export type Classification =
  | 'MATCH'
  | 'EXPECTED_DIFFERENCE'
  | 'POTENTIAL_DEFECT'
  | 'REPLAY_FAILURE'
  | 'NOT_COMPARABLE'
  | 'SKIPPED_BY_SAFETY_POLICY'
  | 'UNMAPPED_OR_MISSING_FEATURE';

export type Category =
  | 'Text'
  | 'Visual'
  | 'DOM'
  | 'CSS'
  | 'Layout'
  | 'Accessibility'
  | 'Data'
  | 'Network'
  | 'Console'
  | 'Interaction'
  | 'Safety'
  | 'Navigation';

/** What Live Comparison checks: the Two Screen options, plus two only a live page can answer. */
export type LiveScope = 'data_text' | 'images_diagrams' | 'css_styling' | 'alignment_layout' | 'form_states' | 'network_console' | 'accessibility';
export interface LiveBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Severity = 'low' | 'medium' | 'high' | 'critical';

/** Advisory AI analysis; never alters Finding.classification. */
export interface AiAnalysis {
  status: 'ok' | 'unavailable' | 'error';
  provider: string;
  model: string;
  explanation: string;
  observedFacts: string[];
  hypotheses: string[];
  suggestedInvestigation: string[];
  additionalTests: string[];
  proposedClassification?: Classification;
  confidence?: number;
  error?: string;
  generatedAt: string;
}

/** A finding of the latest step, with its place in that step's screenshots. */
export interface LiveStepFinding {
  id: string;
  scope?: LiveScope;
  devBox: LiveBox | null;
  prodBox: LiveBox | null;
}
/** Outcome of one live comparison (all differences present now, not only new ones). */
export interface LiveStep {
  steps: string[];
  stamp: number;
  page: string;
  /** false: DEV and PROD were on different pages, nothing was compared. */
  comparable: boolean;
  scope: LiveScope[];
  findings: LiveStepFinding[];
  matched: number;
  added: number;
  suppressed: number;
  devShot?: string;
  prodShot?: string;
  notes: string[];
}

export interface FindingDraft {
  type: Category;
  component: string;
  devValue: string;
  prodValue: string;
  severity: Severity;
  description: string;
  classification?: Classification;
  confidence?: number;
  property?: string;
  devSelector?: string;
  prodSelector?: string;
  ruleApplied?: string | null;
  /** Live Comparison option that produced the finding. */
  scope?: LiveScope;
  /** Where it is in the step's DEV / PROD screenshot (null = not in the visible part). */
  devBox?: LiveBox | null;
  prodBox?: LiveBox | null;
}

export interface Finding extends FindingDraft {
  id: string;
  timestamp: string;
  firstSeen: string;
  lastSeen: string;
  occurrences: number;
  page: string;
  fingerprint: string;
  stepIds?: string[];
  classification: Classification;
  confidence: number;
  ai?: AiAnalysis;
  devScreenshotPath?: string;
  prodScreenshotPath?: string;
  diffScreenshotPath?: string;
  diffPercent?: number;
}

export interface CaptureSettings {
  viewport: { width: number; height: number };
  /** pixelmatch per-pixel threshold, 0..1 */
  pixelThreshold: number;
  /** fraction of differing pixels that becomes a visual finding */
  visualDiffRatio: number;
  fullPage: boolean;
  maskSelectors: string[];
  /** '' = whole page */
  scopeSelector: string;
  settleMs: number;
  layoutTolerancePx: number;
}

export interface LoginConfig {
  strategy: 'manual' | 'form';
  loginPath: string;
  usernameSelector: string;
  passwordSelector: string;
  submitSelector: string;
  successSelector?: string;
  /** Default 15000. */
  timeoutMs?: number;
}
// Placeholders: defined fully in later tasks (data rules, API and DB checks).
export interface DataRule {
  /** Element key (e.g. "tid:stat-active-users") or "table:<key>:<header|*>"; the table key may contain ':' (split on the last colon). */
  target: string;
  mode: 'exact' | 'numeric' | 'tolerance' | 'percent' | 'date' | 'case-insensitive' | 'null-equals-empty' | 'ignore';
  tolerance?: number;
  /** Default 'equal'. */
  expect?: 'equal' | 'different';
}
export interface ApiCheck {
  name: string;
  path: string;
  /** Dot paths into the JSON response. */
  fields: string[];
  rule?: DataRule;
  /** Also run after a comparison whose DEV path starts with this. */
  whenPathStartsWith?: string;
}
export interface DbCheck {
  name: string;
  /** Secret refs (never the connection strings themselves). */
  devConnRef: string;
  prodConnRef: string;
  sql: string;
  rule?: DataRule;
}

/** One DOM element captured by in-page extraction (see extract.ts). */
export interface ElementSnapshot {
  key: string;
  selector: string;
  path: string;
  tag: string;
  testId: string;
  elementId: string;
  role: string;
  name: string;
  text: string;
  visible: boolean;
  enabled: boolean;
  box: { x: number; y: number; w: number; h: number };
  styles: Record<string, string>;
  attrs: Record<string, string>;
  a11y: { label: string; alt: string | null; ariaHidden: boolean; tabIndex: number; focusable: boolean };
  order: number;
}

export interface TableSnapshot {
  key: string;
  selector: string;
  headers: string[];
  rows: string[][];
  rowCount: number;
}

export interface PageSnapshot {
  url: string;
  elements: ElementSnapshot[];
  tables: TableSnapshot[];
  truncated: boolean;
}

export interface NetworkEntry {
  method: string;
  /** Origin stripped; query reduced to sorted keys "?a&b". */
  path: string;
  status: number | null;
  resourceType: string;
  contentType: string;
  /** Sorted JSON key paths, depth <= 2 (json responses <= 256 KB); never values. */
  schema: string[] | null;
  failure: string | null;
}

export interface RuntimeEvent {
  kind: 'console-error' | 'page-error' | 'request-failed';
  /** <= 300 chars, sensitive values redacted. */
  text: string;
}
