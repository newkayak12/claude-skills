// Duplicate groups: found when an index is built, recorded in its metadata.
// No row is removed; a group only says which documents say the same thing.
import { readStoreConfig } from './knowledge-paths.mjs';
import { cosine } from './sqlite-vector.mjs';

export const DEDUP_DEFAULT = false;

const GROUPABLE_KINDS = ['note', 'chunk'];
const LEADING_BLOCK = /^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)??)---[ \t]*(?:\r?\n|$)/;
const YAML_KEY = /^[^\s#-][^:]*:(?:\s|$)/;
// Blank, comment, indented continuation, list item or closing bracket.
const YAML_OTHER = /^(?:$|[\s#\]}]|-(?:\s|$))/;

function enabledBy(config, env) {
  const override = env.KNOWLEDGE_DEDUP;
  if (override !== undefined && override !== '') {
    if (override !== 'on' && override !== 'off') throw new Error(`KNOWLEDGE_DEDUP must be on or off, not "${override}"`);
    return override === 'on';
  }
  const stored = config.dedup === undefined ? DEDUP_DEFAULT : config.dedup;
  if (typeof stored !== 'boolean') throw new Error('config.json dedup must be true or false (env KNOWLEDGE_DEDUP: on or off)');
  return stored;
}

// The cosine at or above which two documents are near duplicates under this model,
// or null. The key is calibrate's: "<provider>/<model>", ":latest" dropped.
function thresholdFor(config, provider, model) {
  const key = `${provider}/${String(model).replace(/:latest$/, '')}`;
  const value = config.calibration?.[key]?.dedup_cos;
  if (value === undefined) return null;
  if (typeof value !== 'number' || !(value > 0 && value <= 1)) {
    throw new Error(`calibration["${key}"].dedup_cos must be a number above 0 and at most 1`);
  }
  return value;
}

// `label` is what an index built under this setting records; null when off.
export function dedupSetting(root, provider, model, env = process.env) {
  const config = readStoreConfig(root);
  if (!enabledBy(config, env)) return { enabled: false, threshold: null, label: null };
  const threshold = thresholdFor(config, provider, model);
  return { enabled: true, threshold, label: threshold === null ? 'exact' : `exact+cos>=${threshold}` };
}

// Whether the index was built under another setting than the current one. A
// setting no build would accept counts as changed: status must not throw on it.
export function dedupStale(root, metadata) {
  try {
    const { label } = dedupSetting(root, metadata.embedding_provider, metadata.embedding_model);
    return (metadata.dedup ?? null) !== label;
  } catch {
    return true;
  }
}

// Two "---" lines are also thematic breaks: the block between them is dropped
// only when it is empty or every line reads as YAML, starting with a key.
function withoutFrontmatter(body) {
  const match = LEADING_BLOCK.exec(body);
  if (!match) return body;
  const lines = match[1].split(/\r?\n/);
  const first = lines.find((line) => line.trim() && !line.trimStart().startsWith('#'));
  const yaml = first === undefined
    ? lines.every((line) => !line.trim())
    : YAML_KEY.test(first) && lines.every((line) => YAML_KEY.test(line) || YAML_OTHER.test(line));
  return yaml ? body.slice(match[0].length) : body;
}

// Not NFKC and not lowercased: those merge texts that differ.
function exactKey(body) {
  return withoutFrontmatter(body).normalize('NFC').replace(/\s+/g, ' ').trim();
}

// Sets of document indexes with one kind and one body, in document order. A
// document that may not be grouped is in none.
function exactSets(documents) {
  const sets = new Map();
  documents.forEach((document, index) => {
    if (!GROUPABLE_KINDS.includes(document.kind) || document.relation) return;
    const body = exactKey(document.body);
    if (!body) return;
    const key = `${document.kind}\0${body}`;
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(index);
  });
  return [...sets.values()];
}

// Each set joins the earliest representative of its kind that is close enough.
// Only representatives are compared, so similarity does not chain.
function nearGroups(sets, documents, embeddings, threshold) {
  const groups = [];
  for (const set of sets) {
    const [first] = set;
    const near = threshold === null ? undefined : groups.find(([[leader]]) => (
      documents[leader].kind === documents[first].kind
      && cosine(embeddings[leader], embeddings[first]) >= threshold));
    if (near) near.push(set);
    else groups.push([set]);
  }
  return groups;
}

// Groups of `[rowid, textClass]`, representative first then document order; an
// equal textClass means the two bodies are exact duplicates.
function groupDuplicates(documents, embeddings, rowids, threshold) {
  return nearGroups(exactSets(documents), documents, embeddings, threshold)
    .map((sets) => sets
      .flatMap((set) => set.map((index) => [index, rowids[set[0]]]))
      .sort(([left], [right]) => left - right)
      .map(([index, textClass]) => [rowids[index], textClass]))
    .filter((group) => group.length > 1);
}

// What a build adds to the index metadata, and how many documents have a
// representative standing for them.
export function dedupBuild(setting, documents, embeddings, rowids) {
  if (!setting.enabled) return { metadata: {}, folded: 0 };
  const groups = groupDuplicates(documents, embeddings, rowids, setting.threshold);
  return {
    metadata: {
      dedup: setting.label,
      ...(groups.length ? { dedup_groups: JSON.stringify(groups) } : {}),
    },
    folded: foldedCount(groups.map((group) => group.length)),
  };
}

function foldedCount(sizes) {
  return sizes.reduce((sum, size) => sum + size - 1, 0);
}

// rowid -> its group, a Map of member rowid -> textClass with the representative
// first. Members of one group share the Map. Empty without `dedup_groups`.
export function readDedupGroups(metadata) {
  const byRowid = new Map();
  for (const members of JSON.parse(metadata.dedup_groups ?? '[]')) {
    const group = new Map(members);
    for (const rowid of group.keys()) byRowid.set(rowid, group);
  }
  return byRowid;
}

// Documents hidden behind a representative in a built index.
export function dedupFolded(metadata) {
  return foldedCount([...new Set(readDedupGroups(metadata).values())].map((group) => group.size));
}
