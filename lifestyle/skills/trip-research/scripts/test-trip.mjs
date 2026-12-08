// Positive privacy samples are joined at runtime: `trip.mjs privacy lifestyle/` must stay clean
// over this file too.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTrip, scanLine } from './trip.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'trip.mjs');
const TMP = mkdtempSync(join(tmpdir(), 'trip-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

const run = (args, env = {}) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

let n = 0;
const file = (text, name = `f${++n}.txt`) => {
  const path = join(TMP, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};

// 2026-12-07 is a Monday.
const stop = (over = {}) => ({
  id: 'museum', name: 'Fake Museum', date: '2026-12-07', lat: 1.5, lng: 2.5,
  closed_days: [], closed_dates: [],
  facts: [{ src: 'https://example.com/museum', checked: '2026-12-01' }],
  ...over,
});
const weather = { forecast: 'clear', sunset: '17:15', src: 'https://example.com/w', checked: '2026-12-01' };
const trip = (...stops) => file(JSON.stringify({ days: [{ weather, stops }] }), `t${++n}.json`);

const problem = (over, text) => {
  const r = run(['check', trip(stop(over))]);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, `day 1 stop museum: ${text}\n`);
};

test('check: missing coordinates', () => {
  problem({ lat: undefined }, 'no coordinates');
  problem({ lng: '2.5' }, 'no coordinates');
});

test('check: missing source', () => {
  problem({ facts: [] }, 'no source with a checked date');
  problem({ facts: [{ src: 'https://example.com/x' }] }, 'no source with a checked date');
  problem({ facts: [{ src: ' ', checked: '2026-12-01' }] }, 'no source with a checked date');
});

test('check: missing or impossible date', () => {
  problem({ date: undefined }, 'no date');
  problem({ date: '2026-02-30' }, 'no date');
});

test('check: stop on a closed weekday, same under any TZ', () => {
  problem({ closed_days: ['Mon'] }, 'closed on Mon (2026-12-07)');
  const path = trip(stop({ closed_days: ['Mon'] }));
  for (const TZ of ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
    assert.equal(run(['check', path], { TZ }).stdout, 'day 1 stop museum: closed on Mon (2026-12-07)\n', TZ);
  }
});

test('check: lowercase closed_days still matches', () => {
  problem({ closed_days: ['mon'] }, 'closed on Mon (2026-12-07)');
  problem({ closed_days: ['MON'] }, 'closed on Mon (2026-12-07)');
});

test('check: a closure value it cannot read is a problem, not a pass', () => {
  problem({ closed_days: ['Monday'] }, 'bad closed_days "Monday"');
  problem({ closed_days: 'Mon' }, 'bad closed_days "Mon"');
  problem({ closed_dates: ['12/07'] }, 'bad closed_dates "12/07"');
});

test('check: stop on a closed date', () => {
  problem({ closed_dates: ['2026-12-07'] }, 'closed on 2026-12-07');
});

test('check: clean file passes', () => {
  const r = run(['check', trip(stop({ closed_days: ['Tue'], closed_dates: ['2026-12-08'] }), stop({ id: 'cafe' }))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'ok: 2 stops checked\n');
});

test('check: day number and stop fallback label', () => {
  const t = { days: [{ weather, stops: [stop()] }, { weather, stops: [stop({ id: undefined, lat: undefined })] }] };
  assert.deepEqual(checkTrip(t), { stops: 2, problems: ['day 2 stop Fake Museum: no coordinates'], unconfirmed: [] });
});

test('check: a newline in id or name cannot add an output line', () => {
  for (const over of [{ id: 'a\nday 9 stop z' }, { id: undefined, name: 'a\r\nday 9 stop z' }]) {
    const { problems } = checkTrip({ days: [{ weather, stops: [stop({ ...over, lat: undefined })] }] });
    assert.deepEqual(problems, ['day 1 stop a day 9 stop z: no coordinates']);
    const { unconfirmed } = checkTrip({ days: [{ weather, stops: [stop({ ...over, lat: null, lng: null })] }] });
    assert.deepEqual(unconfirmed, ['day 1 stop a day 9 stop z: coordinates']);
  }
});

test('check: both coordinates null is unconfirmed and exits 0; one null is still a problem', () => {
  const r = run(['check', trip(stop({ lat: null, lng: null }))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'unconfirmed: day 1 stop museum: coordinates\nok: 1 stops checked, 1 unconfirmed\n');
  problem({ lat: null }, 'no coordinates');
  problem({ lng: null }, 'no coordinates');
});

test('check: a day without a weather object is unconfirmed, next to any real problem', () => {
  for (const bad of [undefined, null, 'sunny', []]) {
    const r = run(['check', file(JSON.stringify({ days: [{ weather: bad, stops: [stop()] }] }), `w${++n}.json`)]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout, 'unconfirmed: day 1: weather\nok: 1 stops checked, 1 unconfirmed\n');
  }
  const r = run(['check', file(JSON.stringify({ days: [{ stops: [stop({ facts: [] })] }] }), 'wp.json')]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stdout, 'day 1 stop museum: no source with a checked date\nunconfirmed: day 1: weather\n');
});

test('check: unparsable JSON, missing file, wrong shape and usage errors exit 2', () => {
  for (const args of [
    ['check', file('{ not json', 'bad.json')],
    ['check', join(TMP, 'absent.json')],
    ['check', file('{}', 'nodays.json')],
    ['check', file('{"days":[]}', 'empty.json')],
    ['check', file('{"days":[{}]}', 'nostops.json')],
    ['check'],
    ['privacy'],
    ['privacy', join(TMP, 'absent')],
    ['nope'],
  ]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.notEqual(r.stderr, '', args.join(' '));
  }
});

const kinds = (line) => scanLine(line).map((h) => `${h.kind}: ${h.match}`);

test('privacy: finds an email', () => {
  const email = ['someone', 'example.com'].join('@');
  const path = file(`first\nwrite to ${email}.\n`, 'mail.md');
  const r = run(['privacy', path]);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, `${path}:2: email: ${email}\n`);
});

test('privacy: finds a phone number', () => {
  for (const phone of [
    ['+00', '10', '0000', '0000'].join(' '),
    ['+00', ['10', '0000', '0000'].join('-')].join(' '),
    ['000', '0000', '0000'].join('-'),
    ['00', '000', '0000'].join('-'),
    ['000', '0000', '0000'].join(' '),
    ['(555)', '555-0100'].join(' '),
    ['202', '555', '0100'].join(' '),
    ['(000)', '000', '0000'].join(' '),
  ]) {
    assert.deepEqual(kinds(`call ${phone} today`), [`phone: ${phone}`]);
  }
});

const venue = ['000', '0000', '0000'].join('-');
const personal = ['000', '1111', '2222'].join('-');
const venueTrip = () => ({
  days: [{ weather, stops: [stop({ phone: venue })] }],
  facilities: [{ id: 'clinic', phone: venue }],
});
const privacy = (text, name = `p${++n}.json`) => {
  const path = file(text, name);
  return { path, ...run(['privacy', path]) };
};

test('privacy: a venue phone on a stop or facility of a trip.json is not a hit', () => {
  for (const indent of [0, 2]) {
    const r = privacy(JSON.stringify(venueTrip(), null, indent));
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
});

test('privacy: a number under any other key is a hit, the venue phones still excused', () => {
  for (const [number, add] of [
    [personal, (t) => { t.home = { phone: personal }; }],
    [venue, (t) => { t.home = { phone: venue }; }],
    [venue, (t) => { t.phone = venue; }],
    [venue, (t) => { t.travellers = [{ phone: venue }]; }],
    [venue, (t) => { t.days[0].phone = venue; }],
    [venue, (t) => { t.days[0].return = { phone: venue }; }],
    [venue, (t) => { t.days[0].stops[0].contact = { phone: venue }; }],
    [venue, (t) => { t.days[0].stops[0].emergency_phone = venue; }],
    [venue, (t) => { t.days[0].stops[0].note = `call ${venue}`; }],
  ]) {
    const t = venueTrip();
    add(t);
    const r = privacy(JSON.stringify(t));
    assert.equal(r.status, 1, `${add}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, `${r.path}:1: phone: ${number}\n`, String(add));
  }
});

test('privacy: excusing the phone field never excuses the rest of its line', () => {
  const pretty = JSON.stringify(venueTrip(), null, 2);
  const pair = `"phone": "${venue}"`;
  const r = privacy(pretty.replace(pair, `${pair}, "note": "call ${personal}"`));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const line = pretty.split('\n').findIndex((l) => l.includes(pair)) + 1;
  assert.equal(r.stdout, `${r.path}:${line}: phone: ${personal}\n`);
});

test('privacy: a phone field holding more than one number as its whole value excuses none', () => {
  const t = venueTrip();
  t.days[0].stops[0].phone = `${venue} / ${personal}`;
  t.facilities[0].phone = `call ${personal}`;
  const r = privacy(JSON.stringify(t));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const hit = (number) => `${r.path}:1: phone: ${number}\n`;
  assert.equal(r.stdout, hit(venue) + hit(personal) + hit(personal));
});

test('privacy: whitespace around a venue phone value is still the whole value', () => {
  const t = venueTrip();
  t.days[0].stops[0].phone = ` ${venue} `;
  const r = privacy(JSON.stringify(t));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('privacy: a phone value shadowed by a repeated key is a hit', () => {
  for (const last of ['""', 'null']) {
    const r = privacy(`{"days":[{"stops":[{"phone":"${personal}","phone":${last}}]}]}`);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${personal}\n`);
  }
});

test('privacy: a venue-looking phone outside a parsable trip.json is a hit', () => {
  for (const [text, name] of [
    [`"phone": "${venue}"`, 'phone.md'],
    [JSON.stringify(venueTrip()), 'trip.txt'],
    [JSON.stringify({ facilities: [{ phone: venue }] }), 'nodays.json'],
    [`{ "days": [ { "stops": [ { "phone": "${venue}" } ] } ], `, 'broken.json'],
  ]) {
    const r = privacy(text, `outside/${name}`);
    assert.equal(r.status, 1, name + r.stdout + r.stderr);
    assert.match(r.stdout, /: phone: /, name);
  }
});

test('privacy: an out-of-range octet is not a private IP', () => {
  for (const ip of [['10', 999, 999, 999], ['192', 168, 300, 1], ['172', 16, 0, 256]]) {
    assert.deepEqual(kinds(`ssh ${ip.join('.')}`), [], ip.join('.'));
  }
  const top = ['10', 255, 249, 199].join('.');
  assert.deepEqual(kinds(`ssh ${top}`), [`private-ip: ${top}`]);
});

test('privacy: prices and URL path numbers are not booking codes; numeric codes still are', () => {
  for (const line of [
    'reservation fee 10000 yen',
    '예약번호 발급 수수료 15000원',
    'booking deposit ₩20000',
    'booking: https://example.com/p/12345',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
  const code = ['123', '456'].join('');
  for (const line of [
    `booking ${code}`,
    `booking fee 10000 yen, ref ${code}`,
    `https://example.com/x?confirmation=${code}`,
  ]) {
    assert.deepEqual(kinds(line), [`booking-code: ${code}`], line);
  }
});

test('privacy: finds a private IP and a private hostname', () => {
  for (const ip of [['10', 0, 0, 1], ['172', 16, 0, 1], ['172', 31, 9, 9], ['192', 168, 0, 1], ['127', 0, 0, 1]]) {
    assert.deepEqual(kinds(`ssh ${ip.join('.')}:22`), [`private-ip: ${ip.join('.')}`]);
  }
  for (const suffix of ['local', 'internal', 'lan']) {
    const host = ['nas', suffix].join('.');
    assert.deepEqual(kinds(`http://${host}/x`), [`private-host: ${host}`]);
  }
  assert.deepEqual(kinds(`${[172, 32, 0, 1].join('.')} and settings.local.json and *.local`), []);
});

test('privacy: finds a booking code near its keyword', () => {
  const code = ['AB', '12', 'CD'].join('');
  for (const line of [
    `booking ${code}`,
    `Reservation number: ${code}`,
    `confirmation code is ${code}.`,
    `PNR=${code}`,
    `예약번호 ${code}`,
    `"booking": "${code}"`,
  ]) {
    assert.deepEqual(kinds(line), [`booking-code: ${code}`], line);
  }
});

test('privacy: booking prose is not a hit', () => {
  for (const line of [
    'booking needed, where to get off',
    'reservation needed?',
    'On-site payment / cash only / reservation needed marked',
    'grep for emails, phone numbers, booking codes, names',
    'Booking numbers, seats, guest names',
    'BOOKING CONFIRMATION REQUIRED',
    'booking for 2026-12-07 at 19:00',
    'SHA256 checksum',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
});

test('privacy: ISO date and coordinates are not phone hits', () => {
  for (const line of [
    'checked 2026-12-07, again 2026-12-08T09:00:00+09:00',
    '37.5665, 126.9780',
    '"lat": -33.8567844, "lng": +151.2152967',
    '2026-12-07 2026-12-08',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
});

test('privacy: clean files pass; recurses, skips .git, node_modules and binaries', () => {
  const email = ['someone', 'example.com'].join('@');
  file('reservation needed\n', 'tree/a/b/clean.md');
  file(email, 'tree/.git/config');
  file(email, 'tree/node_modules/pkg/readme');
  file(`\0${email}`, 'tree/image.bin');
  const clean = run(['privacy', join(TMP, 'tree')]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.equal(clean.stdout, 'ok: no hits in 1 files\n');

  const nested = file(email, 'tree/a/b/hit.md');
  const hit = run(['privacy', join(TMP, 'tree')]);
  assert.equal(hit.status, 1);
  assert.equal(hit.stdout, `${nested}:1: email: ${email}\n`);
});
