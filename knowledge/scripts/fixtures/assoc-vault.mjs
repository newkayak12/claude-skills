// The synthetic eval vault with a note-to-note graph, for graph expansion tests and
// measurements. Every edge follows from the note ids alone: no question is read.
import { appendFileSync, cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VAULT = fileURLToPath(new URL('./eval-vault', import.meta.url));
const SITES = ['marrowick', 'pellgate', 'sandhollow'];
const FACETS = ['papers', 'training', 'minutes'];
const HUB = 'site-overview';

const lines = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const append = (path, records) => appendFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(''));

// [source note, type, target note]
function noteEdges(ids) {
  const known = new Set(ids);
  const mains = [];
  for (const id of ids) {
    const site = SITES.find((name) => id.endsWith(`-${name}`));
    if (!site) continue;
    const subject = id.slice(0, -site.length - 1);
    if (!FACETS.some((facet) => subject.endsWith(`-${facet}`))) mains.push({ id, subject, site });
  }
  const subjects = [...new Set(mains.map((main) => main.subject))].sort();
  const edges = [];
  for (const { id, subject, site } of mains) {
    const at = subjects.indexOf(subject);
    for (const facet of FACETS) edges.push([id, 'links', `${subject}-${facet}-${site}`]);
    edges.push([id, 'counterpart', `${subject}-${SITES[(SITES.indexOf(site) + 1) % SITES.length]}`]);
    for (const step of [1, 2]) edges.push([id, 'links', `${subjects[(at + step) % subjects.length]}-${site}`]);
  }
  for (const id of ids.filter((item) => item !== HUB)) edges.push([HUB, 'links', id], [id, 'parent', HUB]);
  return edges.filter(([source, , target]) => known.has(source) && known.has(target));
}

export function writeAssocVault(target) {
  cpSync(VAULT, target, { recursive: true });
  const catalog = lines(join(target, '_knowledge', 'catalog.jsonl'));
  const nodesPath = join(target, '_graph', 'nodes.jsonl');
  const existing = new Set(lines(nodesPath).map((node) => node.id));
  append(nodesPath, catalog.filter((note) => !existing.has(`note:${note.id}`)).map((note) => ({
    id: `note:${note.id}`, canonical_name: note.title, label: 'Note', note_path: note.path, source_refs: [note.path],
  })));
  append(join(target, '_graph', 'edges.jsonl'), noteEdges(catalog.map((note) => note.id)).map(([source, type, to]) => ({
    id: `a-${source}-${type}-${to}`, source: `note:${source}`, target: `note:${to}`, type, source_refs: [`notes/${source}.md`],
  })));
}
