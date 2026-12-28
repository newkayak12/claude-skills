// Metadata filters: the values an index stores per document, and the checks and
// SQL for the options that read them. Index and query normalize the same way.

const TYPE_CLASSES = ['source', 'note', 'decision', 'runbook'];
const SOURCE_TYPES = ['source', 'api', 'code', 'ticket'];
const DATE_KEYS = ['updated', 'date', 'last_updated', 'captured_at'];
const EXISTING_FILTERS = ['kind', 'domain', 'docType', 'section', 'pathPrefix'];
// These need the filter_* columns; an index built before them has none.
const COLUMN_FILTERS = ['tags', 'type', 'dateFrom', 'dateTo', 'sourceKind'];

const present = (value) => (value === undefined || value === null || value === ''
  || (Array.isArray(value) && !value.length) ? undefined : value);
const field = (record, name) => present(record?.[name]) ?? present(record?.metadata?.[name]);
const strings = (value) => [value ?? []].flat().filter((item) => typeof item === 'string');
const fold = (value) => value.normalize('NFKC').trim().toLowerCase();
const folded = (values) => [...new Set(values.map(fold).filter(Boolean))];

// A real calendar day in UTC as YYYY-MM-DD, or null. A time without a zone is UTC.
function utcDay(value) {
  const [, day, time, zone] = /^(\d{4}-\d{2}-\d{2})(?:[T ]([\d:.]+)\s*(Z|[+-]\d{2}:?\d{2})?)?$/i
    .exec(typeof value === 'string' ? value.trim() : '') ?? [];
  if (!day) return null;
  const midnight = new Date(`${day}T00:00:00Z`);
  // Date rolls 2026-02-30 over to March instead of refusing it.
  if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return null;
  if (!time) return day;
  const instant = new Date(`${day}T${time}${zone ?? 'Z'}`);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString().slice(0, 10);
}

const dayOf = (record) => DATE_KEYS.map((key) => utcDay(field(record, key))).find(Boolean) ?? null;

function typeClass(raw, path) {
  const type = typeof raw === 'string' ? fold(raw) : '';
  if (type === 'decision') return 'decision';
  if (type === 'runbook' || type === 'workflow') return 'runbook';
  return SOURCE_TYPES.includes(type) || String(path || '').startsWith('sources/') ? 'source' : 'note';
}

function refKinds(refs) {
  return [...new Set(strings(refs).map((ref) => fold(ref)).filter(Boolean)
    .map((ref) => (ref.startsWith('mcp:') ? 'mcp' : ref.includes('://') ? 'url' : 'file')))];
}

function ownKinds(record) {
  const explicit = folded(strings(field(record, 'source_kind')));
  return explicit.length ? explicit : refKinds(field(record, 'source_refs') ?? field(record, 'sources'));
}

// The stored filter values of one document. A chunk takes, field by field, what
// it does not say itself from `parent`, its note's catalog record.
function filterValues(kind, record, path, parent = null) {
  const inherit = (read) => {
    const own = read(record);
    return own?.length || !parent ? own : read(parent);
  };
  // A chunk names its type as doc_type; a note as type.
  const keys = kind === 'chunk' ? ['doc_type', 'type'] : ['type', 'doc_type'];
  const rawType = field(record, keys[0]) ?? field(record, keys[1])
    ?? field(parent, 'type') ?? field(parent, 'doc_type');
  let kinds = inherit(ownKinds);
  // Last: a chunk's source_ref usually points at its note, not at the origin.
  if (!kinds.length && kind === 'chunk') kinds = refKinds(field(record, 'source_ref'));
  return {
    type: kind === 'node' ? null : typeClass(rawType, path),
    date: inherit(dayOf),
    tags: inherit((item) => folded(strings(field(item, 'tags')))),
    sourceKinds: kinds,
  };
}

function textOption(value, name) {
  if (present(value) === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${name} must be a string`);
  return fold(value) || undefined;
}

function dayOption(value, name) {
  const text = textOption(value, name);
  if (text === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !utcDay(text)) {
    throw new Error(`${name} must be a real date as YYYY-MM-DD, got ${JSON.stringify(value)}`);
  }
  return text;
}

function tagsOption(value) {
  if (present(value) === undefined) return undefined;
  const list = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string')) {
    throw new Error('tags must be a list of strings');
  }
  const tags = folded(list);
  return tags.length ? tags : undefined;
}

// The filters a call actually asks for, checked and normalized. Empty values are
// no filter; an unusable one throws rather than being ignored.
function activeFilters(options = {}) {
  const type = textOption(options.type, 'type');
  if (type !== undefined && !TYPE_CLASSES.includes(type)) {
    throw new Error(`type must be one of ${TYPE_CLASSES.join(', ')}, got ${JSON.stringify(options.type)}`);
  }
  const dateFrom = dayOption(options.dateFrom, 'date_from (--date-from)');
  const dateTo = dayOption(options.dateTo, 'date_to (--date-to)');
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new Error(`date_from (${dateFrom}) is later than date_to (${dateTo})`);
  }
  const applied = {
    ...Object.fromEntries(EXISTING_FILTERS.map((key) => [key, options[key] || undefined])),
    tags: tagsOption(options.tags),
    type,
    dateFrom,
    dateTo,
    sourceKind: textOption(options.sourceKind, 'source_kind (--source-kind)'),
  };
  return Object.fromEntries(Object.entries(applied).filter(([, value]) => value !== undefined));
}

// Every requested tag must be on the document; a date filter drops the undated.
function columnClauses(applied, alias) {
  const clauses = [];
  const params = [];
  const add = (clause, value) => { clauses.push(clause); params.push(value); };
  const holds = (column) => `EXISTS (SELECT 1 FROM json_each(${alias}.${column}) WHERE value = ?)`;
  for (const tag of applied.tags ?? []) add(holds('filter_tags'), tag);
  if (applied.type) add(`${alias}.filter_type = ?`, applied.type);
  if (applied.dateFrom) add(`${alias}.filter_date >= ?`, applied.dateFrom);
  if (applied.dateTo) add(`${alias}.filter_date <= ?`, applied.dateTo);
  if (applied.sourceKind) add(holds('filter_source_kinds'), applied.sourceKind);
  return { clauses, params };
}

function hasFilterColumns(db) {
  return db.prepare('PRAGMA table_info(documents)').all().some((column) => column.name === 'filter_type');
}

function requireFilterColumns(db, applied) {
  if (COLUMN_FILTERS.some((key) => key in applied) && !hasFilterColumns(db)) {
    throw new Error('index has no filter columns: run knowledge_index again (embeddings are reused)');
  }
}

export { activeFilters, columnClauses, filterValues, hasFilterColumns, requireFilterColumns };
