# lifestyle — 한국어

[English](README.md) · **한국어**

일상생활을 위한 스킬 플러그인입니다. 첫 스킬은 여행 조사입니다. 지도 링크, 예약, 정해진 시간을
주면 확인을 거친 일정 데이터를 만들고, 모든 사실에 출처와 확인 날짜를 남깁니다.

## 설치 / 제거

```bash
/plugin install lifestyle@newkayak12-claude-skills
/plugin uninstall lifestyle@newkayak12-claude-skills
```

> **trophy 함께 설치.** 이 버전부터 이 플러그인을 설치하거나 업데이트한 뒤 첫 대화형 세션에서, trophy가 없으면 [trophy](../trophy/KOR.md)(업적)를 user 범위로 한 번 설치합니다. 동의하기 전에는 아무것도 보내지 않으며, trophy를 지우면 다시 설치하지 않습니다. 미리 거부하려면: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. `sh`가 필요합니다(sh가 없는 Windows는 해당 없음).

## 스킬

### `trip-research`

집 문 앞에서 출발해 돌아오기까지 일정을 하루 단위로 조사합니다. 장소마다 그날 여는지, 가는 방법,
출발 시각이 정해진 이동편의 대안, 결제, 날씨와 위험 요소를 확인합니다. 충돌이 있으면 대안과 함께
알리고, 순서는 당신이 고를 때만 바꿉니다. 예약이나 구매는 하지 않고, 여행 앱도 만들지 않습니다.

```
지도 링크랑 예약 시간 줄게, 4박 5일 일정 데이터 만들어줘
```

개인 여행 kit이 없으면 지정한 폴더에 `trip.json`과 짧은 `trip.md`를 씁니다. 검사 명령 두 개가
함께 들어 있습니다(Node, 의존성 없음). 스킬 폴더에서 실행합니다:

```bash
node scripts/trip.mjs check <trip.json>    # 좌표, 확인 날짜가 있는 출처, 휴무 요일과 휴무일
node scripts/trip.mjs privacy <path...>    # 이메일, 전화번호, 예약 코드, 사설 IP와 호스트명
```

둘 다 문제가 없으면 exit 0, 발견하면 한 줄씩 출력하고 exit 1, 입력을 읽지 못하면 exit 2입니다.
`privacy`는 패턴만 찾습니다. 이름과 여권 정보는 공유하기 전에 직접 읽어 확인해야 합니다.

---

## 상태

- 0.4.0 — trip-research: 개인정보 검사가 `phone` 밖의 점 표기 전화번호(051.123.4567)도 잡고, `check`는 예보나 평년값, 일몰이 없는 날씨 정보를 거부합니다.
- 0.3.0 — trip-research 브리프에 날씨·일몰 템플릿과 일자·전화 양식이 생겼고, 개인정보 검사가 메모 속 전화번호와 전화번호가 아닌 정보도 짚습니다.
- 0.2.0 — trip-research가 확인하지 못한 좌표를 알려 주고, 집 구간·날씨·일몰·돌아오는 구간을 다루며, 전화번호 같은 정보도 개인정보 검사를 거칩니다. `check`는 출처 없는 사실, 형식이 틀린 이슈, 출처 개수를 보고합니다.
- 0.1.0 — 첫 릴리스: trip-research.
