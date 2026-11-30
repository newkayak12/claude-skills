// Connection settings. Two modes:
//   direct  — --host/--user/--database (or MYSQL_* env) given: one fixed connection.
//   profile — otherwise: named profiles (local, dev, stage, prod) saved by `cli.mjs login`.
// A value starting with op:// is read through the 1Password CLI (`op read`) — optional, only when used.
// Resolved values are never logged.
import { execFile } from 'node:child_process';
import { parseArgs } from 'node:util';

// option -> env var
const OPTIONS = {
  vendor: 'DB_VENDOR',
  host: 'MYSQL_HOST',
  port: 'MYSQL_PORT',
  user: 'MYSQL_USER',
  password: 'MYSQL_PASS',
  database: 'MYSQL_DB',
  'max-rows': 'MAX_ROWS',
  'max-execution-ms': 'MAX_EXECUTION_MS',
  profile: 'DBRO_PROFILE',
  pii: 'DBRO_PII',
};

// Vendor-neutral env names, read when the MYSQL_* one is not set.
const GENERIC_ENV = { host: 'DB_HOST', port: 'DB_PORT', user: 'DB_USER', password: 'DB_PASS', database: 'DB_NAME' };

export const VENDORS = ['mysql', 'mariadb', 'postgres', 'oracle'];
export const DEFAULT_PORT = { mysql: 3306, mariadb: 3306, postgres: 5432, oracle: 1521 };

// Personal-data columns dropped from every result (matched on the source column name, so an alias
// does not bring one back). --pii: "off", or comma-separated regexes that replace the default.
export const PII_DEFAULT = [
  '(^|_)(tel|phone|hp|mobile|cell_?no|fax)(_?\\d+|_?no)?$',
  '(^|_)e_?mail(_?addr)?$',
  '(^|_)(addr|address)(_?\\d+|_?dtl|_?detail)?$',
  '(^|_)(post|zip)(_?(no|cd|code))?$',
  '(^|_)(jumin|rrn|ssn|resident_?no|birth\\w*|passport\\w*)$',
  '(^|_)(order|orderer|ord|recv|receiver|recipient|sender|send|buyer|member|cust|customer|user|consignee)_?(nm|name)$',
  '(^|_)decrypt(ed)?(_|$)',
];
export function piiMatcher(spec) {
  if (spec === 'off') return null;
  const list = spec ? spec.split(',').map((s) => s.trim()).filter(Boolean) : PII_DEFAULT;
  const res = list.map((s) => new RegExp(s, 'i'));
  return (col) => res.some((r) => r.test(col));
}

export const USAGE = `database-readonly-mcp [--vendor V] [--profile local|dev|stage|prod]   (profile mode, default local)
database-readonly-mcp [--vendor V] --host H [--port P] --user U [--password P] --database D   (direct mode)
  vendors: ${VENDORS.join(', ')} (default mysql); each vendor has its own profiles
  common: [--max-rows 1000] [--max-execution-ms 30000] [--pii off|regex,regex]
Each option falls back to its env var: ${Object.entries(OPTIONS).map(([k, v]) => `--${k}=${v}`).join(', ')}
(and DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME). Oracle: --database is the service name.
A value starting with op:// is resolved with \`op read\` (1Password CLI, optional).
Profiles are saved with: node cli.mjs login <profile> [--vendor V]`;

export function opRead(ref) {
  return new Promise((resolve, reject) => {
    execFile('op', ['read', '--no-newline', ref], { timeout: 60_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(opReadMessage(ref, err, stderr)));
      else resolve(stdout);
    });
  });
}

// What failed and the next step. The ref (vault/item/field) is a path, not a secret; op's stderr is
// only matched, never echoed.
export function opReadMessage(ref, err, stderr = '') {
  const where = `1Password read of ${ref}`;
  if (err.code === 'ENOENT') return `${where} failed: 1Password CLI (op) is not installed — install it (brew install 1password-cli), or enter the password instead of an op:// reference`;
  if (err.killed) return `${where} timed out after 60s — op may be waiting for an unlock prompt; unlock 1Password and retry`;
  const s = String(stderr);
  if (/not currently signed in|sign ?in|session expired|authoriz|unlock|biometric/i.test(s)) {
    return `${where} failed: op is signed out — run \`op signin\` (or unlock the 1Password app with CLI integration on), then retry`;
  }
  if (/isn't an item|isn't a vault|not found|no such|could not find|doesn't have a field|invalid secret reference/i.test(s)) {
    return `${where} failed: item or field not found — check the vault/item/field in the reference`;
  }
  return `${where} failed (exit ${err.code ?? 'error'}) — run \`op read '${ref}'\` in a terminal to see why`;
}

export const resolveValue = async (v, read = opRead) => (typeof v === 'string' && v.startsWith('op://') ? read(v) : v);

export function toInt(name, raw, fallback) {
  if (raw === undefined || raw === '' || raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} must be a positive integer`);
  return n;
}

// Unresolved values: args win over env.
export function readSettings(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: Object.fromEntries(Object.keys(OPTIONS).map((k) => [k, { type: 'string' }])),
    strict: true,
  });
  const raw = {};
  for (const [opt, envName] of Object.entries(OPTIONS)) raw[opt] = values[opt] ?? env[envName] ?? env[GENERIC_ENV[opt]];
  if (raw.vendor && !VENDORS.includes(raw.vendor)) throw new Error(`--vendor must be one of ${VENDORS.join(', ')}`);
  return raw;
}

export const isDirect = (raw) => !!(raw.host || raw.user || raw.database);

export const limits = (raw) => ({
  maxRows: toInt('max-rows', raw['max-rows'], 1000),
  maxExecutionMs: toInt('max-execution-ms', raw['max-execution-ms'], 30000),
  ...(raw.pii ? { pii: raw.pii } : {}),
});

// Direct mode config.
export async function resolveConfig(argv = process.argv.slice(2), env = process.env, read = opRead) {
  const raw = readSettings(argv, env);
  const out = {};
  for (const k of ['vendor', 'host', 'port', 'user', 'password', 'database', 'max-rows', 'max-execution-ms', 'pii']) {
    try {
      out[k] = await resolveValue(raw[k], read);
    } catch (e) {
      throw new Error(`--${k}: ${e.message}`);
    }
  }
  const missing = ['host', 'user', 'database'].filter((k) => !out[k]);
  if (missing.length) throw new Error(`missing: ${missing.map((k) => `--${k} (${OPTIONS[k]})`).join(', ')}`);
  const vendor = out.vendor || 'mysql';
  return {
    vendor,
    host: out.host,
    port: toInt('port', out.port, DEFAULT_PORT[vendor]),
    user: out.user,
    password: out.password ?? '',
    database: out.database,
    ...limits(out),
  };
}

// Strip config values that must not leak into tool output or logs (driver errors can carry user@host).
export function redactor(cfg) {
  const secrets = [cfg.password, cfg.user, cfg.host].filter((s) => s && s.length >= 3);
  return (msg) => secrets.reduce((m, s) => m.split(s).join('***'), String(msg));
}
