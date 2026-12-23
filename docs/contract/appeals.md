# Appeals — contract

Implements brief §4.4 with the product owners' decisions
[FAQ-12](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-12),
[FAQ-13](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-13) and
[FAQ-14](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-14). Code: `src/appeals.ts`.
Tests: `test/contract/appeals.test.ts`. Errors are problem details (RFC 9457); clients branch on `type`.

## Rules

- A student appeals **one deduction** of **their own counted submission**, **after Publish**, within
  **7 days** of Publish, with a reason of at least 10 characters (FAQ-13).
- Each deduction can be appealed **once**; a student cannot reopen (FAQ-14).
- A TA of the class (or the admin) **accepts** — the deduction is removed from the published mark and the
  mark is recomputed — or **rejects**; both need a reason (FAQ-13). Who decided, when and why is stored,
  and every step is kept in the appeal's `history` with the mark before and after (FAQ-12).
- **Reopen:** only a TA, only a **rejected** appeal, with a reason. It goes back to `pending` and is decided
  again. This is FAQ-12's "the TA may still correct a mark, with a reason", applied through the appeal so the
  history stays in one place; FAQ-14 rules out reopening by the student only.

## Endpoints

| Method and path | Who | Success |
|---|---|---|
| `POST /submissions/{id}/appeals` `{ "constraint": "C1", "reason": "…" }` | the student who owns the submission | `201` the appeal, `Location: /appeals/{appealId}` |
| `GET /submissions/{id}/appeals` | the owner, a TA of the class, the admin | `200 { appeals: [...] }` |
| `GET /labs/{labId}/appeals` | a TA of the class, the admin | `200 { labId, appeals: [... + studentName] }` |
| `POST /appeals/{appealId}/decision` `{ "decision": "accept" \| "reject", "reason": "…" }` | a TA of the class, the admin | `200` the appeal + `mark` (the published mark after the decision) |
| `POST /appeals/{appealId}/reopen` `{ "reason": "…" }` | a TA of the class, the admin | `200` the appeal (`pending`) |

An appeal: `{ id, labId, submissionId, constraint, reason, status: "pending" | "accepted" | "rejected",
createdAt, decision: null | { by, at, reason }, history: [{ action, at, by, byRole, reason, markBefore,
markAfter }] }`.

## Errors, in the order they are checked

| Status | `type` (after `https://leetkob.example/problems/`) | When |
|---|---|---|
| 401 | `unauthenticated` | no or bad Bearer token |
| 404 | `not-found` | the submission or appeal does not exist, **or is another student's** (same answer: walkthrough step 6) |
| 403 | `forbidden` | a TA tries to appeal; a student tries to decide, reopen or list a lab's appeals |
| 400 | `invalid-json`, `validation` | body is not JSON; `constraint` / `decision` / `reason` broken (`reason` must be 10–2000 characters) |
| 409 | `not-published` | the lab's marks are not published yet (walkthrough step 2) |
| 409 | `appeal-window-closed` | more than 7 days after Publish |
| 422 | `not-a-deduction` | that constraint is not a published deduction of this, the counted, submission |
| 409 | `appeal-exists` | this deduction was already appealed (FAQ-14) |
| 409 | `appeal-not-pending` | deciding an appeal that is already decided |
| 409 | `appeal-not-rejected` | reopening an appeal that is not rejected |
