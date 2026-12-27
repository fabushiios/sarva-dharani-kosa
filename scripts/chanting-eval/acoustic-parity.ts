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
  line('na maḥ sa rva bu ddha', '拿 玛₍赫₎ 萨₍尔₎ 瓦 布 达'),
  line('bo dhi sa ttve bhyaḥ', '博 地 萨 特威 比呀₍赫₎'),
  line('na maḥ sa ptā nāṃ', '拿 玛₍赫₎ 萨₍普₎ 达 南'),
  line('sa mya kṣaṃ bu ddha', '萨₍姆₎ 呀₍克₎ 桑 布 达'),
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
    const samples = Float32Array.from(buf);
    for(const mode of ['program','zipa']) {
      const rec = mode==='program'?new ProgrammaticPhoneRecognizer():new ZipaStreamingFrontend(async(feats,n)=>{
        const out=await ref.run({x:new ort.Tensor('float32',feats,[1,n,80]),x_lens:i64([n],[1])});
        return {logProbs:out.log_probs.data as Float32Array,numOutFrames:Number(out.log_probs_len.data[0])};
      },{windowSec:1.28,compactWindowSec:0.96,leftMarginSec:0.28,enableSoftLeveler:true});
      const grid=new FrameMatrixStore(127);
      const timeline:number[]=[];
      let best=0,score='',now=0;
      const sess=new PhoneticChantSession([targets[idx],targets[(idx+1)%targets.length]],getMandarinPinyinsForChar,{
        onProgress:p=>{best=p.bestCompleted;while(timeline.length<p.globalCompleted)timeline.push(now);},
        onLineScored:e=>{if(e.lineIdx===0)score=e.score.overall+' '+e.score.syllables.map(x=>x.status+':'+x.heard).join(',')},
        onConfirmedSpeechSpan:s=>{if(rec instanceof ProgrammaticPhoneRecognizer)rec.enrollConfirmedSpeechSpan(s.startFrame,s.endFrame)}
      },{standard:'auto'});
      for(let i=0;i<samples.length;i+=640){
        rec.pushPcm(samples.subarray(i,i+640));now=Math.round(Math.min(samples.length,i+640)/16);
        if(rec instanceof ZipaStreamingFrontend && !rec.hasPendingHop())continue;
        const chunk=await rec.step(false);
        if(chunk){grid.write(chunk.startFrame,chunk.tokenLogProbs,chunk.numFrames);sess.ingest(chunk)}
      }
      const slice=grid.slice(0,grid.length);
      const text=greedyDecodeTokens(slice.data,0,slice.numFrames);
      console.log('RESULT',speaker,name,mode,timeline.length+'/'+targets[idx].length,'best',best,'at',timeline.join(','),'ends',stops.join(','),'ipa',text,'grade',score);
      if (idx===0 && ['pause','natural'].includes(name)){
        let peaks:string[]=[];
        for(let f=0;f<slice.numFrames;f++){
          const row=slice.data.subarray(f*127,(f+1)*127);
          const top=Math.max(...row.subarray(1));
          if(top>-3)peaks.push(f+ZIPA_TOKENS[row.indexOf(top)]+Math.round(Math.exp(top)*100));
        }
        console.log('PEAKS',peaks.join(' '));
      }
    }
  }
}
