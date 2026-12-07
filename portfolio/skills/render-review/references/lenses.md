# Lenses — the rendered text read five ways at once

Step 3b of `render-review`. One opus subagent per lens, all five sent in **one message** so they run
together. Each gets the same input and only its own lens; none edits the deck, skeleton or any input — each
writes only its own `lens-<name>.md` (SKILL.md step 3b).

## Input every lens gets

- The page text, per page: `build/pages/p-NN.txt`, written by `office_render.py text build/<file>.pdf`
  (pdftotext or PyMuPDF through the same renderer, `DECK_RENDER_DOCKER` included), with the page number.
- The render's own measures for that page: the `layout:` lines, `held …` lines and `figure text:`
  lines in `build/render.txt`, which `deck.py render` writes beside the PDF (figure text pt reached,
  lone words, split numbers, zones). A resume has no such file; say so in the prompt. `figure text:`
  is printed only when a figure fell under 7.5pt: no such line means none did, not that it went unmeasured.
- Workspace file names may be decomposed Hangul (NFD): give each lens the paths as `ls` prints them,
  never retyped (two lenses reported `docs/확정사실.md` missing, bench29a).
- `portfolio-skeleton.md` / `resume-skeleton.md` headlines, so a lens knows what each page claims.
- A page with one or two lines of body text, or a large empty frame, is SKILL.md's fixed `Empty page`
  check: report it as a 가독성 row; it is never exempt as "known". The merge counts such a page empty
  in `검토.md` even when the per-page look said none (clean35: 0 by the look, 8 by this lens).
- The `[확정]` list from `manage` (settled wording): a settled sentence is not a finding.

## The five lenses

| Lens | Reads for | Not its job |
|---|---|---|
| 가독성 | a line holding two ideas; a bullet over two lines on a deck; a number with no unit or baseline in reach; figure text the render measured under 7.5pt; an arrow means order or cause, so a comparison, pros/cons or list of conditions drawn as a chain of arrows is a finding; a page with no line a 6-second reader can take away | wording taste |
| 문체 | one register per document (합니다체 vs 음슴체 vs 명사형 mixed within a block); the same sentence ending three or more times in a row; passive or subject-less claims of the candidate's own work (`portfolio:pattern` agency rules) | word choice |
| 단어 선정 | vague verbs (진행·담당·참여·기여 with no object of what was decided); one thing named two ways across pages; jargon a recruiter cannot place without its gloss; English and Korean terms mixed for one concept | sentence order |
| AI티 | the tells in `write:writer-verification` `references/passes.md` pass 5: parallel triplets, "~를 통해 ~를 달성", evaluative adjectives the evidence does not carry, summary lines that restate the headline, symmetric bullet lengths | facts |
| 글 흐름 | headline → bullets → figure in one line of argument; a bullet that answers a question the page never asked; the problem/solution panels pairing one-to-one; the jump between consecutive pages | grammar |

## What each lens returns

One row per finding, nothing else:

```
| 쪽 | 관점 | 원문 (그대로 인용) | 문제 (한 줄) | 바꿀 문장 |
```

- **원문** is copied from the page text, never paraphrased; a finding without a quote is dropped.
- **바꿀 문장** is the whole replacement sentence, same facts, same length or shorter, no new
  number, name or claim (`feedback`'s "content, not only the place"). A number or name brought
  from another page, or a meaning the original did not state, is `[확인 필요]` (first run,
  2026-11-19: a system name and a client name carried in from other pages; "적용할 수 있는"
  became "범위가 작은").
- The merge step checks every 바꿀 문장 against its page text before it reaches `검토.md`.
- A finding the lens is unsure is a choice is `[확인 필요: 의도]`, never a defect.
- Nothing found → `없음` for that lens, said once.

## Merging

1. Same 원문 from two lenses → one row, 관점 `문체·AI티`, the shorter replacement kept.
2. Rows go into `검토.md` under the page (a `관점` column) and into `template/next-render.md`
   (쪽 · 칸 · 증상 · 확인 · 적용), the replacement in 적용.
3. The user's own sentences are changed in `deck.mdx` / `resume-deck.mdx` only when the user says
   "고쳐"; until then they wait in `next-render.md`.
