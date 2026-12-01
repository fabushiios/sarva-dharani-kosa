/**
 * Node ESM JSON-RPC client for the pooled Python Playwright headless Chromium worker.
 *
 * Manages single persistent browser lifecycle, per-call timeouts, clean recovery
 * on unexpected worker exit, and deterministic shutdown without leaked processes.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.join(__dirname, 'playwright_worker.py');

export class PlaywrightClient {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.readyPromise = null;
    this.stderrBuf = [];
  }

  async ensureStarted() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null && this.readyPromise) {
      await this.readyPromise;
      return;
    }

    this.stderrBuf = [];
    const proc = spawn('python3', [WORKER_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });
    this.proc = proc;

    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
    this.rl = rl;

    proc.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8').trim();
      if (txt) {
        this.stderrBuf.push(txt);
        if (this.stderrBuf.length > 20) this.stderrBuf.shift();
      }
    });

    let resolveReady;
    let rejectReady;
    this.readyPromise = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    const readyTimer = setTimeout(() => {
      try {
        rl.close();
      } catch {}
      try {
        proc.stdin?.end();
      } catch {}
      if (proc.exitCode === null) {
        this._killTree(proc, 'SIGKILL');
      }
      if (this.proc === proc) {
        this.proc = null;
        this.rl = null;
        this.readyPromise = null;
      }
      rejectReady(new Error(`Playwright worker failed to become ready within 20s. stderr: ${this.stderrBuf.join(' | ')}`));
    }, 20000);

    let gotReady = false;

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }

      if (!gotReady && msg.ready) {
        gotReady = true;
        clearTimeout(readyTimer);
        resolveReady();
        return;
      }

      const id = msg.id;
      if (id != null && this.pending.has(id)) {
        const entry = this.pending.get(id);
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    });

    proc.on('exit', (code, signal) => {
      clearTimeout(readyTimer);
      if (!gotReady) {
        rejectReady(
          new Error(`Playwright worker exited before ready (code=${code}, signal=${signal}). stderr: ${this.stderrBuf.join(' | ')}`),
        );
      }
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`Playwright worker exited unexpectedly (code=${code}, signal=${signal})`));
      }
      this.pending.clear();
      this.proc = null;
      this.rl = null;
      this.readyPromise = null;
    });

    await this.readyPromise;
  }

  async call(cmd, params = {}, timeoutMs = 30000) {
    await this.ensureStarted();
    const id = this.nextId++;
    const payload = JSON.stringify({ id, cmd, params }) + '\n';

    const resp = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Playwright RPC '${cmd}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });

    if (resp.ok === false) {
      throw new Error(resp.error || `Playwright command '${cmd}' failed`);
    }
    return resp;
  }

  async withContext(options, fn) {
    await this.call('new_context', options || {}, 15000);
    try {
      return await fn(this);
    } finally {
      try {
        if (this.proc && this.proc.exitCode === null) {
          await this.call('close_context', {}, 5000);
        }
      } catch {
        // Best effort context close; if worker died, force restart on next test
        await this.forceKill();
      }
    }
  }

  _killTree(proc, sig) {
    if (!proc || !proc.pid) return;
    try {
      process.kill(-proc.pid, sig);
    } catch {
      try {
        proc.kill(sig);
      } catch {}
    }
  }

  async forceKill() {
    const proc = this.proc;
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Playwright worker was force-killed'));
    }
    this.pending.clear();
    if (!proc) return;
    try {
      this.rl?.close();
    } catch {}
    try {
      proc.stdin?.end();
    } catch {}
    if (proc.exitCode === null) {
      this._killTree(proc, 'SIGKILL');
    }
    this.proc = null;
    this.rl = null;
    this.readyPromise = null;
  }

  async shutdown() {
    const proc = this.proc;
    if (!proc || proc.exitCode !== null) {
      this.proc = null;
      this.rl = null;
      this.readyPromise = null;
      return;
    }

    try {
      await Promise.race([
        this.call('shutdown', {}, 2000),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    } catch {
      // Fall through to SIGTERM/SIGKILL
    }

    try {
      proc.stdin?.end();
    } catch {}

    if (proc.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    if (proc.exitCode === null) {
      this._killTree(proc, 'SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    if (proc.exitCode === null) {
      this._killTree(proc, 'SIGKILL');
    }

    try {
      this.rl?.close();
    } catch {}
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Playwright worker shut down'));
    }
    this.proc = null;
    this.rl = null;
    this.readyPromise = null;
    this.pending.clear();
  }
}
