#!/usr/bin/env node
// The optional GraphQLite extension (colliery-io/graphqlite, MIT): where its library
// lives, how to load it, the install, and the in-memory graph that graph expansion
// asks for 2-hop sets and PageRank. Loading never uses the network; only
// ensureGraphqlite (and the install command) does.
//
//   node knowledge-graphqlite.mjs install [dir]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSqlite } from './sqlite-db.mjs';

const VERSION = '1.0.0';
const ENTRY = 'sqlite3_graphqlite_init';
const BASE_URL = `https://github.com/colliery-io/graphqlite/releases/download/v${VERSION}`;
// sha512 (hex) of each release asset at VERSION.
const PINS = {
  'darwin-arm64': ['graphqlite-macos-arm64.dylib', 'f6c60df474af760aabe6a55259f3cd69b31e95705a57882b2f365796ec66652d2f5c46f72deb4a9c5296899ea44073d55344697b76a188e8c68fa1ef56e25a20'],
  'darwin-x86_64': ['graphqlite-macos-x86_64.dylib', '0bc5d7d124d7156a69005d721d6d192c15fe7de5bb81ed506337999abbb55fdd5b8b1cbf612c83570e476b8a675d77d7c2b287eb6cb00989da3d5c067512e007'],
  'linux-arm64': ['graphqlite-linux-aarch64.so', 'a7973f2a2a00727b2402135e465d5545196b14356e35b3a696f585f55544be0e60e8b5ac817ae9c0bcd35155fddd43c0ba59b7bd4de36ab99b20fe9f1d4fa276'],
  'linux-x86_64': ['graphqlite-linux-x86_64.so', '6cb9346e4542921c9fbe3f3f1ce2996b3a5ff6bb7ed6c26b9ac254ca6ddf6bd88bf5973b9812d55f9b8e5caa707f4b66cfddae58bf297223a006c09d13cd3f88'],
  'win32-x86_64': ['graphqlite-windows-x86_64.dll', '5afca7002f347978de964e772b4b4cb1bf1a9e77200ff8e41689927c111e2e0794c63140e5c26046fa551306bbf0b2a4c514e2c511c448a6b96533d968747bcb'],
};

const libraryName = (platform) => `graphqlite.${{ darwin: 'dylib', win32: 'dll' }[platform] || 'so'}`;
const cacheDir = () => join(homedir(), '.cache', 'knowledge', 'graphqlite', VERSION);

/** KNOWLEDGE_GRAPHQLITE is a library file or `off`; unset means the user cache. */
export function graphqliteLibraryPath(env = process.env) {
  const value = env.KNOWLEDGE_GRAPHQLITE;
  if (value === 'off') return null;
  return value ? resolve(value) : join(cacheDir(), libraryName(process.platform));
}

/** `db` must have been opened with `allowExtension: true`. */
export function loadGraphqlite(db, env = process.env) {
  const path = graphqliteLibraryPath(env);
  if (path === null) return { loaded: false, reason: 'off' };
  if (!existsSync(path)) return { loaded: false, reason: 'not-installed' };
  try {
    db.enableLoadExtension(true);
    db.loadExtension(path, ENTRY);
    return { loaded: true };
  } catch (error) {
    return { loaded: false, reason: 'load-failed', error: error.message };
  } finally {
    db.enableLoadExtension?.(false);
  }
}

export async function installGraphqlite(dir = cacheDir(), {
  platform = process.platform,
  arch = process.arch,
  baseUrl = BASE_URL,
  pins = PINS,
} = {}) {
  const target = `${platform}-${arch === 'x64' ? 'x86_64' : arch}`;
  if (!pins[target]) throw new Error(`graphqlite ${VERSION} has no build for ${target}`);
  const [asset, sha512] = pins[target];
  const url = `${baseUrl.replace(/\/+$/, '')}/${asset}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (createHash('sha512').update(body).digest('hex') !== sha512) {
    throw new Error(`sha512 mismatch for ${url}: nothing installed`);
  }
  mkdirSync(dir, { recursive: true });
  // Rename, so a process that has the old library mapped keeps its own copy.
  const temporary = join(dir, `${libraryName(platform)}.${process.pid}.tmp`);
  writeFileSync(temporary, body);
  const path = join(dir, libraryName(platform));
  renameSync(temporary, path);
  return path;
}

/**
 * Install the pinned library when it is missing. Never throws. Returns one of
 * {action:'off'}, {action:'present', path}, {action:'skipped', reason},
 * {action:'installed', path}, {action:'failed', error, install}.
 */
export async function ensureGraphqlite(env = process.env, installOptions = {}) {
  try {
    const path = graphqliteLibraryPath(env);
    if (path === null) return { action: 'off' };
    if (existsSync(path)) return { action: 'present', path };
    const dir = dirname(path);
    const install = `node "${fileURLToPath(import.meta.url)}" install${env.KNOWLEDGE_GRAPHQLITE ? ` "${dir}"` : ''}`;
    const name = libraryName(installOptions.platform || process.platform);
    if (basename(path) !== name) return { action: 'skipped', reason: `${path} is not named ${name}` };
    try {
      return { action: 'installed', path: await installGraphqlite(dir, installOptions) };
    } catch (error) {
      return { action: 'failed', error: error.cause ? `${error.message}: ${error.cause.message}` : error.message, install };
    }
  } catch (error) {
    return { action: 'failed', error: error.message, install: null };
  }
}

const cypher = (db, query, params) => JSON.parse(
  db.prepare('SELECT cypher(?, ?) AS result').get(query, JSON.stringify(params ?? {})).result,
);

/**
 * An in-memory graph of `edges` ({source, target} node ids, both directions are
 * walked). Returns {ok:false, reason} when the library is off, absent or fails;
 * else {ok:true, levels(nodeId, hops), pageRank(), close()}. Never throws.
 */
export function openGraph(edges, env = process.env) {
  let db;
  try {
    db = openSqlite(':memory:', { allowExtension: true });
    const loaded = loadGraphqlite(db, env);
    if (!loaded.loaded) {
      db.close();
      return { ok: false, reason: loaded.reason === 'load-failed' ? `graphqlite failed to load: ${loaded.error}` : loaded.reason === 'off' ? 'graphqlite is off (KNOWLEDGE_GRAPHQLITE=off)' : 'graphqlite is not installed' };
    }
    const ids = [...new Set(edges.flatMap((edge) => [edge.source, edge.target]))];
    cypher(db, 'UNWIND $ids AS i CREATE (:N {id: i})', { ids });
    cypher(db, 'UNWIND $e AS e MATCH (a:N {id: e.s}), (b:N {id: e.t}) CREATE (a)-[:R]->(b)',
      { e: edges.map((edge) => ({ s: edge.source, t: edge.target })) });
    return {
      ok: true,
      // The nodes at distance 1, and those at distance 2 and not 1 (hops 2 only).
      levels(nodeId, hops) {
        const one = cypher(db, 'MATCH (a:N {id: $id})--(x) RETURN DISTINCT x.id AS id', { id: nodeId }).map((row) => row.id);
        if (hops < 2) return [one];
        const within = cypher(db, 'MATCH (a:N {id: $id})-[*1..2]-(x) RETURN DISTINCT x.id AS id', { id: nodeId }).map((row) => row.id);
        const first = new Set(one);
        return [one, within.filter((id) => !first.has(id))];
      },
      pageRank() {
        const rows = cypher(db, 'CALL pageRank() YIELD user_id, score RETURN user_id, score');
        return new Map(rows.map((row) => [row.user_id, row.score]));
      },
      close() { db.close(); },
    };
  } catch (error) {
    try { db?.close(); } catch { /* already closed */ }
    return { ok: false, reason: `graphqlite failed: ${error.message}` };
  }
}

// realpath: through a symlinked folder argv[1] is the link, import.meta.url is not.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, dir] = process.argv.slice(2);
  try {
    if (command !== 'install') throw new Error('usage: knowledge-graphqlite.mjs install [dir]');
    console.log(`graphqlite ${VERSION} installed: ${await installGraphqlite(dir && resolve(dir))}`);
  } catch (error) {
    console.error(error.cause ? `${error.message}: ${error.cause.message}` : error.message);
    process.exitCode = 1;
  }
}
