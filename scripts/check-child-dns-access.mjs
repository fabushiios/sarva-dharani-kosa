import {callDnspodApi} from './sync-china-carrier-dns.mjs';
const credentials={secretId:process.env.TENCENTCLOUD_SECRET_ID,secretKey:process.env.TENCENTCLOUD_SECRET_KEY};
if (!credentials.secretId || !credentials.secretKey) throw new Error('Missing child-zone API credentials');
if (process.env.DNSPOD_API_REGION !== 'domestic') throw new Error('Expected domestic DNSPod endpoint');
const domain='cn.sarvakosa.com';
const lines=await callDnspodApi('DescribeRecordLineList',{Domain:domain,DomainGrade:'DP_Free'},credentials);
for (const name of ['默认','电信','联通','移动']) if (!lines.LineList?.some(x=>x.Name===name)) throw new Error(`Missing DNS line: ${name}`);
const records=await callDnspodApi('DescribeRecordList',{Domain:domain,Subdomain:'@',Limit:100},credentials);
const business=records.RecordList.filter(r=>r.Name==='@'&&['CNAME','A'].includes(r.Type));
for (const name of ['默认','电信','联通','移动']) if (!business.some(r=>r.Line===name&&r.Status==='ENABLE')) throw new Error(`Missing enabled DNS record: ${name}`);
let rootDenied=false;
try {await callDnspodApi('DescribeRecordList',{Domain:'sarvakosa.com',Limit:1},credentials);} catch(e) {if (/AuthFailure.UnauthorizedOperation/.test(e.message)) rootDenied=true;else throw e;}
if (!rootDenied) throw new Error('Credential scope unexpectedly includes root zone');
console.log(JSON.stringify({domain,carrierLinesVerified:true,rootZoneAccessDenied:true,records:business.map(r=>({line:r.Line,type:r.Type,value:r.Value,ttl:r.TTL}))},null,2));
