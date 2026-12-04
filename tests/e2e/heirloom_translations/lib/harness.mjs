/**
 * tests/e2e/heirloom_translations/lib/harness.mjs
 *
 * Shared opaque-box E2E test harness for Sarva-Dhāraṇī-Kośa Heirloom-Grade
 * Multilingual Buddhist Scripture Translations (`F01`–`F19`, Contracts 1–4).
 *
 * Guarantees:
 * - Strict per-test `os.tmpdir()` isolation with guaranteed LIFO cleanup in
 *   `finally` and on process signals (`SIGINT`, `SIGTERM`, `SIGHUP`, `exit`).
 * - Async subprocess execution (`spawn`, never `spawnSync`) so local ephemeral
 *   Node mock HTTP servers (`mock_llm_server.mjs`, `mock_cdn_server.mjs`) never
 *   deadlock the event loop while Python/bash/git CLIs run.
 * - Offline spy `git`/`gh` binary shims, bare git repo builders, and stub
 *   `huggingface_hub` packages so zero external network calls or GitHub/HF
 *   mutations ever occur.
 */

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path to the repository root (`/home/antigravity/fabushiios/sarva-dharani-kosa`). */
export const REPO_ROOT = path.resolve(__dirname, '../../../..');

/**
 * Resolved real `python3` executable path (bypasses slow pyenv/asdf bash shims
 * on every subprocess invocation and ensures direct PID/PGID cleanup).
 */
export const PYTHON_BIN = (() => {
  try {
    const resolved = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    if (resolved && fs.existsSync(resolved)) return resolved;
  } catch {
    // Fallback to PATH lookup
  }
  return 'python3';
})();

/** Exact Contract 2 ordered 28 static-DB language codes (never includes 'original' or 'lzh-Hans'). */
export const STATIC_28_LANGS = Object.freeze([
  'zh-modern',
  'en',
  'ja',
  'ko',
  'vi',
  'th',
  'bo',
  'my',
  'si',
  'km',
  'lo',
  'hi',
  'mn',
  'fr',
  'de',
  'es',
  'pt',
  'it',
  'ru',
  'ar',
  'id',
  'ms',
  'nl',
  'pl',
  'tr',
  'uk',
  'ne',
  'ta',
]);

/** Exact 26 Pass-3 world languages (all static-DB languages excluding `zh-modern` and `en`). */
export const WORLD_26_LANGS = Object.freeze(
  STATIC_28_LANGS.filter((lang) => lang !== 'zh-modern' && lang !== 'en'),
);

/** 12 Latin-script languages in the static DB. */
export const LATIN_12_LANGS = Object.freeze([
  'en',
  'fr',
  'de',
  'es',
  'pt',
  'it',
  'pl',
  'tr',
  'nl',
  'id',
  'ms',
  'vi',
]);

/** 13 pure non-Latin script languages (excluding CJK-sphere `zh-modern`, `ja`, `ko`). */
export const PURE_NON_LATIN_13_LANGS = Object.freeze([
  'bo',
  'th',
  'lo',
  'my',
  'km',
  'si',
  'hi',
  'ne',
  'ta',
  'ar',
  'ru',
  'uk',
  'mn',
]);

/** Seven Feature Areas (`A1`–`A7`) matching `TEST_INFRA.md` §5. */
export const FEATURE_AREAS = Object.freeze({
  A1: Object.freeze({
    id: 'A1',
    name: "Xuanzang Five Untranslatables (kind==='d', unmarked/raw-Latin dhāraṇī, 1:1 paraIndex)",
    features: Object.freeze(['F03', 'F13', 'F15', 'F17']),
  }),
  A2: Object.freeze({
    id: 'A2',
    name: '28-Language Dhāraṇī Phonetics Indexing & Transliteration',
    features: Object.freeze(['F03', 'F05', 'F06']),
  }),
  A3: Object.freeze({
    id: 'A3',
    name: 'Hardened Heirloom Academic QA Engine CLI (All 28 Languages, Contract 2B)',
    features: Object.freeze(['F01', 'F11', 'F15']),
  }),
  A4: Object.freeze({
    id: 'A4',
    name: 'Batch Translation CLI via Mock OpenAI HTTP Server (Step 0, 3-Pass, Glossary v3.0, Checkpointing, Routing)',
    features: Object.freeze(['F01', 'F02', 'F03', 'F04', 'F07', 'F08', 'F09', 'F10', 'F11', 'F12', 'F14']),
  }),
  A5: Object.freeze({
    id: 'A5',
    name: 'Corpus Preparation & Safe Packaging CLIs (prepare_translation_corpus.py, package_translations_release.py, deploy-hf-and-cf.sh)',
    features: Object.freeze(['F13', 'F18']),
  }),
  A6: Object.freeze({
    id: 'A6',
    name: 'Frontend Service, Version-Aware CacheStorage, Edge TTL, Gāthā Typography & Unmarked Phonetics UI',
    features: Object.freeze(['F16', 'F17']),
  }),
  A7: Object.freeze({
    id: 'A7',
    name: 'Live/Published Release & Safety Invariants (data/translations-release.json, non-v*, ref-collision, production isolation)',
    features: Object.freeze(['F18', 'F19']),
  }),
});

/** All 19 product features `F01`–`F19` from `PROJECT.md` Feature Inventory. */
export const ALL_FEATURES = Object.freeze(
  Array.from({ length: 19 }, (_, idx) => `F${String(idx + 1).padStart(2, '0')}`),
);

/**
 * Per-test & suite-level runtime isolation context.
 * Tracks all temp directories and async cleanup callbacks so resources are
 * always released in LIFO order even when tests fail or process receives signals.
 */
export class RuntimeContext {
  constructor(options = {}) {
    this.repoRoot = options.repoRoot || REPO_ROOT;
    this.offline =
      options.offline !== undefined
        ? Boolean(options.offline)
        : process.env.HEIRLOOM_E2E_OFFLINE === '1';
    this.cbetaDirOverride = options.cbetaDirOverride ?? (process.env.HEIRLOOM_E2E_CBETA_DIR || null);
    this.translationsDirOverride =
      options.translationsDirOverride ?? (process.env.HEIRLOOM_E2E_TRANSLATIONS_DIR || null);
    this._browserRuntimeProvider = options.browserRuntimeProvider || null;
    this._tempDirs = [];
    this._cleanups = [];
    this._childScopes = new Set();
    this._parentScope = options._parentScope || null;
    this._signalHandlersInstalled = false;
    this._signalHandlers = [];
  }

  /**
   * Create an isolated temp directory under `os.tmpdir()` and register it for
   * automatic recursive deletion on `cleanup()`.
   */
  makeTempDir(prefix = 'test') {
    const safePrefix = String(prefix || 'test').replace(/[^a-zA-Z0-9._-]/g, '_');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `heirloom-e2e-${safePrefix}-`));
    this._tempDirs.push(dir);
    return dir;
  }

  /**
   * Register a synchronous or asynchronous cleanup callback (executed LIFO).
   */
  registerCleanup(fn) {
    if (typeof fn === 'function') {
      this._cleanups.push(fn);
    }
    return fn;
  }

  /**
   * Create a child RuntimeContext scoped to a single test (inherits overrides &
   * shared pooled browser runtime provider, owns its own tempDirs & cleanups).
   */
  createTestScope() {
    const child = new RuntimeContext({
      repoRoot: this.repoRoot,
      offline: this.offline,
      cbetaDirOverride: this.cbetaDirOverride,
      translationsDirOverride: this.translationsDirOverride,
      browserRuntimeProvider: this._browserRuntimeProvider,
      _parentScope: this,
    });
    this._childScopes.add(child);
    return child;
  }

  /**
   * Obtain the lazily-initialized pooled BrowserRuntime (if configured on suite context).
   */
  async getBrowserRuntime() {
    if (typeof this._browserRuntimeProvider === 'function') {
      return await this._browserRuntimeProvider();
    }
    const { getSharedBrowserRuntime } = await import('./browser_runtime.mjs');
    const rt = getSharedBrowserRuntime();
    await rt.ensureReady();
    return rt;
  }

  /**
   * Execute all registered cleanups in LIFO order and remove all created temp directories.
   */
  async cleanup() {
    for (const child of Array.from(this._childScopes)) {
      try {
        await child.cleanup();
      } catch {
        // Best-effort child cleanup
      }
    }
    this._childScopes.clear();
    const cleanups = this._cleanups.splice(0).reverse();
    const errors = [];
    for (const fn of cleanups) {
      try {
        await fn();
      } catch (err) {
        errors.push(err);
      }
    }
    this.cleanupTempDirsSync();
    if (this._parentScope) {
      this._parentScope._childScopes.delete(this);
    }
    if (errors.length > 0 && process.env.HEIRLOOM_E2E_DEBUG === '1') {
      for (const e of errors) {
        console.error('[RuntimeContext cleanup error]', e);
      }
    }
  }

  /** Alias for suite-level teardown clarity. */
  async cleanupAll() {
    await this.cleanup();
  }

  /** Synchronously remove all tracked temp directories (safe in process `exit` handler). */
  cleanupTempDirsSync() {
    for (const child of Array.from(this._childScopes)) {
      child.cleanupTempDirsSync();
    }
    const dirs = this._tempDirs.splice(0).reverse();
    for (const dir of dirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  }

  /**
   * Install signal & exit handlers on a root RuntimeContext so Ctrl-C / SIGTERM
   * never leaves behind temp directories, ephemeral servers, or Chromium workers.
   */
  installSignalHandlers(extraAsyncTeardown = null) {
    if (this._signalHandlersInstalled) return;
    this._signalHandlersInstalled = true;

    let handlingSignal = false;
    const onExit = () => {
      killAllActiveSubprocesses('SIGKILL');
      this.cleanupTempDirsSync();
    };
    process.on('exit', onExit);
    this._signalHandlers.push(['exit', onExit]);

    for (const [sig, exitCode] of [
      ['SIGINT', 130],
      ['SIGTERM', 143],
      ['SIGHUP', 129],
    ]) {
      const handler = async () => {
        if (handlingSignal) return;
        handlingSignal = true;
        try {
          if (typeof extraAsyncTeardown === 'function') {
            await extraAsyncTeardown();
          }
          await this.cleanup();
        } catch {
          // Best-effort teardown on signal
        } finally {
          process.exit(exitCode);
        }
      };
      process.on(sig, handler);
      this._signalHandlers.push([sig, handler]);
    }
  }

  removeSignalHandlers() {
    for (const [evt, fn] of this._signalHandlers.splice(0)) {
      process.removeListener(evt, fn);
    }
    this._signalHandlersInstalled = false;
  }
}

/**
 * Resolve a repo-relative or absolute path.
 */
function resolveRepoPath(relOrAbsPath) {
  return path.isAbsolute(relOrAbsPath) ? relOrAbsPath : path.resolve(REPO_ROOT, relOrAbsPath);
}

/**
 * Kill a child process (and its process group if detached) cleanly.
 */
function killChildProcess(proc, sig) {
  if (!proc || !proc.pid) return;
  try {
    process.kill(-proc.pid, sig);
  } catch {
    try {
      proc.kill(sig);
    } catch {
      // Ignore already exited
    }
  }
}

const ACTIVE_SUBPROCESSES = new Set();

/**
 * Terminate all currently running child process groups spawned via `runSubprocess()`.
 * Invoked automatically on test timeout and process termination signals so no
 * orphaned Python/bash subprocess can keep pipes open or hang the test runner.
 */
export function killAllActiveSubprocesses(sig = 'SIGKILL') {
  for (const proc of Array.from(ACTIVE_SUBPROCESSES)) {
    killChildProcess(proc, sig);
    ACTIVE_SUBPROCESSES.delete(proc);
  }
}

/**
 * Low-level async subprocess runner (non-blocking so in-process mock HTTP servers stay responsive).
 */
export function runSubprocess(cmd, args = [], opts = {}) {
  const cwd = opts.cwd ? resolveRepoPath(opts.cwd) : REPO_ROOT;
  const timeoutMs = Number(opts.timeoutMs || 60000);
  const env = { ...process.env, ...(opts.env || {}) };
  const input = opts.input;

  return new Promise((resolve, reject) => {
    const startMs = Date.now();
    const proc = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    ACTIVE_SUBPROCESSES.add(proc);

    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let settled = false;

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killChildProcess(proc, 'SIGTERM');
            setTimeout(() => {
              if (proc.exitCode === null) {
                killChildProcess(proc, 'SIGKILL');
              }
            }, 1500).unref();
          }, timeoutMs)
        : null;

    proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    proc.on('error', (err) => {
      ACTIVE_SUBPROCESSES.delete(proc);
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });

    proc.on('close', (code, signal) => {
      ACTIVE_SUBPROCESSES.delete(proc);
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        code: code ?? (timedOut ? 124 : 1),
        signal: signal || null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        durationMs: Date.now() - startMs,
        timedOut,
      });
    });

    if (input !== undefined && input !== null) {
      proc.stdin.write(typeof input === 'string' || Buffer.isBuffer(input) ? input : String(input));
    }
    proc.stdin.end();
  });
}

/**
 * Run a Python script (repo-relative or absolute path) via `python3`.
 */
export async function runPythonScript(relOrAbsPath, args = [], opts = {}) {
  const scriptPath = resolveRepoPath(relOrAbsPath);
  const env = {
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    ...(opts.env || {}),
  };
  return runSubprocess(PYTHON_BIN, [scriptPath, ...args], {
    ...opts,
    env,
  });
}

/**
 * Run a Python expression/snippet via `python3 -c`, with `REPO_ROOT`, `colab/`,
 * and `scripts/` on `PYTHONPATH` and optional JSON input on stdin.
 * Attempts to parse stdout JSON into `.json` when exit code is 0.
 */
export async function runPythonExpr(code, opts = {}) {
  const pyPaths = [
    REPO_ROOT,
    path.join(REPO_ROOT, 'colab'),
    path.join(REPO_ROOT, 'scripts'),
  ];
  const existingPyPath = opts.env?.PYTHONPATH ?? process.env.PYTHONPATH ?? '';
  const mergedPyPath = existingPyPath
    ? [...pyPaths, existingPyPath].join(path.delimiter)
    : pyPaths.join(path.delimiter);

  const env = {
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    ...(opts.env || {}),
    PYTHONPATH: mergedPyPath,
  };
  const input =
    opts.inputJson !== undefined ? JSON.stringify(opts.inputJson) : opts.input;

  const res = await runSubprocess(PYTHON_BIN, ['-c', code], {
    ...opts,
    env,
    input,
  });

  let parsed = null;
  if (res.code === 0) {
    const trimmed = res.stdout.trim();
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
    }
  }
  return { ...res, json: parsed };
}

/**
 * Run a bash script (repo-relative or absolute path) via `bash`.
 */
export async function runBash(relOrAbsPath, args = [], opts = {}) {
  const scriptPath = resolveRepoPath(relOrAbsPath);
  return runSubprocess('bash', [scriptPath, ...args], opts);
}

/**
 * Run a git command (default `cwd: REPO_ROOT`).
 */
export async function runGit(args = [], opts = {}) {
  return runSubprocess('git', args, {
    cwd: REPO_ROOT,
    ...opts,
  });
}

/**
 * Write a JSON object atomically as deterministic gzipped UTF-8 JSON (`mtime=0`).
 */
export function writeGzipJson(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const jsonBuf = Buffer.from(JSON.stringify(obj), 'utf8');
  const gzBuf = zlib.gzipSync(jsonBuf, { level: 6 });
  // Zero out gzip header mtime bytes [4..7] for byte-level determinism
  if (gzBuf.length >= 8) {
    gzBuf[4] = 0;
    gzBuf[5] = 0;
    gzBuf[6] = 0;
    gzBuf[7] = 0;
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, gzBuf);
    fs.renameSync(tmpPath, filePath);
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore
      }
    }
  }
}

/**
 * Read and parse a gzipped JSON file.
 */
export function readGzipJson(filePath) {
  const raw = fs.readFileSync(filePath);
  const inflated = zlib.gunzipSync(raw);
  return JSON.parse(inflated.toString('utf8'));
}

/**
 * Compute lowercase 64-char hex SHA-256 of a Buffer/Uint8Array/string.
 */
export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}

/**
 * Compute lowercase 64-char hex SHA-256 of a file on disk.
 */
export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex').toLowerCase();
}

/**
 * Inspect a `.tar.gz` archive using Python stdlib `tarfile` + raw gzip header checks.
 * Returns member metadata (`name, size, mtime, uid, gid, mode, uname, gname, isreg, isdir, issym, islnk`),
 * gzip header mtime bytes, `sha256`, `sizeBytes`, and parsed `manifestJson` (if `manifest.json.gz` is present).
 */
export async function inspectTarGz(tarPath) {
  const absTar = path.resolve(tarPath);
  const pyCode = `
import gzip, hashlib, json, pathlib, sys, tarfile

p = pathlib.Path(sys.stdin.read().strip())
raw = p.read_bytes()
sha = hashlib.sha256(raw).hexdigest().lower()
gz_mtime_bytes = raw[4:8].hex() if len(raw) >= 8 else ""
gz_mtime_int = int.from_bytes(raw[4:8], "little") if len(raw) >= 8 else -1

members = []
manifest_json = None
with tarfile.open(p, mode="r:gz") as tf:
    for m in tf.getmembers():
        members.append({
            "name": m.name,
            "size": m.size,
            "mtime": m.mtime,
            "uid": m.uid,
            "gid": m.gid,
            "mode": m.mode,
            "modeOctal": oct(m.mode),
            "uname": m.uname,
            "gname": m.gname,
            "isreg": m.isreg(),
            "isdir": m.isdir(),
            "issym": m.issym(),
            "islnk": m.islnk(),
            "type": m.type.decode("latin1") if isinstance(m.type, bytes) else str(m.type),
        })
        if m.name == "manifest.json.gz" and m.isreg():
            fh = tf.extractfile(m)
            if fh is not None:
                manifest_json = json.loads(gzip.decompress(fh.read()).decode("utf-8"))

print(json.dumps({
    "path": str(p),
    "sha256": sha,
    "sizeBytes": len(raw),
    "gzipMtimeBytesHex": gz_mtime_bytes,
    "gzipMtimeInt": gz_mtime_int,
    "memberCount": len(members),
    "members": members,
    "memberNames": [m["name"] for m in members],
    "manifestJson": manifest_json,
}, ensure_ascii=False))
`;
  const res = await runPythonExpr(pyCode, { input: absTar, timeoutMs: 20000 });
  if (res.code !== 0 || !res.json) {
    throw new Error(`inspectTarGz(${absTar}) failed (code=${res.code}): ${res.stderr}`);
  }
  return res.json;
}

/**
 * Create an isolated `bin/` directory containing offline spy `git` and `gh` executables.
 * Supports configurable existing remote branches (e.g. `cdn-translations-v1`) and existing
 * GitHub Releases, logging EVERY invocation to a JSONL spy log without EVER contacting GitHub.
 */
export function createSpyGitAndGhBinDir(baseDir, opts = {}) {
  const binDir = path.join(baseDir, 'spy_bin');
  fs.mkdirSync(binDir, { recursive: true });

  const logFile = opts.logFile || path.join(baseDir, 'spy_git_gh_log.jsonl');
  const stateFile = path.join(baseDir, 'spy_git_gh_state.json');

  const initialState = {
    remoteBranches: Array.isArray(opts.remoteBranches)
      ? [...opts.remoteBranches]
      : ['main', 'cdn-translations-v1', 'production'],
    remoteTags: Array.isArray(opts.remoteTags) ? [...opts.remoteTags] : [],
    releases: Array.isArray(opts.existingReleases) ? [...opts.existingReleases] : [],
    ghApiFail: Boolean(opts.ghApiFail),
    gitLsRemoteFail: Boolean(opts.gitLsRemoteFail),
  };
  fs.writeFileSync(stateFile, JSON.stringify(initialState, null, 2), 'utf8');

  const gitSpyScript = `#!/usr/bin/env python3
import datetime, json, os, pathlib, sys

LOG_FILE = pathlib.Path(${JSON.stringify(logFile)})
STATE_FILE = pathlib.Path(${JSON.stringify(stateFile)})

argv = sys.argv[1:]
with LOG_FILE.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({
        "tool": "git",
        "argv": argv,
        "cwd": os.getcwd(),
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }, ensure_ascii=False) + "\\n")

state = json.loads(STATE_FILE.read_text("utf-8"))
branches = list(state.get("remoteBranches") or [])
tags = list(state.get("remoteTags") or [])
fake_sha = "3cc39b5c1234567890abcdef1234567890abcdef"

# Skip leading global git options like -C <dir>
i = 0
while i < len(argv) and argv[i].startswith("-"):
    if argv[i] in ("-C", "-c", "--git-dir", "--work-tree") and i + 1 < len(argv):
        i += 2
    else:
        i += 1
sub = argv[i] if i < len(argv) else ""
rest = argv[i + 1 :] if i < len(argv) else []

if sub == "ls-remote":
    if state.get("gitLsRemoteFail"):
        sys.stderr.write("fatal: simulated git ls-remote failure\\n")
        sys.exit(128)
    heads_only = "--heads" in rest or "-h" in rest
    tags_only = "--tags" in rest or "-t" in rest
    exit_code_mode = "--exit-code" in rest
    positional = []
    after_dd = False
    for a in rest:
        if not after_dd and a == "--":
            after_dd = True
            continue
        if after_dd or not a.startswith("-"):
            positional.append(a)
    # positional[0] is remote/url; positional[1:] are ref patterns
    patterns = positional[1:] if len(positional) > 1 else []

    candidates = []
    if not tags_only:
        for b in branches:
            candidates.append(f"refs/heads/{b}")
    if not heads_only:
        for t in tags:
            candidates.append(f"refs/tags/{t}")

    matched = []
    if not patterns:
        matched = candidates
    else:
        for ref in candidates:
            short = ref.split("/", 2)[-1]
            for pat in patterns:
                clean_pat = pat.rstrip("*")
                if ref == pat or short == pat or (pat.endswith("*") and (ref.startswith(clean_pat) or short.startswith(clean_pat))):
                    matched.append(ref)
                    break

    for ref in matched:
        print(f"{fake_sha}\\t{ref}")
    if exit_code_mode and not matched:
        sys.exit(2)
    sys.exit(0)

if sub == "show-ref":
    verify = "--verify" in rest
    quiet = "--quiet" in rest or "-q" in rest
    heads_only = "--heads" in rest
    tags_only = "--tags" in rest
    positional = [a for a in rest if not a.startswith("-")]
    all_refs = []
    if not tags_only:
        for b in branches:
            all_refs.append(f"refs/heads/{b}")
            all_refs.append(f"refs/remotes/origin/{b}")
    if not heads_only:
        for t in tags:
            all_refs.append(f"refs/tags/{t}")
    if verify:
        found = [r for r in positional if r in all_refs]
        if found:
            if not quiet:
                for r in found:
                    print(f"{fake_sha} {r}")
            sys.exit(0)
        sys.exit(1)
    matched = [r for r in all_refs if not positional or any(r.endswith(p) or r == p for p in positional)]
    if matched:
        if not quiet:
            for r in matched:
                print(f"{fake_sha} {r}")
        sys.exit(0)
    sys.exit(1)

if sub == "rev-parse":
    positional = [a for a in rest if not a.startswith("-")]
    if positional:
        target = positional[-1]
        for b in branches:
            if target in (b, f"refs/heads/{b}", f"origin/{b}", f"refs/remotes/origin/{b}"):
                print(fake_sha)
                sys.exit(0)
    sys.exit(1)

if sub == "remote":
    if "get-url" in rest:
        print("https://github.com/fabushiios/sarva-dharani-kosa.git")
        sys.exit(0)
    print("origin")
    sys.exit(0)

sys.exit(0)
`;

  const ghSpyScript = `#!/usr/bin/env python3
import datetime, json, os, pathlib, re, sys

LOG_FILE = pathlib.Path(${JSON.stringify(logFile)})
STATE_FILE = pathlib.Path(${JSON.stringify(stateFile)})

argv = sys.argv[1:]
with LOG_FILE.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({
        "tool": "gh",
        "argv": argv,
        "cwd": os.getcwd(),
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }, ensure_ascii=False) + "\\n")

state = json.loads(STATE_FILE.read_text("utf-8"))
branches = list(state.get("remoteBranches") or [])
releases = list(state.get("releases") or [])
fake_sha = "3cc39b5c1234567890abcdef1234567890abcdef"

if not argv:
    sys.exit(0)

cmd = argv[0]
rest = argv[1:]

if cmd == "api":
    if state.get("ghApiFail"):
        sys.stderr.write("gh: simulated API failure (HTTP 500)\\n")
        sys.exit(1)
    # Locate endpoint positional arg
    endpoint = ""
    skip_next = False
    for a in rest:
        if skip_next:
            skip_next = False
            continue
        if a in ("-X", "--method", "-H", "--header", "-q", "--jq", "-f", "-F", "--raw-field", "--field"):
            skip_next = True
            continue
        if not a.startswith("-"):
            endpoint = a.lstrip("/")
            break

    m_branch = re.search(r"/branches/([^/?#]+)$", endpoint)
    if m_branch:
        bname = m_branch.group(1)
        if bname in branches:
            print(json.dumps({"name": bname, "commit": {"sha": fake_sha}}))
            sys.exit(0)
        sys.stderr.write(f"gh: Branch not found: {bname} (HTTP 404)\\n")
        sys.exit(1)

    m_ref = re.search(r"/git/(?:ref|refs|matching-refs)/heads/([^/?#]+)$", endpoint)
    if m_ref:
        bname = m_ref.group(1)
        if "matching-refs" in endpoint:
            matches = [{"ref": f"refs/heads/{b}", "object": {"sha": fake_sha}} for b in branches if b == bname or b.startswith(bname)]
            print(json.dumps(matches))
            sys.exit(0)
        if bname in branches:
            print(json.dumps({"ref": f"refs/heads/{bname}", "object": {"sha": fake_sha}}))
            sys.exit(0)
        sys.stderr.write(f"gh: Not Found (HTTP 404)\\n")
        sys.exit(1)

    if endpoint.endswith("/branches") or "/branches?" in endpoint:
        print(json.dumps([{"name": b, "commit": {"sha": fake_sha}} for b in branches]))
        sys.exit(0)

    if endpoint.endswith("/git/refs/heads") or endpoint.endswith("/git/matching-refs/heads"):
        print(json.dumps([{"ref": f"refs/heads/{b}", "object": {"sha": fake_sha}} for b in branches]))
        sys.exit(0)

    sys.stderr.write(f"gh: Not Found: {endpoint} (HTTP 404)\\n")
    sys.exit(1)

if cmd == "release":
    sub = rest[0] if rest else ""
    sub_rest = rest[1:] if len(rest) > 1 else []
    tag = ""
    skip_val = False
    for a in sub_rest:
        if skip_val:
            skip_val = False
            continue
        if a in ("-R", "--repo", "--target", "--title", "--notes", "--notes-file", "-t", "-n", "-F"):
            skip_val = True
            continue
        if not a.startswith("-"):
            tag = a
            break

    if sub == "view":
        if tag and tag in releases:
            print(json.dumps({"tagName": tag, "url": f"https://github.com/fabushiios/sarva-dharani-kosa/releases/tag/{tag}"}))
            sys.exit(0)
        sys.stderr.write(f"release not found: {tag}\\n")
        sys.exit(1)

    if sub == "create":
        if tag and tag not in releases:
            releases.append(tag)
            state["releases"] = releases
            STATE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")
        print(f"https://github.com/fabushiios/sarva-dharani-kosa/releases/tag/{tag}")
        sys.exit(0)

    if sub == "upload":
        if tag and tag not in releases:
            sys.stderr.write(f"release not found for upload: {tag}\\n")
            sys.exit(1)
        print(f"Uploaded assets to {tag}")
        sys.exit(0)

    if sub == "list":
        print(json.dumps([{"tagName": r} for r in releases]))
        sys.exit(0)

sys.exit(0)
`;

  const gitPath = path.join(binDir, 'git');
  const ghPath = path.join(binDir, 'gh');
  fs.writeFileSync(gitPath, gitSpyScript, { encoding: 'utf8', mode: 0o755 });
  fs.writeFileSync(ghPath, ghSpyScript, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(gitPath, 0o755);
  fs.chmodSync(ghPath, 0o755);

  const readLog = () => {
    if (!fs.existsSync(logFile)) return [];
    return fs
      .readFileSync(logFile, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };

  return {
    binDir,
    logFile,
    stateFile,
    readLog,
    envWithPath(baseEnv = process.env) {
      return {
        ...baseEnv,
        PATH: `${binDir}${path.delimiter}${baseEnv.PATH || ''}`,
      };
    },
  };
}

/** Alias matching TEST_INFRA.md & Stage 1 naming contract. */
export const createFakeGhGitBin = createSpyGitAndGhBinDir;

/**
 * Create an offline bare git repository + working clone with real commits on the
 * specified branches (e.g. `['main', 'cdn-translations-v1']`), zero network calls.
 */
export async function createBareGitRepoWithBranches(
  baseDir,
  branches = ['main', 'cdn-translations-v1'],
) {
  const bareDir = path.join(baseDir, 'remote.git');
  const workDir = path.join(baseDir, 'work');
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Heirloom E2E',
    GIT_AUTHOR_EMAIL: 'e2e@sarvakosa.local',
    GIT_COMMITTER_NAME: 'Heirloom E2E',
    GIT_COMMITTER_EMAIL: 'e2e@sarvakosa.local',
  };

  const mustGit = async (args, cwd) => {
    const res = await runGit(args, { cwd, env: gitEnv });
    if (res.code !== 0) {
      throw new Error(`git ${args.join(' ')} failed (code=${res.code}): ${res.stderr}`);
    }
    return res;
  };

  await mustGit(['init', '--bare', bareDir], baseDir);
  await mustGit(['init', '-b', branches[0] || 'main'], workDir);
  await mustGit(['remote', 'add', 'origin', bareDir], workDir);

  for (let idx = 0; idx < branches.length; idx += 1) {
    const branch = branches[idx];
    if (idx === 0) {
      fs.writeFileSync(path.join(workDir, 'README.md'), `# ${branch}\n`, 'utf8');
      await mustGit(['add', 'README.md'], workDir);
      await mustGit(['commit', '-m', `init ${branch}`], workDir);
      await mustGit(['push', '-u', 'origin', branch], workDir);
    } else {
      await mustGit(['checkout', '--orphan', branch], workDir);
      await mustGit(['rm', '-rf', '.'], workDir);
      fs.writeFileSync(path.join(workDir, 'MARKER.txt'), `branch=${branch}\n`, 'utf8');
      await mustGit(['add', 'MARKER.txt'], workDir);
      await mustGit(['commit', '-m', `init orphan ${branch}`], workDir);
      await mustGit(['push', 'origin', branch], workDir);
    }
  }
  if (branches.length > 0) {
    await mustGit(['checkout', branches[0]], workDir);
  }

  return { bareDir, workDir, remoteUrl: bareDir };
}

/**
 * Create an offline stub `huggingface_hub` Python package that records every
 * `upload_folder`, `hf_hub_download`, `file_exists`, `list_repo_files`, `repo_info`,
 * and `create_repo` call to a JSONL log, enabling 100% offline testing of
 * `scripts/deploy-hf-and-cf.sh --sync-translations-only`.
 */
export function createStubHfHubPackage(baseDir, opts = {}) {
  const stubDir = path.join(baseDir, 'py_stubs');
  const pkgDir = path.join(stubDir, 'huggingface_hub');
  const uploadedSnapshotDir = path.join(baseDir, 'hf_uploaded_snapshot');
  fs.mkdirSync(pkgDir, { recursive: true });

  const logFile = opts.logFile || path.join(baseDir, 'stub_hf_hub_log.jsonl');
  const remoteManifestPath = path.join(stubDir, '_remote_manifest.json.gz');
  if (opts.remoteManifest) {
    writeGzipJson(remoteManifestPath, opts.remoteManifest);
  }

  const pyCode = `"""Offline stub huggingface_hub package for Heirloom E2E testing."""
from __future__ import annotations
import datetime, json, os, pathlib, shutil
from typing import Any

LOG_FILE = pathlib.Path(${JSON.stringify(logFile)})
REMOTE_MANIFEST = pathlib.Path(${JSON.stringify(remoteManifestPath)})
SNAPSHOT_DIR = pathlib.Path(${JSON.stringify(uploadedSnapshotDir)})
REPO_EXISTS = ${opts.repoExists === false ? 'False' : 'True'}
FAIL_UPLOAD = ${opts.failUpload ? 'True' : 'False'}

def _log(entry: dict[str, Any]) -> None:
    entry["ts"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with LOG_FILE.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\\n")

class HfApi:
    def __init__(self, token: str | None = None, **kwargs: Any) -> None:
        self.token = token

    def whoami(self) -> dict[str, Any]:
        _log({"method": "whoami"})
        return {"name": "bhrum108-e2e"}

    def file_exists(self, repo_id: str, filename: str, repo_type: str = "model", **kwargs: Any) -> bool:
        exists = filename == "translations/manifest.json.gz" and REMOTE_MANIFEST.is_file()
        _log({
            "method": "file_exists",
            "repo_id": repo_id,
            "filename": filename,
            "repo_type": repo_type,
            "result": exists,
        })
        return exists

    def hf_hub_download(
        self,
        repo_id: str,
        filename: str,
        repo_type: str = "model",
        cache_dir: str | None = None,
        local_dir: str | None = None,
        **kwargs: Any,
    ) -> str:
        _log({
            "method": "hf_hub_download",
            "repo_id": repo_id,
            "filename": filename,
            "repo_type": repo_type,
        })
        if filename == "translations/manifest.json.gz" and REMOTE_MANIFEST.is_file():
            dest_root = pathlib.Path(cache_dir or local_dir or REMOTE_MANIFEST.parent)
            dest_root.mkdir(parents=True, exist_ok=True)
            dest = dest_root / "manifest.json.gz"
            shutil.copy2(REMOTE_MANIFEST, dest)
            return str(dest)
        raise FileNotFoundError(f"Stub HF file not found: {repo_id}/{filename}")

    def list_repo_files(self, repo_id: str, repo_type: str = "model", **kwargs: Any) -> list[str]:
        files: list[str] = []
        if SNAPSHOT_DIR.is_dir():
            files = sorted(
                f"translations/{p.relative_to(SNAPSHOT_DIR).as_posix()}"
                for p in SNAPSHOT_DIR.rglob("*")
                if p.is_file()
            )
        elif REMOTE_MANIFEST.is_file():
            files = ["translations/manifest.json.gz"]
        _log({"method": "list_repo_files", "repo_id": repo_id, "repo_type": repo_type, "count": len(files)})
        return files

    def repo_info(self, repo_id: str, repo_type: str = "model", **kwargs: Any) -> dict[str, Any]:
        _log({"method": "repo_info", "repo_id": repo_id, "repo_type": repo_type})
        if not REPO_EXISTS:
            raise RuntimeError(f"Simulated missing repo: {repo_id}")
        return {"id": repo_id, "repo_type": repo_type}

    def create_repo(self, repo_id: str, repo_type: str = "model", **kwargs: Any) -> dict[str, Any]:
        _log({"method": "create_repo", "repo_id": repo_id, "repo_type": repo_type, "kwargs": kwargs})
        return {"id": repo_id, "repo_type": repo_type}

    def upload_folder(
        self,
        folder_path: str,
        path_in_repo: str = "",
        repo_id: str = "",
        repo_type: str = "model",
        commit_message: str = "",
        **kwargs: Any,
    ) -> dict[str, Any]:
        src = pathlib.Path(folder_path)
        uploaded_files = sorted(
            p.relative_to(src).as_posix()
            for p in src.rglob("*")
            if p.is_file()
        )
        if FAIL_UPLOAD:
            _log({
                "method": "upload_folder",
                "repo_id": repo_id,
                "repo_type": repo_type,
                "path_in_repo": path_in_repo,
                "error": "simulated_upload_failure",
            })
            raise RuntimeError("Simulated HF upload_folder failure")

        if SNAPSHOT_DIR.exists():
            shutil.rmtree(SNAPSHOT_DIR)
        shutil.copytree(src, SNAPSHOT_DIR)
        manifest_src = src / "manifest.json.gz"
        if manifest_src.is_file():
            shutil.copy2(manifest_src, REMOTE_MANIFEST)

        _log({
            "method": "upload_folder",
            "folder_path": str(src),
            "path_in_repo": path_in_repo,
            "repo_id": repo_id,
            "repo_type": repo_type,
            "commit_message": commit_message,
            "uploadedFiles": uploaded_files,
        })
        return {"ok": True, "uploadedCount": len(uploaded_files)}

def hf_hub_download(*args: Any, **kwargs: Any) -> str:
    return HfApi().hf_hub_download(*args, **kwargs)

def list_repo_files(*args: Any, **kwargs: Any) -> list[str]:
    return HfApi().list_repo_files(*args, **kwargs)
`;
  fs.writeFileSync(path.join(pkgDir, '__init__.py'), pyCode, 'utf8');

  const readLog = () => {
    if (!fs.existsSync(logFile)) return [];
    return fs
      .readFileSync(logFile, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };

  return {
    stubDir,
    logFile,
    uploadedSnapshotDir,
    readLog,
    envWithPythonPath(baseEnv = process.env) {
      const prev = baseEnv.PYTHONPATH || '';
      return {
        ...baseEnv,
        PYTHONPATH: prev ? `${stubDir}${path.delimiter}${prev}` : stubDir,
      };
    },
  };
}

/**
 * SemVer 2.0 `a >= b` comparison (supports optional leading `v`, prerelease tags, and build metadata).
 */
export function semverGte(a, b) {
  const parse = (raw) => {
    const clean = String(raw || '').trim().replace(/^[vV]/, '');
    const [withoutBuild] = clean.split('+');
    const dashIdx = withoutBuild.indexOf('-');
    const coreStr = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
    const preStr = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(coreStr);
    if (!m) {
      throw new Error(`Invalid semver string: ${JSON.stringify(raw)}`);
    }
    return {
      major: Number(m[1]),
      minor: Number(m[2]),
      patch: Number(m[3]),
      pre: preStr ? preStr.split('.') : [],
    };
  };

  const va = parse(a);
  const vb = parse(b);
  if (va.major !== vb.major) return va.major > vb.major;
  if (va.minor !== vb.minor) return va.minor > vb.minor;
  if (va.patch !== vb.patch) return va.patch > vb.patch;

  // Release without prerelease > release with prerelease
  if (va.pre.length === 0 && vb.pre.length === 0) return true;
  if (va.pre.length === 0) return true;
  if (vb.pre.length === 0) return false;

  const maxLen = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i >= va.pre.length) return false;
    if (i >= vb.pre.length) return true;
    const pa = va.pre[i];
    const pb = vb.pre[i];
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa) ? Number(pa) : null;
    const nb = /^\d+$/.test(pb) ? Number(pb) : null;
    if (na !== null && nb !== null) return na > nb;
    if (na !== null) return false;
    if (nb !== null) return true;
    return pa > pb;
  }
  return true;
}
