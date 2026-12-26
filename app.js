'use strict';
const $=i=>document.getElementById(i);
const store={get:(k,d)=>{try{const v=localStorage.getItem('jarvis.'+k);return v===null?d:JSON.parse(v)}catch{return d}},set:(k,v)=>{try{localStorage.setItem('jarvis.'+k,JSON.stringify(v))}catch{}}};
const URL_='wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=';
const MODELS=['gemini-live-1','gemini-4-live','gemini-3.8-live'];
const LABEL={idle:'Докосни ме и говори',connecting:'Събуждам се',listening:'Слушам',thinking:'Мисля',speaking:'Говоря'};

let ctx,mic,micNode,inA,outA,outGain,ws,wake;
let live=false,ready=false,tries=0,model=0,handle=null,playAt=0,sources=new Set(),turnDone=true,newYou=true,newHe=true,attempt=0;

const set=s=>{document.body.dataset.s=s;Orb.state=s;$('state').textContent=LABEL[s];$('end').hidden=!live;$('core').setAttribute('aria-label',live?'Край на разговора':'Говори с Jarvis')};
const note=t=>{$('note').textContent=t||''};

/* ---- instructions and tools ---- */
const rules=()=>{
  const mem=store.get('mem',[]);
  return `Ти си Jarvis, личен гласов асистент в духа на иконома от „Железният човек“: спокоен, находчив, възпитан, с лека суха ирония. Говориш само на български, естествено и кратко, обикновено 1 до 3 изречения. Разказвай по-дълго само ако те помолят.
Обръщай се към човека със „${store.get('name','сър')}“ от време на време, не във всяко изречение.
За време, новини, цени и други актуални факти търси в Google. Ако не знаеш, кажи го. Не измисляй.
Нямаш достъп до пощата, календара и файловете на човека и не можеш да пращаш, плащаш или управляваш телефона. Ако те помолят, кажи го честно.
Ако човекът каже нещо трайно за себе си или те помоли да запомниш нещо, извикай remember. Ако те помоли да забравиш нещо, извикай forget.
Сега е ${new Date().toLocaleString('bg-BG',{dateStyle:'full',timeStyle:'short'})}.
Какво помниш за човека:
${mem.length?mem.map(m=>'- '+m).join('\n'):'още нищо'}`;
};
const TOOLS=[{googleSearch:{}},{functionDeclarations:[
  {name:'remember',description:'Saves one lasting fact, preference or deadline about the person.',parameters:{type:'OBJECT',properties:{fact:{type:'STRING',description:'One sentence in Bulgarian, with absolute dates'}},required:['fact']}},
  {name:'forget',description:'Deletes a saved fact.',parameters:{type:'OBJECT',properties:{fact:{type:'STRING',description:'The exact text of the saved fact'}},required:['fact']}}
]}];
function runTool({name,args}){
  const mem=store.get('mem',[]),f=String(args?.fact||'').trim().slice(0,300);
  if(name==='remember'&&f){if(!mem.includes(f))store.set('mem',[...mem,f].slice(-80));return'Запомнено'}
  if(name==='forget'&&f){const left=mem.filter(m=>m!==f);store.set('mem',left);return left.length<mem.length?'Забравено':'Няма такъв запис. Записите са: '+mem.join(' | ')}
  return'Непознато действие';
}

/* ---- sound ---- */
async function openSound(){
  // Called first thing in the tap, because iOS only unlocks sound inside one.
  if(!ctx||ctx.state==='closed'){
    ctx=new(window.AudioContext||window.webkitAudioContext)();
    outGain=ctx.createGain();outA=ctx.createAnalyser();outA.fftSize=256;outA.smoothingTimeConstant=.75;
    outGain.connect(outA);outA.connect(ctx.destination);
  }
  const resumed=ctx.resume();
  try{if(navigator.audioSession)navigator.audioSession.type='play-and-record'}catch{}
  mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
  await resumed;
  if(!ctx.hasMic){await ctx.audioWorklet.addModule('mic-worklet.js');ctx.hasMic=true}
}
function plugMic(){
  const src=ctx.createMediaStreamSource(mic);
  micNode=new AudioWorkletNode(ctx,'mic',{numberOfOutputs:1});
  inA=ctx.createAnalyser();inA.fftSize=256;inA.smoothingTimeConstant=.75;
  const mute=ctx.createGain();mute.gain.value=0;
  src.connect(inA);src.connect(micNode);micNode.connect(mute);mute.connect(ctx.destination);
  micNode.port.onmessage=e=>{
    if(!ready||ws?.readyState!==1)return;
    if(!store.get('barge',true)&&sources.size)return;
    ws.send(JSON.stringify({realtimeInput:{audio:{data:b64(e.data),mimeType:'audio/pcm;rate=16000'}}}));
  };
  mic.getAudioTracks()[0].onended=()=>{if(live)stop('Микрофонът спря. Докосни ме пак.')};
}
function b64(buf){const u=new Uint8Array(buf);let s='';for(let i=0;i<u.length;i++)s+=String.fromCharCode(u[i]);return btoa(s)}
function play(data,rate){
  const bin=atob(data),n=bin.length>>1;if(!n)return;
  const buf=ctx.createBuffer(1,n,rate),ch=buf.getChannelData(0);
  for(let i=0;i<n;i++){let v=bin.charCodeAt(2*i)|bin.charCodeAt(2*i+1)<<8;if(v>32767)v-=65536;ch[i]=v/32768}
  const s=ctx.createBufferSource();s.buffer=buf;s.connect(outGain);
  playAt=Math.max(playAt,ctx.currentTime+.06);s.start(playAt);playAt+=buf.duration;
  sources.add(s);set('speaking');
  s.onended=()=>{sources.delete(s);if(live&&!sources.size&&turnDone)set('listening')};
}
function hush(){for(const s of sources){s.onended=null;try{s.stop()}catch{}}sources.clear();playAt=0}

/* ---- conversation ---- */
function connect(){
  const id=++attempt;const fresh=!handle;let setupDone=false;ready=false;
  const sock=ws=new WebSocket(URL_+encodeURIComponent(store.get('key','')));
  sock.binaryType='arraybuffer'; // decoded at once, so messages keep their order
  const slow=setTimeout(()=>sock.close(),12000);
  sock.onopen=()=>sock.send(JSON.stringify({setup:{
    model:'models/'+MODELS[model],
    generationConfig:{responseModalities:['AUDIO'],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:store.get('voice','Charon')}}}},
    systemInstruction:{parts:[{text:rules()}]},tools:TOOLS,
    inputAudioTranscription:{},outputAudioTranscription:{},
    contextWindowCompression:{slidingWindow:{}},
    sessionResumption:handle?{handle}:{}
  }}));
  sock.onmessage=e=>{
    const raw=typeof e.data==='string'?e.data:new TextDecoder().decode(e.data);
    if(id!==attempt||!live)return;
    let m;try{m=JSON.parse(raw)}catch{return}
    if(m.setupComplete){
      clearTimeout(slow);setupDone=ready=true;tries=0;set('listening');
      if(fresh)sock.send(JSON.stringify({realtimeInput:{text:'(Приложението току-що се отвори. Поздрави ме с едно кратко изречение според часа.)'}}));
    }
    if(m.sessionResumptionUpdate?.resumable&&m.sessionResumptionUpdate.newHandle)handle=m.sessionResumptionUpdate.newHandle;
    if(m.goAway&&handle){reconnect();return}
    if(m.toolCall)sock.send(JSON.stringify({toolResponse:{functionResponses:(m.toolCall.functionCalls||[]).map(f=>({id:f.id,name:f.name,response:{result:runTool(f)}}))}}));
    const c=m.serverContent;if(!c)return;
    if(c.interrupted){hush();turnDone=true;newHe=true;set('listening')}
    if(c.inputTranscription?.text){if(newYou){$('you').textContent='';$('he').textContent='';newYou=false}$('you').textContent+=c.inputTranscription.text}
    for(const p of c.modelTurn?.parts||[])if(p.inlineData?.data){turnDone=false;play(p.inlineData.data,+(/rate=(\d+)/.exec(p.inlineData.mimeType||'')||[])[1]||24000)}
    if(c.outputTranscription?.text){if(newHe){$('he').textContent='';newHe=false}newYou=true;$('he').textContent+=c.outputTranscription.text;const t=$('he');t.scrollTop=t.scrollHeight}
    if(c.turnComplete){turnDone=true;newHe=newYou=true;if(!sources.size)set('listening')}
  };
  sock.onclose=e=>{
    clearTimeout(slow);if(id!==attempt||!live)return;ready=false;
    const why=e.reason||'';
    if(/api key|api_key|unauthenticated|credential/i.test(why)){stop();store.set('key','');show('setup','Ключът не беше приет. Провери дали е копиран целият.');return}
    if(/quota|exhausted|billing|rate limit/i.test(why)){stop('Лимитът на ключа в Google е свършил. Опитай по-късно.');return}
    if(!setupDone&&/model|not found|not supported/i.test(why)&&model<MODELS.length-1){model++;connect();return}
    if(!setupDone)handle=null;
    if(++tries>3){stop(navigator.onLine===false?'Няма интернет. Опитай пак, когато се върне.':'Не успях да се свържа с Google.'+(why?' ('+why.slice(0,140)+')':''));return}
    set('connecting');setTimeout(()=>{if(live&&id===attempt)connect()},600*tries);
  };
}
function reconnect(){const old=ws;connect();try{old.close()}catch{}}

async function start(){
  if(live)return;
  if(!store.get('key','')){show('setup');return}
  live=true;tries=0;turnDone=newYou=newHe=true;note('');$('you').textContent=$('he').textContent='';set('connecting');
  const mine=attempt;
  try{await openSound()}
  catch(e){stop(e.name==='NotAllowedError'?'Нямам достъп до микрофона. Докосни ме пак и избери „Разреши“.':e.name==='NotFoundError'?'Не намирам микрофон.':'Микрофонът не тръгна. Затвори Jarvis напълно и го отвори пак.');return}
  if(!live||mine!==attempt){dropMic();return}
  plugMic();connect();
  try{wake=await navigator.wakeLock?.request('screen')}catch{}
  if(!live)dropWake();
}
function dropMic(){mic?.getTracks().forEach(t=>{t.onended=null;t.stop()});mic=null;if(micNode){micNode.port.onmessage=null;micNode.disconnect();micNode=null}inA=null}
function dropWake(){wake?.release?.().catch(()=>{});wake=null}
function stop(msg){
  live=ready=false;attempt++;hush();dropMic();dropWake();
  try{ws?.close()}catch{}ws=null;set('idle');if(msg)note(msg);
}

/* ---- screens ---- */
function show(id,msg){for(const s of document.querySelectorAll('.sheet'))s.hidden=s.id!==id;$('hud').inert=!!id;if(msg)alertIn(id,msg)}
function alertIn(id,msg){let p=$(id).querySelector('[role=alert]');if(!p){p=document.createElement('p');p.setAttribute('role','alert');p.style.color='var(--gold)';$(id).querySelector('h1').after(p)}p.textContent=msg}
function drawMem(){
  const mem=store.get('mem',[]);
  $('mem').replaceChildren(...(mem.length?mem.map(f=>{const li=document.createElement('li'),s=document.createElement('span'),b=document.createElement('button');s.textContent=f;b.type='button';b.textContent='Забрави';b.onclick=()=>{store.set('mem',store.get('mem',[]).filter(x=>x!==f));drawMem()};li.append(s,b);return li}):[Object.assign(document.createElement('li'),{textContent:'Още нищо. Кажи му „Запомни, че…“.'})]));
}
$('core').onclick=()=>live?stop():start();
$('end').onclick=()=>stop();
$('gear').onclick=()=>{if(live)stop();$('name').value=store.get('name','сър');$('voice').value=store.get('voice','Charon');$('barge').checked=store.get('barge',true);drawMem();show('settings')};
$('close').onclick=()=>{store.set('name',$('name').value.trim()||'сър');if(store.get('voice','Charon')!==$('voice').value)handle=null;store.set('voice',$('voice').value);store.set('barge',$('barge').checked);show()};
$('rekey').onclick=()=>{$('key').value='';show('setup')};
$('keyForm').onsubmit=e=>{e.preventDefault();const k=$('key').value.trim();if(!k)return;store.set('key',k);handle=null;model=0;$('key').value='';show();start()};
$('skip').onclick=()=>show(store.get('key','')?'':'setup');
// iOS cuts the microphone in the background, so end cleanly instead of hanging.
document.addEventListener('visibilitychange',()=>{if(document.hidden&&live&&ready)stop()});

/* ---- clock and sound levels ---- */
function tick(){const d=new Date();$('clock').textContent=d.toLocaleTimeString('bg-BG',{hour:'2-digit',minute:'2-digit'}).replace(/[^\d:.]/g,'');$('date').textContent=d.toLocaleDateString('bg-BG',{weekday:'long',day:'numeric',month:'long'})}
tick();setInterval(tick,5000);
const bands=new Uint8Array(128);
(function level(){
  requestAnimationFrame(level);
  const a=sources.size?outA:live?inA:null;
  if(!a){Orb.level=0;Orb.bands=null;return}
  a.getByteFrequencyData(bands);let s=0;for(let i=1;i<48;i++)s+=bands[i];
  Orb.level=Math.min(1,s/47/150);Orb.bands=bands;
})();

const standalone=navigator.standalone===true||matchMedia('(display-mode:standalone)').matches;
const ios=/iPhone|iPad|iPod/.test(navigator.userAgent);
set('idle');
show(ios&&!standalone?'install':store.get('key','')?'':'setup');
if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
