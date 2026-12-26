import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { handleRequest as handleSaasProxyRequest } from '../workers/cn-saas-proxy/src/index.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/cf-setup-saas-preferred.sh');
const SYNC_ASSETS_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/sync-parent-worker-assets.sh');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/cf-preferred-domain-setup.yml');
const PROD_WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/deploy-cloudflare-prod.yml');
const ASSETS_TOML_PATH = path.join(REPO_ROOT, 'workers/cn-saas-proxy/wrangler.parent-zone-assets.toml');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function createMockDistDir(parentDir, { includeBeacon = true, omitSitemap = false } = {}) {
  const distDir = path.join(parentDir, 'mock-dist');
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  const beacon = includeBeacon
    ? `<script defer type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"0123456789abcdef0123456789abcdef"}'></script>`
    : '';
  fs.writeFileSync(
    path.join(distDir, 'index.html'),
    `<!doctype html><html><head><title>梵音宝典</title></head><body><div id="root"></div>${beacon}</body></html>`
  );
  fs.writeFileSync(path.join(distDir, '_headers'), '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n');
  fs.writeFileSync(path.join(distDir, 'robots.txt'), 'User-agent: *\nAllow: /\n');
  if (!omitSitemap) {
    fs.writeFileSync(path.join(distDir, 'sitemap.xml'), '<?xml version="1.0"?><urlset></urlset>\n');
  }
  fs.writeFileSync(path.join(distDir, 'assets', 'app.js'), 'console.log("ok");\n');
  return distDir;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function createMockCloudflareServer(options = {}) {
  const zoneId = options.zoneId || 'zone-371080';
  const zoneName = options.zoneName || '371080.xyz';
  const initialSettings = options.settings || [
    { id: 'ech', value: 'on' },
    { id: 'http3', value: 'on' },
    { id: '0rtt', value: 'on' },
    { id: 'min_tls_version', value: '1.0' },
    { id: 'always_use_https', value: 'off' },
  ];
  const state = {
    settings: structuredClone(initialSettings),
    dnsRecords: structuredClone(options.dnsRecords || []),
    workerRoutes: structuredClone(options.workerRoutes || []),
    redirectRulesetMode: options.redirectRulesetMode || (options.redirectRules ? 'exists' : 'not-found'),
    redirectRules: structuredClone(options.redirectRules || []),
    fallbackOrigin: options.fallbackOrigin || null,
    customHostnames: structuredClone(options.customHostnames || []),
    dcvUuid: options.dcvUuid || 'mock-dcv-uuid-1234',
  };
  const requests = [];
  let idSeq = 1;

  const server = http.createServer(async (req, res) => {
    const rawBody = await readBody(req);
    let parsedBody = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const method = (req.method || 'GET').toUpperCase();
    requests.push({
      method,
      pathname: urlObj.pathname,
      search: urlObj.search,
      url: req.url,
      body: parsedBody,
    });

    const json = (statusCode, payload) => {
      res.writeHead(statusCode, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    const p = urlObj.pathname;

    if (method === 'GET' && p === '/client/v4/zones') {
      const wanted = urlObj.searchParams.get('name');
      if (wanted === zoneName) {
        return json(200, {
          success: true,
          result: [{ id: zoneId, name: zoneName, plan: { name: 'Free Website' } }],
        });
      }
      return json(200, { success: true, result: [] });
    }

    if (method === 'GET' && p === `/client/v4/zones/${zoneId}/settings`) {
      return json(200, { success: true, result: state.settings });
    }

    if (method === 'PATCH' && p === `/client/v4/zones/${zoneId}/settings`) {
      const items = Array.isArray(parsedBody?.items) ? parsedBody.items : [];
      for (const item of items) {
        const existing = state.settings.find((s) => s.id === item.id);
        if (existing) existing.value = item.value;
        else state.settings.push({ id: item.id, value: item.value });
      }
      return json(200, { success: true, result: state.settings });
    }

    if (method === 'GET' && p === `/client/v4/zones/${zoneId}/dns_records`) {
      const name = urlObj.searchParams.get('name');
      const matched = name ? state.dnsRecords.filter((r) => r.name === name) : state.dnsRecords;
      return json(200, { success: true, result: matched });
    }

    if (method === 'POST' && p === `/client/v4/zones/${zoneId}/dns_records`) {
      const rec = { id: `dns-${idSeq++}`, ...parsedBody };
      state.dnsRecords.push(rec);
      return json(200, { success: true, result: rec });
    }

    if (method === 'PUT' && p.startsWith(`/client/v4/zones/${zoneId}/dns_records/`)) {
      const id = p.split('/').pop();
      const idx = state.dnsRecords.findIndex((r) => r.id === id);
      const updated = { id, ...parsedBody };
      if (idx >= 0) state.dnsRecords[idx] = updated;
      else state.dnsRecords.push(updated);
      return json(200, { success: true, result: updated });
    }

    if (method === 'GET' && p === `/client/v4/zones/${zoneId}/workers/routes`) {
      return json(200, { success: true, result: state.workerRoutes });
    }

    if (method === 'POST' && p === `/client/v4/zones/${zoneId}/workers/routes`) {
      const route = { id: `route-${idSeq++}`, pattern: parsedBody.pattern };
      if (parsedBody.script) route.script = parsedBody.script;
      state.workerRoutes.push(route);
      return json(200, { success: true, result: route });
    }

    if (method === 'PUT' && p.startsWith(`/client/v4/zones/${zoneId}/workers/routes/`)) {
      const id = p.split('/').pop();
      const route = { id, pattern: parsedBody.pattern };
      if (parsedBody.script) route.script = parsedBody.script;
      const idx = state.workerRoutes.findIndex((r) => r.id === id);
      if (idx >= 0) state.workerRoutes[idx] = route;
      else state.workerRoutes.push(route);
      return json(200, { success: true, result: route });
    }

    if (
      method === 'GET' &&
      p === `/client/v4/zones/${zoneId}/rulesets/phases/http_request_dynamic_redirect/entrypoint`
    ) {
      if (state.redirectRulesetMode === 'permission-denied') {
        return json(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      }
      if (state.redirectRulesetMode === 'not-found') {
        return json(404, {
          success: false,
          errors: [{ code: 10003, message: 'could not find entrypoint ruleset' }],
        });
      }
      return json(200, {
        success: true,
        result: {
          id: 'rs-redirect-entrypoint',
          phase: 'http_request_dynamic_redirect',
          kind: 'zone',
          rules: state.redirectRules,
        },
      });
    }

    if (
      method === 'PUT' &&
      p === `/client/v4/zones/${zoneId}/rulesets/phases/http_request_dynamic_redirect/entrypoint`
    ) {
      if (state.redirectRulesetMode === 'permission-denied') {
        return json(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      }
      const nextRules = Array.isArray(parsedBody?.rules)
        ? parsedBody.rules.map((r, idx) => ({
            id: r.id || `rule-${idSeq++}-${idx}`,
            version: '1',
            last_updated: '2026-12-25T00:00:00Z',
            ...r,
          }))
        : [];
      state.redirectRules = nextRules;
      state.redirectRulesetMode = 'exists';
      return json(200, {
        success: true,
        result: {
          id: 'rs-redirect-entrypoint',
          phase: 'http_request_dynamic_redirect',
          kind: 'zone',
          rules: state.redirectRules,
        },
      });
    }

    if (method === 'GET' && p === `/client/v4/zones/${zoneId}/custom_hostnames/fallback_origin`) {
      if (!state.fallbackOrigin) {
        return json(404, { success: false, errors: [{ code: 1414, message: 'not set' }] });
      }
      return json(200, { success: true, result: state.fallbackOrigin });
    }

    if (method === 'PUT' && p === `/client/v4/zones/${zoneId}/custom_hostnames/fallback_origin`) {
      state.fallbackOrigin = { origin: parsedBody.origin, status: 'active' };
      return json(200, { success: true, result: state.fallbackOrigin });
    }

    if (method === 'GET' && p === `/client/v4/zones/${zoneId}/dcv_delegation/uuid`) {
      return json(200, { success: true, result: { uuid: state.dcvUuid } });
    }

    if (method === 'GET' && p === `/client/v4/zones/${zoneId}/custom_hostnames`) {
      const hostname = urlObj.searchParams.get('hostname');
      const matched = hostname
        ? state.customHostnames.filter((ch) => ch.hostname === hostname)
        : state.customHostnames;
      return json(200, { success: true, result: matched });
    }

    if (method === 'POST' && p === `/client/v4/zones/${zoneId}/custom_hostnames`) {
      const ch = {
        id: `ch-${idSeq++}`,
        hostname: parsedBody.hostname,
        status: 'pending',
        ssl: {
          status: 'pending_validation',
          method: parsedBody.ssl?.method || 'txt',
          validation_records: [],
        },
        ownership_verification: {
          type: 'txt',
          name: `_cf-custom-hostname.${parsedBody.hostname}`,
          value: `mock-txt-${parsedBody.hostname}`,
        },
      };
      state.customHostnames.push(ch);
      return json(200, { success: true, result: ch });
    }

    return json(404, { success: false, errors: [{ message: `Unhandled mock route: ${method} ${p}` }] });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}/client/v4`,
    requests,
    state,
    mutatingRequests: () => requests.filter((r) => MUTATING_METHODS.has(r.method)),
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

function createFakeNpxBin(tmpDir, { failOnCall = false } = {}) {
  const binDir = path.join(tmpDir, 'fake-bin');
  const logFile = path.join(tmpDir, 'npx-calls.log');
  fs.mkdirSync(binDir, { recursive: true });
  const npxPath = path.join(binDir, 'npx');
  const script = `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${logFile}"
${failOnCall ? 'echo "FAKE_NPX_FORBIDDEN_IN_DRY_RUN" >&2; exit 88' : 'exit 0'}
`;
  fs.writeFileSync(npxPath, script, { mode: 0o755 });
  return {
    binDir,
    logFile,
    readCalls: () =>
      fs.existsSync(logFile)
        ? fs
            .readFileSync(logFile, 'utf8')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
        : [],
  };
}

async function runSetupScript({ args, baseUrl, tmpDir, failOnNpx = false, extraEnv = {} }) {
  const fakeNpx = createFakeNpxBin(tmpDir, { failOnCall: failOnNpx });
  const jsonOut = path.join(tmpDir, 'saas-setup.json');
  const finalArgs = [SCRIPT_PATH, ...args, '--json-out', jsonOut];
  const env = {
    PATH: `${fakeNpx.binDir}:${process.env.PATH || '/usr/bin:/bin'}`,
    HOME: tmpDir,
    CLOUDFLARE_API_BASE: baseUrl,
    CLOUDFLARE_ZONE_API_TOKEN: 'mock-test-token-not-a-secret',
    CLOUDFLARE_API_TOKEN: 'mock-test-token-not-a-secret',
    CLOUDFLARE_ACCOUNT_ID: 'mock-account-id',
    ...extraEnv,
  };

  try {
    const { stdout, stderr } = await execFileAsync('bash', finalArgs, {
      cwd: REPO_ROOT,
      env,
      timeout: 15000,
    });
    const jsonData = fs.existsSync(jsonOut) ? JSON.parse(fs.readFileSync(jsonOut, 'utf8')) : null;
    return {
      exitCode: 0,
      stdout,
      stderr,
      jsonData,
      npxCalls: fakeNpx.readCalls(),
    };
  } catch (err) {
    const jsonData = fs.existsSync(jsonOut) ? JSON.parse(fs.readFileSync(jsonOut, 'utf8')) : null;
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || '',
      jsonData,
      npxCalls: fakeNpx.readCalls(),
    };
  }
}

test('apex-hybrid --dry-run --deploy-worker performs zero mutating requests, zero wrangler deploys, and preserves reused parent zone settings by default', async () => {
  const mock = await createMockCloudflareServer({ zoneName: '371080.xyz', zoneId: 'zone-371080' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-dryrun-default-'));
  try {
    const res = await runSetupScript({
      args: ['--architecture', 'apex-hybrid', '--zone-name', '371080.xyz', '--dry-run', '--deploy-worker'],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });

    assert.equal(res.exitCode, 0, `Unexpected failure: ${res.stderr}\n${res.stdout}`);
    assert.deepEqual(mock.mutatingRequests(), [], 'Dry-run must emit ZERO mutating API requests');
    assert.deepEqual(res.npxCalls, [], 'Dry-run must NEVER invoke npx/wrangler');

    assert.match(res.stdout, /http3=on/);
    assert.match(res.stdout, /min_tls_version=1\.0/);
    assert.match(res.stdout, /保留父 Zone \(371080\.xyz\) 已有全区设置/);

    assert.ok(res.jsonData, 'Expected saas-setup.json to be written');
    assert.equal(res.jsonData.architecture, 'apex-hybrid');
    assert.equal(res.jsonData.dry_run, true);
    assert.equal(res.jsonData.deploy_worker, true);
    assert.equal(res.jsonData.exclude_parent_site, true, 'apex-hybrid must default exclude_parent_site=true');
    assert.equal(res.jsonData.modify_zone_settings, false, 'modify_zone_settings must default to false');
    assert.equal(res.jsonData.zone_settings_action, 'preserved');

    assert.deepEqual(res.jsonData.planned_worker_routes, [
      { pattern: '371080.xyz/*', script: null, action: 'dry-run-create' },
      { pattern: '*.371080.xyz/*', script: null, action: 'dry-run-create' },
      { pattern: 'fallback.371080.xyz/*', script: 'sarvakosa-apex-saas-proxy', action: 'dry-run-create' },
      { pattern: '*/*', script: 'sarvakosa-apex-saas-proxy', action: 'dry-run-create' },
    ]);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('apex-hybrid --dry-run --deploy-worker blocks PUT updates on existing conflicting worker routes without mutating Cloudflare', async () => {
  const mock = await createMockCloudflareServer({
    zoneName: '371080.xyz',
    zoneId: 'zone-371080',
    workerRoutes: [
      { id: 'route-existing-apex', pattern: '371080.xyz/*' },
      { id: 'route-existing-wild', pattern: '*/*', script: 'legacy-other-worker' },
    ],
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-dryrun-update-'));
  try {
    const res = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--dry-run',
        '--deploy-worker',
        '--exclude-parent-site',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });

    assert.equal(res.exitCode, 0, `Unexpected failure: ${res.stderr}\n${res.stdout}`);
    assert.deepEqual(mock.mutatingRequests(), [], 'Dry-run update path must emit ZERO mutating API requests');
    assert.deepEqual(res.npxCalls, [], 'Dry-run update path must NEVER invoke npx/wrangler');

    assert.match(res.stdout, /\[dry-run\] 将 PUT \/zones\/zone-371080\/workers\/routes\/route-existing-wild/);
    assert.deepEqual(res.jsonData.planned_worker_routes, [
      { pattern: '371080.xyz/*', script: null, action: 'unchanged' },
      { pattern: '*.371080.xyz/*', script: null, action: 'dry-run-create' },
      { pattern: 'fallback.371080.xyz/*', script: 'sarvakosa-apex-saas-proxy', action: 'dry-run-create' },
      { pattern: '*/*', script: 'sarvakosa-apex-saas-proxy', action: 'dry-run-update' },
    ]);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('apex-hybrid --apply --deploy-worker against local mock preserves parent zone settings (0 PATCH /settings) and binds parent bypass routes before */*', async () => {
  const mock = await createMockCloudflareServer({ zoneName: '371080.xyz', zoneId: 'zone-371080' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-apply-mock-'));
  try {
    const res = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--apply',
        '--deploy-worker',
        '--exclude-parent-site',
        '--preserve-zone-settings',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: false,
    });

    assert.equal(res.exitCode, 0, `Unexpected failure: ${res.stderr}\n${res.stdout}`);

    const settingsPatches = mock.requests.filter(
      (r) => r.method === 'PATCH' && r.pathname === '/client/v4/zones/zone-371080/settings'
    );
    assert.equal(settingsPatches.length, 0, 'Reused parent site apply must NEVER PATCH /settings');

    const http3Setting = mock.state.settings.find((s) => s.id === 'http3');
    const minTlsSetting = mock.state.settings.find((s) => s.id === 'min_tls_version');
    assert.equal(http3Setting?.value, 'on', 'Parent site http3 must stay on');
    assert.equal(minTlsSetting?.value, '1.0', 'Parent site min_tls_version must stay 1.0');

    assert.equal(res.npxCalls.length, 1, 'Apply with --deploy-worker should invoke wrangler deploy once');
    assert.match(res.npxCalls[0], /--yes wrangler deploy --config workers\/cn-saas-proxy\/wrangler\.parent-zone\.toml/);
    assert.match(res.npxCalls[0], /FALLBACK_HOST:fallback\.371080\.xyz/);

    const routeCreates = mock.requests.filter(
      (r) => r.method === 'POST' && r.pathname === '/client/v4/zones/zone-371080/workers/routes'
    );
    assert.deepEqual(
      routeCreates.map((r) => r.body),
      [
        { pattern: '371080.xyz/*' },
        { pattern: '*.371080.xyz/*' },
        { pattern: 'fallback.371080.xyz/*', script: 'sarvakosa-apex-saas-proxy' },
        { pattern: '*/*', script: 'sarvakosa-apex-saas-proxy' },
      ],
      'Parent bypass routes MUST be created before wildcard */* to avoid hijacking live parent traffic'
    );

    assert.equal(mock.state.fallbackOrigin?.origin, 'fallback.371080.xyz');
    assert.deepEqual(
      mock.state.customHostnames.map((c) => c.hostname),
      ['sarvakosa.com', 'www.sarvakosa.com']
    );
    assert.equal(res.jsonData.zone_settings_action, 'preserved');
    assert.equal(res.jsonData.dry_run, false);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('apex-hybrid --apply --no-exclude-parent-site still preserves parent zone settings unless --modify-zone-settings is explicitly passed', async () => {
  const mock = await createMockCloudflareServer({ zoneName: '371080.xyz', zoneId: 'zone-371080' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-apply-noexclude-'));
  try {
    const res = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--apply',
        '--no-exclude-parent-site',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });

    assert.equal(res.exitCode, 0, `Unexpected failure: ${res.stderr}\n${res.stdout}`);
    const settingsPatches = mock.requests.filter(
      (r) => r.method === 'PATCH' && r.pathname === '/client/v4/zones/zone-371080/settings'
    );
    assert.equal(settingsPatches.length, 0, 'Must not PATCH zone settings without explicit --modify-zone-settings');
    assert.equal(res.jsonData.zone_settings_action, 'preserved');
    assert.equal(res.jsonData.exclude_parent_site, false);
    assert.equal(res.jsonData.modify_zone_settings, false);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('conflict guard rejects --modify-zone-settings when reusing parent site (both default and explicit --exclude-parent-site) with exit 2 and zero HTTP calls', async () => {
  const mock = await createMockCloudflareServer({ zoneName: '371080.xyz', zoneId: 'zone-371080' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-conflict-'));
  try {
    const resDefault = await runSetupScript({
      args: ['--architecture', 'apex-hybrid', '--zone-name', '371080.xyz', '--dry-run', '--modify-zone-settings'],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(resDefault.exitCode, 2);
    assert.match(resDefault.stderr, /冲突参数/);
    assert.equal(mock.requests.length, 0, 'Conflict guard must reject before making any HTTP call');

    const resExplicit = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--apply',
        '--exclude-parent-site',
        '--modify-zone-settings',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(resExplicit.exitCode, 2);
    assert.match(resExplicit.stderr, /冲突参数/);
    assert.equal(mock.requests.length, 0, 'Conflict guard must reject before making any HTTP call');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('explicit dedicated empty relay opt-in (--no-exclude-parent-site --modify-zone-settings) respects dry-run and patches only in apply', async () => {
  const mock = await createMockCloudflareServer({ zoneName: 'relay-empty.xyz', zoneId: 'zone-relay' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-optin-patch-'));
  try {
    const dryRes = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        'relay-empty.xyz',
        '--dry-run',
        '--no-exclude-parent-site',
        '--modify-zone-settings',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(dryRes.exitCode, 0, `Dry-run failed: ${dryRes.stderr}`);
    assert.deepEqual(mock.mutatingRequests(), [], 'Opt-in dry-run must still emit ZERO mutating API requests');
    assert.equal(dryRes.jsonData.zone_settings_action, 'dry-run-patch');

    const applyRes = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        'relay-empty.xyz',
        '--apply',
        '--no-exclude-parent-site',
        '--modify-zone-settings',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(applyRes.exitCode, 0, `Apply failed: ${applyRes.stderr}`);
    const settingsPatches = mock.requests.filter(
      (r) => r.method === 'PATCH' && r.pathname === '/client/v4/zones/zone-relay/settings'
    );
    assert.equal(settingsPatches.length, 1, 'Explicit opt-in apply should send exactly one PATCH /settings');
    assert.equal(applyRes.jsonData.zone_settings_action, 'patched');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('central Layer-1 dry-run guards in cf_api() and run_wrangler_deploy() exit 99 on any write attempt when DRY_RUN=1', async () => {
  const mock = await createMockCloudflareServer({ zoneName: '371080.xyz', zoneId: 'zone-371080' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-layer1-guard-'));
  try {
    const scriptText = fs.readFileSync(SCRIPT_PATH, 'utf8');
    const cfApiMatch = scriptText.match(/cf_api\(\) \{[\s\S]*?\n\}/);
    const wranglerMatch = scriptText.match(/run_wrangler_deploy\(\) \{[\s\S]*?\n\}/);
    assert.ok(cfApiMatch, 'Expected cf_api() definition in script');
    assert.ok(wranglerMatch, 'Expected run_wrangler_deploy() definition in script');

    const fakeNpx = createFakeNpxBin(tmpDir, { failOnCall: true });
    const harnessEnv = {
      PATH: `${fakeNpx.binDir}:${process.env.PATH || '/usr/bin:/bin'}`,
      CLOUDFLARE_API_BASE: mock.baseUrl,
    };

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'put']) {
      const cmd = `set -euo pipefail
DRY_RUN=1
AUTH_ARGS=(-H "Authorization: Bearer mock")
${cfApiMatch[0]}
cf_api "${method}" "/zones/zone-371080/workers/routes" '{"pattern":"*/*"}'
`;
      let exitCode = 0;
      let stderr = '';
      try {
        await execFileAsync('bash', ['-c', cmd], { env: harnessEnv });
      } catch (err) {
        exitCode = err.code;
        stderr = err.stderr || '';
      }
      assert.equal(exitCode, 99, `cf_api(${method}) with DRY_RUN=1 must exit 99`);
      assert.match(stderr, /\[dry-run guard\] Refusing mutating Cloudflare API request/);
    }

    const wranglerCmd = `set -euo pipefail
DRY_RUN=1
${wranglerMatch[0]}
run_wrangler_deploy --config workers/cn-saas-proxy/wrangler.parent-zone.toml
`;
    let wExitCode = 0;
    let wStderr = '';
    try {
      await execFileAsync('bash', ['-c', wranglerCmd], { env: harnessEnv });
    } catch (err) {
      wExitCode = err.code;
      wStderr = err.stderr || '';
    }
    assert.equal(wExitCode, 99, 'run_wrangler_deploy with DRY_RUN=1 must exit 99');
    assert.match(wStderr, /\[dry-run guard\] Refusing wrangler deploy while DRY_RUN=1/);
    assert.equal(mock.requests.length, 0, 'Layer-1 guard must block before issuing any HTTP request');
    assert.deepEqual(fakeNpx.readCalls(), [], 'Layer-1 guard must block before invoking npx');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cn-subdomain --dry-run --deploy-worker emits zero mutating API requests and zero wrangler deploys', async () => {
  const mock = await createMockCloudflareServer({ zoneName: 'sarvakosa.com', zoneId: 'zone-sarva' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-cnsub-dryrun-'));
  try {
    const res = await runSetupScript({
      args: ['--architecture', 'cn-subdomain', '--zone-name', 'sarvakosa.com', '--dry-run', '--deploy-worker'],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(res.exitCode, 0, `Unexpected failure: ${res.stderr}`);
    assert.deepEqual(mock.mutatingRequests(), [], 'cn-subdomain dry-run must emit ZERO mutating API requests');
    assert.deepEqual(res.npxCalls, [], 'cn-subdomain dry-run must NEVER invoke npx/wrangler');
    assert.equal(res.jsonData.architecture, 'cn-subdomain');
    assert.equal(res.jsonData.dry_run, true);
    assert.equal(res.jsonData.zone_settings_action, 'skipped');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('workflow defaults protect reused active parent sites and wire Plan A static assets + redirect rules + lockstep prod sync', () => {
  const wf = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  assert.match(wf, /exclude_parent_site:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*true/);
  assert.match(wf, /modify_zone_settings:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*false/);
  assert.match(wf, /deploy_static_assets:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*true/);
  assert.match(wf, /sync_redirect_rules:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*true/);
  assert.match(wf, /if:\s*inputs\.action == 'provision-saas-apply' && inputs\.architecture == 'apex-hybrid' && inputs\.deploy_worker && inputs\.deploy_static_assets/);
  assert.match(wf, /ARGS\+=\(--preserve-zone-settings\)/);
  assert.match(wf, /ARGS\+=\(--dry-run\)/);
  assert.match(wf, /ARGS\+=\(--with-static-assets --assets-dir dist\)/);
  assert.match(wf, /ARGS\+=\(--sync-redirect-rules\)/);
  assert.match(wf, /tests\/cf-setup-saas-preferred\.test\.mjs/);

  const prodWf = fs.readFileSync(PROD_WORKFLOW_PATH, 'utf8');
  assert.match(prodWf, /CF_WEB_ANALYTICS_TOKEN:\s*\$\{\{\s*vars\.CF_WEB_ANALYTICS_TOKEN\s*\}\}/);
  assert.match(prodWf, /CF_SAAS_ZONE_NAME:\s*\$\{\{\s*vars\.CF_SAAS_ZONE_NAME\s*\}\}/);
  assert.match(prodWf, /CF_SAAS_ACCOUNT_ID:\s*\$\{\{\s*secrets\.CF_SAAS_ACCOUNT_ID\s*\}\}/);
  assert.match(prodWf, /CF_SAAS_API_TOKEN:\s*\$\{\{\s*secrets\.CF_SAAS_API_TOKEN\s*\}\}/);
  assert.match(prodWf, /RETIRE_CN_REDIRECT:\s*\$\{\{\s*vars\.RETIRE_CN_REDIRECT\s*\}\}/);
});

test('apex-hybrid --dry-run --deploy-worker --with-static-assets --sync-redirect-rules plans zero-quota assets & isolated redirects with zero writes', async () => {
  const existingParentRule = {
    id: 'parent-rule-1',
    ref: 'parent_371080_legacy_blog',
    version: '4',
    last_updated: '2026-01-01T00:00:00Z',
    description: 'Parent site own redirect',
    enabled: true,
    expression: '(http.host eq "371080.xyz") and starts_with(http.request.uri.path, "/old/")',
    action: 'redirect',
    action_parameters: {
      from_value: {
        target_url: { value: 'https://371080.xyz/new/' },
        status_code: 301,
      },
    },
  };
  const mock = await createMockCloudflareServer({
    zoneName: '371080.xyz',
    zoneId: 'zone-371080',
    redirectRules: [existingParentRule],
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-plan-a-dryrun-'));
  try {
    const res = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--dry-run',
        '--deploy-worker',
        '--with-static-assets',
        '--sync-redirect-rules',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });

    assert.equal(res.exitCode, 0, `Unexpected failure: ${res.stderr}\n${res.stdout}`);
    assert.deepEqual(mock.mutatingRequests(), [], 'Plan A dry-run must emit ZERO mutating API requests');
    assert.deepEqual(res.npxCalls, [], 'Plan A dry-run must NEVER invoke npx/wrangler');

    assert.equal(res.jsonData.static_assets_mode, true);
    assert.equal(res.jsonData.wrangler_config, 'workers/cn-saas-proxy/wrangler.parent-zone-assets.toml');
    assert.equal(res.jsonData.sync_redirect_rules, true);
    assert.equal(res.jsonData.redirect_rules_action, 'dry-run-update-ruleset');
    assert.equal(res.jsonData.preserved_redirect_rules_count, 1);
    assert.equal(res.jsonData.planned_redirect_rules.length, 2);
    assert.equal(res.jsonData.zone_settings_action, 'preserved');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('apex-hybrid --apply --deploy-worker --with-static-assets deploys static assets, preserves existing parent redirect rules first, and is idempotent on re-run', async () => {
  const existingParentRule = {
    id: 'parent-rule-1',
    ref: 'parent_371080_own_rule',
    version: '7',
    last_updated: '2026-02-01T00:00:00Z',
    description: 'Keep 371080.xyz own redirect intact',
    enabled: true,
    expression: '(http.host eq "371080.xyz") and (http.request.uri.path eq "/legacy")',
    action: 'redirect',
    action_parameters: {
      from_value: {
        target_url: { value: 'https://371080.xyz/' },
        status_code: 302,
      },
    },
  };
  const mock = await createMockCloudflareServer({
    zoneName: '371080.xyz',
    zoneId: 'zone-371080',
    redirectRules: [existingParentRule],
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-plan-a-apply-'));
  const mockDist = createMockDistDir(tmpDir, { includeBeacon: true });
  try {
    const first = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--apply',
        '--deploy-worker',
        '--with-static-assets',
        '--assets-dir',
        mockDist,
        '--sync-redirect-rules',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: false,
    });

    assert.equal(first.exitCode, 0, `First apply failed: ${first.stderr}\n${first.stdout}`);
    const settingsPatches = mock.requests.filter(
      (r) => r.method === 'PATCH' && r.pathname === '/client/v4/zones/zone-371080/settings'
    );
    assert.equal(settingsPatches.length, 0, 'Plan A apply must NEVER PATCH parent zone settings');

    assert.equal(first.npxCalls.length, 1);
    assert.match(first.npxCalls[0], /--config workers\/cn-saas-proxy\/wrangler\.parent-zone-assets\.toml/);
    assert.match(first.npxCalls[0], new RegExp(`--assets ${mockDist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(first.npxCalls[0], /STATIC_ASSETS_MODE:true/);

    const redirectPuts1 = mock.requests.filter(
      (r) =>
        r.method === 'PUT' &&
        r.pathname === '/client/v4/zones/zone-371080/rulesets/phases/http_request_dynamic_redirect/entrypoint'
    );
    assert.equal(redirectPuts1.length, 1, 'Expected exactly one PUT to entrypoint redirect ruleset');

    const sentRules = redirectPuts1[0].body.rules;
    assert.equal(sentRules.length, 3, 'Expected 1 preserved parent rule + 2 sarvakosa-managed rules');
    assert.equal(sentRules[0].ref, 'parent_371080_own_rule', 'Parent site rule must remain first and untouched');
    assert.equal(sentRules[0].expression, existingParentRule.expression);
    assert.equal(sentRules[0].version, undefined, 'Read-only version field must be stripped before PUT');
    assert.equal(sentRules[0].last_updated, undefined, 'Read-only last_updated field must be stripped before PUT');

    const canonicalRule = sentRules[1];
    assert.equal(canonicalRule.ref, 'sarvakosa_canonical_host_redirect');
    assert.match(canonicalRule.expression, /"www\.sarvakosa\.com"/);
    assert.match(canonicalRule.expression, /"fallback\.371080\.xyz"/);
    assert.match(canonicalRule.expression, /"cn\.sarvakosa\.com"/);
    assert.match(canonicalRule.expression, /\/_cf-saas-health/);
    assert.match(canonicalRule.expression, /\/\.well-known\/acme-challenge\//);
    assert.match(canonicalRule.expression, /\/\.well-known\/pki-validation\//);
    assert.doesNotMatch(canonicalRule.expression, /"371080\.xyz"/, 'Managed redirect must NEVER match parent host 371080.xyz');
    assert.equal(canonicalRule.action_parameters.from_value.status_code, 301);

    const httpsRule = sentRules[2];
    assert.equal(httpsRule.ref, 'sarvakosa_apex_https_redirect');
    assert.match(httpsRule.expression, /http\.host eq "sarvakosa\.com"/);
    assert.match(httpsRule.expression, /and not ssl/);
    assert.doesNotMatch(httpsRule.expression, /371080\.xyz/, 'Apex HTTPS rule must NEVER match parent host 371080.xyz');
    assert.equal(httpsRule.action_parameters.from_value.status_code, 301);

    assert.equal(first.jsonData.redirect_rules_action, 'updated-ruleset');
    assert.equal(first.jsonData.preserved_redirect_rules_count, 1);
    assert.equal(first.jsonData.static_assets_mode, true);

    // Second apply should detect no diff in managed redirect rules and skip PUT
    const putCountBeforeSecond = redirectPuts1.length;
    const second = await runSetupScript({
      args: [
        '--architecture',
        'apex-hybrid',
        '--zone-name',
        '371080.xyz',
        '--apply',
        '--deploy-worker',
        '--with-static-assets',
        '--assets-dir',
        mockDist,
        '--sync-redirect-rules',
      ],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: false,
    });
    assert.equal(second.exitCode, 0, `Second apply failed: ${second.stderr}`);
    const redirectPutsAfterSecond = mock.requests.filter(
      (r) =>
        r.method === 'PUT' &&
        r.pathname === '/client/v4/zones/zone-371080/rulesets/phases/http_request_dynamic_redirect/entrypoint'
    );
    assert.equal(
      redirectPutsAfterSecond.length,
      putCountBeforeSecond,
      'Idempotent second apply must NOT send a redundant PUT to redirect ruleset'
    );
    assert.equal(second.jsonData.redirect_rules_action, 'preserved-unchanged');
    assert.equal(second.jsonData.preserved_redirect_rules_count, 1);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('redirect rules 403 permission error skips safely in both dry-run and apply without ever issuing PUT', async () => {
  const mock = await createMockCloudflareServer({
    zoneName: '371080.xyz',
    zoneId: 'zone-371080',
    redirectRulesetMode: 'permission-denied',
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-redirect-403-'));
  try {
    const dryRes = await runSetupScript({
      args: ['--architecture', 'apex-hybrid', '--zone-name', '371080.xyz', '--dry-run', '--sync-redirect-rules'],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(dryRes.exitCode, 0, `Dry-run 403 should degrade gracefully: ${dryRes.stderr}`);
    assert.equal(dryRes.jsonData.redirect_rules_action, 'dry-run-permission-denied');
    assert.deepEqual(mock.mutatingRequests(), [], 'Dry-run must emit ZERO mutating requests');

    const applyRes = await runSetupScript({
      args: ['--architecture', 'apex-hybrid', '--zone-name', '371080.xyz', '--apply', '--sync-redirect-rules'],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(applyRes.exitCode, 0, `Apply 403 should degrade gracefully: ${applyRes.stderr}`);
    assert.equal(applyRes.jsonData.redirect_rules_action, 'permission-denied');
    const redirectPuts = mock.requests.filter(
      (r) =>
        r.method === 'PUT' &&
        r.pathname === '/client/v4/zones/zone-371080/rulesets/phases/http_request_dynamic_redirect/entrypoint'
    );
    assert.equal(redirectPuts.length, 0, 'Must NEVER blindly PUT redirect ruleset after GET 403');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('redirect rules Free-tier 10-rule cap refuses overwrite when parent zone already has 9 rules', async () => {
  const nineParentRules = Array.from({ length: 9 }, (_, i) => ({
    id: `parent-r-${i + 1}`,
    ref: `parent_rule_${i + 1}`,
    description: `Parent rule ${i + 1}`,
    enabled: true,
    expression: `(http.host eq "371080.xyz") and (http.request.uri.path eq "/p${i + 1}")`,
    action: 'redirect',
    action_parameters: { from_value: { target_url: { value: 'https://371080.xyz/' }, status_code: 301 } },
  }));
  const mock = await createMockCloudflareServer({
    zoneName: '371080.xyz',
    zoneId: 'zone-371080',
    redirectRules: nineParentRules,
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-saas-redirect-cap-'));
  try {
    const applyRes = await runSetupScript({
      args: ['--architecture', 'apex-hybrid', '--zone-name', '371080.xyz', '--apply', '--sync-redirect-rules'],
      baseUrl: mock.baseUrl,
      tmpDir,
      failOnNpx: true,
    });
    assert.equal(applyRes.exitCode, 0, `Rule cap guard should skip gracefully: ${applyRes.stderr}`);
    assert.equal(applyRes.jsonData.redirect_rules_action, 'rule-limit-exceeded');
    assert.equal(applyRes.jsonData.preserved_redirect_rules_count, 9);
    const redirectPuts = mock.requests.filter(
      (r) =>
        r.method === 'PUT' &&
        r.pathname === '/client/v4/zones/zone-371080/rulesets/phases/http_request_dynamic_redirect/entrypoint'
    );
    assert.equal(redirectPuts.length, 0, 'Must NOT PUT redirect ruleset when merged total exceeds 10 Free rules');
    assert.equal(mock.state.redirectRules.length, 9, 'All 9 existing parent rules must remain untouched');
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sync-parent-worker-assets.sh validates assets, enforces dry-run Layer-1 guard (exit 99), and deploys cleanly in mock apply', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-sync-parent-assets-'));
  const validDist = createMockDistDir(path.join(tmpDir, 'valid'), { includeBeacon: true });
  const invalidDist = createMockDistDir(path.join(tmpDir, 'invalid'), { includeBeacon: false, omitSitemap: true });
  const fakeNpxDry = createFakeNpxBin(path.join(tmpDir, 'dry'), { failOnCall: true });
  const fakeNpxApply = createFakeNpxBin(path.join(tmpDir, 'apply'), { failOnCall: false });
  const dryJson = path.join(tmpDir, 'sync-dry.json');
  const applyJson = path.join(tmpDir, 'sync-apply.json');

  try {
    // 1. Valid dry-run
    const dryRes = await execFileAsync(
      'bash',
      [
        SYNC_ASSETS_SCRIPT_PATH,
        '--dry-run',
        '--assets-dir',
        validDist,
        '--zone-name',
        '371080.xyz',
        '--json-out',
        dryJson,
      ],
      {
        cwd: REPO_ROOT,
        env: { PATH: `${fakeNpxDry.binDir}:${process.env.PATH || '/usr/bin:/bin'}`, HOME: tmpDir },
      }
    );
    assert.match(dryRes.stdout, /静态产物校验通过/);
    assert.deepEqual(fakeNpxDry.readCalls(), [], 'sync-parent-worker-assets.sh --dry-run must NEVER invoke npx');
    const dryParsed = JSON.parse(fs.readFileSync(dryJson, 'utf8'));
    assert.equal(dryParsed.dry_run, true);
    assert.equal(dryParsed.deployed, false);
    assert.equal(dryParsed.beacon_in_index_html, true);
    assert.equal(dryParsed.asset_file_count, 5);
    assert.equal(dryParsed.wrangler_config, 'workers/cn-saas-proxy/wrangler.parent-zone-assets.toml');

    // 2. Reject missing required asset file & reject sarvakosa.com zone
    for (const badArgs of [
      ['--dry-run', '--assets-dir', invalidDist, '--zone-name', '371080.xyz'],
      ['--dry-run', '--assets-dir', validDist, '--zone-name', 'sarvakosa.com'],
    ]) {
      let code = 0;
      try {
        await execFileAsync('bash', [SYNC_ASSETS_SCRIPT_PATH, ...badArgs], {
          cwd: REPO_ROOT,
          env: { PATH: `${fakeNpxDry.binDir}:${process.env.PATH || '/usr/bin:/bin'}`, HOME: tmpDir },
        });
      } catch (err) {
        code = err.code;
      }
      assert.equal(code, 2, `Expected exit 2 for invalid args: ${badArgs.join(' ')}`);
    }
    assert.deepEqual(fakeNpxDry.readCalls(), []);

    // 3. Layer-1 run_wrangler_deploy() guard exits 99 under DRY_RUN=1
    const syncText = fs.readFileSync(SYNC_ASSETS_SCRIPT_PATH, 'utf8');
    const wranglerFn = syncText.match(/run_wrangler_deploy\(\) \{[\s\S]*?\n\}/);
    assert.ok(wranglerFn, 'Expected run_wrangler_deploy() in sync-parent-worker-assets.sh');
    let guardCode = 0;
    let guardErr = '';
    try {
      await execFileAsync(
        'bash',
        [
          '-c',
          `set -euo pipefail
DRY_RUN=1
PARENT_ACCOUNT_ID=mock-acct
PARENT_API_TOKEN=mock-tok
${wranglerFn[0]}
run_wrangler_deploy --config workers/cn-saas-proxy/wrangler.parent-zone-assets.toml
`,
        ],
        { env: { PATH: `${fakeNpxDry.binDir}:${process.env.PATH || '/usr/bin:/bin'}` } }
      );
    } catch (err) {
      guardCode = err.code;
      guardErr = err.stderr || '';
    }
    assert.equal(guardCode, 99, 'sync-parent-worker-assets.sh Layer-1 guard must exit 99 when DRY_RUN=1');
    assert.match(guardErr, /\[dry-run guard\] Refusing wrangler deploy while DRY_RUN=1/);
    assert.deepEqual(fakeNpxDry.readCalls(), []);

    // 4. Mock --apply deploys once with parent-zone assets config
    await execFileAsync(
      'bash',
      [
        SYNC_ASSETS_SCRIPT_PATH,
        '--apply',
        '--assets-dir',
        validDist,
        '--zone-name',
        '371080.xyz',
        '--json-out',
        applyJson,
      ],
      {
        cwd: REPO_ROOT,
        env: {
          PATH: `${fakeNpxApply.binDir}:${process.env.PATH || '/usr/bin:/bin'}`,
          HOME: tmpDir,
          CF_SAAS_ACCOUNT_ID: 'mock-parent-acct',
          CF_SAAS_API_TOKEN: 'mock-parent-token',
        },
      }
    );
    const applyCalls = fakeNpxApply.readCalls();
    assert.equal(applyCalls.length, 1);
    assert.match(applyCalls[0], /--config workers\/cn-saas-proxy\/wrangler\.parent-zone-assets\.toml/);
    assert.match(applyCalls[0], /STATIC_ASSETS_MODE:true/);
    assert.match(applyCalls[0], /FALLBACK_HOST:fallback\.371080\.xyz/);
    const applyParsed = JSON.parse(fs.readFileSync(applyJson, 'utf8'));
    assert.equal(applyParsed.dry_run, false);
    assert.equal(applyParsed.deployed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Workers Static Assets config and Pages functions/ have zero static-route collisions', () => {
  const toml = fs.readFileSync(ASSETS_TOML_PATH, 'utf8');
  assert.match(toml, /^name\s*=\s*"sarvakosa-apex-saas-proxy"/m);
  assert.match(toml, /^workers_dev\s*=\s*false/m);
  assert.match(toml, /^directory\s*=\s*"\.\.\/\.\.\/dist"/m);
  assert.match(toml, /^binding\s*=\s*"ASSETS"/m);
  assert.match(toml, /^not_found_handling\s*=\s*"none"/m);
  assert.match(toml, /^run_worker_first\s*=\s*false/m);

  const functionsDir = path.join(REPO_ROOT, 'functions');
  const publicDir = path.join(REPO_ROOT, 'public');
  const entries = fs.readdirSync(functionsDir, { withFileTypes: true });
  assert.ok(entries.length > 0, 'Expected Pages functions/ directory to be non-empty');

  for (const entry of entries) {
    if (entry.name.startsWith('_')) continue;
    const routeName = entry.isFile() ? entry.name.replace(/\.(js|mjs|ts)$/, '') : entry.name;
    const conflictingPaths = [
      path.join(publicDir, routeName),
      path.join(publicDir, `${routeName}.html`),
      path.join(publicDir, routeName, 'index.html'),
    ];
    for (const candidate of conflictingPaths) {
      assert.equal(
        fs.existsSync(candidate),
        false,
        `Static asset ${path.relative(REPO_ROOT, candidate)} would shadow Pages Function /${routeName} under run_worker_first=false`
      );
    }
  }
});

test('Worker /_cf-saas-health accurately reports staticAssetsEnabled and billingModel', async () => {
  const withAssetsRes = await handleSaasProxyRequest(
    new Request('https://sarvakosa.com/_cf-saas-health'),
    { ASSETS: {} }
  );
  assert.equal(withAssetsRes.status, 200);
  const withAssetsBody = await withAssetsRes.json();
  assert.equal(withAssetsBody.staticAssetsEnabled, true);
  assert.equal(withAssetsBody.billingModel, 'static-assets-free-dynamic-proxy');

  const proxyOnlyRes = await handleSaasProxyRequest(
    new Request('https://sarvakosa.com/_cf-saas-health'),
    {}
  );
  assert.equal(proxyOnlyRes.status, 200);
  const proxyOnlyBody = await proxyOnlyRes.json();
  assert.equal(proxyOnlyBody.staticAssetsEnabled, false);
  assert.equal(proxyOnlyBody.billingModel, 'full-proxy');
});

