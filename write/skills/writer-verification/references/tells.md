# Seven more tells (humanizer pass)

## Severity and register

- Each pattern below is marked `fix-alone` or `weak-alone`. The mark overrides the tag's default severity for these seven (a `[register]` tag does not make them 🟢 just because they appear once).
- `fix-alone`: at least 🟡, even when it is the only tell.
- `weak-alone`: 🟢 when it is the only non-`[why]` tell, 🟡 when another tell is present.
- The tells already listed in `agents/humanizer.md` are unmarked and keep their current severity.
- One sentence counts as one tell, however many patterns it matches.

**Informal text** is decided by register, not genre: 반말, chat, DM. A casual message counts; a formal 존댓말 business email is formal even though its genre is `message`. 반말 means talking to someone (~해, ~야), not the plain written ~다 style.
In informal text, report only when there are 2 or more tells (`[why]` findings are not counted). With 0 or 1, the whole humanizer section is `(none)`, `[why]` included. This rule applies to the humanizer pass only.

## Patterns

### 1. One-line closers and clipped closing fragments `[shape]`
Mark: `weak-alone`

A clipped verdict tacked on after the point is already made. A short sentence that carries the point is not this.

- EN: "We moved the cron job to 3 a.m. so it no longer collides with the backup. Simple. Effective." → "We moved the cron job to 3 a.m. so it no longer collides with the backup."
- KO: "배치를 새벽 3시로 옮겨서 백업과 겹치지 않게 했습니다. 작지만 확실한 변화." → "배치를 새벽 3시로 옮겨서 백업과 겹치지 않게 했습니다."

Overlaps the restating closing paragraph: report the sentence once, here, the more specific pattern. A closer that restates the opening stays 🟡, even alone.

### 2. Plausible maxims `[register]`
Mark: `weak-alone`

A general truth that sounds wise and could sit in any text.

- EN: "Good names are the best documentation. We renamed `proc()` to `chargeCard()`." → "We renamed `proc()` to `chargeCard()`."
- KO: "좋은 이름은 그 자체로 최고의 문서입니다. 그래서 `proc()`를 `chargeCard()`로 바꿨습니다." → "`proc()`를 `chargeCard()`로 바꿨습니다."

### 3. Answering an objection nobody raised `[padding]`
Mark: `weak-alone`

Not a tell when a reader or reviewer actually raised it.

- EN: "Some might argue a cache is overkill here, but it is not. The page reads the same table 40 times." → "The page reads the same table 40 times, so it needs a cache."
- KO: "굳이 인덱스까지 필요하냐고 생각하실 수도 있지만, 그렇지 않습니다. 이 쿼리는 하루에 2만 번 실행됩니다." → "이 쿼리는 하루에 2만 번 실행돼서 인덱스가 필요합니다."

### 4. Chatbot residue `[register]`
Mark: `fix-alone`

The assistant's reply frame left in the text: praising the question, "I hope this helps", "도움이 되셨길 바랍니다", "궁금한 점이 있으면 언제든지". Greetings, thanks and a name sign-off are not residue; offers of further help and wishes that the text helped are residue in any genre, email and DM included.

- EN: "Great question! The timeout is 30 seconds. I hope this helps!" → "The timeout is 30 seconds."
- KO: "좋은 질문입니다! 타임아웃은 30초입니다. 도움이 되셨길 바랍니다." → "타임아웃은 30초입니다."

### 5. Knowledge-limit hedges `[register]`
Mark: `fix-alone`

"As of my last update", "제가 아는 바로는", "정확한 최신 정보는 확인이 필요합니다". Say what was checked, or ask the author; do not turn the doubt into certainty. A specific doubt ("3.2에서는 안 돌려 봤어요") is not this.

- EN: "As of my last update, the free tier allows 1,000 requests a day." → "The free tier allowed 1,000 requests a day; confirm on the pricing page."
- KO: "제가 아는 바로는 무료 요금제는 하루 1,000건까지이며, 정확한 최신 정보는 확인이 필요합니다." → "무료 요금제는 하루 1,000건까지였습니다. 지금도 그런지는 요금 안내에서 확인해 주세요."

Overlaps stacked hedges: report the sentence once, here, the more specific pattern.

### 6. The document describing itself `[padding]`
Mark: `fix-alone`

"This document explains…", "이 문서는 ~을 설명합니다".

- EN: "This document explains how to rotate the API key. Open Settings and press Rotate." → "To rotate the API key, open Settings and press Rotate."
- KO: "이 문서는 API 키를 교체하는 방법을 설명합니다. 설정에서 '교체'를 누르세요." → "API 키를 교체하려면 설정에서 '교체'를 누르세요."

Overlaps the announcing opener: report the sentence once, here, the more specific pattern.

### 7. Re-explaining background the reader already knows `[padding]`
Mark: `weak-alone`

Judge by the audience: the same sentence may be needed for a newcomer.

- EN: "As you know, our team runs payments, and payments must be reliable. Yesterday 12 refunds failed." → "Yesterday 12 refunds failed."
- KO: "아시다시피 저희 팀은 결제를 담당하고 있고, 결제는 안정성이 중요합니다. 어제 환불 12건이 실패했습니다." → "어제 환불 12건이 실패했습니다."
