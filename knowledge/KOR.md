# knowledge — 한국어

[English](README.md) · **한국어**

코드베이스, 문서 묶음, 뒤섞인 노트를 **실제로 질문에 답할 수 있는** 지식 시스템으로 만드는
스킬 모음입니다. 깔끔해 보이기만 한 볼트가 아니라요. 이 플러그인의 모든 빌더는
**응답 가능성(answerability)** 을 완료 조건으로 겁니다 — 볼트는 자기 컴피턴시 질문에
인용 근거로 답할 수 있어야 완성이고, 검색 품질은 감이 아니라 숫자로 잽니다.

로컬 MCP 서버(`knowledge-local`)가 볼트를 일회용 SQLite로 색인해 하이브리드 전문 검색과
그래프 탐색을 제공하고, 편집 후 훅이 지식 워크스페이스 안의 Markdown 변경을 감지해 후속
작업을 큐에 넣습니다.

## 설치 / 제거

```bash
/plugin install knowledge@newkayak12-claude-skills
/plugin uninstall knowledge@newkayak12-claude-skills
```

> **trophy 함께 설치.** 이 버전부터 이 플러그인을 설치하거나 업데이트한 뒤 첫 대화형 세션에서, trophy가 없으면 [trophy](../trophy/KOR.md)(업적)를 user 범위로 한 번 설치합니다. 동의하기 전에는 아무것도 보내지 않으며, trophy를 지우면 다시 설치하지 않습니다. 미리 거부하려면: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. `sh`가 필요합니다(sh가 없는 Windows는 해당 없음).

설치하면 현재 프로젝트 디렉터리를 루트로 `knowledge-local` MCP 서버가 등록되고 훅이
활성화됩니다. 스킬을 부르거나 지식 워크스페이스 안의 Markdown을 고치기 전까진 아무것도
실행되지 않습니다.

### 파일이 생기는 곳

인덱서, MCP 서버, 훅이 resolver 하나(`scripts/knowledge-paths.mjs`)를 같이 써서 셋 다 같은
저장소를 찾습니다. 프로젝트 루트에 산출물(`_knowledge/catalog.jsonl`, `_rag/`, `_graph/`)이 있으면
루트가 저장소이고, 없으면 그 아래 `knowledge-system/`(또는 `knowledge-base/`,
`knowledge-artifacts/`)입니다. 저장소가 없는 프로젝트는 첫 쓰기 때 `knowledge-system/`이 생깁니다.
`_knowledge/config.json`의 `root`로 저장소를 옮길 수 있습니다(한 번만 따라가고 이어서 따라가지 않음).

| 경로 | 만드는 것 | 언제 | 용도 |
|---|---|---|---|
| `~/.claude/plugins/cache/<market>/knowledge/<ver>/` | `/plugin install` | 설치 | 플러그인 자체: 스킬, 스크립트, 훅, Dockerfile, compose |
| `<project>/` | 없음 | 설치 | 설치는 프로젝트에 아무것도 쓰지 않음 |
| `<project>/knowledge-system/` (`notes/`, `mocs/`, `_knowledge/`, `_ontology/`, `_graph/`, `_rag/`) | 스킬, `knowledge_capture` | 빌드 또는 첫 capture | 저장소: Markdown과 JSONL, Git에 둠 |
| `<project>/knowledge-system/.knowledge/knowledge.sqlite` (+ `-wal`, `-shm`) | `index` / `knowledge_index` | 인덱싱할 때마다 | 버려도 되는 검색 인덱스 |
| `<project>/knowledge-system/.knowledge/query-embeddings.sqlite` (+ `-journal`) | `search` / `knowledge_search` | 검색이 질문을 임베딩할 때 | 버려도 되는 질문 벡터 캐시. 볼트의 gitignore가 `query-embeddings.sqlite*`를 덮게 하세요 |
| `<project>/knowledge-system/_knowledge/{checks,reports,jobs}/` | delta 훅, `knowledge_capture` | 저장소 안 `.md` 수정 후, 또는 capture | `checks/latest.json`, `reports/delta-checks.jsonl`, `jobs/*-queue.jsonl` |
| `knowledge-system/notes/<id>.md`, `_knowledge/catalog.jsonl` 행, `mocs/captures.md` | `knowledge_capture` | capture마다 | 저장된 노트, 그 카탈로그 행, 아무것도 링크하지 않은 capture 목록 |
| `knowledge-system/_knowledge/config.json` | 사용자 | 선택 | 저장소별 설정: `root`, `notes_dir`, `link`, `graph`, `llm`, `storage`, `ontology` |
| `knowledge-system/_graph/{nodes,edges,rejected-edges,question-reachability}.jsonl` | `knowledge-graph.mjs build` | LLM 그래프 빌드마다 | 그래프, 사유가 붙은 거부 엣지, 컴피턴시 질문 도달성 |
| `knowledge-system/.knowledge/hardware-probe.json`, `.knowledge/graph-previous/` | `knowledge-graph.mjs` | 그래프 빌드마다 | 고른 모델 등급과 근거, 직전 빌드가 대체한 그래프 |
| `knowledge-system/.knowledge/postgres.json` | 사용자 | 선택 | `migrate`와 `postgres-sync`용 `workspace_id`, `schema` |

## 핵심 개념

플러그인 전체는 아홉 가지 생각 위에 서 있습니다. 각각 검증된 이론에서 빌려 왔고, 측정 결과가
가리킨 곳에서만 방향을 틀었습니다. 출처와 정확히 어디서 달라졌는지는
[docs/theory.md](docs/theory.md)에 있습니다.

**1. 볼트는 깔끔해 보일 때가 아니라 답할 수 있을 때 끝난다.**
온톨로지 공학은 오래전부터 모델을 *컴피턴시 질문* — 그 모델이 답해야 하는 질문 — 으로 평가해
왔습니다(Grüninger & Fox, 1995). 여기서는 그 질문이 빌드 게이트입니다.
`_knowledge/questions.jsonl`의 모든 질문이 인용된 노트로 `complete` 답을 받아야 빌드가 끝납니다.
링크가 완벽한 583노트 볼트가 이 시험에서 떨어졌고, 그래서 이 게이트가 생겼습니다.

**2. 지식의 단위는 사물이 아니라 주장이다.**
"노트 하나에 생각 하나"(Zettelkasten, evergreen notes)가 출발점입니다. 그런데 "A와 B는 X에서
다르다"는 A에도 B에도 속하지 않아서, 사물 단위로 쪼개면 사라집니다. 그래서 *relation 노트*
(대조·동치·순서)가 1급 노트이고, 모든 면마다 근거를 따로 가집니다.

**3. 작성자의 말만이 아니라 사용자의 말로도 찾게 한다.**
운영자는 "결제 승인 화면"이라고 하고 코드는 `PaymentService.authorize`라고 합니다. 둘은 서로의
별칭이 아니므로 카탈로그는 `user_terms`와 `source_symbols`를 따로 두고, 검색은 한 층에서 다른
층으로 건너갈 수 있습니다.

**4. 여러 순위를 점수가 아니라 순위로 합친다.**
키워드 검색(SQLite FTS5 위의 BM25)은 정확한 라벨을 찾고, 임베딩 검색은 바꿔 말한 표현을
찾습니다. 두 점수는 비교할 수 없으므로 *순서*를 Reciprocal Rank Fusion(Cormack 외, 2009)으로
합칩니다. 각 목록이 `1 / (60 + 순위)`만큼 기여합니다. 한국어는 한 단계가 더 필요합니다.
재고 같은 2음절 명사는 접두어로 매칭해서 조사(재고가, 재고를)에 가려지지 않게 합니다.

**5. 비교 질문에는 모든 면이 결과에 있어야 한다.**
멀티홉 QA 연구(HotpotQA)는 어떤 질문이 여러 문서의 사실을 동시에 요구한다는 것을 보여줍니다.
대조 노트가 상위에 오르면 선언된 참여자를 결과 창 **끝**에 붙입니다 — *회수 가능*할 만큼만,
좋은 자리를 뺏지는 않게. 선언된 소속만 인정하고, 동시 출현은 근거가 아닙니다.

**6. 검색은 숫자로, 튜닝에 쓰지 않은 질문으로 잰다.**
`eval`은 질문마다 MRR과 recall@k(TREC QA 지표)를 냅니다. 수리는 *dev* 분할에만 하고, 루프가
한 번도 보지 않은 *holdout*으로 한 번 확인합니다 — 튜닝하면서 holdout을 거듭 보면 그것도 조용히
학습 데이터가 됩니다(Dwork 외, 2015). 가중치 스윕의 승자는 대응 부호 검정을 통과해야
`decisive`라고 부릅니다.

**7. 시험 문제를 답안지에 베끼지 않는다.**
질문의 단어를 노트에 넣으면 그 질문은 반드시 그 노트를 찾지만 아무것도 증명하지 못합니다 —
데이터 마이닝에서 말하는 *누수(leakage)*입니다(Kaufman 외, 2012). 추가하는 용어는 모두 원본
자료, 즉 화면·코드·운영자의 실제 말에 있어야 합니다.

**8. "complete"는 느낌이 아니라 체크리스트다.**
모델은 과신합니다(Guo 외, 2017). 실제로 94문항 중 69–80번 `complete`를 선언했고 맞은 건
22–38번이었습니다. 그래서 답은 질문을 부분으로 나누고, 부분마다 *열어 본* 노트를 대며, 한
부분이라도 스니펫이나 추측에 기대면 즉시 `partial`로 내립니다.

**9. 작게 찾고 크게 읽는다 — 그리고 조각마다 출처를 알려준다.**
검색 단위는 잘수록 잘 찾습니다(Dense X Retrieval, 2024). 하지만 노트에서 잘라낸 조각은 자기가
무엇에 관한 것인지 잊습니다 — "매출이 3% 늘었다", 누구의, 언제? 그래서 청크는 원문이 이미 가진
구조에서 자르고(임베딩 기반 "의미 청킹"은 비용만큼 이득이 없었습니다 — Qu 외, 2025), 부모 노트의
제목과 조회 어휘를 물려받으며, 작성된 `context` 문장을 키워드·임베딩 색인 양쪽 앞에 붙입니다
(Contextual Retrieval, Anthropic 2024: 검색 실패 −49%). 검색은 노트당 1건을 돌려주고, 답은 노트
전체를 열어서 씁니다.

## 어떤 스킬을 쓰나

| 하고 싶은 것 | 스킬 |
|---|---|
| 자료 하나로 처음부터 끝까지 다 만들기 | `workflow` |
| 코드/문서를 링크 걸린 Markdown 볼트 + 룩업 카탈로그로 | `base-builder` |
| 클래스명, 관계 의미, 통제 어휘를 먼저 합의 | `ontology-builder` |
| 엔티티·관계를 그래프용 JSONL로 추출 | `graph-builder` |
| 그래프를 클릭 가능한 오프라인 HTML로 | `render-graph-view` |
| 벡터 스토어용 청크·메타데이터·평가 질의 준비 | `rag-corpus-builder` |
| 로컬 SQLite 인덱스 빌드/갱신 + 점수 측정 | `sqlite-index-builder` |
| 질문하고 인용·커버리지 등급 달린 답 받기 | `query` |
| 답이 계속 빗나가는 것을 변경마다 측정하며 고치기 | `workflow` |

## 스킬

### `workflow`

전체 구축과 검색 개선 루프의 진입점입니다. 먼저 순서대로 한 번 구축합니다: 볼트
(`base-builder`) → 그래프(`graph-builder`. 오래 갈 그래프나 도메인이 여럿인 그래프일 때만
`ontology-builder`를 먼저 부름) → RAG 청크(`rag-corpus-builder`) → 인덱스
(`sqlite-index-builder`). 요청에 필요 없는 단계는 건너뜁니다. 그다음 검색을 측정 라운드로
고치고 `query`에 넘깁니다. 산출물 하나가 아니라 "이거 지식화해줘"일 때, 또는 답이 계속
빗나갈 때 씁니다.

```
이 레포를 질의 가능한 지식 시스템으로 만들어줘. 독자는 신규 백엔드 엔지니어고,
온보딩과 영향 분석에 최적화해줘.
```

기본 레이아웃(`knowledge-system/`):

```text
knowledge-system/
  index.md  vault-plan.md  glossary.md  open-questions.md
  notes/  mocs/
  _knowledge/   catalog.jsonl  questions.jsonl  question-results.jsonl  coverage.md
  _ontology/    ontology.md  ontology.yml  mapping.md
  _graph/       schema.md  nodes.jsonl  edges.jsonl  question-reachability.jsonl
  _rag/         chunks.jsonl  sources.csv  eval-queries.jsonl
```

**수리 루프.** 여러 라운드의 수리는 `workflow`만 돌립니다. 시작하려면
`_knowledge/questions.jsonl`에 컴피턴시 질문이 먼저 있어야 합니다. 한 라운드는 측정 → 진단 →
한 가지만 변경 → 저장한 실행과 비교 측정이며, holdout 숫자는 첫 수정 전에 기록합니다. 종료는
미리 선언한 조건으로 합니다: 두 라운드 연속 dev 개선이 없음, 남은 대상이 모두 원본 자료가 없는
누락 노트, 목표 recall 달성, 또는 dev는 오르는데 holdout이 움직이지 않음.

`repair_targets`는 회수되지 않은 노트를 그것이 막고 있는 질문 수로 정렬하고, 각 결함을
`missing-note`(추출 과제), `no-lookup-vocabulary`(별칭·사용자 용어·소스 심볼이 아예 없음),
`ranking`(어휘는 있으나 다른 것이 앞선다)으로 분류합니다. 수리가 스스로를 채점하지 않도록 두
가지 장치가 있습니다. `--split dev|holdout`은 기본으로 질문의 35%를 남겨둡니다(`--holdout`;
질문이 적으면 실제 비율은 몇 %p 흔들립니다) — 버킷은 질문 id에서 파생되므로 실행마다 동일하고,
어휘를 고치는 도중에 질문이 다른 쪽으로 흘러갈 수 없습니다. `--baseline before.json`은 질문
단위로 비교해, 세 질문을 올리고 한 질문을 떨어뜨린 실행을 평균 상승이 아니라
`verdict: regressed`로 보고합니다. 질문마다 회수한 필수 노트 수도 비교하므로, 여러 노트가 필요한
질문이 여전히 실패하는 중에 한 면을 잃어도 회귀입니다. `k`·분할·holdout 비율이 다른 기준선과는
판정 대신 `verdict: incomparable`을 내고, provider·융합 가중·리랭커 차이는 `differences`에
이름으로 남깁니다. 회귀를 낸 코퍼스·어휘 수정은 되돌리고, 엔진·provider·리랭커 변경은 전체
증감과 holdout으로 판단합니다. 어휘는 반드시 원본 자료에 실재해야 합니다. 질문 세트에서 복사해
온 용어는 그 질문의 회수를 보장할 뿐 아무것도 측정하지 않습니다.
`suggest-aliases`는 holdout이 아닌 놓친 질문에서 별칭 후보를 뽑아
`_knowledge/alias-suggestions.jsonl`에 씁니다. 자동으로 적용되는 것은 없으며, 사람이 각 후보를 원본
자료(노트의 `source_refs`가 가리키는 자료)에서 확인한 뒤에 카탈로그에 넣습니다.

### `base-builder`

링크 걸린 Markdown 볼트를 만듭니다. 노트 하나는 지속적인 **주장(claim)** 하나 — 개념, 코드
모듈, 결정, 워크플로, 또는 대상들 사이의 *관계*. 원자 단위는 개체가 아니라 주장이라서
"A와 B는 X에서 다르다"는 양쪽 근거를 갖춘 1급 노트가 되지, A와 B로 쪼개져 사라지지 않습니다.

```
src/랑 docs/를 Obsidian 스타일 볼트로 만들어줘. 운영자는 화면명으로 찾고 엔지니어는
매퍼 id로 찾는데, 둘 다 같은 노트에 도착해야 해.
```

노트 외 산출물:

- `_knowledge/catalog.jsonl` — 노트당 레코드 하나: id, path, title, `aliases`, `user_terms`
  (운영자/UI 어휘), `source_symbols`(코드·statement·스키마 식별자), `entities`.
- `_knowledge/questions.jsonl` — 실제 조회 작업에서 뽑은 컴피턴시 질문. 각 질문은 답에 필요한
  노트 id를 명시.
- `_knowledge/question-results.jsonl` + `coverage.md` — 모든 질문을 `complete` / `partial` /
  `unanswerable`로 채점. 하나라도 complete가 아니면 빌드는 **미완**.

완료 게이트:

```bash
node knowledge/scripts/validate-knowledge.mjs --root knowledge-system --require-answerability
```

검증기는 응답 가능성 옆에 **인용 정밀도**도 같이 찍습니다:

```text
Citations: recall 3/3; precision 3/4; off-key 1; full 1/1
```

응답 가능성은 필요한 노트를 인용했는지만 셉니다. 그래서 답이 노트를 더 많이 인용하게 만드는
변경은 무조건 이깁니다. 정밀도 — 인용한 것 중 실제로 필요했던 근거의 비율 — 이 나머지 절반이고,
노이즈로 산 recall이 이 쌍에서 드러납니다. `partial` 결과도 채점하므로 실패한 답이 얼마나
근접했는지가 남습니다. 정밀도는 **보고만 하고 게이트로 걸지 않습니다**: 정답지 밖 인용은
대개 정당한 보조 근거이고, 여기에 게이트를 걸면 답은 더 잘 인용하는 대신 덜 인용하게 됩니다.

### `ontology-builder`

볼트·그래프·RAG 층이 공유할 클래스, 관계 타입, 속성, 제약, 통제 어휘를 정의합니다. 오래
갈 코퍼스나 도메인이 여럿인 코퍼스라면 `graph-builder` 전에 쓰세요.
`Service DEPENDS_ON Database`가 어디서나 한 가지 뜻이 되도록.

```
그래프 뽑기 전에 이 WMS 코드베이스 온톨로지 설계해줘. 소유권, 의존성,
화면→쿼리 추적성이 필요해.
```

### `graph-builder`

소스 근거가 있는 노드·엣지를 추출합니다. 관계명은 구체적이고 방향이 있으며(`CALLS`,
`QUERIES`, `SUPERSEDES` — `RELATED_TO` 아님), 자명하지 않은 엣지마다 `source_ref`가 붙고,
추론 엣지는 그렇게 표시됩니다. 앵커 공유나 동시 출현은 관계를 *후보로 올릴* 순 있어도
확정하지 못합니다.

```
볼트에서 nodes.jsonl / edges.jsonl 만들어줘. 비교 질문엔 graph_check 달고
각각 2홉 안에 도달 가능한지 증명해줘.
```

관계 중심 컴피턴시 질문은 `_graph/question-reachability.jsonl` 레코드를 받습니다. 도달
불가 질문은 고아 노드와 같은 등급의 그래프 결함입니다.

**Docker에서 LLM으로 빌드(선택).** OpenAI 호환 chat 엔드포인트가 있으면 명령 하나로 카탈로그
노트를 전부 읽고, 위 규칙을 통과한 엣지만 남깁니다(인용한 노트에 근거 문장이 글자 그대로 있음,
구체적인 `UPPER_SNAKE` 타입, 알려진 양 끝 노드, 온톨로지가 대칭이라 하지 않는 한 역방향 중복 없음).
거부한 엣지는 사유와 함께 `_graph/rejected-edges.jsonl`에 쓰고, 도달성을 계산하고, 인덱스를 다시
만듭니다. 모델 크기는 하드웨어 판별이 고릅니다: GPU 없이 16 GB 미만이면 `small`, RAM 16 GB 또는
VRAM 8 GB면 `medium`, VRAM 16 GB면 `large`(`KNOWLEDGE_LLM_TIER`나 `KNOWLEDGE_LLM_MODEL`로 덮어씀).
엔드포인트가 없으면 아무것도 바꾸지 않고 exit 2로 끝나며, 위의 스킬 경로는 그대로입니다.

```bash
# 동봉 ollama: 판별이 고른 모델을 받아옴
KNOWLEDGE_ROOT=$PWD KNOWLEDGE_LLM_URL=http://ollama:11434 KNOWLEDGE_LLM_PULL=1 \
  docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" --profile llm up -d --wait ollama
KNOWLEDGE_ROOT=$PWD KNOWLEDGE_LLM_URL=http://ollama:11434 KNOWLEDGE_LLM_PULL=1 \
  docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" --profile graph --profile llm run --rm knowledge-graph
# 또는 Docker 없이, 아무 엔드포인트로
KNOWLEDGE_LLM_URL=http://127.0.0.1:11434 node "${CLAUDE_PLUGIN_ROOT}/scripts/knowledge-graph.mjs" build --root .
```

`_graph/`가 있으면 다시 돌릴 때는 증분입니다. `_knowledge/jobs/graph-update-queue.jsonl`(훅과
`knowledge_capture`가 쌓음)을 읽어 큐에 든 노트만 모델에 보냅니다. 그 노트가 만든 예전 엣지와
엔티티 주장은 새로 바뀌고, 큐에 들었는데 지워진 노트는 모델 호출 없이 노드와 엣지를 잃으며,
나머지는 바이트 그대로 남습니다. 큐 항목은 `_graph/`를 쓴 뒤에야 빠지고, 추출에 실패한 노트는
큐에 남습니다. 큐가 비어 있으면 아무것도 바꾸지 않습니다(`status: up-to-date`). `--full`은 모든
노트를 다시 추출합니다.

노드 타입, 허용 관계 타입, 대칭 타입은 `_knowledge/config.json`의 `graph`(`relation_types`,
`symmetric`, `weak_types`, `max_hops`, `max_name_chars`)에서 오므로, 엔진 하나가 온톨로지가 다른
저장소들을 섬깁니다.

`graph.relation_types`가 없거나 비어 있으면 능동태 타입 기본 목록이 적용됩니다: `DEPENDS_ON`,
`CALLS`, `READS`, `WRITES`, `STORES`, `RETURNS`, `PRODUCES`, `CONSUMES`, `IMPLEMENTS`, `EXTENDS`,
`CONFIGURES`, `CONTAINS`, `PART_OF`, `INSTANCE_OF`, `ALIAS_OF`, `OWNS`, `MEMBER_OF`, `WORKS_ON`,
`SUPERSEDES`, `REPLACES`, `CAUSES`, `PREFERS`. 기본 목록 밖의 타입은 `unknown-type`으로, 직접 설정한
목록 밖의 타입은 `not-in-ontology`로 거부합니다.

엔티티 이름도 검사합니다(`graph.max_name_chars`, 기본 40). 그보다 긴 이름은 `name-too-long`, 절이나
문장은 `name-is-sentence`로 거부합니다: `!`, `?`, `。`로 끝나거나, 세 단어를 넘는 이름이 `.`로 끝나거나(`Acme Inc.`는 통과), `, ` 또는 `; `를 포함하거나(그래서
`Smith, John`도 문장으로 셉니다), 여섯 단어를 넘거나, 동사구처럼 읽히는 이름입니다. 거부한 이름은
노드를 만들지 않고, 그 이름을 쓴 엣지는 이름 사유와 함께 `rejected-edges.jsonl`에 들어갑니다. 어떤
엣지도 쓰지 않은 거부 이름은 명령 출력의 `rejected_nodes_by_reason`에 개수로만 나타납니다.

### `render-graph-view`

`_graph/nodes.jsonl` + `edges.jsonl`을 자체 완결 HTML 한 파일로 렌더링합니다 — 캔버스,
검색, 타입 필터, 상세 패널. CDN·서버 없이 오프라인에서 동작합니다.

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/render-graph-view/scripts/render-graph-view.mjs" \
  --root knowledge-system --title "WMS 지식 그래프"
```

줌아웃하면 노드가 한 덩어리로 뭉치지 않고 더 넓게 퍼집니다(시맨틱 줌). 노드 위치는 점 크기보다
느리게 축소되고, 엣지는 옅어지며, 라벨은 허브만 남습니다.

끝점이 없는 엣지는 빠지되 **보고됩니다**. 숨기지 않습니다.

### `rag-corpus-builder`

볼트를 메타데이터·인용이 전파된 검색용 청크로 바꾸고 `eval-queries.jsonl`을 함께 냅니다.
의미 있는 제목이 청크 경계로 우선되고, `chunks.jsonl` + `sources.csv`가 정본 코퍼스이며 벡터
DB는 그 아래의 파생 인덱스입니다.

```
pgvector용으로 볼트에서 _rag/ 준비해줘. 재색인해도 인용이 살아있게 노트 id는 고정.
```

### `sqlite-index-builder`

카탈로그 기반 Markdown, RAG 청크, 그래프 JSONL로 `<store>/.knowledge/knowledge.sqlite`(기본은
`<project>/knowledge-system/.knowledge/knowledge.sqlite`)를 만듭니다.
DB는 일회용 로컬 상태 — Git에는 Markdown과 JSONL만 둡니다.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" index --root knowledge-system
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" status --root knowledge-system
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" eval --root knowledge-system --k 10
```

`eval`은 볼트 자신의 `_knowledge/questions.jsonl`로 검색을 채점해 질문별 순위와 `mrr`,
`recall_at_k`를 냅니다. 인덱스를 다시 만들 때마다 돌리세요. 필수 노트가 top-*k*에 없으면 그건
검색 결함이지 깨끗한 빌드가 아닙니다.

이 스킬은 그 eval을 한 번 돌리고, 놓친 질문을 하나씩 이름으로 적고, 수리는 `workflow`에 넘깁니다.

```json
{ "total": 5, "hits": 5, "recall_at_k": 1, "mrr": 1,
  "questions": [{ "question_id": "stock-table-differences", "first_rank": 1, "hit": true }] }
```

### `query`

위의 모든 자산 — SQLite 인덱스, 카탈로그, 볼트, 그래프, RAG — 위에서 질문에 답하며, 항상
커버리지 등급으로 시작합니다:

```markdown
Coverage: partial
Parts:
- 수불부 버킷 축 -> notes/stock/stock-ledger.md
- 변동표 버킷 축 -> notes/stock/stock-change.md
- 출고 모수 대조 -> none

수불부와 변동표 모두 버킷 단위로 재고를 분해하지만 축이 다르다 …

Evidence:
- notes/stock/stock-ledger.md -> src/mapper.xml#getStockGoodsListVer2
- notes/stock/stock-change.md -> src/mapper.xml#getStockChangeGridVer2

Missing knowledge:
- 두 출고 모수(rel_stats='CN' 유무)를 대조하는 관계 노트.
```

`complete`는 모든 핵심 부분에 직접 근거가 있다는 뜻입니다. `partial`과 `unanswerable`은
정확히 무엇이 빠졌는지를 지목해서, 그 공백이 그럴듯한 오답으로 조용히 묻히는 대신 다음
추출 작업이 되게 합니다.

이 등급이 의미를 갖는지는 세 규칙이 정합니다. 실제 볼트 하나에서 컴피턴시 94문항을 돌린
정면 대조 — **인덱스는 양쪽 동일, 답하는 모델만 다름** — 에서 나온 규칙입니다.

- **연 것만 인용한다.** 검색 스니펫은 노트가 걸렸다는 뜻이지 그 노트가 뭐라고 하는지가
  아닙니다. 노트를 하나도 안 연 답의 정답 노트 인용률은 14%, 네 개 이상 연 답은 93%였습니다.
  로컬 모델은 94문항 중 29문항을 노트를 한 번도 열지 않고 답했습니다.
- **여러 면이 있는 질문은 답하기 전에 한 홉.** `knowledge_neighbors`는 188번의 답변 실행에서
  **4번** 불렸습니다. 두 모델이 가장 많이 놓친 노트가 정확히 그 한 홉이 닿는 것들입니다 —
  6문항이 요구한 공용 상태흐름 노트를 5문항에서 놓쳤고, 대조 노트는 요구된 3문항 전부에서
  놓쳤습니다. 단일 노트 질문은 양쪽 다 0.94, 다중출처 질문은 0.28과 0.69. **비교·연결·순서
  대상이 N개면 최소 N개 노트로 답하거나, `partial`로 내리고 빠진 쪽을 이름으로 적습니다.**
- **`complete`는 확신이 아니라 부분에 대한 주장.** 94문항 중 69번·80번 선언됐고 실제로는
  22번·38번만 맞았습니다. 질문을 부분으로 쪼개고 각 부분을 덮는 **연** 노트를 `Parts`에 한 줄씩
  지목하되, 한 부분이라도 아무것도·스니펫·추론에 걸리면 즉시 내립니다.

## 로컬 SQLite + MCP

`knowledge-local` MCP 서버가 제공하는 도구:

| 도구 | 용도 |
|---|---|
| `knowledge_status` | 인덱스 존재·신선도·건수·임베딩 설정 |
| `knowledge_index` | Markdown·JSONL에서 인덱스 재빌드 |
| `knowledge_calibrate` | 저장소의 노트로 임베딩 모델별 검색 설정을 골라 저장 ([아래](#임베딩-모델별-검색-보정)) |
| `knowledge_search` | 소스 참조·진단 필드가 붙은 하이브리드 검색 |
| `knowledge_get` | 안정 id(`id`)로 전체 레코드 조회, 또는 저장소의 index·rules 파일(`file`: `index` 또는 `rules`) 조회. `offset`·`max_chars`로 긴 텍스트를 나눠 읽음 |
| `knowledge_neighbors` | 노드의 직접 관계 조회. `question`을 주면 그 질문으로 판별한 링크 노트를 최대 2개 함께 반환([그래프 확장](#그래프-확장)) |
| `knowledge_source_list` | 저장소 `sources/` 아래 파일 목록(`prefix`, `limit`), 읽기 전용 |
| `knowledge_source` | `sources/` 아래 파일 하나를 경로로 읽기, `offset`·`max_chars`로 나눠 읽음, 읽기 전용 |
| `knowledge_capture` | 받은 내용을 링크된 Markdown 노트로 저장소에 저장 |
| `knowledge_note_replace` | 이미 있는 노트의 Markdown 전체를 카탈로그 `id` 또는 저장소 상대 `path`로 교체 |

### 파일 읽기

`knowledge_get`은 `id`와 `file` 중 정확히 하나를 받습니다. `file: "index"` 또는 `"rules"`이면
저장소의 index 또는 rules 파일을 돌려주고, 파일 이름은 `_knowledge/config.json`의 `files.index`
(기본 `index.md`)와 `files.rules`(기본 `vault-plan.md`)에서 옵니다. 파일이 없으면 경로와 키를 밝힌
오류가 납니다. `offset`과 `max_chars`로 텍스트를 나눠 읽으며, 응답에 `offset`, `returned_chars`,
`total_chars`, `next_offset`이 담겨 긴 노트도 조각으로 읽을 수 있습니다. 이 둘이 없으면 `id`
조회는 예전과 같이 답합니다.

`knowledge_source_list`와 `knowledge_source`는 볼트 옆의 원본 파일을 `sources/` 아래에서 읽습니다.
`sources/`를 벗어나는 경로(`..`, 절대 경로, 밖으로 나가는 심볼릭 링크)는 거부하고, `_knowledge/`처럼
그 밖의 것도 읽지 않습니다. 바이너리 파일은 크기만 돌려주고 텍스트는 없으며, 디렉터리는 오류입니다.

### 노트 교체

`knowledge_note_replace`는 이미 있는 노트의 파일 전체를 덮어쓰며, 새 노트는 만들지 않습니다
(그건 `knowledge_capture`). `id` 또는 `path` 중 정확히 하나와, frontmatter까지 담은 새 파일 전체
`content`를 줍니다. 카탈로그에 있거나 `notes_dir` 안에 있는 `.md` 파일만 씁니다. 모든 경로는 실제
위치로 풀어 확인하므로 밖으로 나가는 심볼릭·하드 링크, `sources/`, `_knowledge/`, `_rag/`,
`_graph/`, index·rules 파일은 거부합니다. 카탈로그에 있는 노트는 frontmatter `id`를 유지해야 합니다.
카탈로그 행의 제목과 요약이 갱신되고, delta 작업이 큐에 들어가며, 인덱스는 기존 인덱스를 만든
설정(provider, model, dimensions, 임베딩 창)으로 증분 재빌드되어 바로 검색됩니다. 카탈로그의 다른
행은 그대로 둡니다. capture처럼 파일을 쓰므로 Codex가 실행 전에 승인을 묻습니다(아래).

### Capture

`knowledge_capture`는 MCP로 들어온 내용을 볼트가 답할 수 있는 노트로 만듭니다. 링크는 호출자가
아니라 엔진이 겁니다. 노트의 제목이나 별칭이 본문에 나올 때만 링크하고(한국어는 목록에 있는
조사를 붙인 `결제 승인을`은 인정하지만 `결제 승인서`는 아님, 코드나 기존 링크 안은 제외, 같은 조사
목록으로 인덱스가 검색어의 조사를 뗌), 링크된 노트의 `## Related`에 역링크를 답니다.
본문이 이름을 대지 않은 인덱스 검색 결과는 링크가 아니라 사유와 함께 `skipped_candidates`로
돌아옵니다. 카탈로그에 이미 있는 제목이나 별칭이면 아무것도 만들지 않고 `merged_into`를
돌려줍니다. 아무 노트도 언급하지 않은 capture는 `mocs/captures.md`에 올려서 고아가 생기지 않게
합니다. 응답에는 `linked_to`, `backlinked_from`, `merged_into`, `skipped_candidates`가 담기고,
카탈로그·그래프·임베딩 작업이 큐에 들어가며, 다음 `knowledge_index`부터 검색됩니다.
`_knowledge/config.json`의 `link`로 `min_term_length`, `max_links`, `moc`, `fallback_moc`를 정합니다.
같은 파일의 `files`는 `knowledge_get`이 읽을 저장소 파일 둘, `files.index`와 `files.rules`를 정합니다.

**Codex.** `knowledge_capture`와 `knowledge_note_replace`는 파일을 쓰므로 Codex가 실행 전에 승인을 묻습니다. 비대화형
`codex exec`(승인 정책 `never`)는 `MCP tool call requires approval, but approval policy is never`로
거부합니다. 승인 전체를 건너뛰지 말고 이 도구 하나만 승인하세요:

```toml
# ~/.codex/config.toml — 서버 이름은 Codex가 보여주는 이름
[mcp_servers.knowledge-local.tools.knowledge_capture]
approval_mode = "approve"
```

실행 한 번에만: `codex exec -c 'mcp_servers.knowledge-local.tools.knowledge_capture.approval_mode="approve"' …`.
codex-cli 0.170.0에서 서버를 직접 등록해(`-c mcp_servers.<name>.…`) 확인했습니다. 설정이 없으면
거부되고, 있으면 노트가 써집니다. 읽기 도구는 승인이 필요 없습니다.

### OpenAI 호환 엔드포인트로 임베딩

`--provider openai`(또는 `KNOWLEDGE_EMBED_PROVIDER=openai`, `_knowledge/config.json`의
`embed.provider`)는 `POST <url>/v1/embeddings`로 임베딩합니다. OpenAI, text-embeddings-inference,
vLLM이 해당합니다. `KNOWLEDGE_EMBED_URL` / `embed.url`, `KNOWLEDGE_EMBED_MODEL` / `embed.model`,
`KNOWLEDGE_EMBED_API_KEY` / `embed.api_key`로 정하고, 환경변수가 파일보다 우선하며, url과 키는
인덱스에 기록되지 않습니다. E5 모델(`intfloat/multilingual-e5-base`)은 `query: ` / `passage: `
프롬프트와 460자 창을 받습니다. 이런 서버에서는 512토큰이 넘는 입력을 아예 거부하기 때문입니다.
검색어도 같은 엔드포인트로 임베딩하며, 엔드포인트가 꺼져 있으면 어휘 검색만으로 답하고
`query_embedding: {applied: false, error}`와 `fusion_weights` `0 / 1`로 그 사실을 알립니다.

### 랭킹 방식

검색은 **순위 융합, lexical 우선**입니다:

1. FTS5 테이블을 컬럼별로 — `title`, `terms`(별칭·운영자 용어·소스 심볼), `body` — 따로
   질의하고 세 순위 리스트를 융합합니다. 노트가 아무리 길어도 제목·별칭 적중이 본문 스침을
   이깁니다.
2. 정확 토큰 인덱스(`unicode61`)와 trigram 인덱스가 한국어 굴절을 처리합니다("재시도"로
   "재시도한"을 찾음). 재고·출고·결제 같은 2음절 명사는 trigram에 너무 짧으므로, 한글 질의어는
   접두어로 매칭하고("재고"로 "재고가"를 찾음) 끝 조사를 뗀 어간을 원형 옆에 두 번째 접두어로
   더합니다("재고를"로 "재고"를 찾음).
3. 질의가 관계 노트의 선언된 `participants` 중 둘 이상과 매칭되면 그 관계 노트를 승격합니다.
   선언된 참여자만, 동시 출현은 근거가 아닙니다. 승격 가산점은 어휘 가중에 비례하므로, 의미
   가중이 큰 비율에서도 질의 단어를 하나도 맞히지 않은 관계 노트가 맞힌 노트 위로 올라가지
   못합니다. 역방향도 성립합니다. 관계 노트가 상위에 들었는데
   선언된 참가자는 회수되지 않는다면, 그 참가자들을 결과 창 **끝**에 붙입니다. 비교형 질문은
   대개 대조 자체의 언어로 표현되기 때문에, 이게 없으면 대조 노트만 회수되고 정작 답에 필요한
   각 변의 근거가 빠집니다. 다른 종류의 질문과 맞바꾸지 않으려면 조건이 셋입니다.
   - 지명은 어휘 순위가 아니라 **융합 후 순위**에서 읽습니다. 대조 노트는 자기 키워드가 아니라
     참가자를 통해 상위로 올라오는 경우가 많아서, 어휘 순위로 판정하면 제자리를 얻어낸 노트가
     오히려 자격을 잃습니다.
   - 승격이 사는 건 **회수 가능성이지 순위가 아닙니다**. 각 변은 상위가 아니라 마지막 슬롯을
     가져가므로 다른 질의의 첫 정답이 밀리지 않습니다. 상위로 올렸을 때를 실제 볼트에서
     측정했습니다 — 비교형은 올랐지만 MRR이 떨어지고 잘 되던 질문 5건이 깨졌습니다.
   - 창 경계는 한 번 읽는 게 아니라 **풀어야 합니다**. 뒤에 붙는 만큼 경계가 당겨지므로 10위
     창의 9위 형제는 형제 둘이 붙는 순간 회수 대상에서 빠집니다. 그 형제도 같이 올려 자기
     형제에게 밀려나지 않게 합니다. 승격은 창의 절반을 넘지 못합니다.

   스스로 회수될 변은 자리를 그대로 둡니다. 결과마다 `relation_promotion`이 방향을 알려주고,
   `relation_participant_promotions`가 스스로는 못 돌아왔을 변의 수를 셉니다.
   `relation_participant_evicted_ids`는 자리를 내주고 창 밖으로 나간 노트를 이름으로 찍어,
   「형제 노트가 밀려났다」가 추측이 아니라 측정이 되게 합니다.
4. 결과는 기본적으로 노트당 1건으로 묶입니다(`group: none`이면 청크 전부). 청크가 많은
   노트 하나가 형제 노트를 top-*k*에서 밀어내지 못합니다. `domain`·`docType`·`section`·
   `pathPrefix` 필터와 질의어 없는 `list` 커맨드로 SQL 없이 범위 조회가 됩니다.
   `tags`(모두 일치해야 함), `type`(`source`, `note`, `decision`, `runbook`), `date_from` /
   `date_to`, `source_kind`(`url`, `mcp`, `file` 또는 직접 적은 값)로 범위를 더 좁힐 수 있습니다
   (CLI: `--tags a,b --type --date-from --date-to --source-kind`). 모든 필터는 순위를 자르기 전에
   적용되므로 범위 밖의 일치가 범위 안의 결과를 밀어내지 않습니다. 날짜 필터는 날짜가 없는
   문서를 빼며, 검색 결과의 `filter.undated`에 그 수를 셉니다. 이 필터가 생기기 전에 만든 색인은
   `knowledge_index`를 한 번 다시 돌려야 합니다(임베딩은 재사용).
5. 기본 `hash` 임베딩은 의존성 없는 어휘 특징 해시이지 의미 모델이 **아닙니다**. lexical
   매칭이 하나라도 있으면 랭킹에 관여하지 않고, 아무것도 안 걸릴 때 폴백만 정렬합니다.
   결과에 `embedding_quality: lexical-baseline`이 찍혀 의미 검색으로 오해할 일이 없습니다.
6. 실제 임베딩 제공자를 붙이면 융합 비율은 `semantic 0.7 / lexical 0.3`이며, 이 값은 측정된
   상수가 **아니라 출발점**입니다. 의미 가중치는 lexical로는 닿지 못하는 바꿔 말한 질문과
   운영자 구어체를 잡아내지만, 화면 라벨을 그대로 인용한 질문에서는 집니다 — 의미 유사도가
   정확한 용어 일치를 희석합니다. `--lexical-weight`로 `search`·`eval`에서 덮어쓸 수 있고,
   `eval`은 실행에 쓴 비율을 `fusion_weights`에 기록하므로 저장된 기준선과 대조해 스윕 결과를
   나중에 되읽을 수 있습니다. `eval --sweep 0.3,0.4,0.5`는 한 번에 모든 비율을 채점합니다 —
   질의 벡터는 비율과 무관하므로 추가 지점은 임베딩이 아니라 SQL 비용입니다. 비율마다 첫
   비율 대비 **질문별 개선·회귀 목록**이 나오고, `decisive`는 승자의 질문별 이동이 대응 부호
   검정을 통과할 때(`p_value` < 0.05)만 true입니다. 승자는 여전히 채점한 그 질문들로 고르므로
   holdout에서 한 번 확인합니다.

   유사 중복 결과를 줄이는 MMR 다양화는 선택 기능이며 **기본값은 off**입니다: `search`의
   `--mmr <0..1|off>`, MCP `mmr` 인자(`off`, 또는 0..1의 숫자·숫자 문자열), `KNOWLEDGE_MMR`(`off`
   또는 0..1). 우선순위는 옵션 > 환경변수 > 기본값이고, 값이 낮을수록 더 다양화합니다. 기본이
   off인 이유: 192문항 eval vault에서 0.9로 돌렸더니 세 arm 모두 MRR@8이 떨어졌고(hash 0.272 →
   0.269, embeddinggemma 0.646 → 0.644, qwen3 0.503 → 0.502) hash는 found@8도 떨어졌습니다(0.405
   → 0.397) — 문항들이 거의 같은 노트 여럿을 필요로 하기 때문입니다. 그룹 `note`(기본)는 같은
   노트의 윈도를 이미 접으므로, MMR은 서로 다른 노트에 걸친 유사 중복 벡터나 그룹 `none`에서
   주로 의미가 있습니다. 재정렬 대상 풀은 `min(결과 수, 2 x limit, 50)`이며, 재랭크 경로에서는
   풀이 재랭크 후보 깊이로 추가 제한되어 그 창 아래의 결과를 끌어올리지 못합니다.
7. 비대칭 검색용으로 학습된 임베딩 모델은 질문과 저장된 본문을 다르게 인코딩하는데, Ollama
   `/api/embed`는 그 지시문을 대신 붙여주지 않습니다. `embeddinggemma`는 문서를
   `title: … | text: …`, 질의를 `task: search result | query: …` 형태로 임베딩합니다. 프롬프트
   id는 색인 메타데이터에 기록되고 `embedding_prompt`로 보고되므로, 질의는 자기 문서가 쓴
   방식으로만 접두됩니다 — 이전에 만든 색인은 재색인 전까지 접두 없이 그대로 동작합니다.
   모르는 모델에는 추측한 프롬프트를 붙이지 않습니다.
8. 모델 컨텍스트보다 긴 문서는 앞부분만 색인되고 나머지는 의미 검색에서 사라집니다 — 전문
   검색으로는 잡히는데 의미 검색으로만 안 잡히는 노트가 됩니다. 예산을 넘는 문서는 **겹치는
   윈도우**로 나누고 윈도마다 문서 프롬프트를 붙여 임베딩한 뒤 평균 풀링해 벡터 하나로 합칩니다. 긴 노트도 결과 1건으로
   남으니 이후 단계는 그대로입니다. 예산 단위는 토큰이 아니라 문자입니다(`embeddinggemma`:
   1800) — 토크나이저를 로컬에서 쓸 수 없기 때문입니다. `--embed-chars`로 덮어쓸 수 있고,
   빌드 결과에 `embedding_context_chars`와 `documents_windowed`가 보고됩니다. 창 크기를
   모르는 모델은 제한 없이 둡니다.
9. 선택적 cross-encoder **리랭커**가 결과 창을 만들기 전에 후보 상위 목록을 재정렬합니다.
   승격은 재정렬된 순서 위에서 회수 가능성을 판정하므로 독자가 보는 순서 기준이 유지됩니다.
   부착 방식은 Ollama와 동일합니다 — `--reranker-url` / `--reranker-model`, 설치 없음, 필수
   아님. llama.cpp와 text-embeddings-inference가 모두 제공하는 Cohere/Jina `/v1/rerank` 형식을
   쓰고, 엔드포인트가 실패하면 융합 순서로 돌아가며 `rerank_error`를 남깁니다. 상한은 미리
   잴 수 있습니다 — 재정렬만으로는 `recall@50 − recall@10`을 넘을 수 없습니다. 예외는 관계
   승격입니다. 리랭커가 관계 노트를 상위 8위 안으로 올리면 그 참여자는 깊이와 무관하게 창 끝에
   붙으므로, 이 값은 관계 참여자가 아닌 노트에 대한 상한으로 읽습니다.

**최신 가중(선택, 기본 off).** 켜면 같은 주제에서 최신 노트가 먼저 오고, 대체된 노트는 대체한 노트
아래로 내려갑니다. `_knowledge/catalog.jsonl`에서 두 가지를 읽습니다: 날짜(`updated`, 없으면
`date`. 파일 mtime은 쓰지 않음)와 `supersedes`(노트 id 하나 또는 목록)이며, `supersedes`가 날짜보다
우선합니다. 정규화한 제목이나 별칭을 직접 공유하고 `domain` 값이 서로 다르지 않은 두 노트를 같은
주제로 보므로, 흔한 별칭을 공유하거나 문장부호만 다른 이름도 같은 주제가 됩니다. 날짜 없는 노트는
날짜로는 움직이지 않습니다. 관계 승격과 결과 창을 자르기 전에 앞의 후보 50건을 재정렬합니다. limit
바로 밖의 최신 노트는 들어올 수 있지만 그 50건 밖의 노트는 들어오지 못합니다. 스위치는 먼저 지정된
것이 이깁니다: CLI `--recency on|off` 또는 MCP `recency: true|false`, 환경변수
`KNOWLEDGE_RECENCY=on|off`, `_knowledge/config.json`의 `search.recency`, 그다음 off. 켠 결과에는
`recency: {applied, moved_ids}`가 붙습니다. 이 필드들은 사용자나 볼트를 만드는 쪽이 채워야 합니다.
`knowledge_capture`로 만든 노트에는 없고(capture는 같은 제목·별칭의 두 번째 노트도 거부함), 그런
노트에는 아무 일도 하지 않습니다. hash, embeddinggemma, qwen3-embedding:0.6b 측정: 저장소의 eval
볼트에는 날짜 있는 노트가 없어 켜도 found@5, found@8, MRR@8이 저장된 기준선과 같습니다. 이는 날짜 없는
볼트에 해가 없다는 뜻일 뿐 이득의 근거가 아닙니다. 가짜 공유 이름과 무작위 날짜를 넣은 사본에서는 세
지표가 모두 떨어졌으므로 기본 off를 유지합니다.

모든 검색 결과에 진단 필드가 붙습니다 — `lexical_candidates`, `lexical_word_matches`,
`lexical_trigram_matches`, `lexical_matches_returned`, `relation_promotions`, `relation_participant_promotions`, `distinct_notes` — 그래서 랭킹
실패가 빈 볼트처럼 보이지 않고 눈에 띕니다.

#### 그래프 확장

선택 기능이며, 설정하거나 보정이 저장하기 전에는 꺼져 있습니다. 검색이 상위 결과에 `_graph/edges.jsonl`로
연결된 노트를 최대 2개, 결과 창 끝에 더할 수 있습니다. 1-5위는 움직이지 않으므로 limit 5 이하에서는
아무것도 더하지 않습니다.

- **설정**은 먼저 지정된 것이 이깁니다: CLI `--graph-expand` / MCP `graph_expand`, 환경변수
  `KNOWLEDGE_GRAPH_EXPAND`, `_knowledge/config.json`의 `search.graph_expand`, 모델의 보정 항목, 그다음
  off. 형식: `off`, `auto`(상위 두 노트의 코사인이 가까울 때만), `on`(항상, 분해한 하위 질의용),
  `{mode, gap, min_cos, merge, hops}`. 예전의 weight/hops/pagerank 형식은 이제 오류입니다.
- **하는 일:** 상위 5개 노트와 질의에 이름이 나온 그래프 개념에서 Personalized PageRank로 1-2홉을
  걷습니다. `parent`, `child`, `moc`, `index`, `tag` 간선은 걷지 않고 허브는 약화합니다. 닿은 노트는
  저장된 벡터가 질의에 대해 `min_cos`를 넘을 때만 남습니다. 응답의 `graph_expand`가 게이트가 열렸는지와
  남긴 것, 버린 것, 밀려난 것을 알려 줍니다.
- **명시 요청:** `knowledge_neighbors`(CLI `neighbors <node> --question`)에 `question`을 주면 한 노드에서
  탐색과 `min_cos` 판별을 돌려 `notes`를 코사인 순으로 반환합니다. 리랭커는 돌지 않습니다.
- **보정:** `calibrate`는 정답이 둘인 질의가 좋아지고 정답 하나인 질의가 잃는 것이 없을 때만 모델별
  설정을 저장합니다. `--stages graph_expand`는 그 단계만 돌립니다. 저장소의 합성 연상 fixture에서
  `hash`는 아무것도 저장하지 않습니다. 이 게이트 방식은 실제 볼트에서 측정하지 않았습니다.
- **기존 색인:** 그래프 컬럼을 저장하려면 `knowledge_index`를 한 번 돌립니다(임베딩은 재사용).
- **선택 요소:** 탐색은 JavaScript로 돕니다. `KNOWLEDGE_GRAPHQLITE`로 지정한 GraphQLite 라이브러리는
  같은 간선에서 이웃을 읽을 수 있습니다(`index`는 내려받지 않습니다). `KNOWLEDGE_CACHE=redka`(바이너리
  `KNOWLEDGE_REDKA`)는 질의 임베딩·검색 결과 캐시를 Redka 서버에 둡니다. 캐시 off·sqlite·redka에서
  순위는 동일했습니다.

이력(교체된 경로, 모든 질의에 이웃을 가산): 허브가 많은 실제 볼트 사본 212문항(embeddinggemma, 기준선
found@5 .953, MRR@8 .815)에서 모든 arm이 지거나 비겼습니다: `0.1:1` MRR -.019, `0.2:1` found@5 -.033·MRR -.224, `0.35:1` found@5
-.292, `0.2:2` found@5 -.033, `query-eval`의 `neighbors` arm(`--neighbors-gate always|sides`)은
found@5 -.033 / -.005. 여러 노트가 필요한 질문에서만 조금 올랐습니다(`0.1:1` recall@8 .712 → .735).
`pagerank`는 검색마다 그래프를 다시 만들어, 212문항 실행은 62분, 5문항 탐침은 15분 뒤 끝나지 않은 채
중단했습니다. 실제 볼트의 Redka 실행은 `--limit 50`이었습니다. `calibrate`는 모든 곳에서 off를
골랐습니다.

### 온톨로지 동의어 (기본 꺼짐)

검색이 `_ontology/ontology.yml`의 동의어를 쓸 수 있습니다. 질문이 동의어나 별칭으로 물어도 라벨만
쓰는 노트를 함께 찾습니다. 파일 형식은 `ontology-builder` 스킬에 있습니다.

**켜는 법.** 아래 중 하나를 설정한 뒤 `index`를 돌립니다.

- `_knowledge/config.json`의 `"ontology": true`는 `_ontology/ontology.yml`을 읽고, 문자열이면 그
  파일을 읽습니다(저장소 기준 상대 경로, 저장소 안). `false`이거나 없으면 꺼짐입니다.
- `KNOWLEDGE_ONTOLOGY=<경로>` 또는 `KNOWLEDGE_ONTOLOGY=off`는 설정 파일보다 우선합니다. 색인하는
  프로세스와 서비스하는 프로세스(예: MCP 서버)에서 값이 같아야 하며, 다르면 `status`가 색인을
  stale로 보고합니다. `config.json` 키를 쓰면 이 문제가 없습니다.

**매칭되면 하는 일.** 라벨을 키워드 질의에 더하고, 노트는 더하기 전과 후의 키워드 순위 중 나은 쪽을
가집니다. 제목이나 용어에 그 개념이 있는 노트에는 순위 융합 항이 하나 더 붙습니다:
`lexical weight × 0.35 × 1/(60 + 순위)`. 질문의 단어를 `aliases`나 `user_terms`에 올려 둔 노트는,
확장 전에 그 아래였던 노트에게 추월당하지 않습니다. 결과의 `concept_matches`에 매칭이 보고됩니다.
기능이 꺼져 있거나 파일 없이 만든 색인이면 확장하지 않습니다. 동의어는 색인할 때 읽습니다. 기능이
켜져 있을 때 파일을 추가·수정·삭제하면 `status`가 `stale: true`를 보고하고, `index`를 돌리기 전까지
검색은 이전 동의어를 씁니다. `index`는 저장된 임베딩을 재사용합니다. 기능이 꺼져 있으면 파일을
바꿔도 `stale`에 드러나지 않습니다.

**한계.**

- 온전한 단어만 매칭합니다. 마지막 단어 뒤의 한국어 조사는 허용합니다. `결제승인`은 `결제 승인`에
  매칭되지 않습니다. 한 글자 용어와, 다른 개념의 라벨인 동의어는 무시합니다.
- `classes`, `relations`, `relationships` 항목의 `label`, `synonyms`, `aliases`만 읽습니다.
  `controlled_vocabulary` 등 다른 키 아래의 동의어는 경고 없이 무시됩니다.
- 파일은 YAML 부분집합입니다: 블록 맵·리스트, 일반·따옴표 문자열, 플로우 컬렉션, `|`·`>` 블록, 주석,
  문서 하나. 앵커, 별칭, 태그, 병합 키, 탭 들여쓰기, 다중 문서는 오류입니다.
- 형식이 깨졌거나 읽을 수 없는 파일, 디렉터리, 저장소 밖 경로, 설정한 경로에 파일이 없는 경우에도
  `index`는 멈추지 않습니다. stderr 한 줄을 쓰고 `ontology.error`를 돌려주며 동의어 없이 빌드합니다.
  `true`인데 기본 위치에 파일이 없으면 아무것도 보고하지 않습니다.
- `evidence`는 여전히 질문의 단어로 판정합니다. 그래서 동의어 질문은 맞는 노트를 찾고도
  `evidence.weak: true`를 보고할 수 있습니다.

**꺼 둔 이유.** 영어 합성 볼트의 192문항으로, 온톨로지 2개와 provider 설정 4개(`hash` 어휘 가중 1과
0.3, `embeddinggemma`, `qwen3-embedding:0.6b`), 즉 off/on 8쌍을 측정했습니다. 네 조건이 모두 성립할
때만 기본으로 켜기로 했고, 두 조건이 실패했습니다.

- 한 쌍이 졌습니다: `ontology-builder`가 쓴 온톨로지와 `embeddinggemma`에서, 상위 8위 안의 필수 노트가
  225건에서 224건(총 237)으로 줄었습니다. 나머지 found@5, found@8, MRR@8 합계는 같거나 높았습니다.
- 커버리지: 그 온톨로지는 만들어 낸 동의어 그룹을 뺀 182문항 중 26문항에서만 개념을 매칭해, 필요한
  30에 못 미쳤습니다.

합계가 오른 경우에도 일부 개별 질문은 나빠졌습니다. 그래프에서 뽑은 다른 온톨로지는 별칭이 만들어 낸
동의어 질문에만 나오므로 일반 질문에 대한 해는 드러낼 수 없습니다(그 동의어 질문 중 `syn-01`은
그래도 떨어졌습니다). 스킬이 쓴 온톨로지는 한 번 실행한 결과입니다. 의존하기 전에 자기 저장소에서
`eval`을 off와 on으로 재 보세요.

### 임베딩 모델별 검색 보정

`index`(와 `knowledge_index`)는 `_knowledge/config.json`에 현재 provider·모델의 보정 항목이 없으면
먼저 보정합니다. `KNOWLEDGE_CALIBRATE=off`면 건너뜁니다. 이때 출력에 `auto_calibration`이 붙고, 실패해도
색인은 진행하며 거기에 보고합니다. 보정하기에 너무 작은 저장소는 항목이 생기지 않아 `index`마다 다시
확인합니다. 직접 실행했다면 `reindex_needed`라고 나올 때 다시 색인한 다음 `eval`을 돌립니다.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" calibrate --root knowledge-system \
  --provider ollama --model embeddinggemma        # 표로 출력, --json이면 같은 행을 JSON으로
```

MCP 도구는 `knowledge_calibrate {provider?, model?}`입니다. 몇 분이 걸릴 수 있고 그동안 그 서버의
다른 호출은 대기합니다. Codex에서는 서버의 `tool_timeout_sec`을 늘리거나 CLI를 쓰세요. 저장소의
임시 복사본에서 측정하며, 쓰는 파일은 `_knowledge/config.json` 하나입니다.

임베딩 창, lexical 가중치, lexical 순위 안의 trigram 비중, span 가산(조각 크기 × 이웃 × 가중치:
질의 시점에 자른 구절 중 가장 잘 맞는 것을 가진 문서를 올림), [그래프 확장](#그래프-확장)(정답이 둘인
질의를 따로 쓰고, 이길 때만 `graph_expand: {mode, gap, min_cos, merge, hops}`를 저장)을 단계별로
시험합니다. 모든 단계에
기본값이 후보로 들어가며, 다른 후보가 질의 노트 단위(한 노트의 질의들은 먼저 평균)의 교차 검증 t가 1.645 이상이고, 질의를 나눈 두 절반
어느 쪽에서도 MRR이 떨어지지 않으며(한쪽은 같아도 됨), found@5, found@8, 제목 found@8을 잃지 않을
때만 바뀝니다. trigram 크기 자체는 고정입니다. SQLite FTS5의 `trigram`
토크나이저는 크기를 받지 않으므로 n = 3이고 비중만 조정합니다.

이긴 값은 모델별로 저장하며, 기본값과 같은 것은 적지 않습니다. 아래는 형식만 보이는 것으로, 값은
측정치가 아니라 자리표시자입니다(calibrate는 자체 점수를 `measured`로도 기록합니다).

```text
"calibration": { "<provider>/<model>": {
  "embed_chars": <문자 수>, "lexical_weight": <0..1>, "trigram_share": <0..1>,
  "span": { "chars": <문자 수>, "neighbors": <개수>, "weight": <숫자> } } }
```

`index`와 `search`는 해당 모델의 항목을 씁니다(`:latest`는 무시). 우선순위는 옵션 > 환경변수 >
보정 항목 > 기본값입니다.

| 옵션 | 환경변수 |
|---|---|
| `--embed-chars` | `KNOWLEDGE_EMBED_CHARS` |
| `--lexical-weight` | `KNOWLEDGE_LEXICAL_WEIGHT` |
| `--trigram-share` | `KNOWLEDGE_TRIGRAM_SHARE` |
| `--span-chars` (0: 끔) | `KNOWLEDGE_SPAN_CHARS` |
| `--span-neighbors` | `KNOWLEDGE_SPAN_NEIGHBORS` |
| `--span-weight` | `KNOWLEDGE_SPAN_WEIGHT` |
| `--span-candidates` | `KNOWLEDGE_SPAN_CANDIDATES` |

항목은 특정 임베딩 창에서 측정한 것이라, 그 창으로 다시 색인하기 전까지 `search`는 기본값을
씁니다. `eval-run.mjs`는 항목을 무시합니다. 거기서 지정하지 않은 값은 엔진 기본값이지만, 위의
`KNOWLEDGE_*` 환경변수는 그 값에도 여전히 적용됩니다.

**한계.** 질의는 노트에서 만듭니다. 노트마다 최대 3문장(노트는 최대 200개)을 복사본에서 빼고 각
문장으로 검색하며, 문장 전체와, 노트 나머지에도 남아 있는 단어를 하나 걸러 버린 것 두 가지를 씁니다.

- 검정력이 낮습니다. 검정은 문장이 아니라 노트를 세므로, 노트가 백여 개인 저장소는 작은 이득이 실제로
  있어도 기본값을 모두 유지하는 일이 많습니다. 기본값이 유지됐다고 더 나은 값이 없다는 뜻은 아닙니다.
- 이 질의는 실제 질문을 예측하지 못할 수 있습니다. 여기서 이긴 값이 질문에서 더 나쁠 수 있고, 여기서
  버린 값이 더 나을 수도 있습니다.
- 버리는 비율은 임의로 정한 값이고, 가장 좋은 lexical 가중치를 직접 움직입니다.
- 질의마다 정답이 하나라서 관계 질문과 여러 노트가 필요한 질문은 측정하지 않습니다.
- 사용자의 질문과 달리 글쓴이의 어휘를 그대로 쓰므로 lexical·span의 이득이 부풀 수 있습니다.
- 조각 경계가 뺀 문장들 중 하나의 안에 걸리면 그 문장의 토막이 조각에 남습니다.
- 다른 노트에 없는 8-40단어 문장이 4개 이상인 노트가 40개 있어야 합니다. 모자라면 아무것도 쓰지
  않습니다.

아래 수치는 테스트 픽스처 저장소(문서 189개, 질의 노트 125개, 질문 192개)의 것이며 **독립적인 확인이
아닙니다**. 그 저장소의 첫 평가에서는 어느 모델도 아무 값을 고르지 않았고, 그 뒤에 질의 표본 추출과
t 검정 단위를 바꿨습니다. 위의 누출 규칙(튜닝하면서 holdout을 다시 쓰기)에 따르면 이는 누출이므로,
`embeddinggemma`의 향상이 다른 곳에서도 calibrate가 도움이 된다는 근거는 아닙니다. 기본값 → 보정:

| 모델 | 고른 값 | found@5 | found@8 | MRR@8 |
|---|---|---|---|---|
| `hash` | 없음 | 66 → 66 | 93 → 93 | .188 → .188 |
| `embeddinggemma` | lexical 가중치 0.1 | 199 → 221 | 225 → 228 | .646 → .827 |
| `qwen3-embedding:0.6b` | 없음 | 157 → 157 | 195 → 195 | .503 → .503 |

`embeddinggemma`의 합계에는 손실이 가려져 있습니다. 질문 두 개가 필수 노트를 잃었습니다(하나는 k=5,
다른 하나는 k=8). `hash`(lexical 가중치 0.3, 창 1800)와 `qwen3`(창 1800)는 손으로 정한 값이 calibrate가
유지한 기본값보다 질문에서 점수가 높았습니다. 저장소 하나의 결과는 다른 저장소에 대해 아무것도 말해
주지 않습니다.

이 질의에서 이긴 설정이 실제 질문에서는 질 수 있으니 뒤에 `eval`을 돌리세요. 되돌리려면 그 모델의
항목을 지우고 `KNOWLEDGE_CALIBRATE=off`로 다시 색인합니다.

### 본문이 같은 문서

본문이 같은 노트들이 검색 결과에서 한 자리만 차지하게 할 수 있습니다. `_knowledge/config.json`에
`"dedup": true`를 넣거나 `KNOWLEDGE_DEDUP=on`(`on` 또는 `off`, 환경 변수가 파일보다 우선)을 설정한 뒤
`index`를 다시 실행합니다. 이 스위치나 `dedup_cos`를 바꾼 뒤에도 마찬가지이며, 재색인 전까지 `status`는
색인이 오래됐다고(stale) 보고합니다.

**기본값은 꺼짐입니다.** 켜면 id로 찾는 노트가 사본 뒤에 숨을 수 있습니다. eval-vault 노트를 복사해 만든
합성 사본을 세 모델(`hash`, `embeddinggemma`, `qwen3-embedding:0.6b`)로 쟀습니다. 사본이 원본과 동점이 되어
먼저 오는 구성에서는, 노트 id로 채점하면 상위 8건에서 찾은 기대 노트가 88 → 47, 216 → 113, 184 → 96으로
줄었습니다. 사본을 같은 답으로 치면 found@5, found@8, MRR@8은 떨어지지 않았습니다. 중복이 있는 실제 볼트는
재지 않았고, near 중복도 재지 않았습니다.

**무엇이 중복인가.** NFC 정규화를 하고, 연속 공백을 하나로 줄이고, 맨 앞 YAML frontmatter를 뺀 본문이 같은
두 노트 또는 두 청크입니다. 대소문자 차이는 다른 것으로 봅니다. 관계 노트, 그래프 노드, 빈 본문은 묶지
않습니다.

- stub이나 템플릿 본문만 같은 노트들은 제목이나 frontmatter가 달라도 묶입니다.
- frontmatter는 파싱하지 않고 줄 모양으로 판단합니다. 맨 앞 `---` 블록이 비어 있거나, `key:` 줄로 시작하고
  키, 목록 항목, 주석, 빈 줄이나 들여쓴 줄, 닫는 괄호로만 이루어지면 비교에서 뺍니다. 그래서 그 블록만 다른
  문서는 exact 중복이 됩니다.

**검색 결과.** 그룹마다 한 건을 보여 주고 나머지는 `aliases_of`에 `id`, `note_id`, `title`, `path`,
`match`(`exact` 또는 `near`)로 담습니다. 색인에는 누가 한 그룹인지만 저장합니다. 보여 주는 문서는 고정된
대표가 아니라 그 질의에서 순위가 가장 높은 멤버이고, 나머지 경로는 검색할 때 조회합니다. 청크도 묶이므로
alias는 노트 전체가 아니라 반복된 섹션 하나를 가리킬 수 있습니다. 필터가 먼저 적용됩니다. `aliases_of`에는
`pathPrefix`, `domain` 등 필터 범위 안의 멤버만 나오고, 숨은 멤버만 포함하는 필터로 검색하면 그 문서가
나옵니다. `aliases_of`가 결과 창에서 빠진 노트를 전부 알려 주지는 않습니다. 관계 승격에 필요한 자리가 상한을
넘으면 중복 묶기를 켜든 끄든 노트가 이름 없이 빠질 수 있습니다.

**near 중복**은 config에 현재 모델의 임계값이 있을 때만 묶습니다. `dedup_cos`를 만들어 주는 도구는 아직
없어서 직접 적어야 합니다:

```json
{ "dedup": true, "calibration": { "ollama/embeddinggemma": { "dedup_cos": 0.98 } } }
```

키는 `<provider>/<model>`이고 모델 이름의 `:latest`는 뗍니다. `0.98`은 예시일 뿐 측정한 값이 아닙니다.
같은 종류의 문서끼리만 비교합니다. `near`는 색인상 그룹 대표(가장 앞선 문서)와의 코사인이 임계값 이상이라는 뜻이라, near 멤버 둘끼리는
임계값보다 덜 비슷할 수 있습니다.
`dedup_cos`만 있는 항목은 보정한 것으로 치지 않으므로 `index`가 그 모델을 먼저 보정하고, `calibrate`는
저장할 때 이 값을 남깁니다.

**`eval`에서** `aliases_of`에만 나타난 기대 노트에는 그 노트를 담은 결과의 순위가 `alias_rank`로 붙습니다.
recall과 MRR은 여전히 miss로 셉니다. 어떤 노트의 miss가 전부 이런 경우면 `repair_targets`가 gap을
`folded-duplicate`로 보고합니다. 노트에서 고칠 것은 없습니다.

노트 파일은 건드리지 않고 색인 행도 지우지 않으므로 색인은 줄지 않습니다. 숨은 문서도 `get`으로 id를 주면
읽을 수 있습니다.
### 재빌드

`index`는 **항상 전체를 다시 만들되**, 임베딩할 텍스트(프롬프트 접두 포함)가 기존 색인과
바이트 단위로 같은 문서는 저장된 벡터를 재사용합니다. 비싼 쪽만 증분이고 정확성 쪽은
아닙니다 — 노트 3개를 고치면 3개만 임베딩하지만, 삭제·이름 변경된 노트가 잔존 행으로
남는 일은 여전히 불가능합니다. 부분 재색인이 갖는 실패 모드를 이 방식은 갖지 않습니다.
빌드 결과에 `embeddings_reused`·`embeddings_computed`가 찍히고, 제공자·모델·프롬프트
템플릿·스키마 버전이 다르면 캐시는 거부됩니다. `--no-reuse-embeddings`로 강제 냉시작.

### 런타임

Node 24+(플래그 없는 `node:sqlite` + FTS5). Node 22.5–23은 `--experimental-sqlite`가
필요하고 일부 22.x 빌드엔 FTS5가 없습니다. 동봉된 Docker 이미지가 확실한 경로입니다:

```bash
KNOWLEDGE_ROOT=$PWD docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" run --rm knowledge-index
```

`KNOWLEDGE_ROOT`는 필수입니다. 없으면 compose가 시작을 거부합니다. 상대 경로 기본값은 compose
파일 기준으로 풀려서, 프로젝트 대신 플러그인 캐시를 마운트하기 때문입니다.

이미지는 `node`(uid 1000)로 실행되고 마운트한 프로젝트에 `.knowledge/`와 `_graph/`를 씁니다.
그래서 Linux에서는 프로젝트가 uid 1000으로 쓰기 가능해야 합니다. 다른 uid 소유면 쓰기가 실패하니
(`EACCES … mkdir '/workspace/.knowledge'` 또는 `attempt to write a readonly database`) 소유자로
실행하세요:

```bash
KNOWLEDGE_ROOT=$PWD docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" run --rm --user "$(id -u):$(id -g)" knowledge-index
```

uid 1001 소유 프로젝트로 확인했습니다. `node`로는 거부되고 `--user 1001:1001`로는 색인됩니다.

벡터 검색은 선택 확장 [sqlite-vector](https://github.com/sqliteai/sqlite-vector)를 쓸 수 있습니다.
버전은 1.2.0으로 고정합니다(Apache-2.0. 이전 릴리스는 라이선스가 다릅니다). 라이브러리가 없으면
`index`가 `~/.cache/knowledge/sqlite-vector/1.2.0/`, 또는 `KNOWLEDGE_SQLITE_VECTOR`가 가리키는 파일의
폴더에 설치합니다. 그 파일 이름은 `vector.dylib`(macOS), `vector.so`(Linux), `vector.dll`(Windows)이어야
하며, 다른 이름이면 아무것도 설치하지 않습니다. 내려받기는 최대 30초까지 기다립니다. 실패하면 `index`는
경고 한 줄을 출력하고 JavaScript 경로로 색인을 마치며, 설치에 성공할 때까지 이후의 `index`마다 다시
시도합니다. 고정 빌드가 없는 플랫폼(빌드는 macOS와 Linux의 arm64·x86_64, Windows의 x86_64에 있습니다)은
`KNOWLEDGE_SQLITE_VECTOR=off`로 두기 전까지 `index`마다 경고합니다. 수동 설치 명령은 그대로 있습니다:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/knowledge-vector.mjs" install   # ~/.cache/knowledge/sqlite-vector/1.2.0/ 에 설치
```

`search`는 아무것도 설치하지 않으며 `status`도 마찬가지입니다. `knowledge_note_replace`로 노트를 교체하면
저장소를 다시 색인하므로 설치가 일어날 수 있습니다. `knowledge_capture`는 노트를 저장할 뿐 색인하지
않습니다. `KNOWLEDGE_SQLITE_VECTOR=off`이면 라이브러리를 내려받지도 불러오지도 않습니다. `index`와
`status`는 `vector.state`를 보고하고, 라이브러리가 없으면 정확한 설치 명령도 알려 줍니다. 색인 파일은
확장의 int8 테이블만큼 커집니다. 라이브러리가 없으면 JavaScript 경로로 검색하며 결과는 같습니다. 상위
후보 400개는 float 벡터로 다시 채점하므로, 그보다 큰 저장소에서는 그 아래 순서가 근사값입니다. Docker
이미지는 `KNOWLEDGE_SQLITE_VECTOR=off`를 설정해 JavaScript 경로를 씁니다.

검색은 질문의 임베딩을 색인 파일과 같은 폴더의 `query-embeddings.sqlite`에 보관하고, 같은 프로바이더,
모델, 프롬프트, 차원에서 글자까지 똑같은 질문이 다시 오면 재사용합니다. 질문 원문은 저장하지 않으며,
벡터는 최대 10000개까지 두고 오래된 것부터 지웁니다. `KNOWLEDGE_CACHE=off`이면 매번 새로 계산하고 이
파일을 읽지도 쓰지도 않습니다. 파일은 지워도 안전하며, 같은 태그로 모델을 다시 받았다면 지워야 합니다.
모델 리비전과 임베딩 서버 URL은 키에 들어가지 않기 때문입니다. 임베딩 서버가 내려가 있어도 전에 물었던
질문은 의미 검색이 되고, 처음 묻는 질문은 키워드 검색으로 넘어갑니다.

### 백엔드와 pgvector

`index`, `search`, `get`, `neighbors`, `status`는 저장소가 지정한 백엔드(`_knowledge/config.json`의
`storage.backend` 또는 `KNOWLEDGE_BACKEND`)를 거칩니다. 이번 버전에서 연결된 것은 sqlite뿐입니다.
검색은 전체 스캔이라 저장소가 클수록 느려집니다. `status`는 `size`에 문서 수, WAL을 포함한 바이트,
임계값, `pgvector_advised`를 보고합니다:

| 문서 수 | 1k | 5k | 10k | 20k | 50k |
|---|---|---|---|---|---|
| 검색 p95 | 25 ms | 97 ms | 187 ms | 384 ms | 1108 ms |
| DB 크기 | 6 MB | 31 MB | 64 MB | 126 MB | 310 MB |

2026-11-19 측정: 합성 노트, hash provider(384차원), 12코어 CPU, RAM 13 GB, 크기별 질의 30개.
예산은 p95 400 ms 미만이라 **문서 20,000개** 또는 **256 MB**부터 pgvector를 권합니다(바이트 기준은
더 큰 임베딩을 잡기 위함). `storage.pgvector_threshold`로 둘 다 바꿀 수 있습니다.

`migrate`는 빌드된 sqlite 저장소를 임베딩까지 PostgreSQL + pgvector로 복사합니다. 대상 테이블은
sqlite와 같은 모양(`kn_documents`, `kn_document_relations`, `kn_graph_nodes`, `kn_graph_edges`,
`kn_metadata`)이고, 해당 workspace의 행을 트랜잭션 하나로 교체하며, 양쪽 행 수가 같지 않으면
실패합니다. 2000차원을 넘으면 행은 복사하되 HNSW 인덱스는 만들지 않습니다.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" migrate --root . --workspace my-store \
  --psql "docker exec -i <pg-container> psql -U postgres"   # 또는 PG* 환경변수와 psql; 스크립트만 쓰려면 --sql-out file.sql
```

- v1.25.0 — 검색: sqlite-vector가 있으면 노트 벡터를 그걸로 검색(index가 고정 버전 1.2.0을 설치, 실패 시 JS 경로; `KNOWLEDGE_SQLITE_VECTOR=off`). 질의 임베딩을 프로세스 간 캐시(`KNOWLEDGE_CACHE=off`). 결과에 주제 밖 질의용 `evidence{weak,…}`(임계값은 index 시점에 정함, `hash`는 판정 안 함). 엔진을 모듈로 분리. 스킬 구조 정리(repair loop는 `workflow`로).
- v1.24.0 — MCP: `knowledge_get`이 긴 노트를 페이지로 나눠 주고 저장소의 색인·규칙 파일을 읽음. `sources/` 안의 원본 목록과 내용을 읽음. 기존 노트를 바꾸고 다시 색인함(저장소 밖, 보호 폴더, 심볼릭 링크 경유, 대소문자만 다른 경로로의 쓰기는 거부). LLM 그래프 빌드: 온톨로지가 없으면 기본 관계 종류 목록을 쓰고(`unknown-type`), 너무 길거나 문장인 엔티티 이름은 거부(`name-too-long`, `name-is-sentence`).
- v1.23.3 — Codex: `knowledge-local` MCP 서버가 뜸(Codex는 MCP 인자의 `${PLUGIN_ROOT}`를 펼치지 않아 상대 경로와 플러그인 폴더 `cwd`로 바꿈). 프로젝트는 `--root`나 `CLAUDE_PROJECT_DIR`가 없으면 Codex가 호출마다 보내는 작업 폴더를 씀.
- v1.23.2 — Codex: knowledge delta 검사가 Codex `apply_patch` 편집에서도 돎(`hooks/codex.json`, 대상은 패치에서 읽음); Claude 전용 trophy 시작 훅이 Codex에서 더 이상 돌지 않음(exit 127로 끝났음).
- v1.23.1 — 훅 명령이 플러그인 경로를 따옴표로 감쌉니다. 경로에 공백이 있어도(Orca의 `~/Library/Application Support/...`) `Cannot find module`로 실패해 게이트가 꺼지는 일이 없습니다.
- v1.23.0 — LLM 그래프 빌드가 증분으로 돕니다(업데이트 큐에 든 노트만 모델에 보내고, 전부는 `--full`). OpenAI 호환 엔드포인트(TEI, vLLM, OpenAI)로 임베딩할 수 있고 E5 프롬프트와 창 크기를 맞춥니다. 검색어를 임베딩할 수 없으면 어휘 검색으로 답하고 그 사실을 알립니다. capture의 한국어 조사는 명시 목록 하나로 정해 `결제 승인서`가 더는 `결제 승인`에 링크되지 않습니다. compose의 index는 `KNOWLEDGE_LLM_URL` 없이 돌고, 바인드 마운트 uid 규칙과 Codex에서 `knowledge_capture`를 승인하는 법을 적었습니다.
- v1.21.4 — 각 스킬에 Process와 Output Template 절이 생겼습니다(동작 변화 없음). write:plans가 나뉜 뒤로 참조는 write:prd / write:adr을 가리킵니다.
- v1.21.3 — Codex: MCP 서버가 Codex에서도 등록됩니다(`.codex-plugin/plugin.json`, `${PLUGIN_ROOT}`). Claude는 plugin.json에서 읽습니다.

## 로드맵

[ROADMAP.md](ROADMAP.md) — 무엇을 측정 중이고, 무엇이 대기 중이며, 무엇을 의도적으로
하지 않는지. 고치기 쉬운 순서가 아니라 측정된 레버 크기 순입니다.

[docs/theory.md](docs/theory.md) — 규칙 뒤에 있는 논문과 원리(RRF, BM25, 컴피턴시 질문,
재사용 holdout, 누수, 크로스인코더 리랭킹)와, 이 플러그인이 그것과 다르게 간 지점.
그 문서 §9는 엔진을 [Hindsight](https://github.com/vectorize-io/hindsight)와 대조합니다 —
검색 층은 항목마다 일치하고(세 군데는 우리가 더 엄격), 쓰기 층은 다릅니다. 거기서 격차 둘이
나왔고(노트에 시간 축 없음, 믿음이 덮어쓰이는 대신 강화된다는 개념 없음) 둘 다 보류입니다.
측정된 병목이 회수가 아니라 생성층의 인용 규율이기 때문입니다. 살아 있는 레버는 §9.4 하나 —
`questions.jsonl`이 이미 "한 번 정의한 질문"이므로, 컴피턴시 질문마다 **저장되고 배경에서
다시 쓰이는 답변**이 Phase 4가 적어 둔 챗봇보다 짧은 길입니다.

## 훅

`hooks/knowledge-delta-check.mjs`는 `Write`/`Edit` 뒤에 돌며, 바뀐 Markdown이 기존 지식
워크스페이스에 속할 때만 동작합니다. 단일 노트 카탈로그 upsert를 큐에 넣고, 컴피턴시
결과가 있으면 영향받은 질문의 응답 가능성 재검사도 큐에 넣습니다. 편집을 막지 않고, 전체
재색인을 유발하지 않습니다.

## 실전 사례

창고관리 코드베이스에서 만든 583노트 볼트가 구조 검사를 전부 통과했습니다 — 메타데이터,
출처, 링크 해석률 99 %. 그런데 "재고 수불부 / 현황표 / 변동표 차이가 뭔가?"에 답하지
못했습니다. 답은 세 노트 *사이에* 있었지 어느 노트 안에도 없었습니다. 이 실패가 플러그인의
형태를 만들었습니다:

- 양쪽 근거를 갖춘 관계 노트 (`base-builder`)
- 컴피턴시 질문을 강제 완료 게이트로 (`validate-knowledge.mjs`)
- 화면명이 매퍼 id에 닿도록 하는 `user_terms` / `source_symbols` 브리지 (`catalog.jsonl`)
- 검색 변경을 감이 아니라 `mrr`로 증명하는 `eval` (`sqlite-index-builder`)

## 이름 변경

- `knowledge:base-builder` — `knowledge:knowledge-base-builder`에서 이름이 바뀜; 기존 이름은 더 이상 동작하지 않습니다.
- `knowledge:graph-builder` — `knowledge:knowledge-graph-builder`에서 이름이 바뀜; 기존 이름은 더 이상 동작하지 않습니다.
- `knowledge:query` — `knowledge:knowledge-query`에서 이름이 바뀜; 기존 이름은 더 이상 동작하지 않습니다.
- `knowledge:workflow` — `knowledge:knowledge-workflow`에서 이름이 바뀜; 기존 이름은 더 이상 동작하지 않습니다.
