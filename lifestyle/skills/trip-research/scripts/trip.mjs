#!/usr/bin/env node
// trip.mjs check <trip.json> | privacy <path...>. Exit 0 clean, 1 findings, 2 usage or unreadable input.
import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Parsed as UTC so the weekday never depends on the machine's TZ.
function weekdayOf(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) return null;
  return WEEKDAYS[d.getUTCDay()];
}

// Case-sensitive and untrimmed: a source is the link exactly as written.
const isUrl = (src) => typeof src === 'string' && /^https?:\/\//.test(src);

const ISSUE_LEVELS = ['high', 'mid', 'info'];
const ISSUE_VERDICTS = ['move', 'remove', 'keep', 'check'];
const isIssue = (v) => ISSUE_LEVELS.includes(v.level) && ISSUE_VERDICTS.includes(v.verdict) && typeof v.text === 'string';

function checkStop(stop) {
  const problems = [];
  const unknown = stop?.lat === null && stop?.lng === null;
  if (!unknown && (!Number.isFinite(stop?.lat) || !Number.isFinite(stop?.lng))) problems.push('no coordinates');
  const sourced = (f) => typeof f?.src === 'string' && f.src.trim() !== '' && weekdayOf(f.checked) !== null;
  if (!Array.isArray(stop?.facts) || !stop.facts.some(sourced)) problems.push('no source with a checked date');
  (Array.isArray(stop?.facts) ? stop.facts : []).forEach((f, i) => {
    if (!isUrl(f?.src)) problems.push(`fact ${i + 1} src not a URL: ${JSON.stringify(f?.src ?? null)}`);
  });
  const weekday = weekdayOf(stop?.date);
  if (!weekday) problems.push('no date');

  // An unreadable closure value would otherwise pass as "open".
  const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const bad = (field, v) => problems.push(`bad ${field} ${JSON.stringify(v)}`);
  for (const v of list(stop?.closed_days)) {
    const day = WEEKDAYS.find((w) => w.toLowerCase() === String(v).toLowerCase());
    if (!day || !Array.isArray(stop.closed_days)) bad('closed_days', v);
    else if (day === weekday) problems.push(`closed on ${day} (${stop.date})`);
  }
  for (const v of list(stop?.closed_dates)) {
    if (!weekdayOf(v) || !Array.isArray(stop.closed_dates)) bad('closed_dates', v);
    else if (v === stop.date) problems.push(`closed on ${v}`);
  }
  if (stop?.issue != null && !isIssue(stop.issue)) bad('issue', stop.issue);
  return problems;
}

const isTrip = (trip) => Array.isArray(trip?.days) && trip.days.every((d) => Array.isArray(d?.stops));

export function checkTrip(trip) {
  if (!isTrip(trip)) throw new Error('expected { "days": [ { "stops": [...] } ] }');
  let stops = 0;
  const problems = [];
  const unconfirmed = [];
  trip.days.forEach((day, d) => {
    const { weather } = day;
    if (typeof weather !== 'object' || weather === null || Array.isArray(weather)) {
      unconfirmed.push(`day ${d + 1}: weather`);
    } else {
      const filled = (v) => typeof v === 'string' && v.trim() !== '';
      if (!filled(weather.forecast) && !filled(weather.normal)) problems.push(`day ${d + 1}: weather has no forecast or normal`);
      if (!filled(weather.sunset)) problems.push(`day ${d + 1}: weather has no sunset`);
    }
    day.stops.forEach((stop, s) => {
      stops += 1;
      const label = String(stop?.id || stop?.name || `#${s + 1}`).replace(/\s+/g, ' ');
      for (const p of checkStop(stop)) problems.push(`day ${d + 1} stop ${label}: ${p}`);
      if (stop?.lat === null && stop?.lng === null) unconfirmed.push(`day ${d + 1} stop ${label}: coordinates`);
    });
  });
  if (stops === 0) throw new Error('no stops to check');
  return { stops, problems, unconfirmed };
}

// Every "src" at any depth counts, checked section or not.
// An explicit stack: recursion would overflow on deep nesting that JSON.parse accepts.
function sourceUrls(trip) {
  const found = new Set();
  const stack = [trip];
  while (stack.length) {
    for (const [key, v] of Object.entries(stack.pop())) {
      if (key === 'src' && isUrl(v)) found.add(v);
      else if (typeof v === 'object' && v !== null) stack.push(v);
    }
  }
  return found;
}

const OCTET = String.raw`\.(?:25[0-5]|2[0-4]\d|1?\d?\d)`;
const PRIVATE_IP = String.raw`(?<![\d.])(?:(?:10|127)(?:${OCTET}){3}|192\.168(?:${OCTET}){2}|172\.(?:1[6-9]|2\d|3[01])(?:${OCTET}){2})(?!\d|\.\d)`;

const PATTERNS = [
  ['email', /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g],
  // +cc form, then grouped digits. A dotted form needs at least 3 groups and a final group of 4
  // digits, so decimals, coordinates, IPs, dates and dot-thousands prices do not match.
  // Known misses: 1588.1234 (reads as a decimal), a hotline with no phone word within 30 chars,
  // a number glued to a label dot (T.051.123.4567), 1.202.555.0100 without a plus, (051).123.4567.
  // Lines are raw JSON, so the letter of an escaped \n, \t or \r may touch the number.
  ['phone', /(?:(?<![\w.+-])|(?<=\\[ntr]))(?:\+\d{1,3}[ -]?(?:\(\d{1,4}\)[ -]?)?\d(?:[ -]?\d){6,11}|\+\d{1,3}\.\d{1,4}\.\d{3,4}\.\d{4}|\d{2,4}-\d{3,4}-\d{4}|0\d{1,3} \d{3,4} \d{4}|0\d{1,3}\.\d{3,4}\.\d{4}|\d{3} \d{3} \d{4}|\d{3}\.\d{3}\.\d{4}|\(\d{2,4}\) ?\d{3,4}[ -]\d{4}|1[5-8]\d{2}-\d{4})(?![\w-]|\.\d)/g],
  ['private-ip', new RegExp(PRIVATE_IP, 'g')],
  ['private-host', /(?<![\w.-])(?:[A-Za-z0-9-]+\.)+(?:local|internal|lan)(?![\w-]|\.\w)/gi],
];

const BOOKING_KEYWORD = /booking|reservation|confirmation|\bPNR\b|예약\s?번호/gi;
// A code is upper-case or digits and has at least one digit, so "booking needed" is not one.
const BOOKING_CODE = /(?<![\w.-])(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{4,}(?![A-Za-z0-9_]|\.\d)/g;
const BOOKING_REACH = 30;

const HOTLINES = ['112', '119', '120', '1330'];
// Standing alone: no glyph before that makes it part of a longer number, price or path, and no unit after.
const HOTLINE = new RegExp(String.raw`(?<![\w.,+\-/:#₩$€£¥])(?:${HOTLINES.join('|')})(?![\w%-]|\.\d|,\d)(?!\s?(?:[원번분명년층]|(?:m|km|min)(?![A-Za-z])))`, 'g');
const HOTLINE_REACH = 30;
// Latin words need a letter-free edge, so "hotel", "Intel" and "fireworks" are not cues.
const HOTLINE_CUE = /(?<![A-Za-z])(?:call|dial|tel|phone|hotline|helpline|emergency|police|ambulance|fire)(?![A-Za-z])|☎|📞|전화|신고|안내|콜센터|핫라인|긴급|경찰|소방|구급|다산/i;

// Only all-digit tokens are ever excused: an amount with a currency, or a URL path segment.
function isPriceOrPathNumber({ 0: code, index, input }) {
  if (!/^\d+$/.test(code)) return false;
  const before = input.slice(0, index);
  return /[$€£¥₩]\s?$/.test(before)
    || /^\s?(?:(?:yen|won|KRW|JPY|USD|EUR)(?![A-Za-z])|원|円|엔)/i.test(input.slice(index + code.length))
    || /https?:\/\/[^\s?#]*\/$/.test(before);
}

// The 8-digit representative form (15xx-xxxx) also reads as a won price range or a year range.
function isRangeNotPhone({ 0: code, index, input }) {
  const pair = /^(\d{4})-(\d{4})$/.exec(code);
  if (!pair || !/^1[5-8]/.test(code)) return false;
  return /[$€£¥₩]\s?$/.test(input.slice(0, index))
    || /^\s?(?:(?:yen|won|KRW|JPY|USD|EUR)(?![A-Za-z])|원|円|엔|년|年)/i.test(input.slice(index + code.length))
    || (+pair[2] > +pair[1] && +pair[2] - +pair[1] <= 100);
}

// A venue's number is public only in its "phone" field, or as the "value" of its fact whose "field"
// is "phone", so both are found by path, never by value.
const VENUE_PHONE_PATHS = new Set(['["days",0,"stops",0,"phone"]', '["facilities",0,"phone"]']);
const VENUE_FACT_PATHS = new Set(['["days",0,"stops",0,"facts",0]', '["facilities",0,"facts",0]']);

// [start, end) offsets of those string values; none unless the text parses as a trip.
function venuePhoneSpans(text) {
  try {
    if (!isTrip(JSON.parse(text))) return [];
  } catch {
    return [];
  }
  const open = []; // one path segment per open container: 0 in an array, the latest key in an object
  const starts = []; // the offset of each open container
  // All three are by object. A repeated key drops everything under its earlier value, as JSON.parse does.
  const spans = new Map();
  const factValues = new Map();
  const phoneFacts = new Set(); // matched to factValues only at the end: "field" may follow "value"
  const keyAt = (depth) => `${starts[depth]} ${open[depth]}`; // one key of one object
  const found = (start, end) => ({ span: [start, end], under: new Set(starts.map((_, depth) => keyAt(depth))) });
  for (const { 0: token, index } of text.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}]/g)) {
    const end = index + token.length;
    if (token === '[' || token === '{') {
      open.push(token === '[' ? 0 : '');
      starts.push(index);
    } else if (token === ']' || token === '}') {
      open.pop();
      starts.pop();
    } else if (/^\s*:/.test(text.slice(end))) {
      open[open.length - 1] = JSON.parse(token);
      const key = keyAt(open.length - 1);
      for (const map of [spans, factValues]) {
        for (const [object, { under }] of map) if (under.has(key)) map.delete(object);
      }
      if (open.at(-1) === 'field') phoneFacts.delete(starts.at(-1));
    } else if (VENUE_PHONE_PATHS.has(JSON.stringify(open))) spans.set(starts.at(-1), found(index, end));
    else if (VENUE_FACT_PATHS.has(JSON.stringify(open.slice(0, -1)))) {
      if (open.at(-1) === 'value') factValues.set(starts.at(-1), found(index, end));
      if (open.at(-1) === 'field' && JSON.parse(token) === 'phone') phoneFacts.add(starts.at(-1));
    }
  }
  const facts = [...phoneFacts].flatMap((fact) => (factValues.has(fact) ? [factValues.get(fact)] : []));
  return [...spans.values(), ...facts].map(({ span }) => span);
}

export function scanLine(line, venueSpans = []) {
  // Excused only when the match is the whole quoted value, so a second number in the field stays a hit.
  const venue = (m) => venueSpans.some(([start, end]) => {
    const after = m.index + m[0].length;
    // The line is raw JSON, so a newline or tab beside the number is still its escape here.
    const blank = (frag) => {
      try {
        return !JSON.parse(`"${frag}"`).trim();
      } catch {
        return false;
      }
    };
    return m.index > start && after < end && blank(line.slice(start + 1, m.index)) && blank(line.slice(after, end - 1));
  });
  const hits = PATTERNS.flatMap(([kind, re]) => [...line.matchAll(re)]
    .filter((m) => kind !== 'phone' || (!venue(m) && !isRangeNotPhone(m)))
    .map((m) => ({ kind, match: m[0] })));
  for (const m of line.matchAll(HOTLINE)) {
    const end = m.index + m[0].length;
    const near = [line.slice(Math.max(0, m.index - HOTLINE_REACH), m.index), line.slice(end, end + HOTLINE_REACH)];
    if (near.some((side) => HOTLINE_CUE.test(side)) && !venue(m)) hits.push({ kind: 'phone', match: m[0] });
  }
  const codes = new Set();
  for (const keyword of line.matchAll(BOOKING_KEYWORD)) {
    const start = keyword.index + keyword[0].length;
    const near = line.slice(start, start + BOOKING_REACH + 20).replace(/\d{4}-\d{2}-\d{2}/g, ' ');
    const code = [...near.matchAll(BOOKING_CODE)].find((m) => !isPriceOrPathNumber(m));
    if (code && code.index <= BOOKING_REACH) codes.add(code[0]);
  }
  return [...hits, ...[...codes].map((match) => ({ kind: 'booking-code', match }))];
}

function* filesUnder(path) {
  if (!statSync(path).isDirectory()) {
    yield path;
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (entry.isDirectory() || entry.isFile()) yield* filesUnder(join(path, entry.name));
  }
}

export function scanPaths(paths) {
  let files = 0;
  const hits = [];
  for (const root of paths) {
    for (const file of filesUnder(root)) {
      const text = readFileSync(file, 'utf8');
      if (text.includes('\0')) continue;
      files += 1;
      const venueSpans = file.endsWith('.json') ? venuePhoneSpans(text) : [];
      let offset = 0;
      text.split('\n').forEach((line, i) => {
        const inLine = venueSpans.map(([start, end]) => [start - offset, end - offset]);
        for (const h of scanLine(line, inLine)) hits.push(`${file}:${i + 1}: ${h.kind}: ${h.match}`);
        offset += line.length + 1;
      });
    }
  }
  return { files, hits };
}

function main([command, ...args]) {
  let found;
  let clean;
  let notes = [];
  let tail = []; // printed last whether or not there are findings
  if (command === 'check' && args.length === 1) {
    const trip = JSON.parse(readFileSync(args[0], 'utf8'));
    const { stops, problems, unconfirmed } = checkTrip(trip);
    tail = [`sources: ${sourceUrls(trip).size} distinct URLs`];
    found = problems;
    notes = unconfirmed.map((u) => `unconfirmed: ${u}`);
    clean = `ok: ${stops} stops checked${notes.length ? `, ${notes.length} unconfirmed` : ''}`;
  } else if (command === 'privacy' && args.length > 0) {
    const { files, hits } = scanPaths(args);
    found = hits;
    clean = `ok: no hits in ${files} files`;
  } else {
    throw new Error('usage: trip.mjs check <trip.json> | trip.mjs privacy <path...>');
  }
  console.log([...(found.length ? [...found, ...notes] : [...notes, clean]), ...tail].join('\n'));
  return found.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`trip.mjs: ${error.message}`);
    process.exitCode = 2;
  }
}
