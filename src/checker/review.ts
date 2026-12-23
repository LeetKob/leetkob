// The constraint review of one submission: hard rules first, then the model for what is left.
// This is the ReviewFn the worker calls and the checker command runs (docs/decisions/pa3-architecture.md §5–8).
import type { ConstraintResult, ReviewBudget, ReviewFn, ReviewInput } from '../types.ts';
import { decideBanList } from './hard-rules.ts';

/** Decides semantic constraints with the model, behind its schema check and timeout. */
export type SemanticReview = (
  input: ReviewInput,
  info?: { skippedByHardRules?: string[]; budget?: ReviewBudget },
) => Promise<ConstraintResult[]>;

const unsure = (constraint: string, unsureReason: ConstraintResult['unsureReason']): ConstraintResult => ({
  constraint,
  verdict: 'unsure',
  evidence: [],
  source: 'model',
  unsureReason,
});

export function createReview(semantic?: SemanticReview): ReviewFn {
  return async (input, { modelOff, budget, observe }) => {
    const decided = new Map<string, ConstraintResult>();
    const forModel: ReviewInput['constraints'] = [];
    const hardStart = Date.now();
    for (const c of input.constraints) {
      const d = decideBanList(c.text, input.source);
      if (d)
        decided.set(c.id, {
          constraint: c.id,
          verdict: d.verdict,
          evidence: d.evidence,
          source: 'hard-rule',
        });
      else forModel.push(c); // the model is never asked about a constraint a hard rule decided
    }
    observe?.hardRules?.({
      startMs: hardStart,
      durationMs: Date.now() - hardStart,
      decided: [...decided.keys()],
      forModel: forModel.map((c) => c.id),
    });

    if (forModel.length > 0) {
      if (modelOff) {
        for (const c of forModel) decided.set(c.id, unsure(c.id, 'model-off'));
      } else {
        if (!semantic) throw new Error('no model client is configured; run with MODEL_OFF=1');
        const answers = await semantic(
          { ...input, constraints: forModel },
          { skippedByHardRules: [...decided.keys()], budget },
        );
        for (const c of forModel) {
          decided.set(c.id, answers.find((a) => a.constraint === c.id) ?? unsure(c.id, 'schema'));
        }
      }
    }
    return input.constraints.map((c) => decided.get(c.id) ?? unsure(c.id, 'schema'));
  };
}
