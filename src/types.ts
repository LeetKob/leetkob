// Module boundaries for PA#3 (see docs/decisions/pa3-architecture.md).
// The worker only talks to the sandbox through JudgeFn and to the checker through ReviewFn,
// so each side can be tested with a fake of the other (test/helpers/fakes.ts).

export type Verdict = 'pass' | 'violation' | 'unsure';
// FAQ-09: the TA sees why a verdict is unsure. model-unsure: the model itself answered unsure.
export type UnsureReason =
  'model-off' | 'model-unsure' | 'schema' | 'timeout' | 'evidence-mismatch' | 'model-error' | 'cost-cap';
export interface Evidence {
  line: number;
  text: string;
}

// B2: compile and run inside the sandbox
export interface JudgeInput {
  jobId: string;
  source: string;
  tests: { input: string; expected: string }[];
  cpuMs: number;
  memoryMb: number;
}
export interface JudgeResult {
  status:
    | 'accepted'
    | 'compile_error'
    | 'wrong_answer'
    | 'time_limit'
    | 'memory_limit'
    | 'runtime_error'
    | 'output_limit';
  compileStderr?: string;
  tests: { idx: number; verdict: 'AC' | 'WA' | 'TLE' | 'MLE' | 'RE' | 'OLE'; timeMs: number }[];
}
export type JudgeFn = (input: JudgeInput) => Promise<JudgeResult>;

// B4–B6: hard rules first, then the model, with schema validation and a timeout
export interface ReviewInput {
  statement: string;
  constraints: { id: string; text: string }[]; // never the deduction: the TA owns it
  source: string;
}
export interface ConstraintResult {
  constraint: string;
  verdict: Verdict;
  evidence: Evidence[];
  source: 'hard-rule' | 'model';
  unsureReason?: UnsureReason;
  /** The model's one-sentence reason, shown to the TA (FAQ-09). */
  reason?: string;
}
export interface ReviewBudget {
  canSpend: () => boolean;
  recordSpend: (usd: number) => void;
}
/** Told how the hard rules went, for the trace (PA#5). */
export interface ReviewObserver {
  hardRules?: (info: { startMs: number; durationMs: number; decided: string[]; forModel: string[] }) => void;
}
export type ReviewFn = (
  input: ReviewInput,
  opts: { modelOff: boolean; budget?: ReviewBudget; observe?: ReviewObserver },
) => Promise<ConstraintResult[]>;
