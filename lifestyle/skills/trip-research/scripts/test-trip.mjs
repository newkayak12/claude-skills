// Positive privacy samples are joined at runtime: `trip.mjs privacy lifestyle/` must stay clean
// over this file too.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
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

// The line `check` always prints last.
const sources = (count) => `sources: ${count} distinct URLs\n`;

// 2 sources by default: the weather's and the stop's.
const problem = (over, text, count = 2) => {
  const r = run(['check', trip(stop(over))]);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, `day 1 stop museum: ${text}\n${sources(count)}`);
};

test('check: missing coordinates', () => {
  problem({ lat: undefined }, 'no coordinates');
  problem({ lng: '2.5' }, 'no coordinates');
});

test('check: missing source', () => {
  problem({ facts: [] }, 'no source with a checked date', 1);
  problem({ facts: [{ src: 'https://example.com/x' }] }, 'no source with a checked date');
  problem(
    { facts: [{ src: ' ', checked: '2026-12-01' }] },
    'no source with a checked date\nday 1 stop museum: fact 1 src not a URL: " "',
    1,
  );
});

const good = { src: 'https://example.com/museum', checked: '2026-12-01' };

test('check: a stop fact whose src is not a URL is a problem', () => {
  for (const [src, shown] of [
    ['none', '"none"'],
    ['', '""'],
    [undefined, 'null'],
    [null, 'null'],
    [5, '5'],
    ['HTTPS://example.com/x', '"HTTPS://example.com/x"'],
    [' https://example.com/x', '" https://example.com/x"'],
    ['ftp://example.com/x', '"ftp://example.com/x"'],
  ]) {
    // The good fact keeps the stop "sourced", so the bad one is the only problem.
    problem({ facts: [good, { src, checked: '2026-12-01' }] }, `fact 2 src not a URL: ${shown}`);
  }
});

test('check: an estimated fact needs a URL like any other', () => {
  problem({ facts: [good, { tag: '추정', src: 'none' }] }, 'fact 2 src not a URL: "none"');
});

test('check: both http and https sources pass', () => {
  const r = run(['check', trip(stop({ facts: [good, { src: 'http://example.com/x' }] }))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('check: facts under home, return and facilities are not checked', () => {
  const facts = [{ field: 'x', src: 'none' }, { field: 'y' }];
  const t = {
    home: { facts },
    return: { facts },
    days: [{ weather, return: { facts }, stops: [stop()] }],
    facilities: [{ id: 'clinic', facts }],
  };
  const r = run(['check', file(JSON.stringify(t), 'unchecked.json')]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `ok: 1 stops checked\n${sources(2)}`);
});

const issue = { level: 'high', verdict: 'move', text: 'closed for repairs' };

test('check: an issue that is not a {level, verdict, text} object is a problem', () => {
  for (const wrong of [
    'closed for repairs',
    '',
    false,
    [],
    [issue],
    {},
    { ...issue, level: undefined },
    { ...issue, level: 'low' },
    { ...issue, verdict: undefined },
    { ...issue, verdict: 'drop' },
    { ...issue, text: undefined },
    { ...issue, text: 5 },
  ]) {
    problem({ issue: wrong }, `bad issue ${JSON.stringify(wrong)}`);
  }
});

test('check: an absent, null or well-formed issue passes, extra keys included', () => {
  const fine = [undefined, null, { ...issue, since: '2026-12-01' }];
  for (const level of ['high', 'mid', 'info']) fine.push({ ...issue, level });
  for (const verdict of ['move', 'remove', 'keep', 'check']) fine.push({ ...issue, verdict });
  const r = run(['check', trip(...fine.map((i) => stop({ issue: i })))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

const from = (name) => ({ src: `https://example.com/${name}`, checked: '2026-12-01' });
const sourcedTrip = (stopFacts) => ({
  home: { facts: [from('home')] },
  days: [{ weather: { ...weather, ...from('weather') }, return: { facts: [from('return')] }, stops: [stop({ facts: stopFacts })] }],
  facilities: [{ id: 'clinic', facts: [from('clinic')] }],
});
const checkOf = (t) => run(['check', file(JSON.stringify(t), `s${++n}.json`)]);

test('check: sources are counted in home, weather, return, stops and facilities', () => {
  const r = checkOf(sourcedTrip([from('stop')]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `ok: 1 stops checked\n${sources(5)}`);
});

test('check: a repeated source counts once, by exact string', () => {
  const r = checkOf(sourcedTrip([from('home'), from('stop'), from('stop'), from('stop/')]));
  assert.equal(r.stdout, `ok: 1 stops checked\n${sources(6)}`);
});

test('check: url keys and non-URL sources are not counted', () => {
  const t = sourcedTrip([from('stop')]);
  t.days[0].stops[0].url = 'https://example.com/venue';
  t.facilities[0].url = 'https://example.com/other';
  t.home.facts.push({ src: 'none' }, { src: '' }, { src: 'ftp://example.com/x' });
  const r = checkOf(t);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `ok: 1 stops checked\n${sources(5)}`);
});

test('check: the source count is the last line after problems and unconfirmed, exit still 1', () => {
  const t = sourcedTrip([from('stop')]);
  Object.assign(t.days[0].stops[0], { lat: null, lng: null, closed_days: ['Mon'] });
  const r = checkOf(t);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(
    r.stdout,
    `day 1 stop museum: closed on Mon (2026-12-07)\nunconfirmed: day 1 stop museum: coordinates\n${sources(5)}`,
  );
});

test('check: very deep nesting in an unrelated key does not change the exit code', () => {
  // Spliced in as text: JSON.stringify would overflow on the nested value itself.
  const deep = '['.repeat(100000) + ']'.repeat(100000);
  const valid = JSON.stringify({ days: [{ weather, stops: [stop()] }] });
  const r = run(['check', file(`${valid.slice(0, -1)},"deep":${deep}}`, 'deep.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `ok: 1 stops checked\n${sources(2)}`);
  assert.doesNotMatch(r.stderr, /Maximum call stack size exceeded/);
});

test('check: missing or impossible date', () => {
  problem({ date: undefined }, 'no date');
  problem({ date: '2026-02-30' }, 'no date');
});

test('check: stop on a closed weekday, same under any TZ', () => {
  problem({ closed_days: ['Mon'] }, 'closed on Mon (2026-12-07)');
  const path = trip(stop({ closed_days: ['Mon'] }));
  for (const TZ of ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
    assert.equal(run(['check', path], { TZ }).stdout, `day 1 stop museum: closed on Mon (2026-12-07)\n${sources(2)}`, TZ);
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
  assert.equal(r.stdout, `ok: 2 stops checked\n${sources(2)}`);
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
  assert.equal(r.stdout, `unconfirmed: day 1 stop museum: coordinates\nok: 1 stops checked, 1 unconfirmed\n${sources(2)}`);
  problem({ lat: null }, 'no coordinates');
  problem({ lng: null }, 'no coordinates');
});

test('check: a day without a weather object is unconfirmed, next to any real problem', () => {
  for (const bad of [undefined, null, 'sunny', []]) {
    const r = run(['check', file(JSON.stringify({ days: [{ weather: bad, stops: [stop()] }] }), `w${++n}.json`)]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout, `unconfirmed: day 1: weather\nok: 1 stops checked, 1 unconfirmed\n${sources(1)}`);
  }
  const r = run(['check', file(JSON.stringify({ days: [{ stops: [stop({ facts: [] })] }] }), 'wp.json')]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stdout, `day 1 stop museum: no source with a checked date\nunconfirmed: day 1: weather\n${sources(0)}`);
});

test('check: weather shape — an object without forecast/normal or sunset is a problem', () => {
  const noSky = 'day 1: weather has no forecast or normal';
  const noSunset = 'day 1: weather has no sunset';
  for (const [bad, lines] of [
    [{ forecast: 'clear', ...from('w') }, [noSunset]],
    [{ sunset: '17:15', ...from('w') }, [noSky]],
    [{}, [noSky, noSunset]],
    [{ forecast: '', sunset: '17:00' }, [noSky]],
    [{ normal: '5 C', sunset: ' ' }, [noSunset]],
  ]) {
    const r = run(['check', file(JSON.stringify({ days: [{ weather: bad, stops: [stop()] }] }), `ws${++n}.json`)]);
    assert.equal(r.status, 1, JSON.stringify(bad) + r.stdout + r.stderr);
    assert.equal(r.stdout, `${lines.join('\n')}\n${sources(bad.src ? 2 : 1)}`, JSON.stringify(bad));
  }
});

test('check: weather shape — a climate normal with a sunset passes', () => {
  const t = { days: [{ weather: { normal: '5 C', sunset: '17:15' }, stops: [stop()] }] };
  assert.deepEqual(checkTrip(t), { stops: 1, problems: [], unconfirmed: [] });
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

const dottedNumbers = [
  ['051', '123', '4567'], ['02', '123', '4567'], ['010', '1234', '5678'], ['0507', '1234', '5678'],
  ['+82', '51', '123', '4567'], ['202', '555', '0100'],
].map((parts) => parts.join('.'));

test('privacy: a dotted phone number is a hit, also before a full stop', () => {
  for (const number of dottedNumbers) {
    for (const line of [`call ${number} today`, `call ${number}.`]) {
      assert.deepEqual(kinds(line), [`phone: ${number}`], line);
    }
  }
});

test('privacy: decimals, versions, addresses and dot-thousands are not dotted phone hits', () => {
  for (const line of [
    '37.5665, 126.9780', '2026.12.07', 'v1.2.3', '10.0.1234', '8.8.8.8', '203.0.113.45',
    '1.234.567원', '€1.234.567', '12.345.678', 'version 2.10.1234',
  ]) {
    assert.deepEqual(kinds(line), [], line);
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

const intl = ['+00', '3', '0000', '0000'].join(' ');
const phoneFact = (value = intl) => ({ field: 'phone', value, src: 'https://example.com/p', checked: '2026-12-01' });
const factTrip = (stopFact, facilityFact) => ({
  days: [{ weather, stops: [stop({ facts: [good, ...(stopFact ? [stopFact] : [])] })] }],
  facilities: [{ id: 'clinic', facts: facilityFact ? [facilityFact] : [] }],
});
// A trip.json written by hand, for key orders and repeated keys JSON.stringify cannot produce.
const rawFact = (pairs) => `{"days":[{"stops":[{"facts":[{${pairs}}]}]}]}`;

test('privacy: a phone fact on a stop or facility of a trip.json is not a hit', () => {
  for (const t of [factTrip(phoneFact()), factTrip(null, phoneFact()), factTrip(phoneFact(venue), phoneFact())]) {
    for (const indent of [0, 2]) {
      const r = privacy(JSON.stringify(t, null, indent));
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
  }
});

test('privacy: whitespace around a phone fact value is still the whole value', () => {
  const r = privacy(JSON.stringify(factTrip(phoneFact(` ${intl} `))));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('privacy: a trailing newline or tab on a venue phone is still the whole value', () => {
  for (const space of ['\n', '\t', '\r\n']) {
    const value = `${intl}${space}`;
    const t = factTrip(phoneFact(value), phoneFact(value));
    t.days[0].stops[0].phone = value;
    t.facilities[0].phone = value;
    for (const indent of [0, 2]) {
      const r = privacy(JSON.stringify(t, null, indent));
      assert.equal(r.status, 0, JSON.stringify(space) + r.stdout + r.stderr);
    }
  }
});

test('privacy: an escaped non-whitespace neighbour or a second number on a venue phone is a hit', () => {
  // Raw JSON text: a unicode escape for "x", an escaped backslash, and the escape after a newline.
  const escapedX = ['\\', 'u0078'].join('');
  for (const tail of [escapedX, String.raw`\\`, String.raw`\n` + escapedX]) {
    const r = privacy(rawFact(`"field":"phone","value":"${intl}${tail}"`));
    assert.equal(r.status, 1, tail + r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${intl}\n`, tail);
  }
  const r = privacy(JSON.stringify(factTrip(phoneFact(`${intl}\n${venue}`))));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /: phone: /);
});

test('privacy: a trailing newline excuses nothing outside a venue phone of a parsable trip', () => {
  const value = `${intl}\n`;
  const hit = (r, label) => {
    assert.equal(r.status, 1, label + r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${intl}\n`, label);
  };
  for (const add of [
    (t) => { t.home = { phone: value }; },
    (t) => { t.home = { facts: [phoneFact(value)] }; },
    (t) => { t.return = { phone: value }; },
    (t) => { t.days[0].stops[0].note = value; },
    (t) => { t.days[0].stops[0].facts.push({ ...phoneFact(''), src: value }); },
  ]) {
    const t = factTrip();
    add(t);
    hit(privacy(JSON.stringify(t)), String(add));
  }
  hit(privacy(JSON.stringify(factTrip(phoneFact(value))), 'outside/trip.txt'), 'trip.txt');
});

test('privacy: a number right after a leading escaped newline, tab or carriage return is a hit', () => {
  for (const space of ['\n', '\t', '\r']) {
    for (const number of [personal, intl]) {
      // JSON.stringify leaves the escape in the raw line, its letter touching the number.
      const r = privacy(JSON.stringify({ note: `${space}${number}` }));
      assert.equal(r.status, 1, JSON.stringify(space) + r.stdout + r.stderr);
      assert.equal(r.stdout, `${r.path}:1: phone: ${number}\n`, JSON.stringify(space));
    }
  }
});

test('privacy: an escaped backslash before an n neither hides a number nor excuses a venue phone', () => {
  const value = String.raw`\n` + personal;
  for (const t of [{ note: value }, factTrip(phoneFact(value))]) {
    const r = privacy(JSON.stringify(t));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${personal}\n`);
  }
});

test('privacy: a leading newline or tab on a venue phone is still the whole value', () => {
  for (const space of ['\n', '\t', '\r\n']) {
    const value = `${space}${intl}`;
    const t = factTrip(phoneFact(value), phoneFact(value));
    t.days[0].stops[0].phone = value;
    t.facilities[0].phone = value;
    for (const indent of [0, 2]) {
      const r = privacy(JSON.stringify(t, null, indent));
      assert.equal(r.status, 0, JSON.stringify(space) + r.stdout + r.stderr);
    }
  }
});

test('privacy: a phone fact is excused whatever its key order, the last repeated key deciding', () => {
  for (const pairs of [
    `"value":"${venue}","field":"phone"`,
    `"field":"hours","value":"${venue}","field":"phone"`,
    `"value":"${venue}","field":"hours","field":"phone"`,
    `"field":"phone","value":"","value":"${venue}"`,
  ]) {
    const r = privacy(rawFact(pairs));
    assert.equal(r.status, 0, pairs + r.stdout + r.stderr);
  }
});

test('privacy: a fact whose last field or value is not the phone one is a hit', () => {
  for (const pairs of [
    `"field":"phone","value":"${venue}","field":"hours"`,
    `"value":"${venue}","field":"phone","field":null`,
    `"field":"phone","field":{"a":"phone"},"value":"${venue}"`,
    `"field":"phone","value":"${venue}","value":""`,
    `"field":"phone","value":"${venue}","value":null`,
  ]) {
    const r = privacy(rawFact(pairs));
    assert.equal(r.status, 1, pairs + r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${venue}\n`, pairs);
  }
});

// Each entry builds a trip.json around one repeated key: (first occurrence, last occurrence).
const fact = `{"field":"phone","value":"${personal}"}`;
const repeated = [
  ['facts of a stop', (a, b) => `{"days":[{"stops":[{"facts":${a},"facts":${b}}]}]}`, `[${fact}]`],
  ['facts of a facility', (a, b) => `{"days":[],"facilities":[{"facts":${a},"facts":${b}}]}`, `[${fact}]`],
  ['stops, phone fact', (a, b) => `{"days":[{"stops":${a},"stops":${b}}]}`, `[{"facts":[${fact}]}]`],
  ['stops, phone field', (a, b) => `{"days":[{"stops":${a},"stops":${b}}]}`, `[{"phone":"${personal}"}]`],
  ['days, phone fact', (a, b) => `{"days":${a},"days":${b}}`, `[{"stops":[{"facts":[${fact}]}]}]`],
  ['days, phone field', (a, b) => `{"days":${a},"days":${b}}`, `[{"stops":[{"phone":"${personal}"}]}]`],
  ['facilities, phone fact', (a, b) => `{"days":[],"facilities":${a},"facilities":${b}}`, `[{"facts":[${fact}]}]`],
  ['facilities, phone field', (a, b) => `{"days":[],"facilities":${a},"facilities":${b}}`, `[{"phone":"${personal}"}]`],
];

test('privacy: a venue phone discarded by a repeated enclosing key is a hit', () => {
  for (const [name, trip, holder] of repeated) {
    const r = privacy(trip(holder, '[]'));
    assert.equal(r.status, 1, name + r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${personal}\n`, name);
  }
});

test('privacy: a venue phone under the last occurrence of a repeated key is not a hit', () => {
  for (const [name, trip, holder] of repeated) {
    const r = privacy(trip('[]', holder));
    assert.equal(r.status, 0, name + r.stdout + r.stderr);
  }
});

test('privacy: a repeated key discards only what its own earlier value held', () => {
  for (const [name, trip, holder] of repeated) {
    const r = privacy(trip(holder, holder).replace(personal, venue));
    assert.equal(r.status, 1, name + r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${venue}\n`, name);
  }
  const r = privacy(`{"facilities":[{"phone":"${venue}"}],"days":[{"stops":[{"phone":"${venue}"}]},{"stops":[],"stops":[]}]}`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('privacy: a phone fact anywhere but a stop or facility is a hit', () => {
  const facts = [phoneFact(venue)];
  for (const add of [
    (t) => { t.home = { facts }; },
    (t) => { t.return = { facts }; },
    (t) => { t.days[0].return = { facts }; },
    (t) => { t.facts = facts; },
    (t) => { t.days[0].facts = facts; },
    (t) => { t.days[0].weather = { facts }; },
    (t) => { t.days[0].stops[0].move = { facts }; },
    (t) => { t.days[0].stops[0].contact = phoneFact(venue); },
  ]) {
    const t = factTrip(phoneFact(), phoneFact());
    add(t);
    const r = privacy(JSON.stringify(t));
    assert.equal(r.status, 1, `${add}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, `${r.path}:1: phone: ${venue}\n`, String(add));
  }
});

test('privacy: a number in any other part of a venue fact is a hit', () => {
  for (const over of [
    { field: 'hours' },
    { field: 'Phone' },
    { field: 'phone ' },
    { field: undefined },
    { value: `tel ${venue}` },
    { value: `${venue} (desk)` },
    { value: [venue] },
    { value: { number: venue } },
    { value: '', note: venue },
    { value: '', src: `https://example.com/?tel=${venue}` },
  ]) {
    for (const t of [
      factTrip({ ...phoneFact(venue), ...over }),
      factTrip(null, { ...phoneFact(venue), ...over }),
    ]) {
      const r = privacy(JSON.stringify(t));
      assert.equal(r.status, 1, `${JSON.stringify(over)}\n${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, `${r.path}:1: phone: ${venue}\n`, JSON.stringify(over));
    }
  }
});

test('privacy: a phone fact holding a second number excuses neither', () => {
  const r = privacy(JSON.stringify(factTrip(phoneFact(`${venue} / ${personal}`))));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stdout, `${r.path}:1: phone: ${venue}\n${r.path}:1: phone: ${personal}\n`);
});

test('privacy: a phone fact outside a parsable trip.json is a hit', () => {
  const text = JSON.stringify(factTrip(phoneFact(venue)));
  for (const [content, name] of [
    [text, 'trip.md'],
    [text, 'trip.txt'],
    [`${text},`, 'broken.json'],
    [JSON.stringify({ facilities: [{ facts: [phoneFact(venue)] }] }), 'nodays.json'],
  ]) {
    const r = privacy(content, `outside-fact/${name}`);
    assert.equal(r.status, 1, name + r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: phone: ${venue}\n`, name);
  }
});

test('privacy: a phone fact value never excuses an email, private address or booking code', () => {
  for (const [kind, value] of [
    ['email', ['someone', 'example.com'].join('@')],
    ['private-ip', ['10', 0, 0, 1].join('.')],
    ['private-host', ['nas', 'local'].join('.')],
    ['booking-code', ['AB', '12', 'CD'].join('')],
  ]) {
    const text = kind === 'booking-code' ? `booking ${value}` : value;
    const r = privacy(JSON.stringify(factTrip(phoneFact(text))));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout, `${r.path}:1: ${kind}: ${value}\n`);
  }
});

test('the research brief\'s trip.json sample passes check and privacy', () => {
  const brief = readFileSync(join(dirname(CLI), '..', 'references', 'research-brief.md'), 'utf8');
  const sample = brief.split(/^## trip\.json$/m)[1]?.match(/^```json\n([\s\S]*?)^```/m)?.[1];
  assert.ok(sample, 'no ```json block under "## trip.json"');
  const path = file(sample, 'sample/trip.json');
  for (const command of ['check', 'privacy']) {
    const r = run([command, path]);
    assert.equal(r.status, 0, `${command}\n${r.stdout}${r.stderr}`);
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

const repNumbers = [['1588', '1234'], ['1577', '0001'], ['1644', '1234'], ['1855', '1234'], ['1544', '7788']]
  .map((parts) => parts.join('-'));

test('privacy: a representative number (15xx/16xx/18xx-xxxx) is a phone', () => {
  for (const number of repNumbers) {
    assert.deepEqual(kinds(`call ${number} today`), [`phone: ${number}`]);
  }
});

test('privacy: a neighbour number in note or a non-phone fact of a trip.json is a hit', () => {
  for (const number of repNumbers) {
    for (const add of [
      (t) => { t.days[0].stops[0].note = `tourist office ${number}`; },
      (t) => { t.days[0].stops[0].facts.push({ field: 'hours', value: number, src: 'https://example.com/h', checked: '2026-12-01' }); },
    ]) {
      const t = venueTrip();
      add(t);
      const r = privacy(JSON.stringify(t));
      assert.equal(r.status, 1, `${add}\n${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, `${r.path}:1: phone: ${number}\n`, String(add));
    }
  }
});

test("privacy: a representative number as the venue's own phone is not a hit", () => {
  for (const number of repNumbers) {
    const t = venueTrip();
    t.days[0].stops[0].phone = number;
    t.facilities[0].phone = number;
    const r = privacy(JSON.stringify(t));
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
});

test('privacy: HH:MM ranges, dates, won price ranges and year ranges are not representative-number hits', () => {
  for (const line of [
    'open 15:00-18:00', 'last entry 16:00', 'code 1600', 'checked 2027-04-10',
    'ticket 1500-2000원', 'ticket ₩1500-2000', 'ticket 1500-2000 won', 'ticket 1500-2000 KRW',
    'built 1592-1598', 'war 1592-1598년', 'war 1592-1598年',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
});

test('privacy: a dotted phone in a venue phone field or phone fact of a trip.json is not a hit', () => {
  for (const number of dottedNumbers) {
    const t = factTrip(phoneFact(number), phoneFact(number));
    t.days[0].stops[0].phone = number;
    t.facilities[0].phone = number;
    const r = privacy(JSON.stringify(t));
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
});

test('privacy: a dotted phone in note or a non-phone fact of a trip.json is a hit', () => {
  for (const number of dottedNumbers) {
    for (const add of [
      (t) => { t.days[0].stops[0].note = `call ${number}`; },
      (t) => { t.days[0].stops[0].facts.push({ ...phoneFact(number), field: 'hours' }); },
    ]) {
      const t = factTrip();
      add(t);
      const r = privacy(JSON.stringify(t));
      assert.equal(r.status, 1, `${add}\n${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, `${r.path}:1: phone: ${number}\n`, String(add));
    }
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

const briefText = () => readFileSync(join(dirname(CLI), '..', 'references', 'research-brief.md'), 'utf8');

test("the research brief's weather template is the shape check documents", () => {
  const section = briefText().split(/^## Weather and sunset.*$/m)[1];
  const template = section?.match(/^```json\n([\s\S]*?)^```/m)?.[1];
  assert.ok(template, 'no ```json block under "## Weather and sunset"');
  const w = JSON.parse(template);
  const allowed = ['date', 'forecast', 'normal', 'sunset', 'src', 'checked', 'facts'];
  assert.deepEqual(Object.keys(w).filter((k) => !allowed.includes(k)), []);
  assert.equal(['forecast', 'normal'].filter((k) => k in w).length, 1);
  assert.match(w.sunset, /^\d\d:\d\d$/);
  assert.match(w.src, /^https?:\/\//);
  assert.match(w.checked, /^\d{4}-\d\d-\d\d$/);
  const path = file(JSON.stringify({ days: [{ weather: w, stops: [stop()] }] }), `w${++n}.json`);
  const checked = run(['check', path]);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.ok(!checked.stdout.includes('unconfirmed: day 1: weather'), checked.stdout);
  const priv = run(['privacy', path]);
  assert.equal(priv.status, 0, priv.stdout + priv.stderr);
});

test('the research brief allows a phone number only in phone', () => {
  const brief = briefText();
  assert.ok(!brief.includes('extras go in the note'));
  assert.ok(!brief.includes('goes in `note`'));
  const sentence = 'A phone number appears nowhere in the result except the `phone` field, and only the venue\'s own: never in `note`, `alts`, `move`, `issue.text` or a non-`phone` fact.';
  const first = brief.match(/^```\n([\s\S]*?)^```/m)?.[1];
  assert.ok(first, 'no fenced block');
  assert.ok(first.includes(sentence), 'phone-only rule is not inside the first fenced block');
});

// Hotline numbers are joined at runtime so this file stays privacy-clean.
const hot = (n) => [n.slice(0, 2), n.slice(2)].join('');
const [h112, h119, h120, h1330] = ['112', '119', '120', '1330'].map(hot);

test('privacy: a bare hotline next to a phone word is a hit', () => {
  for (const [line, number] of [
    [`관광통역안내 ${h1330}`, h1330],
    [`call ${h1330} for interpretation`, h1330],
    [`긴급 ${h112}`, h112],
    [`다산콜센터 ${h120}`, h120],
    [`fire/ambulance ${h119}`, h119],
    [`${h1330} (Korea Travel Hotline)`, h1330],
    [`"phone": "${h112}"`, h112],
    [`Dial ${h1330} multilingual line`, h1330],
    [`call ${h120} minutes`, h120],
    [`전화 ${h112}.`, h112],
  ]) {
    assert.deepEqual(kinds(line), [`phone: ${number}`], line);
  }
});

test('privacy: a hotline-looking number without a cue, or with a unit or price shape, is not a hit', () => {
  for (const line of [
    'ticket 1,330원', `${h1330}원`, `call ${h120}m walk`, `전화 ${h112}번 버스`, `bus ${h120} stop`,
    'open 11:20', 'room 1120', `https://example.com/${h112}/info next to call`, '2026-01-12',
    `37.${h112}, 127.${h120}`, `안내 ${h120}km`, `call ${h120} min`, `hotel ${h120}`, `Intel ${h119}`,
    `fireworks ${h112}`, `call #${h112}`, `call ${h112}%`,
    // The 10 cue-carrying negatives: each has a phone cue, so only the standing-alone filter rejects it.
    `call ${h1330[0]},${h1330.slice(1)}원`, `전화 ${h1330}원`, `전화 ${h112}번 버스`, `안내 ${h120}m`,
    `안내 ${h120} km`, `안내 ${hot('1120')}`, `tel ${hot('1120').slice(0, 2)}:${hot('1120').slice(2)}`,
    `phone 37.${h112}, 127.${h120}`, `긴급 2026-01-12`, `call https://x.test/${h112}/`,
    `전화 ${h112}.5`, `call 10:${h120}`, `call ${h112},500`,
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
});

test('privacy: a hotline as the whole value of a venue phone is excused, elsewhere it is a hit', () => {
  const t = venueTrip();
  t.days[0].stops[0].phone = h1330;
  t.facilities[0].phone = h1330;
  assert.equal(privacy(JSON.stringify(t)).status, 0);
  const facts = factTrip(phoneFact(h1330), phoneFact(h1330));
  assert.equal(privacy(JSON.stringify(facts)).status, 0);
  for (const add of [
    (x) => { x.days[0].stops[0].note = `관광안내 ${h1330}`; },
    (x) => { x.days[0].stops[0].move = { phone: h1330 }; },
  ]) {
    const x = venueTrip();
    x.days[0].stops[0].phone = h1330;
    add(x);
    const r = privacy(JSON.stringify(x));
    assert.equal(r.status, 1, String(add));
    assert.equal(r.stdout, `${r.path}:1: phone: ${h1330}\n`);
  }
});

test('privacy: a hotline on a facility nested under a stop is a hit', () => {
  const t = venueTrip();
  t.days[0].stops[0].facilities = [{ id: 'info', phone: h1330 }];
  const r = privacy(JSON.stringify(t));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stdout, `${r.path}:1: phone: ${h1330}\n`);
});

const SKILL_DIR = join(dirname(CLI), '..');
const briefBlock = () => {
  const text = readFileSync(join(SKILL_DIR, 'references', 'research-brief.md'), 'utf8');
  const m = text.match(/^```\n([\s\S]*?)\n```/m);
  assert.ok(m, 'no first fenced block');
  return m[1];
};
const templateFacility = () => {
  const m = briefBlock().match(/"facilities": \[ (\{.*?\}) \]/);
  assert.ok(m, 'no facilities template');
  return JSON.parse(m[1]);
};

test('brief: the stop brief asks for facilities and prefixes their ids with the stop id', () => {
  const block = briefBlock();
  const bullet = block.split('\n').find((l) => l.startsWith('- facilities within'));
  assert.ok(bullet, 'no Find bullet');
  assert.match(bullet, /toilet/);
  assert.match(bullet, /convenience store/);
  assert.match(block, /<stop-id>-toilet/);
  assert.match(block, /Return bare JSON: no code fence, no text before or after\./);
});

test('brief: the template facility has exactly the expected keys', () => {
  assert.deepEqual(Object.keys(templateFacility()),
    ['id', 'kind', 'name', 'phone', 'walk_min', 'lat', 'lng', 'src', 'checked']);
});

test('privacy: the skill folder itself has no hit', () => {
  const r = run(['privacy', SKILL_DIR]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a trip with the template facility at top level passes check and privacy', () => {
  const t = venueTrip();
  t.facilities = [{
    ...templateFacility(), id: 'museum-toilet', kind: 'toilet', name: 'Fake Toilet', phone: h1330,
    walk_min: 3, lat: 1.5, lng: 2.5, src: 'https://example.com/toilet', checked: '2026-12-01', near: 'museum',
  }];
  const path = file(JSON.stringify(t), `h${++n}.json`);
  const c = run(['check', path]);
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.equal(run(['privacy', path]).status, 0);
});
