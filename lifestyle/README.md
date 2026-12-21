# lifestyle

**English** · [한국어](KOR.md)

Skills for everyday life. The first one is trip research: your map links, bookings and fixed times
become itinerary data that has been checked, with a source and check date for every fact.

## Install & Uninstall

```bash
/plugin install lifestyle@newkayak12-claude-skills
/plugin uninstall lifestyle@newkayak12-claude-skills
```

> **trophy rides along.** From this version, the first interactive session after you install or update this plugin installs [trophy](../trophy/README.md) (achievements) once, in user scope, if you don't have it. Nothing is sent until you say yes; uninstalling trophy is respected (it is never reinstalled). To opt out beforehand: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. Needs `sh` (Windows without one is not covered).

## Skills

### `trip-research`

Researches an itinerary day by day, from your front door and back: each stop open on its date, how
to get there, fallbacks for fixed-departure transfers, payments, weather and risks. A conflict is
raised with alternatives; the order changes only when you choose. It does not book or buy, and it
does not build a trip app.

```
Here are my map links and bookings, build the day-by-day itinerary data.
```

Without a private trip kit it writes `trip.json` and a short `trip.md` in the folder you name. Two
checks come with it (Node, no dependencies), run from the skill's folder:

```bash
node scripts/trip.mjs check <trip.json>    # coordinates, sources with check dates, closed days and dates
node scripts/trip.mjs privacy <path...>    # emails, phone numbers, booking codes, private IPs and hostnames
```

Both exit 0 when clean, 1 with one line per finding, 2 on unreadable input. `privacy` matches
patterns only: names and passport data still need your own read before you share anything.

---

## Status

- 0.5.0 — trip-research: each stop's research reply lists walkable facilities nearby, and the privacy check flags bare hotlines (1330, 120, 112) outside phone fields.
- 0.4.0 — trip-research: the privacy check catches dotted phone numbers (051.123.4567) outside `phone`, and `check` rejects weather data without a forecast or normal and a sunset.
- 0.3.0 — trip-research brief has a weather/sunset template and day/phone forms; the privacy check flags phone numbers in notes and non-phone facts.
- 0.2.0 — trip-research reports coordinates it could not confirm, plans the home leg, weather, sunset and the return leg, and passes phone facts through the privacy check; `check` reports unsourced facts, a malformed issue and the source count.
- 0.1.0 — first release: trip-research.
