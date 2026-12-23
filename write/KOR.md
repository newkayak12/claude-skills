# write — 한국어

[English](README.md) · **한국어**

엔지니어가 실제로 써야 하는 것들을 위한 글쓰기 스킬입니다 — 요구사항 분해, PRD와 design doc, ADR과
디자인 리뷰, 구현 계획, 블로그 글, 동료 피드백, 그리고 다른 스킬을 움직이는 SKILL.md. 전부 프롬프트가 아니라 프로세스입니다.
컨텍스트 먼저, 구조 다음, 문장은 마지막. 그중 둘(`plans`, `writing-skills`)은
harness-aware입니다 — 혼자 돌리면 문서를 내고, `harness:harness` 실행이 몰고 있으면 기계가 읽는
스펙을 냅니다.

## 설치 / 제거

```bash
/plugin install write@newkayak12-claude-skills
/plugin uninstall write@newkayak12-claude-skills
```

> **trophy 함께 설치.** 이 버전부터 이 플러그인을 설치하거나 업데이트한 뒤 첫 대화형 세션에서, trophy가 없으면 [trophy](../trophy/KOR.md)(업적)를 user 범위로 한 번 설치합니다. 동의하기 전에는 아무것도 보내지 않으며, trophy를 지우면 다시 설치하지 않습니다. 미리 거부하려면: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. `sh`가 필요합니다(sh가 없는 Windows는 해당 없음).

## 어떤 스킬을 쓰나

| 하고 싶은 것 | 스킬 |
|---|---|
| 기획서·요구사항을 기준, 열린 질문, 행위자가 붙은 항목으로 쪼개기 | `requirements` |
| 남이 읽을 문서 같이 쓰기 — PRD, design doc, RFC, 제안서 | `prd` |
| 결정을 ADR로 남기기, 디자인 리뷰 쓰기 | `adr` |
| 구현 계획 세우기·티켓으로 쪼개기, 기술 블로그 쓰기, 닿는 피드백 쓰기 | `plans` |
| 무엇을 만들지 이미 정한 대화를 다시 묻지 않고 spec으로 정리 | `spec` |
| SKILL.md 쓰거나 고치기 | `writing-skills` |
| 글 검토, 또는 사람이 쓴 것처럼 읽히는 PR 설명·글 초안 | `writer-verification` |
| 내 글 샘플로 배운 *내* 말투로 다시 쓰기 | `like-me` |
| 기술서적을 단계별로 쓰기 — 목차 먼저, 장마다 검수 루프, 마지막에 PDF | `tech-book` |
| 책·문서·공유용 그림을 검사된 SVG + PNG로 (Mermaid 말고) | `diagram` |

knowledge-base, knowledge-graph, RAG corpus, query 스킬은 이제 `knowledge` 플러그인에
있습니다.

## 스킬

### `requirements`

요구사항이나 기획서를 확인 가능한 항목으로 쪼갭니다 — 분석에서 멈추고, 코드도 구현 계획도 티켓도 쓰지 않습니다. 입력을 끝까지 읽고, 등장하는 행위자를 적고, 모든 규칙을 입력 속 위치와 함께 모읍니다(입력이 암시만 하고 적지 않은 규칙은 `inferred`). 빠진 예외 처리(취소, 실패, 중복, 타임아웃, 재고 없음)는 열린 질문이 되고, 각각 가정한 기본값과 정할 사람 후보가 붙습니다. 항목 F1, F2, …는 한 문장 결과와 분석 전체에서 고유하게 번호 매긴 `F<n>-AC-n: Given … When … Then …` 기준을 갖고, 그 위에 `plans`의 갭·모호성 체크가 돌아갑니다. 이미 정해진 대화를 옮겨 적는 일(`spec`)이나 코드 전에 acceptance와 작업을 갖춘 spec(`develop:spec-driven-development`)에는 쓰지 마세요.

```
이 기획서 쪼개줘
```

산출물은 행위자·규칙·열린 질문·항목 네 부분이며, 입력의 언어로 쓰고 호출자가 정한 경로에, 없으면 `docs/requirements/YYYY-MM-DD-<topic>.md`에 저장합니다.

### `prd`

PRD, design doc, RFC, 제안서를 독자를 위해 섹션 하나씩 씁니다. `references/document.md`를 따릅니다. 출력 형식을 정하고, 주 독자가 누구인지와 문서가 답해야 할 질문 하나를 물은 뒤 아래 단계를 진행합니다.

#### 문서

남이 읽을 문서를 3단계로 씁니다. **Context Gathering**(맥락 덤프 + 번호 붙은 5~10개 확인 질문),
**Refinement & Structure**(섹션 하나씩 — 질문 → 5~20개 옵션 발산 → 사용자가 취사선택 → 초안 →
부분 수정), **Reader Testing**(작성 맥락이 전혀 없는 새 Claude가 예상 독자 질문에 답해보며 사각지대
노출). 전 섹션을 미리 쓰지 않고, 주 독자가 누구인지 모르는 채로는 시작하지 않습니다.

```
새 검색 서비스 design doc 같이 쓰자. 독자는 인프라 팀이고,
왜 Elasticsearch 대신 직접 인덱싱하는지 설득해야 해.
```

문서마다 나오는 것: 문서 구조, 섹션별 초안, 명확성·누락에 대한 리뷰 코멘트, 수정 로그. Claude
Code에서는 Reader Testing이 `agents/reader-agent.md` 서브에이전트로 돌고, claude.ai에서는
`references/manual-reader-testing.md`로 대체됩니다.

### `adr`

내려진 결정을 ADR로 남기거나, 결정 전에 디자인 리뷰로 탐색합니다. 신호로 형식을 고릅니다: 결정이 났으면 ADR, 선택지가 열려 있으면 디자인 리뷰. 리뷰가 Approved로 끝나면 ADR로 바뀌고 두 문서는 `Related:`로 서로 링크합니다.

#### 디자인 리뷰

섹션별로 질문을 몰아가며 8섹션 고정 템플릿으로 문서를 조립합니다. 한 번에 전 섹션을 쓰지 않고,
§6에 대안을 최소 2개 요구하고, §7 trade-off를 쓰기 전에 제안 설계에 `devils-advocate`를 돌리고,
§1 Summary는 맨 마지막에 씁니다. 한 줄짜리 수정에는 쓰지 마세요. 결정이 이미 끝났다면 이 형식은
멈추고 ADR 형식으로 넘어갑니다.

```
결제 모듈을 새로 만들려고 해. PG 연동이랑 정산 분리가 쟁점인데
design review 문서 같이 잡아줘.
```

고정 섹션 순서 (optional 섹션은 해당된다고 확인해줄 때만 채웁니다):

```text
Metadata → 1. Summary → 2. Background & Context → 3. Goals & Non-Goals
→ 4. Requirements (Functional / Non-Functional) → 5. Proposed Design
→ 6. Alternatives Considered → 7. Trade-offs → 8. Impact Analysis
→ Optional: Migration/Rollout · Rollback · Observability · Testing Strategy
           · Security & Compliance · Operational Concerns · Open Questions
           · Timeline & Milestones
→ Review Comments
```

저장 위치는 `docs/design-reviews/YYYY-MM-DD-<short-slug>.md`. Status가 Approved가 되면
ADR 형식으로 넘어가 두 문서를 서로 링크합니다.

#### ADR

승인된 Design Review — 또는 맨 컨텍스트 — 를 번호 붙은 ADR로 만듭니다. Decision은 반드시 단정형
(`~를 채택한다`, `~로 한다`)이어야 하고 `~를 고려한다` 같은 헤지는 거부합니다. Consequences는 항상
세 칸을 다 채우며, Negative가 비면 그냥 두지 않고 `bias-auditor`를 부릅니다. Accepted된 ADR은
수정도 삭제도 하지 않습니다 — 새 ADR로 뒤집고 옛 문서에 `Superseded by ADR-XXXX`를 답니다.

```
Postgres 대신 Aurora로 가기로 결정했어. docs/design-reviews/2026-03-11-storage.md
기반으로 ADR 써줘. 기존 ADR-0001을 대체하는 거야.
```

고정 섹션 순서:

```text
# ADR-NNNN: [결정 제목]
Metadata (Status / Date / Deciders / Related)
→ Context → Decision → Rationale
→ Consequences (Positive / Negative / Neutral) → References
```

`docs/adr/NNNN-<slug>.md`에 순차 번호로 저장합니다:

```text
docs/adr/
  0001-use-postgresql-as-primary-store.md
  0002-adopt-kafka-for-inter-service-events.md
  0007-supersede-0001-migrate-to-aurora.md
```

### `plans`

계획에서 시작하는 글쓰기의 단일 진입점입니다. Step 0에서 요청으로 목적을 읽고, 애매할 때만 묻습니다. 기본값은 구현 계획이라 `think:brainstorming`, `planning:executing-plans`, harness에서 넘어오면 질문 없이 진행합니다.

#### 구현 계획 (기본)

구현 계획만 만들고 실행은 절대 하지 않습니다. `planning:executing-plans`가 인계 시점에 하던 갭
체크와 모호성 체크를 여기서, 작성 시점에 합니다 — 계획이 완성되려면 모든 단계에 관측 가능한 pass
bar가 하나씩 찍혀 있어야 합니다. staleness/drift는 일부러 범위 밖입니다. 그건
`planning:executing-plans`가 맡습니다. 작업 하나는 세로 조각 하나입니다. 기능 하나가 끝에서 끝까지 동작하게 만들고,
"백엔드 다 하고 프론트 다 하기" 식으로 나누지 않습니다. 작업마다 무엇에 막혀 있는지(`Blocked by`)도 적으므로
티켓 분해("티켓으로 쪼개줘")도 여기로 옵니다. 저장된 검색 기능으로 비교했을 때, 이 규칙 없이는 백엔드/프론트
섹션으로 나뉘고 선후 관계가 없었고, 규칙을 넣으면 두 번 실행에서 조각 7개, 8개가 나왔고 각각 `Blocked by`와 pass bar를 가졌습니다.

```
결제 웹훅 재시도 로직 구현 계획 써줘. 기존 PaymentEventHandler 건드리는 범위까지 포함해서,
태스크마다 어떤 테스트가 통과해야 끝인지 명시해줘.
```

**Dual-mode.** 같은 프로세스, 두 가지 산출 형태:

| 모드 | 산출물 | 소비처 |
|---|---|---|
| Solo | `docs/plans/YYYY-MM-DD-<feature>.md` 계획 문서, 단계별 pass bar | `completion:verification-before-completion` |
| Harness-engaged | SetGoal goal-spec — `acceptance[]` / `test[]`를 가진 subgoal | harness QualityGate (subgoal → goal 레벨) |

Solo 모드의 태스크 형태:

```markdown
### Task N: [Component]
**Files:** create/modify/test — exact paths.
**Interfaces:** consumes [earlier tasks' signatures] / produces [names later tasks rely on].
**Pass bar:** [이 단계가 끝났음을 증명하는 관측 가능한 검사 하나]

- [ ] 1: failing test (full code) → 2: confirm it fails → 3: minimal implementation
  (full code) → 4: confirm it passes → 5: commit
```

#### 블로그

`references/examples/blog.md`를 얹어 문서 경로로 진행합니다.

3단계입니다. 핵심 스토리 추출(무엇을 만들었나 / 뭐가 의외였나 / 독자가 읽고 뭘 다르게 할까 — 세
답이 다 나오기 전엔 초안 금지), 고정된 아크로 아웃라인, 그다음 초안과 다듬기. 아크는 Hook →
Problem in Depth → Solution → Results → What You'd Do Differently → Conclusion + CTA이고, 해결
과정은 깔끔한 설명서 순서가 아니라 실제로 발견한 순서로 씁니다.

```
Kafka consumer lag를 40초에서 2초로 줄인 과정을 기술 블로그로 쓰고 싶어.
파티션 재설계가 핵심이었고, 처음엔 컨슈머 수만 늘려서 실패했어.
```

분량 가이드:

| 주제 유형 | 목표 |
|---|---|
| 짧은 팁·단일 개념 | 400–700 words |
| 문제/해결 서사 전체 | 1,000–1,800 words |
| 심층 분석·튜토리얼 | 2,000–3,500 words |
| 시리즈 한 편 | 편당 1,000–1,500 words |

#### 피드백 (SBI)

짧은 형식 — `references/examples/sbi.md`, 섹션 루프와 reader testing은 건너뜁니다.

피드백을 Situation → Behavior → Impact로 다시 씁니다. 특정한 한 순간, 카메라 테스트를 통과하는
관찰 가능한 행동, 그리고 "나/우리" 시점에서 말한 실제 결과. 원문에서 관찰과 판단을 분리하고,
해석이나 성격 규정은 다시 쓰도록 표시합니다. 칭찬도 마찬가지입니다 — 뭉뚱그린 칭찬은 상대가 뭘
반복해야 할지 알려주지 못합니다.

```
팀원이 스프린트 리뷰에서 준비 없이 발표해서 고객 미팅이 밀렸어.
비난처럼 안 들리게 피드백 문장 만들어줘.
```

자주 잡는 실패:

| 실수 | 고침 |
|---|---|
| 판단을 행동인 척 ("무책임하게 행동했다") | "마감 전날 아무 공지 없이 작업을 제출하지 않았다" |
| 모호한 상황 ("항상 회의에서") | "지난 화요일 스프린트 플래닝에서" |
| 영향 누락 ("그건 별로였어") | "팀이 다음 스텝을 못 정하고 하루를 낭비했다" |
| 여러 행동 몰아치기 | SBI 하나당 행동 하나 |

### `spec`

무엇을 만들지 이미 정한 논의(스레드, 회의, PM과의 대화)를 다시 인터뷰하지 않고 spec으로 바꿉니다.
대화를 읽고, 저장소(용어집, 대화에 나온 코드와 테스트, 근처 ADR)를 읽은 뒤, 모든 논점을 결정됨·미룸·
열림으로 나눕니다. 열린 논점은 누가 정할지까지 적은 `[확인 필요: …]`로 남기고, 그럴듯한 기본값으로
채우지 않습니다. spec은 문제, 해결, 사용자 스토리(대화가 뒷받침하는 것만), 출처가 붙은 구현 결정,
정해진 테스트 지점의 테스트 결정, 범위 밖, 열린 질문으로 구성되고, 다시 셀 수 있는 합계 줄로 끝납니다.
리더 테스트를 거치며 PRD나 design doc을 처음부터 같이 쓰는 일은 `prd`가 맡습니다.

쿠폰 대화(정률 할인, 상한, 최소 주문 금액, 반올림은 재무팀 확인)로 비교했을 때, 이 스킬 없이 돌리면
도구 호출 0번으로 무난한 spec을 썼지만 용어집도 쿠폰 코드도 열어보지 않았습니다. 스킬을 쓰면 저장소
용어집, 쿠폰 코드, 테스트를 먼저 읽고 용어집 용어로 썼으며, 기존 `applyCoupon` 테스트를 테스트 지점으로 짚었고,
반올림은 임의로 정하지 않고 재무팀 확인 항목으로 남겼습니다.

```
방금 PM이랑 나눈 대화야. 이걸로 spec 정리해줘 — 이미 얘기한 건 다시 묻지 말고.
```

### `writing-skills`

컨벤션에 맞는 `SKILL.md`를 쓰되 자기 결과물을 스스로 채점하지 않습니다 — 트리거 커버리지는
`skill:trigger-validator`, 출시 전 검사는 `skill:quality-assurance`에 넘깁니다. TDD
모양을 문서에 빌려옵니다: 그 스킬이 *없을 때* 에이전트가 잘못 행동하는 시나리오를 만들고, 그게
진짜 갭임을 확인한 뒤, 그 갭을 막는 가장 작은 초안을 씁니다. 확인된 갭이 없으면 초안도 없습니다.

```
harness 실행 로그에서 실패 원인 요약하는 패턴을 skill로 만들어줘.
description이 "Use when"으로 시작하게 하고, 트리거 검증까지 돌려줘.
```

**Dual-mode.** 같은 네 동작, 두 레인:

| 동작 | Solo | Harness-engaged |
|---|---|---|
| 갭 정하기 | 기억이나 수동 프로브로 직접 지목 | SetGoal의 acceptance criteria가 이미 명시 |
| 초안 | 직접 SKILL.md 작성 | Implement 실행자가 subgoal 기준에 맞춰 작성 |
| 트리거 검사 | 직접 `skill:trigger-validator` 호출 | QualityGate가 subgoal 채점 중 호출 |
| 출시 게이트 | 직접 `skill:quality-assurance` 호출 후 반영 | QualityGate가 호출, 실패 리포트는 subgoal을 막음 |

harness 파이프라인이 이 작업을 넘겼다면 harness-engaged, 아니면 solo로 보고 두 게이트를 직접
돌리세요. 출시에는 `.claude-plugin/marketplace.json` 버전 bump, 해당 플러그인 README 갱신,
`_repo/scripts/validate_plugins.py` 재실행이 포함됩니다.

### `writer-verification`

글이 사람이 쓴 것처럼 읽히게 만듭니다 — 모드 둘. **Review**는 이미 있는 글에 다섯 패스를
돌립니다: 맞춤법·문법, 글쓰기 패턴, 표현·스타일, 독자 관점, 그리고 기계가 쓴 티만 찾는
**humanizer** — 짧은 글에 붙은 헤더와 굵은 라벨, 습관적인 세 개 나열, 서두를 다시 말하는 결론,
"This PR introduces…", 줄표 남발, 아무도 안 쓰는 어휘(leverage, robust, seamless, "~에 있어서"),
그리고 *왜 없이 무엇만*. **Draft**는 diff·브랜치·개요를 받아 작성자가 동료에게 말하듯 초안을 쓰고,
그 초안에 다섯 패스를 돌려 🔴🟡가 0이 되거나 세 라운드가 끝날 때까지 고쳐 씁니다 — 사용자에게는
결과와 루프가 뭘 잡았는지 한 줄만 보입니다.

```
이 브랜치 PR 설명 써줘. AI 티 안 나게, 사람이 쓴 것처럼.
```

PR 설명은 1급 입력입니다(`references/pr-description.md`): 왜 → 동작 수준의 무엇 → 어디부터 볼지와
작성자가 확신 없는 부분 → 리스크/롤백. 길이는 diff에 맞춥니다 — 40줄 수정이면 세 문장, 파일
목록은 절대 없음. 왜가 없는 PR 설명은 🔴. 모든 지적은 원문 → 수정안 + 이유를 함께 냅니다. 300자
미만이면 인라인, 300자 이상이면 병렬 서브에이전트로 띄운 뒤 집계 — 위치별 중복 제거, 심각도 충돌은
높은 쪽으로, 수정안 충돌은 출처를 붙여 둘 다 제시.

우선순위는 🔴 반드시 수정(의미 오류, 논리 공백, 왜 없음) · 🟡 권장(패턴, 기계 티) · 🟢 선택(스타일
취향 — 당신 목소리니 당신이 정합니다).

humanizer의 오탐률은 가정이 아니라 측정값입니다. cargo / flask / requests / tokio의 2019–2021년
(LLM 이전) 병합 PR 설명 8개와 우아한테크코스 미션 PR 4개를, 모델이 쓴 컨트롤 4개와 섞어 블라인드로
돌렸습니다: 사람 글은 전부 `(none)`, 컨트롤은 전부 잡혔습니다. 유일하게 흔들린 케이스 — 급하게 쓴
한국어 PR에 "예시 없음"과 "습관적 세 개 나열"(실제로 세 가지였음)이 찍힌 것 — 는
`agents/humanizer.md`의 *기계 티가 아닌 것* 섹션이 됐습니다: 오타·인사·진짜 세 개짜리 목록·PR
템플릿 체크리스트는 티가 아니고, `[why]`는 문장마다가 아니라 글 전체에 한 번만 묻습니다(뭐가
깨졌는지 말하는가? 작성자가 확신 없는 부분이 있는가?). 이유 없음은 🔴, 의심만 없음은 🟡 — 자신
있는 사람도 있으니까요. 사람 PR 두 개는 픽스처로 넣어 이 검사를 반복할 수 있게 했습니다
(`evals/evals.json` #4).

가독성도 같은 방식으로, 리뷰어 쪽에서 잽니다. 병합된 diff 세 개(requests, flask, tokio)에 대해
draft 루프의 설명, 스킬 없는 초안, 사람 원본을 섞어 diff와 함께 블라인드 메인테이너 심사관에게
주고 왜 / 무엇 / 어디부터 볼지 / 작성자가 확신 없는 부분에 답하게 하고, diff가 뒷받침하지 않는
주장을 찍고, 1–5점을 매기게 했습니다. 1차에서 내용은 이겼습니다 — 심사관이 리뷰를 시작할 수 있는
건 스킬 초안뿐이었고, 스킬 없는 초안은 diff가 보증하지 않는 "Closes #"를 달았습니다 — 하지만
모양에서 졌습니다: 140단어짜리 첫 문단, 왜는 43단어 뒤에야 등장. 이게
`references/pr-description.md`의 규칙과 humanizer의 프로즈 월 티가 됐습니다(왜는 첫 30단어 안에,
80단어 넘는 문단 없음, 병렬이고 구체적인 항목이 셋 이상이면 납작한 목록). 2차: 스킬 5·5 / 5·5,
스킬 없음 4·4 / 4·4, 사람 3·2 / 2·2, 왜는 15–20단어 안. 이 회차에서 루프의 진짜 실패 모드도
하나 드러났습니다: `[why]`가 뭐가 깨졌는지 말하라고 압박하니 드래프터가 버그를 지어냈습니다(옛
코드가 `**options`로 이미 넘기던 파라미터를 "silently dropped"라고). 그래서 `[why]`에 답한
재작성은 다음 라운드 전에 diff와 다시 대조하고 — "전엔 X, 이제 Y"마다 X를 보여주는 `-` 줄이
있어야 함 — `[why]` 수정안은 자료가 주는 이유를 인용하거나 "작성자에게 물어보라"고 하지, 패스가
지어낸 원인은 절대 쓰지 않습니다.

### `like-me`

`writer-verification`은 글을 *사람이* 쓴 것처럼 만들고, 이 스킬은 *내가* 쓴 것처럼 만듭니다. 같은
장르(슬랙, 메일, 블로그, PR, 자기소개서)로 직접 쓴 글 2~5개를 주면 수치로 된 문체 프로필을
만듭니다 — 문장 길이와 편차, 종결어미 분포, 존댓말 수준, 첫 문장·끝 문장 습관, 자주 쓰는 말,
문장부호, 서식, 헤지, 영어 그대로 쓰는 용어. 재작성 전에 프로필을 먼저 보여주고, 사용자가 고친
프로필 기준으로 내용은 그대로 둔 채 다시 씁니다. 검출과 작성은 나뉩니다 — `writer-verification`을
먼저 돌려 지적 목록만 가져오고(범용 수정안은 버림), 이 스킬이 🔴🟡를 내 말로 고친 뒤 나머지를
프로필에 맞추고 행마다 허용 오차로 재확인합니다. 내 샘플에 원래 있는 습관은 티가 아니라 말투로
봅니다. 샘플 하나나 AI가 도운 글로는 프로필을 만들지 않고, 오타를 문체로 옮기지 않습니다.

```
내가 평소 슬랙에 쓴 메시지 3개 줄게. 이 공지 내 말투로 바꿔줘.
```

### `tech-book`

기술서적을 `tmp/books/<slug>/` 아래 파일로 한 단계씩 씁니다: 기획, 목차, 개념, 장별 초고, 검수, 퇴고, 교열, PDF.
`toc.md`를 승인하기 전에는 목차 다음 단계를 쓰지 않습니다. 단계마다 이 레포의 스킬로 넘깁니다 — 기획과 목차 질문은
`think:grill`, 장마다 주제에 맞는 `develop:*` 스킬(Postgres 책이면 `database-optimizer`, `sql-pro` 등), 비유 검증은
`cognition:epistemic-reasoner`, 검수는 `writer-verification`과 맥락 없는 독자 — 장을 쓴 에이전트는 그 장을 검수하지
않습니다. 독자가 이미 아는 것에 빗댄 비유("MySQL에서는…")는 어디서 깨지는지 꼭 적고, 출처 없는 버전·기본값은
`[확인 필요]`로 표시하고, 목차는 보여 드리기 전에 표시가 빠진 곳을 한 번 훑습니다. 사실 확인은 공식 문서를 먼저 보고
주제 스킬은 그다음입니다 — 둘이 다르면 공식 문서를 따릅니다. 공식 문서에 접속이 안 되면 web.archive.org 사본을 캡처
날짜와 함께 인용하거나 `[확인 필요]`로 남깁니다. 지적은 정의된 🔴🟡🟢 등급과 한 가지 줄 형식으로 쓰고 결함 하나를 한 번만 셉니다. 장마다 교육 요소
여섯 가지를 한 번씩 넣습니다 — 실행 전 예측, 실제로 재현한 실패, 답 없는 진단 과제, 함정 있는 전이 과제, 직접 만들어 보는
경계 사례, 두 방법의 결과 비교(코드가 없는 주제는 비코드 형태). 분량은 `length:` 예산(기본 2.5만~3.5만 자) 안이고, 요소가
빠지면 🔴, 군더더기·답이 드러난 과제·독자가 막히는 곳은 🟡입니다. 2라운드부터
검수자는 바뀐 부분만 읽고, 퇴고자는 먼저 고쳐 쓰되 한 라운드에 장을 15% 넘게 늘리지 않으며 새 주장에 표시를 붙입니다.
사실 확인은 독자에게 시킨 방식 그대로 모든 실습을 실행하고 `references/lab-recipe.md`를 따릅니다(고유한 프로젝트 이름,
호스트 포트 없음, 이름으로 정리, `prune` 금지). 장마다 `rebuild-end-state.sh`와 체크섬을 남기고, 다음 장 검수는 그것을
sha256으로 고정합니다. 검수↔퇴고 루프는 🔴🟡 = 0이거나 3라운드에서 멈춥니다. 상한에서는 마무리 한 번으로 출처 있는
한 줄 수정을 적용하고 틀린 것으로 확인된 문장을 지우며, 다른 에이전트가 이를 다시 확인합니다. 그래도 남은 것은 책이
아니라 `status-NN.md`로 갑니다. 마지막 손질은 그 장을 쓰지도 고치지도 않은 에이전트가 확인하고, 책 전체 점검에서
모든 장의 끝 상태를 차례로 다시 만듭니다. 상태 보고의 수치는 보고할 때 파일에서 다시 셉니다. 마지막은 `book.pdf`이고, 본문은
나눔고딕, 코드는 나눔고딕코딩으로 조판합니다. 두 폰트는 SIL OFL 1.1로 스킬 안에 들어 있고, Chrome 계열 브라우저로
인쇄합니다(`CHROME=<경로>`로 지정 가능). 그림은 `write:diagram`으로 그린 `final/`의 이미지 파일이고 캡션과 같은 쪽에 놓입니다. 빠진 장이나
그림이 있거나, 이미지가 한 줄에 단독으로 있지 않으면 PDF는 만들되 종료 코드 3으로 끝납니다 — 미완성이지 완료가 아닙니다. `like-me`는 글 샘플을 줄 때만 씁니다.

책은 독자의 시작 수행 능력, 관찰 가능한 최종 수행 능력 하나, 책 전체를 잇는 질문, 종합 과제를 먼저 정하고 설계합니다.
각 장은 진입·종료 능력, 바로잡을 오개념, 누적 예제에서의 변화, 학습 증거를 선언합니다. 본문은 실제 문제, 기존 모델의
실패, 인과적인 작동 모델, 따라 하는 예제, 적용 경계, 실패 진단, 검증 방법과 답안이 있는 독립 전이 실습 순서로 가르칩니다.
독자 테스트는 회상·설명·적용·진단·설계 중 그 장이 주장하는 가장 높은 수준을 확인하고, 마지막 책 전체 검수는 난이도
급등, 선수 지식 위반, 누적 예제의 단절, 책만으로 종합 과제를 해결할 수 있는지를 확인합니다.

```
비전공자용으로 Postgres 개념부터 심화까지 책 써줘. 나는 MySQL을 쓰니까 MySQL에 빗대서.
```

### `diagram`

Mermaid나 ASCII 그림 대신 검사를 통과한 그림을 그립니다. 에이전트는 먼저 그림인지 표인지 정하고
(요점이 공간적이거나, 계층이거나, 둘 이상의 주체에 걸친 시간 흐름이거나, 측정값 비교일 때만 그림),
타입이 있는 JSON IR을 쓰며 모든 칸·행·열의 위치를 직접 정합니다. 스크립트는 거절만 하고 아무것도
옮기지 않습니다. 유형: `architecture`, `dataflow`, `workflow`, `lifecycle`, `sequence`
(`references/diagram-ir.md`, [archify](https://github.com/tt-a1i/archify)의 방식을 의존성 없이 흡수한
것으로 `architecture-designer`에서 분리)와 `layout`(페이지 배치, 행 + undo 레코드, 버전 체인. 축척이
아니면 `축척 아님` 표시), `tree`(B-tree, 클러스터드 + 보조 인덱스, 실행 계획. 두 키 표기 방식 모두에서
키 순서 검사), `timeline`(세션, 잠금 대기, 데드락), `er`(까마귀발 표기, 끝마다 선택성
`1` · `0..1` · `0..*` · `1..*`, 유일 속성 옆 `UK`), `chart`(0부터 시작하는 막대, 선, 중앙값을 렌더러가
그리는 점) (`references/figures.md`).

`node scripts/diagram.mjs check fig.json`은 내장 폰트로 모든 라벨을 재고, 넘침, 겹침, 상자나 라벨을
지나는 선, 잘림, `…`로 잘릴 라벨, 146 mm 책 폭에서 7.5 pt 미만인 글자, 폰트에 없는 문자, 그리고
유형마다 오해를 부르는 경우(합이 맞지 않는 크기, 순서가 틀린 키, 어떤 잠금으로도 설명되지 않는 대기,
0에서 시작하지 않는 막대 축)를 거절합니다. 거절마다 고칠 방법으로 알려줍니다. 이어서
`figure fig.json fig`가 `fig.svg`(스크립트·외부 참조 없는 자기완결 파일, NanumGothic 부분집합을
`@font-face`로 내장해 수십 KB)와 헤드리스 Chrome 계열 브라우저로 2배 크기 `fig.png`를 씁니다
(브라우저가 없으면 SVG만 쓰고 exit 3, `CHROME=` 지정). 에이전트는 PNG를 직접 보고 나서야 끝났다고
하며, 최대 3라운드입니다. 선택 항목 `legend` 객체로 edge 스타일 키 이름을 바꾸고(`{"sync": "요청"}`),
edge 라벨은 자기 선과 겹치지 않는 자리를 고릅니다. grid 유형과 sequence는 `render fig.json fig.html`로
예전처럼 인터랙티브 HTML(마우스 올림 강조, 라이트/다크)도 씁니다.

색은 문서를 먼저 따릅니다. IR의 `theme` 필드나 `figure`·`render`의 `--theme <파일>`로 테마(글자색, 바탕,
흐린 색, 강조색, 색 몇 개, 라이트와 선택으로 다크)를 줍니다. 파일은 테마 JSON이거나 문서의 CSS
(`:root{--...}`, 다크는 `prefers-color-scheme`)입니다. 레인, 잠금과 원인, 대기, 해제, 버전 단계, 포인터,
주장, 흐린 맥락 같은 의미 역할이 모두 테마에 매핑되고, 대비 4.5:1을 못 맞추는 테마는 어느 짝인지 밝히며
거부합니다. 테마가 없으면 기본 색 그대로입니다.
테마를 주면 어떤 역할도 기본 색을 쓰지 않습니다. 레인은 강조색보다 테마의 `hues`를 먼저 써서 레인과
주장 상자가 같은 색이 되지 않고, 색이 모자라면 stderr로 알리되 종료 코드는 그대로입니다(write 1.17.0). 1.17.1 — Codex: Claude 전용 trophy 시작 훅이 Codex에서 더 이상 돌지 않음(Codex가 args를 버리고 맨 `sh`에 훅 JSON을 넘겨 exit 127); Codex overlay(`.codex-plugin/`, `hooks/codex.json`)를 함께 배포. 1.18.0 — writer-verification이 한국어 짝을 가진 패턴 일곱 개, 패턴별 강도, 사실 보존 검사를 추가하고, adr은 기존 ADR 위치와 번호 체계를 감지합니다. diagram은 그림인지 표인지 먼저 정하고, 그림 자리에 들어갈 비교용 `layout` 대안, `lang: ko`, `check --fit WxH`를 갖췄습니다. tech-book은 `~~~` 펜스, N.M 목차, 장 범위 id를 렌더링하고, 설정마다 브리프 버전의 문서로 기본값을 확인하며, 상한에서 마무리 패스를 한 번 돕니다. 1.18.1 — tech-book: v4 실집필 마찰 수정 — 4단계 독자용 원고는 제목 줄에서 자르고 지적 id를 라운드 간 유지, 5단계 잘라내기와 15% 증가는 파일 단위 글자 수로, 6a 편집자·재확인자 역할과 status-NN.md 작성자 지정, house-style 계측 규칙, 실습 디렉터리를 책 옆에 허용; diagram: 주석 `layout`/`timeline`이 `--fit`에서 다시 배치되어 9.4pt로 인쇄. 1.19.0 — tech-book: 1장이 기반 구조를 다루고 앵커 코드 하나를 장 전체 실행 예제로 씀; 결과는 판단에 필요한 열만; 출간 실용서 두 권의 공통 특성을 센 `references/practical-book-style.md`를 초고·교정에서 참조; 절 끝 실무 규칙 허용·되풀이 요약 금지; 핵심 주장은 EXPLAIN 외 측정값으로 받침; epistemic 검사가 순환·크기만의 논증을 봄; 뒤 장 참조 장당 4회 이하; 6a가 비문과 반복 문형을 확인; 예측 문제와 연습 번호 분리; 풀이는 관찰값으로 단정.

스킬에 NanumGothic Regular + Bold(SIL OFL 1.1, 라이선스는 tech-book의 `assets/fonts/`, 공유)가 들어 있어 플러그인이 약
4 MB 커집니다. 브라우저가 아닌 SVG 렌더러(librsvg, Inkscape, QuickLook)는 `@font-face`를 무시할 수
있으니 그런 곳에는 PNG를 쓰세요.

```
9장에 넣을 InnoDB 16KB 페이지 구조를 그림으로 그려줘. 두 세션이 한 행 잠금을 기다리는 건
타임라인으로. 머메이드 말고.
```

teams도 이를 씁니다. `teams/mcp/diagram.mjs`는 바이트 단위로 같은 사본이며(달라지면 테스트 실패),
shape가 패키지 맵을 이 IR로 돌려주면 매니저가 문서 옆에 렌더링하고, critique와 integrate가 그
이음새를 읽습니다.

## MCP

이 플러그인의 스킬은 모두 MCP 도구를 optional 또는 recommended로 둡니다. 필수는 없습니다:

| 스킬 | 도구 | 용도 |
|---|---|---|
| `requirements` | think-tool | 입력이 빠뜨린 규칙이나 예외 판단 |
| `prd` | think-tool | 어느 섹션에 미지수가 가장 많은지 판단 |
| `adr` | think-tool | 선택지와 결과 저울질 |
| `plans` | sequential-thinking, think-tool | 의존성 사슬 추적, 단계가 정말 모호하지 않은지 판정 |
| `writing-skills` | think-tool | RED 단계 압박 시나리오 설계 |
| `writer-verification` | think-tool, sequential-thinking, mcp-reasoner | 패스 구조화, 상충하는 지적 조정, Summary 선두 고르기 |
| `like-me` | think-tool | 샘플에서 반복 습관과 일회성 노이즈 구분 |
| `tech-book` | think-tool, sequential-thinking | 목차의 선행 순서와 비유 고르기, 개념을 장으로 묶기 |

Claude 설정 → MCP Servers에서 remote SSE 엔드포인트를 추가하세요.

## 이름 변경

- `write:like-me` — `write:write-like-me`에서 이름이 바뀜; 기존 이름은 더 이상 동작하지 않습니다.
