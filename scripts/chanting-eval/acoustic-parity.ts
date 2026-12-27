// Synthetic, non-user speech only. The two frontends receive the same 40 ms hops.
import { readFileSync, writeFileSync } from 'node:fs';
import * as ort from 'onnxruntime-node';
import { numberedPinyinToPiperTokenIds, PIPER_ZH_VOCAB } from '../../src/core/chinese/buddhistG2p';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';
import { ProgrammaticPhoneRecognizer } from '../../src/core/chanting/phonetic/programmaticPhoneRecognizer';
import { ZipaStreamingFrontend } from '../../src/core/chanting/phonetic/streamingFrontend';
import { FrameMatrixStore } from '../../src/core/chanting/phonetic/frameMatrixStore';
import { greedyDecodeTokens, ZIPA_TOKENS } from '../../src/core/chanting/phonetic/phoneInventory';

function line(iast:string, modern:string) {
  return iast.split(' ').map((iastRaw,i)=>({iastRaw,modernCoreChars:[],modernSubChars:[],
    modernRaw: modern.split(' ')[i],classicalChars:[]}));
}
const targets = [
  line('na maḥ sar va bud dha', '拿 玛₍赫₎ 萨₍尔₎ 瓦 布 达'),
  line('bo dhi sat tve bhyaḥ', '博 地 萨 特威 比呀₍赫₎'),
  line('na maḥ sap tā nāṃ', '拿 玛₍赫₎ 萨₍普₎ 达 南'),
  line('sa myak saṃ bud dha', '萨₍姆₎ 呀₍克₎ 桑 布 达'),
  line('oṃ ma ṇi pad me hūṃ', '嗡 玛 尼 贝 美 吽'),
  line('ga te ga te pā ra ga te', '嘎 帝 嘎 帝 巴 拉 嘎 帝'),
];
const tests: [number, string, string, number?][] = [
  [0,'pause','na2 ma3 ha5 | sa4 wa3 | bu4 da2'],
  [0,'again','na2 ma3 ha5 | na2 ma3 ha5 | sa4 wa3 | bu4 da2'],
  [0,'natural','na2 ma3 ha5 sa4 wa3 bu4 da2'],
  [0,'compact','na2 ma3 sa4 wa3 bu4 da2',0.8],
  [0,'short','na2 ma3 ha5 | sa4 wa3'],
  [0,'repeat','na2 ma3 ha5 | na2 ma3 ha5 | na2 ma3 ha5'],
  [1,'bodhi','bo2 di4 sa4 duo1 wei1 bi3 ya1 ha5'],
  [1,'bodhiPause','bo2 di4 | sa4 de5 wei1 | bi3 ya1 ha5'],
  [2,'sapta','na2 ma3 ha5 sa4 pu3 da2 nan2'],
  [3,'samya','sa4 mu3 ya1 ke4 sang1 bu4 da2'],
  [4,'mani','weng1 ma3 ni2 bei4 mei3 hong1'],
  [5,'gate','ga1 di4 ga1 di4 ba1 la1 ga1 di4'],
  [0,'other','jin1 tian1 tian1 qi4 hen3 hao3 wo3 men2 chu1 qu4 zou3 zou3'],
  [0,'cross','bo2 di4 sa4 duo1 wei1 bi3 ya1 ha5'],
  [0,'muted','na4 ma4 ha1 sa1 wa1 bu1 da1',0.95],
  [0,'link','na2 ma2 ha1 sa1 wa1 bu4 da2 | bo2 di4 sa4 duo1 wei1 bi3 ya1 ha5'],
  [0,'separate','na2 ma3 | sa4 wa3 | bu4 da2',1.15],
  [0,'spoken','na4 ma4 ha1 | na4 ma4 ha1 | sa1 wa1 | bu1 da1',0.93],
  [0,'wrong','na2 ma3 ha5 sa4 wa3 fu2 qi4'],
];
const i64 = (v:number[], dims:number[]) => new ort.Tensor('int64', BigInt64Array.from(v.map(BigInt)),dims);
const opts = {intraOpNumThreads: 2, interOpNumThreads: 1};
const mode = process.argv[2] ?? 'candidate';
const ref = mode === 'model' ? await ort.InferenceSession.create('/tmp/zipa.onnx',opts) : null;
const cases: object[] = [];
const files = '/tmp/chanting-';

for(const speaker of ['chaowen','xiao_ya']) {
  const voice=mode==='generate' ? await ort.InferenceSession.create('/tmp/'+speaker+'.onnx',opts) : null;
  for (const [idx,name,script,speed] of tests) {
    const id = speaker + '-' + name;
    if(voice){
    const buf:number[]=Array(6400).fill(0);
    const stops:number[]=[];
    for (const part of script.split(' | ')) {
      const ids=[PIPER_ZH_VOCAB['^'],...part.split(' ').flatMap(p=>numberedPinyinToPiperTokenIds(p)),PIPER_ZH_VOCAB['$']];
      const out=await voice.run({input:i64(ids,[1,ids.length]),input_lengths:i64([ids.length],[1]),scales:new ort.Tensor('float32',Float32Array.of(0.0,speed??1,0.0),[3])});
      const raw=out[voice.outputNames[0]].data as Float32Array;
      for (let j=0;j<raw.length-1;j+=22050/16000) {
        const k=Math.floor(j);
        buf.push((raw[k]+(raw[k+1]-raw[k])*(j-k))*0.6);
      }
      stops.push(Math.round(buf.length/16));
      for(let i=0;i<9600;i++)buf.push(0);
    }
    writeFileSync(files+id+'.json', JSON.stringify({buf,stops}));
    continue;
    }
    const {buf,stops}: {buf:number[],stops:number[]} = JSON.parse(readFileSync(files+id+'.json','utf8'));
    const expected = ({other:0, cross:0, wrong:4, short:4, repeat:2, link:11} as Record<string, number>)[name] ?? targets[idx].length;
    const positive=expected>=targets[idx].length;
    for (const acoustics of (process.env.CONDITIONS??'clean,soft,ambient,room').split(',')) {
      let seed=1776;
      const samples=Float32Array.from(buf,(v,i)=>{
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const noise=seed/4294967296-.5;
        if(acoustics==='clean')return v;
        if(acoustics==='ambient')return v*.75+noise*.003;
        if(acoustics==='soft')return .19*v+noise*.0005;
        return (v+.3*(buf[i-530]||0)-.17*(buf[i-1198]||0)+.12*(buf[i-2050]||0))*.65+noise*.002;
      });

      const rec = !ref?new ProgrammaticPhoneRecognizer():new ZipaStreamingFrontend(async(feats,n)=>{
        const out=await ref!.run({x:new ort.Tensor('float32',feats,[1,n,80]),x_lens:i64([n],[1])});
        return {logProbs:out.log_probs.data as Float32Array,numOutFrames:Number(out.log_probs_len.data[0])};
      },{windowSec:1.28,compactWindowSec:0.96,leftMarginSec:0.28,enableSoftLeveler:true});
      const grid=new FrameMatrixStore(127);
      const timeline:number[]=[];
      let best=0,score='',now=0, total=0, jump=0, maxBeforeRetry=0;
      const sess=new PhoneticChantSession([targets[idx],targets[(idx+1)%targets.length]],getMandarinPinyinsForChar,{
        onProgress:p=>{best=p.bestCompleted;jump+=Math.max(0,p.globalCompleted-timeline.length-1);
          if((name==='again'||name==='spoken') && now < stops[1]+500)maxBeforeRetry=Math.max(maxBeforeRetry,p.globalCompleted);
          while(timeline.length<p.globalCompleted)timeline.push(now);},
        onLineScored:e=>{if(e.lineIdx===0){total=e.score.overall;score=e.score.overall+' '+e.score.syllables.map(x=>x.status+':'+x.heard).join(',')}},
        onConfirmedSpeechSpan:s=>{if(rec instanceof ProgrammaticPhoneRecognizer)rec.enrollConfirmedSpeechSpan(s.startFrame,s.endFrame)}
      },{standard:'auto',programmatic:mode==='candidate'});
      for(let i=0;i<samples.length;i+=640){
        rec.pushPcm(samples.subarray(i,i+640));now=Math.round(Math.min(samples.length,i+640)/16);
        if(rec instanceof ZipaStreamingFrontend && !rec.hasPendingHop())continue;
        const chunk=await rec.step(false);
        if(chunk){grid.write(chunk.startFrame,chunk.tokenLogProbs,chunk.numFrames);sess.ingest(chunk)}
      }
      // Report the live cursor before the stop button, then flush only the pending grade.
      const n = timeline.length;
      sess.finish();
      const slice=grid.slice(0,grid.length);
      const ipa=greedyDecodeTokens(slice.data,0,slice.numFrames);
      const spill=Math.max(0,n-expected,maxBeforeRetry-2);
      cases.push({id, name, acoustics, expected, positive, n, jump, spill, total, timeline});
      if (acoustics==='clean'|| n!==expected)
        console.log('CASE',id,acoustics,mode,n+'/'+expected,'peaks',ipa,'grade',score,'at',timeline.join(','));
    }
  }
}
if(mode!=='generate'){
  writeFileSync('/tmp/'+mode+'.json', JSON.stringify(cases));
  const groups = [...new Set(cases.map((c:any)=>c.acoustics)), 'all'];
  for(const group of groups){
    const items = cases.filter((c:any)=>group==='all'||c.acoustics===group) as any[];
    const pos = items.filter(c=>c.positive), neg = items.filter(c=>!c.positive);
    const ok = pos.filter(c=>c.n===c.expected);
    const accuracy = (100*pos.reduce((s,c)=>s+Math.min(c.n,c.expected),0)/pos.reduce((s,c)=>s+c.expected,0)).toFixed(1);
    const extra = items.reduce((s,c)=>s+c.spill,0);
    const jumped = pos.reduce((s,c)=>s+c.jump,0);
    const score = Math.round(ok.reduce((s,c)=>s+c.total,0)/Math.max(1,ok.length));
    console.log('SUMMARY',mode,group,'lines',ok.length+'/'+pos.length,'coverage',accuracy,'extra',extra,'controls',neg.length,'joint steps',jumped,'grade',score);
  }
}
