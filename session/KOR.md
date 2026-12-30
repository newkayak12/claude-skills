# session

Claude Code 세션이 남긴 것(변경한 파일, 커밋, 거부된 호출, 도구 호출 사이 가장 긴 간격)을 보여 주고, 다음 시작 때 밴드로 다시 보여 주며, 남아 있는 `claude -p` 자식 프로세스를 나열하고 안전하게 중지하며, 위험한 명령과 비밀 파일 쓰기를 가드하고, `/memo` 메모를 보관하고, `/handoff`로 만든 recap을 보관해 `/last-recap`·`/lessons`에 쓰고(켜 두면 정한 컨텍스트 %에서 그 handoff로 시작하는 새 대화로 clear: `/auto-clear`), 작업 시간과 비용을 보여 주고, 열린 세션 전부를 `/board` 한 화면에(각 세션의 harness·graph·teams 실행과 함께) 보여 주며, main이 바뀌면 같은 저장소의 다른 세션에 알리고, 모델 없이 Agent를 호출하면 경고하며, 끝나지 않은 에이전트를 `/reap`으로 중지합니다. 버전 `0.11.0`. Claude Code 2.1.292 이상(hooks 모듈)이 필요합니다. 이 마켓플레이스의 다른 것은 필요 없습니다.

## 설치
```
/plugin install session@newkayak12-claude-skills
```

> **trophy 함께 설치.** 이 버전부터 이 플러그인을 설치하거나 업데이트한 뒤 첫 대화형 세션에서, trophy가 없으면 [trophy](../trophy/KOR.md)(업적)를 user 범위로 한 번 설치합니다. 동의하기 전에는 아무것도 보내지 않으며, trophy를 지우면 다시 설치하지 않습니다. 미리 거부하려면: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. `sh`가 필요합니다(sh가 없는 Windows는 해당 없음).

## /session
`/session`은 두 개의 보기가 있는 패널 하나를 엽니다. 버튼 또는 `1` / `2` 키로 전환합니다.
- **Retro `[1]`**: 이 세션에서 Claude가 수정하거나 쓴 파일(`git diff --numstat`의 `+추가 -삭제` 포함), 만든 커밋(해시와 제목), 거부된 도구 호출(도구와 이유), 한 턴 안에서 도구 호출 사이 가장 긴 간격.
- **Orphans `[2]`**: 이 세션 아래에서 아직 실행 중인 `claude -p` 자식 프로세스를 한 줄씩 표시합니다. pid, 명령, 경과 시간, `[stop]`. 백그라운드 셸과 서브에이전트는 `/tasks`를 안내하는 한 줄만 있고, 이 플러그인은 나열하지 않습니다. 변경 내용 전체는 `/diff`로 보세요.

`/session retro`는 Retro 보기를 엽니다. 이 세션에서 아직 아무 일도 없으면 지난 세션이 남긴 요약을 보여 줍니다.

![retro-pane](docs/images/retro-pane.png)
*190열의 Retro(가상의 저장소): 개수와 간격 스파크라인이 든 색 입힌 카드, 그 아래 파일·커밋·거부된 호출이 각각 흐린 상자로 나옵니다. 턴이 끝난 뒤 이 세션이 무엇을 바꿨는지 볼 때, 또는 밴드의 `[Retro]`로 엽니다.*

![retro-pane-110](docs/images/retro-pane-110.png)
*같은 보기를 110열에서: 스파크라인이 따로 한 줄로 내려가고 긴 글은 `…`로 끝납니다.*

### 표면별 차트
Retro, 보드의 Sessions·Today 탭, `/session-denials`, `/memo`는 텍스트 카드 위에 차트를 그립니다. 표면에 따라 다릅니다. 데스크톱·모바일·vscode는 **Svg**, 터미널은 pane 본문이 40열 이상이고 행이 충분하면(카드 행 수 + 15) **Raster**를 받고, 그보다 좁거나 둘 다 지원하지 않는 호스트에서는 텍스트 카드만 나옵니다. 카드와 행은 모든 표면에서 같고 버튼·키·명령도 달라지지 않습니다. `/reap-list` pane과 그 결과는 어느 표면에서나 Box/Text 그대로입니다.

## Retro 밴드
세션이 끝나면 요약이 저장됩니다(`claude -p` 실행도 포함). 다음 인터랙티브 시작 때 프롬프트 위에 한 줄이 나옵니다. `last session: 4 files, 2 commits, 1 denied, longest gap 6m12s`, 그리고 `[Retro]`, `[dismiss]` 버튼. dismiss하면 저장된 요약이 삭제됩니다. 저장소에는 아무것도 쓰지 않습니다.

## 자식 프로세스 안전 중지
`[stop]`은 다음 확인을 거쳐 프로세스 하나에 `SIGTERM` 하나만 보냅니다.
1. 새 프로세스 표를 읽습니다. pid가 여전히 이 세션 프로세스 아래에 있어야 하고, 세션 자신이나 그 조상이면 안 됩니다.
2. 명령과 시작 시각이 방금 본 것과 같아야 합니다(재사용된 pid는 거부).
3. 전체 명령이 보이는 확인 창에서 승인합니다.
4. 신호 직전에 확인을 한 번 더 합니다.

`kill -9`, 프로세스 그룹, 패턴 kill, "전체 중지"는 없습니다. 거부되면 토스트만 보이고 아무것도 보내지 않으며, 이미 끝난 프로세스는 행만 지워집니다.

래퍼 셸과 그 `claude -p` 자식은 한 행으로 보이며, `[stop]`은 안쪽 `claude -p`를 대상으로 합니다.

## 상태줄
플러그인은 상태줄을 하나 씁니다. 이 세션에 끝나지 않은 에이전트가 있으면 `⧗ N agent(s) · /reap`, 자식이 살아 있으면 `⧗ N claude -p child(ren) running`(둘 다 턴이 끝날 때마다 갱신), 가드가 무언가를 거부하면 그 즉시 `guard: N denied`를 표시합니다. 해당하는 부분은 작업 뒤, 비용 앞에 ` · `로 이어 붙입니다. 모두 비었을 때만 지워지며, 헤드리스 실행에서는 아무것도 표시하지 않습니다.

![status-line](docs/images/status-line.png)
*가드가 `.env` 쓰기를 거부한 뒤의 상태줄: `guard: 1 denied · $0.11 · seven_day 35%`.*

![orphan-count](docs/images/orphan-count.png)
*백그라운드로 띄운 `claude -p` 자식: `⧗ 1 claude -p child(ren) running`.*

## 상태줄 명령
Claude Code가 사용자 단계 플러그인의 `settings.read` 이벤트를 받아들이는 환경에서는, 플러그인이 한 줄을 출력하는 `statusLine` 명령을 추가합니다. 순서는 모델(청록), 시간(노랑), 브랜치(자홍), 컨텍스트 %(파랑), 5h / 7d 사용 한도(초록)입니다. 이식해 온 기준 셸 스크립트와 같은 출력입니다.

- 어떤 설정 계층에서도 `statusLine`을 지정하지 않았을 때만 추가됩니다. 직접 지정한 `statusLine`이 항상 우선합니다.
- 끄려면 `/config`에서 `status_line`을 끄거나, 직접 `statusLine`을 지정합니다.
- 훅이 동작하지 않는 환경(한계 참고)에서는 `/session:statusline`을 실행합니다. 상태줄 스크립트를 플러그인 데이터 디렉터리의 고정된 위치로 복사하고, 사용자 `settings.json`에 `node "<데이터 디렉터리>/statusline/statusline.mjs"`를 실행하는 `statusLine` 항목 하나를 씁니다. 먼저 설정 파일 경로, 데이터 디렉터리, 현재 `statusLine`을 보여 줍니다.
- 이 명령은 사용자 단계 `settings.json`에 쓰므로, 프로젝트·로컬·관리 설정의 `statusLine`이 여전히 이 항목보다 우선합니다.
- `/session:statusline off`는 이 명령이 쓴 항목과 복사해 둔 스크립트만 지웁니다. 직접 지정한 `statusLine`은 그대로 둡니다. `/session:statusline show`는 현재 상태만 보여 줍니다.
- 직접 지정한 `statusLine`은 묻지 않고 바꾸지 않습니다. 명령이 멈춰서 물어보고, 예라고 답한 뒤에만 `on --replace`를 실행합니다. 이때 이전 값을 먼저 데이터 디렉터리의 `statusline/previous.json`에 저장합니다. `off`는 이를 되돌리지 않으며, 파일은 그대로 남으므로 직접 복사해 넣어야 합니다.
- 플러그인을 업데이트해도 복사본은 바뀌지 않으므로 `/session:statusline`을 다시 실행해 갱신합니다. 플러그인을 삭제하기 전에 `/session:statusline off`를 실행하세요. 그러지 않으면 항목이 복사해 둔 스크립트를 계속 가리킵니다.
- 미확인: `/config` 토글이 즉시 반영되는지, 재시작이 필요한지.

## 가드
Bash 명령이나 Write/Edit가 실행되기 전에 몇 가지 규칙으로 검사해 먼저 묻습니다(모드에 따라 막기만 하기도 합니다). 모든 저장소에서 동작하며 bypass-permissions 세션도 포함합니다.

![guard-ask](docs/images/guard-ask.png)
*`hard-reset` 규칙: `git reset --hard HEAD` 전에 Run / Cancel을 묻습니다.*

![guard-toast](docs/images/guard-toast.png)
*`secret-write` 질문에 Cancel: toast와 모델이 돌려받는 이유.*

### 규칙
| 규칙 | 걸리는 경우 | 기본 |
|---|---|---|
| `recursive-delete` | 재귀+강제 플래그의 `rm`이 `/`, `~`, `$HOME`, 저장소 루트, cwd의 상위, 또는 그 glob을 가리킬 때 | 확인 |
| `force-push-protected` | `main`, `master`, `trunk`, 원격 기본 브랜치, `guard_extra_protected_branches`에 대한 `-f`, `--force`, `--force-with-lease`, `+branch` refspec의 `git push`. 옵션 없는 force push는 현재 브랜치가 보호 대상일 때 해당 | 확인 |
| `hard-reset` | `git reset --hard`, `git clean -f`(`-n` 제외) | 확인 |
| `worktree-dirty-remove` | 커밋 안 된 변경이 있는 워크트리에 `git worktree remove --force` | 차단 |
| `secret-write` | `.env`(`.env.example` 제외), `*.pem`, `*.key`, `id_rsa` 등, `.aws`·`.ssh` 등 아래 자격 증명, 또는 `guard_secret_paths`에 대한 Write/Edit | 확인 |
| `running-script` | 지금 실행 중인 프로세스가 있는 `.sh` 파일에 대한 Write/Edit | 차단 |

명령을 먼저 나눠서 검사하므로 `cd x && rm -rf /`는 잡히고, `grep -r "rm -rf" .`나 `rm -rf node_modules`는 잡히지 않습니다. 해석할 수 없는 명령은 통과합니다.

### 모드
`/config`에서 `guard_mode`를 설정합니다.
- `confirm`(기본): 확인 규칙은 `Run` / `Cancel`을 보여 주고, 차단 규칙은 이유와 함께 거부합니다.
- `deny`: 확인 규칙도 묻지 않고 거부합니다.
- `off`: 아무것도 검사하지 않습니다. 탈출구입니다.

bypass는 네이티브 프롬프트가 없다는 뜻이지 안전망이 없다는 뜻이 아닙니다. bypass에서도 가드는 묻습니다. 헤드리스(`claude -p`)에는 물어볼 사람이 없으므로 모든 규칙을 통과시키고 아무것도 기록하지 않습니다.

### 다루지 않는 것
샌드박스가 아닙니다. `python -c`, `find -delete`, `dd`, 셸 alias, 같은 일을 하는 스크립트는 검사하지 않습니다. 비밀 파일은 경로로만 판단하며 쓰는 내용은 읽지 않습니다.

### 거부 로그
`/session-denials`는 거부된 호출 패널을 최신순으로 열며, 머리줄에 가드 모드와 중지된 횟수가 나옵니다(`confirm mode · 6 stopped`). 중지된 호출 하나가 한 행입니다. 로컬 시각(HH:MM), 도구, 호출 내용, 막은 규칙, 출처, 그리고 `/permissions`에 넣을 규칙을 보여 주는 `copy` 버튼이 순서대로 나옵니다. 출처는 단어보다 먼저 표시와 색으로 읽힙니다. `✘`(빨강) `guard`, `○`(흐림) `declined`, `●`(주황) `native`. 패널보다 긴 호출은 `…`으로 잘립니다. Esc, `q`, 또는 `/session-denials`를 다시 치면 닫힙니다. 항목에는 도구, 가린 호출(토큰, `NAME=value`, URL 비밀번호는 마스킹. 파일 호출은 경로만 저장), 이유, 가드의 규칙 id, 출처가 들어갑니다. 플러그인 저장소에 최근 200개까지 보관하며 저장소에는 아무것도 쓰지 않습니다. `log_enabled`로 끌 수 있습니다. 가드가 본 네이티브 권한 거부도 기록하지만, 네이티브 대화상자에서 직접 누른 "No"는 기록하지 않습니다.

![denials-pane](docs/images/denials-pane.png)
*`/session-denials`: 중지된 호출 8건, 한 행에 하나씩 최신순이고 머리줄의 막대가 출처(guard, native, declined)별로 나눠 보여 줍니다. 토스트가 뜨거나 호출이 거부된 뒤에 무엇이, 언제, 어떤 규칙과 출처로 중지됐는지 알려 주고, `copy`는 허용할 규칙을 보여 줍니다.*

## 메모
`/memo`는 다음 프롬프트에 함께 실리는 짧은 메모를 보관해, `/compact`나 `/clear` 뒤에도 모델이 다시 보게 합니다.

### 명령
| 명령 | 동작 |
|---|---|
| `/memo` | Memo 패널을 엽니다. 머리줄에 메모 수, 한도 대비 크기(`<n>/1200 chars`), 메모가 이 대화와 함께 마지막으로 나간 시각(첫 전송 전에는 `—`)이 나오고, 그 아래 한 줄에 메모 하나씩 번호, 범위 배지(`global` 또는 `project`), 본문, 나이(`today`, `2d`)가 오른쪽 끝 열에 나오고, 14일이 되면 나이가 노란색으로 바뀝니다(`CLAUDE.md`로 옮기라는 힌트). 긴 본문은 `…`으로 잘리고, `+N not sent`는 한도 때문에 빠진 저장된 메모 수입니다. Esc, `q`, 또는 `/memo`를 다시 치면 닫힙니다 |
| `/memo add [--global] <text>` | 메모 추가(기본은 프로젝트) |
| `/memo list` | Memo 패널 열기(headless에서는 메모 출력) |
| `/memo rm <n>` | `list`의 번호 `n` 메모 삭제 |
| `/memo clear [--global]` | 프로젝트 메모 또는 전역 메모 비우기 |

![memo-pane](docs/images/memo-pane.png)
*Memo 패널: 한 줄에 메모 하나씩 범위 배지와 나이가 나오고(14일이 되면 나이가 노란색), 머리줄에 한도 대비 크기(게이지 막대 둘, 메모가 잘리면 노란색)와 마지막 전송 시각이 나오며, 한도 때문에 빠진 메모가 있으면 `+N not sent`로 나옵니다. 메모를 추가하거나 지우기 전에 열어 모델이 지금 무엇을 갖고 있는지 확인하세요.*

### 범위와 한도
범위는 프로젝트(저장소 루트 기준)와 전역 둘입니다. 한도는 둘을 합쳐 셉니다. 메모 8개, 각 280자, 전체 1200자이며 넘으면 이유와 함께 추가를 거부합니다. 메모는 14일이 지나면 오래된 것으로 봅니다. 주입되는 블록은 고정 머리말 다음에 `[global]`, `[project]` 메모 순입니다. 대화마다 한 번 실리고, `/compact`나 `/clear` 뒤, 또는 내용이 바뀐 뒤 다음 프롬프트부터 다시 실립니다.

CLAUDE.md도 자동 메모리도 아닙니다. 메모는 파일이 아니고, 저장소에 쓰이지 않으며, 공유되지 않습니다. 오래 갈 규칙은 `CLAUDE.md`에, 지금 고정해 두고 싶은 것은 메모에 두세요.

## 스마트 compact
> **Claude Code 2.1.356부터 deprecated.** 내장 auto-compact가 이 역할을 합니다. 1M 모델에서 기본 약 367k 토큰에서 compact하고, `/autocompact <크기>`로 지점을 정하며, 최근 턴을 그대로 두고 요약을 미리 만듭니다. `/smart-compact`는 이 안내만 출력합니다. 더는 compact하지 않고, compact에 훅을 걸지 않으며, `/config` 항목도 없습니다. `/handoff`, `/last-recap`, `/lessons`는 그대로 동작합니다.

## 자동 clear
기본값은 꺼짐입니다. 답변이 끝났을 때 컨텍스트가 정한 퍼센트에 닿으면 `/handoff`와 같은 방식으로 handoff를 쓰고(프로젝트의 recap으로 보관, Corrections는 lessons에 병합), 대화를 그 handoff만 담은 새 대화로 바꿉니다. 켜 둔 대화를 버리는 기능이라 기본은 꺼짐이며, 사람이 직접 켜야 합니다. handoff를 쓰지 못하면 아무것도 clear하지 않습니다.

clear 뒤에는 프롬프트 위의 회색 띠가 handoff를 불릿 저널로 보여 줍니다. `•` 열린 일, `×` 커밋까지 끝난 일, `–` 메모, `!` 교정입니다. 최대 10줄이고 나머지는 `/last-recap`에서 볼 수 있으며, 다음 프롬프트나 Esc에서 사라집니다.

| 명령 | 하는 일 |
| --- | --- |
| `/auto-clear` | 상태: 켜짐/꺼짐, 임계값, 현재 컨텍스트 %, 마지막 확인, hold가 있으면 그 내용과 해제 방법 |
| `/auto-clear on` · `off` | 켜고 끕니다. `on`은 hold도 해제합니다(명시적 재시도) |
| `/auto-clear <5-95>` | `usage({breakdown}).context.breakdown.rawMaxTokens`(`/context`가 나누는 창) 대비 컨텍스트 토큰 비율로 임계값(%)을 정합니다. 읽을 수 없으면 모델 창 기준 %입니다(기본 30). `60`, `60%` 모두 됩니다. 그 밖의 값은 거부되고 아무것도 쓰지 않습니다 |
| `/auto-clear reset` | 명령이 저장한 값을 지워 `/config` 항목이 다시 적용되게 합니다. hold도 해제합니다 |
| `/auto-clear log` | 보드의 Clears 탭을 엽니다(헤드리스: 로그를 출력) |

**우선순위.** `/auto-clear on`·`off`·`<n>`이 저장한 값이 `/config` 항목(**Auto-clear** `auto_clear_enabled`, **Auto-clear threshold (%)** `auto_clear_threshold`)보다 우선하고, `/config`는 기본값(꺼짐, 30)보다 우선합니다. 그래서 명령을 한 번 쓰고 나면 `/auto-clear reset` 전까지 그 값에는 `/config`가 영향을 주지 못합니다. `/auto-clear`가 각 값의 출처(`command`, `/config`, `default`)를 보여 줍니다. 임계값은 내장 auto-compact 지점(약 367k 토큰. `/auto-clear`와 `/context`를 비교하면 이 지점이 쓰는 빌드에서 몇 %인지 보입니다. `/autocompact <크기>`로 이동)보다 낮게 두세요. 아니면 auto-compact가 먼저 동작합니다.

![board-clears](docs/images/board-clears.png)
*임계값 5%로 실제 실행한 뒤의 Clears 탭: 임계값 아래 확인 한 건, clear 한 건과 전 → 후 컨텍스트.*

**동작 위치.** 인터랙티브 터미널 세션의 메인 스레드 답변이 끝났을 때만 동작합니다. 서브에이전트, 헤드리스, 데스크톱·vscode·모바일 표면에서는 동작하지 않습니다(엔진의 세션 교체가 터미널 전용이라 `skipped:surface`로 기록됩니다). handoff는 턴 밖에서 쓰므로 답변은 지연되지 않습니다.

**실패한 실행이 바꾸는 것.** `handoff-failed`(fork가 답하지 못함)는 아무것도 바꾸지 않습니다. fork가 답한 뒤에는 handoff가 이미 프로젝트 recap으로 보관되고 Corrections도 lessons에 병합된 상태입니다. 그래서 쓰는 동안 대화가 움직였거나 턴이 시작되었거나(`stale`), 플러그인이 교체를 막았거나(`clear-skipped`), 교체가 거부되면(`clear-failed`) 대화는 그대로지만 recap과 lessons는 갱신됩니다. 토스트가 결과를 알리고 `/auto-clear on`으로 재시도할 수 있다고 안내합니다.

**래치와 플로어.** clear하지 못한 실행 뒤에는 래치가 재시도를 막습니다(컨텍스트는 늘기만 하므로 매 턴 재시도하게 됩니다). clear 뒤 새 컨텍스트가 이미 임계값 이상이면(handoff와 `CLAUDE.md`만으로 임계값보다 큼) 플로어가 clear 반복을 막습니다. 둘은 하나의 hold이며 `/auto-clear`에 표시됩니다. 임계값 아래 읽기, 임계값 변경, 다른 세션 id(예: 수동 `/clear`), `/auto-clear on` 중 하나로 해제됩니다.

**로그**는 최근 확인 50건을 보관하며 보드의 Clears 탭(헤드리스는 `/auto-clear log`)에 나옵니다. 항목: 경과 시간, 컨텍스트 % 대 임계값, 결정 → 결과(`cleared`, `handoff-failed:<이유>`, `stale`, `clear-skipped:<주체>`, `clear-failed:<이유>`, `error:<이유>`, `below`, `skipped:<이유>`), 컨텍스트 토큰 전 → 후. 후 값은 새 대화의 첫 답변이 끝날 때 채워지므로 그 전에는 `?`입니다. 에이전트·헤드리스 턴은 기록하지 않습니다.

**`/clear`가 나머지에 하는 일**(자동 clear는 엔진의 clear 그 자체라 같은 일이 일어납니다):

| 항목 | 자동 clear 뒤 |
| --- | --- |
| 세션 id | 새로 바뀝니다. 이전 보드 행은 지워지고 회고 요약이 저장되며, 새 행은 다음 턴 끝에 나타납니다 |
| handoff | 새 세션 id로 다시 보관합니다. 핫 리로드 때 이 세션에 자기 recap을 밴드로 권하지 않기 위해서입니다 |
| `/task` 타이머 | 계속 돕니다(상태줄 `⏱` 유지). 세션 시간은 다시 시작합니다 |
| `/memo` 메모 | 다음 프롬프트와 함께 다시 보내집니다(새 대화의 첫 메시지) |
| 지연 로드 도구 스키마 | 사라집니다. 검색으로 불러온 도구는 다시 검색해야 합니다 |
| trophy 동의(카드 220) | 이 플러그인이 이어 주지 않습니다. 실행에서 clear 뒤 `/trophy-telemetry status`가 `unasked (earlier yes — needs re-consent)`로 나왔고, clear 전 기준값이 `yes (v3)`였으므로 clear 자체가 동의를 지웁니다(메모리의 동의가 유지되지 않음; 다시 yes 하기 전에는 아무것도 전송되지 않습니다) |
| 다른 플러그인 상태 | 여기서는 확인하지 않았습니다 |

`/smart-compact`는 0.18.0부터 그대로 동작하지 않는 deprecated 상태이며, 자동 clear는 이를 쓰지 않습니다.

## Recap, handoff, lessons
recap은 `/handoff`만 만들고, 새 lessons도 거기서만 나옵니다. 프로젝트별로 마지막 하나가 보관됩니다. 다른 세션의 recap은 시작할 때 밴드로 한 번만 보여 줍니다. Recap이나 dismiss를 누르면 다시 보여 주지 않고, 세션이 직접 쓴 recap으로는 밴드를 띄우지 않습니다.

| 명령 | 하는 일 |
| --- | --- |
| `/handoff` | 지금 recap을 만들어 보관하고 보드의 Recap 탭으로 열기 |
| `/handoff <session>` | 같은 동작에 더해 그 세션(피어 세션 이름이나 id)으로 전송 |
| `/last-recap` | 이 프로젝트의 마지막 recap(7일 이내)을 보드의 Recap 탭으로 열기 |
| `/lessons` | recap에서 모은 "두 번 이상 고친 것" 목록(최근 20개)을 보드의 Lessons 탭으로 열기. `/lessons clear`로 비우기 |

headless 실행(`claude -p`)에서는 이 명령들이 텍스트를 출력합니다. 다음 시작 때 밴드에 `last recap of this project, <경과>`와 **Recap** 버튼이 나오고, 누르면 보드의 Recap 탭이 열립니다. lessons는 어디에도 자동으로 쓰지 않습니다. 남길 만한 것은 직접 `CLAUDE.md`로 옮기세요.

![handoff](docs/images/handoff.png)
*`/handoff`: 6개 항목 recap을 출력하고 보관합니다.*

## 작업 타이머
`/task <이름>`으로 시작, `/task`로 확인, `/task done`으로 종료, `/task log`로 오늘 이름별 합계를 보드의 Today 탭에서 봅니다(headless에서는 출력). 진행 중에는 상태줄에 `⏱ <이름> 12m`이 1분마다 갱신되고, 새 작업을 시작하면 이전 작업은 끝난 것으로 기록됩니다.

## 비용
턴마다 상태줄에 세션 비용과 가장 높은 rate limit 사용률이 나옵니다(`$1.23 · 5h 42%`). `/config`의 **Cost budget (USD)**를 정하면 그 금액에 닿을 때 toast가 한 번 뜹니다(0이면 끔).

![cost-budget](docs/images/cost-budget.png)
*Cost budget을 $0.01로 둔 경우: 첫 턴 뒤의 toast와 상태줄의 비용.*

## 프롬프트 힌트
기본은 꺼짐입니다(`/config`의 **Prompt hint**). 켜면 20자 이하이면서 작업을 요청하고(fix/add/만들/고쳐…) 경로·코드·검증 기준이 없는 프롬프트에 범위나 검증 기준을 묻는 toast가 10분에 한 번까지 뜹니다. 프롬프트 자체는 바꾸지 않습니다.

![prompt-hint](docs/images/prompt-hint.png)
*Prompt hint 켬: `add logging`에 범위·검증 기준 toast가 뜨고, 프롬프트는 그대로 실행됩니다.*

## 보드
`/board`는 이 플러그인이 있는 열린 인터랙티브 세션 전부를 한 패널에 보여 주는, 플러그인이 아는 것을 보는 기본 화면입니다. 탭은 **Sessions** `[1]`, **Recap** `[2]`, **Lessons** `[3]`, **Today** `[4]`, **Worktrees** `[5]`(`/board worktrees`), **Clears** `[6]`(`/board clears`)이고 `[r]`로 세션 또는 worktree 목록을 새로 고칩니다.

![board-sessions](docs/images/board-sessions.png)
*Sessions 탭(세션 하나): 얼마나 찼는지에 따라 색이 바뀌는 컨텍스트 막대, 비용, 실행 세 칸. 컨텍스트 한도에 가까운 세션을 찾을 때 여세요.*

![board-today](docs/images/board-today.png)
*Today 탭: 오늘 끝낸 작업과 각각의 시간 막대(이 캡처에서는 아직 없음). 하루가 어디로 갔는지 볼 때 여세요.*

세션 행마다 브랜치, 컨텍스트 %, 비용, 진행 중인 작업, 그리고 그 폴더의 실행 세 칸이 나옵니다. 칸은 각 플러그인 패널의 표현과 표시를 그대로 씁니다: `harness ● running 1/3`, `graph ○ blocked 4/9`, `teams ✔ finished 3/3`, 없으면 `–`. 진행 중인 실행은 그 세션에서 자세히 볼 명령(`/harness-status`, `/graph-status`, `/teams-status`)을 함께 보여 줍니다. 보드는 실행 파일을 직접 읽으므로 그 플러그인들이 없어도 됩니다.

세션은 시작할 때와 턴마다 자기 행을 쓰고, 끝날 때 지웁니다. 30분 동안 갱신되지 않은 행은 idle로, 하루가 지난 행은 버립니다. 행은 이 컴퓨터의 플러그인 저장소에만 있습니다.

### Worktrees
이 저장소의 `git worktree list --porcelain` 항목마다 한 줄: 브랜치(또는 detached), 커밋 안 한 변경 수(ignored 파일 제외), `main`에 병합 여부, 마지막 커밋 경과, 열린 보드 세션의 폴더가 그 안에 있으면 `in use`. **Clean** 버튼은 메인 체크아웃이 아니고, 병합되었고, 변경이 0개이고, 사용 중이 아니고, 경로가 존재하는 행에만 나타납니다. 그 외 행은 이유(`unmerged`, `3 changes`, `in use`, `main`, `missing`)를 보여 줍니다. Clean은 `Clean` / `Cancel`을 먼저 묻고 행을 다시 읽은 뒤: `<worktree>/.harness-run/<name>`을 메인 체크아웃의 `.harness-run/<name>`으로 복사하고(이미 있는 이름이나 복사 실패가 있으면 아무것도 지우기 전에 중단), `git worktree remove`(`--force` 없음), `git branch -d`(`-D` 없음, 거부되면 보고하고 worktree는 이미 제거된 상태)를 실행합니다. 단계 요약은 토스트 하나로 나옵니다. 인터랙티브 세션 전용.

## 에이전트
- **`/reap`**: 이 세션의 끝나지 않은 에이전트(pending, running, waiting, idle)와 `claude -p` 프로세스를 나열하고 `Reap` / `Cancel`을 물은 뒤, 에이전트는 TaskStop으로 중지하고(중지된 에이전트의 자식은 건너뜀) `claude -p` 프로세스에는 `SIGTERM`을 보냅니다. 래퍼 셸에는 보내지 않습니다. 이 세션 자신의 프로세스를 확인할 수 없으면 어떤 프로세스도 죽이지 않습니다. 결과는 줄마다(`stopped:`, `killed:`, `failed:`) 출력되고 상태줄이 갱신됩니다. 인터랙티브 세션 전용입니다.
- **`/reap-list`**: teams 실행이 이 저장소에 남긴 것을 한 pane에 보여 줍니다. `claude -p` 드라이버·심사자·`daemon.mjs` 프로세스와 `git worktree list` 항목입니다. 각 행은 `finished`, `live`, `other`(여기 task에 속하지 않는 프로세스) 중 하나이고, worktree는 `removable` 또는 `keep`과 그 이유(`merged into main`, `task finished`, `unmerged`, `uncommitted changes`, `its task is still running` 등)를 보여 줍니다. task는 ledger의 마지막 `daemon_done` / `clean` 이벤트가 끝났다고 할 때, 그런 이벤트가 없으면 `80-report.md`가 있을 때 끝난 것으로 봅니다. 뒤에 `tm_retry`가 오면 다시 진행 중입니다. **Reap N**은 `Reap` / `Cancel`을 물은 뒤 끝난 프로세스에 `SIGTERM`을 보내고 제거 가능한 worktree에 `git worktree remove`를 실행합니다. `refresh`(`r`)는 다시 나열하고, `q`나 `/reap-list`를 다시 입력하면 닫힙니다. 절대 건드리지 않는 것: 메인 체크아웃, bare 또는 locked worktree, 커밋되지 않은 변경이 있는 worktree(상태를 읽을 수 없는 것 포함), 이 세션이 안에서 실행 중인 worktree, task가 아직 진행 중인 worktree; 이 세션의 프로세스와 그 위의 모든 프로세스, 가장 가까운 `claude`(엔진), 이 세션이 속한 task의 살아 있는 데몬과 드라이버, 나열된 뒤 pid가 재사용되었거나 명령이 바뀐 프로세스. `--force`, `git branch -D`, `pkill`/`killall`, `SIGKILL`은 쓰지 않습니다. 인터랙티브 세션 전용이며 위의 `/reap`은 바뀌지 않았습니다.
  같은 목록을 mod 없이 CLI로도 볼 수 있습니다. `node session/scripts/reap.mjs --list [--json]`은 `proc`·`tree` 줄(또는 항목 JSON)을 출력하고, `node session/scripts/reap.mjs --reap [--dry-run]`은 중지하고 제거합니다(`--dry-run`은 `would stop:` / `would remove:`만 출력하고 아무것도 바꾸지 않으며, 아니면 `stopped:`, `removed:`, `skipped:`, `failed:`를 출력). 실패가 없으면 종료 코드 0, 중지나 제거가 실패하면 1, 인자가 잘못되면 2입니다.

![reap-list](docs/images/reap-list.png)
*`/reap-list`: Processes와 Worktrees 상자, 한 행에 하나씩 상태와 함께 나옵니다. 이 캡처에는 정리할 것이 없어 Reap 버튼이 없습니다. teams 실행 뒤 reap하기 전에 남은 것을 볼 때 여세요.*

- **Agent 모델 가드**: `model` 없는 `Agent` 호출(`fork` 제외)은 하위 에이전트가 부모 모델을 그대로 씁니다. `/config`의 **Agent model guard**(`agent_model_guard`)로 정합니다. `toast`(기본)는 경고만 하고 호출은 진행, `deny`는 차단, `off`는 아무것도 하지 않습니다. 호출 자체의 `model` 인자만 보며, 에이전트 정의에 고정된 모델은 보지 않습니다.

## main 변경 알림
한 세션에서 `main`으로의 `git push`가 성공하면(`origin main`, `HEAD:main`, `x:main`, main 브랜치에서의 그냥 push), 같은 저장소에서 최근 30분 안에 움직인 다른 열린 세션마다 `main moved to <sha> … Fetch before editing or bumping versions.` 메시지가 갑니다. 세션당 2분에 한 번까지이고, 이 세션에는 `main moved: told N of M` toast가 뜹니다. headless 실행은 보내지 않습니다.

## 상태
- `0.19.3`: /handoff와 자동 clear가 남기는 recap에 Facts 칸이 생겼습니다. 버전, 커밋, 테스트 수, %, 확인된 원인을 정확한 값으로 남겨 clear 뒤에도 수치가 이어집니다. 자동 clear 뒤에는 그 handoff를 회색 띠에 불릿 저널로 보여 줍니다.
- `0.19.2`: 조직 정책이 `classic.Stop` hook을 건너뛰어도 자동 clear가 계속 미루지 않습니다. 백그라운드 셸·에이전트·모니터·워크플로를 시작할 때 기록해 두었다가 clear 직전에 멈추고, 멈춘 목록을 handoff에 남깁니다. hook이 오는 환경에서는 그대로입니다.
- `0.19.1`: 자동 clear가 컨텍스트 %를 `/context`와 같은 기준(압축 창 대비 토큰)으로 읽습니다. 28%인 세션을 11%로 읽어 임계치를 건너뛰던 문제를 고쳤습니다.
- `0.19.0`: 자동 clear(`/auto-clear`, 기본 꺼짐, 30%): 임계치에서 smart-compact의 handoff를 쓰고 `/clear`한 뒤 새 컨텍스트는 그 handoff만으로 시작합니다. 이 세션의 서브에이전트나 백그라운드 작업이 돌고 있으면 기다리고, handoff가 실패하면 clear하지 않으며, `/config`의 꺼짐이 항상 우선합니다(카드 221).
- `0.18.0`: smart-compact가 Claude Code 2.1.356부터 deprecated되어 아무것도 하지 않습니다. PreCompact 훅, 임계치 점검, 미리 쓰기가 없고 `/smart-compact`는 `/autocompact`를 안내하는 문구만 출력합니다. `/handoff`, `/last-recap`, `/lessons`는 그대로입니다.
- `0.17.0`: pane, board, retro, reap 화면이 지원되는 곳에서 차트와 카드로 그려집니다.
- `0.15.0`: `/session:statusline`이 설정에 상태 줄 항목을 써 넣고(`off`로 지움), 플러그인이 스스로 설정하지 못하는 계정에서 씁니다.
- `0.14.1`: smart-compact가 미리 쓴 handoff를 bridge 파일로 남겨, 조직 정책이 mod의 compact hook을 건너뛰는 곳에서도 PreCompact hook이 그것을 씁니다.
- `0.14.0`: node로 그리는 상태 줄(모델, 시간, git 브랜치, 컨텍스트 %, 5시간/7일 한도)을 `status_line` 옵션으로 켭니다. 직접 설정한 statusLine이 있으면 그것을 씁니다. 정책 플러그인이 설정 hook을 건너뛰는 계정에서는 statusLine을 직접 설정해야 합니다.
- `0.13.0`: smart-compact가 기준점 근처에서 compaction마다 한 번 handoff를 미리 써 두고, compaction이 오면(auto, plugin, 표식이 있는 수동, precompute) 그것을 다시 씁니다. 미리 쓴 호출 비용은 그 compaction에 붙이고, 엔진이 compact한 뒤에는 엔진 요약을 남기며, `/smart-compact log`가 before/after/off별 합계를 보여 줍니다.
- `0.12.0`: 정책 플러그인이 `session.compact` mod 훅을 건너뛰는 환경에서도 auto-compact가 handoff 항목을 받습니다. PreCompact 명령 훅이 넣어 주며, 수동 compact, 표식, smart-compact off일 때는 아무것도 하지 않습니다.
- `0.11.1`: `classic.SessionStart`를 건너뛰게 하는 정책 플러그인 아래에서도 `/compact`나 `/clear` 뒤 `/memo`가 다시 들어갑니다. 대화가 마지막으로 보낸 때보다 짧아지면 다시 보냅니다. session은 그 정책이 건너뛰는 이벤트에 훅을 두지 않아, 시작할 때 "hook was skipped" 줄이 뜨지 않습니다.
- `0.11.0`: 정책 플러그인이 `session.compact` 훅을 건너뛰게 하는 환경에서도 smart-compact가 다시 compact합니다. handoff를 `/compact` 지시문으로 함께 보내고(`compacted:guided`, 엔진 호출 한 번, 요약은 recap으로 보관), `/smart-compact off|on`이 생겼습니다. compact마다 arm(before/after/off)과 전후 컨텍스트 토큰이 기록되고 `/smart-compact log`에서 arm별로 비교됩니다. 표식을 단 플러그인 compact를 알아보고, 더는 `compact-not-run`을 남기지 않습니다.
- `0.10.0`: smart-compact가 자기 `/compact`를 직접 처리합니다. recap에 최근 턴 원문을 그대로 붙여 모델 호출 한 번으로 끝내고, 엔진 요약기가 다시 돌지 않습니다. auto-compact도 같은 handoff를 받고, `/smart-compact log`에 쓴 토큰 수가 남습니다.
- `0.9.3`: 모든 패널, 밴드, 토스트가 터미널·데스크톱·모바일·vscode에서 그려집니다. 패널을 그릴 수 없는 곳에서는 `/session`이 글로 답합니다. memo와 hint 토스트는 화면이 있을 때만 뜹니다.
- `0.9.2`: smart-compact가 토큰 수와 컨텍스트 창 크기로 %를 계산합니다. 상태 줄의 `used_percentage`와 같은 식입니다. `/smart-compact`가 지금 %, 기준, 그 뒤의 토큰 수를 보여 줍니다.
- `0.9.1`: `/reap-list`가 다른 task 루트에 속한 고아 daemon도 정리하고, 자기를 실행한 세션은 목록에서 숨깁니다.
- `0.9.0`: `/reap-list`가 이 저장소의 teams driver, daemon, judge, worktree를 경과 시간과 살아 있음/끝남으로 보여 주고, 끝난 것을 한 번에 정리합니다(pid로만, 병합 안 된 브랜치는 지우지 않음). mod 없이도 `node session/scripts/reap.mjs --list|--reap`로 같은 일을 합니다.
- `0.8.1`: smart-compact가 도구 호출 사이에도 사용량을 확인해, 긴 턴 하나도 다음 답 전에 기준에서 압축합니다. 압축이 실패하면 턴이 끝날 때까지 기다리고 마지막 오류를 로그에 남깁니다.
- `0.8.0`: Memo 패널은 메모마다 범위와 오른쪽 열에 맞춘 경과일을 한 줄에 보여 주고, 오래된 메모는 색으로 표시합니다. Guard 패널은 막힌 호출마다 열이 맞는 한 줄(시각 · 도구 · 내용 · 규칙 · 출처)이며, guard 거부·사용자 거절·기본 차단을 각기 다른 표시와 색으로 구분하고 q로 닫힙니다. 둘 다 110칸에서도 한 줄을 지키고 긴 글은 `…`로 끝납니다.
- `0.7.0`: `start_band`(기본 `off`, `recap`, `retro`, `both`)로 새 세션에서 밴드에 무엇을 보일지 고릅니다. `/board`는 각 플러그인의 `-status` 패널을 가리킵니다.
- `0.6.0`: `/board`에 Worktrees 탭(키 5, `/board worktrees`)이 생기고, 병합된 worktree를 지우는 확인형 Clean 버튼이 있습니다.
- `0.5.7`: Session UI 훅 모듈은 Claude 전용이므로 Codex는 명시적인 빈 스키마 호환 훅 오버레이를 사용합니다. Claude 동작은 그대로이고 Codex 플러그인 초기화 오류는 사라집니다. 오버레이는 SessionStart의 trophy 설치 훅도 일부러 넣지 않습니다(trophy는 Claude 전용).
- `0.5.6`: main 이동 메시지가 `origin/main` 대신 push한 HEAD를 읽음 — 원격 이름이 origin이 아니면 빈 메시지가 가고 반복분이 중복으로 버려졌음.
- `0.5.5`: recap은 다음 단계에 필요한 것만 남김(진행 중 섹션 추가, 끝난 작업은 한 줄) — compact가 따로 요약을 쓰지 않고 recap을 요약으로 씀.
- `0.5.4`: recap 밴드를 recap마다 한 번만 표시 — Recap이나 dismiss를 기억하고, 세션 자신의 smart-compact recap으로는 띄우지 않음.
- `0.5.3`: 모델 미지정 토스트를 짧은 한 줄로, 해당 Agent 호출 이름을 붙여 표시.
- `0.5.2`: `/board` 창이 Esc, `[q]`, 열려 있을 때 다시 입력한 `/board`로 닫힘.
- `0.5.1`: `/reap`이 결과를 pane에 보여 주고 한 줄만 반환(Ink 규칙).
- `0.5.0`: mods의 Agent 모델 가드, 에이전트 개수, /reap을 흡수. `/recap`을 `/last-recap`으로 변경: Claude Code 2.1.292에 내장 `/recap`이 생겨 등록이 실패하면서 `/task`·`/reap`·`/board`·`/session`까지 빠졌음. 이제 명령을 하나씩 등록해 거부된 이름 하나만 빠짐.

## 한계
- "longest gap"은 한 턴 안에서 두 도구 호출 사이 가장 긴 시간이며, 측정된 단계 시간이 아닙니다.
- 거부 횟수는 이 플러그인이 도구 호출 결과로 본 거부만 셉니다.
- 경로는 일반 텍스트입니다(클릭 링크 없음).
- Windows: 고아 프로세스 영역은 숨겨지고 중지는 꺼집니다. Retro 보기와 밴드는 동작합니다.
- 보드의 harness 칸은 통과한 subgoal 수를 spec과 실행 폴더의 subgoal 수와 비교해 셉니다. 전체 단계 보기는 `/harness-status`에 있습니다.
- UI는 인터랙티브 세션 전용입니다. 헤드리스 실행은 기록과 요약 저장만 하고 아무것도 그리지 않습니다.
- 상태줄 명령: `settings.read` 이벤트가 없는 빌드에서는 줄이 그려지지 않습니다. 조직 플러그인이 `settings.read`를 올리는 환경(팀 계정에서 확인)에서는 훅이 건너뛰어져 줄이 그려지지 않습니다. 이때는 `/session:statusline`이 `settings.json`에 항목을 대신 씁니다. Claude Code는 플러그인 `settings.json`의 `statusLine`을 무시하므로 그 방식으로는 설정할 수 없습니다. 실제 실행에서 줄이 그려지는 것은 아직 보지 못했습니다.
- 자동 clear: `rawMaxTokens`(`/context`가 나누는 값) 대비 토큰을 읽고, 읽을 수 없으면 모델 창 기준 %로 대신하므로 상태줄의 수치와 다를 수 있습니다. 보드의 Sessions 행과 패널 막대는 여전히 모델 창 기준 %를 보여 주므로 이 값과 다를 수 있습니다. `rawMaxTokens`가 컴팩션 창인지 모델 창인지는 빌드마다 확인되지 않았습니다. 모델 창이면 자동 clear의 %는 예전 수치와 같습니다. 보드의 탭 줄은 패널 너비에 맞춥니다. 라벨 여섯 개가 다 들어가지 않으면 열려 있는 탭만 이름을 남기고 나머지는 번호만 보여 주며, 아주 좁은 패널(110칼럼 터미널의 약 46칼럼)에서는 열린 탭이 `Clears`, 나머지는 번호만 나옵니다(`/board clears` 또는 `/auto-clear log`로 엽니다).
- 실제 터미널 세션(2.1.294)에서 확인했습니다. 패널, `[stop]`, 회고 밴드, auto·bypass 모드의 가드 확인, `/clear` 뒤 `/memo`. 데스크톱 Code 탭은 아직 확인하지 않았습니다.
