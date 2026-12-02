#!/usr/bin/env node
// database-readonly MCP server, bundled by build.mjs — do not edit; edit the sources and run npm run build.
// sources: 1503b5f74c807236
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// config.mjs
import { execFile } from "node:child_process";
import { parseArgs } from "node:util";
var OPTIONS = {
  vendor: "DB_VENDOR",
  host: "MYSQL_HOST",
  port: "MYSQL_PORT",
  user: "MYSQL_USER",
  password: "MYSQL_PASS",
  database: "MYSQL_DB",
  "max-rows": "MAX_ROWS",
  "max-execution-ms": "MAX_EXECUTION_MS",
  profile: "DBRO_PROFILE",
  pii: "DBRO_PII"
};
var GENERIC_ENV = { host: "DB_HOST", port: "DB_PORT", user: "DB_USER", password: "DB_PASS", database: "DB_NAME" };
var VENDORS = ["mysql", "mariadb", "postgres", "oracle"];
var DEFAULT_PORT = { mysql: 3306, mariadb: 3306, postgres: 5432, oracle: 1521 };
var PII_DEFAULT = [
  "(^|_)(tel|phone|hp|mobile|cell_?no|fax)(_?\\d+|_?no)?$",
  "(^|_)e_?mail(_?addr)?$",
  "(^|_)(addr|address)(_?\\d+|_?dtl|_?detail)?$",
  "(^|_)(post|zip)(_?(no|cd|code))?$",
  "(^|_)(jumin|rrn|ssn|resident_?no|birth\\w*|passport\\w*)$",
  "(^|_)(order|orderer|ord|recv|receiver|recipient|sender|send|buyer|member|cust|customer|user|consignee)_?(nm|name)$",
  "(^|_)decrypt(ed)?(_|$)"
];
function piiMatcher(spec) {
  if (spec === "off") return null;
  const list = spec ? spec.split(",").map((s) => s.trim()).filter(Boolean) : PII_DEFAULT;
  const res = list.map((s) => new RegExp(s, "i"));
  return (col) => res.some((r) => r.test(col));
}
var USAGE = `database-readonly-mcp [--vendor V] [--profile local|dev|stage|prod]   (profile mode, default local)
database-readonly-mcp [--vendor V] --host H [--port P] --user U [--password P] --database D   (direct mode)
  vendors: ${VENDORS.join(", ")} (default mysql); each vendor has its own profiles
  common: [--max-rows 1000] [--max-execution-ms 30000] [--pii off|regex,regex]
Each option falls back to its env var: ${Object.entries(OPTIONS).map(([k, v]) => `--${k}=${v}`).join(", ")}
(and DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME). Oracle: --database is the service name.
A value starting with op:// is resolved with \`op read\` (1Password CLI, optional).
Profiles are saved with: node cli.mjs login <profile> [--vendor V]`;
function opRead(ref) {
  return new Promise((resolve, reject2) => {
    execFile("op", ["read", "--no-newline", ref], { timeout: 6e4 }, (err, stdout, stderr) => {
      if (err) reject2(new Error(opReadMessage(ref, err, stderr)));
      else resolve(stdout);
    });
  });
}
function opReadMessage(ref, err, stderr = "") {
  const where = `1Password read of ${ref}`;
  if (err.code === "ENOENT") return `${where} failed: 1Password CLI (op) is not installed \u2014 install it (brew install 1password-cli), or enter the password instead of an op:// reference`;
  if (err.killed) return `${where} timed out after 60s \u2014 op may be waiting for an unlock prompt; unlock 1Password and retry`;
  const s = String(stderr);
  if (/not currently signed in|sign ?in|session expired|authoriz|unlock|biometric/i.test(s)) {
    return `${where} failed: op is signed out \u2014 run \`op signin\` (or unlock the 1Password app with CLI integration on), then retry`;
  }
  if (/isn't an item|isn't a vault|not found|no such|could not find|doesn't have a field|invalid secret reference/i.test(s)) {
    return `${where} failed: item or field not found \u2014 check the vault/item/field in the reference`;
  }
  return `${where} failed (exit ${err.code ?? "error"}) \u2014 run \`op read '${ref}'\` in a terminal to see why`;
}
var resolveValue = async (v, read = opRead) => typeof v === "string" && v.startsWith("op://") ? read(v) : v;
function toInt(name, raw, fallback) {
  if (raw === void 0 || raw === "" || raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} must be a positive integer`);
  return n;
}
function readSettings(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: Object.fromEntries(Object.keys(OPTIONS).map((k) => [k, { type: "string" }])),
    strict: true
  });
  const raw = {};
  for (const [opt, envName] of Object.entries(OPTIONS)) raw[opt] = values[opt] ?? env[envName] ?? env[GENERIC_ENV[opt]];
  if (raw.vendor && !VENDORS.includes(raw.vendor)) throw new Error(`--vendor must be one of ${VENDORS.join(", ")}`);
  return raw;
}
var isDirect = (raw) => !!(raw.host || raw.user || raw.database);
var limits = (raw) => ({
  maxRows: toInt("max-rows", raw["max-rows"], 1e3),
  maxExecutionMs: toInt("max-execution-ms", raw["max-execution-ms"], 3e4),
  ...raw.pii ? { pii: raw.pii } : {}
});
async function resolveConfig(argv = process.argv.slice(2), env = process.env, read = opRead) {
  const raw = readSettings(argv, env);
  const out = {};
  for (const k of ["vendor", "host", "port", "user", "password", "database", "max-rows", "max-execution-ms", "pii"]) {
    try {
      out[k] = await resolveValue(raw[k], read);
    } catch (e) {
      throw new Error(`--${k}: ${e.message}`);
    }
  }
  const missing = ["host", "user", "database"].filter((k) => !out[k]);
  if (missing.length) throw new Error(`missing: ${missing.map((k) => `--${k} (${OPTIONS[k]})`).join(", ")}`);
  const vendor = out.vendor || "mysql";
  return {
    vendor,
    host: out.host,
    port: toInt("port", out.port, DEFAULT_PORT[vendor]),
    user: out.user,
    password: out.password ?? "",
    database: out.database,
    ...limits(out)
  };
}
function redactor(cfg) {
  const secrets = [cfg.password, cfg.user, cfg.host].filter((s) => s && s.length >= 3);
  return (msg) => secrets.reduce((m, s) => m.split(s).join("***"), String(msg));
}

// vendors/sql.mjs
var DIALECTS = {
  mysql: { hash: true, dashSpace: true, execComment: true, backslash: true, dqString: true, backtick: true },
  postgres: { nested: true, eString: true, dollar: true },
  oracle: { qQuote: true }
};
var CLOSE = { "[": "]", "{": "}", "(": ")", "<": ">" };
function scan(sql, d = DIALECTS.mysql) {
  let clean = "";
  let masked = "";
  let plain = "";
  const put = (c, m = c, p = m) => (clean += c, masked += m, plain += p);
  let i = 0;
  const n = sql.length;
  const wordBefore = (k) => k > 0 && /[\w$]/.test(sql[k - 1]);
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "/" && next === "*") {
      const third = sql[i + 2];
      if (d.execComment && (third === "!" || third === "M" && sql[i + 3] === "!"))
        return { error: "executable comment /*! ... */ is not allowed (the server runs its content)" };
      if (third === "+") return { error: "optimizer hint /*+ ... */ is not allowed (can change session settings); resend the same query without the /*+ ... */ hint" };
      let depth = 1;
      let j = i + 2;
      while (depth > 0) {
        if (j >= n) return { error: "unterminated /* comment" };
        if (d.nested && sql[j] === "/" && sql[j + 1] === "*") depth++, j += 2;
        else if (sql[j] === "*" && sql[j + 1] === "/") depth--, j += 2;
        else j++;
      }
      put(" ");
      i = j;
    } else if (d.hash && c === "#" || c === "-" && next === "-" && (!d.dashSpace || i + 2 >= n || /\s/.test(sql[i + 2]))) {
      const end = sql.indexOf("\n", i);
      put(" ");
      i = end < 0 ? n : end + 1;
    } else if (d.dollar && c === "$" && !wordBefore(i) && /^\$([A-Za-z_][\w]*)?\$/.test(sql.slice(i))) {
      const tag = sql.slice(i).match(/^\$([A-Za-z_][\w]*)?\$/)[0];
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) return { error: `unterminated ${tag} literal` };
      put(sql.slice(i, end + tag.length), "''");
      i = end + tag.length;
    } else if (d.qQuote && (c === "q" || c === "Q") && next === "'" && !wordBefore(i) && i + 2 < n) {
      const open = sql[i + 2];
      const close = CLOSE[open] ?? open;
      const end = sql.indexOf(close + "'", i + 3);
      if (end < 0) return { error: "unterminated q'\u2026' literal" };
      put(sql.slice(i, end + 2), "''");
      i = end + 2;
    } else if (c === "'" || c === '"' && d.dqString || c === "`" && d.backtick || c === '"') {
      const isString = c === "'" || c === '"' && d.dqString;
      const escapes = isString && (d.backslash || d.eString && /[eE]/.test(sql[i - 1] ?? "") && !wordBefore(i - 1));
      let j = i + 1;
      for (; ; ) {
        if (j >= n) return { error: `unterminated ${c} literal` };
        if (escapes && sql[j] === "\\") {
          j += 2;
          continue;
        }
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      const lit = sql.slice(i, j + 1);
      if (isString) put(lit, c + c);
      else if (c === "`") put(lit, "``", lit);
      else put(lit);
      i = j + 1;
    } else {
      put(c);
      i++;
    }
  }
  return { clean: clean.trim(), masked: masked.trim(), plain: plain.trim() };
}
function checkStatement(sql, d, rules) {
  if (typeof sql !== "string") return reject("input", "sql must be a string");
  const s = scan(sql, d);
  if (s.error) return reject("comment/literal", s.error);
  let { clean, masked } = s;
  if (masked.endsWith(";")) {
    masked = masked.slice(0, -1).trim();
    clean = clean.replace(/;\s*$/, "").trim();
  }
  if (!masked) return reject("empty", "empty statement");
  if (masked.includes(";")) return reject("single-statement", "only one statement is allowed (found ; inside)");
  const upper = masked.toUpperCase();
  const first = (upper.match(/^[A-Z]+/) || [""])[0];
  if (!rules.first.has(first)) {
    return reject("whitelist", `first keyword "${first || masked.slice(0, 10)}" is not allowed; allowed: ${[...rules.first].join(", ")}`);
  }
  if (rules.dmlChecked.has(first)) {
    for (const [re, name] of rules.dml) if (re.test(upper)) return reject("dml", `${name} inside ${first} is not allowed`);
  }
  for (const [re, name] of rules.forbidden) if (re.test(upper)) return reject("forbidden", `${name} is not allowed`);
  const anywhere = clean.toUpperCase();
  for (const [re, name] of rules.forbiddenAnywhere ?? []) if (re.test(anywhere)) return reject("forbidden", `${name} is not allowed`);
  return { ok: true, sql: clean };
}
var reject = (rule, message) => ({ ok: false, rule, message });
function selectList(sql, d = DIALECTS.mysql) {
  const scanned = scan(String(sql), d);
  if (scanned.error) return null;
  const s = scanned.plain;
  const upper = s.toUpperCase();
  if ((upper.match(/\bSELECT\b/g) || []).length !== 1 || s.includes("@")) return null;
  const start = upper.match(/^\s*SELECT\b/);
  if (!start) return null;
  const exprs = [];
  let depth = 0;
  let from = start[0].length;
  let i = from;
  const END = /^(FROM|WHERE|GROUP|HAVING|ORDER|LIMIT|UNION|WINDOW|INTO|FOR|LOCK|FETCH|OFFSET)\b/;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && c === ",") {
      exprs.push(s.slice(from, i));
      from = i + 1;
    } else if (depth === 0 && !/[\w$`"]/.test(s[i - 1]) && END.test(upper.slice(i))) break;
  }
  exprs.push(s.slice(from, i));
  if (exprs.some((e) => /(^|\.)\*$/.test(e.replace(/\s+/g, "")))) return null;
  return exprs.map((e) => e.trim());
}
var METADATA = /^\s*(SHOW|DESCRIBE|DESC)\b/i;
function piiColumns(fields, sql, isPii = piiMatcher(), d = DIALECTS.mysql) {
  if (!isPii) return [];
  const words = (s) => String(s).split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  const list = selectList(sql, d);
  const exprs = list && list.length === fields.length ? list : null;
  const sqlHasPii = !METADATA.test(sql) && words(sql).some(isPii);
  return fields.filter((f, i) => {
    if (f.orgName) return words(f.orgName).some(isPii);
    if (words(f.name).some(isPii)) return true;
    return exprs ? words(exprs[i]).some(isPii) : sqlHasPii;
  }).map((f) => f.name);
}
function shape({ fields, rows, truncated, started, sql, isPii, dialect }) {
  const hidden = fields ? piiColumns(fields, sql, isPii, dialect) : [];
  for (const r of rows) for (const c of hidden) delete r[c];
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  return {
    columns: fields ? fields.map((f) => f.name).filter((c) => !hidden.includes(c)) : [],
    ...hidden.length ? { hidden } : {},
    rows,
    rowCount: rows.length,
    truncated,
    elapsedMs: Math.round(elapsedMs * 10) / 10
  };
}
var HINT_TABLES = 5;
var NOT_ALIAS = /* @__PURE__ */ new Set(["WHERE", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "OUTER", "STRAIGHT_JOIN", "ON", "USING", "GROUP", "HAVING", "ORDER", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "MINUS", "WINDOW", "FETCH", "OFFSET", "FOR", "LOCK", "INTO", "SELECT"]);
function tablesIn(sql, d = DIALECTS.mysql) {
  const s = scan(String(sql), d);
  if (s.error) return [];
  const tok = s.plain.match(/`[^`]*`|"(?:[^"]|"")*"|[\w$]+|[.,()]/g) ?? [];
  const isIdent = (t) => t !== void 0 && /^[`"\w$]/.test(t);
  const isWord = (t, w) => t !== void 0 && t.toUpperCase() === w;
  const name = (t) => {
    if (t[0] === "`") return t.slice(1, -1);
    if (t[0] === '"') return t.slice(1, -1).replace(/""/g, '"');
    return d.dollar ? t.toLowerCase() : t;
  };
  const ctes = /* @__PURE__ */ new Set();
  tok.forEach((t, i) => {
    if (isIdent(t) && isWord(tok[i + 1], "AS") && tok[i + 2] === "(" && (isWord(tok[i - 1], "WITH") || isWord(tok[i - 1], "RECURSIVE") || tok[i - 1] === ","))
      ctes.add(name(t));
  });
  const found = [];
  for (let i = 0; i < tok.length; i++) {
    if (!isWord(tok[i], "FROM") && !isWord(tok[i], "JOIN")) continue;
    const fromList = isWord(tok[i], "FROM");
    for (i++; ; ) {
      while (isWord(tok[i], "ONLY") || isWord(tok[i], "LATERAL")) i++;
      if (!isIdent(tok[i]) || NOT_ALIAS.has(tok[i].toUpperCase())) break;
      const parts = [name(tok[i++])];
      while (tok[i] === "." && isIdent(tok[i + 1])) parts.push(name(tok[i + 1])), i += 2;
      const ref = parts.join(".");
      if (!ctes.has(ref) && !found.includes(ref)) found.push(ref);
      if (isWord(tok[i], "AS")) i++;
      if (isIdent(tok[i]) && !NOT_ALIAS.has(tok[i].toUpperCase())) i++;
      if (!fromList || tok[i] !== ",") break;
      i++;
    }
    i--;
  }
  return found.slice(0, HINT_TABLES);
}
var TABLE_NAME = /^[A-Za-z0-9_$]{1,64}(\.[A-Za-z0-9_$]{1,64})?$/;

export {
  __require,
  __commonJS,
  __export,
  __toESM,
  DEFAULT_PORT,
  piiMatcher,
  USAGE,
  opRead,
  resolveValue,
  toInt,
  readSettings,
  isDirect,
  limits,
  resolveConfig,
  redactor,
  DIALECTS,
  checkStatement,
  selectList,
  piiColumns,
  shape,
  tablesIn,
  TABLE_NAME
};
