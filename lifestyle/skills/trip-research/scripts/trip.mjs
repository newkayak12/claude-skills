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

function checkStop(stop) {
  const problems = [];
  if (!Number.isFinite(stop?.lat) || !Number.isFinite(stop?.lng)) problems.push('no coordinates');
  const sourced = (f) => typeof f?.src === 'string' && f.src.trim() !== '' && weekdayOf(f.checked) !== null;
  if (!Array.isArray(stop?.facts) || !stop.facts.some(sourced)) problems.push('no source with a checked date');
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
  return problems;
}

export function checkTrip(trip) {
  if (!Array.isArray(trip?.days) || !trip.days.every((d) => Array.isArray(d?.stops))) {
    throw new Error('expected { "days": [ { "stops": [...] } ] }');
  }
  let stops = 0;
  const problems = [];
  trip.days.forEach((day, d) => {
    day.stops.forEach((stop, s) => {
      stops += 1;
      const label = String(stop?.id || stop?.name || `#${s + 1}`).replace(/\s+/g, ' ');
      for (const p of checkStop(stop)) problems.push(`day ${d + 1} stop ${label}: ${p}`);
    });
  });
  if (stops === 0) throw new Error('no stops to check');
  return { stops, problems };
}

const OCTET = String.raw`\.(?:25[0-5]|2[0-4]\d|1?\d?\d)`;
const PRIVATE_IP = String.raw`(?<![\d.])(?:(?:10|127)(?:${OCTET}){3}|192\.168(?:${OCTET}){2}|172\.(?:1[6-9]|2\d|3[01])(?:${OCTET}){2})(?!\d|\.\d)`;

const PATTERNS = [
  ['email', /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g],
  // +cc form, then grouped digits. No dot separators: decimals and coordinates must not match.
  ['phone', /(?<![\w.+-])(?:\+\d{1,3}[ -]?(?:\(\d{1,4}\)[ -]?)?\d(?:[ -]?\d){6,11}|\d{2,4}-\d{3,4}-\d{4}|0\d{1,3} \d{3,4} \d{4}|\d{3} \d{3} \d{4}|\(\d{2,4}\) ?\d{3,4}[ -]\d{4})(?![\w-]|\.\d)/g],
  ['private-ip', new RegExp(PRIVATE_IP, 'g')],
  ['private-host', /(?<![\w.-])(?:[A-Za-z0-9-]+\.)+(?:local|internal|lan)(?![\w-]|\.\w)/gi],
];

const BOOKING_KEYWORD = /booking|reservation|confirmation|\bPNR\b|예약\s?번호/gi;
// A code is upper-case or digits and has at least one digit, so "booking needed" is not one.
const BOOKING_CODE = /(?<![\w.-])(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{4,}(?![A-Za-z0-9_]|\.\d)/g;
const BOOKING_REACH = 30;

// Only all-digit tokens are ever excused: an amount with a currency, or a URL path segment.
function isPriceOrPathNumber({ 0: code, index, input }) {
  if (!/^\d+$/.test(code)) return false;
  const before = input.slice(0, index);
  return /[$€£¥₩]\s?$/.test(before)
    || /^\s?(?:(?:yen|won|KRW|JPY|USD|EUR)(?![A-Za-z])|원|円|엔)/i.test(input.slice(index + code.length))
    || /https?:\/\/[^\s?#]*\/$/.test(before);
}

export function scanLine(line) {
  const hits = PATTERNS.flatMap(([kind, re]) => [...line.matchAll(re)].map((m) => ({ kind, match: m[0] })));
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
      text.split('\n').forEach((line, i) => {
        for (const h of scanLine(line)) hits.push(`${file}:${i + 1}: ${h.kind}: ${h.match}`);
      });
    }
  }
  return { files, hits };
}

function main([command, ...args]) {
  let found;
  let clean;
  if (command === 'check' && args.length === 1) {
    const { stops, problems } = checkTrip(JSON.parse(readFileSync(args[0], 'utf8')));
    found = problems;
    clean = `ok: ${stops} stops checked`;
  } else if (command === 'privacy' && args.length > 0) {
    const { files, hits } = scanPaths(args);
    found = hits;
    clean = `ok: no hits in ${files} files`;
  } else {
    throw new Error('usage: trip.mjs check <trip.json> | trip.mjs privacy <path...>');
  }
  console.log(found.length ? found.join('\n') : clean);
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
