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
  'images.lib.cam.ac.uk',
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
  'kotenseki.nijl.ac.jp',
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
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
};

const MAX_REDIRECT_HOPS = 5;
const UPSTREAM_TIMEOUT_MS = 25_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function validateTargetUrl(rawUrlStr) {
  let parsed;
  try {
    parsed = new URL(rawUrlStr);
  } catch {
    return { ok: false, status: 400, error: 'Invalid target URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, status: 400, error: `Disallowed URL protocol: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 400, error: 'URL credentials are not allowed' };
  }
  if (
    parsed.port &&
    !((parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443'))
  ) {
    return { ok: false, status: 403, error: `Non-standard upstream port not allowed: ${parsed.port}` };
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, status: 403, error: `Upstream domain not allowed: ${parsed.hostname}` };
  }
  return { ok: true, url: parsed };
}

export async function onRequest(context) {
  const { request, params } = context;
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return new Response(JSON.stringify({ error: `Method not allowed: ${method}` }), {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        Allow: 'GET, HEAD, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  }

  const incomingUrl = new URL(request.url);
  let targetUrlStr = incomingUrl.searchParams.get('url') || '';

  if (!targetUrlStr) {
    const pathSegments = Array.isArray(params?.path)
      ? params.path.join('/')
      : String(params?.path || incomingUrl.pathname.replace(/^\/source-proxy\/?/, ''));
    const protoMatch = pathSegments.match(/^(https?)\/(.+)$/i);
    if (protoMatch) {
      targetUrlStr = `${protoMatch[1].toLowerCase()}://${protoMatch[2]}${incomingUrl.search}`;
    }
  }

  const initialValidation = validateTargetUrl(targetUrlStr);
  if (!initialValidation.ok) {
    return new Response(JSON.stringify({ error: initialValidation.error }), {
      status: initialValidation.status,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const forwardHeaders = {
    'User-Agent': 'SarvaDharaniKosa/2.0 (+https://huggingface.co/bhrum108)',
    Accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/plain,*/*',
  };
  const rangeVal = request.headers?.get?.('range');
  if (rangeVal) {
    forwardHeaders.Range = rangeVal;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS) : null;

  try {
    let currentUrl = initialValidation.url;
    let upstreamResp = null;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      upstreamResp = await fetch(currentUrl.toString(), {
        method,
        redirect: 'manual',
        headers: forwardHeaders,
        signal: controller?.signal,
        cf: {
          cacheEverything: true,
          cacheTtl: 604800,
          cacheTtlByStatus: {
            '200-299': 604800,
            '404': 0,
            '500-599': 0,
          },
        },
      });

      if (!REDIRECT_STATUSES.has(upstreamResp.status)) {
        break;
      }

      const location = upstreamResp.headers.get('location');
      if (!location) {
        break;
      }

      // Drain/cancel redirect body before opening the next hop connection
      await upstreamResp.body?.cancel?.().catch(() => {});

      if (hop === MAX_REDIRECT_HOPS) {
        return new Response(JSON.stringify({ error: 'Too many upstream redirects' }), {
          status: 502,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      let nextResolved;
      try {
        nextResolved = new URL(location, currentUrl).toString();
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid upstream redirect location' }), {
          status: 502,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      const hopValidation = validateTargetUrl(nextResolved);
      if (!hopValidation.ok) {
        return new Response(
          JSON.stringify({ error: `Redirect target blocked: ${hopValidation.error}` }),
          {
            status: 403,
            headers: {
              ...CORS_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
              'X-Content-Type-Options': 'nosniff',
            },
          }
        );
      }
      currentUrl = hopValidation.url;
    }

    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    respHeaders.delete('cross-origin-resource-policy');
    respHeaders.delete('x-frame-options');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    respHeaders.set('Cross-Origin-Resource-Policy', 'cross-origin');
    respHeaders.set('Content-Security-Policy', "default-src 'none'; sandbox");
    respHeaders.set('X-Content-Type-Options', 'nosniff');
    if (upstreamResp.ok) {
      respHeaders.set('Cache-Control', 'public, max-age=604800');
      respHeaders.set('CDN-Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    }

    const respBody =
      method === 'HEAD' || upstreamResp.status === 204 || upstreamResp.status === 304
        ? null
        : upstreamResp.body;

    return new Response(respBody, {
      status: upstreamResp.status,
      headers: respHeaders,
    });
  } catch {
    return new Response(JSON.stringify({ error: 'Source Proxy Error: upstream unreachable' }), {
      status: 502,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
