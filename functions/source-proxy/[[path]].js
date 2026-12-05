/**
 * Cloudflare Pages Edge Function: /source-proxy/*
 *
 * Secure, allowlisted CORS & HTTP->HTTPS upgrade gateway for all 12 international Sanskrit/Buddhist
 * canonical databases (CBETA, GRETIL, Nepal DSBC, 84000 TEI, BuddhaNexus, SARIT, Cambridge CUDL,
 * Oslo Bibliotheca Polyglotta, Vienna rKTs, ALL-NIBS, IDP Berlin, Vienna CEToM, Oxford OCHS, DHARMA).
 *
 * Supports two invocation formats:
 *   1. /source-proxy/?url=https%3A%2F%2Fwww.dsbcproject.org%2F...
 *   2. /source-proxy/http/www.rkts.org/etexts/1D/100.txt
 */
const ALLOWED_HOSTS = new Set([
  'raw.githubusercontent.com',
  'github.com',
  'archive.org',
  'cbdata.dila.edu.tw',
  'cbetaonline.dila.edu.tw',
  'www.dsbcproject.org',
  'dsbcproject.org',
  'gretil.sub.uni-goettingen.de',
  'dharmamitra.org',
  'www2.hf.uio.no',
  'polyglotta.uio.no',
  'www.rkts.org',
  'rkts.org',
  'www.istb.univie.ac.at',
  'publicapi.asianlegacylibrary.org',
  'idp.bbaw.de',
  'turfan.bbaw.de',
  'cetom.univie.ac.at',
  'services.cudl.lib.cam.ac.uk',
  'cudl.lib.cam.ac.uk',
  'ochs-database.netlify.app',
  'dzkimgs.l.u-tokyo.ac.jp',
  '21dzk.l.u-tokyo.ac.jp',
  'tripitaka.l.u-tokyo.ac.jp',
  'iiif.dl.itc.u-tokyo.ac.jp',
  'da.dl.itc.u-tokyo.ac.jp',
  'imgsrv.dhii.jp',
  'asvin.dhii.jp',
  'visiblemantra.org',
  'huggingface.co',
  'hf-mirror.com',
  'catalogue.ngmcp.uni-hamburg.de',
  'www-archiv.fdm.uni-hamburg.de',
  'titus.uni-frankfurt.de',
  'www.sanskrit-lexicon.uni-koeln.de',
  'www.itlr.net',
  'sanskrit-linguistics.org',
  'www.sanskrit-linguistics.org',
  'gandhari.org',
  'sanskritdocuments.org',
  'kokusho.nijl.ac.jp',
  'www.dl.ndl.go.jp',
  'dl.ndl.go.jp',
  'rmda.kulib.kyoto-u.ac.jp',
  'dsr.nii.ac.jp',
  'app.toyobunko-lab.jp',
  'toyo-bunko.repo.nii.ac.jp',
  'da.library.ryukoku.ac.jp',
  'kabc.dongguk.edu',
  'www.acmuller.net',
  'ldspdi.bdrc.io',
  'purl.bdrc.io',
  'iiifpres.bdrc.io',
  'iiif.bdrc.io',
  'library.bdrc.io',
  'otdo.aa-ken.jp',
  'gallica.bnf.fr',
  'data.idp.bl.uk',
  'www.lotsawahouse.org',
  'lotsawahouse.org',
  'suttacentral.net',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept, If-None-Match, If-Modified-Since',
};

const OPTIONS_CORS_HEADERS = {
  ...CORS_HEADERS,
  'Access-Control-Max-Age': '86400',
};

const SOURCE_CACHE_CONTROL = 'public, max-age=604800, stale-while-revalidate=604800';

function getEdgeCache() {
  return typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
}

function scheduleCachePut(context, cache, key, response) {
  try {
    const putPromise = cache.put(key, response);
    if (context && typeof context.waitUntil === 'function') {
      context.waitUntil(putPromise.catch(() => {}));
    } else if (putPromise && typeof putPromise.catch === 'function') {
      putPromise.catch(() => {});
    }
  } catch {
    // Ignore edge cache storage errors
  }
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  if (ifNoneMatch.trim() === '*') return true;
  const normTarget = etag.trim().replace(/^W\//i, '');
  return ifNoneMatch
    .split(',')
    .some((candidate) => candidate.trim().replace(/^W\//i, '') === normTarget);
}

export async function onRequest(context) {
  const { request, params } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: OPTIONS_CORS_HEADERS });
  }

  const incomingUrl = new URL(request.url);
  let targetUrlStr = incomingUrl.searchParams.get('url') || '';

  if (!targetUrlStr) {
    const pathSegments = Array.isArray(params?.path)
      ? params.path.join('/')
      : String(params?.path || '');
    const protoMatch = pathSegments.match(/^(https?)\/(.+)$/i);
    if (protoMatch) {
      targetUrlStr = `${protoMatch[1].toLowerCase()}://${protoMatch[2]}${incomingUrl.search}`;
    }
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrlStr);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid target URL' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  if (!ALLOWED_HOSTS.has(parsedTarget.hostname.toLowerCase())) {
    return new Response(
      JSON.stringify({ error: `Upstream domain not allowed: ${parsedTarget.hostname}` }),
      {
        status: 403,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      }
    );
  }

  const canonicalTargetUrl = parsedTarget.toString();
  const edgeCache = getEdgeCache();
  const isRangeReq = Boolean(request.headers.get('range'));
  const canUseEdgeCache =
    Boolean(edgeCache) && (request.method === 'GET' || request.method === 'HEAD') && !isRangeReq;
  const cacheKey = canUseEdgeCache
    ? new Request(
        `${incomingUrl.origin}/__edge_cache/source-proxy?url=${encodeURIComponent(canonicalTargetUrl)}`,
        { method: 'GET' }
      )
    : null;

  if (canUseEdgeCache && cacheKey) {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        for (const [k, v] of Object.entries(CORS_HEADERS)) {
          hitHeaders.set(k, v);
        }
        hitHeaders.set('Cache-Control', SOURCE_CACHE_CONTROL);
        hitHeaders.set('X-Edge-Cache', 'HIT');
        if (etagMatches(request.headers.get('if-none-match'), hitHeaders.get('etag'))) {
          return new Response(null, { status: 304, headers: hitHeaders });
        }
        return new Response(request.method === 'HEAD' ? null : cached.body, {
          status: cached.status,
          headers: hitHeaders,
        });
      }
    } catch {
      // Fall through to upstream fetch
    }
  }

  const upstreamHeaders = {
    'User-Agent': 'SarvaDharaniKosa/2.0 (+https://huggingface.co/bhrum108)',
    Accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/plain,*/*',
  };
  const inm = request.headers.get('if-none-match');
  if (inm) upstreamHeaders['If-None-Match'] = inm;
  const ims = request.headers.get('if-modified-since');
  if (ims) upstreamHeaders['If-Modified-Since'] = ims;

  try {
    const upstreamResp = await fetch(canonicalTargetUrl, {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      redirect: 'follow',
      headers: upstreamHeaders,
      cf: {
        cacheEverything: true,
        cacheTtl: 604800,
      },
    });

    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    respHeaders.delete('set-cookie2');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    if (upstreamResp.ok || upstreamResp.status === 304) {
      respHeaders.set('Cache-Control', SOURCE_CACHE_CONTROL);
    }
    if (canUseEdgeCache) {
      respHeaders.set('X-Edge-Cache', 'MISS');
    }

    const respBody =
      upstreamResp.status === 204 || upstreamResp.status === 304 || request.method === 'HEAD'
        ? null
        : upstreamResp.body;

    const finalResp = new Response(respBody, {
      status: upstreamResp.status,
      headers: respHeaders,
    });

    if (canUseEdgeCache && cacheKey && request.method === 'GET' && upstreamResp.status === 200) {
      scheduleCachePut(context, edgeCache, cacheKey, finalResp.clone());
    }

    return finalResp;
  } catch (err) {
    return new Response(
      JSON.stringify({ error: `Source Proxy Error: ${String(err)}` }),
      {
        status: 502,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      }
    );
  }
}
