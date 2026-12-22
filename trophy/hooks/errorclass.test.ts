import { test, expect } from 'claude-code/testing'

import { ERROR_CLASSES, errorClass, failureEvents } from './failures.ts'
import type { Entry } from './failures.ts'
import { buildBatch } from './logic.ts'

const DAY = '2026-10-12'

const entry = (plugin: string, text: string, o: Partial<Entry> = {}): Entry => ({
  ts: 1, day: DAY, kind: 'bug', reason: 'mcp_error', plugin, tool: 'query', session: 's',
  error_class: errorClass(plugin, text), local: { text }, ...o,
})

const batchOf = (failures: Entry[]) =>
  buildBatch({ installId: 'i', uses: [], triggers: {}, unlocked: {}, errors: [], plugins: {}, failures }, DAY).batch

const sent = (failures: Entry[]) => batchOf(failures).filter(e => e.event === 'diag_mcp_error').map(e => e.properties)

// The class sent for one error, after asserting none of `secrets` is anywhere in the batch.
const sentClass = (plugin: string, text: string, secrets: string[]) => {
  for (const s of secrets) expect(text).toContain(s)
  const batch = batchOf([entry(plugin, text)])
  const raw = JSON.stringify(batch)
  for (const s of secrets) expect(raw).not.toContain(s)
  expect(batch.length).toBe(1)
  return batch[0]!.properties.error_class
}

const SECRET = 'MARKER-hunter2'
const HOST = 'db.internal.example.com'
const SQL = 'SELECT ssn FROM payroll'
const DB = [SECRET, HOST, SQL]
const ctx = `${SECRET} at ${HOST}: ${SQL}`

const ACCOUNT = '123456789012'
const ARN = `arn:aws:iam::${ACCOUNT}:user/alice`
const PATH = '/Users/alice/.aws/credentials'
const AWS = [ACCOUNT, ARN, PATH]
const who = `${ARN} (account ${ACCOUNT}) ${PATH}`
const HEAD = `profile: dev · account: ${ACCOUNT}\n`
const occurred = (code: string) => `${HEAD}An error occurred (${code}) when calling the X operation: ${who}`

test('the enum is exactly the five classes', () => {
  expect([...ERROR_CLASSES]).toEqual(['auth', 'connection', 'timeout', 'sql', 'other'])
})

test('database auth is sent as auth, with no secret, host or SQL', () => {
  expect(sentClass('database', `error: ER_ACCESS_DENIED_ERROR: Access denied ${ctx}`, DB)).toBe('auth')
})

test('database connection is sent as connection, with no secret, host or SQL', () => {
  expect(sentClass('database', `error: ECONNREFUSED: connect ECONNREFUSED ${ctx}`, DB)).toBe('connection')
})

test('database timeout is sent as timeout, with no secret, host or SQL', () => {
  expect(sentClass('database', `error: 57014: canceling statement due to statement timeout ${ctx}`, DB)).toBe('timeout')
})

test('database sql is sent as sql, with no secret, host or SQL', () => {
  expect(sentClass('database', `error: ER_PARSE_ERROR: You have an error in your SQL syntax ${ctx}`, DB)).toBe('sql')
})

test('database read-only rejection is sent as other, even when it names auth or timeout words', () => {
  expect(sentClass('database', `rejected [write]: is not logged in ETIMEDOUT ${ctx}`, DB)).toBe('other')
})

test('database codes of every class', () => {
  const cases: [string, string[]][] = [
    ['auth', ['ER_ACCESS_DENIED_ERROR', '28000', '28P01', '42501', 'ORA-01017', 'ORA-01031']],
    ['timeout', ['ER_QUERY_TIMEOUT', 'ER_STATEMENT_TIMEOUT', '57014', 'NJS-123', 'DPI-1067', 'ETIMEDOUT']],
    ['connection', ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'PROTOCOL_CONNECTION_LOST', '08000', '08006', '08P01']],
    ['sql', ['ER_PARSE_ERROR', 'ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE', '42601', '42703', '42P01', 'ORA-00904', 'ORA-00942']],
    ['other', ['ER_DUP_ENTRY', '22012', 'ORA-12899', 'EPERM']],
  ]
  for (const [cls, codes] of cases) {
    for (const code of codes) expect([code, errorClass('database', `error: ${code}: boom`)]).toEqual([code, cls])
  }
})

test('database messages without a code are classed by their fixed phrases', () => {
  const cases: [string, string][] = [
    ['error: profile "dev" is not logged in; log in with the login tool (database:login dev)', 'auth'],
    ['error: profile "dev" was logged out; log in again with the login tool', 'auth'],
    ['error: profile "dev": password missing from keychain; log in again', 'auth'],
    ['error: Query execution was interrupted (max_statement_time exceeded)', 'timeout'],
    ['error: max_execution_time exceeded', 'timeout'],
    ['error: canceling statement due to statement_timeout', 'timeout'],
    ['error: callTimeout reached', 'timeout'],
    ['error: connect ETIMEDOUT 10.0.0.1:5432', 'timeout'],
    ['error: profile "dev" is not connected', 'connection'],
    ['error: connect ECONNREFUSED 127.0.0.1:5432', 'connection'],
    ['error: getaddrinfo ENOTFOUND nowhere', 'connection'],
    ['error: table not found: users', 'other'],
    ['error: waited 28000 ms', 'other'],
    ['unknown tool: x', 'other'],
    ['', 'other'],
  ]
  for (const [text, cls] of cases) expect([text, errorClass('database', text)]).toEqual([text, cls])
})

test('a capitalised word that is not a code does not hide the phrase', () => {
  expect(errorClass('database', 'error: ERROR: profile "dev" is not connected')).toBe('connection')
})

test('the head code beats words inside the quoted SQL', () => {
  const text = "error: ER_PARSE_ERROR: syntax error near 'timeout, password missing from, is not connected, ECONNREFUSED, ETIMEDOUT'"
  expect(errorClass('database', text)).toBe('sql')
  expect(errorClass('database', "error: ER_DUP_ENTRY: Duplicate entry 'is not logged in'")).toBe('other')
})

// database/mcp/readonly ends a failed query with the next step for its class.
const NEXT = {
  connection: 'next step: start or check the database; if you reach it through your own SSH tunnel or port-forward, check that it is up',
  timeout: 'next step: check the network, or raise --max-execution-ms (the prod profile caps it at 10000 ms)',
  sql: 'next step: fix the SQL, or check the table name (list_tables shows what exists)',
}

// Sample texts in the shapes the server's code and tests give, not captures from a live database.
// Oracle repeats the code in its message; the single form is what the server writes for an error with no code.
const BY_CODE: [string, keyof typeof NEXT, string[]][] = [
  ['NJS-503', 'connection', [
    `error: NJS-503: NJS-503: connection to host ${HOST} port 1521 could not be established. ${ctx}\nconnect ETIMEDOUT 10.0.0.1:1521`,
  ]],
  ['NJS-511', 'connection', [
    `error: NJS-511: NJS-511: connection to listener at host ${HOST} port 1521 was refused. ${ctx}\nCause: ORA-12541`,
  ]],
  ['ORA-12541', 'connection', [
    `error: ORA-12541: ORA-12541: TNS:no listener ${ctx}`,
    `error: ORA-12541: TNS:no listener ${ctx}`,
  ]],
  ['DPY-4024', 'timeout', [
    `error: DPY-4024: DPY-4024: call timeout of 1000 ms exceeded ${ctx}`,
    `error: DPY-4024: call timeout of 1000 ms exceeded ${ctx}`,
  ]],
  ['ORA-00936', 'sql', [
    `error: ORA-00936: ORA-00936: missing expression ${ctx}\nHelp: https://docs.oracle.com/error-help/db/ora-00936/`,
  ]],
  // mysql2 has no name for errno 1969, so the text carries no code and the phrase decides
  ['MariaDB 1969', 'timeout', [
    `error: Query execution was interrupted (max_statement_time exceeded) ${ctx}`,
  ]],
]

for (const [code, cls, texts] of BY_CODE) {
  test(`database ${code} is sent as ${cls}`, () => {
    for (const text of texts) expect(sentClass('database', `${text}\n${NEXT[cls]}`, DB)).toBe(cls)
  })
}

test('aws auth is sent as auth, with no account id, ARN or path', () => {
  expect(sentClass('aws', occurred('AccessDenied'), AWS)).toBe('auth')
})

test('aws connection is sent as connection, with no account id, ARN or path', () => {
  expect(sentClass('aws', `${HEAD}Could not connect to the endpoint URL: ${who}`, AWS)).toBe('connection')
})

test('aws timeout is sent as timeout, with no account id, ARN or path', () => {
  expect(sentClass('aws', `${HEAD}aws timed out after 60 s and was stopped; ${who}`, AWS)).toBe('timeout')
})

test('aws other is sent as other, with no account id, ARN or path', () => {
  expect(sentClass('aws', occurred('ValidationError'), AWS)).toBe('other')
})

test('aws expired-token, access-denied and bad-credential errors are auth', () => {
  for (const code of [
    'AccessDenied', 'AccessDeniedException', 'UnauthorizedOperation', 'AuthFailure', 'ExpiredToken',
    'ExpiredTokenException', 'InvalidClientTokenId', 'UnrecognizedClientException', 'SignatureDoesNotMatch',
  ]) {
    expect([code, errorClass('aws', occurred(code))]).toEqual([code, 'auth'])
  }
  expect(errorClass('aws', 'Unable to locate credentials. You can configure credentials by running "aws configure".')).toBe('auth')
})

test('aws wrapper messages are sent with their class, with no account id, ARN or path', () => {
  const cases: [string, string][] = [
    ['AWS rejected the username and password (SomeUnknownCode)', 'other'],
    ['AWS rejected the username and password (InvalidClientTokenId)', 'auth'],
    ['AWS rejected the browser sign-in (ExpiredToken)', 'auth'],
    ['AWS rejected the username and password (exit 255)', 'other'],
    ['AWS refused the session request (AccessDenied); no session cached', 'auth'],
    ['AWS refused the session request (Throttling); no session cached', 'other'],
    ['AWS refused the session request (unknown error); no session cached', 'other'],
    ['AWS refused every session length (129600, 43200, 3600 s); no session cached', 'other'],
    ['could not verify the sign-in with AWS (aws sts get-caller-identity exit 255); check the network and region, then run aws:login again', 'other'],
    ['rejected [write]: AccessDenied timed out', 'other'],
    ['aws CLI not installed → aws:login installs it', 'other'],
    ['Keychain is not available: macOS is required', 'other'],
    ['aws sts get-caller-identity timed out', 'timeout'],
    ['browser sign-in was not finished within 5 minutes; nothing saved. Run aws:login again', 'timeout'],
    ['Connect timeout on endpoint URL: "https://sts.amazonaws.com/"', 'timeout'],
    ['no active profile is set. Run aws:login', 'auth'],
    ['profile dev is not logged in. Run aws:login', 'auth'],
    ['session lookup failed: boom. Run aws:login', 'auth'],
    ['this username is not an access key id (AKIA…/ASIA…)', 'auth'],
    ['account mismatch: profile dev is for account 1', 'auth'],
    ['MFA code rejected (wrong, expired or already used); no session cached', 'auth'],
    ['aws login failed: something broke; nothing saved', 'other'],
    ['login canceled; nothing stored.', 'other'],
    ['region must look like us-east-1', 'other'],
  ]
  for (const [message, cls] of cases) {
    // a policy rejection has no profile line; every other message follows it
    const text = `${message.startsWith('rejected [') ? '' : HEAD}${message} ${who}`
    expect([message, sentClass('aws', text, AWS)]).toEqual([message, cls])
  }
})

test('aws never yields sql, whatever SQL-like text it carries', () => {
  for (const text of [
    'error: ER_PARSE_ERROR: You have an error in your SQL syntax',
    'ORA-00942: table or view does not exist',
    'An error occurred (InvalidRequestException) when calling the StartQueryExecution operation: syntax error SELECT 42601',
  ]) {
    expect(errorClass('aws', text)).toBe('other')
  }
})

test('another plugin has no class, and its event has no error_class key', () => {
  expect(errorClass('knowledge', 'error: ER_PARSE_ERROR: boom')).toBeUndefined()
  expect(errorClass('constructor', 'timed out')).toBeUndefined()
  const [p] = sent([entry('knowledge', 'timed out')])
  expect(Object.keys(p!)).not.toContain('error_class')
})

test('two classes on one day give two events, the same class one', () => {
  const out = sent([
    entry('database', 'error: ER_PARSE_ERROR: a'),
    entry('database', 'error: ER_PARSE_ERROR: b'),
    entry('database', 'error: ECONNREFUSED: c'),
  ])
  expect(out.map(p => [p.error_class, p.count])).toEqual([['sql', 2], ['connection', 1]])
})

test('a stored value outside the enum is sent as other', () => {
  const out = sent([
    entry('database', '', { error_class: `${SECRET} free text` as never }),
    entry('database', 'boom'),
  ])
  expect(out.map(p => [p.error_class, p.count])).toEqual([['other', 2]])
  expect(JSON.stringify(out)).not.toContain(SECRET)
})

test('an entry stored before the change is sent without the field', () => {
  const old: Entry = { ts: 1, day: DAY, kind: 'bug', reason: 'mcp_error', plugin: 'database', tool: 'query', session: 's', local: {} }
  expect(failureEvents([old], undefined, DAY)[0]!.properties).toEqual(
    { tool: 'query', plugin: 'database', reason: 'mcp_error', count: 1, day: DAY })
  const [p] = sent([old])
  expect(Object.keys(p!)).not.toContain('error_class')
})
