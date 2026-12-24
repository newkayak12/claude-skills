// Registers the sqlite backend and dispatches the public calls to a store's backend.
import { backendFor, registerBackend } from './knowledge-backend.mjs';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import { sqliteBuildIndex } from './sqlite-index.mjs';
import { sqliteGet, sqliteNeighbors, sqliteStatus } from './sqlite-read.mjs';
import { sqliteSearch } from './sqlite-search.mjs';

registerBackend('sqlite', {
  index: sqliteBuildIndex,
  search: sqliteSearch,
  get: sqliteGet,
  neighbors: sqliteNeighbors,
  status: sqliteStatus,
});

// The public entry points keep their names and return shapes; each asks the
// store which backend it uses.
const backendOf = (inputRoot, options) => backendFor(findKnowledgeRoot(inputRoot), options);
function buildIndex(inputRoot, options = {}) {
  return backendOf(inputRoot, options).index(inputRoot, options);
}
function searchIndex(inputRoot, query, options = {}) {
  return backendOf(inputRoot, options).search(inputRoot, query, options);
}
function getDocument(inputRoot, id, options = {}) {
  return backendOf(inputRoot, options).get(inputRoot, id, options);
}
function graphNeighbors(inputRoot, query, options = {}) {
  return backendOf(inputRoot, options).neighbors(inputRoot, query, options);
}
function indexStatus(inputRoot, options = {}) {
  return backendOf(inputRoot, options).status(inputRoot, options);
}

export { buildIndex, getDocument, graphNeighbors, indexStatus, searchIndex };
