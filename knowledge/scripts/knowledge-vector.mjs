#!/usr/bin/env node
// The optional sqlite-vector extension: where its library lives, how to load it,
// and the install. Loading never uses the network; only ensureVector (and the
// install command) does.
//
//   node knowledge-vector.mjs install [dir]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pinned exactly: releases up to 1.1.0 carry the Elastic licence, not Apache-2.0.
const VERSION = '1.2.0';
// dist.integrity of each @sqliteai/sqlite-vector-<platform> package at VERSION.
const PINS = {
  'darwin-arm64': 'sha512-k5/wMDAxNQLF4MnJ5lk2rMpuLaZ0nz6J+VZwxVirZpQKGojR05WxneUsdoSjcYoiIaaHhAo4xMSQXyj6AXia9A==',
  'darwin-x86_64': 'sha512-uNiGl4LUZL+v5gfmOl88LW6PXrARaYaHlbZRlML6q/HDUqvsUO9vlL7hb+T2uMFjHchidAVv9IEuR8Aw3XX5bg==',
  'linux-arm64': 'sha512-+/o7c+BJkfbw2+5cYtULCsFuO19Pz7JiPWeRRsc6d/E5k9AgDxFyV9spfpz+7tLv5ZgdvuewfhJgYDnY8hY3DQ==',
  'linux-x86_64': 'sha512-ZJ6UwxDieUO5lTUKkVWcwKAdeUW7wwJgQw7R4UZRkaTLoA6rj0TL16+BSYIkHDgM05sJLZ53evdChes3tD6kWA==',
  'linux-arm64-musl': 'sha512-gZZpbWxBr3Z3/ACRhsoAc2k9UU5fgao+dkSUOen/rxwh1ajyhA70umXY8OZQPr/DSGXfVORwxGi+Pe/xsHEXug==',
  'linux-x86_64-musl': 'sha512-V2CXpWEnuosApZcUM6HfKsz9ziXVh4M2XZ24lQ4smTzvGO3Dl3qhe2NX6DgibuUDjh36AhLLwbZpASgQ5jyYUQ==',
  'win32-x86_64': 'sha512-TJz6Obwm9xEPz8aer2c01sZSCMzgxguGknj7ayIH9BQl9fo08haKZjQePwfShCFEcdNjPK2xuMWvA2OJx2znLg==',
};

const libraryName = (platform) => `vector.${{ darwin: 'dylib', win32: 'dll' }[platform] || 'so'}`;
const cacheDir = () => join(homedir(), '.cache', 'knowledge', 'sqlite-vector', VERSION);

/** KNOWLEDGE_SQLITE_VECTOR is a library file or `off`; unset means the user cache. */
export function vectorLibraryPath(env = process.env) {
  const value = env.KNOWLEDGE_SQLITE_VECTOR;
  if (value === 'off') return null;
  return value ? resolve(value) : join(cacheDir(), libraryName(process.platform));
}

/** `db` must have been opened with `allowExtension: true`. */
export function loadVector(db, env = process.env) {
  const path = vectorLibraryPath(env);
  if (path === null) return { loaded: false, reason: 'off' };
  if (!existsSync(path)) return { loaded: false, reason: 'not-installed' };
  try {
    db.enableLoadExtension(true);
    db.loadExtension(path);
    return { loaded: true };
  } catch (error) {
    return { loaded: false, reason: 'load-failed', error: error.message };
  } finally {
    db.enableLoadExtension?.(false);
  }
}

// An npm tarball is a gzipped tar: a 512-byte header per entry, then its body.
function tarEntries(tarball) {
  // Only the installer needs zlib; a search imports this module and should not pay for it.
  const tar = process.getBuiltinModule('node:zlib').gunzipSync(tarball);
  const entries = new Map();
  const text = (from, length) => tar.toString('utf8', from, from + length).split('\0')[0];
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const size = parseInt(text(at + 124, 12), 8);
    entries.set(text(at, 100), tar.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

export async function installVector(dir = cacheDir(), {
  platform = process.platform,
  arch = process.arch,
  musl = platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime,
  registry = process.env.npm_config_registry || 'https://registry.npmjs.org',
  pins = PINS,
} = {}) {
  const target = `${platform}-${arch === 'x64' ? 'x86_64' : arch}${musl ? '-musl' : ''}`;
  if (!pins[target]) throw new Error(`sqlite-vector ${VERSION} has no build for ${target}`);
  const name = `sqlite-vector-${target}`;
  const url = `${registry.replace(/\/+$/, '')}/@sqliteai/${name}/-/${name}-${VERSION}.tgz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const tarball = Buffer.from(await response.arrayBuffer());
  if (`sha512-${createHash('sha512').update(tarball).digest('base64')}` !== pins[target]) {
    throw new Error(`sha512 mismatch for ${url}: nothing installed`);
  }
  const entries = tarEntries(tarball);
  // The library goes last, so its presence means the licence is beside it.
  const files = ['LICENSE.md', libraryName(platform)].map((file) => [file, entries.get(`package/${file}`)]);
  const missing = files.find(([, body]) => !body);
  if (missing) throw new Error(`${url} holds no ${missing[0]}`);
  mkdirSync(dir, { recursive: true });
  for (const [file, body] of files) {
    // Rename, so a process that has the old library mapped keeps its own copy.
    const temporary = join(dir, `${file}.${process.pid}.tmp`);
    writeFileSync(temporary, body);
    renameSync(temporary, join(dir, file));
  }
  return join(dir, files[1][0]);
}

/**
 * Install the pinned library when it is missing. Never throws. Returns one of
 * {action:'off'}, {action:'present', path}, {action:'skipped', reason},
 * {action:'installed', path}, {action:'failed', error, install}.
 */
export async function ensureVector(env = process.env, installOptions = {}) {
  try {
    const path = vectorLibraryPath(env);
    if (path === null) return { action: 'off' };
    if (existsSync(path)) return { action: 'present', path };
    const dir = dirname(path);
    const install = `node "${fileURLToPath(import.meta.url)}" install${env.KNOWLEDGE_SQLITE_VECTOR ? ` "${dir}"` : ''}`;
    const name = libraryName(installOptions.platform || process.platform);
    if (basename(path) !== name) return { action: 'skipped', reason: `${path} is not named ${name}` };
    try {
      return { action: 'installed', path: await installVector(dir, installOptions) };
    } catch (error) {
      return { action: 'failed', error: error.cause ? `${error.message}: ${error.cause.message}` : error.message, install };
    }
  } catch (error) {
    return { action: 'failed', error: error.message, install: null };
  }
}

// realpath: through a symlinked folder argv[1] is the link, import.meta.url is not.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, dir] = process.argv.slice(2);
  try {
    if (command !== 'install') throw new Error('usage: knowledge-vector.mjs install [dir]');
    console.log(`sqlite-vector ${VERSION} installed: ${await installVector(dir && resolve(dir))}`);
  } catch (error) {
    console.error(error.cause ? `${error.message}: ${error.cause.message}` : error.message);
    process.exitCode = 1;
  }
}
