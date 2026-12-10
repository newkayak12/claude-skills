import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../server.mjs';
import { redactor } from '../config.mjs';

// Fake dbs: no engine and no network. Every error here is what execute() throws.
const CFG = { password: 'zq9-Pw-77', user: 'qx_reader7', host: 'db-zz9.internal' };
const LEAK = ` for ${CFG.user}@${CFG.host} using ${CFG.password}`;
const MASKED = ' for ***@*** using ***';
// What trophy/hooks/failures.ts classes a database error by: a hint must add none of them.
const TRIGGERS = /max_execution_time|max_statement_time|statement_timeout|callTimeout|is not connected|was logged out|is not logged in|password missing from|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|PROTOCOL_CONNECTION_LOST|\bER_[A-Z_]+|\b(ORA|NJS|DPI|DPY)-\d+/;

const CONNECTION = /^next step: start or check the database.*your own SSH tunnel or port-forward/;
const TIMEOUT = /^next step: check the network, or raise --max-execution-ms \(.*prod.*10000 ms\)/;
const SQL = /^next step: fix the SQL, or check the table name/;
const DIRECT_AUTH = /^next step: .*--user\/--password/;

async function session({ err, vendor = 'mysql', profiles = null, platform = 'linux', redact = redactor(CFG) }) {
  const db = {
    check: (sql) => ({ ok: true, sql }),
    execute: async () => {
      throw Object.assign(new Error(err?.message), err);
    },
    describeTable: async () => {
      throw new Error('no such table');
    },
    close: async () => {},
  };
  const state = { profile: profiles ? 'dev' : null, db, redact, error: null };
  const server = createServer({ state, profiles, lim: { maxRows: 1000, maxExecutionMs: 30000 }, vendor, platform });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 't', version: '0' });
  await client.connect(b);
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
  return { call, query: () => call('query', { sql: 'SELECT 1' }), close: () => client.close() };
}

async function queryError(opts) {
  const s = await session(opts);
  try {
    return await s.query();
  } finally {
    await s.close();
  }
}

// [class hint, vendor, label, error fields without message, message, head prefix]
const CASES = [
  [CONNECTION, 'mysql', 'ECONNREFUSED', { code: 'ECONNREFUSED', errno: -111 }, 'connect ECONNREFUSED 10.0.0.1:3306'],
  [CONNECTION, 'mariadb', 'ECONNREFUSED', { code: 'ECONNREFUSED', errno: -111 }, 'connect ECONNREFUSED 10.0.0.1:3306'],
  [CONNECTION, 'postgres', 'ECONNREFUSED', { code: 'ECONNREFUSED' }, 'connect ECONNREFUSED 10.0.0.1:5432'],
  [CONNECTION, 'oracle', 'NJS-503', { code: 'NJS-503' }, 'NJS-503: connection to host could not be established'],
  [CONNECTION, 'oracle', 'NJS-511', { code: 'NJS-511' }, 'NJS-511: connection to listener was refused'],
  [CONNECTION, 'oracle', 'ORA-12541', { errorNum: 12541 }, 'ORA-12541: TNS:no listener'],
  [DIRECT_AUTH, 'mysql', 'ER_ACCESS_DENIED_ERROR', { code: 'ER_ACCESS_DENIED_ERROR', errno: 1045 }, 'Access denied'],
  [DIRECT_AUTH, 'postgres', '28P01', { code: '28P01' }, 'password authentication failed'],
  [DIRECT_AUTH, 'oracle', 'ORA-01017', { code: 'ORA-01017', errorNum: 1017 }, 'ORA-01017: invalid username/password; logon denied'],
  [TIMEOUT, 'mariadb', '1969', { code: 'ER_STATEMENT_TIMEOUT', errno: 1969 }, 'Query execution was interrupted (max_statement_time exceeded)'],
  [TIMEOUT, 'mariadb', 'errno 1969 alone', { errno: 1969 }, 'Query execution was interrupted'],
  [TIMEOUT, 'postgres', '57014', { code: '57014' }, 'canceling statement due to statement timeout'],
  [TIMEOUT, 'oracle', 'NJS-123', { code: 'NJS-123' }, 'NJS-123: call timeout of 1000 ms exceeded'],
  [TIMEOUT, 'oracle', 'DPY-4024', {}, 'DPY-4024: call timeout of 1000 ms exceeded'],
  [TIMEOUT, 'mysql', 'ER_QUERY_TIMEOUT', { code: 'ER_QUERY_TIMEOUT', errno: 3024 }, 'Query execution was interrupted, maximum statement execution time exceeded'],
  [SQL, 'mysql', 'ER_PARSE_ERROR', { code: 'ER_PARSE_ERROR', errno: 1064 }, 'You have an error in your SQL syntax'],
  [SQL, 'postgres', '42601', { code: '42601' }, 'syntax error at or near "FORM"'],
  [SQL, 'mysql', 'ER_NO_SUCH_TABLE', { code: 'ER_NO_SUCH_TABLE', errno: 1146 }, "Table 'x.orders' doesn't exist"],
  [SQL, 'postgres', '42P01', { code: '42P01' }, 'relation "orders" does not exist'],
  [SQL, 'oracle', 'ORA-00942', { code: 'ORA-00942', errorNum: 942 }, 'ORA-00942: table or view does not exist'],
  // Oracle syntax errors, by message
  [SQL, 'oracle', 'ORA-00900', {}, 'ORA-00900: invalid SQL statement'],
  [SQL, 'oracle', 'ORA-00907', {}, 'ORA-00907: missing right parenthesis'],
  [SQL, 'oracle', 'ORA-00923', {}, 'ORA-00923: FROM keyword not found where expected'],
  [SQL, 'oracle', 'ORA-00933', {}, 'ORA-00933: SQL command not properly ended'],
  [SQL, 'oracle', 'ORA-00936', {}, 'ORA-00936: missing expression'],
  [SQL, 'oracle', 'ORA-03048', {}, "ORA-03048: SQL reserved word 'FROM' is not syntactically valid following 'SELECT '"],
];

// The head is `error: <code>: <message>` exactly as without a next step; the step is the one line after it.
function split(text, head) {
  assert.ok(text.startsWith(`${head}\n`), text);
  const step = text.slice(head.length + 1);
  assert.ok(!step.includes('\n'), text);
  assert.doesNotMatch(step, TRIGGERS);
  return step;
}

for (const [hint, vendor, label, fields, message] of CASES) {
  test(`${vendor} ${label}: unchanged redacted head, then the next step`, async () => {
    const text = await queryError({ vendor, err: { ...fields, message: message + LEAK } });
    const head = `error: ${fields.code ? `${fields.code}: ` : ''}${message}${MASKED}`;
    assert.match(split(text, head), hint);
    for (const secret of Object.values(CFG)) assert.ok(!text.includes(secret), text);
  });
}

const DENIED = [
  ['mysql', { code: 'ER_ACCESS_DENIED_ERROR', message: 'Access denied' }],
  ['postgres', { code: '28P01', message: 'password authentication failed' }],
  ['oracle', { code: 'ORA-01017', message: 'ORA-01017: logon denied' }],
];

for (const [vendor, err] of DENIED) {
  const head = `error: ${err.code}: ${err.message}`;
  test(`${vendor} auth, profile mode on macOS: the next step is the login tool`, async () => {
    const step = split(await queryError({ vendor, err, profiles: {}, platform: 'darwin' }), head);
    assert.match(step, /^next step: call the login tool with name "dev"/);
    assert.doesNotMatch(step, /cli\.mjs/);
  });
  test(`${vendor} auth, profile mode elsewhere: the next step is the cli.mjs login command`, async () => {
    const step = split(await queryError({ vendor, err, profiles: {}, platform: 'linux' }), head);
    assert.match(step, new RegExp(`^next step: .*node \\S*cli\\.mjs login dev --vendor ${vendor}$`));
  });
}

for (const [platform, hint] of [
  ['darwin', /^next step: call the login tool with name "dev"/],
  ['linux', /^next step: .*node \S*cli\.mjs login dev --vendor postgres$/],
]) {
  test(`query after logout (${platform}): the 'was logged out' error names how to log in`, async () => {
    const s = await session({ vendor: 'postgres', profiles: { logout: async () => true }, platform });
    try {
      await s.call('logout', { name: 'dev' });
      const text = await s.query();
      const head = 'error: profile "dev" was logged out; log in again with the login tool';
      assert.match(split(text, head), hint);
    } finally {
      await s.close();
    }
  });
}

test('redact runs over the next step too: a user name that occurs in it is masked', async () => {
  const text = await queryError({ err: { code: 'ECONNREFUSED', message: 'x' }, redact: redactor({ user: 'tunnel' }) });
  assert.ok(text.includes('SSH ***'), text);
  assert.ok(!text.includes('tunnel'), text);
});

test('an error of no listed class gets no next step', async () => {
  const text = await queryError({ err: { code: 'ER_DBACCESS_DENIED_ERROR', errno: 1044, message: 'no access' } });
  assert.equal(text, 'error: ER_DBACCESS_DENIED_ERROR: no access');
});
