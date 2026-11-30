---
name: patch
description: >-
  Use when preparing a patch release of the teams plugin source: bumps x.y.Z in plugin.json
  and marketplace.json, prepends the same entry to CHANGELOG.md Status and CHANGELOG.KOR.md
  상태. Not for project installs.
scenarios:
  - "teams 패치 버전 올려줘"
  - "0.10.x 릴리스 준비"
  - "Bump the teams patch version"
  - "Prepare a teams patch release"
compatibility:
  optional: []
related:
  - install
  - remove
---

# patch — prepare a synchronized teams patch release

Increment the patch component of the teams plugin version and keep `plugin.json`, the
marketplace entry, CHANGELOG.md's `## Status`, and CHANGELOG.KOR.md's `## 상태` synchronized
(README.md/KOR.md for a plugin with no CHANGELOG files). This skill is for
a source checkout of this marketplace, not for refreshing files installed into a project (use
`install` with `"refresh": true` for that).

## Process

1. Inspect the teams diff and derive one concise release-summary line in English and one
   in Korean. If the intended release is breaking or feature-sized, stop and use the
   appropriate major/minor version instead; this skill only increments `x.y.Z`.
2. Run a dry-run first:
   ```sh
   node "<plugin>/skills/patch/patch.mjs" '{
     "plugin": "teams",
     "repoRoot": "<abs claude-skills checkout>",
     "summary": "<concise EN status entry>",
     "summary_ko": "<concise KR status entry>",
     "dryRun": true
   }'
   ```
3. Confirm the reported previous and next versions, then run the same command with
   `"dryRun": false`. The script refuses to write if `teams/.claude-plugin/plugin.json`'s
   name doesn't match `"plugin"`, plugin and marketplace versions differ, either `## Status`
   (CHANGELOG.md) or `## 상태` (CHANGELOG.KOR.md) heading is missing, or either summary is empty, multiline, or
   already present in its file.
4. Run `python3 _repo/scripts/validate_plugins.py`, inspect `git diff`, and report the new version and
   both status entries. Do not claim the release is published; this only prepares source
   metadata.

`patch.mjs` updates:

- `teams/.claude-plugin/plugin.json`
- the `teams` entry in `.claude-plugin/marketplace.json`
- `teams/.codex-plugin/plugin.json` when present: its version moves with the others (it must equal the old version, else the script refuses)
- the first entry under `teams/CHANGELOG.md` → `## Status`
- the first entry under `teams/CHANGELOG.KOR.md` → `## 상태`

## Output Template

```
teams x.y.Z -> x.y.Z+1 (dry run, then written)
status entries: EN "<summary>" / KR "<summary_ko>"
files: plugin.json, marketplace.json, .codex-plugin/plugin.json, CHANGELOG.md, CHANGELOG.KOR.md
validate_plugins.py: <result>; not published, source metadata only
```

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Derives one EN and one KR release-summary line from the teams diff | Decide if the release is breaking or feature-sized (then use major/minor instead) |
| Runs the dry-run first, then the real run | Confirm the reported previous and next versions |
| Runs the validator, inspects `git diff`, reports version and both status entries | |

## Related Skills

- `install` — install or refresh project-owned teams copies
- `remove` — uninstall project-local teams governance
- `_repo/scripts/patch-harness.mjs` — the harness release counterpart (maintainer script, not a skill)
