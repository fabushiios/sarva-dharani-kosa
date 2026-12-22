import {decideCarrierWinner,computeCarrierMetrics,classifyEdgeResponseHeaders} from '../scripts/probe-china-carriers.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('API denial fails the probe and cannot publish a routing manifest',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'carrier-coverage-'));
 try {
  const script=path.resolve('scripts/probe-china-carriers.mjs');
  const manifest=path.join(dir,'routing.json');
  const report=path.join(dir,'report.json');
  const code=`globalThis.fetch=async()=>({ok:false,status:403,text:async()=>'{"error":"access_forbidden"}'});process.argv=[process.execPath,${JSON.stringify(script)},'--origins','eo=https://cn.sarvakosa.com','--paths','/','--write-manifest',${JSON.stringify(manifest)},'--json',${JSON.stringify(report)}];await import(${JSON.stringify('file://'+script)});`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'});
  assert.equal(result.status,1);
  assert.equal(existsSync(manifest),false);
  const data=JSON.parse(readFileSync(report,'utf8'));
  assert.equal(data.complete,false);
  assert.equal(data.measurementErrors.length,4);
  assert.equal(data.missingCoverage.length,4);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('single measured entry does not invent a fallback provider',()=>{
 const m=computeCarrierMetrics([{ok:true,totalMs:100}]);
 assert.equal(decideCarrierWinner('CT',{eo:m}).fallbackOriginId,null);
});

test('EdgeOne header classifier marks RefreshHit as cache hit and distinguishes upstream cf-ray POP',()=>{
 const eo=classifyEdgeResponseHeaders({'eo-cache-status':'RefreshHit','eo-log-uuid':'123','cf-ray':'abc-MIA'},'edgeone');
 assert.equal(eo.providerDetected,'edgeone');
 assert.equal(eo.cacheStatus,'RefreshHit');
 assert.equal(eo.cacheHit,true);
 assert.equal(eo.pop,'EO (origin:MIA)');

 const cf=classifyEdgeResponseHeaders({'cf-cache-status':'HIT','cf-ray':'xyz-HKG'},'cloudflare');
 assert.equal(cf.providerDetected,'cloudflare');
 assert.equal(cf.cacheHit,true);
 assert.equal(cf.pop,'HKG');
});
