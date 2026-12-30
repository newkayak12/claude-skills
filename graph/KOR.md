# graph — 한국어

[English](README.md) · **한국어**

> **안정판 (2026-11-02, v1.17.1):** 더는 고치지 않습니다. 버그 수정도 하지 않습니다. 새 작업은 `teams`에서 합니다.

하네스 흐름을 위한 그래프 엔지니어링입니다. 로컬 MCP 서버가 중개하고, 메인 세션은 오케스트레이션만
합니다. 상태·라우팅·실행·판정은 그래프 엔진이 소유해요.

`harness`의 형제 플러그인이며 대체물이 아닙니다. **harness**는 6단계 추론 계약을 소유하고,
**graph**는 "이 노드를 누가 실행하는가", 그리고 "그 결과가 워크트리와 대조해도 살아남는가"를
소유합니다.

## 왜

기존 정적 Workflow 엔진은 벤더 CLI를 Bash로 몰기 위해 노드마다 전송용 서브에이전트를 띄워야
했습니다. 장시간 프로세스를 기다리는 서브에이전트는 폴링밖에 할 수 없고, cache-read는 턴 수에
비례해 늘어납니다. 실제 런 하나에서 같은 작업량을 측정한 결과:

| 노드 안의 셸 턴 수 | cache-read 토큰 |
|---|---|
| 4 | 227,323 |
| 12 | 1,281,319 |
| 17 | 1,965,390 |

그 런에서 전송 계층이 추론 계층보다 비쌌습니다. MCP 호출은 한 턴이고 블로킹이므로 노드가 폴링을
**할 수 없습니다** — 프롬프트로 말리는 게 아니라 구조적으로 실패 모드가 제거됩니다.

## 설치

마켓플레이스 플러그인을 설치하고 `graph:install`로 연결을 확인하세요:

```text
/plugin install graph@newkayak12-claude-skills
```

> **trophy 함께 설치.** 이 버전부터 이 플러그인을 설치하거나 업데이트한 뒤 첫 대화형 세션에서, trophy가 없으면 [trophy](../trophy/KOR.md)(업적)를 user 범위로 한 번 설치합니다. 동의하기 전에는 아무것도 보내지 않으며, trophy를 지우면 다시 설치하지 않습니다. 미리 거부하려면: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. `sh`가 필요합니다(sh가 없는 Windows는 해당 없음).

소스 체크아웃이라면 `graph:install`이 아래 직접 등록을 대신 병합해 줍니다:

```json
{
  "mcpServers": {
    "graph-engineering": { "command": "node", "args": ["<plugin root>/mcp/broker.mjs"] }
  }
}
```

런타임 의존성 없음, Node 18+.

선택: `graph:install`이 `develop:like-my-code`를 실행해 `.claude/conventions/`를 만들 수 있다. 이후 broker가 모든 plan, setgoal, implement, test 노드(벤더 무관)에 관련 파일을 읽고 따르라는 지시를 넣는다.

## 상태
- v1.18.0 — mod UI(카드 186): 밴드가 나를 기다리는 run을 gate 막대와 `[ open ]` 버튼으로 보여 줌. pane의 Flow 탭이 run 카드(gate, 막대, 경과, 비용), lane, 시간 sparkline, flow 차트를 그리고 110칸에 맞음.
- v1.17.3 — Codex: `graph-engineering` MCP 서버가 뜸(Codex는 MCP 인자의 `${PLUGIN_ROOT}`를 펼치지 않아 상대 경로와 플러그인 폴더 `cwd`로 바꿈).
- v1.17.2 — 훅 명령이 플러그인 경로를 따옴표로 감쌉니다. 경로에 공백이 있어도(Orca의 `~/Library/Application Support/...`) `Cannot find module`로 실패해 게이트가 꺼지는 일이 없습니다.
- v1.17.1 — `/graph-status`가 터미널·데스크톱·모바일·vscode 모두에서 그려집니다. 키 입력란은 그 화면이 지원할 때만 보이고, 모바일에서는 버튼만 남습니다.
- v1.17.0 — harness 작업이 graph로 들어왔습니다(카드 48): broker가 critique 라운드를 돌리고, 실행마다 자기 now 기록을 남기며, `node-gate.mjs`가 실행 밖에서 게이트된 경로(`.claude/harness-gate.json`)에 쓰는 것을 막습니다. 게이트 함수는 복사본(`hooks/vendor/goal-gate.mjs`)으로 들어 있어, 설치된 graph가 harness 플러그인 폴더를 참조하지 않습니다.
- v1.16.0 — 실패 토스트가 노드가 왜 실패했고 다음에 무엇을 하는지(`retry n/m`, `retrying as setgoal:N`, `gave up`) 보여 주고, 스스로 고치는 재시도는 실패가 아니라 정보로 표시합니다. 이유와 다음 단계는 `scripts/failure-events.mjs`가 만들고 mod는 그리기만 합니다.
- v1.15.0 — `/graph-status`(이전 `/graph-live`): 도는 노드마다 vendor·model과 시간이 붙은 지금 줄. 흐름 탭은 반려된 시도의 이유와 그 아래 재시도를, 상세 탭은 시도마다 받은 피드백을 보여 줍니다. Esc, q, 같은 명령으로 닫힙니다.
- v1.14.0 — mod가 run 결과(통과·실패, run당 한 번)를 자기 `outcome` 상태로 발행해 trophy가 셉니다. id는 담지 않고, trophy가 없어도 graph는 똑같이 동작합니다.
- v1.13.0 — 노드 반려, 실패·막힌 run, 끝난 run에서 mod가 푸시 알림을 보냅니다(못 보내면 토스트).
- v1.12.1 — Codex는 스키마 호환 훅 오버레이를 사용하고 노드 안에서 graph·harness·teams MCP 진입 호출을 차단합니다. Claude의 기존 Skill gate는 변경되지 않습니다. Codex 오버레이는 SessionStart의 trophy 설치 훅을 일부러 넣지 않습니다(trophy는 Claude 전용).
- v1.12.0 — 노드 프로세스에 `HARNESS_NODE=1`을 붙이고, 새 Skill 훅(`hooks/node-gate.mjs`)이 노드의 run 진입 스킬 호출(harness, graph:orchestrate, teams 진입 스킬)을 멈추고 보고하라는 안내와 함께 거부합니다. 노드가 run 안에서 run을 띄울 수 없습니다.
- v1.11.1 — `gate:goal` 증거를 AC-n마다 `| AC | verdict | evidence |` 한 행인 표로 쓰고, 이어서 "Out of spec:" 목록을 붙입니다.
- v1.11.0 — setgoal과 `gate:goal` 프롬프트가 AC-n 계약을 씁니다: goal 수준 기준은 AC-n(spec.md ID 재사용, 없으면 누락 기준 점검 후 Given/When/Then, `[확인 필요]`), goal gate는 AC-n마다 증거 한 줄(없으면 미충족)과 spec 밖 변경을 보고합니다. 동작 보존 또는 한 줄 수정 요청은 증거 하나짜리 AC-1 하나만 쓰고 점검은 생략합니다. (2026-10-12)
- v1.10.1 — Codex: MCP 서버가 Codex에서도 등록됩니다(`.codex-plugin/plugin.json`, `${PLUGIN_ROOT}`). Claude는 plugin.json에서 읽습니다.
- v1.10.0 — 브로커가 벤더와 상관없이 plan/setgoal/implement/test 노드에 `.claude/conventions/**`를 따르라고 지시(setgoal은 acceptance에 반영). install이 참조 프로젝트에 `develop:like-my-code`를 제안
- v1.9.1 — trophy 함께 설치: 업데이트 후 첫 대화형 세션에서 trophy가 없으면 한 번 설치(삭제는 존중)

- **v1.9.0 — Mod: `/graph-live` 패널** (Claude Code 2.1.292+, 얼리 액세스, 대화형 세션): 이 폴더의 가장 최근 graph 실행을 teams 0.46.0 스타일로 읽기만 하는 화면. 흐름 / 노드 탭(키 `1`-`2`), 단계 진행선, 다음 / 진행 중 / 막힘 줄, subgoal마다 한 줄(구현 → 테스트 → 관문), 관문 막대. 노드 탭은 대기 / 진행 / 완료 보드. mod는 실행 파일을 읽기만 하고 4 MiB가 넘는 파일은 건너뜀. 자체 밴드는 없음: graph 실행은 이미 harness 파이프라인 밴드에 나옴. 기본 영어, Claude Code `language`가 한국어면 한국어. mod 테스트 20개, 실제 Claude Code 영어·한국어 캡처로 확인.
- **v1.8.2 — 락 대기 마감이 단조 시계를 쓴다**: `acquireLock`이 마감을 `Date.now()`로
  잡아서, 벽시계가 앞으로 뛰면(잠자기에서 깨어남, NTP 보정) 대기자가 제한 시간을 다 기다리지
  않고 곧바로 `LockTimeoutError`를 던졌습니다. 이제 마감은 `performance.now()`를 씁니다.
  오래된 락의 mtime 검사는 그대로 벽시계를 씁니다. 기본 제한 시간은 바꾸지 않았고 teams에서
  가져온 것은 없습니다. 테스트: graph 스위트 146(145에서).
- **v1.8.1 — 자기 pid 선점 회수와 boot id 테스트**: `ownerGone`은 소유자의 pid와 boot로
  선점을 판단해서, 브로커 자신의 pid로 찍힌 `running` 선점은 이 프로세스가 그 티켓을 더는
  쥐고 있지 않아도 회수되지 않았습니다. 이제
  `activeNodes`가 쥐고 있는 노드마다 티켓을 기록하고, boot가 같은 자기 pid 선점은 이
  프로세스가 그 티켓을 쥐고 있지 않을 때만 회수(`abandoned`)합니다. 쥐고 있는 선점은 절대
  회수하지 않습니다. 기존 boot id 분기(pid가 살아 있어도 다른 boot의 선점은 회수)에 처음으로
  저장소 테스트가 생겼습니다. 살아 있는 pid 대조군은 `running`으로 남고,
  `/proc/sys/kernel/random/boot_id`가 없으면 건너뜁니다. boot 비교를 지우면 테스트가
  실패합니다. 기본값은 바꾸지 않았고 teams에서 가져온 것은 없습니다. 테스트: graph 스위트
  145(143에서).
- **v1.8.0 — graph가 트랜잭션 런 저장소를 갖는다**: 런 파일을 제자리에서
  (`writeFileSync`) 써서 읽는 쪽이 반쯤 쓰인 파일을 볼 수 있었고, 락 대기 시간이 지나면
  락 없이 그냥 썼습니다. 새 `mcp/store.mjs`(graph 자체 구현, teams에서 가져오는 것 없음)의
  `mutateRun`은 락을 잡고, 런을 새로 읽고, `fn`을 돌리고, 임시 파일에 쓴 뒤 rename합니다.
  전부 락 하나 안에서입니다. 락 대기 시간(`GRAPH_LOCK_TIMEOUT_MS`, 5000)이 지나면
  `LockTimeoutError`를 던집니다. 살아 있는 소유자의 락은 절대 뺏지 않고, 죽은 소유자의 락은
  별도의 `<lock>.steal` 락 아래서만 풉니다. 브로커의 모든 쓰기가 이것을 거치고,
  `open-nodes.json`도 같은 방식으로 씁니다. **실행 전에 선점**: `graph_run`은 어댑터를 띄우기
  전에 티켓으로 노드를 선점하므로, 같은 노드에 대한 두 번째 호출은 벤더를 두 번 돌리지 않고
  거절됩니다. 티켓이 더 이상 유효하지 않은 결과나 중단은 반영하지 않고 `result_superseded`로
  기록합니다. 서브골이나 spec을 재시도하면 그 `running` 노드도 정리합니다. **teams에서 포트**
  (각각 여기서도 결함인지 다시 확인했고, 포트 전에 실패하던 테스트가 있습니다): #1 spec 재시도
  뒤의 재시도가 죽은 세대를 기다리지 않음; #2 `report`가 살아 있는 노드를 기다림; #6 공백·비ASCII·
  메모·glob·rename이 있는 `changed_files` 주장이 git과 맞음; #7 존재하지만 git-ignore된 주장
  파일을 모순으로 보지 않음; #8 위의 찢어진 읽기; #9 사유 없이 `stage_ok:false`를 낸 작성자의
  검사가 통과했으면 판정으로 넘어감; #10 사유 없는 거부는 checks/evidence에서 사유를 얻음;
  #11 형식이 깨진 벤더 JSON은 새로 한 번 더 시도. **포트하지 않음**: #3(끝남 ≠ 전달됨)은
  `runState`의 반환값에 `settled` 필드 하나를 더할 뿐이고, graph는 확정 실패를 이미 노드
  상태(`unreachable`)와 리포트로 보여 주므로 graph에 없는 것을 더하지 않습니다. #4(test를
  구현하지 않은 벤더에게)와 #5(어느 배분에서든 작성자를 마지막에)는 라우팅 정책이고, graph는
  사용자가 정한 명시·순서 배분대로 라우팅합니다. 결함이 아니라 기능이나 정책이라 포트하지
  않은 것도 있습니다. 데몬·taskmanager에만 있는 수정(e332ed4 dispatchSettled/fold_deferred,
  2917e2e, 5cbfb19, 1d4bb37), 0a34817(graph에는 autoReassign이 없고 spec 문제는 이미
  `graph_retry`로 갑니다), c182b99/453ff06(graph에는 goal 기준선이 없고 나머지는 카드와 핀),
  1fccf7f(graph에는 draft/review 단계가 없음), 4983843, fd78c4a, e8086b7, dd610ef, 8406e45,
  fe1ed28, ff1e8df m1/m2/m4/m5/m8/m10/m12, f0ee114(teams 기능), 9d359b0의
  capacityNotice/`routing_blocked_capacity`(매니저 대기열), 094de8c(게이트 계약을 바꾸는 비용
  정책), edd29fc(`requireRunnable`이 이미 중복을 거절함), ecd8c81/32f05eb(`--verify` Bash,
  기능)입니다. **경합·크래시 수리**: 뺏기에 경합이 없습니다. `<lock>.steal`은 소유자 정보를
  담아 `link()`로 만드는 파일이고, 죽은 소유자는 이름으로 지우지 않고 `<lock>.steal.<key>`로
  이어받으므로 `link()` 하나만 이깁니다(teams와 같은 방식, 코드는 graph 자체 구현). 선점 뒤에
  (프롬프트 쓰기, 어댑터, 결과 처리에서) 던지면 선점을 풉니다. 노드는 선점 전 필드로 `pending`에
  돌아가고 원장에는 `claim_failed`가 남습니다. 선점은 소유자의 pid와 boot id를 기록하고,
  `running` 노드는 그 프로세스가 죽었거나 다른 부팅에서 선점된 경우에만 회수합니다. 경과
  시간은 소유자 기록이 없는 예전 런 파일에만 씁니다. 그래서 10분 넘게 도는 살아 있는 어댑터
  런도 노드를 잃지 않고 결과가 반영됩니다. 테스트: 새 test-store(24), test-ports(13), graph
  스위트 143.
- **v1.7.2 — 스킬 문서 형식**: 스킬에 표준 `## What Claude Does / What You Do` 표를
  넣었습니다. 문서만 바뀌었고 브로커 동작 변경 없음.
- **v1.7.1 — teams 벤치가 공유 엔진에서 찾은 수정 셋**: teams의 첫 e2e 라운드
  (`teams/scripts/bench/`)가 이 엔진 코드를 실제 세션으로 돌려 유닛 스위트에 없던 결함
  셋을 쳤고, stable 벤치 런 둘도 첫 번째를 재현했습니다. (1) 자신을 `claude-opus-5[1m]`(fresh
  agent 선택기에 없는 컨텍스트 변형)로 보고한 구동 세션이 `plan`에서 `native host cannot select
  model`로 막혔습니다; 호스트 자신의 모델은 이제 정의상 선택 가능합니다. (2) 실행 기본값은
  티어 이름(`sonnet`), 호스트는 ID(`claude-sonnet-5`)를 선언하는데 검사는 문자열을 비교해서,
  모든 `implement` 노드가 실패 노드 0개인 채 `vendor-failure`가 될 수 있었고 출구는 두 번째
  `graph_open`뿐이었습니다. 이제 티어를 선언 목록에 대응시키고, 선언되지 않은 티어는 호스트
  모델로 돌되 라우팅 이유에 치환을 적습니다. (3) 조립 결과를 거부한 `gate:goal`은 탓한 서브골이
  재시도된 뒤 다시 판정되지 않았습니다 — 수정이 들어간 채 런이 막혔습니다; 이제 서브골 재시도가
  살아 있는 게이트들 위에 `gate:goal:N`을 열고 `report`를 그 뒤로 옮기며, 재시도 서브골의
  briefing은 목표 게이트의 이유와 gaps(그리고 재시도가 잃어버리던 실패한 test의 checks)를
  싣습니다. 테스트는 수정과 함께 포트. 벤치: 이 버전 직전의 stable이 패키지 4개 요청을 plain
  세션의 6× 비용·시간으로 9/9 완주; 같은 요청의 teams 매니저는 다른 위상(런 넷 + 매니저)
  이라 그쪽에서 따로 읽습니다.
- **v1.7.0 — 간선 타입과 확정 실패**: 의존성은 한 가지 뜻뿐이었습니다 — "성공했어야 함". 그래서
  `report`는 `gate:goal` 뒤에 매달려 있었고, 재시도 예산이 소진된 서브골 하나가 런을 영원히
  `blocked`로 남겼습니다 — 통과한 서브골의 작업은 리포트조차 안 나왔습니다. 이제 간선은 두
  종류입니다. `deps`는 데이터 의존(dep이 `done`이어야 함), `after`는 순서만 강제하는 Make의 `|`
  prerequisite(dep이 끝났으면 됨, 통과는 불필요). `report`는 goal gate에 `after`로 매달립니다.
  `graph_retry`가 예산 소진을 만나면 막다른 길을 돌려주는 대신 실패를 확정합니다: 죽은 노드의
  산출물을 데이터 간선으로 필요로 하는 모든 노드가 이유와 함께 전이적으로 `unreachable`이 되고,
  하류에서 이미 실패한 노드도 final이 되며, 순서 간선으로는 전파되지 않습니다. goal gate가
  `unreachable`이 되고 `report`가 ready가 되어, 런은 report 노드가 쓴 부분 성공 보고서와 함께
  `complete`로 끝납니다. 재시도가 남은 단순 `failed`는 아무것도 확정하지 않습니다 — 리포트가
  재시도보다 먼저 달릴 수 없습니다. 스펙은 서브골에 `after: [id]`를 줄 수 있고 `deps`와 같은
  자기참조/미존재/사이클 검사를 받습니다. `graph_retry`는 거절 시 `unreachable[]`과 다음 ready
  노드를 돌려주고, `graph_status`는 `after`를 보여주며 `unreachable`을 셉니다. 함께 고친 것: 스펙
  재시도 후 재구성된 리포트(`report:2`)가 런 전체 없이 브리핑되던 문제, critique의 `blocking` /
  `problems`가 goal gate와 report에 전달되지 않던 문제.
- **v1.6.3 — 한국어 README**: 문서만 추가됐습니다. 스킬·브로커 동작 변경 없음.
- **v1.6.2 — 런이 스스로를 보여준다**: 1.6.1은 진행 상황을 평문 라인으로 찍었습니다. 라이브 진행
  표시면(progress surface)이 있는 호스트는 이미 더 좋은 걸 갖고 있고, 그래프 런은 정확히 그
  표시면이 원하는 모양입니다. 이제 스킬이 노드 그래프를 호스트의 태스크 목록으로 미러링합니다 —
  준비된 노드마다 태스크 하나, 디스패치 시 `in_progress`, 판정 시 `completed` — 표시면이 없는
  호스트를 위해 평문 라인은 폴백으로 남습니다. 어느 쪽이든 어휘는 똑같이 작고(`node_id`,
  벤더/모델, 상태, 짧은 `reason`), 규칙도 그대로입니다: **판정에서 쓸 수 없는 줄은 쓰지 않는다.**
- **v1.6.1 — 진행 중 보고, 그리고 report 노드가 앉을 자리**: 1.6.0은 `report`를 상대 벤더로
  라우팅해 놓고도 드라이버의 출력 템플릿이 런을 서술하게 남겨뒀습니다. 그래서 그래프 노드의
  페이로드가 갈 곳이 없고, 컨텍스트 압박을 받는 드라이버는 조용히 다시 서술하게 됐어요. 이제
  템플릿이 그 노드를 그대로 옮기는 `### Report` 섹션으로 끝나고, 런의 진술은 report 노드가
  쓴다고 mandate에 명시했습니다. 루프는 노드마다 한 줄(`node_id`, 벤더/모델, 상태, 짧은 이유)을
  찍어 긴 런이 도는 동안에도 보이게 하고, 그 줄은 드라이버가 이미 들고 있는 판정에서만 씁니다 —
  페이로드를 열어서 쓰지 않아요. `references/`와 다시 벌어졌던 중복도 정리했습니다. QA:
  Usefulness/Authoring/Output-Quality PASS, MCP NONE, Weight OK, eval delta **+0.42**
  (12/12 vs 7/12)로 기준선 +0.375 상회. 그리고 드라이버에게 브로커가 동시 `implement` 노드를
  직렬화해 주지 않는다는 사실을 분명히 알립니다 — `readyNodes`는 의존성이 채워진 노드를 전부
  돌려주므로, 그중 둘을 한 워크트리에서 떼어놓는 건 호출자 몫입니다.
- **v1.6.0 — 리포트는 상대가 쓰고, 진행 상황은 물어볼 수 있다**: `report`가 런을 구동하지 *않은*
  벤더로 라우팅됩니다. 런의 자기 진술을 그 런의 드라이버가 쓰지 않게 하려는 거고, 여전히 추론
  작업(읽기 전용 샌드박스, 호스트로 폴백하면 `host_model`)입니다. `graph_status`는 이제 `run_id`
  없이도 호출됩니다: 디렉터리의 모든 런을 상태·카운트와 함께 나열하고, 지금 돌고 있는 노드의
  벤더·경과 초, 마지막으로 끝난 노드까지 보여줘요. id를 잃은 리드나 옆에서 들여다보는 두 번째
  운영자도 트랜스크립트 없이 런을 찾을 수 있습니다. 1.5.7에서 첫 완전 크로스벤더 E2E가 8/8로
  완료됐고, Codex가 `danger-full-access`에서 구현·테스트하며 `changed_files_verified: true`를
  받았습니다.
- **v1.5.7 — 정직한 절대 경로, 옵트인 풀 액세스**: 워크트리 대조가 실행자의 절대 경로
  `changed_files` 주장을 git의 상대 경로 출력과 비교해서, 브리핑에 적힌 경로를 그대로 쓴 정직한
  노드를 전부 실패시켰습니다. Claude는 Codex처럼 런 단위 옵트인으로 `danger-full-access`
  (`--permission-mode bypassPermissions`)를 얻었고, 기본값은 그대로 프로젝트 권한 설정을 따릅니다.
- **v1.5.6 — eval이 잡아낸 두 구멍 닫기**: blocked mandate가 게이트를 넘어가는 걸 "하는 것"만이
  아니라 "제안하는 것"까지 금지하고, `isolated: true`는 유저가 원한다고 말한 게 아니라 실제
  워크트리를 요구합니다.
- **v1.5.5 — orchestrate QA 후속**: 루프가 `cwd`를 실어 재시작한 클라이언트도 런을 찾을 수 있고,
  weight 체크가 찾아낸 마지막 중복이 사라졌습니다(브리핑 규칙과 랭킹 문장은 `references/`에만).
- **v1.5.4 — orchestrate QA 통과**: 스킬이 self 노드 디스패치 계약(반환된 모델의 fresh 에이전트,
  브리핑 경로만, JSON 그대로 중계)을 명시하고, 준비된 self 노드를 벤더 노드에서 블로킹하기 전에
  팬아웃하며, 판단을 가르는 규칙을 Standing Mandates로 올리고, `references/`와 중복된 산문을
  버리고, 트리거 문구를 이름으로 답니다.
- **v1.5.3 — orchestrate 스킬 분할**: 라우팅 상세, 핸드오프 의무, 용량 복구가
  `skills/orchestrate/references/`로 이동했고, 스킬은 루프·mandate·판정 계약을 유지합니다
  (275 -> 186줄).
- **v1.5.2 — 원자적 용량 리셋**: 어차피 거절될 `graph_retry`가 용량 제외를 먼저 지우는 일이
  없어졌고, 평범한 프로브 실패가 용량 제외로 세탁되지 않습니다.
- **v1.5.1 — 프로브 시점 용량 판정**: 사용량 한도로 거절된 준비 프로브를 "고장난 벤더"가 아니라
  "소진된 용량"으로 분류해 런에 기록하고, 중단된 노드를 지목할 필요 없이
  `graph_retry({reset_capacity:true})`로 해제합니다.
- **v1.5.0 — 자동 할당과 용량 복구**: 균형 라우팅이 추론은 구동 호스트에 두고, Implement/Test는
  반대 벤더의 효율 모델을 선호합니다. Claude용 fresh-session CLI 어댑터가 추가됐고,
  Fable/Astra는 상속 기본값에서 제외됩니다(명시 요청은 계속 지원). 사용량 한도로 중단되면
  체크포인트와 부분 파일을 유지한 뒤 사용 가능한 다른 벤더로 라우팅합니다. 토큰·비용·턴 상한은
  새로 부과하지 않습니다.
- **v1.4.0 — 호스트 중립 오케스트레이션 계약**: 역할마다 fresh context, 공유 태스크 디렉터리와
  영속 핸드오프, 태스크 범위로 자른 Implement/Test 입력, SetGoal/QualityGate 재시도가 스킬의
  명시 요구사항이 됐습니다. 두 AI 실행자가 모두 가용하면 요청자 정체성이 아니라 태스크 적합도와
  관측된 비용으로 라우팅합니다. 이 릴리스는 브로커가 아니라 지침을 바꿉니다.
- **v1.3.0 — 현재 세션 실행**: `graph:orchestrate`가 모든 스테이지에서 활성 Codex/Claude 세션과
  그 네이티브 도구·현재 모델을 기본으로 씁니다. 외부 벤더 라우팅은 선택이며, Codex CLI나 고정
  모델이 필수가 아닙니다.
- **v1.2.0 — Claude/Codex 혼합 오케스트레이션**: 추론·게이트·리포트는 Claude 세션에 두고
  implement/test는 Codex를 요구합니다. 노드가 선택한 모델이 Codex 준비 프로브에도 전달되고
  모델 단위로 캐시되므로, 전역 기본값이 잘못돼 있어도 모델을 명시한 런이 거절되지 않습니다.
- **v1.1.1 — `graph:orchestrate`가 Codex 우선**: 평범한 스킬 구동 런이
  `vendor: "auto", candidates: ["codex"]`로 열리므로 준비 프로브를 통과하면 번들 어댑터가 실제로
  쓰이고, 불가하면 눈에 보이게 `self`로 내려갑니다.
- **v1.1.0 — 스테이지별 라우팅**: `graph_open`이 `model`(런 기본값)과 `policy`(스테이지 이름 +
  선택적 `gate:goal`로 키를 잡는 오버라이드 맵)를 받습니다. 각 항목은 `vendor`, `candidates`,
  `sandbox`, `model`을 설정할 수 있어 "추론은 강한 모델, 실행은 이 호스트에서 실제로 쓸 수 있는
  쪽"이라는 하네스 계약을 그대로 표현합니다. `graph_next`가 준비된 노드마다 선택된 `model`을
  보고하고, 명시 `graph_run({model})`은 그 한 번의 호출에서 여전히 이깁니다.
- **v1.0.1 — 안정선. 기본 벤더 없음**: `vendor: "auto"`가 등록된 모든 벤더를 후보로 넣지 않습니다.
  후보 목록은 기본이 비어 있어, 이름을 대지 않은 런은 기존 경로대로 `self`로 내려갑니다.
- v1.0.0 — 임시 `broker` 플러그인 이름에서 그래프 엔지니어링 MCP를 빼내고 라이프사이클과 실행을
  분리했습니다: `graph:install`이 연결·검증을, `graph:orchestrate`가 그래프 구동을 맡습니다. 엔진
  코드와 온디스크 런 포맷은 기존 구현 그대로입니다.

## 도구

| 도구 | 목적 |
|---|---|
| `graph_open` | 날 요청을 그대로 던지면, 브로커가 디스크 위에 노드 그래프로 흐름을 세웁니다 |
| `graph_next` | 어떤 노드가 준비됐고 각각 어떻게 라우팅됐는지 묻습니다 |
| `graph_run` | 라우팅된 벤더가 노드 하나를 실행합니다. **블로킹**이며 한 줄 판정을 돌려줍니다 |
| `graph_submit` | 오케스트레이터가 직접 실행한 노드를 기록합니다. 판정은 동일하게 받습니다 |
| `graph_retry` | 거절 피드백을 실어 새 시도를 엽니다 — 서브골 하나, 또는 스펙 자체. 예산 소진 시 실패를 확정하고 `unreachable[]`과 ready가 된 `report`를 돌려줍니다 |
| `graph_status` | 압축된 런 상태. `run_id`를 빼면 디렉터리의 모든 런과 지금 돌고 있는 것까지, `full:true`는 한 번에 노드 하나만 |

## 오케스트레이터는 페이로드를 들지 않는다

goal-spec, 서브골 수용 기준, 상류 핸드오프, 직전 거절 피드백, 변경 파일 목록, 증거는 전부 디스크의
그래프에 남습니다. 도구는 `{node_id, stage, vendor, state, stage_ok}`와 짧은 이유만 돌려줘요.
여기서 두 가지가 따라옵니다:

- **`setgoal`은 브로커 안에서 그래프를 확장합니다.** 거기서 만든 스펙은 호출자를 통과하지 않고,
  서브골별 implement/test/gate 노드와 그 의존성은 서버 쪽에서 파생됩니다.
- **모든 노드 프롬프트는 브로커가 그래프 상태로 조립합니다.** `graph_run`은 프롬프트를 받지
  않습니다 — 의도적으로 넘길 수 없습니다.

이게 긴 루프를 가능하게 하는 조건입니다. 노드 결과가 오케스트레이터 컨텍스트에 쌓이면, 재시도가
있는 그래프는 컨텍스트를 태우고 작업보다 루프가 먼저 죽습니다.

## 그래프

`plan -> setgoal -> critique`, 이후 서브골마다 `implement -> test -> gate`, 서브골 의존성은 gate
노드에 매핑, 마지막에 `gate:goal:1 -> report`.

간선은 두 종류입니다. `deps`는 **데이터 의존**: 노드가 dep의 산출물을 소비하므로 dep이 `done`이어야
합니다. `after`는 **순서만** 강제합니다 — Make의 `|` prerequisite: dep이 끝나기 전엔 시작하지 않되,
dep이 통과했을 필요는 없습니다. `report`는 goal gate에 `after`로 매달리고, 그래서 실패의 보고서를
쓸 수 있습니다. 스펙은 서브골에 `deps`와 나란히 `after: ["U1"]`을 줄 수 있습니다.

실패는 정확히 한 지점에서 **확정**됩니다: `graph_retry`가 재시도 예산 소진을 만났을 때. 그 전까지
`failed` 노드는 곧 있을 재시도이고, 하류의 어떤 것도 포기되지 않습니다. 확정되면 죽은 노드를 데이터
간선으로 필요로 하던 모든 노드가 이유와 함께 전이적으로 `unreachable`이 됩니다(`unreachable:
gate:U1:2 is unreachable`). 하류에서 이미 실패한 노드도 final이 되고, 순서 간선으로는 전파되지
않습니다. goal gate가 `unreachable`이 되고 `report`가 ready가 되어, 런은 무엇이 나갔고 무엇이 안
나갔는지 적은 리포트와 함께 `complete`로 끝납니다. report 노드가 아예 없는 런 — setgoal이 스펙을
끝내 못 만든 경우 — 만 여전히 `blocked`로 끝납니다.

거절된 서브골은 재실행 노드가 아니라 **새 시도**를 받습니다. 실패한 시도는 증거로 그래프에 남고,
아직 대기 중이던 노드는 `skipped`로 은퇴하며, 옛 gate를 기다리던 것들은 새 gate로 재배선됩니다.

**critique**가 스펙을 거절하면 서브골 하나를 다시 하는 건 아무것도 고치지 못합니다 — 분해 자체가
의심 대상이니까요. `subgoal_id` 없는 `graph_retry`는 critique가 지적한 문제를 피드백으로 실어
`setgoal`과 `critique`를 다시 열고, 거절된 스펙이 만든 서브골 그래프를 은퇴시킵니다. 재구성된
그래프는 살아있는 critique 노드에 매달립니다.

판정 노드는 `stage_ok: true`로도 실패할 수 있습니다. 거기서 `stage_ok`는 "판정 작업 자체가
돌아갔다"는 뜻이고, 판정 결과는 `accept` / `verified` / `sound`입니다. `stage_ok`만 읽은 탓에
거절된 서브골이 통과한 것처럼 하류로 흘러 게이트가 장식이 된 적이 있습니다. `graph_run`과
`graph_submit`은 의존성이 안 채워진 노드, 이미 끝난 노드, 존재하지 않는 노드를 거부합니다 —
순서는 권고가 아니라 강제입니다.

## 라우팅

`vendor: "auto"`(기본)는 후보를 순서대로 시도하고 `self`로 폴백합니다. 맨몸 직접 호출은 후보가
없습니다. `graph:orchestrate`는 대신
`vendor: "auto", allocation: "balanced", host_vendor, host_model, native_models`로 엽니다.
추론은 구동 AI/모델을 선호하고, Implement/Test는 반대 벤더의 Claude `sonnet` 또는 Codex
`gpt-5.6-sol`을 선호합니다. 한 벤더만 가용하면 fresh context와 선택 가능한 모델로 두 역할을 다
채울 수 있습니다. Fable/Astra는 구동 세션에서 자동 상속되지 않고 명시 모델 요청이 필요합니다.
호스트는 자기 네이티브 모델 능력을 정직하게 선언해야 합니다. Codex 세션은 중첩 Codex CLI 대신
네이티브 에이전트를 쓰고, 외부 벤더는 준비 프로브를 통과해야 합니다.

균형 랭킹은 스테이지 선호도, 배정/실행 중인 작업량, 완료 수, 실행 오류를 봅니다. 학습된 성능이나
비용 예측이 아니라 결정론적 휴리스틱입니다. 명시 정책이 이를 덮어씁니다. 토큰·비용 상한은
추가하지 않습니다. 리드는 범위가 잘린 산출물 경로를 넘기고 압축된 결과를 제출할 뿐, 모든 역할을
자기 대화 안에서 수행하지 않습니다. 한 태스크의 Implement/Test/Gate는 같은 작업 디렉터리와 코드
스냅샷을 공유합니다. 라우팅·산출물·재시도 계약과 브로커의 현재 강제 한계는
`skills/orchestrate/SKILL.md`를 보세요.

**이름을 지목한** 벤더는 폴백하지 않습니다 — 노드가 벤더별 프로브 이유와 함께
`vendor-failure`를 돌려줍니다. 누가 작업했는지 증명해야 하는 런이면 벤더를 지목하세요. 조용한
격하가 바로 그래프가 그 부분을 거짓말하게 만드는 경로입니다.

`vendor`, `model`, `candidates`, `sandbox`는 런 기본값을 정하고, `policy`가 **스테이지별로**
덮어씁니다. 키는 스테이지 이름(`plan`, `setgoal`, `critique`, `implement`, `test`, `gate`,
`report`)과 선택적 `gate:goal`입니다. 스테이지 항목이 런 설정을 이기고, 항목이 없는 스테이지는
상속하며, `graph_next`가 준비된 노드마다 선택된 `model`을 보고합니다. 선택된 모델은 준비
프로브에도 전달되므로 프로브와 실제 노드가 서로 다른 Codex 모델을 시험하는 사고가 없습니다.

추론 노드(plan, setgoal, critique, gate, report)는 읽기 전용 샌드박스로 라우팅됩니다. 내용으로
판정되니 대조할 파일 주장이 없습니다.

## 판정

브로커는 `stage_ok`를 **낮출** 수만 있고 올리지 못합니다. 주장된 `changed_files`는 `git status`와
대조됩니다:

- `isolated: true`(호출자가 사설 워크트리를 단언) -> `changed_files_verified`가 `true`/`false`.
- 공유 워크트리 -> 주장이 *반박*되지 않는 한 `null`. "귀속 불가"는 통과도 실패도 아닙니다.
- git 없음 -> `change_attribution: "no-git"`, 검증은 `null`.

워크트리에 나타나지 않는 주장 파일은 누가 보고했든(벤더든 오케스트레이터든) 노드를 실패시킵니다.

## 벤더

벤더는 어댑터 CLI 계약을 만족하는 무엇이든 됩니다:

```
<cmd> --detect  --cwd DIR --sandbox MODE --output FILE
<cmd> --stage implement|test --cwd DIR --prompt-file F --events-output F
      --output F --sandbox MODE [--isolated] [--add-dir DIR] [--model M]
```

실행 스테이지는 exit 0 **과** 리포트의 `stage_ok === true`를 함께 요구합니다. `codex`와 `claude`는
내장입니다(`adapters/codex-exec-adapter.mjs`, `adapters/claude-exec-adapter.mjs`). Claude는 resume
이나 세션 영속 없이 print 모드를 씁니다. 그래프로 재진입하지 않도록 MCP 상속을 끄고, 프로젝트
권한은 유지하며, 권한 검사를 우회하지 않습니다. 읽기 전용 프로필은 Read/Glob/Grep만 노출하고,
workspace-write는 기존 권한 범위에서 편집과 Bash 도구를 더합니다. 이건 OS 파일시스템 샌드박스가
아닙니다. 권한 거부된 작업은 눈에 보이게 실패합니다. CLI 플래그는
[Claude CLI 레퍼런스](https://code.claude.com/docs/en/cli-reference)를 따릅니다. 프로젝트별
추가는 `.claude/broker-vendors.json`에, 또는 `BROKER_VENDORS`로 레지스트리 파일을 가리키세요:

```json
{
  "myvendor": {
    "command": "node",
    "args": ["/abs/path/to/adapter.mjs"],
    "sandboxes": ["workspace-write"],
    "default_sandbox": "workspace-write",
    "requires_binary": "myvendor-cli"
  }
}
```

준비 확인은 버전 체크가 아니라 **실제 쓰기 프로브**입니다. 어떤 샌드박스는 시작하고, 런을
받아들이고, 아무것도 쓰지 않은 채 exit 0으로 끝나요. 프로브는 임시 파일을 만들고 파일시스템을
직접 확인합니다.

## 용량 복구

균형 런은 사용량 한도 오류를 작업 실패와 구분합니다 — 실행 시점과 준비 프로브 시점 모두에서요.
어댑터마다 그 메시지를 묻어두는 깊이가 달라서 프로브는 리포트 전체를 뒤집니다. 용량 소진으로
거절된 벤더는 "고장"이 아니라 "소진"으로 런에 기록됩니다. 쿼터 중단은 체크포인트, 원본
리포트/로그 경로, 작업 트리를 보존하고, 해당 런에서 그 벤더를 제외한 뒤 노드를 다른 가용 실행자가
집을 수 있게 준비 상태로 만듭니다. 다음 세션은 같은 목표 아래 체크포인트와 현재 파일을 확인하고
이어갑니다. 산출물에서 작업을 재개하는 것이고, 벤더 대화가 호환되는 게 아닙니다.

네이티브 에이전트라면 `stage_ok:false, failure_kind:"quota"`와 가진 증거를 제출하고 `graph_next`로
폴백을 받으세요. 모든 후보가 소진되면 런은 blocked로 보고합니다. 용량이 돌아온 뒤
`graph_retry({run_id,cwd,reset_capacity:true})`를 쓰고, 특정 중단 노드를 다시 열어야 하면
`node_id`를 더하세요. 외부 호출마다 자기 출력 디렉터리를 가집니다. 영속 상태는 MCP 재시작을
견디므로, 재연결할 때 `run_id`와 함께 원래 `cwd`를 주세요. 자동 워크트리 롤백은 없고, 부분 작업이
검증된 완료로 취급되는 일도 없습니다.

## 원장

각 노드의 `cwd` 아래:

- `.harness-run/broker/ledger.jsonl` — append-only 히스토리
- `.harness-run/broker/open-nodes.json` — PreToolUse 훅이 읽을 수 있는 스냅샷

하네스 게이트는 윈도 안에 열린 노드가 있으면 engagement로 봅니다. 원장은 증거이지 의존성이
아닙니다 — 쓰기 실패가 노드를 실패시키는 일은 없고, 원장이 없거나 낡거나 깨졌으면 그냥
engagement가 아닌 것으로 처리됩니다.

## Mod (Claude Code 라이브 UI)

graph는 작은 mod를 함께 제공합니다. graph 엔진의 진행 중인 실행을 보여 주는 패널입니다. 얼리 액세스이며 선택 사항입니다. 브로커는 mod 없이도 동작합니다. mod는 읽기 전용이라 실행 파일에 절대 쓰지 않습니다.

**버전.** 모듈은 Claude Code 2.1.292 이상에서 로드됩니다. 모듈 API는 얼리 액세스라 릴리스 사이에 바뀔 수 있습니다. 더 오래된 빌드는 모듈을 건너뛰며 브로커, 훅, CLI는 그대로 동작합니다. 설치된 플러그인에 모듈이 켜져 있지 않다는 메시지가 나오면 `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`을 설정하세요.

| 실행 환경 | Mod |
|---|---|
| 대화형 터미널 | 켜짐 |
| 데스크톱 앱, Code 탭 | 켜짐 |
| `claude -p`와 헤드리스 어댑터 | 꺼짐(UI 표면 없음) |
| Codex, 또는 플러그인 없음 | 해당 없음, 잃는 것 없음 |

**기능**

- **밴드.** 프롬프트 위 한 줄 밴드가 지금 가장 사람을 필요로 하는 실행을 따라갑니다: 상태 기호, 실행 id, 마지막 단계, 경과 시간, 비용, 열린 실행이 더 있으면 `+n`, 그리고 `[ 열기 ]` 버튼. 막히거나 멈춘 실행은 `⚑`를 유지합니다.

  ![band](docs/images/band.png)
  실행이 사람을 기다릴 때(라우팅 막힘)의 밴드, 관문 막대 `▱▱▱ 0/2` 포함: 묻기 전에 이미 떠 있고, `[ 열기 ]`로 패널이 열립니다. 모든 표면에서 항상 텍스트 한 줄입니다.
- **`/graph-status`**가 패널을 엽니다(밴드의 `[ 열기 ]`도 같음). 같은 명령을 다시 치거나 Esc, `q`를 누르면 닫힙니다. 탭은 흐름과 상세입니다(키 `1`-`2`). 실행이 둘 이상이면 `[`와 `]`(또는 `이전`, `다음` 버튼)로 오가고, `[`나 `]`를 누른 뒤 `/graph-status`를 쳐도 닫힙니다.
  - **흐름**은 실행의 요청, **지금**과 **마지막** 단계, 서브골마다 한 줄을 보여 줍니다: 구현·테스트·관문을 아이콘으로, 시도 번호, 에이전트, 걸린 시간. 반려된 시도는 이유와 함께 그 줄 아래에 놓입니다.
  - **상세**는 재시도를 포함해 돈 모든 노드를 나열합니다: 에이전트, 전달된 피드백, 실패한 노드는 실패 이유.

  ![pane](docs/images/pane.png)
  두 번째 시도 중인 실행의 흐름 탭(가상 데이터): 카드에 관문 진행, 막대, 경과 시간, 비용, 레인 줄, 시간 스파크라인이 있고, Raster 줄이 흐름 차트이며, 서브골 상자가 어느 노드가 일하는지와 첫 시도가 왜 돌려보내졌는지를 알려 줍니다. 터미널은 흐름을 Raster로, 데스크톱·모바일·vscode는 같은 카드 위에 Svg 흐름 그래프를 그리고, 둘 다 없는 표면은 텍스트 카드만 둡니다.

  ![pane-110](docs/images/pane-110.png)
  같은 패널을 110열에서: 카드는 줄 수를 유지하고 서브골 상자만 좁아지며, 들어가지 않는 글자는 `…`로 끝납니다.

  ![pane-detail](docs/images/pane-detail.png)
  상세 탭은 한 상자에: 돈 모든 노드와 에이전트, 전달된 피드백, 관문이 실패한 이유. 모든 표면에서 텍스트이고 차트는 없습니다.
- **teams에서 넘겨받기.** `/graph-status open <실행-파일> <owner-key>`는 목록에 없는 실행 파일 하나를 열고 누구 소유인지 표시합니다.

  ![pane-tag](docs/images/pane-tag.png)
  직접 연 실행은 제목 줄에 `under E-0000aaaa/P1`이 붙어, 어느 작업에 속한 실행인지 알 수 있습니다.
- **데이터 출처.** 노드 readout `broker.mjs runs --list --json`(직접 실행해 볼 수 있는 같은 명령이고, `runs --show <파일>`은 파일 하나를 읽음)입니다. 세션 폴더의 `.harness-run/broker/runs/`에 있는 열린 실행만 나열하며, 다른 폴더(다른 worktree 포함)에서 시작한 실행은 보이지 않습니다. teams 작업이 소유한 실행은 밴드와 `[` `]` 목록에서 빠집니다. 열린 실행이 없으면 패널에 실행이 없다고 표시됩니다.
- **실행 이벤트 푸시.** 노드 판정이 실패해 재시도되는 경우(`rejected`), 재시도를 모두 쓴 실행(`failed`) 또는 라우팅이 막은 실행(`blocked`), 끝난 실행(`complete`)은 실행·노드·종류·시도별로 한 번씩 PushNotification을 보냅니다: `graph <run>: <kind> — <node> (<attempt>/<max>)`. 푸시가 전송되지 않거나(터미널을 보고 있는 경우) 실패하면 같은 줄을 토스트로 보여줍니다. 세션 시작 이전 이벤트는 보내지 않고, 진행 상황은 푸시하지 않습니다. 모드는 여전히 실행 파일을 읽기만 합니다.
- **언어.** 기본은 영어이고, Claude Code의 `language` 설정이 한국어이면 한국어로 표시됩니다.

모드는 각 실행의 결과(complete면 `pass`, failed·blocked면 `fail`, id 없음)를 상태 값 `graph.outcome`으로도 발행합니다. `trophy` 플러그인의 옵트인 집계용입니다.

## 스킬

- `install` — 기존 그래프 엔진을 복사하지 않고 연결하거나 검증합니다
- `orchestrate` — 메인 세션에서 하네스 흐름 전체를 구동합니다
