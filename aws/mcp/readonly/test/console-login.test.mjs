import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVersion, resolveAws, consoleEnv } from '../awsexec.mjs';
import { login, ensureSession } from '../login.mjs';
import { createProfiles } from '../profiles.mjs';

const memKeychain = () => {
  const m = new Map();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), del: async (k) => void m.delete(k), has: async (k) => m.has(k) };
};
const text = (r) => r.content.map((c) => c.text).join('\n');

test('parseVersion reads aws --version', () => {
  assert.deepEqual(parseVersion('aws-cli/2.42.7 Python/3.15.2 Darwin/27.0.0'), [2, 42, 7]);
  assert.equal(parseVersion('nope'), null);
});

test('resolveAws picks the newest CLI that supports aws login, else the first on PATH', () => {
  const env = { PATH: '/usr/local/bin:/opt/homebrew/bin' };
  const exists = ['/usr/local/bin/aws', '/opt/homebrew/bin/aws'];
  const r = resolveAws({ env, versionOf: (b) => (b.startsWith('/opt') ? 'aws-cli/2.42.7' : 'aws-cli/2.22.3'), exists: (b) => exists.includes(b) });
  assert.equal(r.login, true);
  assert.equal(r.bin, '/opt/homebrew/bin/aws');
  const old = resolveAws({ env, versionOf: () => 'aws-cli/2.22.3', exists: (b) => exists.includes(b) });
  assert.equal(old.login, false);
  assert.equal(old.bin, '/usr/local/bin/aws');
});

test('consoleEnv keeps the CLI config and login cache in the server dir, with no keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awsro-'));
  const env = consoleEnv('prod', 'ap-northeast-2', { AWSRO_CONFIG_DIR: dir, PATH: '/bin', HOME: '/h' });
  assert.equal(env.AWS_PROFILE, 'prod');
  assert.equal(env.AWS_CONFIG_FILE, join(dir, 'console-config'));
  assert.equal(env.AWS_LOGIN_CACHE_DIRECTORY, join(dir, 'login-cache'));
  assert.equal(env.AWS_ACCESS_KEY_ID, undefined);
});

test('login runs aws login when the CLI supports it, records method console, queries use the profile env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'awsro-'));
  const keychain = memKeychain();
  const profiles = createProfiles({ dir, keychain });
  const calls = [];
  const exec = async (argv, env, opts) => {
    calls.push({ argv, env, opts });
    if (argv[0] === 'login') return { code: 0, stdout: '', stderr: '' };
    return { code: 0, stdout: JSON.stringify({ Account: '123456789012', Arn: 'arn:aws:sts::123456789012:assumed-role/x' }), stderr: '' };
  };
  const ctx = { profiles, keychain, exec, env: { AWSRO_CONFIG_DIR: dir, PATH: '/bin' }, resolveAws: () => ({ bin: '/opt/homebrew/bin/aws', login: true, found: [] }) };
  const r = await login.handler({ profile: 'prod', region: 'ap-northeast-2' }, ctx);
  assert.match(text(r), /sign-in: browser/);
  assert.deepEqual(calls[0].argv, ['login', '--profile', 'prod', '--region', 'ap-northeast-2']);
  assert.equal(calls[0].opts.bin, '/opt/homebrew/bin/aws');
  assert.equal(calls[0].env.AWS_ACCESS_KEY_ID, undefined);
  assert.equal(profiles.get('prod').method, 'console');
  assert.equal(await profiles.keySource('prod'), 'browser');
  const s = await ensureSession('prod', ctx);
  assert.equal(s.env.AWS_PROFILE, 'prod');
  assert.equal(s.bin, '/opt/homebrew/bin/aws');
});

test('the server ctx (exec: execAws) still uses aws login when the CLI supports it', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../login.mjs', import.meta.url), 'utf8');
  assert.match(src, /ctx\.exec && ctx\.exec !== execAws/);
});

test('keys in <configDir>/keys/<profile> go to Keychain and the file is deleted', async () => {
  const { mkdirSync, writeFileSync, existsSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'awsro-'));
  mkdirSync(join(dir, 'keys'));
  const f = join(dir, 'keys', 'p');
  writeFileSync(f, '[p]\naws_access_key_id = AKIAFAKEFAKEFAKE0000\naws_secret_access_key = fakeSecretFakeSecret0000\n');
  const keychain = memKeychain();
  const profiles = createProfiles({ dir, keychain });
  const exec = async () => ({ code: 0, stdout: JSON.stringify({ Account: '123456789012', Arn: 'arn:aws:iam::123456789012:user/x' }), stderr: '' });
  const ctx = { profiles, keychain, exec, env: { AWSRO_CONFIG_DIR: dir, PATH: '/bin' }, resolveAws: () => ({ bin: 'aws', login: false, found: [] }), dialog: async () => { throw new Error('dialog must not open'); } };
  const r = await login.handler({ profile: 'p', region: 'ap-northeast-2' }, ctx);
  assert.doesNotMatch(text(r), /dialog must not open/);
  assert.equal(existsSync(f), false);
  assert.match(await keychain.get('p'), /./);
});

test('a timed-out browser sign-in saves nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'awsro-'));
  const keychain = memKeychain();
  const profiles = createProfiles({ dir, keychain });
  const ctx = { profiles, keychain, exec: async () => ({ timedOut: true }), env: { AWSRO_CONFIG_DIR: dir, PATH: '/bin' }, resolveAws: () => ({ bin: 'aws', login: true, found: [] }) };
  const r = await login.handler({ profile: 'prod', region: 'ap-northeast-2' }, ctx);
  assert.match(text(r), /not finished within 5 minutes; nothing saved/);
  assert.equal(profiles.get('prod') ?? undefined, undefined);
});

const browserWhoami = async (stderr) => {
  const dir = mkdtempSync(join(tmpdir(), 'awsro-'));
  const keychain = memKeychain();
  const profiles = createProfiles({ dir, keychain });
  const exec = async (argv) => (argv[0] === 'login' ? { code: 0, stdout: '', stderr: '' } : { code: 255, stdout: '', stderr });
  const ctx = { profiles, keychain, exec, env: { AWSRO_CONFIG_DIR: dir, PATH: '/bin' }, resolveAws: () => ({ bin: 'aws', login: true, found: [] }) };
  const r = await login.handler({ profile: 'prod', region: 'ap-northeast-2' }, ctx);
  assert.equal(r.isError, true);
  return text(r).split('\n')[1];
};

test('browser sign-in that cannot be verified, with no AWS error code, says so and does not claim a rejection', async () => {
  assert.equal(await browserWhoami('Could not connect to the endpoint URL'), 'could not verify the sign-in with AWS (aws sts get-caller-identity exit 255); check the network and region, then run aws:login again');
});

test('browser sign-in rejected with an AWS error code says to run aws:login again, without the access key advice', async () => {
  assert.equal(await browserWhoami('An error occurred (Throttling) when calling the GetCallerIdentity operation: no'), 'AWS rejected the browser sign-in (Throttling); run aws:login again');
});

test('browser sign-in rejected with AccessDenied also names the IAM step', async () => {
  assert.equal(
    await browserWhoami('An error occurred (AccessDenied) when calling the GetCallerIdentity operation: no'),
    'AWS rejected the browser sign-in (AccessDenied); ask for IAM permission to use the sign-in API (aws login) on this user or role, then run aws:login again',
  );
});

test('on an old CLI, a console username from 1Password is refused before calling AWS', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'awsro-'));
  const keychain = memKeychain();
  const profiles = createProfiles({ dir, keychain });
  let called = 0;
  const ctx = {
    profiles, keychain, env: { AWSRO_CONFIG_DIR: dir, PATH: '/bin' },
    exec: async () => (called++, { code: 0, stdout: '{}', stderr: '' }),
    op: { readItem: async () => ({ AccessKeyId: 'me@example.com', SecretAccessKey: 'webpassword' }), otp: async () => '000000' },
  };
  const r = await login.handler({ profile: 'prod', region: 'ap-northeast-2', vault: 'V', item: 'I' }, ctx);
  assert.match(text(r), /not an access key id/);
  assert.equal(called, 0);
});
