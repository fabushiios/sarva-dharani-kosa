import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/cf-setup-saas-preferred.sh');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/cf-preferred-domain-setup.yml');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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

test('workflow defaults protect reused active parent sites (exclude_parent_site=true, modify_zone_settings=false)', () => {
  const wf = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  assert.match(wf, /exclude_parent_site:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*true/);
  assert.match(wf, /modify_zone_settings:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*false/);
  assert.match(wf, /ARGS\+=\(--preserve-zone-settings\)/);
  assert.match(wf, /ARGS\+=\(--dry-run\)/);
  assert.match(wf, /tests\/cf-setup-saas-preferred\.test\.mjs/);
});
