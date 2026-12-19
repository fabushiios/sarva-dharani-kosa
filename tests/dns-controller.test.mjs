import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildCarrierDnsPlan,verifyTlsCertForHostname} from '../scripts/sync-china-carrier-dns.mjs';
test('international carrier names, safe root target, supported TTL',()=>{
 const p=buildCarrierDnsPlan({carriers:{}});
 assert.deepEqual(p.records.map(r=>r.recordLine),['China Telecom','China Unicom','China Mobile','Default']);
 assert.ok(p.records.every(r=>r.value==='sarvakosa.com.eo.dnse4.com' && r.ttl>=600));
});
test('rejects untrusted TLS target',async()=>{
 const result=await verifyTlsCertForHostname('127.0.0.1','sarvakosa.com',200);
 assert.equal(result.ok,false);
});

test('domestic child zone uses domestic lines and exact child hostname',()=>{
 const p=buildCarrierDnsPlan({carriers:{}},{domain:'cn.sarvakosa.com',domestic:true,targetMap:{eo:{recordType:'CNAME',value:'cn.sarvakosa.com.eo.dnse4.com'},cf:{recordType:'CNAME',value:'cn.sarvakosa.com.eo.dnse4.com'}}});
 assert.deepEqual(p.records.map(r=>r.recordLine),['电信','联通','移动','默认']);
 assert.ok(p.records.every(r=>r.fullHostname==='cn.sarvakosa.com' && r.value==='cn.sarvakosa.com.eo.dnse4.com'));
});
