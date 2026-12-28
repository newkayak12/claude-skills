// Opt-in reorder of search candidates by catalog metadata: the newest note of a
// topic first, and a superseded note below the note that replaces it. Dates come
// from the catalog only, never from the file system.
//
// Two notes are one topic when they directly share a normalized title or alias
// and their domains do not differ; sharing is not transitive. Strict date order
// holds only where no `supersedes` link contradicts it: the link wins.
import { normalizeTerm } from './knowledge-capture.mjs';

const DATE = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?)?$/;

// UTC milliseconds, or null when the value is not a real date. A time without
// an offset is UTC, so the order does not depend on the machine.
function parseDate(value) {
  const match = typeof value === 'string' ? DATE.exec(value.trim()) : null;
  if (!match) return null;
  const [, year, month, day = '01', hour = '00', minute = '00', second = '00', zone = 'Z'] = match;
  const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (Number.isNaN(calendar.getTime()) || calendar.getUTCDate() !== Number(day)) return null;
  const offset = zone === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(-2)}`;
  const time = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`);
  return Number.isNaN(time) ? null : time;
}

const strings = (value) => [value].flat().filter((item) => typeof item === 'string');

function readNotes(db, noteIds) {
  if (!noteIds.length) return new Map();
  const rows = db.prepare(`SELECT document_id, metadata_json FROM documents
    WHERE kind = 'note' AND document_id IN (${noteIds.map(() => '?').join(', ')})`).all(...noteIds);
  return new Map(rows.map((row) => {
    const metadata = JSON.parse(row.metadata_json || '{}');
    return [row.document_id, {
      id: row.document_id,
      names: new Set([metadata.title, ...strings(metadata.aliases)].map(normalizeTerm).filter(Boolean)),
      domain: String(metadata.domain || '').trim(),
      date: parseDate(metadata.updated) ?? parseDate(metadata.date),
      supersedes: new Set(strings(metadata.supersedes).map((id) => id.trim())),
    }];
  }));
}

function sameTopic(left, right) {
  if (left.domain && right.domain && left.domain !== right.domain) return false;
  return [...left.names].some((name) => right.names.has(name));
}

const noteIdOf = ({ row }) => row.note_id || (row.kind === 'note' ? row.document_id : null);

// Every id a note replaces, directly or through a chain of the notes read.
function replacedBy(note, notes) {
  const found = new Set(note.supersedes);
  for (const id of found) notes.get(id)?.supersedes.forEach((next) => found.add(next));
  return found;
}

// `items` are ranked candidates ({ row }). Only items joined by a supersedes or
// date link move, and each linked group is redistributed over its own slots.
// `known` adds candidates that may link a chain without being in `items`.
export function recencyOrder(db, items, known = items) {
  const noteIds = items.map(noteIdOf);
  const notes = readNotes(db, [...new Set([...known.map(noteIdOf), ...noteIds].filter(Boolean))]);
  const replaced = new Map([...notes].map(([id, note]) => [id, replacedBy(note, notes)]));
  const info = noteIds.map((id) => notes.get(id));

  // before.*[i] holds the items that must come before item i.
  const before = { supersedes: items.map(() => new Set()), date: items.map(() => new Set()) };
  const group = items.map((_, index) => index);
  const find = (index) => (group[index] === index ? index : (group[index] = find(group[index])));
  const link = (kind, first, then) => {
    before[kind][then].add(first);
    group[find(first)] = find(then);
  };
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const [left, right] = [info[i], info[j]];
      if (!left || !right || left === right) continue;
      const leftWins = replaced.get(left.id).has(right.id);
      const rightWins = replaced.get(right.id).has(left.id);
      if (leftWins) link('supersedes', i, j);
      if (rightWins) link('supersedes', j, i);
      if (leftWins || rightWins) continue;
      if (left.date === null || right.date === null || left.date === right.date) continue;
      if (!sameTopic(left, right)) continue;
      if (left.date > right.date) link('date', i, j);
      else link('date', j, i);
    }
  }

  const groups = new Map();
  items.forEach((_, index) => {
    const key = find(index);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(index);
  });

  const ordered = [...items];
  for (const slots of groups.values()) {
    const remaining = new Set(slots);
    const ancestors = (index, kinds) => {
      const found = new Set();
      const queue = [index];
      while (queue.length) {
        const current = queue.pop();
        for (const prior of kinds.flatMap((kind) => [...before[kind][current]])) {
          if (!remaining.has(prior) || found.has(prior)) continue;
          found.add(prior);
          queue.push(prior);
        }
      }
      return found;
    };
    // True when everything that must precede `index` also has to follow it.
    const onlyCycle = (index, kinds) => [...ancestors(index, kinds)]
      .every((prior) => ancestors(prior, kinds).has(index));
    for (const slot of slots) {
      const left = [...remaining];
      const next = left.find((index) => [...before.supersedes[index], ...before.date[index]]
        .every((prior) => !remaining.has(prior)))
        // Only cycles are left: a date gives way inside one, and only a
        // supersedes cycle breaks a supersedes link.
        ?? left.find((index) => onlyCycle(index, ['supersedes']) && onlyCycle(index, ['supersedes', 'date']));
      remaining.delete(next);
      ordered[slot] = items[next];
    }
  }
  return ordered;
}
