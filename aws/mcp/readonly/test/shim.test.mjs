// Each error class end to end through a real child process: a `#!/bin/sh` file named aws, first on PATH,
// that answers --version and otherwise prints the stderr and exit code in the files beside it. The
// stderr shapes are assumed from the CLI's coded form, not recorded from a real aws CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { execAws, resolveAws } from '../awsexec.mjs';
import { login } from '../login.mjs';
import { queryTool } from '../query.mjs';
import { createProfiles } from '../profiles.mjs';

const dir = mkdtempSync(join(tmpdir(), 'awsro-shim-'));
const shim = join(dir, 'aws');
writeFileSync(
  shim,
  `#!/bin/sh
d=$(dirname "$0")
if [ "$1" = "--version" ]; then echo 'aws-cli/2.15.0 Python/3.11.0 Linux/6.0'; exit 0; fi
if [ "$1" = "login" ] && [ -f "$d/login-ok" ]; then exit 0; fi
cat "$d/stderr" >&2
exit "$(cat "$d/code")"
`,
);
chmodSync(shim, 0o755);
process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
// Memoised: resolving over the shim dir alone keeps a newer real aws later on PATH from winning.
assert.equal(resolveAws({ env: { PATH: dir } }).bin, shim);

const FAKE = { key: 'AKIAFAKEFAKEFAKEFAKE', secret: 'fakeSecretAccessKeyFake0000000000000000' };
const CRED_HINT = 'AWS says these credentials are expired or not valid. Run aws:login, then retry.';
const PERM_HINT = 'The signed-in identity lacks permission for this call. Ask for the IAM permission; logging in again will not help.';
const EXPIRED_HINT = 'the session has expired; to sign in, run aws:login again';
const IAM_STEP = 'ask for IAM permission to use the sign-in API (aws login) on this user or role, then run aws:login again';
const HEADER = 'profile dev · account 123456789012 · region us-east-1';
const awsError = (code, op = 'GetCallerIdentity') => `An error occurred (${code}) when calling the ${op} operation: nope`;

const answer = (stderr, { code = 254, loginOk = false } = {}) => {
  writeFileSync(join(dir, 'stderr'), `${stderr}\n`);
  writeFileSync(join(dir, 'code'), `${code}\n`);
  if (loginOk) writeFileSync(join(dir, 'login-ok'), '');
  else rmSync(join(dir, 'login-ok'), { force: true });
};

const memKeychain = () => {
  const m = new Map();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), del: async (k) => void m.delete(k), has: async (k) => m.has(k) };
};
const context = (extra) => {
  const cfg = mkdtempSync(join(tmpdir(), 'awsro-shim-cfg-'));
  const keychain = memKeychain();
  return { profiles: createProfiles({ dir: cfg, keychain }), keychain, exec: execAws, env: { AWSRO_CONFIG_DIR: cfg, PATH: process.env.PATH }, audit: () => {}, ...extra };
};
const line = (r) => {
  assert.equal(r.isError, true);
  return r.content[0].text;
};

async function query(stderr) {
  answer(stderr);
  const ctx = context({ ensureSession: async () => ({ creds: { AccessKeyId: FAKE.key, SecretAccessKey: FAKE.secret }, region: 'us-east-1' }) });
  ctx.profiles.recordLogin('dev', { identity: { Account: '123456789012' }, region: 'us-east-1' });
  return line(await queryTool.handler({ service: 'ec2', operation: 'describe-instances' }, ctx));
}

// Access-key path (the shim's version has no `aws login`), keys from a stubbed 1Password.
async function keyLogin(stderr) {
  answer(stderr);
  const ctx = context({ op: { readItem: async () => ({ AccessKeyId: FAKE.key, SecretAccessKey: FAKE.secret }) } });
  return line(await login.handler({ profile: 'dev', region: 'us-east-1', vault: 'V', item: 'I' }, ctx)).split('\n')[1];
}

// Browser path. loginOk: `aws login` succeeds and the stderr is for the get-caller-identity after it.
async function browserLogin(stderr, { loginOk, code } = {}) {
  answer(stderr, { loginOk, code });
  const ctx = context({ resolveAws: () => ({ bin: shim, login: true, found: [] }) });
  const out = line(await login.handler({ profile: 'dev', region: 'us-east-1' }, ctx));
  assert.equal(ctx.profiles.get('dev'), null);
  return out.split('\n')[1];
}

test('credential: query appends the aws:login step; login says to check the key and run aws:login again', async () => {
  const e = awsError('InvalidClientTokenId');
  assert.equal(await query(e), `${HEADER}\n${e}\n${CRED_HINT}`);
  assert.equal(await keyLogin(e), 'AWS rejected the username and password (InvalidClientTokenId). Check that the access key is active and its secret is correct, then run aws:login again.');
});

test('permission: query says to ask for the IAM permission', async () => {
  const e = awsError('AccessDenied', 'DescribeInstances');
  assert.equal(await query(e), `${HEADER}\n${e}\n${PERM_HINT}`);
});

test('sign-in: a rejected browser sign-in says to run aws:login again, and for AccessDenied names the IAM step', async () => {
  assert.equal(await browserLogin(awsError('AccessDenied'), { loginOk: true }), `AWS rejected the browser sign-in (AccessDenied); ${IAM_STEP}`);
  assert.equal(await browserLogin(awsError('InvalidClientTokenId'), { loginOk: true }), 'AWS rejected the browser sign-in (InvalidClientTokenId); run aws:login again');
});

test('sign-in: a failed aws login says to run aws:login again, and for a coded AccessDenied names the IAM step', async () => {
  assert.equal(await browserLogin('Authorization was not completed', { code: 255 }), 'aws login failed: Authorization was not completed; nothing saved; run aws:login again');
  const e = awsError('AccessDenied', 'CreateOAuth2Token');
  assert.equal(await browserLogin(e), `aws login failed: ${e}; nothing saved; ${IAM_STEP}`);
});

test('sign-in: a sign-in that cannot be verified (no AWS code) says to run aws:login again', async () => {
  assert.match(await browserLogin('Could not connect to the endpoint URL', { loginOk: true }), /^could not verify the sign-in with AWS .*run aws:login again$/);
});

for (const code of ['ExpiredToken', 'ExpiredTokenException']) {
  test(`expired token (${code}): query, key login and browser login name aws:login, with no access key advice`, async () => {
    const e = awsError(code);
    const q = await query(e);
    assert.equal(q, `${HEADER}\n${e}\n${EXPIRED_HINT}`);
    const k = await keyLogin(e);
    assert.equal(k, `AWS rejected the username and password (${code}); ${EXPIRED_HINT}.`);
    const b = await browserLogin(e, { loginOk: true });
    assert.equal(b, `AWS rejected the browser sign-in (${code}); ${EXPIRED_HINT}`);
    for (const out of [q, k, b]) {
      assert.ok(!out.includes(CRED_HINT));
      assert.doesNotMatch(out, /access key/i);
    }
  });
}

test('an unlisted code, or no code, gets no hint, even when the text says expired', async () => {
  for (const stderr of [awsError('ValidationError'), awsError('ExpiredTokenX'), 'The security token has expired', 'ExpiredToken', 'AccessDenied']) {
    assert.equal(await query(stderr), `${HEADER}\n${stderr}`);
  }
});

test('a key value in the aws stderr appears in no message, from query or login', async () => {
  const leaky = (code) => `${awsError(code)} ${FAKE.key} ${FAKE.secret}`;
  const outs = [];
  for (const code of ['InvalidClientTokenId', 'AccessDenied', 'ExpiredToken', 'ValidationError']) outs.push(await query(leaky(code)), await keyLogin(leaky(code)), await browserLogin(leaky(code), { loginOk: true }));
  outs.push(await query(`no code ${FAKE.key} ${FAKE.secret}`));
  for (const out of outs) {
    assert.ok(!out.includes(FAKE.key), out);
    assert.ok(!out.includes(FAKE.secret), out);
  }
});

test('a missing aws binary keeps its message, from query and login', async () => {
  const bin = join(dir, 'missing', 'aws');
  const missing = 'aws CLI not installed → aws:login installs it';
  const ctx = context({ ensureSession: async () => ({ env: { PATH: process.env.PATH }, region: 'us-east-1', bin }), resolveAws: () => ({ bin, login: true, found: [] }) });
  assert.equal(line(await login.handler({ profile: 'dev', region: 'us-east-1' }, ctx)).split('\n')[1], missing);
  ctx.profiles.recordLogin('dev', { identity: { Account: '123456789012' }, region: 'us-east-1' });
  // query passes the session's bin through ctx.exec
  ctx.exec = (argv, env, opts) => execAws(argv, env, opts);
  assert.equal(line(await queryTool.handler({ service: 'ec2', operation: 'describe-instances' }, ctx)), `${HEADER}\n${missing}`);
});
