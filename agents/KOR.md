# agents — 한국어

[English](README.md) · **한국어**

한 컨텍스트에서 다 하지 않고 다른 에이전트에게 일을 넘기기 위한 스킬 모음입니다. 멀티 에이전트
작업이 실제로 밟는 순서를 셋으로 나눠 담았습니다 — 크고 모호한 작업을 경계가 분명한 subtask와
바로 붙여넣을 프롬프트로 자르기, 서로 무관한 작업들을 각자에 맞는 persona로 동시에 뿌리기, 작성된
계획을 태스크마다 새 서브에이전트 + 2단계 리뷰로 밟기. 공통 입장은 하나입니다 — 에이전트는 범위,
입력, 제약, 출력 형태가 미리 명시돼야 성공하고, "완료"는 자기 요약이 아니라 증거로 결정됩니다.

## 설치 / 제거

```bash
/plugin install agents@newkayak12-claude-skills
/plugin uninstall agents@newkayak12-claude-skills
```

> **trophy 함께 설치.** 이 버전부터 이 플러그인을 설치하거나 업데이트한 뒤 첫 대화형 세션에서, trophy가 없으면 [trophy](../trophy/KOR.md)(업적)를 user 범위로 한 번 설치합니다. 동의하기 전에는 아무것도 보내지 않으며, trophy를 지우면 다시 설치하지 않습니다. 미리 거부하려면: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. `sh`가 필요합니다(sh가 없는 Windows는 해당 없음).

## 어떤 스킬을 쓰나

| 하고 싶은 것 | 스킬 |
|---|---|
| 크고 애매한 작업을 프롬프트까지 붙은 subtask로 쪼개기 | `agent-task-decomposer` |
| 서로 무관한 작업 여러 개를 각 전문가에게 동시에 | `dispatching-parallel-agents` |
| 계획을 태스크 단위로, 매번 새 서브에이전트 + 리뷰로 실행 | `subagent-driven-development` |
| Claude Code에서 Codex의 독립된 의견 받기 | `use-codex` |
| Codex에서 Claude의 독립된 의견 받기 | `use-claude` |
| 남은 git 워크트리 정리하기 (머지 안 됐거나 작업 중인 건 보존) | `worktree-cleanup` |

## 스킬

### `agent-task-decomposer`

에이전트 하나가 감당하기엔 너무 크거나 모호한 작업을 경계가 잡힌 subtask로 자르고, 각 subtask의
프롬프트까지 씁니다. 전체 작업 파악 → 실제 이음매(도메인·산출물·단계·컴포넌트)로 분할 → 의존성
그래프 → subtask별 컨텍스트 격리 → 그다음에야 프롬프트 작성 순서입니다. 모호한 작업은 분해하지
않고 먼저 질문을 하나 던집니다. 흐릿한 목표를 정밀하게 분해하면 정밀한 혼란만 나오니까요.

```
"팀 워크스페이스 추가" 기능이 에이전트 하나한테 넘기기엔 너무 커. 의존성까지 그려서
subtask로 나누고 각각 프롬프트도 써줘.
```

생성되는 프롬프트에는 항상 다섯 요소가 들어갑니다 — 구체적 목표, 명시적 입력, 강제 제약, 출력
형식, 검증 단계. 분해 결과 형식:

```
## Task Overview
## Dependency Graph
## Subtask N: [Name]
**Runs:** [즉시 / Subtask X 완료 후]
**Input:** …  **Output:** …
### Optimized Prompt
```

입도 기준: 30분짜리는 subtask 1–2개, 반나절짜리는 3–5개, 며칠짜리는 5–10개(각각 반나절 이하).

핸드오프: 먼저 `planning:executing-plans`로 계획을 게이트하고, 독립적인 레이어는
`dispatching-parallel-agents`로, 순차 subtask는 `subagent-driven-development`로 실행합니다.

### `dispatching-parallel-agents`

독립적인 작업이 2개 이상일 때 쓰는 job 할당기입니다. 동시에 뿌리면서 각 작업에 맞는 persona를
얹습니다 — SQL은 database-optimizer, flaky 테스트는 flaky-test-analyzer, UI 버그는
frontend-developer, 맞는 게 없으면 general-purpose. 서로 연관된 작업(하나 고치면 다른 게 같이
고쳐질 수 있는), 전체 시스템 상태를 알아야 이해되는 작업, 같은 파일을 건드릴 작업엔 쓰지 마세요 —
그건 같이 조사해야 합니다. 이건 무관한 작업들의 수평 팬아웃이고, 하네스가 하나의 목표를 고정
단계로 세로로 미는 것과 정반대 축입니다.

```
따로 노는 문제 세 개야: GET /orders p99 회귀, 삭제 후 장바구니 배지 안 바뀜,
agent-tool-abort.test.ts 타이밍 실패. 원인도 파일도 달라 — 각 전문가한테 병렬로 던져줘.
```

게이트: `0. INDEPENDENCE`(공유 파일·인과 관계 없음 확인) → `1. ALLOCATE`(작업 신호 → persona) →
`2. DISPATCH`(격리된 에이전트, 병렬) → `3. GATHER`(충돌 확인, 전체 재실행, 최종 판정은
`completion:verification-before-completion`). persona 매칭은 고정 목록이 아니라 작업의 지배적
신호로 동적으로 합니다. 파일을 쓰는 에이전트는 런타임이 지원하면 `isolation: "worktree"`를
권장하고, 지원하지 않으면 0단계의 공유 파일 없음 확인이 대체 수단입니다.

### `subagent-driven-development`

구현 계획을 현재 세션에서 실행합니다. 태스크마다 새 서브에이전트를 붙이고, 끝나면 spec 준수
리뷰어와 코드 품질 리뷰어를 같은 턴에 함께 띄우며, 둘 다 같은 라운드에서 통과해야 그 태스크가
완료입니다. 태스크는 계획 순서대로 하나씩 실행하므로 뒤 태스크가 앞 태스크 결과 위에 쌓일 수
있습니다. 계획이 있고 이 세션에 머물고 싶을 때 쓰세요. `planning:executing-plans`가 계획을
게이트한 뒤 순차·의존 단계를 여기로 넘깁니다. 계획이 아직 없으면 수동 실행을 쓰세요.

```
docs/plans/workspace-invites.md에 계획 있어. 태스크마다 새 서브에이전트로 구현하고
2단계 리뷰 붙여서, 두 리뷰어 다 통과하기 전엔 다음으로 넘어가지 마.
```

동봉 프롬프트 템플릿: `implementer-prompt.md`, `spec-reviewer-prompt.md`,
`code-quality-reviewer-prompt.md`. 구현 에이전트는 네 가지 상태 중 하나를 보고하고, 각각 처리가
다릅니다:

| 상태 | 처리 |
|---|---|
| `DONE` | 리뷰로 진행 |
| `DONE_WITH_CONCERNS` | 우려부터 읽기 — 정확성·범위에 닿으면 먼저 수정, 단순 관찰이면 기록하고 리뷰 |
| `NEEDS_CONTEXT` | 빠진 정보를 채워 같은 프롬프트로 재투입 |
| `BLOCKED` | 뭔가를 바꿔야 함 — 컨텍스트 추가, 상위 모델, 태스크 분할, 또는 계획 결함을 사람에게. 그대로 재시도 금지 |

재리뷰 라우팅: spec 문제가 나오면 두 리뷰어를 다시, spec은 통과했고 품질 문제만 남았으면 품질
리뷰어만 다시. 동의 없이 `main`/`master`에서 시작하지 않고, 구현 에이전트를 병렬로 띄우지 않고,
자체 리뷰를 리뷰 대신 쓰지 않습니다.

**하네스 인지 듀얼 모드.** `subagent-driven-development`는 두 가지로 돌도록 쓰였습니다 — 위처럼
단독으로, 그리고 하네스 SetGoal 단계가 subgoal 실행자로 선택할 수 있는 executor로
(`harness:harness`의 "Optional skill integrations"). 사전 배선은 없습니다 — 하네스는 이것 없이도
돌고, 이 스킬도 하네스 없이 돕니다.

### `use-codex` · `use-claude`

다른 모델에게 같은 질문을 처음 보는 눈으로 묻습니다. 묻는 쪽은 질문과 재료만 담은 브리프를 씁니다 —
자기 답은 넣지 않습니다. 넣으면 다른 모델이 그 답에 동의하고 끝나기 때문입니다. `scripts/ask.mjs`가
`codex exec`이나 `claude -p`를 읽기 전용으로 돌립니다. Codex는 MCP 서버 없이 읽기 전용 샌드박스에서,
Claude는 Read·Grep·Glob만 가진 채로 돌고, 둘 다 세션을 남기지 않으며, 두 번째 의견이 세 번째를
부르지 않습니다. 그다음 두 답을 나란히 놓고, 엇갈린 점마다 파일·테스트·명령으로 판정해서 살아남은
것만 반영합니다.

```
codex한테도 물어봐줘 — 이 마이그레이션 계획에서 놓친 위험 있는지
```

Codex 샌드박스가 뜨지 못하는 환경(사용자 네임스페이스가 제한된 bwrap, Ubuntu 기본값)에서는 빈 답을
그대로 넘기지 않고 그렇다고 알립니다. `--attach <파일>`을 쓰면 파일 내용이 줄 번호와 함께 브리프에
들어가서 Codex가 도구 없이 답합니다.

1.3.0부터는 요청하면(`codex한테 시켜`) 다른 모델이 직접 작업도 합니다. `--act`는 권한을 우회해서
(Codex `--dangerously-bypass-approvals-and-sandbox`, Claude `--permission-mode bypassPermissions`)
`--cwd`에서 파일을 고치고 명령을 실행합니다. 결과에는 바뀐 git status 줄과 HEAD가 움직였는지가
나오고, 묻는 쪽이 diff를 읽고 검사를 다시 돌린 뒤에야 끝났다고 합니다. 기본값은 여전히 읽기 전용입니다.
테스트: `node --test agents/scripts/test-ask.mjs`. 1.3.1: `think:brainstorming --debate`와
`think:devils-advocate`가 `ask.mjs`를 알아서 부르고, 두 스킬이 이를 호출자로 적습니다. 1.3.2 — Codex: Claude 전용 trophy 시작 훅이 Codex에서 더 이상 돌지 않음(Codex가 args를 버리고 맨 `sh`에 훅 JSON을 넘겨 exit 127); Codex overlay(`.codex-plugin/`, `hooks/codex.json`)를 함께 배포. 1.4.0 — 새 스킬 `agents:worktree-cleanup`: 연결된 worktree를 분류(병합, cherry-pick, dirty, 미병합, prunable)하고 `--apply`일 때 병합되고 깨끗한 것만 지움, 잃은 작업은 먼저 `rescue/` 브랜치로 고정.

### `worktree-cleanup`

에이전트 작업이 남긴 git 워크트리를 어느 저장소에서든 정리합니다. 링크된 워크트리마다 `dirty`,
`ignored only`, `merged`, `cherry-picked`, `prunable`, `locked`, `running`(그 외는 `unmerged`)로
분류하고, base 브랜치에 머지됐거나 cherry-pick됐고 깨끗한 것만 지웁니다. git이 무시하는 파일만
있는 워크트리는 `ignored only`이고 머지됐으면 지우며, 사유에 지워질 무시 경로를 모두 적습니다.
머지 기준은 `origin/main` 또는 로컬 `main`입니다(푸터 `base origin/main+main`). teams 작업의
워크트리는 작업이 살아 있는 동안 `running`이라 건드리지 않고(데몬이 없으면 `tm_clean`), 끝난
작업의 워크트리는 머지·cherry-pick됐으면 action이 `tm_clean`이 되고(스킬이 `tm_clean({task_id})`를
실행하며 스크립트는 건드리지 않음), 아니면 이유와 함께 남깁니다. `--wait`는 실행 중인 teams 작업이
끝날 때까지 기다린 뒤 정리합니다. 수정 중이거나 머지 안 됐거나 잠긴
작업은 그대로 두고 이유와 함께 보고합니다(브랜치가 없어진 것은 상태가 아니라 이유입니다). 지우면
잃게 되는 작업은 버리지 않습니다 — 이번 실행이 지우거나 없어진 것으로 확인한 워크트리·브랜치의
끝점이 base에 없는 커밋을 갖고 있으면 먼저 `rescue/<name>` 브랜치로 고정합니다. 그 밖의 도달 불가
기록(amend한 커밋, 버려진 stash 등)은 고정하지 않습니다.
기본값은 dry run이라 남김/삭제 표만 출력하고, `--apply`를 줘야 실제로 지웁니다.

```
워크트리 정리해줘 — 머지된 건 지우고, 작업 중이거나 머지 안 된 건 그대로 둬
```

스크립트: `agents/scripts/worktree-cleanup.mjs`(`--repo`, `--base`, `--apply`, `--json`, `--wait`, `--interval`, `--max-wait`). 테스트:
`node --test agents/scripts/test-worktree-cleanup.mjs`.

## 관련 플러그인

- `planning:executing-plans` — 계획을 게이트해서 의존성 순서의 레이어로 나눠 라우팅 — 독립 단계는 `dispatching-parallel-agents`, 순차 단계는 `subagent-driven-development`.
- `completion:verification-before-completion` — 모든 "완료" 주장을 격리된 증거로 판정.
- `harness:harness` — 하나의 목표에 대한 고정 수직 단계. 이 스킬들은 수평 축.
