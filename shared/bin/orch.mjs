#!/usr/bin/env node
// orch.mjs — zero-dependency Node.js ESM port of orch (staged, not yet enabled by default).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const ORCH_VERSION = '0.2.0';
const SELF = fs.realpathSync(process.argv[1]);
const PLUGIN_ROOT = path.resolve(path.dirname(SELF), '..');
const TEMPLATES = path.join(PLUGIN_ROOT, 'templates');
const CODEX_BIN = process.env.ORCH_CODEX_BIN || 'codex';
const CODEX_HOME_DIR = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const PROJECT_DIR_NAME = '.orchestra';

const CONFIG_KEYS = [
  'WORKSPACE',
  'MODEL',
  'EFFORT',
  'CLAUDE_MODEL',
  'CLAUDE_EFFORT',
  'AGY_MODEL',
  'SANDBOX',
  'NETWORK',
  'WRITABLE_DIRS',
  'GIT_DIR_WRITABLE',
  'CHECK_CMD',
  'MAX_WORKERS',
  'TIMEOUT',
  'IDLE_TIMEOUT',
  'BASE',
  'BRANCH_PREFIX',
  'STATE_DIR',
  'WORKTREE_ROOT',
];

function die(msg) {
  process.stderr.write(`orch: ${msg}\n`);
  process.exit(2);
}

function warn(msg) {
  process.stderr.write(`orch: warning: ${msg}\n`);
}

function usage() {
  return `orch — run Codex CLI workers for a lead orchestrator (orchestra)

Usage: orch <command> [args]

Setup
  config                     Show effective settings, incl. the Codex model and
                             reasoning effort workers will use and their source
  config set <KEY> <VALUE>   Persist a project override in .orchestra/config.local
  config unset <KEY>         Remove an override from .orchestra/config.local
  init                       Create .orchestra/config and worker-rules.md (never overwrites)
  new <TASK>                 Create <state>/prompts/<TASK>.md from the worker template

Workers
  run <TASK> [opts]          Start a Codex worker (detached). WORKSPACE=in-place (default):
                             in the main checkout, which must be clean, and alone.
                             --worktree: own worktree + branch, for parallel tasks.
      --worktree | --in-place  Override WORKSPACE for this task
      --allow-dirty          In place: start even if the main checkout has changes
      --prompt FILE          Task prompt (default <state>/prompts/<TASK>.md)
      --branch NAME          Worktree branch (default <BRANCH_PREFIX><task, lowercased>)
      --base REF             Base for a new worktree branch (default BASE or current branch)
      --model M --effort E   One-off model / reasoning effort override
      --foreground           Run in the foreground (blocks until the worker exits)
      --force                Ignore MAX_WORKERS (only with the user's consent; prefer
                             ORCH_MAX_WORKERS=<n> so the approved number still applies)
      --new-session          Archive the previous session's logs and start a new session
  resume <TASK> (--prompt FILE | --continue) [--model M] [--effort E] [--foreground]
                             Send a follow-up to the worker's Codex session;
                             --continue = "you were interrupted, finish the task"
  wait [TASK...] [--interval S] [--idle-timeout DUR]
                             Block until any listed (default: all running) worker
                             stops running or has no output for IDLE_TIMEOUT (default 5m).
                             Prints its state. Run it in the background.
  status [TASK...] [--all]   Show worker states (default: running, interrupted, finished
                             in place within 24 h, or with an existing worktree)
  log <TASK> [-n N]          Recent agent messages and commands of the current run
  report <TASK>              Print the worker's final report
  stop <TASK>                Terminate a running worker
  worktrees                  List worker worktrees: disk usage, merged, uncommitted changes
  cleanup <TASK> [--delete-branch]
  cleanup --merged [--delete-branch]
                             Remove a worker worktree (or every merged one) if it is clean
                             and merged into its base; logs are kept

Other
  version | help

Settings precedence: run/resume flags > ORCH_<KEY> environment > .orchestra/config.local
> .orchestra/config > defaults. Empty MODEL / EFFORT = follow the Codex config
($CODEX_HOME/config.toml), i.e. orch passes no override and Codex decides.
CLAUDE_MODEL (default sonnet) / CLAUDE_EFFORT (default xhigh) are read by the
/orchestra:claude skill for its subagent workers; orch itself does not use them.
AGY_MODEL (default inherit) is read by the /orchestra-agy skill for Antigravity
subagent workers; orch itself does not use it.
`;
}

// ---------------------------------------------------------------- helpers

function unquote(s) {
  if (s.length >= 2) {
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
  }
  return s;
}

function isKey(k) {
  return CONFIG_KEYS.includes(k);
}

function truthy(v) {
  return ['1', 'true', 'yes', 'on'].includes(String(v || '').trim().toLowerCase());
}

function validTask(t) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t || '')) {
    die(`invalid task id '${t}' (letters, digits, . _ -; max 64)`);
  }
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function durationToSecs(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === '' || v === '0' || v === 'none') return 0;
  const m = /^([0-9]+)([smhd]?)$/.exec(v);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  const mult = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
  return n * mult;
}

function humanIdle(s) {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

function humanK(k) {
  const units = ['K', 'M', 'G', 'T'];
  let s = Number(k) || 0;
  let i = 0;
  while (s >= 1024 && i < units.length - 1) {
    s /= 1024;
    i += 1;
  }
  const str = s < 10 && i > 0 ? s.toFixed(1) : Math.round(s).toString();
  return `${str}${units[i]}`;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runSync(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}

function git(repoDir, args, opts = {}) {
  return runSync('git', ['-C', repoDir, ...args], opts);
}

function findExecutable(bin) {
  if (!bin) return '';
  if (bin.includes(path.sep)) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch {
      return '';
    }
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, bin);
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return '';
}

function procAlive(pidStr) {
  const s = String(pidStr || '').trim();
  if (!/^[0-9]+$/.test(s)) return false;
  const pid = Number.parseInt(s, 10);
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const res = runSync('ps', ['-p', String(pid), '-o', 'stat=,args=']);
  if (res.status !== 0) return true;
  const info = (res.stdout || '').trim();
  if (!info || /^z/i.test(info)) return false;
  return /orch|codex|timeout/.test(info);
}

function atomicWrite(filePath, content) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function dirSizeKiB(dir) {
  const res = runSync('du', ['-sk', dir]);
  if (res.status === 0 && res.stdout) {
    const k = Number.parseInt(res.stdout.trim().split(/\s+/)[0], 10);
    if (!Number.isNaN(k)) return k;
  }
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      try {
        if (e.isDirectory()) stack.push(full);
        else if (e.isFile()) total += fs.statSync(full).size;
      } catch {
        // ignore
      }
    }
  }
  return Math.ceil(total / 1024);
}

// ---------------------------------------------------------------- repository & config

const ctx = {
  REPO: '',
  GIT_COMMON: '',
  PROJECT_DIR: '',
  STATE: '',
  WTROOT: '',
  LOGS: '',
  cfg: {},
  src: {},
};

function expandPath(p) {
  let out = p;
  if (out === '~') out = os.homedir();
  else if (out.startsWith('~/')) out = path.join(os.homedir(), out.slice(2));
  if (!path.isAbsolute(out)) out = path.join(ctx.REPO, out);
  return out;
}

function resolveRepo() {
  const start = process.env.ORCH_REPO || process.cwd();
  const wt = git(start, ['worktree', 'list', '--porcelain']);
  const firstLine = (wt.stdout || '').split(/\r?\n/)[0] || '';
  if (wt.status !== 0 || !firstLine.startsWith('worktree ')) {
    die(`not inside a git repository: ${start}`);
  }
  ctx.REPO = firstLine.slice('worktree '.length);
  const gc = git(start, ['rev-parse', '--git-common-dir']);
  if (gc.status !== 0 || !gc.stdout.trim()) die('cannot resolve git dir');
  ctx.GIT_COMMON = path.resolve(start, gc.stdout.trim());
  if (!fs.existsSync(ctx.REPO) || !fs.statSync(ctx.REPO).isDirectory()) {
    die(`main worktree not found: ${ctx.REPO}`);
  }
  ctx.PROJECT_DIR = path.join(ctx.REPO, PROJECT_DIR_NAME);
}

function setCfg(key, val, source) {
  ctx.cfg[key] = val;
  ctx.src[key] = source;
}

function loadFile(file, label) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^\s*([A-Z_]+)\s*=(.*)$/.exec(line);
    if (!m) die(`${label}:${i + 1}: expected KEY=VALUE`);
    const key = m[1];
    const val = unquote(m[2].trim());
    if (!isKey(key)) die(`${label}:${i + 1}: unknown key '${key}' (known: ${CONFIG_KEYS.join(' ')})`);
    setCfg(key, val, label);
  }
}

function loadConfig() {
  resolveRepo();
  const name = path.basename(ctx.REPO);
  const parent = path.dirname(ctx.REPO);
  setCfg('WORKSPACE', 'in-place', 'default');
  setCfg('MODEL', '', 'default');
  setCfg('EFFORT', '', 'default');
  setCfg('CLAUDE_MODEL', 'sonnet', 'default');
  setCfg('CLAUDE_EFFORT', 'xhigh', 'default');
  setCfg('AGY_MODEL', 'inherit', 'default');
  setCfg('SANDBOX', 'workspace-write', 'default');
  setCfg('NETWORK', 'false', 'default');
  setCfg('WRITABLE_DIRS', '', 'default');
  setCfg('GIT_DIR_WRITABLE', 'false', 'default');
  setCfg('CHECK_CMD', '', 'default');
  setCfg('MAX_WORKERS', '3', 'default');
  setCfg('TIMEOUT', '3h', 'default');
  setCfg('IDLE_TIMEOUT', '5m', 'default');
  setCfg('BASE', '', 'default');
  setCfg('BRANCH_PREFIX', 'wt/', 'default');
  setCfg('STATE_DIR', path.join(parent, `${name}-orch`), 'default');
  setCfg('WORKTREE_ROOT', path.join(parent, `${name}-wt`), 'default');

  loadFile(path.join(ctx.PROJECT_DIR, 'config'), `${PROJECT_DIR_NAME}/config`);
  loadFile(path.join(ctx.PROJECT_DIR, 'config.local'), `${PROJECT_DIR_NAME}/config.local`);

  for (const k of CONFIG_KEYS) {
    const envName = `ORCH_${k}`;
    if (Object.prototype.hasOwnProperty.call(process.env, envName)) {
      setCfg(k, process.env[envName], `env ${envName}`);
    }
  }

  if (!['read-only', 'workspace-write', 'danger-full-access'].includes(ctx.cfg.SANDBOX)) {
    die(`SANDBOX must be read-only, workspace-write or danger-full-access (got '${ctx.cfg.SANDBOX}')`);
  }
  if (!['in-place', 'worktree'].includes(ctx.cfg.WORKSPACE)) {
    die(`WORKSPACE must be in-place or worktree (got '${ctx.cfg.WORKSPACE}')`);
  }
  if (!/^[1-9][0-9]*$/.test(ctx.cfg.MAX_WORKERS)) {
    die('MAX_WORKERS must be a positive integer');
  }
  if (durationToSecs(ctx.cfg.IDLE_TIMEOUT) === null) {
    die(`IDLE_TIMEOUT must be 0/none or a duration like 300s, 5m, 1h (got '${ctx.cfg.IDLE_TIMEOUT}')`);
  }

  ctx.STATE = expandPath(ctx.cfg.STATE_DIR);
  ctx.WTROOT = expandPath(ctx.cfg.WORKTREE_ROOT);
  ctx.LOGS = path.join(ctx.STATE, 'logs');
}

function stripTomlInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && !inDouble && ch === '#') {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function codexCfgGet(want) {
  const f = path.join(CODEX_HOME_DIR, 'config.toml');
  if (!fs.existsSync(f)) return '';
  let section = '';
  let prof = '';
  let top = '';
  const sv = {};
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const secMatch = /^\[+([^\]]+)\]+$/.exec(line);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const val = unquote(stripTomlInlineComment(kv[2]));
    if (section === '' && key === 'profile') prof = val;
    if (key === want) {
      if (section === '') top = val;
      else sv[section] = val;
    }
  }
  if (prof && Object.prototype.hasOwnProperty.call(sv, `profiles.${prof}`)) {
    return sv[`profiles.${prof}`];
  }
  return top;
}

function codexCfgLabel() {
  const p = path.join(CODEX_HOME_DIR, 'config.toml');
  const home = os.homedir();
  if (p.startsWith(`${home}/`)) return `~/${p.slice(home.length + 1)}`;
  return p;
}

function describeSetting(key, ckey, oneoff = '') {
  if (oneoff) {
    return { value: oneoff, source: 'command-line flag', flag: oneoff };
  }
  if (ctx.cfg[key]) {
    return { value: ctx.cfg[key], source: ctx.src[key], flag: ctx.cfg[key] };
  }
  const v = codexCfgGet(ckey);
  if (v) {
    return { value: v, source: `follows Codex config ${codexCfgLabel()}`, flag: '' };
  }
  return { value: '(Codex built-in default)', source: `not set in ${codexCfgLabel()}`, flag: '' };
}

function writableRoots() {
  const out = [];
  const raw = (ctx.cfg.WRITABLE_DIRS || '').trim();
  if (raw) {
    for (const part of raw.split(/\s+/)) {
      if (part) out.push(expandPath(part));
    }
  }
  if (truthy(ctx.cfg.GIT_DIR_WRITABLE)) out.push(ctx.GIT_COMMON);
  return out;
}

function baseRef() {
  if (ctx.cfg.BASE) return ctx.cfg.BASE;
  const r = git(ctx.REPO, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : 'HEAD';
}

// ---------------------------------------------------------------- worker state

function taskLog(task) {
  return path.join(ctx.LOGS, task);
}

function readTrim(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function metaGet(task, key) {
  const f = path.join(taskLog(task), 'meta');
  if (!fs.existsSync(f)) return '';
  let val = '';
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (line.startsWith(`${key}=`)) val = line.slice(key.length + 1);
  }
  return val;
}

function taskMode(task) {
  return metaGet(task, 'mode') || 'worktree';
}

function taskWs(task) {
  return metaGet(task, 'worktree') || path.join(ctx.WTROOT, task);
}

function taskBase(task) {
  const b = metaGet(task, 'base');
  if (b) {
    const r = git(ctx.REPO, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`]);
    if (r.status === 0) return b;
  }
  return baseRef();
}

function workerWorktrees() {
  const res = git(ctx.REPO, ['worktree', 'list', '--porcelain']);
  if (res.status !== 0) return [];
  const prefix = `${ctx.WTROOT}/`;
  return (res.stdout || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length))
    .filter((p) => p.startsWith(prefix));
}

function currentOut(task) {
  const d = taskLog(task);
  const c = readTrim(path.join(d, 'current'));
  if (c && fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
  return d;
}

function sessionId(task) {
  const d = taskLog(task);
  let sid = readTrim(path.join(d, 'session_id'));
  if (!sid) {
    const ev = path.join(d, 'events.jsonl');
    if (fs.existsSync(ev)) {
      const lines = fs.readFileSync(ev, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj && obj.thread_id) {
            sid = String(obj.thread_id);
            fs.writeFileSync(path.join(d, 'session_id'), `${sid}\n`, 'utf8');
            break;
          }
        } catch {
          // ignore non-json
        }
      }
    }
  }
  return sid;
}

function taskRunning(task) {
  const d = taskLog(task);
  return procAlive(readTrim(path.join(d, 'pid'))) || procAlive(readTrim(path.join(d, 'child.pid')));
}

function taskIdleSecs(task) {
  const d = taskLog(task);
  const out = currentOut(task);
  const files = [
    path.join(out, 'events.jsonl'),
    path.join(out, 'stderr.log'),
    path.join(d, 'runner.log'),
    path.join(d, 'pid'),
    path.join(d, 'child.pid'),
  ];
  let maxMtime = 0;
  for (const f of files) {
    try {
      const m = fs.statSync(f).mtimeMs;
      if (m > maxMtime) maxMtime = m;
    } catch {
      // ignore missing
    }
  }
  if (maxMtime <= 0) return 0;
  const diff = Math.floor((Date.now() - maxMtime) / 1000);
  return diff > 0 ? diff : 0;
}

function taskState(task) {
  const d = taskLog(task);
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return 'unknown';
  const exitPath = path.join(d, 'exit_code');
  if (!fs.existsSync(exitPath) && taskRunning(task)) return 'running';
  if (fs.existsSync(exitPath)) {
    const code = readTrim(exitPath);
    if (fs.existsSync(path.join(d, 'stopped'))) return 'stopped';
    if (code === '0') return 'done';
    if (code === '124') return 'timeout';
    return 'failed';
  }
  if (fs.existsSync(path.join(d, 'pid')) || fs.existsSync(path.join(d, 'events.jsonl'))) {
    return 'interrupted';
  }
  return 'new';
}

function runningTasks() {
  if (!fs.existsSync(ctx.LOGS)) return [];
  const entries = fs.readdirSync(ctx.LOGS, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const d = path.join(ctx.LOGS, e.name);
    if (fs.existsSync(path.join(d, 'exit_code'))) continue;
    if (taskRunning(e.name)) out.push(e.name);
  }
  return out.sort();
}

function reportStatus(task) {
  const f = path.join(taskLog(task), 'report.md');
  if (!fs.existsSync(f) || fs.statSync(f).size === 0) return '-';
  const text = fs.readFileSync(f, 'utf8');
  const m = /Status:?\**:?\s*\**\s*(COMPLETED|BLOCKED|FAILED)/.exec(text);
  return m ? m[1] : '-';
}

function findRolloutFile(dir, sid) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const found = findRolloutFile(full, sid);
      if (found) return found;
    } else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith(`${sid}.jsonl`)) {
      return full;
    }
  }
  return '';
}

function actualModel(task) {
  const d = taskLog(task);
  const cached = readTrim(path.join(d, 'actual_model'));
  if (cached) return cached;
  const sid = sessionId(task);
  const sessRoot = path.join(CODEX_HOME_DIR, 'sessions');
  if (!sid || !fs.existsSync(sessRoot)) return '?';
  const f = findRolloutFile(sessRoot, sid);
  if (!f) return '?';
  let model = '';
  let effort = '';
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && obj.type === 'turn_context') {
        const p = obj.payload || obj;
        if (p.model) model = String(p.model);
        if (p.effort) effort = String(p.effort);
        else if (p.reasoning_effort) effort = String(p.reasoning_effort);
      }
    } catch {
      // ignore
    }
  }
  if (!model) return '?';
  const res = `${model}/${effort || '?'}`;
  fs.writeFileSync(path.join(d, 'actual_model'), `${res}\n`, 'utf8');
  return res;
}

// ---------------------------------------------------------------- setup commands

function gitignoreHint() {
  const r = git(ctx.REPO, ['check-ignore', '-q', `${PROJECT_DIR_NAME}/config.local`]);
  if (r.status !== 0) {
    console.log(
      `hint: ${PROJECT_DIR_NAME}/config.local is not git-ignored; add it to .gitignore if it holds personal settings`,
    );
  }
}

function configSet(args) {
  if (args.length !== 2) die('usage: orch config set <KEY> <VALUE>');
  const key = args[0].toUpperCase();
  const val = args[1];
  if (!isKey(key)) die(`unknown key '${args[0]}' (known: ${CONFIG_KEYS.join(' ')})`);
  if (val.includes('\n')) die('value must be a single line');
  resolveRepo();
  fs.mkdirSync(ctx.PROJECT_DIR, { recursive: true });
  const f = path.join(ctx.PROJECT_DIR, 'config.local');
  const existing = fs.existsSync(f)
    ? fs.readFileSync(f, 'utf8').split(/\r?\n/)
    : ['# Personal orchestra overrides (KEY=VALUE). Usually not committed.'];
  const re = new RegExp(`^\\s*${key}\\s*=`);
  const kept = existing.filter((l, idx) => !(idx === existing.length - 1 && l === '') && !re.test(l));
  kept.push(`${key}=${val}`);
  fs.writeFileSync(f, `${kept.join('\n')}\n`, 'utf8');
  console.log(`set ${key}=${val} in ${PROJECT_DIR_NAME}/config.local`);
  gitignoreHint();
}

function configUnset(args) {
  if (args.length !== 1) die('usage: orch config unset <KEY>');
  const key = args[0].toUpperCase();
  if (!isKey(key)) die(`unknown key '${args[0]}'`);
  resolveRepo();
  const f = path.join(ctx.PROJECT_DIR, 'config.local');
  if (!fs.existsSync(f)) {
    console.log(`nothing to unset (${PROJECT_DIR_NAME}/config.local does not exist)`);
    return;
  }
  const re = new RegExp(`^\\s*${key}\\s*=`);
  const kept = fs
    .readFileSync(f, 'utf8')
    .split(/\r?\n/)
    .filter((l, idx, arr) => !(idx === arr.length - 1 && l === '') && !re.test(l));
  fs.writeFileSync(f, kept.length ? `${kept.join('\n')}\n` : '', 'utf8');
  console.log(`removed ${key} from ${PROJECT_DIR_NAME}/config.local`);
}

function pad(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function cmdConfig(args) {
  const sub = args[0] || '';
  if (sub === 'set') return configSet(args.slice(1));
  if (sub === 'unset') return configUnset(args.slice(1));
  if (sub === 'get') {
    loadConfig();
    const k = args[1] || '';
    if (!isKey(k)) die('usage: orch config get <KEY>');
    console.log(ctx.cfg[k]);
    return;
  }
  if (sub !== '' && sub !== 'show') die('usage: orch config [show|get KEY|set KEY VALUE|unset KEY]');

  loadConfig();
  const cpath = findExecutable(CODEX_BIN);
  let cver = 'NOT FOUND';
  if (cpath) {
    const vr = runSync(CODEX_BIN, ['--version']);
    cver = (vr.stdout || '').split(/\r?\n/)[0].trim() || 'unknown';
  }
  console.log(`orchestra ${ORCH_VERSION}`);
  console.log(`${pad('repository:', 16)} ${ctx.REPO}`);
  console.log(`${pad('codex:', 16)} ${cver}${cpath ? ` (${cpath})` : ''}`);
  const dm = describeSetting('MODEL', 'model');
  console.log(`${pad('model:', 16)} ${pad(dm.value, 24)} [${dm.source}]`);
  const de = describeSetting('EFFORT', 'model_reasoning_effort');
  console.log(`${pad('reasoning:', 16)} ${pad(de.value, 24)} [${de.source}]`);
  console.log(`${pad('subagent model:', 16)} ${pad(ctx.cfg.CLAUDE_MODEL, 24)} [${ctx.src.CLAUDE_MODEL} — /orchestra:claude workers]`);
  console.log(`${pad('subagent effort:', 16)} ${pad(ctx.cfg.CLAUDE_EFFORT, 24)} [${ctx.src.CLAUDE_EFFORT} — /orchestra:claude workers]`);
  console.log(`${pad('agy model:', 16)} ${pad(ctx.cfg.AGY_MODEL, 24)} [${ctx.src.AGY_MODEL} — /orchestra-agy workers]`);
  const net = truthy(ctx.cfg.NETWORK) ? 'network on' : 'network off';
  console.log(`${pad('sandbox:', 16)} ${ctx.cfg.SANDBOX}, ${net}`);
  const roots = writableRoots().join(' ');
  console.log(`${pad('extra writable:', 16)} ${roots ? `${roots} ` : '(none)'}`);
  console.log(`${pad('check command:', 16)} ${ctx.cfg.CHECK_CMD || '(none)'}`);
  console.log(`${pad('max workers:', 16)} ${ctx.cfg.MAX_WORKERS}   timeout: ${ctx.cfg.TIMEOUT}   idle: ${ctx.cfg.IDLE_TIMEOUT}`);
  if (ctx.cfg.WORKSPACE === 'in-place') {
    console.log(`${pad('workspace:', 16)} in-place: a single worker edits ${ctx.REPO} directly; parallel tasks use --worktree`);
  } else {
    console.log(`${pad('workspace:', 16)} worktree: every worker gets its own worktree and branch`);
  }
  const base = ctx.cfg.BASE ? baseRef() : `${baseRef()} (current branch)`;
  console.log(`${pad('base branch:', 16)} ${base}`);
  console.log(`${pad('worktrees:', 16)} ${ctx.WTROOT}/<task>   branches: ${ctx.cfg.BRANCH_PREFIX}<task>`);
  console.log(`${pad('state/logs:', 16)} ${ctx.STATE}`);
  const wts = workerWorktrees();
  if (wts.length > 0) {
    let totalK = 0;
    for (const w of wts) totalK += dirSizeKiB(w);
    console.log(`${pad('disk:', 16)} ${wts.length} worker worktree(s) use ${humanK(totalK)} — 'orch worktrees' shows which can be removed`);
  }
  for (const f of ['config', 'config.local', 'worker-rules.md']) {
    if (fs.existsSync(path.join(ctx.PROJECT_DIR, f))) {
      console.log(`${pad('project file:', 16)} ${PROJECT_DIR_NAME}/${f}`);
    }
  }
  if (!fs.existsSync(path.join(ctx.PROJECT_DIR, 'config')) && !fs.existsSync(path.join(ctx.PROJECT_DIR, 'config.local'))) {
    console.log(`${pad('project file:', 16)} (none; defaults in use — 'orch init' creates one)`);
  }
  const running = runningTasks().join(' ');
  if (running) console.log(`${pad('running:', 16)} ${running}`);
  console.log('');
  console.log('Change model/effort for this project: orch config set MODEL <name> | orch config set EFFORT <level>');
  console.log(`  (stored in ${PROJECT_DIR_NAME}/config.local; 'orch config unset MODEL' follows the Codex config again)`);
  console.log('One-off: orch run|resume <TASK> --model <name> --effort <level>');
  console.log('Subagent workers (/orchestra:claude): orch config set CLAUDE_MODEL <alias> | CLAUDE_EFFORT <level>');
  console.log('Antigravity subagents (/orchestra-agy): orch config set AGY_MODEL <inherit|pro|flash|flash_lite>');
  if (!cpath) {
    warn('Codex CLI not found on PATH');
    process.exit(1);
  }
}

function cmdInit() {
  resolveRepo();
  fs.mkdirSync(ctx.PROJECT_DIR, { recursive: true });
  for (const f of ['config', 'worker-rules.md']) {
    const dst = path.join(ctx.PROJECT_DIR, f);
    if (fs.existsSync(dst)) console.log(`exists:  ${PROJECT_DIR_NAME}/${f} (left unchanged)`);
    else {
      fs.copyFileSync(path.join(TEMPLATES, `project-${f}`), dst);
      console.log(`created: ${PROJECT_DIR_NAME}/${f}`);
    }
  }
  gitignoreHint();
}

function cmdNew(args) {
  if (args.length !== 1) die('usage: orch new <TASK>');
  const task = args[0];
  validTask(task);
  loadConfig();
  const f = path.join(ctx.STATE, 'prompts', `${task}.md`);
  if (fs.existsSync(f)) die(`prompt already exists: ${f}`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tpl = fs.readFileSync(path.join(TEMPLATES, 'worker-task.md'), 'utf8');
  fs.writeFileSync(f, `${tpl.split('{{TASK_ID}}').join(task).replace(/\n+$/, '')}\n`, 'utf8');
  console.log(f);
}

// ---------------------------------------------------------------- workers

function composeFooter(mode, workspace, branch) {
  let text = fs.readFileSync(path.join(TEMPLATES, 'worker-footer.md'), 'utf8');
  const check = ctx.cfg.CHECK_CMD
    ? `Run \`${ctx.cfg.CHECK_CMD}\`; it must pass before you finish (or report exactly why it cannot).`
    : 'Run the relevant formatting, lint and test commands for the code you changed.';
  const note =
    mode === 'in-place'
      ? `Your working directory is the repository's main checkout \`${workspace}\` (branch \`${branch}\`). It is shared with the user and the orchestrator: change only files in your scope, and never revert, delete or reformat changes you did not make.`
      : `Your working directory is the git worktree \`${workspace}\` (branch \`${branch}\`), created for this task only.`;
  text = text.split('{{WORKSPACE_NOTE}}').join(note).split('{{CHECK_STEP}}').join(check);
  return `${text.replace(/\n+$/, '')}\n`;
}

function checkParallel(mode, task) {
  const others = runningTasks().filter((t) => t !== task);
  if (others.length === 0) return;
  if (mode === 'in-place') {
    die(`an in-place worker runs alone, but these are running: ${others.join(' ')}; wait for them, or run parallel tasks with --worktree`);
  }
  for (const t of others) {
    if (taskMode(t) === 'in-place') {
      die(`${t} is running in place in ${ctx.REPO}; wait for it first (run every parallel task with --worktree)`);
    }
  }
}

function printLaunch(task, oneoffModel, oneoffEffort) {
  const dm = describeSetting('MODEL', 'model', oneoffModel);
  console.log(`  model:     ${dm.value} [${dm.source}]`);
  const de = describeSetting('EFFORT', 'model_reasoning_effort', oneoffEffort);
  console.log(`  reasoning: ${de.value} [${de.source}]`);
  console.log(`  logs:      ${taskLog(task)}`);
}

async function execWorker(task, mode, out) {
  const d = taskLog(task);
  fs.writeFileSync(path.join(d, 'pid'), `${process.pid}\n`, 'utf8');
  fs.writeFileSync(path.join(d, 'current'), `${out}\n`, 'utf8');
  const wt = taskWs(task);
  let model = '';
  let effort = '';
  const outMeta = path.join(out, 'meta');
  if (fs.existsSync(outMeta)) {
    for (const line of fs.readFileSync(outMeta, 'utf8').split(/\r?\n/)) {
      if (line.startsWith('model=')) model = line.slice('model='.length);
      if (line.startsWith('effort=')) effort = line.slice('effort='.length);
    }
  }
  if (!model) model = ctx.cfg.MODEL;
  if (!effort) effort = ctx.cfg.EFFORT;

  const args = ['exec', '-c', `sandbox_mode="${ctx.cfg.SANDBOX}"`];
  if (ctx.cfg.SANDBOX === 'workspace-write') {
    if (truthy(ctx.cfg.NETWORK)) args.push('-c', 'sandbox_workspace_write.network_access=true');
    const safeRoots = [];
    for (const r of writableRoots()) {
      if (r.includes('"') || r.includes('\\')) {
        warn(`skipping writable dir with quote/backslash: ${r}`);
        continue;
      }
      safeRoots.push(`"${r}"`);
    }
    if (safeRoots.length > 0) args.push('-c', `sandbox_workspace_write.writable_roots=[${safeRoots.join(',')}]`);
  }
  if (model) args.push('-m', model);
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);

  if (mode === 'run') {
    args.push('-C', wt, '--json', '-o', path.join(out, 'report.md'), '-');
  } else {
    const sid = sessionId(task);
    args.push('resume', sid, '--json', '-o', path.join(out, 'report.md'), '-');
  }

  fs.appendFileSync(path.join(d, 'runner.log'), `${nowIso()} start mode=${mode} out=${out}\n`, 'utf8');

  try {
    process.chdir(wt);
  } catch {
    atomicWrite(path.join(d, 'exit_code'), '97\n');
    return 97;
  }

  const inFd = fs.openSync(path.join(out, 'prompt.md'), 'r');
  const outFd = fs.openSync(path.join(out, 'events.jsonl'), 'w');
  const errFd = fs.openSync(path.join(out, 'stderr.log'), 'w');

  let timedOut = false;
  let timer = null;
  let killTimer = null;

  const child = spawn(CODEX_BIN, args, {
    cwd: wt,
    stdio: [inFd, outFd, errFd],
  });

  fs.closeSync(inFd);
  fs.closeSync(outFd);
  fs.closeSync(errFd);

  if (child.pid) fs.writeFileSync(path.join(d, 'child.pid'), `${child.pid}\n`, 'utf8');

  const onSig = () => {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  };
  process.on('SIGTERM', onSig);
  process.on('SIGINT', onSig);

  const timeoutSecs = durationToSecs(ctx.cfg.TIMEOUT);
  if (timeoutSecs && timeoutSecs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
    }, timeoutSecs * 1000);
  }

  const code = await new Promise((resolve) => {
    child.on('error', () => resolve(127));
    child.on('close', (c, sig) => {
      if (timedOut) resolve(124);
      else if (typeof c === 'number') resolve(c);
      else if (sig) resolve(143);
      else resolve(1);
    });
  });

  if (timer) clearTimeout(timer);
  if (killTimer) clearTimeout(killTimer);
  process.off('SIGTERM', onSig);
  process.off('SIGINT', onSig);

  if (mode === 'run') {
    const evPath = path.join(out, 'events.jsonl');
    if (fs.existsSync(evPath)) {
      const first = (fs.readFileSync(evPath, 'utf8').split(/\r?\n/)[0] || '').trim();
      if (first) {
        try {
          const obj = JSON.parse(first);
          if (obj && obj.thread_id) fs.writeFileSync(path.join(d, 'session_id'), `${obj.thread_id}\n`, 'utf8');
        } catch {
          // ignore
        }
      }
    }
  } else {
    const rep = path.join(out, 'report.md');
    if (fs.existsSync(rep) && fs.statSync(rep).size > 0) {
      fs.copyFileSync(rep, path.join(d, 'report.md'));
    }
  }

  fs.appendFileSync(path.join(d, 'runner.log'), `${nowIso()} exit=${code}\n`, 'utf8');
  atomicWrite(path.join(d, 'exit_code'), `${code}\n`);
  return code;
}

async function startWorker(task, mode, out, fg) {
  const d = taskLog(task);
  for (const name of ['exit_code', 'exit_code.tmp', 'stopped', 'pid', 'child.pid']) {
    try {
      fs.unlinkSync(path.join(d, name));
    } catch {
      // ignore
    }
  }
  if (fg) return execWorker(task, mode, out);

  const logFd = fs.openSync(path.join(d, 'runner.log'), 'a');
  const child = spawn(process.execPath, [SELF, '_exec', task, mode, out], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);
  child.unref();

  for (let i = 0; i < 10; i += 1) {
    if (readTrim(path.join(d, 'pid'))) return 0;
    await sleepMs(300);
  }
  warn(`worker did not report a pid; see ${path.join(d, 'runner.log')}`);
  return 1;
}

async function cmdRun(args) {
  let task = '';
  let prompt = '';
  let branch = '';
  let base = '';
  let fg = false;
  let force = false;
  let newsess = false;
  let wsmode = '';
  let allowdirty = false;
  let oneoffModel = '';
  let oneoffEffort = '';

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--worktree') wsmode = 'worktree';
    else if (a === '--in-place') wsmode = 'in-place';
    else if (a === '--allow-dirty') allowdirty = true;
    else if (a === '--prompt') {
      if (i + 1 >= args.length) die('--prompt needs a file');
      prompt = args[++i];
    } else if (a === '--branch') {
      if (i + 1 >= args.length) die('--branch needs a name');
      branch = args[++i];
    } else if (a === '--base') {
      if (i + 1 >= args.length) die('--base needs a ref');
      base = args[++i];
    } else if (a === '--model') {
      if (i + 1 >= args.length) die('--model needs a value');
      oneoffModel = args[++i];
    } else if (a === '--effort') {
      if (i + 1 >= args.length) die('--effort needs a value');
      oneoffEffort = args[++i];
    } else if (a === '--foreground') fg = true;
    else if (a === '--force') force = true;
    else if (a === '--new-session') newsess = true;
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else {
      if (task) die(`unexpected argument ${a}`);
      task = a;
    }
  }

  if (!task) die('usage: orch run <TASK> [options]');
  validTask(task);
  if (prompt) prompt = path.resolve(process.cwd(), prompt);
  loadConfig();

  if (!wsmode) wsmode = ctx.cfg.WORKSPACE;
  if (wsmode === 'in-place' && (branch || base)) die('--branch and --base only apply with --worktree');

  const d = taskLog(task);
  const wt = wsmode === 'in-place' ? ctx.REPO : path.join(ctx.WTROOT, task);
  if (!prompt) prompt = path.join(ctx.STATE, 'prompts', `${task}.md`);
  if (!fs.existsSync(prompt) || fs.statSync(prompt).size === 0) {
    die(`prompt file missing or empty: ${prompt} (create one with: orch new ${task})`);
  }
  const promptBody = fs.readFileSync(prompt, 'utf8');
  const placeholders = promptBody.match(/\{\{[A-Z_]+\}\}/g);
  if (placeholders) {
    const uniq = [...new Set(placeholders)].sort().join(' ');
    die(`prompt still has unfilled template placeholders: ${uniq} `);
  }
  if (taskState(task) === 'running') die(`${task} is already running`);
  if (sessionId(task)) {
    if (newsess) {
      let n = 1;
      while (fs.existsSync(path.join(d, `prev${n}`))) n += 1;
      const prevDir = path.join(d, `prev${n}`);
      fs.mkdirSync(prevDir, { recursive: true });
      for (const entry of fs.readdirSync(d)) {
        if (entry.startsWith('prev')) continue;
        fs.renameSync(path.join(d, entry), path.join(prevDir, entry));
      }
      console.log(`archived previous session logs to ${prevDir}`);
    } else {
      die(`${task} already has a Codex session; use 'orch resume ${task} --prompt FILE', or 'orch run ${task} --new-session' to start over`);
    }
  }

  const runningList = runningTasks();
  const maxWorkers = Number.parseInt(ctx.cfg.MAX_WORKERS, 10);
  if (!force && runningList.length >= maxWorkers) {
    process.stderr.write(`orch: ${runningList.length} worker(s) running, MAX_WORKERS=${ctx.cfg.MAX_WORKERS}: ${runningList.join(' ')} \n`);
    process.stderr.write("orch: wait for one to finish ('orch wait') or pass --force\n");
    process.exit(3);
  }
  checkParallel(wsmode, task);

  if (wsmode === 'in-place') {
    const st = git(ctx.REPO, ['status', '--porcelain']);
    if (!allowdirty && st.stdout.trim()) {
      process.stderr.write(`orch: refusing to start in place: ${ctx.REPO} has uncommitted changes:\n`);
      const short = git(ctx.REPO, ['status', '--short']).stdout.split(/\r?\n/).slice(0, 20).join('\n');
      process.stderr.write(`${short}\n`);
      process.stderr.write('orch: commit or stash them first, pass --allow-dirty if the worker may build on them, or use --worktree\n');
      process.exit(4);
    }
    const brRes = git(ctx.REPO, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    branch = brRes.status === 0 && brRes.stdout.trim() ? brRes.stdout.trim() : '(detached)';
    base = git(ctx.REPO, ['rev-parse', 'HEAD']).stdout.trim();
  } else if (fs.existsSync(wt)) {
    const gc = git(wt, ['rev-parse', '--git-common-dir']);
    const wcommon = gc.status === 0 && gc.stdout.trim() ? path.resolve(wt, gc.stdout.trim()) : '';
    if (wcommon !== ctx.GIT_COMMON) die(`${wt} exists but is not a worktree of ${ctx.REPO}`);
    if (!base) base = baseRef();
    const brRes = git(wt, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (brRes.status === 0 && brRes.stdout.trim()) branch = brRes.stdout.trim();
    console.log(`reusing worktree ${wt} (branch ${branch})`);
  } else {
    if (!branch) branch = `${ctx.cfg.BRANCH_PREFIX}${task.toLowerCase()}`;
    if (!base) base = baseRef();
    fs.mkdirSync(ctx.WTROOT, { recursive: true });
    const hasRef = git(ctx.REPO, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
    if (hasRef) {
      const addRes = git(ctx.REPO, ['worktree', 'add', '-q', wt, branch]);
      if (addRes.status !== 0) die('git worktree add failed');
    } else {
      const addRes = git(ctx.REPO, ['worktree', 'add', '-q', '-b', branch, wt, base]);
      if (addRes.status !== 0) die(`git worktree add failed (base '${base}')`);
    }
  }

  fs.mkdirSync(d, { recursive: true });
  const rulesPath = path.join(ctx.PROJECT_DIR, 'worker-rules.md');
  let composed = `${promptBody}\n\n---\n\n`;
  if (fs.existsSync(rulesPath) && fs.statSync(rulesPath).size > 0) {
    composed += `${fs.readFileSync(rulesPath, 'utf8')}\n\n`;
  }
  composed += composeFooter(wsmode, wt, branch);
  fs.writeFileSync(path.join(d, 'prompt.md'), composed, 'utf8');
  fs.writeFileSync(
    path.join(d, 'meta'),
    [
      `task=${task}`,
      `mode=${wsmode}`,
      `branch=${branch}`,
      `base=${base}`,
      `worktree=${wt}`,
      `prompt_src=${prompt}`,
      `model=${oneoffModel}`,
      `effort=${oneoffEffort}`,
      `created_at=${nowIso()}`,
      '',
    ].join('\n'),
    'utf8',
  );

  console.log(`starting ${task}`);
  if (wsmode === 'in-place') {
    console.log(`  workspace: ${ctx.REPO} (in place; branch ${branch} at ${base.slice(0, 12)})`);
  } else {
    console.log(`  worktree:  ${wt}`);
    console.log(`  branch:    ${branch} (base ${base})`);
    console.log('  disk:      the worktree keeps its own build outputs; remove it once merged (orch cleanup)');
  }
  printLaunch(task, oneoffModel, oneoffEffort);
  const rc = await startWorker(task, 'run', d, fg);
  if (fg) {
    console.log(`${task} finished: ${taskState(task)} exit=${readTrim(path.join(d, 'exit_code'))}`);
    process.exit(rc);
  }
  if (rc !== 0) process.exit(rc);
  console.log(`  pid:       ${readTrim(path.join(d, 'pid'))}`);
  console.log(`wait with:   orch wait ${task}   (run in the background)`);
}

async function cmdResume(args) {
  let task = '';
  let prompt = '';
  let cont = false;
  let fg = false;
  let oneoffModel = '';
  let oneoffEffort = '';

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--prompt') {
      if (i + 1 >= args.length) die('--prompt needs a file');
      prompt = args[++i];
    } else if (a === '--continue') cont = true;
    else if (a === '--model') {
      if (i + 1 >= args.length) die('--model needs a value');
      oneoffModel = args[++i];
    } else if (a === '--effort') {
      if (i + 1 >= args.length) die('--effort needs a value');
      oneoffEffort = args[++i];
    } else if (a === '--foreground') fg = true;
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else {
      if (task) die(`unexpected argument ${a}`);
      task = a;
    }
  }

  if (!task) die('usage: orch resume <TASK> (--prompt FILE | --continue)');
  validTask(task);
  if (!((prompt && !cont) || (!prompt && cont))) die('pass exactly one of --prompt FILE or --continue');
  if (prompt) {
    prompt = path.resolve(process.cwd(), prompt);
    if (!fs.existsSync(prompt) || fs.statSync(prompt).size === 0) die(`prompt file missing or empty: ${prompt}`);
  }
  loadConfig();

  const d = taskLog(task);
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) die(`unknown task ${task} (no logs in ${d})`);
  if (taskState(task) === 'running') die(`${task} is still running`);
  const sid = sessionId(task);
  if (!sid) die(`${task} has no Codex session id (events.jsonl has no thread.started); start it with 'orch run ${task} --new-session'`);
  checkParallel(taskMode(task), task);
  const wt = taskWs(task);
  if (!fs.existsSync(wt) || !fs.statSync(wt).isDirectory()) die(`worktree missing: ${wt}`);

  let n = 1;
  while (fs.existsSync(path.join(d, `resume${n}`))) n += 1;
  const out = path.join(d, `resume${n}`);
  fs.mkdirSync(out, { recursive: true });
  const body = cont ? fs.readFileSync(path.join(TEMPLATES, 'continue.md'), 'utf8') : fs.readFileSync(prompt, 'utf8');
  const footer = fs.readFileSync(path.join(TEMPLATES, 'resume-footer.md'), 'utf8');
  fs.writeFileSync(path.join(out, 'prompt.md'), `${body}\n\n${footer}`, 'utf8');
  fs.writeFileSync(
    path.join(out, 'meta'),
    `model=${oneoffModel}\neffort=${oneoffEffort}\ncreated_at=${nowIso()}\n`,
    'utf8',
  );
  try {
    fs.unlinkSync(path.join(d, 'actual_model'));
  } catch {
    // ignore
  }

  console.log(`resuming ${task} (session ${sid}) as resume${n}`);
  if (taskMode(task) === 'in-place') console.log(`  workspace: ${wt} (in place)`);
  else console.log(`  worktree:  ${wt}`);
  printLaunch(task, oneoffModel, oneoffEffort);
  const rc = await startWorker(task, 'resume', out, fg);
  if (fg) {
    console.log(`${task} finished: ${taskState(task)} exit=${readTrim(path.join(d, 'exit_code'))}`);
    process.exit(rc);
  }
  if (rc !== 0) process.exit(rc);
  console.log(`  pid:       ${readTrim(path.join(d, 'pid'))}`);
  console.log(`wait with:   orch wait ${task}   (run in the background)`);
}

async function cmdWait(args) {
  let interval = 15;
  let intervalSet = false;
  let idleArg = '';
  let hasIdleArg = false;
  const tasks = [];

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--interval') {
      if (i + 1 >= args.length) die('--interval needs a value');
      interval = Number.parseFloat(args[++i]);
      intervalSet = true;
    } else if (a === '--idle-timeout') {
      if (i + 1 >= args.length) die('--idle-timeout needs a value');
      idleArg = args[++i];
      hasIdleArg = true;
    } else if (a.startsWith('-')) die(`unknown option ${a}`);
    else {
      validTask(a);
      tasks.push(a);
    }
  }

  loadConfig();
  if (!hasIdleArg) idleArg = ctx.cfg.IDLE_TIMEOUT;
  const idleLimit = durationToSecs(idleArg);
  if (idleLimit === null) die(`invalid --idle-timeout '${idleArg}' (use 0/none or <N>[s|m|h|d])`);
  if (!intervalSet && idleLimit > 0 && idleLimit < interval) interval = idleLimit;

  if (tasks.length === 0) {
    const r = runningTasks();
    if (r.length === 0) {
      console.log('no running workers');
      return;
    }
    tasks.push(...r);
  }
  for (const t of tasks) {
    if (!fs.existsSync(taskLog(t))) die(`unknown task ${t}`);
  }

  while (true) {
    let doneAny = false;
    const reported = new Set();
    for (const t of tasks) {
      const st = taskState(t);
      if (st !== 'running') {
        const ec = readTrim(path.join(taskLog(t), 'exit_code')) || '-';
        console.log(`${t} ${st} exit=${ec} report=${reportStatus(t)}`);
        doneAny = true;
        reported.add(t);
      } else if (idleLimit > 0) {
        const idle = taskIdleSecs(t);
        if (idle >= idleLimit) {
          console.log(`${t} stalled idle=${humanIdle(idle)} (still alive; inspect with 'orch log ${t} -n 3')`);
          doneAny = true;
          reported.add(t);
        }
      }
    }
    if (doneAny) {
      const still = tasks.filter((t) => taskState(t) === 'running' && !reported.has(t));
      if (still.length > 0) console.log(`still running: ${still.join(' ')}`);
      return;
    }
    await sleepMs(interval * 1000);
  }
}

function elapsed(task) {
  const out = currentOut(task);
  let c = '';
  const mf = path.join(out, 'meta');
  if (fs.existsSync(mf)) {
    for (const line of fs.readFileSync(mf, 'utf8').split(/\r?\n/)) {
      if (line.startsWith('created_at=')) c = line.slice('created_at='.length);
    }
  }
  if (!c) return '-';
  const startMs = Date.parse(c);
  if (Number.isNaN(startMs)) return '-';
  let endMs = Date.now();
  const ec = path.join(taskLog(task), 'exit_code');
  if (fs.existsSync(ec)) endMs = fs.statSync(ec).mtimeMs;
  const s = Math.max(0, Math.floor((endMs - startMs) / 1000));
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

function cmdStatus(args) {
  let all = false;
  const tasks = [];
  for (const a of args) {
    if (a === '--all') all = true;
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else {
      validTask(a);
      tasks.push(a);
    }
  }
  loadConfig();
  const idleLimit = durationToSecs(ctx.cfg.IDLE_TIMEOUT);
  if (tasks.length === 0 && fs.existsSync(ctx.LOGS)) {
    const dirs = fs
      .readdirSync(ctx.LOGS, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({ name: e.name, mtime: fs.statSync(path.join(ctx.LOGS, e.name)).mtimeMs }))
      .sort((a, b) => a.mtime - b.mtime);
    for (const d of dirs) tasks.push(d.name);
  }
  if (tasks.length === 0) {
    console.log(`no workers (state dir ${ctx.STATE})`);
    return;
  }
  console.log(`${pad('TASK', 18)} ${pad('STATE', 12)} ${pad('EXIT', 5)} ${pad('ELAPSED', 9)} ${pad('BRANCH', 26)} ${pad('REPORT', 10)} ${pad('MODEL/EFFORT', 24)}`);
  const stalledNotes = [];
  const cutoffMs = Date.now() - 1440 * 60 * 1000;
  for (const t of tasks) {
    const d = taskLog(t);
    let st = taskState(t);
    if (st === 'running' && idleLimit > 0) {
      const idle = taskIdleSecs(t);
      if (idle >= idleLimit) {
        st = 'stalled';
        stalledNotes.push(`${t} (idle ${humanIdle(idle)})`);
      }
    }
    const wt = taskWs(t);
    const mode = taskMode(t);
    if (!all && !['running', 'stalled', 'interrupted'].includes(st)) {
      if (mode === 'in-place') {
        const ec = path.join(d, 'exit_code');
        if (!fs.existsSync(ec) || fs.statSync(ec).mtimeMs < cutoffMs) continue;
      } else if (!fs.existsSync(wt)) {
        continue;
      }
    }
    let br = metaGet(t, 'branch');
    if (!br) {
      const r = git(wt, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      br = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : '-';
    }
    if (mode === 'in-place') br = `${br} (in-place)`;
    const ec = readTrim(path.join(d, 'exit_code')) || '-';
    console.log(
      `${pad(t, 18)} ${pad(st, 12)} ${pad(ec, 5)} ${pad(elapsed(t), 9)} ${pad(br, 26)} ${pad(reportStatus(t), 10)} ${pad(actualModel(t), 24)}`,
    );
  }
  if (stalledNotes.length > 0) {
    console.log(
      `stalled: ${stalledNotes.join(' ')} — inspect 'orch log <TASK> -n 3', extend 'orch wait <TASK> --idle-timeout 10m', or recover 'orch stop <TASK> && orch resume <TASK> --continue'`,
    );
  }
}

function cmdLog(args) {
  let task = '';
  let n = 5;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '-n') n = Number.parseInt(args[++i] || '5', 10);
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else task = a;
  }
  if (!task) die('usage: orch log <TASK> [-n N]');
  validTask(task);
  loadConfig();
  const out = currentOut(task);
  const ev = path.join(out, 'events.jsonl');
  if (!fs.existsSync(ev)) die(`no events yet: ${ev}`);

  let completedCmds = 0;
  const msgs = [];
  const cmds = [];
  for (const line of fs.readFileSync(ev, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'item.completed' && obj.item && obj.item.type === 'command_execution') completedCmds += 1;
      if (obj.type === 'item.completed' && obj.item && obj.item.type === 'agent_message' && obj.item.text) {
        msgs.push(String(obj.item.text).replace(/\r?\n/g, ' ').slice(0, 400));
      }
      if (obj.type === 'item.started' && obj.item && obj.item.command) {
        cmds.push(String(obj.item.command).replace(/\r?\n/g, ' ').slice(0, 200));
      }
    } catch {
      // ignore
    }
  }
  console.log(`== ${task}: ${taskState(task)}, ${completedCmds} commands completed (${ev})`);
  console.log('-- last agent messages:');
  for (const m of msgs.slice(-n)) console.log(`  * ${m}`);
  console.log('-- last commands:');
  for (const c of cmds.slice(-n)) console.log(`  $ ${c}`);
  const errPath = path.join(out, 'stderr.log');
  if (fs.existsSync(errPath) && fs.statSync(errPath).size > 0) {
    console.log('-- stderr (tail):');
    const tail = fs.readFileSync(errPath, 'utf8').trimEnd().split(/\r?\n/).slice(-3);
    for (const l of tail) console.log(`  ! ${l.slice(0, 300)}`);
  }
}

function cmdReport(args) {
  if (args.length !== 1) die('usage: orch report <TASK>');
  const task = args[0];
  validTask(task);
  loadConfig();
  const f = path.join(taskLog(task), 'report.md');
  if (!fs.existsSync(f) || fs.statSync(f).size === 0) {
    die(`no report yet for ${task} (state: ${taskState(task)}); see 'orch log ${task}'`);
  }
  process.stdout.write(fs.readFileSync(f, 'utf8'));
}

async function cmdStop(args) {
  if (args.length !== 1) die('usage: orch stop <TASK>');
  const task = args[0];
  validTask(task);
  loadConfig();
  const d = taskLog(task);
  if (!taskRunning(task)) {
    console.log(`${task} is not running (${taskState(task)})`);
    return;
  }
  const pid = readTrim(path.join(d, 'pid'));
  const cpid = readTrim(path.join(d, 'child.pid'));
  fs.writeFileSync(path.join(d, 'stopped'), '', 'utf8');
  if (procAlive(cpid)) try { process.kill(Number(cpid), 'SIGTERM'); } catch {}
  if (procAlive(pid)) try { process.kill(Number(pid), 'SIGTERM'); } catch {}
  for (let i = 0; i < 20; i += 1) {
    if (!taskRunning(task)) break;
    await sleepMs(500);
  }
  if (taskRunning(task)) {
    if (procAlive(cpid)) try { process.kill(Number(cpid), 'SIGKILL'); } catch {}
    if (procAlive(pid)) {
      try { process.kill(-Number(pid), 'SIGKILL'); } catch {}
      try { process.kill(Number(pid), 'SIGKILL'); } catch {}
    }
    await sleepMs(500);
  }
  if (!fs.existsSync(path.join(d, 'exit_code'))) atomicWrite(path.join(d, 'exit_code'), '143\n');
  console.log(`${task} stopped`);
}

function cleanupOne(task, delbranch) {
  if (fs.existsSync(taskLog(task)) && taskState(task) === 'running') {
    return { rc: 4, err: `${task} is running; stop it first` };
  }
  if (taskMode(task) === 'in-place') {
    console.log(`${task} ran in place in ${ctx.REPO}: no worktree to remove, branch left alone`);
    return { rc: 0 };
  }
  const wt = taskWs(task);
  if (wt === ctx.REPO) return { rc: 4, err: 'refusing to remove the main worktree' };
  let br = metaGet(task, 'branch');
  if (!br) {
    const r = git(wt, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (r.status === 0) br = r.stdout.trim();
  }
  const base = taskBase(task);
  let head = '';
  if (fs.existsSync(wt)) {
    const dirty = git(wt, ['status', '--porcelain']).stdout.trim();
    if (dirty) {
      const lines = dirty.split(/\r?\n/).slice(0, 10).join('\n');
      return { rc: 4, err: `refusing to remove ${task}: ${wt} has uncommitted changes:\n${lines}` };
    }
    head = git(wt, ['rev-parse', 'HEAD']).stdout.trim();
  } else if (br && git(ctx.REPO, ['show-ref', '--verify', '--quiet', `refs/heads/${br}`]).status === 0) {
    head = br;
  }
  if (head && git(ctx.REPO, ['merge-base', '--is-ancestor', head, base]).status !== 0) {
    const commits = git(ctx.REPO, ['log', '--oneline', `${base}..${head}`]).stdout.split(/\r?\n/).slice(0, 10).join('\n');
    return { rc: 4, err: `refusing to remove ${task}: ${br || 'its HEAD'} has commits not merged into ${base}:\n${commits}` };
  }
  if (fs.existsSync(wt)) {
    const rmRes = git(ctx.REPO, ['worktree', 'remove', wt]);
    if (rmRes.status !== 0) return { rc: 4, err: rmRes.stderr.trim() || `failed to remove ${wt}` };
    console.log(`removed worktree ${wt}`);
  }
  if (delbranch && br && git(ctx.REPO, ['show-ref', '--verify', '--quiet', `refs/heads/${br}`]).status === 0) {
    const bd = git(ctx.REPO, ['branch', '-d', br]);
    if (bd.status === 0) console.log(`deleted branch ${br}`);
  }
  return { rc: 0 };
}

function cmdCleanup(args) {
  let task = '';
  let delbranch = false;
  let merged = false;
  for (const a of args) {
    if (a === '--delete-branch') delbranch = true;
    else if (a === '--merged') merged = true;
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else task = a;
  }
  if (!((task && !merged) || (!task && merged))) {
    die('usage: orch cleanup <TASK> [--delete-branch] | orch cleanup --merged [--delete-branch]');
  }
  loadConfig();
  if (!merged) {
    validTask(task);
    const res = cleanupOne(task, delbranch);
    if (res.rc !== 0) {
      process.stderr.write(`orch: ${res.err}\n`);
      process.exit(4);
    }
    console.log(`logs kept in ${taskLog(task)}`);
    return;
  }
  for (const p of workerWorktrees()) {
    const t = path.basename(p);
    const res = cleanupOne(t, delbranch);
    if (res.rc !== 0) {
      const firstLine = res.err.split(/\r?\n/)[0];
      console.log(`kept ${t}: ${firstLine}`);
    }
  }
  console.log(`logs kept in ${ctx.LOGS}`);
}

function cmdWorktrees() {
  loadConfig();
  const wts = workerWorktrees();
  if (wts.length === 0) {
    console.log(`no worker worktrees under ${ctx.WTROOT}`);
    return;
  }
  console.log(`${pad('TASK', 18)} ${'SIZE'.padStart(7)}  ${pad('BRANCH', 26)} ${pad('MERGED', 7)} ${pad('DIRTY', 6)} ${pad('STATE', 12)}`);
  let totalK = 0;
  let n = 0;
  const removable = [];
  for (const p of wts) {
    const t = path.basename(p);
    const k = dirSizeKiB(p);
    totalK += k;
    n += 1;
    const brRes = git(p, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    const br = brRes.status === 0 && brRes.stdout.trim() ? brRes.stdout.trim() : '(detached)';
    const base = taskBase(t);
    const head = git(p, ['rev-parse', 'HEAD']).stdout.trim();
    const merged = head && git(ctx.REPO, ['merge-base', '--is-ancestor', head, base]).status === 0 ? 'yes' : 'no';
    const dirtyOut = git(p, ['status', '--porcelain']).stdout.trim();
    const dirty = dirtyOut ? dirtyOut.split(/\r?\n/).length : 0;
    const st = fs.existsSync(taskLog(t)) ? taskState(t) : '-';
    console.log(
      `${pad(t, 18)} ${humanK(k).padStart(7)}  ${pad(br, 26)} ${pad(merged, 7)} ${pad(dirty, 6)} ${pad(st, 12)}`,
    );
    if (merged === 'yes' && dirty === 0 && st !== 'running') removable.push(t);
  }
  console.log(`total: ${n} worktree(s), ${humanK(totalK)} under ${ctx.WTROOT}`);
  console.log('Each worktree keeps its own build outputs (for example Rust target/, node_modules).');
  if (removable.length > 0) {
    console.log(`merged and clean, removable without losing work: ${removable.join(' ')}`);
    console.log('  orch cleanup --merged --delete-branch    (or: orch cleanup <TASK> [--delete-branch])');
  }
}

// ---------------------------------------------------------------- main

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'help';
  const rest = argv.slice(1);
  switch (cmd) {
    case 'config':
      cmdConfig(rest);
      break;
    case 'init':
      cmdInit();
      break;
    case 'new':
      cmdNew(rest);
      break;
    case 'run':
      await cmdRun(rest);
      break;
    case 'resume':
      await cmdResume(rest);
      break;
    case 'wait':
      await cmdWait(rest);
      break;
    case 'status':
    case 'ls':
      cmdStatus(rest);
      break;
    case 'log':
    case 'logs':
      cmdLog(rest);
      break;
    case 'report':
      cmdReport(rest);
      break;
    case 'stop':
      await cmdStop(rest);
      break;
    case 'cleanup':
      cmdCleanup(rest);
      break;
    case 'worktrees':
    case 'disk':
      cmdWorktrees();
      break;
    case '_exec':
      loadConfig();
      process.exit(await execWorker(rest[0], rest[1], rest[2]));
      break;
    case 'version':
    case '--version':
    case '-V':
      console.log(`orch ${ORCH_VERSION}`);
      break;
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(usage());
      break;
    default:
      process.stderr.write(`orch: unknown command '${cmd}'\n`);
      process.stderr.write(usage());
      process.exit(2);
  }
}

main().catch((err) => {
  die(err && err.message ? err.message : String(err));
});
