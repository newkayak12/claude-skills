---
paths:
  - "*/hooks/**"
---

# Mod — what it is

A mod is a plugin hooks module (`<plugin>/hooks/*.tsx`, named under `modules` in
`<plugin>/hooks/hooks.json`) that runs on Claude Code client events — `session.start`, `tool.call`,
`turn.complete`, `prompt.submit`, timers — whether or not a skill is running. It is the surface
around the model: what a person sees, and what the client adds on top.

## What a mod owns
- Panes, band lines (AbovePrompt), status line, toasts, push notifications.
- Tool-call guards and confirms (e.g. session guard), context injection (`prompt.context`, memo).
- One pane per plugin, opened by `/<name>-status` or its band line; closes on Esc, q and the command again.

## What a mod does not do
- Hold the source of truth: it reads the files a skill writes (`teams/scripts/view.mjs --once`, run
  JSON, `.harness-run/`), never writes them.
- Parse or decide: logic worth testing lives in node and the mod renders what it returns. A field
  the pane needs and no file records is added to the skill's engine, not inferred in the tsx.
- Decide an outcome a skill owns, or be the only enforcement of a rule (see `compat-claude.md`).

## Rules (shared, from `_repo/docs/plans/mod/README.md`)
1. **Never required.** Removing the `modules` line leaves the plugin fully working.
2. **Interactive only.** Timers, panes, bands and toasts start only when
   `(await $.session.surfaces()).length > 0`; headless `claude -p` runs load the plugin too.
3. **Guards fail open.** Every `tool.call` guard has `.catch(($, e, next) => next(e))`.
4. **State in `$.state`,** declared in `types/index.d.ts`; module variables only for caches a reload may lose.
5. **Release with the plugin.** A mod change bumps that plugin and its README/KOR (teams: CHANGELOG/CHANGELOG.KOR).
6. **Plugin files via `$.plugin.root`.** `CLAUDE_PLUGIN_ROOT` is not set in a `$.process.run` child.
7. **UI is Ink.** Anything a person reads is a `ui.render` tree (Pane or AbovePrompt). A command's
   `{ text }` is the headless answer only; interactive, it opens the pane and returns one line at most.
   No ASCII-art views in `{ text }`, no browser page.
8. **Every surface, drawn as richly as each allows.** Every pane, band, card and toast works on
   `terminal`, `desktop`, `mobile` and `vscode` (user, 2026-10-25: "모든 mod로 그리는 UI는 모바일, 데스크탑, 다 대응할 수 있어야 해요").
   Push the UI as far as the host draws it (user, 2026-12-02: "UI적으로 더 빡세게 해도 됩니다. mod.md에 규제를 풀고"):
   `Svg`, `Raster`, `Image`, `Input`, `Select` and `Client` are welcome on any surface that carries them —
   charts, diagrams, live gauges, rich cards. The only limit: a surface that lacks a component gets a
   working rendition (bars, sparklines, colour and boxes from `Box`/`Text`), never an error or a blank. Interactive means any surface, not only a terminal: a command opens the
   pane wherever the session is drawn (the Claude app over Remote Control included).

Test: `cd <plugin> && claude plugin test .`, and one live session where the pane opens and closes.

## A UI change is done when
0. **A person reads it at a glance** (user, 2026-10-17: "사람이 보기 좋게!"). Information present
   is not enough. One item per line, its facts on that line (a note with its scope badge and age, not
   the age on a separate list below). Columns aligned across rows (time · tool · what · rule · source).
   State told by icon and colour first, words second (a deny, a decline and a native stop look different).
   No word said twice, no internal label (`memo close [q]`) where a title belongs, keys in one dim footer.
   The demo render is shown to the user and approved before the card closes.
1. **Seen live.** In tmux, `claude --plugin-dir ./<plugin>`, open it by its command and its band
   line, close it by Esc, q and the command again.
1b. **On every surface.** `claude plugin test` mounts each changed surface on `terminal`, `desktop`,
   `mobile` and `vscode`; at least one live look in the Claude app (Remote Control) or Desktop.
2. **Not broken at any width.** Capture at 190 and at 110 columns: no wrapped tab row, no label
   pushed under another, no cut glyph, long text ends in `…`. Fix before shipping, not after.
3. **Shot for the README.** `python3 _repo/scripts/mod-shot.py <tmux-session> <plugin>/docs/images/<name>.png
   [--rows A:B] [--cols A:B]`, one image per surface that changed (pane tab, band, card, toast).
   Demo data is fictional and generic — never a real project, task, company, or person's work.
4. **Introduced in the README.** README.md and KOR.md show each image with one or two lines on what
   feedback it gives the person and when (e.g. "while a run is going, the band says which node is
   working; when it ends, a card offers the report").
