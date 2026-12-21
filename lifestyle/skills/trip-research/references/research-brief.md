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
- facilities within about 10 minutes' walk of the place: a public toilet and a convenience store at least; pharmacy and ATM (foreign cards) when there are any. Walk minutes = distance × 1.3 ÷ 80 m/min, tagged [추정] unless a map gives it. When one map source fails, try another (OpenStreetMap node/Nominatim pages, other map sites) before giving up. An empty `facilities` is allowed only when every source tried failed, and then `note` names the sources tried.
- risks on that date (weather, closures, crowds) and 1-2 alternatives nearby if it may fail
Rules:
- Tag every value [확인] (official, dated), [미확인] (found, not confirmed), [추정] (estimated, say how).
- Never invent a phone number, coordinates, price or time. Unknown stays empty with a note.
- Unknown coordinates: write `lat` and `lng` as `null` explicitly; never omit them.
- One value per field (`phone` is one number and nothing else).
- A phone number appears nowhere in the result except the `phone` field, and only the venue's own: never in `note`, `alts`, `move`, `issue.text` or a non-`phone` fact.
- A neighbour or trip-wide number (tourism office, travel hotline, emergency number, mall, an alternative's number) goes on its own object, the same shape as the template's facility, in the `facilities` array, or is left out. `phone` is empty unless it is that facility's own number.
- Each facility `id` starts with this stop's `id` and a hyphen, e.g. `<stop-id>-toilet`; a second of the same kind is `<stop-id>-toilet-2`.
- Times (`hours`, `last`) are HH:MM, e.g. `10:00-18:00`. Fares are one amount or use a thousands separator (`1,500원`), never a bare digit range without separators.
- Return bare JSON: no code fence, no text before or after.
- `closed_days` values are Mon Tue Wed Thu Fri Sat Sun only, no full or local names.
- `facts`: one entry per field value preferred, `field` naming it, each with its source URL and the date you checked it. The venue's number may be a fact (`"field": "phone"`, the number alone as `value`).
- `src` is a URL starting with `http://` or `https://`, never "none" or empty.
- An [추정] fact cites the URL it was estimated from. An estimate with no URL is written in `note`, not in `facts`.
- `issue` is `null` or an object as below, never a string.
Return exactly this JSON, nothing else:
{ "id": "<slug>", "name_ko": "", "name_local": "", "lat": null, "lng": null,
  "hours": "", "closed_days": [], "closed_dates": [], "phone": "", "url": "",
  "move": { "mode": "", "line": "", "fare": "", "cost": null, "per": "person|group", "currency": "", "last": "" },
  "pay": { "onsite": "", "cash_only": false },
  "issue": null | { "level": "high|mid|info", "verdict": "move|remove|keep|check", "text": "" },
  "alts": [ { "id": "", "why": "" } ],
  "note": "",
  "facts": [ { "field": "", "value": "", "tag": "확인|미확인|추정", "src": "", "checked": "YYYY-MM-DD" } ],
  "facilities": [ { "id": "", "kind": "toilet|convenience|pharmacy|atm|clinic|police|other", "name": "", "phone": "", "walk_min": null, "lat": null, "lng": null, "src": "", "checked": "YYYY-MM-DD" } ],
  "confidence": "high|mid|low" }
```

## Weather and sunset (one subagent per trip)
Today: <YYYY-MM-DD>. Place: <city, coordinates>. Trip dates: <YYYY-MM-DD, one per day>.
Find each trip day's weather and the sunset time at that place. Official sources first (national weather service, then maps and weather sites). Never invent a temperature, time or URL; an unknown value stays empty with a note. Return exactly one JSON object per trip day, in this shape:
```json
{ "date": "2030-01-01", "forecast": "clear, 2 to 9 C", "sunset": "17:05",
  "src": "https://example.com/weather", "checked": "2029-12-28",
  "facts": [ { "field": "sunset", "value": "17:05", "src": "https://example.com/sun", "checked": "2029-12-28" } ] }
```
- One day: return the object above. Several days: return one JSON array of such objects, one per trip day in date order, each with its own `date`.
- Day within 16 days of Today: `forecast`. Later: `normal` (climate average). Keep one of the two and drop the other.
- Keys are only `date`, `forecast` or `normal`, `sunset`, `src`, `checked`, `facts`. No `kind`, no `summary`.
- `sunset` is HH:MM; `src` is an http(s) URL; `checked` is YYYY-MM-DD. A second source goes in `facts`.
- No phone numbers.
- Return bare JSON: no code fence, no text before or after.

Operator only, not sent: fill the three placeholders and send the text above verbatim. Merged as `days[i].weather`, as returned: a single object for a one-day trip; for an array, element i goes to day i unchanged.

## trip.json
The trip data shape. `scripts/trip.mjs check` reads the stops and each day's `weather`, and counts the distinct `src` URLs over the whole file (`sources: <n> distinct URLs`); other fields are kept and ignored.
```json
{ "home": { "name": "Sample Home", "lat": null, "lng": null,
    "facts": [ { "field": "name", "value": "Sample Home", "src": "https://example.com/home", "checked": "2029-12-01" } ] },
  "days": [ {
    "weather": { "forecast": "clear", "sunset": "17:00", "src": "https://example.com/weather", "checked": "2029-12-28" },
    "return": { "mode": "train", "line": "Sample Line", "last": "23:00", "fare": "",
      "facts": [ { "field": "last", "value": "23:00", "src": "https://example.com/train", "checked": "2029-12-01" } ] },
    "stops": [ {
      "id": "sample-museum", "name": "Sample Museum", "date": "2030-01-01",
      "lat": 0.0, "lng": 0.0, "phone": "",
      "closed_days": ["Mon"], "closed_dates": ["2030-01-02"],
      "facts": [ { "field": "closed_days", "value": "Mon", "src": "https://example.com/museum", "checked": "2029-12-01" },
        { "field": "phone", "value": "02-XXX-XXXX", "src": "https://example.com/museum", "checked": "2029-12-01" } ]
    } ] } ],
  "facilities": [ {
    "id": "sample-clinic", "kind": "clinic",
    "lat": 0.0, "lng": 0.0, "phone": "",
    "hours": "09:00-21:00", "closed_days": ["Sun"],
    "facts": [ { "field": "hours", "value": "09:00-21:00", "src": "https://example.com/clinic", "checked": "2029-12-01" } ]
  } ]
}
```
- Merging a brief result into a stop adds `date` (the visit date) and `name`.
- `lat`, `lng`: numbers, not strings, or both `null` when unknown (`check` lists the stop as `unconfirmed`, not a failure). Omitted or only one `null` fails.
- Day `weather`: `forecast` or `normal`, plus `sunset`, `src`, `checked`. An object missing (or with an empty) `forecast`/`normal` or `sunset` fails `check`; a day without the object is listed `unconfirmed`.
- `home` and the day's `return` leg are kept, not checked (their `src` included).
- `phone` on a stop or facility: the venue's public number, alone. `privacy` does not hit it there, or as the whole value of a `phone` fact on a stop or facility, in a trip `.json`; a number anywhere else is a hit.
- `closed_days`: array of `Mon` `Tue` `Wed` `Thu` `Fri` `Sat` `Sun` (any case; full names are rejected). Convert at merge.
- `closed_dates`: array of `YYYY-MM-DD`. Both closure arrays may be omitted.
- `facts`: on every stop, at least one with a `checked` date; `check` reports each stop fact whose `src` is not an `http://` or `https://` URL.
- `issue` on a stop: absent, `null` or `{ level, verdict, text }` as in the brief, never a string; `check` reports any other shape.
- `facilities` is optional; `check` does not check it (kept; its `src` URLs are still counted). A stop reply's `facilities` merge here by `id` (unique: each starts with the stop's `id`), each given `near` (the stop's `id`); none stay under a stop, where a phone is a privacy hit.
