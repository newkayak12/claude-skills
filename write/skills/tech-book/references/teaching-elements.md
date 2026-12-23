# Teaching elements — required per chapter

Every non-trivial chapter carries all six on its 1–2 core concepts (chapter 1's experiments on its foundation structure share one dataset and, for a code anchor, its code, and their variations supply them, E4 apart: at least one printed result, or a shown case outcome for a non-code subject, E1 and E2 always), each once by default (E1: 2–3 per chapter; a second instance of another only when a learning goal needs
it, said in `status-NN.md`), all on the chapter's one running example except the transfer task. A chapter where one cannot apply (a purely conceptual chapter with no
runnable failure, say) has its drafter report `해당 없음: <element> — <reason>` for the runner to record in `status-NN.md`; the reader check judges
the reason there. Each element is checked by the reader check (house-style "Review file"): missing → 🔴; present but its
answer is readable from the task text (the task's own sentences plus text before the task in reading order), or E1 present but not 2–3 times → 🟡.

| # | element | what makes it count | does not count |
|---|---|---|---|
| E1 | prediction before run | only where readers go wrong (a misconception or boundary case in `concepts/NN.md`), the reader predicts a result (rows, value, error) before the block that shows it, the prompt labelled in bold `예측 N-K` with its own counter (apart from `직접 해보기 N-K` and `코드 N-M`); narrative leads into other runs | "다음을 실행해 봅시다" with the result directly below |
| E2 | reproduced failure | the wrong version is run and its real error or wrong output is printed, then explained by mechanism | describing an error in prose without running it |
| E3 | diagnosis without answer | a broken artifact plus its observed output; the reader finds the cause from evidence; the answer is only in the answer key | a checklist of "things to check" |
| E4 | transfer with traps | different surface (other entity, period, policy) and ≥ 2 traps a copied solution would fall into, each named in the answer key | same task with renamed tables; a task sentence that names the method to use |
| E5 | edge case made and observed | the reader creates the boundary state (tie, NULL, empty, limit) and observes the rule's behaviour on it, then restores state | an edge case only mentioned |
| E6 | equivalence check | the same result built two structurally different ways, compared mechanically (`diff`, counts, totals) | the same solution with names changed |

## Subjects without runnable code

The six are about reasoning, not execution. Where the chapter's subject is not code (requirements, process,
architecture judgment), each takes its non-code form; never turn the chapter into a coding chapter to satisfy them.

| # | non-code form |
|---|---|
| E1 | the reader commits to a judgment (which option, what will happen) before the case outcome is shown |
| E2 | a plausible approach played out on a concrete case until its consequence is visible (rework, conflict, outage) |
| E3 | a flawed artifact (a ticket, spec, ADR, review thread, incident log) with its observed consequence; find the causes |
| E4 | the same judgment in a different domain, with ≥ 2 traps a copied answer falls into |
| E5 | the boundary case of the rule (when the principle stops paying off), stated with its consequence |
| E6 | two framings of the same decision checked against the same explicit criteria and shown to agree or not |

Code the book does run uses the brief's stack; when it cannot run here, drafts mark the block `[확인 필요: 실행]`; in final/ its
one-line caption ends `— 이 환경에서 실행하지 않음` and the item goes to `status-NN.md` — do not switch language.

## Shape, not content

These exemplars come from a MySQL chapter on aggregation. Copy the shape; never the subject, names, or numbers.

**E3 — diagnosis without answer**

```
### 직접 해보기 N-K: <symptom in the reader's words>   ← K counts exercises only, apart from 예측 N-K and 코드 N-M
<colleague's goal in one sentence>
코드 N-M 진단할 <artifact>          ← runnable, broken in 2 independent ways
코드 N-(M+1) 코드 N-M의 관찰 결과        ← real output
찾을 것:
1. 기준 결과(코드 N-(M-k))와 다른 곳을 모두 찾고, 진단 순서 몇 번으로 설명되는지
2. <the one surprising value>의 원인
3. 구조를 유지한 채 고친 <artifact>와 관찰 결과
```

Answer key: each difference → its cause → the minimal fix, plus the near-miss fix that fixes one symptom but not the
other (e.g. `COUNT(o.order_id)` fixes the empty customer but not the item-vs-order count).

**E4 — transfer with traps**

```
## 직접 해보기
(chapter end: <same skill, different surface>)
코드 N-(M+k) 과제용 추가 데이터          ← plants the traps:
  - a row excluded by status (cancelled)
  - a row exactly on the half-open boundary
  - a tie that only the requested policy ranks correctly
산출물: 분해표 → 손 계산 정답표 → 중간 검산 → 최종 → 다른 구조의 두 번째 구현(diff 0)
성공 기준: 손 계산표와 출력이 행마다 같음
```

Answer key names each trap row and what it does to a copied solution.

## Length

A chapter's budget is set in toc.md (`length:`, sized to its core concepts, at most 35,000 characters); the elements fit
inside it. Adding a missing element is exempt from the round growth cap (SKILL
stage 5), not from the budget. Padding is 🟡: a production trace anywhere in the manuscript, 부록 and 참고 자료 included (pipeline script paths, lab names, observation
dates, checksums, element ids and `해당 없음` marks, round marks, source-file paths, element-location tables, reviewer notes; they belong in `status-NN.md` / `sources-NN.md`), a block repeated whole instead of referenced, material from outside the chapter's
`requires:`..`exit:` scope, another chapter's concept explained at length instead of referenced (one sentence, later-chapter references within the limit: house-style "Chapter skeleton"), preview sentences in a row.

## Readability

Depth must not cost the non-major: one running example per chapter, a new term or construct explained before the
code that uses it, at most one new idea per section, and no construct used in an exercise that the chapter or
`requires:` did not teach (🔴 at review). The reader check reports where a blind reader stalled; a stall is 🟡.
