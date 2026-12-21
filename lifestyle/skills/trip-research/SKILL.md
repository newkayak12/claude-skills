---
name: trip-research
description: 'Use when a trip itinerary needs research into checked data. Triggers: "여행 일정 조사해줘", "이 링크들로 일정 짜줘", "동선 확인", "휴무 겹치는지 봐줘", "plan this trip", "research my itinerary". Not for booking or buying, or building the trip app.'
scenarios:
  - "지도 링크랑 예약 시간 줄게, 4박 5일 일정 데이터 만들어줘"
  - "출발 3일 전인데 날씨, 휴무, 막차 다시 확인해줘"
  - "이 일정에서 충돌 나는 곳 찾아서 대안 조사해줘"
  - "Here are my map links and bookings, build the day-by-day itinerary data"
  - "Check every stop is open that day and add shuttle fallbacks"
compatibility:
  optional:
    - sequential-thinking  # day feasibility
---

# Trip Research

## Process

Throughout: no fact without a source and check date (unconfirmed is written as unconfirmed, never guessed); no reorder without the person's choice.

### 0. Where the data lives
- Kit present (`_kit/AGENTS.md` next to the trip folders): follow its contract (facts in `<trip>/research/`; the kit builds and checks). The steps below still apply.
- No kit: `trip.json` (shape in `references/research-brief.md`) plus a short `trip.md`, in the folder the person names.
- Never add infrastructure (server, database, hosting) unasked.

### 1. Skeleton from the person's input
- Resolve map links, or place names by search (official page first), to name + coordinates; links are preferred. Ask about any you cannot; unknown coordinates stay `null`.
- Their stated times override researched ones; booked times are fixed anchors.
- Start and end at the front door: home ↔ airport/station legs (from the stop nearest home), first departure, return; map and facility coverage include the home area.
- If research contradicts a booking, ask for place, time and course; never replace it with a guess.
- Collect data first, render after.

### 2. Research in parallel
One subagent per place, area or topic with the brief in `references/research-brief.md`. Merge mechanically; reject results without sources.

### 3. Every stop and day
Run `references/checklist.md` unasked, sightseeing spots like restaurants: open on that date, identity, getting there, payments, nearby facilities; then each day's feasibility, weather and sunset.
- One research subagent, under the brief's sourcing rules, researches each day's weather (`forecast` or `normal`) and sunset with `src` and `checked`; do not leave them for `check` to list as `unconfirmed`. Send it the brief's weather template (the `## Weather and sunset` section) verbatim; a stop subagent gets the first fenced block verbatim.
- Nearby facilities come from each stop subagent (the brief's facilities line; replies are bare JSON): merge them into top-level `facilities` with `near`. An empty `facilities` with no reason in `note` is re-sent once (the whole stop brief, one time).
- Each fixed-departure transfer (shuttle, last bus, ferry) gets an ordered fallback table: route, boarding point, fare, last departure, booking needed, where to get off.
- Conflict → an issue on the stop (move / remove / keep with care / check) with alternatives and a recommendation. Order stays until they pick.

### 4. Trip-wide
The checklist's trip-wide list: scams, hazards, medical (night clinics, language hotline), emergency numbers, money and tax, off-plan sweep.

### 5. Privacy
Booking numbers, seats, guest names, passport data and e-tickets live only in the private trip data, never in research notes, kit files, a repo or anything public. Sample data is fake.

### 6. Back up
Back up before every bulk change (dedupe, import, name matching) and diff after.

### 7. Close
1. Run the kit's checks, or `node <skill>/scripts/trip.mjs check <trip.json>` (coordinates, sources, closures); fix or flag every line. The script reports each stop fact without a URL source (`src not a URL`) and each malformed `issue` (`bad issue`), and prints `sources: <n> distinct URLs` last. A `weather` object with no (or an empty) `forecast`/`normal` or `sunset` is a problem: re-run the weather subagent, never hand-fill. Its `unconfirmed:` lines are only `null` coordinates and days without `weather`; it does not list 미확인 values.
2. Before any commit or share: `node <skill>/scripts/trip.mjs privacy <paths to be shared>`. Review each hit (dotted phone numbers are hits too); it does not find names or passport data, so read for those. A venue number is not a hit only when, in a trip `.json`, it is the whole value of `days[].stops[].phone` or `facilities[].phone`, or of a `phone` fact (`"field": "phone"`) on a stop or facility; bare hotline numbers (the ones trip.mjs lists) near a phone word are hits outside those fields.
3. Refresh weather and risks about 3 days before departure.

## Output Template
```
여행 데이터: <folder> — <N>일, 장소 <n>, 시설 <n>, 출처 <n>
상태: 조사 완료 / 빌드 됨 / 확인 됨 / 사용자 결정 대기
⚑ 결정 필요: <Day>·<stop>: <issue> → <A>(추천, 이유) · <B>
⚠ 확인 못 함: <field> — <why> (출처 후보)
🔁 실패 대비: <transfer> → <fallbacks>
💳 현장 결제·현금: <list>
다음: <what the person does next>
```
Plain words; always say which status applies.
- `출처 <n>`: the number `check` prints (`sources: <n> distinct URLs`); with a kit's checks instead, still the number of distinct source URLs.
- No fixed-departure leg (shuttle, last bus, ferry): keep the 🔁 line and say there is none, e.g. `🔁 실패 대비: 해당 없음 (고정 출발 구간 없음)`.
- 조사 완료: researched. 빌드 됨: the kit built it. 확인 됨: every stop's hours and closures tagged 확인. 사용자 결정 대기: a ⚑ choice is open.

## What Claude Does / What You Do
| Claude | You |
|---|---|
| Researches with sources, tags confidence, checks every day | Give links, bookings, fixed times |
| Flags conflicts with alternatives, keeps personal data private | Choose, and confirm before departure |

## Related Skills
- `develop:spec-driven-development` — the trip app or kit itself needs changing.
- `completion:verification-before-completion` — before saying it is done.
