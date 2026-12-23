// Human gate endpoints (docs/contract/post-lab-publish.md):
//   PUT  /labs/{labId}/review-queue/{submissionId}/{constraintId}
//   POST /labs/{labId}/publish
import type { DatabaseSync } from 'node:sqlite';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { bearer, bodyTooLarge, type Caller } from './auth.ts';
import { sendProblem, type FieldError } from './problem.ts';
import { COUNTED_SQL, loadLabForStaff, loadLabQueue, type SampleRng } from './review-queue.ts';

interface FinalVerdictRow {
  submission_id: number;
  constraint_id: string;
  text: string;
  deduction: number;
  effective_verdict: 'pass' | 'violation' | 'unsure';
  evidence_json: string;
  reason: string | null;
  review_note: string | null;
}

export function humanGateRouter(db: DatabaseSync, sampleRng?: SampleRng) {
  function requireStaff(forbiddenMessage: string) {
    return (req: Request, res: Response, next: NextFunction) => {
      const lab = loadLabForStaff(
        db,
        String(req.params.labId),
        res.locals.caller as Caller,
        res,
        forbiddenMessage,
      );
      if (!lab) return;
      res.locals.lab = lab;
      next();
    };
  }

  function recordDecision(req: Request, res: Response) {
    const lab = res.locals.lab as { id: number; published_at: string | null };
    const caller = res.locals.caller as Caller;
    const rawSub = String(req.params.submissionId);
    const submissionId = /^[1-9][0-9]{0,15}$/.test(rawSub) ? Number(rawSub) : null;
    const constraintId = String(req.params.constraintId);

    let body: unknown;
    try {
      body = JSON.parse(typeof req.body === 'string' ? req.body : '');
    } catch {
      return sendProblem(res, 'invalid-json', 'The request body is not valid JSON.');
    }

    const errors: FieldError[] = [];
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      errors.push({ pointer: '', detail: 'must be a JSON object' });
    } else {
      const b = body as Record<string, unknown>;
      if (b.verdict !== 'pass' && b.verdict !== 'violation') {
        errors.push({ pointer: '/verdict', detail: 'must be "pass" or "violation"' });
      }
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 2000)) {
        errors.push({ pointer: '/note', detail: 'must be a string of at most 2000 characters' });
      }
    }
    if (errors.length) return sendProblem(res, 'validation', `${errors.length} field(s) invalid`, errors);

    if (lab.published_at) {
      return sendProblem(res, 'already-published', `Marks for lab ${lab.id} have already been published.`);
    }

    const target = submissionId
      ? db
          .prepare(
            `SELECT v.submission_id
               FROM (${COUNTED_SQL}) c
               JOIN constraint_verdicts v ON v.submission_id = c.id
              WHERE v.submission_id = ? AND v.constraint_id = ?`,
          )
          .get(lab.id, submissionId, constraintId)
      : undefined;
    if (!target) {
      return sendProblem(
        res,
        'not-found',
        `Review item ${rawSub}/${constraintId} does not exist in lab ${lab.id}.`,
      );
    }

    const { verdict, note } = body as { verdict: 'pass' | 'violation'; note?: string };
    const reviewedAt = new Date().toISOString();
    const reviewNote = note ?? null;
    db.prepare(
      `UPDATE constraint_verdicts
          SET reviewed_verdict = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?
        WHERE submission_id = ? AND constraint_id = ?`,
    ).run(verdict, caller.id, reviewedAt, reviewNote, submissionId, constraintId);

    res.json({
      submissionId,
      constraint: constraintId,
      reviewedVerdict: verdict,
      reviewedAt,
      reviewNote,
    });
  }

  function publish(req: Request, res: Response) {
    const lab = res.locals.lab as { id: number; published_at: string | null };
    const caller = res.locals.caller as Caller;
    if (lab.published_at) {
      return sendProblem(res, 'already-published', `Marks for lab ${lab.id} have already been published.`);
    }

    const q = loadLabQueue(db, lab.id, lab.published_at, sampleRng);
    if (q.pendingSubmissions > 0 || q.unreviewedCount > 0) {
      return sendProblem(
        res,
        'reviews-pending',
        `Cannot publish lab ${lab.id}: ${q.pendingSubmissions} pending submission(s) and ${q.unreviewedCount} unreviewed queue item(s).`,
      );
    }

    const verdictRows = db
      .prepare(
        `SELECT v.submission_id, v.constraint_id, k.text, k.deduction,
                COALESCE(v.reviewed_verdict, v.verdict) AS effective_verdict,
                v.evidence_json, v.reason, v.review_note
           FROM (${COUNTED_SQL}) c
           JOIN constraint_verdicts v ON v.submission_id = c.id
           JOIN lab_constraints k ON k.lab_id = ? AND k.constraint_id = v.constraint_id
          ORDER BY v.submission_id, k.position`,
      )
      .all(lab.id, lab.id) as unknown as FinalVerdictRow[];

    const bySub = new Map<number, FinalVerdictRow[]>();
    for (const r of verdictRows) bySub.set(r.submission_id, [...(bySub.get(r.submission_id) ?? []), r]);

    const publishedAt = new Date().toISOString();
    const marks: {
      studentId: number;
      submissionId: number;
      judgeStatus: string;
      baseMark: number;
      totalDeduction: number;
      mark: number;
    }[] = [];

    const insertMark = db.prepare(
      `INSERT INTO published_marks
         (lab_id, student_id, submission_id, judge_status, base_mark, total_deduction, mark, breakdown_json, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      const updated = db
        .prepare('UPDATE labs SET published_at = ?, published_by = ? WHERE id = ? AND published_at IS NULL')
        .run(publishedAt, caller.id, lab.id);
      if (updated.changes === 0) {
        db.exec('ROLLBACK');
        return sendProblem(res, 'already-published', `Marks for lab ${lab.id} have already been published.`);
      }

      for (const c of q.counted) {
        const isAccepted = c.status === 'accepted';
        const baseMark = isAccepted ? 10 : 0;
        const deductions = isAccepted
          ? (bySub.get(c.id) ?? [])
              .filter((v) => v.effective_verdict === 'violation')
              // FAQ-08: after Publish the student sees each deduction's constraint, amount, evidence lines
              // and reason (the TA's note when there is one, otherwise the checker's sentence).
              .map((v) => ({
                constraint: v.constraint_id,
                text: v.text,
                deduction: v.deduction,
                evidence: JSON.parse(v.evidence_json) as { line: number; text: string }[],
                reason: v.review_note ?? v.reason ?? null,
              }))
          : [];
        const totalDeduction = deductions.reduce((sum, d) => sum + d.deduction, 0);
        const mark = isAccepted ? Math.max(0, baseMark - totalDeduction) : 0;
        insertMark.run(
          lab.id,
          c.studentId,
          c.id,
          c.status,
          baseMark,
          totalDeduction,
          mark,
          JSON.stringify(deductions),
          publishedAt,
        );
        marks.push({
          studentId: c.studentId,
          submissionId: c.id,
          judgeStatus: c.status,
          baseMark,
          totalDeduction,
          mark,
        });
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({ labId: lab.id, publishedAt, studentCount: marks.length, marks });
  }

  const router = Router();
  router.put(
    '/labs/:labId/review-queue/:submissionId/:constraintId',
    bearer(db),
    requireStaff('Students cannot review submissions.'),
    express.text({ type: () => true, limit: '16kb' }),
    bodyTooLarge('The request body is larger than 16 KiB.'),
    recordDecision,
  );
  router.post('/labs/:labId/publish', bearer(db), requireStaff('Students cannot publish marks.'), publish);
  return router;
}
