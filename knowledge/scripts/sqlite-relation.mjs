// Promotion through declared relation notes, forward and reverse.
import { RELATION_PARTICIPANT_FLOOR } from './sqlite-collect.mjs';
import { RRF_K } from './sqlite-lexical.mjs';

// Weighted like the curated-vocabulary column: enough to lift a relation note
// past a participant it already ranks beside, never enough to invent a top hit
// out of a note the query barely reached. Promotion only ever adds score, so a
// relation note that matched the query lexically cannot be demoted by it.
const RELATION_RRF_WEIGHT = 0.35;

// A promoted side is appended to the end of the result window, not inserted
// behind the relation note that vouched for it. Being retrievable is the whole
// requirement — a comparison needs its sides inside the top k, not ranked
// second — and scoring them near the top spends the best slots of every other
// query on notes that matched nothing. Measured on a real vault, promoting into
// the top slots traded four comparison answers for three non-relational ones:
// recall rose, MRR fell, and five previously-answered questions broke.

// Promotion may never take more than this share of the window. A relation note
// with five declared sides would otherwise decide the entire result on the
// strength of a single match.
const RELATION_PARTICIPANT_WINDOW_SHARE = 0.5;

// Only a relation note the query actually reached may pull its participants up.
// The rank that decides this is the fused one, not the lexical one: a contrast
// note is often reached *through* its participants — forward promotion puts it
// first while its own lexical rank stays in the tail — and reading lexical rank
// here would disqualify exactly the notes that earned their place.
const RELATION_SOURCE_RANK_LIMIT = 8;

function rrfScore(rank) {
  return rank === undefined || rank === null || !Number.isFinite(rank) ? 0 : 1 / (RRF_K + rank + 1);
}

function noteIdOf(row) {
  return row?.note_id || (row?.kind === 'note' ? row.document_id : null);
}

// Rank relation notes by how many of their declared participants the lexical
// pass already matched. Only declared `participants` count: co-occurrence and
// shared anchors are candidate signals, not evidence of a relation.
function relationRanks(db, lexicalRanks, rowsById) {
  const matchedNoteIds = new Set();
  for (const rowid of lexicalRanks.keys()) {
    const noteId = noteIdOf(rowsById.get(rowid));
    if (noteId) matchedNoteIds.add(noteId);
  }
  if (matchedNoteIds.size < RELATION_PARTICIPANT_FLOOR) return new Map();
  const rows = db.prepare(`
    SELECT document_rowid AS rowid, count(*) AS matched
    FROM document_relations
    WHERE participant_note_id IN (${[...matchedNoteIds].map(() => '?').join(', ')})
    GROUP BY document_rowid
    HAVING matched >= ${RELATION_PARTICIPANT_FLOOR}
  `).all(...matchedNoteIds);
  const promoted = rows
    .map((row) => ({ rowid: Number(row.rowid), matched: Number(row.matched) }))
    // A kind filter narrows rowsById, and a relation note outside it is not a candidate.
    .filter((item) => rowsById.has(item.rowid))
    .sort((left, right) => (right.matched - left.matched)
      || ((lexicalRanks.get(left.rowid) ?? Infinity) - (lexicalRanks.get(right.rowid) ?? Infinity))
      || (left.rowid - right.rowid));
  return new Map(promoted.map((item, index) => [item.rowid, {
    rank: index,
    matched: item.matched,
    direction: 'participants-matched',
  }]));
}

// The reverse of relationRanks. A comparison question is usually phrased in the
// language of the contrast, not of its sides: the relation note matches and its
// participants — the notes holding the per-side evidence the answer needs — do
// not appear at all. Their declared membership in a matched relation is the same
// evidence that justifies forward promotion, read the other way.
function relationParticipantRanks(db, provisional, relationPromotions, rowsById, limit) {
  // A zero score means the query never reached the note — in a small vault it
  // sits in the top eight by tie order alone — and it has nothing to vouch with.
  const sourceRowids = provisional
    .slice(0, RELATION_SOURCE_RANK_LIMIT)
    .filter((item) => item.score > 0)
    .map((item) => item.rowid)
    .filter((rowid) => rowsById.has(rowid));
  if (!sourceRowids.length) return new Map();
  const provisionalScores = new Map(provisional.map((item) => [item.rowid, item.score]));
  const provisionalRanks = new Map(provisional.map((item, index) => [item.rowid, index]));

  const rowidByNoteId = new Map();
  for (const [rowid, row] of rowsById) {
    if (row.kind !== 'note') continue;
    const noteId = noteIdOf(row);
    if (noteId && !rowidByNoteId.has(noteId)) rowidByNoteId.set(noteId, rowid);
  }

  const rows = db.prepare(`
    SELECT document_rowid AS rowid, participant_note_id AS note_id
    FROM document_relations
    WHERE document_rowid IN (${sourceRowids.map(() => '?').join(', ')})
  `).all(...sourceRowids);

  const nominations = new Map();
  for (const row of rows) {
    const rowid = rowidByNoteId.get(String(row.note_id));
    if (rowid === undefined) continue;
    // A note already promoted forward is the relation, not one of its sides.
    if (relationPromotions.has(rowid)) continue;
    const existing = nominations.get(rowid) ?? { rowid, matched: 0, bestSourceRank: Infinity };
    existing.matched += 1;
    existing.bestSourceRank = Math.min(existing.bestSourceRank, provisionalRanks.get(Number(row.rowid)) ?? Infinity);
    nominations.set(rowid, existing);
  }

  // Having matched the query is not the same as being retrievable: a
  // sentence-shaped Korean query yields hundreds of candidates, and a side
  // sitting at rank 22 of 353 is as absent from the top k as one that never
  // matched at all. A zero score is the same story — where a note sits among the
  // other zeroes is tie order, not retrieval.
  //
  // Promoted sides take the last slots of the window, which moves the boundary
  // they are judged against: a side at rank 9 of 10 is retrievable until two of
  // its siblings are appended, and then it is not. Solving for that boundary
  // rather than reading it once is what keeps a promotion from evicting the very
  // sibling it was meant to join.
  const needsHelp = (item, window) => {
    const score = provisionalScores.get(item.rowid) ?? 0;
    return !(score > 0 && (provisionalRanks.get(item.rowid) ?? Infinity) < window);
  };
  const sides = [...nominations.values()];
  let promotedCount = 0;
  for (let pass = 0; pass <= sides.length; pass += 1) {
    const next = sides.filter((item) => needsHelp(item, limit - promotedCount)).length;
    if (next === promotedCount) break;
    promotedCount = next;
  }
  for (const item of sides) {
    if (!needsHelp(item, limit - promotedCount)) nominations.delete(item.rowid);
  }

  const ordered = [...nominations.values()]
    .sort((left, right) => (left.bestSourceRank - right.bestSourceRank)
      || (right.matched - left.matched)
      || (left.rowid - right.rowid));
  return new Map(ordered.map((item, index) => [item.rowid, {
    rank: index,
    matched: item.matched,
    source_rank: item.bestSourceRank,
    direction: 'relation-matched',
  }]));
}

export {
  RELATION_PARTICIPANT_WINDOW_SHARE,
  RELATION_RRF_WEIGHT,
  relationParticipantRanks,
  relationRanks,
};
