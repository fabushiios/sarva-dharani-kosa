import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENTRIES,
  buildDefaultEntries,
  evaluateEntryResponse,
  checkEdgeEntries,
} from '../scripts/check-edge-entries.mjs';

test('buildDefaultEntries adapts cleanly between cn-subdomain and apex-hybrid modes', () => {
  const legacy = buildDefaultEntries({});
  assert.deepEqual(
    legacy.map((e) => [e.host, e.mode]),
    [
      ['sarvakosa.com', 'html-200'],
      ['cn.sarvakosa.com', 'html-200'],
      ['www.sarvakosa.com', 'canonical-redirect'],
      ['sarva-dharani-kosa.pages.dev', 'html-200'],
    ]
  );

  const hybrid = buildDefaultEntries({ ROUTING_MODE: 'apex-hybrid' });
  assert.deepEqual(
    hybrid.map((e) => [e.host, e.mode]),
    [
      ['sarvakosa.com', 'html-200'],
      ['www.sarvakosa.com', 'canonical-redirect'],
      ['sarva-dharani-kosa.pages.dev', 'html-200'],
    ]
  );

  const hybridRetireCn = buildDefaultEntries({
    ROUTING_MODE: 'apex-hybrid',
    RETIRE_CN_REDIRECT: 'true',
  });
  assert.deepEqual(
    hybridRetireCn.map((e) => [e.host, e.mode]),
    [
      ['sarvakosa.com', 'html-200'],
      ['www.sarvakosa.com', 'canonical-redirect'],
      ['sarva-dharani-kosa.pages.dev', 'html-200'],
      ['cn.sarvakosa.com', 'canonical-redirect'],
    ]
  );
});

test('www.sarvakosa.com validates canonical 301/308 redirect to https://sarvakosa.com/', () => {
  const wwwEntry = DEFAULT_ENTRIES.find((e) => e.host === 'www.sarvakosa.com');
  assert.ok(wwwEntry, 'www entry must exist');

  const ok301 = evaluateEntryResponse(wwwEntry, {
    status: 301,
    location: 'https://sarvakosa.com/',
    body: '<title>301 Moved Permanently</title>',
  });
  assert.equal(ok301.ok, true);
  assert.equal(ok301.location, 'https://sarvakosa.com/');

  const ok308NoSlash = evaluateEntryResponse(wwwEntry, {
    status: 308,
    location: 'https://sarvakosa.com',
  });
  assert.equal(ok308NoSlash.ok, true);
  assert.equal(ok308NoSlash.location, 'https://sarvakosa.com/');

  const badTarget = evaluateEntryResponse(wwwEntry, {
    status: 301,
    location: 'https://evil.example.com/',
  });
  assert.equal(badTarget.ok, false);

  const badStatus = evaluateEntryResponse(wwwEntry, {
    status: 200,
    contentType: 'text/html',
    body: '<title>梵音宝典</title>',
  });
  assert.equal(badStatus.ok, false);
});

test('html-200 entries require status 200, text/html, and site title', () => {
  const apexEntry = DEFAULT_ENTRIES.find((e) => e.host === 'sarvakosa.com');
  assert.equal(
    evaluateEntryResponse(apexEntry, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<html><head><title>梵音宝典 · Sarva-Dhāraṇī-Kośa</title></head></html>',
    }).ok,
    true
  );

  assert.equal(
    evaluateEntryResponse(apexEntry, {
      status: 302,
      contentType: 'text/html',
      location: 'https://cn.sarvakosa.com/',
      body: '',
    }).ok,
    false
  );

  assert.equal(
    evaluateEntryResponse(apexEntry, {
      status: 200,
      contentType: 'text/html',
      body: '<title>Error</title>',
    }).ok,
    false
  );
});

test('checkEdgeEntries aggregates mocked Cloudflare responses cleanly', async () => {
  const mockFetch = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'www.sarvakosa.com') {
      return new Response('<title>301 Moved Permanently</title>', {
        status: 301,
        headers: { location: 'https://sarvakosa.com/', 'cf-ray': '111-SJC' },
      });
    }
    return new Response('<title>梵音宝典 · Sarva-Dhāraṇī-Kośa</title>', {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cf-cache-status': 'HIT',
        'cf-ray': u.hostname === 'cn.sarvakosa.com' ? '222-HKG' : '333-SJC',
        'x-sarva-edge-mode': u.hostname === 'cn.sarvakosa.com' ? 'cf-saas-preferred' : '',
      },
    });
  };
  const report = await checkEdgeEntries(DEFAULT_ENTRIES, mockFetch, 5000);
  assert.equal(report.results.length, 4);
  assert.ok(report.results.every((r) => r.ok));
  const cn = report.results.find((r) => r.host === 'cn.sarvakosa.com');
  assert.equal(cn.cfPop, 'HKG');
  assert.equal(cn.edgeMode, 'cf-saas-preferred');
});
