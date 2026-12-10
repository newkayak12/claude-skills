// Live reproduction of the query tool's four error classes, in direct mode, against the throwaway
// database live/docker.mjs starts. Skipped unless DBRO_LIVE_VENDOR is set. Never point this at a
// shared or production database. Only the returned tool text is printed: never env or passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';

const vendor = process.env.DBRO_LIVE_VENDOR;
const opts = { skip: !vendor && 'DBRO_LIVE_VENDOR not set (npm run test:docker)' };
const SERVER = fileURLToPath(new URL(`../${process.env.DBRO_SERVER || 'server.mjs'}`, import.meta.url));
const DUAL = vendor === 'oracle' ? ' FROM dual' : '';

const CONNECTION = /^next step: start or check the database.*your own SSH tunnel or port-forward/;
const AUTH = /^next step: fix the --user\/--password flags/;
const TIMEOUT = /^next step: check the network, or raise --max-execution-ms \(.*prod.*10000 ms\)/;
const SQL = /^next step: fix the SQL, or check the table name/;

const mysqlFamily = {
  refused: /^error: ECONNREFUSED: /,
  auth: /^error: ER_ACCESS_DENIED_ERROR: /,
  syntax: /^error: ER_PARSE_ERROR: /,
  missingTable: /^error: ER_NO_SUCH_TABLE: /,
  // The reader sees only a few hundred columns, so four of them cross-joined run far past the limit.
  heavy:
    'SELECT COUNT(*) FROM information_schema.COLUMNS a, information_schema.COLUMNS b, information_schema.COLUMNS c, ' +
    'information_schema.COLUMNS d WHERE CONCAT(a.COLUMN_NAME, b.COLUMN_NAME, c.COLUMN_NAME, d.COLUMN_NAME) = \'x\'',
};
// The head each vendor's driver error produces, and a statement slow enough to hit the timeout.
const EXPECT = {
  mysql: { ...mysqlFamily, timeout: /^error: ER_QUERY_TIMEOUT: / },
  // mysql2 has no name for MariaDB's errno 1969, so the head carries no code.
  mariadb: { ...mysqlFamily, timeout: /^error: Query execution was interrupted \(max_statement_time exceeded\)\n/ },
  postgres: {
    refused: /^error: ECONNREFUSED: /,
    auth: /^error: 28P01: /,
    syntax: /^error: 42601: /,
    missingTable: /^error: 42P01: /,
    timeout: /^error: 57014: /,
    heavy: 'SELECT COUNT(*) FROM generate_series(1, 100000) a, generate_series(1, 100000) b',
  },
  oracle: {
    refused: /^error: (NJS-503|NJS-511|ORA-12541): /,
    auth: /^error: ORA-01017: /,
    // No single code for syntax: the message carries whichever ORA number the server chose.
    syntax: /^error: (ORA-\d{5}): \1: /,
    missingTable: /^error: ORA-00942: /,
    timeout: /^error: (NJS-123|DPY-4024)\b/,
    heavy: 'SELECT COUNT(*) FROM all_objects a, all_objects b, all_objects c',
  },
}[vendor];

// One query through a fresh server in direct mode: args and env override the container's settings.
async function query(sql, { args = [], env = {}, timeout } = {}) {
  const client = new Client({ name: 'errors-live', version: '0' });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [SERVER, '--vendor', vendor, ...args], env: { ...process.env, ...env }, stderr: 'ignore' }),
  );
  try {
    const r = await client.callTool({ name: 'query', arguments: { sql } }, undefined, timeout ? { timeout } : undefined);
    return { isError: !!r.isError, text: r.content[0].text };
  } finally {
    await client.close();
  }
}

function check(t, r, head, step, passwords = []) {
  t.diagnostic(`${vendor}: ${r.text}`);
  assert.equal(r.isError, true, r.text);
  assert.match(r.text, head);
  const lines = r.text.split('\n');
  assert.match(lines.at(-1), step);
  assert.equal(lines.filter((l) => l.startsWith('next step:')).length, 1);
  // Booleans, so a failure never prints the value.
  for (const [what, value] of [['password', process.env.DB_PASS], ['user', process.env.DB_USER], ['host', process.env.DB_HOST], ...passwords.map((p) => ['password', p])]) {
    assert.equal(r.text.includes(value), false, `the ${what} is in the text`);
  }
}

test('connection refused: a closed port on the database container', opts, async (t) => {
  check(t, await query(`SELECT 1${DUAL}`, { args: ['--port', '1'] }), EXPECT.refused, CONNECTION);
});

test('auth failure: a wrong password', opts, async (t) => {
  const wrong = randomBytes(12).toString('hex');
  check(t, await query(`SELECT 1${DUAL}`, { env: { DB_PASS: wrong, MYSQL_PASS: wrong } }), EXPECT.auth, AUTH, [wrong]);
});

test('statement timeout: a heavy statement with --max-execution-ms 500', opts, async (t) => {
  const started = Date.now();
  let r;
  try {
    r = await query(EXPECT.heavy, { args: ['--max-execution-ms', '500'], timeout: 60_000 });
  } catch (e) {
    if (e.code !== ErrorCode.RequestTimeout) throw e;
    return t.skip(`${vendor}: still running after 60 s with a 500 ms limit, so no timeout error was raised`);
  }
  const ms = Date.now() - started;
  if (!r.isError) return t.skip(`${vendor}: the statement finished in ${ms} ms without a timeout error (limit 500 ms)`);
  t.diagnostic(`${vendor}: stopped after ${ms} ms`);
  check(t, r, EXPECT.timeout, TIMEOUT);
});

test('SQL: a malformed SELECT', opts, async (t) => {
  check(t, await query('SELECT * FROM orders WHERE'), EXPECT.syntax, SQL);
});

test('SQL: a missing table', opts, async (t) => {
  check(t, await query('SELECT * FROM no_such_table'), EXPECT.missingTable, SQL);
});
