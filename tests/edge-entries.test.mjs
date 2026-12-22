import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENTRIES,
  evaluateEntryResponse,
  checkEdgeEntries,
} from '../scripts/check-edge-entries.mjs';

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

test('checkEdgeEntries aggregates mocked responses cleanly', async () => {
  const mockFetch = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'www.sarvakosa.com') {
      return new Response('<title>301 Moved Permanently</title>', {
        status: 301,
        headers: { location: 'https://sarvakosa.com/' },
      });
    }
    return new Response('<title>梵音宝典 · Sarva-Dhāraṇī-Kośa</title>', {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'eo-cache-status': u.hostname === 'cn.sarvakosa.com' ? 'HIT' : '',
        'cf-cache-status': u.hostname === 'sarvakosa.com' ? 'HIT' : '',
      },
    });
  };
  const report = await checkEdgeEntries(DEFAULT_ENTRIES, mockFetch, 5000);
  assert.equal(report.results.length, 4);
  assert.ok(report.results.every((r) => r.ok));
});
