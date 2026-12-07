# Principles — composition, writing, never

General rules only. A candidate's own decisions (which project is appendix-only, which names may
appear) live in that workspace's `docs/확정사실.md`, not here.

## Composition

| Rule | What it means |
|---|---|
| Section pages | A divider page works only when at least four body pages follow it. Appendix: one appendix toc page, then attachments only |
| Body vs appendix | Body holds projects told as problem → solution. Everything else is a document capture in the appendix. After moving a project to appendix-only, check no other page still carries it |
| Order | Finished projects and the strongest signal first; inside a block the strongest page first. Real chronology may yield |
| Block separation | Different work never shares a block, title or toc line (e.g. a partner project and an operations incident). A page where both truly overlap sits with its own work; the other side points to it by page number |
| Merged pages | Pages merged to hit a count are split back once the reason is gone; body text is not cut to fit |
| Strengths | Cover, profile and core-strength page carry the same sentences in the same order. Cover: sentence + one evidence phrase; core page: sentence + two evidence bullets with page numbers |
| Strength evidence | Pick the evidence first, then fit the sentence. A sentence true of one case only is too narrow; a strength backed only by a side project is weak |
| Archetypes | Use each template archetype and slot for its own purpose; another use needs a written reason and is reverted when the reason goes |
| Block ends with a result | Every body project block closes on its result-and-lessons page (or a result archetype), so the reader never leaves a project without its outcome. A block without one carries a written reason, and the reason is asked |
| One picture, one-picture page | A page with one picture uses an archetype built for one, or the picture fills its panel (`panel_margin:`); never a two-picture archetype with half the page empty. Pictures on one page share one text size: draw them at the same scale |
| Figure text | Text inside a figure shows the body's own structure and flow (never a fact, dropped story or security weakness the body and items lack) and reads at 8pt or more where it is placed; `check` warns below that. Enlarge the picture, cut the figure's words, or redraw it — a figure nobody can read is decoration |

## Chapters

Before the 선정 rows, decide the chapters: which project becomes how many chapters, each ending on
one result (the user's deck split one OMS project into a rate-limit chapter and an incident chapter).

- **The result is the chapter's, not each item's.** An item that is a step toward its chapter's
  result is 본문 even with nothing measured after it: the 30-day baseline the migration's comparison
  rests on, the two defects caught before the switch, the version constraint that chose the
  rate-limit algorithm. Three runs sent all three to 부록 for "no result after", and the user's deck
  has them in the body (2026-11-25). A chapter whose result is a stated outcome without a number
  ("running now, sufficient on current traffic") is still a chapter; the number is a question.
- **A scene that ends where it starts goes to 부록 as a document:** a flaw written down with no
  fix and no result after it (not a textbook Outbox), a metric found blind with nothing measured
  after (a dashboard), a plan changed that no page tells (Kafka → SQS). In the body the reader asks
  "why not done properly?" and the page has no answer (user, 2026-11-24: "이런 판단이 아쉬운거임").
  It never borrows another item's result to become its own chapter.
- **Writing a chapter (step 3):** one cover, one problem-and-solution page per 본문 item that leads
  a turn of the story (at most three), one results page — the user's migration chapter is five pages;
  three runs of one skill wrote 5, 5 and 8. Supporting B items are cited on those pages, never given
  their own. Every 본문 item `선정.md` gives the chapter is cited on one of its pages (a run dropped the
  two pre-switch defects). Where `확정사실.md` and a 선정.md line differ, 확정사실 wins. Third-round
  review findings are not edited: two runs edited after the third round and nothing reviewed it.
- **A 확정사실 ban on wording bans the sentence, not the item** ("재발 방지가 장애를 키웠다" is
  banned; the 4 recurrence fixes still lead the incident chapter).

## Select detail (SKILL.md step 2)

- **Whose eyes first.** With noah tools attached (`noah_persona`, `noah_search`), read the user's
  values and career stances before scoring (persona-values-and-drives, the `career` domain: what
  they want to be hired for, what they refuse to claim) and cite the note in 이유; without noah,
  the `확정사실.md` quotes stand in.
- **The 대표 is the `> 장면:` line** (material step 1b, verified there). The 이유 says first what it
  shows about how the person judges; the user's own table reads "본인 안이 리뷰에서 바뀐 경위",
  "본인 설계 결함 공개", "역전 조건 공개".
- **B and C items are not rows:** they support the page their A item leads, cited there (the user's
  own table: 27 A items → 14 본문, 8 부록).
- **A held-back number never moves an item out of the body by itself:** when the scene stands in
  words, the item stays where its scene puts it (the user kept 05/A5 in the body with its numbers
  out). An item whose scene is still an open question is selected on its latest 정정, not excluded.
- **Surplus.** When a chapter has more passing items than its pages can lead, the surplus goes to
  부록, never 제외 by the writer; which ones lead is one question to the user (`questions --add`),
  since only they know which of their work to show (three runs split 01/A5, A6, A7 among 본문,
  부록 and 제외; the user's reason for A7 — "사내 활동은 안쓰는게 낫고" — is in no workspace file).
- **Four questions in the 이유:** does it help this person (a number that reads badly — 149 routine
  on-call requests — is written `안 씀: 149건` and shown nowhere, not as context or in a figure
  either), what strength does it show, what is measured, what earns qualitative credit (a decision,
  a trade-off, a lesson). An item that only looks impressive and answers none is `제외` (user,
  2026-11-22: "AI가 하는 전형적인 '좋아보이는거 가져오기'"); 부록 items pass the same bar.
- **Body and appendix.** The body is for chapters with a measured result. A project with no result
  yet (in QA, not measured), design documents, scope analyses and systems built without use go to
  부록, where the document itself is the evidence — never dropped for lacking a result. Keep the
  부록 at least as many pages as the workspace's last deck (the user, 2026-11-23, on a build that
  put 27 items in the body and cut the 부록 from 8 attachments to 4: "첨부 양이 줄었네").
- **The table and its records.** One row per grade-A item: 글감 · 쓰임 (`본문` | `부록` | `제외`) · 쪽 ·
  이유 · 대표; the 이유 says first what it shows about how the person judges. A weak scene goes to 부록,
  never 제외 (`selection` flags it, and a project with no measured result in the body). Each item is
  marked `material log --id <id> --note "선정: <쓰임>" --status selected|excluded --later-step manage`.
  An exclusion lives only in 선정.md, not in `확정사실.md`; where 확정사실 lines differ, the later date
  wins, never asked. `selection` reads the table back.
- **`fact_only` figures** that are results are carried into their item before drafting (`material
  update` from the analysis note or skeleton line that gives the base, or the 확정사실 line); three
  runs asked what 98.1% was, its base sat in the user's skeleton notes (2026-11-25).

## Draft detail (SKILL.md step 3)

- **Roles.** Without `template/roles.md`, write it from `history` (the earlier decks' use, by count
  and source), else the catalog and notes in `basis`, and give the reason where it differs from
  `history`; the pages' own counts are the need; only `over` and `unmatched` go to the user once,
  the answer in `확정사실.md`. A heading without `@sK` matched nothing in `sync` and `verify-build`
  (bench29a). Format, as `roles` parses it: a `# ` or `## ` heading `필요` over a table, columns page kind,
  text, list, pic (counts; header row first, ignored) and a heading `대응` over a table, columns page kind,
  the archetypes (every `@sN` in the cell; other text is a reason, ignored). A kind is a row's first cell,
  the same in both tables; `필요` is optional per kind.
- **Chapter by chapter.** The user: "작은 단위로 작성-퇴고 나중에 모아서 진행" (2026-11-24). The
  whole-deck reviewer checks what spans chapters: contents vs titles, one cover archetype, appendix
  size, figure forms by page role. Third-round findings go under `## 남은 검수`; `docs/확인할-것.md`
  holds only facts the user alone knows (a ratio's base, what "2건" names); a grade, title or
  placement the material settles is decided and written, never asked.
- **Cites.** A ledger item is `NN_프로젝트/A1`, never a README or index; a fact only `확정사실.md`
  holds needs no cite. The `[확인 필요]` marker stays in the skeleton only: the deck source carries
  the sentence without the unconfirmed part, or drops the footnote or cell (`final-check` refused
  two on bench29a's slides).
- **Rounds build.** The user's standing word: "결과물도 검증하고, 더 빌드해보자".
- **`no_figure`.** `claims` offers the results, results first. A page of reasons with no number lost every such pair in a blind bench
  (2026-11-21). Take the offered result, not a count of parts; a figure 확정사실 rules out is
  replaced by another measured one, never by a vaguer sentence; an offered figure that is no result
  for this reader goes on the item's 선정.md row as `안 씀: <figure>`, never swapped for a test or
  scale count (a run put "9건" to pass and the reviewer flagged it as scale, 2026-11-25).
- **Covers.** Every project cover uses the same cover archetype and carries period, role and team,
  and a contribution only as `확정사실` states it, never asserted. Its subtitle names the concrete
  problem (`502 응답`, not `일부 요청이 실패`). A one-person side project leaves team and contribution
  out (user: "개인이 뭐해요"), unless a value settled in 확정사실 says otherwise: it wins over this default;
  a bench lost the side project's cover for dropping them (2026-11-22). A cover cites its chapter's
  items, and its tech-stack table names only technologies those items name (bench17 listed AWS ECS
  and Datadog on an uncited cover).

## Resume

A resume cites a subset of the deck's 본문, never an item the deck left out. Per chapter keep the
items that carry its result line and the one decision a reader asks about first; drop the ones
that only lead into another (the user's resume cut from the deck: the not-textbook Outbox, the
dashboard, the two defects before the switch, the PMS and B2B appendices). Add the 부록 items that
are tools others used — a shared library several services run — under the role or skills section,
not as a project (the user's resume cites the scheduler library, which the deck keeps in an
attachment). The user's 2026-11-13 resume: migration (baseline, plan changed, silent check),
incident (owner, 4 fixes), rate-limit, all five side-project items, plus the library.

## Writing

- **Plain words.** A word only a developer knows is said in plain words; if it must stay, a footnote
  explains it. Spell a term out at its first use on each page. Speaker notes are exempt.
- **Write the role.** No label like "공동 대응" — incidents are always handled by several people.
  Others' actions: no subject, order and reason. The candidate's: by role (wrote the report as
  owner, led the review, shipped the recurrence fix).
- **Why first.** A project's first page shows the whole project and opens with the structural
  reason, not the measurement or a rebuttal of someone.
- **No small-scale numbers.** "Thousands per minute" reads as "should have held anyway". Give the
  reason in structure; numbers are for spoken answers.
- **Do not invent purpose or causality.** Use the purpose the candidate stated. Check causality by
  dates: a design decision dated before the measurement cannot be "chosen from the measurement".
- **History without count or date becomes judgement.** Not "it had outages" but the candidate's
  judgement from what they measured and the counterpart's policy.
- **In progress is not done.** Result words ("without downtime") only after the result exists.
- **No market claims** ("a classic interview question").
- **Names.** A partner's real name only with a public source and the candidate's consent; other
  vendors are "상대 시스템". Never internal identifiers (ticket keys, colleagues' names, network ids).
- **No live security weakness of the current employer** ("the DB is open to the outside"); phrase
  it as structure, and an unstarted fix only as a goal.
- **Drop tacked-on counts** (N on-call reports, N runbooks).

## Never

| Mistake | Instead |
|---|---|
| "Let's merge these two pages" with no reason | Give the reason to cut first; no reason, no proposal |
| Carrying an appendix-only project back as `[유지]` from an older version | Check carried wording against `확정사실.md` (Process 4) |
| Putting different work in one block again | Re-check block separation on every structure change |
| A plausible purpose or causality | The candidate's words and dates; otherwise `[확인 필요]` |
| Renumbering pages by hand or in two passes | `snapshot` first, then one `renumber` pass and `verify` |
| Reading a vague answer broadly | Do the shared part, hold the rest, say so |
| Exaggeration | No market claims |
| Bringing back a placement the user already settled, again and again | One case once; a settled placement moves only when the user says |
| Keeping two pages merged after the reason to merge is gone | Undo the merge when its reason disappears |
| Filling a field that reads as empty talk (team of one, 100% share on solo work) | Change the label so the field means something |
| Leaving picture slots empty so the template's picture repeats across pages | A new picture where the content differs |
| Page references at the end of body sentences (`(16쪽)`) | No page numbers inside sentences; they read machine-made |
| Reusing an older version's figure as is | Check the words inside it against the current text; redraw when they differ |
| Taking a summary document's count as the fact | Check it against the raw record; held items are not counted |
| Bold across a whole line or report | Template run formats (`[text]{n}`) in the deck; plain headings in reports |
| Fixing a render problem on the spot | Note it in `template/next-render.md`; fix at once only what the user said to fix |
| Text, caption or photo crossing the safe area or touching another box | Shorten or move the content; the template's margins and gaps hold (portfolio and resume alike) |
| Fitting a page by shrinking type or line spacing | Cut text by the reported overflow (`over_lines`); type and spacing stay the template's |
| A resume re-styled by hand (a copied template with styles added, a post-build script) | Map roles to the user's own template with `samples:`; the engine copies the look |
| A resume that ignores the template (no photo, other fonts, other order) | The template's section order, look and photo; the portfolio's project order |
| Treating a question as an instruction ("질문! 바꾸란건 아님") | Answer with a judgment; change nothing |
| Asking what the analysis folder already holds | Search first; ask only what only the user knows |

Shell: in zsh an argument starting with `=` (`echo ====`) errors — use `---` or `[label]` separators.
