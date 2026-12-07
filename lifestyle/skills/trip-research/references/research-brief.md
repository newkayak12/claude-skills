# Research brief (one per subagent)
Fill every bracket. A brief without the visit date and weekday is not sent.
```
Today: <YYYY-MM-DD>. Visit: <YYYY-MM-DD> (<weekday>), around <HH:MM>.
Place / topic: <name, map link or coordinates, area>.
Find, official sources first (operator site, city/tourism board, transit operator), then maps, then rating sites:
- opening hours that day, closed weekdays, closed dates, seasonal closure, construction, last order
- identity: official name (local script), address, phone — confirm the address belongs to this place
- how to get there from <previous stop>: mode, line, fare (per person or per group, currency), last departure
- on-site payments, cash only?, reservation needed?
- risks on that date (weather, closures, crowds) and 1-2 alternatives nearby if it may fail
Rules:
- Tag every value [확인] (official, dated), [미확인] (found, not confirmed), [추정] (estimated, say how).
- Never invent a phone number, coordinates, price or time. Unknown stays empty with a note.
- One value per field (one phone number; extras go in the note).
- Every value lists its source URL and the date you checked it.
Return exactly this JSON, nothing else:
{ "id": "<slug>", "name_ko": "", "name_local": "", "lat": null, "lng": null,
  "hours": "", "closed_days": [], "closed_dates": [], "phone": "", "url": "",
  "move": { "mode": "", "line": "", "fare": "", "cost": null, "per": "person|group", "currency": "", "last": "" },
  "pay": { "onsite": "", "cash_only": false },
  "issue": null | { "level": "high|mid|info", "verdict": "move|remove|keep|check", "text": "" },
  "alts": [ { "id": "", "why": "" } ],
  "facts": [ { "field": "", "value": "", "tag": "확인|미확인|추정", "src": "", "checked": "YYYY-MM-DD" } ],
  "confidence": "high|mid|low" }
```

## trip.json
The minimal shape `scripts/trip.mjs check` reads. Other fields are kept and ignored.
```json
{ "days": [ { "stops": [ {
  "id": "sample-museum", "name": "Sample Museum", "date": "2030-01-01",
  "lat": 0.0, "lng": 0.0,
  "closed_days": ["Mon"], "closed_dates": ["2030-01-02"],
  "facts": [ { "src": "https://example.com/museum", "checked": "2029-12-01" } ]
} ] } ],
  "facilities": [ {
    "id": "sample-clinic", "kind": "clinic",
    "lat": 0.0, "lng": 0.0,
    "hours": "09:00-21:00", "closed_days": ["Sun"],
    "facts": [ { "src": "https://example.com/clinic", "checked": "2029-12-01" } ]
  } ]
}
```
- Merging a brief result into a stop adds `date` (the visit date) and `name`.
- `lat`, `lng`: numbers, not strings.
- `closed_days`: array of `Mon` `Tue` `Wed` `Thu` `Fri` `Sat` `Sun` (any case; full names are rejected). Convert at merge.
- `closed_dates`: array of `YYYY-MM-DD`. Both closure arrays may be omitted.
- `facts`: at least one with a non-empty `src` and a `checked` date, on every stop.
- `facilities` is optional; `check` ignores it (kept, not checked).
