const hosts = ['sarvakosa.com', 'cn.sarvakosa.com', 'www.sarvakosa.com', 'sarva-dharani-kosa.pages.dev'];
const results = await Promise.all(hosts.map(async host => {
  try {
    const response = await fetch(`https://${host}/`, {redirect:'manual', signal:AbortSignal.timeout(20000)});
    const body = await response.text();
    const title = body.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
    const ok = response.status === 200 && /text\/html/i.test(response.headers.get('content-type') || '') && /梵音宝典|Sarva-Dhāraṇī-Kośa/.test(title);
    return {host, ok, status:response.status, title, cacheControl:response.headers.get('cache-control'), edgeCache:response.headers.get('eo-cache-status'), age:response.headers.get('age')};
  } catch(error) {return {host, ok:false, error:error.message};}
}));
console.log(JSON.stringify({observedAt:new Date().toISOString(),results},null,2));
if (results.some(result => !result.ok)) process.exitCode = 1;
