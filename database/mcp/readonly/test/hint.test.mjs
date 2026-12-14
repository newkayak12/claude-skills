import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../server.mjs';
import { checkQuery as mysql } from '../vendors/mysql.mjs';
import { checkQuery as mariadb } from '../vendors/mariadb.mjs';
import { checkQuery as postgres } from '../vendors/postgres.mjs';
import { checkQuery as oracle } from '../vendors/oracle.mjs';

// Fake dbs: no engine runs. The describe rows carry the keys each vendor's real describe SELECT uses.
const SQL = 'SELECT nme FROM orders o JOIN users u ON u.id = o.uid';
const COLS = { orders: ['id', 'total'], users: ['id', 'email'] };
const ROW = {
  mysql: (name) => ({ name, type: 'int', nullable: 'NO', key: '', default: null, extra: '', comment: '' }),
  postgres: (name) => ({ name, type: 'integer', nullable: 'NO', default: null, comment: null }),
  oracle: (name) => ({ name, type: 'NUMBER', nullable: 'N', default: null, comment: null }),
};

function fake({ vendor, check, err, cols = COLS, describe }) {
  const calls = { execute: 0, describe: [] };
  const row = ROW[vendor === 'mariadb' ? 'mysql' : vendor];
  const db = {
    check,
    execute: async () => {
      calls.execute++;
      throw Object.assign(new Error(err.message), err);
    },
    describeTable: async (t) => {
      calls.describe.push(t);
      if (describe) return describe(t);
      if (!cols[t]) throw new Error('no such table');
      return { table: t, columns: cols[t].map(row) };
    },
    close: async () => {},
  };
  return { db, calls };
}

async function run({ vendor, db, sql = SQL, redact = (m) => m, audit = () => {} }) {
  const state = { profile: null, db, redact, error: null };
  const server = createServer({ state, profiles: null, lim: { maxRows: 1000, maxExecutionMs: 30000 }, vendor, audit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 't', version: '0' });
  await client.connect(b);
  try {
    return await client.callTool({ name: 'query', arguments: { sql } });
  } finally {
    await client.close();
  }
}

const ENGINES = [
  ['mysql', mysql, { errno: 1054, code: 'ER_BAD_FIELD_ERROR', message: "Unknown column 'nme' in 'field list'" }, "error: ER_BAD_FIELD_ERROR: Unknown column 'nme' in 'field list'"],
  ['mariadb', mariadb, { errno: 1054, code: 'ER_BAD_FIELD_ERROR', message: "Unknown column 'nme' in 'field list'" }, "error: ER_BAD_FIELD_ERROR: Unknown column 'nme' in 'field list'"],
  ['postgres', postgres, { code: '42703', message: 'column "nme" does not exist' }, 'error: 42703: column "nme" does not exist'],
  ['oracle', oracle, { errorNum: 904, message: 'ORA-00904: "NME": invalid identifier' }, 'error: ORA-00904: "NME": invalid identifier'],
];

for (const [vendor, check, err, driver] of ENGINES) {
  test(`${vendor}: unknown column keeps the driver message and lists the columns of the named tables`, async () => {
    const { db, calls } = fake({ vendor, check, err });
    const r = await run({ vendor, db });
    assert.equal(r.isError, true);
    const text = r.content[0].text;
    assert.ok(text.startsWith(driver), text);
    assert.ok(text.includes('columns of the tables in this query — orders: id, total; users: id, email'), text);
    assert.deepEqual(calls.describe, ['orders', 'users']);
  });
}

test('bound: 120 columns list 50 names then (+70 more)', async () => {
  const wide = Array.from({ length: 120 }, (_, i) => `c${i + 1}`);
  const { db } = fake({ vendor: 'mysql', check: mysql, err: ENGINES[0][2], cols: { orders: wide } });
  const text = (await run({ vendor: 'mysql', db, sql: 'SELECT nme FROM orders' })).content[0].text;
  assert.ok(text.includes('c50, … (+70 more)'), text);
  assert.ok(!text.includes('c51'), text);
});

test('bound: 7 named tables call describeTable at most 5 times', async () => {
  const names = ['t1', 't2', 't3', 't4', 't5', 't6', 't7'];
  const cols = Object.fromEntries(names.map((n) => [n, ['id']]));
  const { db, calls } = fake({ vendor: 'mysql', check: mysql, err: ENGINES[0][2], cols });
  await run({ vendor: 'mysql', db, sql: `SELECT nme FROM ${names.join(', ')}` });
  assert.deepEqual(calls.describe, ['t1', 't2', 't3', 't4', 't5']);
});

test('no column hint: a missing table gets the SQL next step and describes nothing', async () => {
  for (const err of [{ errno: 1146, code: 'ER_NO_SUCH_TABLE', message: "Table 'x.orders' doesn't exist" }, { code: '42P01', message: 'relation "orders" does not exist' }]) {
    const { db, calls } = fake({ vendor: 'mysql', check: mysql, err });
    const r = await run({ vendor: 'mysql', db });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, `error: ${err.code}: ${err.message}\nnext step: fix the SQL, or check the table name (list_tables shows what exists)`);
    assert.deepEqual(calls.describe, []);
  }
});

test('no hint: every describe throws, or no table is named, leaves the original text and one audit error', async () => {
  const entries = [];
  const failing = fake({ vendor: 'mysql', check: mysql, err: ENGINES[0][2], describe: async () => Promise.reject(new Error('boom')) });
  const r = await run({ vendor: 'mysql', db: failing.db, audit: (e) => entries.push(e) });
  assert.equal(r.content[0].text, "error: ER_BAD_FIELD_ERROR: Unknown column 'nme' in 'field list'");
  assert.equal(failing.calls.describe.length, 2);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].error, 'ER_BAD_FIELD_ERROR');

  const none = fake({ vendor: 'mysql', check: mysql, err: ENGINES[0][2] });
  const r2 = await run({ vendor: 'mysql', db: none.db, sql: 'SELECT nme' });
  assert.equal(r2.content[0].text, "error: ER_BAD_FIELD_ERROR: Unknown column 'nme' in 'field list'");
  assert.deepEqual(none.calls.describe, []);
});

test('read-only: the failing execute runs once; the hint path only calls describeTable', async () => {
  const { db, calls } = fake({ vendor: 'postgres', check: postgres, err: ENGINES[2][2] });
  await run({ vendor: 'postgres', db });
  assert.equal(calls.execute, 1);
  assert.deepEqual(calls.describe, ['orders', 'users']);
});

test('redact: state.redact runs over the hint, masking a column name that holds a configured value', async () => {
  const { db } = fake({ vendor: 'mysql', check: mysql, err: ENGINES[0][2], cols: { orders: ['app_id', 'total'] } });
  const r = await run({ vendor: 'mysql', db, sql: 'SELECT nme FROM orders', redact: (m) => m.replaceAll('app', '***') });
  const text = r.content[0].text;
  assert.ok(text.includes('orders: ***_id, total'), text);
  assert.ok(!text.includes('app_id'), text);
});
