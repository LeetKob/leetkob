// Appeals (brief §4.4; docs/contract/appeals.md). The product owners' FAQ decides what the brief leaves open:
//   FAQ-13 — a student appeals one deduction of their own counted submission, after Publish, within 7 days,
//            with at least one sentence of explanation; the TA accepts (the deduction is removed and the
//            mark updated) or rejects, with a reason either way.
//   FAQ-14 — a student cannot reopen an appeal: one appeal per deduction.
//   FAQ-12 — after Publish the TA may still correct a mark, always with a reason, and the log keeps the
//            old mark. We use this for "reopen": only the TA can reopen a rejected appeal, with a reason,
//            and then decide it again. Every step is a row in appeal_events (who, when, why, marks).
//
//   POST /submissions/{id}/appeals            student who owns the submission
//   GET  /submissions/{id}/appeals            the owner, a TA of the class, the admin
//   GET  /labs/{labId}/appeals                a TA of the class, the admin
//   POST /appeals/{appealId}/decision         a TA of the class, the admin    { decision, reason }
//   POST /appeals/{appealId}/reopen           a TA of the class, the admin    { reason }
import type { DatabaseSync } from 'node:sqlite';
import express, { Router, type Request, type Response } from 'express';
import { bearer, bodyTooLarge, type Caller } from './auth.ts';
import { log } from './obs.ts';
import { sendProblem, type FieldError } from './problem.ts';

export const APPEAL_WINDOW_MS = 7 * 24 * 3600 * 1000; // FAQ-13

const ID = /^[1-9][0-9]{0,15}$/;

interface Deduction {
  constraint: string;
  text: string;
  deduction: number;
}

interface AppealRow {
  id: number;
  lab_id: number;
  submission_id: number;
  student_id: number;
  constraint_id: string;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
  created_at: string;
  decided_by: number | null;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_reason: string | null;
}

function parseJson(req: Request, res: Response): Record<string, unknown> | null {
  let body: unknown;
  try {
    body = JSON.parse(typeof req.body === 'string' ? req.body : '');
  } catch {
    sendProblem(res, 'invalid-json', 'The request body is not valid JSON.');
    return null;
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    sendProblem(res, 'validation', '1 field(s) invalid', [{ pointer: '', detail: 'must be a JSON object' }]);
    return null;
  }
  return body as Record<string, unknown>;
}

// FAQ-13 "at least one sentence": at least 10 characters that are not only spaces.
const isReason = (v: unknown) => typeof v === 'string' && v.trim().length >= 10 && v.length <= 2000;
const REASON_RULE = 'must be a string of 10 to 2000 characters explaining why';

export function appealsRouter(db: DatabaseSync) {
  const q = {
    submission: db.prepare(
      `SELECT s.id, s.lab_id, s.student_id, l.class_id, l.published_at
         FROM submissions s JOIN labs l ON l.id = s.lab_id WHERE s.id = ?`,
    ),
    member: db.prepare('SELECT 1 FROM class_members WHERE class_id = ? AND user_id = ?'),
    mark: db.prepare(
      'SELECT submission_id, mark, total_deduction, base_mark, breakdown_json FROM published_marks WHERE lab_id = ? AND student_id = ?',
    ),
    appeal: db.prepare(
      `SELECT a.*, u.name AS decided_by_name FROM appeals a LEFT JOIN users u ON u.id = a.decided_by WHERE a.id = ?`,
    ),
    bySubmission: db.prepare(
      `SELECT a.*, u.name AS decided_by_name FROM appeals a LEFT JOIN users u ON u.id = a.decided_by
        WHERE a.submission_id = ? ORDER BY a.id`,
    ),
    byLab: db.prepare(
      `SELECT a.*, u.name AS decided_by_name, st.name AS student_name FROM appeals a
         LEFT JOIN users u ON u.id = a.decided_by
         JOIN users st ON st.id = a.student_id
        WHERE a.lab_id = ? ORDER BY a.status = 'pending' DESC, a.id`,
    ),
    events: db.prepare(
      `SELECT e.action, e.at, e.reason, e.mark_before, e.mark_after, u.name AS actor, u.role AS actor_role
         FROM appeal_events e JOIN users u ON u.id = e.actor_id WHERE e.appeal_id = ? ORDER BY e.id`,
    ),
    labClass: db.prepare('SELECT id, class_id FROM labs WHERE id = ?'),
    insertEvent: db.prepare(
      `INSERT INTO appeal_events (appeal_id, action, actor_id, at, reason, mark_before, mark_after)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
  };

  const isStaffOf = (caller: Caller, classId: number) =>
    caller.role === 'admin' || (caller.role === 'ta' && q.member.get(classId, caller.id) !== undefined);

  function shape(a: AppealRow, withEvents: boolean) {
    return {
      id: Number(a.id),
      labId: Number(a.lab_id),
      submissionId: Number(a.submission_id),
      constraint: a.constraint_id,
      reason: a.reason,
      status: a.status,
      createdAt: a.created_at,
      decision:
        a.status === 'pending'
          ? null
          : { by: a.decided_by_name, at: a.decided_at, reason: a.decision_reason },
      ...(withEvents
        ? {
            history: q.events.all(a.id).map((e) => ({
              action: e.action,
              at: e.at,
              by: e.actor,
              byRole: e.actor_role,
              reason: e.reason ?? null,
              markBefore: e.mark_before ?? null,
              markAfter: e.mark_after ?? null,
            })),
          }
        : {}),
    };
  }

  // POST /submissions/{id}/appeals
  function create(req: Request, res: Response) {
    const caller = res.locals.caller as Caller;
    const raw = String(req.params.id);
    const sub = ID.test(raw)
      ? (q.submission.get(Number(raw)) as
          | { id: number; lab_id: number; student_id: number; class_id: number; published_at: string | null }
          | undefined)
      : undefined;
    const owner = sub !== undefined && caller.role === 'student' && Number(sub.student_id) === caller.id;
    // "Not yours" and "does not exist" look the same (as GET /submissions/{id}).
    if (!sub || (!owner && caller.role === 'student')) {
      log('warn', 'appeal refused', { submissionId: sub ? Number(sub.id) : null, problem: 'not-found' });
      return sendProblem(res, 'not-found', `Submission ${raw} does not exist.`);
    }
    if (!owner) {
      if (!isStaffOf(caller, Number(sub.class_id))) {
        return sendProblem(res, 'not-found', `Submission ${raw} does not exist.`);
      }
      return sendProblem(res, 'forbidden', 'Only the student who made the submission can appeal it.');
    }

    const body = parseJson(req, res);
    if (!body) return;
    const errors: FieldError[] = [];
    if (typeof body.constraint !== 'string' || body.constraint.length < 1 || body.constraint.length > 16) {
      errors.push({ pointer: '/constraint', detail: 'must be the id of a constraint (1 to 16 characters)' });
    }
    if (!isReason(body.reason)) errors.push({ pointer: '/reason', detail: REASON_RULE });
    if (errors.length) return sendProblem(res, 'validation', `${errors.length} field(s) invalid`, errors);
    const constraint = body.constraint as string;
    const reason = (body.reason as string).trim();

    if (!sub.published_at) {
      log('info', 'appeal refused', { submissionId: Number(sub.id), problem: 'not-published' });
      return sendProblem(
        res,
        'not-published',
        'Marks for this lab are not published yet. You can appeal a deduction after the TA publishes the marks (FAQ-13).',
      );
    }
    if (Date.now() - Date.parse(sub.published_at) > APPEAL_WINDOW_MS) {
      return sendProblem(
        res,
        'appeal-window-closed',
        `Appeals for this lab closed 7 days after the marks were published (${sub.published_at}).`,
      );
    }
    const mark = q.mark.get(sub.lab_id, caller.id) as
      { submission_id: number; breakdown_json: string } | undefined;
    const deductions = mark ? (JSON.parse(mark.breakdown_json) as Deduction[]) : [];
    if (
      !mark ||
      Number(mark.submission_id) !== Number(sub.id) ||
      !deductions.some((d) => d.constraint === constraint)
    ) {
      return sendProblem(
        res,
        'not-a-deduction',
        `Submission ${sub.id} has no published deduction for constraint ${constraint}. Only a deduction on your counted submission can be appealed (FAQ-13).`,
      );
    }

    const at = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    let id: number;
    try {
      if (
        db
          .prepare('SELECT 1 FROM appeals WHERE submission_id = ? AND constraint_id = ?')
          .get(sub.id, constraint)
      ) {
        db.exec('ROLLBACK');
        return sendProblem(
          res,
          'appeal-exists',
          `You already appealed the deduction for ${constraint}. Each deduction can be appealed once (FAQ-14).`,
        );
      }
      id = Number(
        db
          .prepare(
            `INSERT INTO appeals (lab_id, submission_id, student_id, constraint_id, reason, status, created_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
          )
          .run(sub.lab_id, sub.id, caller.id, constraint, reason, at).lastInsertRowid,
      );
      q.insertEvent.run(id, 'submitted', caller.id, at, reason, null, null);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    log('info', 'appeal submitted', { submissionId: Number(sub.id), appealId: id, constraint });
    res
      .status(201)
      .set('Location', `/appeals/${id}`)
      .json(shape(q.appeal.get(id) as unknown as AppealRow, true));
  }

  // GET /submissions/{id}/appeals
  function listForSubmission(req: Request, res: Response) {
    const caller = res.locals.caller as Caller;
    const raw = String(req.params.id);
    const sub = ID.test(raw)
      ? (q.submission.get(Number(raw)) as { id: number; student_id: number; class_id: number } | undefined)
      : undefined;
    const allowed =
      sub !== undefined &&
      ((caller.role === 'student' && Number(sub.student_id) === caller.id) ||
        isStaffOf(caller, Number(sub.class_id)));
    if (!sub || !allowed) return sendProblem(res, 'not-found', `Submission ${raw} does not exist.`);
    res.json({
      appeals: (q.bySubmission.all(sub.id) as unknown as AppealRow[]).map((a) => shape(a, true)),
    });
  }

  function staffLab(req: Request, res: Response): { id: number; class_id: number } | null {
    const caller = res.locals.caller as Caller;
    const raw = String(req.params.labId);
    const lab = ID.test(raw)
      ? (q.labClass.get(Number(raw)) as { id: number; class_id: number } | undefined)
      : undefined;
    if (!lab || (caller.role !== 'admin' && !q.member.get(lab.class_id, caller.id))) {
      sendProblem(res, 'not-found', `Lab ${raw} does not exist.`);
      return null;
    }
    if (caller.role === 'student') {
      sendProblem(res, 'forbidden', 'Students cannot list the appeals of a lab.');
      return null;
    }
    return lab;
  }

  // GET /labs/{labId}/appeals
  function listForLab(req: Request, res: Response) {
    const lab = staffLab(req, res);
    if (!lab) return;
    const rows = q.byLab.all(lab.id) as unknown as (AppealRow & { student_name: string })[];
    res.json({
      labId: lab.id,
      appeals: rows.map((a) => ({ ...shape(a, true), studentName: a.student_name })),
    });
  }

  /** Loads an appeal for a TA of its class; answers 404/403 otherwise. */
  function staffAppeal(req: Request, res: Response): AppealRow | null {
    const caller = res.locals.caller as Caller;
    const raw = String(req.params.appealId);
    const a = ID.test(raw) ? (q.appeal.get(Number(raw)) as unknown as AppealRow | undefined) : undefined;
    const lab = a ? (q.labClass.get(a.lab_id) as { class_id: number }) : undefined;
    const ownAppeal = a !== undefined && caller.role === 'student' && Number(a.student_id) === caller.id;
    if (!a || !lab || (!ownAppeal && !isStaffOf(caller, Number(lab.class_id)))) {
      sendProblem(res, 'not-found', `Appeal ${raw} does not exist.`);
      return null;
    }
    if (caller.role === 'student') {
      sendProblem(res, 'forbidden', 'Only a TA of the class can decide or reopen an appeal.');
      return null;
    }
    return a;
  }

  // POST /appeals/{appealId}/decision   { "decision": "accept" | "reject", "reason": "…" }
  function decide(req: Request, res: Response) {
    const caller = res.locals.caller as Caller;
    const a = staffAppeal(req, res);
    if (!a) return;
    const body = parseJson(req, res);
    if (!body) return;
    const errors: FieldError[] = [];
    if (body.decision !== 'accept' && body.decision !== 'reject') {
      errors.push({ pointer: '/decision', detail: 'must be "accept" or "reject"' });
    }
    if (!isReason(body.reason)) errors.push({ pointer: '/reason', detail: REASON_RULE });
    if (errors.length) return sendProblem(res, 'validation', `${errors.length} field(s) invalid`, errors);
    const accept = body.decision === 'accept';
    const reason = (body.reason as string).trim();

    const at = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    let before: number;
    let after: number;
    try {
      const fresh = q.appeal.get(a.id) as unknown as AppealRow;
      if (fresh.status !== 'pending') {
        db.exec('ROLLBACK');
        return sendProblem(
          res,
          'appeal-not-pending',
          `Appeal ${a.id} was already ${fresh.status}. A TA can reopen a rejected appeal first (FAQ-12, FAQ-14).`,
        );
      }
      const mark = q.mark.get(a.lab_id, a.student_id) as {
        mark: number;
        base_mark: number;
        breakdown_json: string;
      };
      before = Number(mark.mark);
      after = before;
      if (accept) {
        // FAQ-13: accepted → the deduction is removed and the mark updated.
        const kept = (JSON.parse(mark.breakdown_json) as Deduction[]).filter(
          (d) => d.constraint !== a.constraint_id,
        );
        const total = kept.reduce((s, d) => s + d.deduction, 0);
        after = Math.max(0, Number(mark.base_mark) - total);
        db.prepare(
          'UPDATE published_marks SET breakdown_json = ?, total_deduction = ?, mark = ? WHERE lab_id = ? AND student_id = ?',
        ).run(JSON.stringify(kept), total, after, a.lab_id, a.student_id);
      }
      db.prepare(
        'UPDATE appeals SET status = ?, decided_by = ?, decided_at = ?, decision_reason = ? WHERE id = ?',
      ).run(accept ? 'accepted' : 'rejected', caller.id, at, reason, a.id);
      q.insertEvent.run(a.id, accept ? 'accepted' : 'rejected', caller.id, at, reason, before, after);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    log('info', `appeal ${accept ? 'accepted' : 'rejected'}`, {
      submissionId: Number(a.submission_id),
      appealId: Number(a.id),
      markBefore: before,
      markAfter: after,
    });
    res.json({ ...shape(q.appeal.get(a.id) as unknown as AppealRow, true), mark: after });
  }

  // POST /appeals/{appealId}/reopen   { "reason": "…" }   (TA only; FAQ-12 + FAQ-14)
  function reopen(req: Request, res: Response) {
    const caller = res.locals.caller as Caller;
    const a = staffAppeal(req, res);
    if (!a) return;
    const body = parseJson(req, res);
    if (!body) return;
    if (!isReason(body.reason)) {
      return sendProblem(res, 'validation', '1 field(s) invalid', [
        { pointer: '/reason', detail: REASON_RULE },
      ]);
    }
    const reason = (body.reason as string).trim();
    const at = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      const fresh = q.appeal.get(a.id) as unknown as AppealRow;
      if (fresh.status !== 'rejected') {
        db.exec('ROLLBACK');
        return sendProblem(
          res,
          'appeal-not-rejected',
          `Appeal ${a.id} is ${fresh.status}; only a rejected appeal can be reopened.`,
        );
      }
      db.prepare(
        "UPDATE appeals SET status = 'pending', decided_by = NULL, decided_at = NULL, decision_reason = NULL WHERE id = ?",
      ).run(a.id);
      q.insertEvent.run(a.id, 'reopened', caller.id, at, reason, null, null);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    log('info', 'appeal reopened', { submissionId: Number(a.submission_id), appealId: Number(a.id) });
    res.json(shape(q.appeal.get(a.id) as unknown as AppealRow, true));
  }

  const json = [
    express.text({ type: () => true, limit: '16kb' }),
    bodyTooLarge('The request body is larger than 16 KiB.'),
  ];
  const router = Router();
  router.post('/submissions/:id/appeals', bearer(db), ...json, create);
  router.get('/submissions/:id/appeals', bearer(db), listForSubmission);
  router.get('/labs/:labId/appeals', bearer(db), listForLab);
  router.post('/appeals/:appealId/decision', bearer(db), ...json, decide);
  router.post('/appeals/:appealId/reopen', bearer(db), ...json, reopen);
  return router;
}
