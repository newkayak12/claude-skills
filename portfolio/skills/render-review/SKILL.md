---
name: render-review
effort: medium
description: >-
  Use when a rendered portfolio deck or resume PDF must be reviewed page by page against fixed checks:
  "렌더 검토해줘", "페이지별로 확인", "안전 영역 넘는 데 있어?", "AI 티 남았는지", "review the render".
scenarios:
  - "I rendered the deck — go through every page and list what is wrong before I change anything."
  - "Does any line on the resume PDF cross the margin or end with a single word?"
  - "Check the finished deck and resume for AI traces and write the problems down for the next render."
  - "렌더 끝났어. 쪽마다 안전 영역, 가독성, AI 흔적 보고 검토.md 채워줘"
  - "이력서 PDF 한 장씩 보고 문제를 다음 렌더 지침에 넣어줘"
  - "덱이 skeleton이랑 어긋난 데 없는지 렌더에서 확인해줘"
compatibility:
  required:
    - python 3.9+ and node 18+ (stdlib only)
  recommended:
    - pdftotext and pdftoppm (poppler), or DECK_RENDER_DOCKER=<image> — margins and previews need them
  remote_mcp_note: >-
    poppler가 없으면 안전 영역 목록은 건너뛰고, 미리보기 이미지를 눈으로 보고 검토합니다. 건너뛴 검사는 검토.md에 적습니다.
---

# Render Review — every page, the same checks and five lenses

`manage` step 7 after a render: look at every page against fixed checks, write what is wrong, hold it
for the next render. Portfolio deck and resume alike. **Not for** content judgement (`feedback`) or fixing
(the problems go to `template/next-render.md`; fixed at once only when the user says "고쳐").

## Process

1. **Keep the render.** Deck: `node ${CLAUDE_PLUGIN_ROOT}/skills/manage/scripts/manage.mjs keep-render --version vX.Y.Z`
   (previews from `build/pages/` to `snapshot/render/deck-vX.Y.Z/`, `검토.md` with a row per page).
   Resume: copy the previews `render` already wrote (`build/pages/resume-p-N.png`) to
   `snapshot/render/resume-<YYYY-MM-DD>/pages/` (no pdftoppm needed; a bench host had none), then
   the same `검토.md` table (`| 쪽 | 본 것 | 문제 | next-render |`) beside it.
2. **List what a tool can.** `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/office_render.py margins build/<file>.pdf`
   (each side from `style/레이아웃.md`: `- top/bottom/left/right: <pt>` lines or a table with a
   여백 column, one row per 위·아래·왼쪽·오른쪽; else `--margin <pt>` from `template/analysis.md`'s safe
   area; 28 when neither names one) lists each text line whose box leaves the margin, by page and
   side; page numbers and footnote lines wholly in the bottom band are left out. `office_render.py
   ai-traces build/<file>.<pptx|docx> --report-only` lists AI traces. `office_render.py text
   build/<file>.pdf` writes each page's text to `build/pages/p-NN.txt`. All three run through
   `DECK_RENDER_DOCKER` when poppler is missing; if `CLAUDE_PLUGIN_ROOT` is unset, set it to the
   portfolio plugin's folder first.
3. **Look at each page** — every preview image, not a sample — then its text, against the checks
   below. One row per page in `검토.md`: 본 것 (what is on it, one line), 문제 (check · where · symptom), next-render.
   **Then read it through five lenses at once** — 가독성 · 문체 · 단어 선정 · AI티 · 글 흐름: one opus
   subagent per lens, all five in one message, each given `build/pages/p-NN.txt`, `build/render.txt`
   (the render's measures, deck only) and `docs/확정사실.md` when it exists, and returning
   쪽 · 원문 · 문제 · 바꿀 문장 rows (`references/lenses.md`). Each lens writes its rows to
   `snapshot/render/<version>/lens-<가독성|문체|단어|AI티|흐름>.md` itself (a lens with nothing to say
   writes `없음`); the review is not done until all five files exist — a lens that did not return is run
   again, never skipped (two bench runs kept 3 of 5 and 0 of 5 lenses, only in an agent's context).
   Merge them into `검토.md`, checking every 바꿀 문장 against its page text. The `검토.md` empty-page
   verdict per page is the union of your look and the lenses' `Empty page` rows (a page either one
   marks is empty, whichever file says so); the output's `빈 쪽` line lists that union.
4. **Write the problems** into `template/next-render.md` (created with that table header if it does
   not exist; when an older workspace still has `다음렌더-지침.md`, append a dated section to that file
   instead and say so — renaming is `manage scaffold`'s, which also adds other missing files)
   (쪽 · 칸 · 증상 · 확인 · 적용), one row each. A 단어 선정 finding that one thing goes by several
   names also becomes a proposed row for `style/표기규칙.md`'s `## 용어` table (쓰는 말 | 쓰지 않는 말),
   the author picking the name; once there, deck-builder `check` finds the other forms before render,
   all applied before the next render. A frame the deck cannot move is a template edit, only on the
   user's word (`manage` `references/template-edit.md`).

## Checks

| Check | Fails when |
|---|---|
| Safe area | a line or box crosses the template's margins (`margins` for text, `edge` lines in `build/render.txt` for pictures and shapes), touches another box, or the photo touches text |
| Readability | type below the template's body size; figure text the render measured under 7.5pt (`figure text:` lines); a lone last word on a line; text on a fill with contrast under 4.5:1; more than one idea per line, or a bullet set on 3+ lines (`long` lines in `build/render.txt`) |
| Empty page | looked at, not measured: an empty or dropped picture frame covering about a third of the page or more, or a body page with only one or two lines of body text and no figure or table. Cover, contents and section-divider pages are not body pages; every other page is. Never "known", intended or waiting on a figure: the page fails, and an appendix page with no figure is a finding, never "없음". The finding names another archetype to try, from `template/roles.md` or the catalog (one that holds that page's kind with a text-led or smaller picture frame) |
| Lenses | a 가독성, 문체, 단어 선정, AI티 or 글 흐름 finding with its quote and replacement (`references/lenses.md`); the user's sentences change only on "고쳐" |
| AI traces | none may reach a submitted file: `final-check` takes out a disclaimer in alt text, an AI tool or library in the properties and each visible sentence that says AI wrote it, and lists what it took out word for word — tell the user, so the source (`deck.mdx`, `resume-deck.mdx`) is fixed too. `ai-traces --report-only` only lists |
| Skeleton match | a page's headline, figures or order differ from `portfolio-skeleton.md` / `resume-skeleton.md`; a `[확인 필요]` line reached the page — run `manage.mjs verify-build` for the list |

A check that could not run (no poppler, no renderer) is written in `검토.md` as skipped with its
reason, never as passed.

## Output Template

```
렌더 검토 <deck-vX.Y.Z | resume YYYY-MM-DD> — <n>쪽
안전 영역: <쪽 N 오른쪽 "…" | 없음 | 건너뜀: 이유>
가독성: <쪽 N 글자 크기·외톨이 단어·대비 | 없음>
빈 쪽: <쪽 N (직접 본 것 · 관점 가독성 행의 합집합) | 없음>
AI 흔적: <보고 n건 (항목) | 없음>
관점: 가독성 n · 문체 n · 단어 n · AI티 n · 흐름 n (원문 → 바꿀 문장은 검토.md)
skeleton 일치: <쪽 N 어긋남 | 없음>
next-render에 적은 것: <n>건 · 정하실 것: <없음 | 각 [확인 필요] 행의 쪽과 한 줄>
```

## What Claude Does / What You Do

| Claude | You |
|---|---|
| Keeps the previews, runs the margin and AI-trace lists, looks at every page | Say when the render is done; look at the pages you doubt |
| Fills `검토.md` and `template/next-render.md`, one row per problem | Decide what changes; say "고쳐" when it should be fixed now |
| Names a skipped check and why | Install poppler or the renderer if you want that check |

## Related Skills

- `manage` — step 7 calls this skill; `keep-render` and `template/next-render.md` are its workspace
- `deck-builder`, `resume-builder` — produce the files reviewed here; both end their build with the AI-trace check
- `feedback` — judges the content of the rendered PDF (step 8), after this review
