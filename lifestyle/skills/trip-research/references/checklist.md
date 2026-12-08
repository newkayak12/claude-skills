# Checklist
## Per stop
- [ ] Open on its date: weekday closure, dated closure, seasonal, construction, last order, closes before sunset?
- [ ] Identity: official page or phone matches; address is this place, not a neighbour
- [ ] Getting there: mode, line, fare + numeric cost, per person / group, currency if different, last departure, source, checked date
- [ ] Walk legs written as walk; time = distance × 1.3 ÷ walking speed, marked estimated; winter/underground option in the note
- [ ] On-site payment / cash only / reservation needed marked
- [ ] Facilities within walking distance: toilet, convenience store; plus pharmacy, hospital, police, ATM (foreign cards) for the area
- [ ] Facilities carry coordinates, hours, structured closed weekdays, source; ATM that closes early → "withdraw early" hint
- [ ] Anchor (booked time) kept; person's stated values untouched
## Per day
- [ ] Stop order works with opening hours and anchors
- [ ] Travel time and backtracking reasonable; not three meals in one evening
- [ ] Every fixed-departure transfer has an ordered fallback table
- [ ] Weather (forecast ≤16 days, else 10-year normal) and sunset in the day's `weather`; clothing; return leg in its `return`
- [ ] Alerts: one per risk, collapsible, none that repeat an issue
## Trip-wide
- [ ] Home ↔ airport/station legs at both ends, from the stop nearest home (`home` filled)
- [ ] Emergency numbers checked against official pages; consulate/embassy if abroad
- [ ] Scams, natural hazards (official status links), lost property, medical (night clinics, language hotline), insurance
- [ ] Tax refund / departure tax rules with effective date; cash vs card
- [ ] Off-plan sweep: emergency facilities, ATMs, cafés on long walks
- [ ] Privacy grep clean (emails, phones, booking codes, names, private hosts) on anything shared
## Bulk changes
- [ ] Backup before; diff after; dedupe only within ~40 m and look before deleting
- [ ] Hand-researched entries win over bulk map data (e.g. OpenStreetMap)
- [ ] Loaders/savers keep fields they do not know
