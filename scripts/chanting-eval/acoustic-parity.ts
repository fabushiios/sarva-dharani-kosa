// Synthetic, non-user speech only. The two frontends receive the same 40 ms hops.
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
const ref = await ort.InferenceSession.create('/tmp/zipa.onnx',opts);
for(const speaker of ['chaowen','xiao_ya']) {
  const voice=await ort.InferenceSession.create('/tmp/'+speaker+'.onnx',opts);
  for (const [idx,name,script,speed] of tests) {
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
    for (const acoustics of ['clean','room','soft']) {
      let seed=1776;
      const samples=Float32Array.from(buf,(v,i)=>{
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const noise=seed/4294967296-.5;
        if(acoustics==='clean')return v;
        if(acoustics==='soft')return .19*v+noise*.0005;
        return (v+.3*(buf[i-530]||0)-.17*(buf[i-1198]||0)+.12*(buf[i-2050]||0))*.65+noise*.002;
      });
      const group=[];
      for(const delta of [0,160]){
        const rec=new ProgrammaticPhoneRecognizer();
        if(delta)rec.pushPcm(new Float32Array(delta));
        const grid=new FrameMatrixStore(127);
        const chunks=[];
        for(let i=0;i<samples.length;i+=640){
          rec.pushPcm(samples.subarray(i,i+640));
          const ch=rec.step(false);
          if(!ch)continue;
          grid.write(ch.startFrame,ch.tokenLogProbs,ch.numFrames);
          chunks.push(ch);
        }
        group.push({chunks,grid});
      }
      const trials=[];
      for(const [bias,power,mix,margin] of [[0,1,0,1.05],[0.7,1,0,1.05],[1.3,1,0,1.05],[1.8,1,0,1.05],[1.2,1.45,0,1.05],[1.4,1,0,.55],[.8,1,.5,1.05],[1.5,1,.5,1.05],[1.4,1.35,.5,.72]]){
        let n=0,previous=0,jump=0,now=0,grade=0;
        const sess=new PhoneticChantSession([targets[idx],targets[(idx+1)%targets.length]],getMandarinPinyinsForChar,{
          onProgress:p=>{n=p.globalCompleted;jump+=Math.max(0,n-previous-1);previous=n;},
          onLineScored:e=>{if(e.lineIdx===0)grade=e.score.overall}
        },{standard:'auto',tracker:{advanceMarginNats:margin}});
        for(const [i,c] of group[0].chunks.entries()){
          const lp=c.tokenLogProbs.slice();
          const d=group[1].chunks[i] ?? c;
          for(let f=0;f<c.numFrames;f++){
            const off=f*127,off1=(c.startFrame+f-d.startFrame)*127;
            const amount=off1>=0 && off1<d.tokenLogProbs.length ? mix:0;
            let sum=0;
            for(let t=0;t<127;t++){
              const value=amount>0?Math.log((1-amount)*Math.exp(lp[off+t])+amount*Math.exp(d.tokenLogProbs[off1+t])):lp[off+t];
              lp[off+t]=(value-(t===0?bias:0))*power;
              sum+=Math.exp(lp[off+t]);
            }
            const norm=Math.log(sum);
            for(let t=0;t<127;t++)lp[off+t]-=norm;
          }
          sess.ingest({...c,tokenLogProbs:lp});
        }
        sess.finish();
        trials.push(n+'/'+jump+'/'+grade);
      }
      const g=group[0].grid;
      console.log('SWEEP',speaker,acoustics,name,targets[idx].length,trials.join(' '),greedyDecodeTokens(g.slice(0,g.length).data,0,g.length));
    }
  }
}
