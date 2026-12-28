const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

// Load a local .env file (if present) without extra dependencies. Real environment variables win.
(function loadDotEnv(file){
  if(!fs.existsSync(file))return;
  for(const line of fs.readFileSync(file,"utf8").split(/\r?\n/)){
    const m=line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if(!m||line.trim().startsWith("#"))continue;
    let value=m[2];
    if(/^(["']).*\1$/.test(value))value=value.slice(1,-1);
    if(process.env[m[1]]===undefined)process.env[m[1]]=value;
  }
})(path.join(process.cwd(),".env"));

const port = Number(process.env.DEMO_PORT || process.env.PORT || 7861);
const root = process.cwd();
const eventDir = path.join(root, "outputs", "webhook-events");
const runRoot = path.join(root, "outputs", "complete-story-demo");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
// Hosted platforms expose their public address: SPACE_HOST on Hugging Face, RENDER_EXTERNAL_URL on Render.
const publicBase = process.env.RENDER_EXTERNAL_URL ? String(process.env.RENDER_EXTERNAL_URL).replace(/\/$/, "") : process.env.SPACE_HOST ? `https://${process.env.SPACE_HOST}` : "";
const webhook = String(process.env.WEBHOOK_URL || (publicBase ? `${publicBase}/webhook` : "")).trim();
// Hosting guards. When STORYFLOW_API_KEY is set, visitors can run the pipeline without their own key,
// so runs are limited and the server key is only ever sent to API_BASE_URL.
const serverApiKey = String(process.env.STORYFLOW_API_KEY || "").trim();
const accessCode = String(process.env.ACCESS_CODE || "").trim();
const allowCustomApiBase = String(process.env.ALLOW_CUSTOM_API_BASE || "true").toLowerCase() !== "false";
const maxConcurrentRuns = Math.max(1, Number(process.env.MAX_CONCURRENT_RUNS) || 1);
const maxRunsPerDay = Math.max(0, Number(process.env.MAX_RUNS_PER_DAY ?? 10));
const usage = { day: "", runs: 0 };
const defaultApiBase = String(process.env.API_BASE_URL || "http://localhost:8000").replace(/\/$/, "");
const nullDevice = process.platform === "win32" ? "NUL" : "/dev/null";
const jobs = new Map();
const routeHints = {
  vllm_gemma4_26b_a4b_nvfp4: "/v1/api/vllm_gemma4_26b_a4b_nvfp4",
  prompt2image_zimage_turbo: "/v1/api/prompt2image_zimage_turbo",
  tts_general: "/v1/template/tts_general",
  image2video_ltx23comfy: "/v1/api/image2video_ltx23comfy",
};
const HOUSE_STYLE="HOUSE STYLE HS3D-01: premium cinematic 3D storybook feature animation; softly stylized but anatomically coherent characters; physically based rendering; finely detailed natural fur, skin, fabric, wood, stone, water, and vegetation; consistent rounded character design language; 35mm cinematic lens at f/2.8; gentle depth of field; soft volumetric key light with a restrained warm rim light; controlled natural color saturation; medium contrast; subtle film grain; clean silhouettes; polished family-film finish. Never switch to live-action photography, 2D illustration, watercolor, anime, stop-motion, clay, flat vector art, documentary imagery, or a different rendering engine.";
fs.mkdirSync(runRoot, { recursive: true });
fs.mkdirSync(eventDir, { recursive: true });

const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Complete Story Pipeline Demo</title><style>
*{box-sizing:border-box}body{font:15px Inter,ui-sans-serif,system-ui;background:radial-gradient(circle at 20% 0,#153153 0,#07111f 38%,#050b14 100%);color:#edf5ff;margin:0;min-height:100vh}.wrap{max-width:1180px;margin:0 auto;padding:36px 22px 60px}.card{background:rgba(16,29,48,.94);border:1px solid #284563;border-radius:22px;padding:26px;margin-bottom:20px;box-shadow:0 18px 55px rgba(0,0,0,.22)}h1{font-size:clamp(30px,5vw,50px);letter-spacing:-.04em;margin:8px 0}h2{margin-top:0;font-size:25px}.eyebrow{color:#7ed7ff;font-weight:800;text-transform:uppercase;letter-spacing:.12em;font-size:12px}.hero{padding:34px;background:linear-gradient(135deg,rgba(31,77,124,.95),rgba(16,29,48,.95))}.badge{display:inline-flex;align-items:center;gap:7px;padding:7px 11px;border-radius:999px;background:#123b32;color:#9effc7;font-weight:750}.badge:before{content:'';width:8px;height:8px;border-radius:50%;background:#45e7a7}.sub{color:#a9c1dd;line-height:1.6}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}label{display:block;color:#c9daf0;margin:14px 0 7px;font-weight:700}input,textarea,select{width:100%;background:#081422;color:white;border:1px solid #365d80;border-radius:12px;padding:13px 14px;outline:none;transition:.2s}input:focus,textarea:focus,select:focus{border-color:#53b7ff;box-shadow:0 0 0 3px rgba(83,183,255,.14)}textarea{resize:vertical;min-height:110px}button{padding:13px 20px;border:0;border-radius:12px;background:linear-gradient(135deg,#2588ff,#3b6cff);color:white;font-weight:800;cursor:pointer;margin-top:16px;box-shadow:0 8px 24px rgba(37,136,255,.25)}button:disabled{opacity:.55;cursor:not-allowed}.examples{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.chip{margin:0;padding:8px 11px;background:#162b45;border:1px solid #365d80;box-shadow:none;font-size:12px}.status{padding:15px 16px;border-left:4px solid #38d39f;background:#081625;margin-top:16px;white-space:pre-wrap;border-radius:10px}.stages{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:20px 0 8px}.stage{padding:12px;border-radius:10px;background:#172840;color:#87a4c4;text-align:center;font-weight:750;border:1px solid transparent}.stage.on{background:#174a5a;color:#91ffe0;border-color:#2b8195}.stage.done{background:#16412f;color:#9effc7}.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:13px}.gallery img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;background:#050b12;border:1px solid #2c4967;transition:transform .2s}.gallery img:hover{transform:translateY(-3px)}video,audio{width:100%;margin-top:12px;border-radius:12px;background:#02060b}video:not([src]){display:none}video[src]{display:block}details{margin-top:18px}summary{cursor:pointer;color:#9cc9f5;font-weight:750}pre{white-space:pre-wrap;max-height:320px;overflow:auto;background:#050e19;padding:13px;border-radius:9px;color:#bcd0e8}@media(max-width:760px){.grid,.grid3,.gallery{grid-template-columns:1fr}.stages{grid-template-columns:1fr 1fr}.wrap{padding:18px 12px}.card{padding:18px}}
.gallery img[src]{cursor:zoom-in}.lightbox{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.94);display:none;align-items:center;justify-content:center;padding:64px 24px 24px}.lightbox.open{display:flex}.lightbox img{max-width:96vw;max-height:88vh;object-fit:contain;border-radius:8px}.lightbox-controls{position:fixed;right:22px;top:14px;display:flex;gap:10px}.lightbox-controls button{margin:0;font-size:16px}.lightbox-close{background:#a52f45}.lightbox:fullscreen{padding:24px;background:#000}.lightbox:fullscreen img{max-width:100vw;max-height:100vh}
.video-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:13px}.video-grid video{display:block;aspect-ratio:16/9;object-fit:cover}
</style></head><body><main class="wrap"><section class="card hero"><div class="eyebrow">AI story production studio</div><h1>Turn one idea into a narrated story</h1><p class="sub">Gemma4 plans a consistent multi-scene story, image and video models bring it to life, and natural TTS narration is assembled into one MP4.</p><span class="badge">60 requests/min enabled</span></section><section class="card"><h2>Create a story</h2><div class="grid"><div><label>API base URL</label><input id="base" value="${defaultApiBase}"></div><div><label>API key</label><input id="key" type="password" placeholder="Paste once per browser session" autocomplete="off"><div class="sub" id="key-note">Stored only in this browser tab until it is closed.</div></div></div><label>Story request</label><textarea id="story" rows="4"></textarea><div class="examples"><button class="chip" type="button" onclick="setStory('Create a story about a tortoise winning a race against an overconfident hare.')">Hare & tortoise</button><button class="chip" type="button" onclick="setStory('Create a story about Cinderella attending the royal ball and leaving behind her glass slipper.')">Cinderella</button><button class="chip" type="button" onclick="setStory('Create a story about a lost puppy finding its way home during a rainy evening.')">Lost puppy</button></div><div class="grid3"><div><label>Number of scenes</label><select id="scene-count"><option value="4">4 scenes</option><option value="5">5 scenes</option><option value="6">6 scenes</option><option value="7">7 scenes</option><option value="8">8 scenes</option></select></div><div><label>Speaker</label><select id="speaker"><option>James Carter</option><option>Emily Walker</option></select></div><div><label>Language</label><input id="lang" value="eng"></div></div><button id="generate" onclick="startPipeline()">Generate story</button><p class="sub">The pipeline runs automatically from storyboard planning through final narrated-video assembly.</p><div class="stages"><div class="stage" id="s-plan">1 · Plan</div><div class="stage" id="s-image">2 · Images</div><div class="stage" id="s-audio">3 · Audio</div><div class="stage" id="s-video">4 · Videos</div><div class="stage" id="s-final">5 · Final</div></div><div id="status" class="status">Ready. Enter a story and your API key.</div></section><section class="card"><h2>Scene images</h2><p class="sub">Select any image to inspect it full-screen.</p><div class="gallery" id="gallery"></div></section><section class="card"><h2>Scene videos</h2><div class="video-grid" id="video-grid"></div></section><section class="card"><h2>Final narrated video</h2><video id="final" controls></video><details><summary>Pipeline details</summary><pre id="details">No generation started.</pre></details></section></main><script>
const $=id=>document.getElementById(id);let runId=null,timer=null;
document.querySelector('.badge')?.remove();document.querySelector('.examples')?.remove();
const historyStyle=document.createElement('style');historyStyle.textContent='.history-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}.history-item{background:#081625;border:1px solid #284563;border-radius:14px;padding:12px}.history-item video{display:block;margin:0 0 10px;aspect-ratio:16/9;object-fit:cover}.history-title{font-weight:800;margin:4px 0}.history-meta{color:#8faac8;font-size:12px}.history-empty{color:#8faac8;padding:12px 0}.history-remove{margin:10px 0 0;padding:8px 11px;background:#742b3b;border:1px solid #ad4359;box-shadow:none;font-size:12px}.history-remove:hover{background:#913449}';document.head.appendChild(historyStyle);
const historySection=document.createElement('section');historySection.className='card';historySection.innerHTML='<h2>Previously generated videos</h2><p class="sub">Completed videos created from this browser are saved here for quick replay. Removing an entry clears it from this browser history.</p><div id="history-grid" class="history-grid"><div class="history-empty">No completed videos yet.</div></div>';
const finalHeading=Array.from(document.querySelectorAll('.card h2')).find(x=>x.textContent.includes('Final narrated video'));finalHeading.closest('.card').insertAdjacentElement('afterend',historySection);
function savedRunIds(){try{return JSON.parse(localStorage.getItem('storyPipelineRunIds')||'[]')}catch{return []}}
function rememberRun(id){const ids=[id,...savedRunIds().filter(x=>x!==id)].slice(0,30);localStorage.setItem('storyPipelineRunIds',JSON.stringify(ids))}
function forgetRun(id){localStorage.setItem('storyPipelineRunIds',JSON.stringify(savedRunIds().filter(x=>x!==id)));refreshHistory()}
async function refreshHistory(){const ids=savedRunIds(),grid=$('history-grid');if(!ids.length){grid.innerHTML='<div class="history-empty">No completed videos yet.</div>';return}try{const r=await fetch('/api/pipeline/history?ids='+encodeURIComponent(ids.join(',')));const data=await r.json();grid.innerHTML='';for(const item of data.items||[]){const card=document.createElement('article');card.className='history-item';const video=document.createElement('video');video.controls=true;video.preload='metadata';video.src=item.final_url;const title=document.createElement('div');title.className='history-title';title.textContent=item.title||'Generated story';const meta=document.createElement('div');meta.className='history-meta';meta.textContent=(item.scene_count||4)+' scenes · '+new Date(item.created_at).toLocaleString();const remove=document.createElement('button');remove.type='button';remove.className='history-remove';remove.textContent='Remove from history';remove.addEventListener('click',()=>{if(confirm('Remove this video from your browser history?'))forgetRun(item.id)});card.append(video,title,meta,remove);grid.appendChild(card)}if(!grid.children.length)grid.innerHTML='<div class="history-empty">Your saved runs are still processing or no longer available.</div>'}catch{}}
$('story').placeholder='Describe the story you want to generate.';
function setStory(value){$('story').value=value;$('story').focus()}
const savedApiKey=sessionStorage.getItem('storyPipelineApiKey')||'';
if(savedApiKey){$('key').value=savedApiKey;$('key-note').textContent='API key restored for this browser session.'}
$('lang').outerHTML='<select id="lang" disabled><option value="eng">English</option></select>';
const voiceNote=document.createElement('div');voiceNote.className='sub';voiceNote.textContent='English narration only. Choose James Carter or Emily Walker.';$('speaker').closest('.grid3').insertAdjacentElement('afterend',voiceNote);
const qaWrap=document.createElement('div');qaWrap.innerHTML='<label>Quality retries</label><select id="qa-attempts"><option value="1">Standard · no regeneration</option><option value="2" selected>Quality · retry failed assets once</option><option value="3">Maximum · retry failed assets twice</option></select><div class="sub">Checks storyboard structure and media integrity; only failed scenes are regenerated.</div>';$('scene-count').parentElement.insertAdjacentElement('afterend',qaWrap);
$('key').addEventListener('input',()=>{const value=$('key').value.trim();if(value){sessionStorage.setItem('storyPipelineApiKey',value);$('key-note').textContent='API key saved for this browser session.'}else{sessionStorage.removeItem('storyPipelineApiKey');$('key-note').textContent='Stored only in this browser tab until it is closed.'}});
const lightbox=document.createElement('div');lightbox.id='lightbox';lightbox.className='lightbox';lightbox.innerHTML='<div class="lightbox-controls"><button id="lightbox-full">Full screen</button><button id="lightbox-close" class="lightbox-close">Close</button></div><img id="lightbox-image" alt="Enlarged generated scene">';document.body.appendChild(lightbox);
function closeLightbox(){if(document.fullscreenElement)document.exitFullscreen();lightbox.classList.remove('open');$('lightbox-image').removeAttribute('src')}
$('gallery').addEventListener('click',e=>{if(e.target.tagName==='IMG'&&e.target.src){$('lightbox-image').src=e.target.src;lightbox.classList.add('open')}});
$('lightbox-close').addEventListener('click',closeLightbox);
$('lightbox-full').addEventListener('click',()=>{if(document.fullscreenElement)document.exitFullscreen();else lightbox.requestFullscreen()});
lightbox.addEventListener('click',e=>{if(e.target===lightbox)closeLightbox()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&lightbox.classList.contains('open'))closeLightbox()});
function paint(stage){const names=['plan','image','audio','video','final'];let reached=true;for(const n of names){const e=$('s-'+n);e.className='stage';if(n===stage){e.classList.add('on');reached=false}else if(reached)e.classList.add('done')}}
function stopPolling(){if(timer!==null){clearInterval(timer);timer=null}}
async function startPipeline(){
  if(!$('key').value.trim()&&!serverConfig.server_key){$('status').textContent='Paste your API key first.';$('key').focus();return}
  if(!$('key').value.trim()&&serverConfig.access_code_required&&!$('access-code').value.trim()){$('status').textContent='Enter the access code, or paste your own API key.';$('access-code').focus();return}
  if(!$('story').value.trim()){$('status').textContent='Enter a story request first.';$('story').focus();return}
  stopPolling();
  $('generate').disabled=true;$('generate').textContent='Generating…';
  const sceneCount=Number($('scene-count').value);$('gallery').innerHTML=Array.from({length:sceneCount},()=>'<img>').join('');
  const player=$('final');player.pause();player.removeAttribute('src');player.load();
  $('details').textContent='Starting a new generation for: '+$('story').value;
  $('status').textContent='Starting your story…';
  $('video-grid').innerHTML='';
  const r=await fetch('/api/pipeline/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({base_url:serverConfig.custom_api_base?$('base').value:'',access_code:($('access-code')||{value:''}).value,api_key:$('key').value,story:$('story').value,scene_count:sceneCount,qa_attempts:Number($('qa-attempts').value),speaker:$('speaker').value,lang:$('lang').value})});
  const j=await r.json();if(!j.ok){$('status').textContent=JSON.stringify(j);$('generate').disabled=false;$('generate').textContent='Generate story';return}
  runId=j.run_id;rememberRun(runId);await poll();timer=setInterval(poll,3000);
}
async function poll(){
  if(!runId)return;
  const r=await fetch('/api/pipeline/status?id='+encodeURIComponent(runId));const j=await r.json();
  $('status').textContent=j.message||j.status;paint(j.stage||'plan');$('details').textContent=JSON.stringify(j,null,2);
  if(j.images)j.images.forEach((u,i)=>{while(document.querySelectorAll('#gallery img').length<=i)$('gallery').insertAdjacentHTML('beforeend','<img>');const img=document.querySelectorAll('#gallery img')[i];if(img.getAttribute('src')!==u)img.src=u});
  if(j.videos)j.videos.forEach((u,i)=>{while(document.querySelectorAll('#video-grid video').length<=i)$('video-grid').insertAdjacentHTML('beforeend','<video controls preload="metadata"></video>');const video=document.querySelectorAll('#video-grid video')[i];if(video.getAttribute('src')!==u){video.src=u;video.load()}});
  if(j.final_url){const player=$('final');if(player.getAttribute('src')!==j.final_url){player.src=j.final_url;player.load()}}
  if(['complete','failed'].includes(j.status)){stopPolling();$('generate').disabled=false;$('generate').textContent='Generate another story';if(j.status==='complete')refreshHistory()}
}
let serverConfig={server_key:false,access_code_required:false,custom_api_base:true};
fetch('/api/config').then(r=>r.json()).then(c=>{serverConfig=c;
  if(!c.custom_api_base)$('base').closest('div').style.display='none';
  if(c.server_key){$('key').placeholder='Optional: use your own key';if(!savedApiKey)$('key-note').textContent='Optional. Leave blank to use the hosted demo'+(c.max_runs_per_day?' (limited to '+c.max_runs_per_day+' runs a day).':'.');
    if(c.access_code_required){const w=document.createElement('div');w.innerHTML='<label>Access code</label><input id="access-code" type="password" autocomplete="off" placeholder="Needed when you leave the API key blank">';$('key').closest('.grid').insertAdjacentElement('afterend',w)}}
  if(!c.custom_api_base&&!c.server_key)$('status').textContent='Ready. Enter a story and your API key.';
}).catch(()=>{});
refreshHistory();
</script></body></html>`;

function sendJson(res, status, value) { const b=JSON.stringify(value); res.writeHead(status,{"content-type":"application/json","access-control-allow-origin":"*"});res.end(b); }
function readBody(req,limit=5*1024*1024){return new Promise((resolve,reject)=>{let b="",size=0;req.on("data",c=>{size+=c.length;if(size>limit){reject(new Error("Request body is too large"));req.destroy();return}b+=c});req.on("error",reject);req.on("end",()=>{try{resolve(b?JSON.parse(b):{})}catch(e){reject(new Error("Request body is not valid JSON"))}})})}
// Store a provider callback so waitWebhook() can pick it up by uid.
function saveWebhook(payload,fallbackUid){
  const uid=String(recursive(payload,["uid"])||fallbackUid||"").trim();
  if(!/^[A-Za-z0-9_\-]{1,200}$/.test(uid))return null;
  const file=path.join(eventDir,`${Date.now()}_${crypto.randomBytes(3).toString("hex")}-${uid}.json`);
  fs.writeFileSync(file,JSON.stringify({received_at:new Date().toISOString(),payload},null,2));
  return uid;
}
function sameSecret(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function runningCount(){let n=0;for(const j of jobs.values())if(j.status==="running")n++;return n}
function publicConfig(){return {server_key:Boolean(serverApiKey),access_code_required:Boolean(serverApiKey&&accessCode),custom_api_base:allowCustomApiBase,default_api_base:defaultApiBase,max_runs_per_day:serverApiKey?maxRunsPerDay:null}}
// Decide which key and base URL a run uses, and apply the hosting limits. Returns {error,status} or {apiKey,baseUrl}.
function authorizeRun(b){
  const visitorKey=String(b.api_key||"").trim();
  if(!visitorKey&&!serverApiKey)return {status:400,error:"API key is required"};
  if(runningCount()>=maxConcurrentRuns)return {status:429,error:"Another story is being generated right now. Please try again in a few minutes."};
  if(!visitorKey){
    if(accessCode&&!sameSecret(String(b.access_code||"").trim(),accessCode))return {status:403,error:"Enter the access code to use the hosted demo, or paste your own API key."};
    const today=new Date().toISOString().slice(0,10);if(usage.day!==today){usage.day=today;usage.runs=0}
    if(maxRunsPerDay>0&&usage.runs>=maxRunsPerDay)return {status:429,error:"The hosted demo has reached today's run limit. Please try again tomorrow or use your own API key."};
    usage.runs++;
    return {apiKey:serverApiKey,baseUrl:defaultApiBase};
  }
  const requested=String(b.base_url||"").trim();
  if(requested&&!allowCustomApiBase&&requested.replace(/\/$/,"")!==defaultApiBase)return {status:400,error:"This server only calls its configured API base URL."};
  if(requested&&!/^https?:\/\//i.test(requested))return {status:400,error:"API base URL must start with http:// or https://"};
  return {apiKey:visitorKey,baseUrl:requested||defaultApiBase};
}
function update(id, values){const j=jobs.get(id);Object.assign(j,values);j.updated_at=new Date().toISOString();fs.writeFileSync(path.join(j.dir,"status.json"),JSON.stringify(publicJob(j),null,2));}
function publicJob(j){const {api_key,...safe}=j;return safe;}
function apiHeaders(key){return {Authorization:`Bearer ${key}`,"Content-Type":"application/json",Accept:"application/json",Priority:"7"}}
function safeErrorText(value){return String(value).replace(/key\s+[^\s.]+/gi,"key [redacted]")}
async function rateGate(j){
  // The account limit is 60 requests/minute. A 1.1s gap stays just below it.
  const minimumGapMs=1100;
  const wait=Math.max(0,(j.last_request_at||0)+minimumGapMs-Date.now());
  if(wait>0){update(j.id,{message:`API rate-limit protection: waiting ${Math.ceil(wait/1000)}s before the next request…`});await new Promise(r=>setTimeout(r,wait))}
  j.last_request_at=Date.now();
}
async function postApi(j, app, input){
  const base=j.base_url.replace(/\/$/,"");
  if(app==="vllm_gemma4_26b_a4b_nvfp4")input={...input,user_prompt:`${input.user_prompt}\n\nQUALITY CONTRACT: First define a character_bible and visual_style before the scenes. character_bible must be a single 90-140 word immutable specification covering every recurring character separately: species or object type, exact body geometry, relative height and proportions, surface material or fur, exact color palette, face and eye design, limbs, clothing, accessories, distinctive marks, and the companion's exact size relative to the lead. Never include pose, camera, location, or temporary action in the character_bible. visual_style must specify one consistent rendering medium, lens language, lighting logic, and palette. Build a simple causal story with exactly ${j.scene_count} beats: setup/problem, progressive attempts or obstacles, decisive turning point, and resolution/payoff. Each scene must visibly change the situation, must include only the characters actually visible at that story moment, and must preserve the exact character_bible whenever a character is visible. A missing or searched-for character must remain absent before its reveal. Narration must be two short connected sentences that clearly explain cause and effect. Return strict JSON with story_title, story_summary, character_bible, visual_style, and exactly ${j.scene_count} scenes containing scene_id, title, story_action, image_prompt, motion_intent, narration, continuity_constraints.`};
  if(app==="vllm_gemma4_26b_a4b_nvfp4")input={...input,user_prompt:`${input.user_prompt}\nGROUNDING CONTRACT: Every concrete person, character, object, landmark, tool, obstacle, and action named in narration must also be explicitly present in story_action and image_prompt for that same scene. Never let narration introduce an object that the image prompt does not require. Use simple pronunciation-safe English and avoid easily confused phrases such as thick brush, thick bush, reed/read, or road/rode. Prefer concrete alternatives such as dense ferns, leafy shrubs, wooden bridge, or flat stepping stones. Each narration sentence must describe only what is clearly visible in its scene.`};
  if(app==="vllm_gemma4_26b_a4b_nvfp4")input={...input,user_prompt:`${input.user_prompt}\nDETAIL CONTRACT: Also return an environment_bible describing exact geography, season, weather, time-of-day progression, terrain, vegetation or architecture, palette, and persistent landmarks. Image prompts must specify foreground, midground, background, subject spacing, camera height, lens, depth of field, key-light direction, rim light, material textures, and small environmental details. Require premium feature-animation detail, clean silhouettes, natural contact shadows, accurate reflections, atmospheric depth, and controlled highlights. Return environment_bible at the JSON root.`};
  if(app==="vllm_gemma4_26b_a4b_nvfp4")input={...input,user_prompt:`${input.user_prompt}\nIDENTITY SCHEMA CONTRACT: Treat character_bible as a binding engineering specification, not prose. Return a cast array containing one entry per recurring character with a unique name and exact instance_count, normally 1. For every character explicitly state: exact silhouette; exact body-part counts; locomotion method; exact limb count and type; eye count, shape and color; mouth PRESENT or ABSENT; nose PRESENT or ABSENT; ears PRESENT or ABSENT; tail PRESENT or ABSENT; wings PRESENT or ABSENT; wheels PRESENT or ABSENT; tracks PRESENT or ABSENT; arms or manipulators PRESENT or ABSENT; permanent clothing and accessories; exact materials; exact colors; fixed relative scale. For robots additionally state chassis geometry, joint count, propulsion, and whether they float, walk, roll, or remain stationary. Never use vague terms such as mechanical joints, chassis details, appendages, or components without exact counts. Do not mention dust, damage, pose, location, lighting, or temporary state in the character bible. No scene may introduce, remove, transform, substitute, or imply a feature absent from this schema. If a scene action requires a tool or limb the character does not have, rewrite the action to use an external object or an already-defined feature. Before returning JSON, silently audit every scene against the schema and remove all contradictions. Each scene must show exactly the declared instance_count of every cast member. It must not show background copies, distant copies, crowds, relatives, silhouettes, reflections, portraits, statues, toys, or lookalike animals. Each scene must also return allowed_objects as a short exhaustive array of non-character objects permitted in that frame. No decorative or random object outside allowed_objects may appear.`};
  if(app==="vllm_gemma4_26b_a4b_nvfp4")input={...input,user_prompt:`${input.user_prompt}\nFINAL SCENE-VISIBILITY OVERRIDE: Do not force every recurring character into every scene. Each scene must return visible_characters as the exhaustive list of cast members actually visible in that scene, and required_visible_objects as the exhaustive list of story-critical non-character objects that must be clearly visible. A missing, hidden, searched-for, awaited, or not-yet-discovered character must be absent until the scene where the story reveals or finds them. The opening must visibly establish the search clue or causal object rather than prematurely revealing the missing character. Only characters listed in visible_characters may appear, at their declared instance counts. Every item in required_visible_objects must be large, recognizable, unobstructed, and inside the frame. Narration, story_action, visible_characters, required_visible_objects, and image_prompt must describe the same single visible moment.`};
  if(app==="prompt2image_zimage_turbo")input={...input,seed:input.seed??5000};
  const candidates=[j.resolved_routes?.[app],routeHints[app],`/v1/template/${app}`,`/v1/api/${app}`,`/v1/${app}`].filter((v,i,a)=>v&&a.indexOf(v)===i);
  const attempts=[];
  for(const route of candidates){
    for(let retry=0;retry<20;retry++){
      await rateGate(j);
      const r=await fetch(base+route,{method:"POST",headers:apiHeaders(j.api_key),body:JSON.stringify({input})});
      const text=await r.text();let data;try{data=JSON.parse(text)}catch{data=text}
      attempts.push({route,status:r.status});
      if(r.ok){j.resolved_routes=j.resolved_routes||{};j.resolved_routes[app]=route;return data}
      if(r.status===429){const retryHeader=Number(r.headers.get("retry-after")||0);const match=text.match(/Retry in\s+(\d+)s/i);const seconds=Math.max(2,retryHeader,match?Number(match[1]):0)+1;update(j.id,{message:`Rate limit reached. Preserving completed work and waiting ${seconds}s before retrying ${app}…`});await new Promise(resolve=>setTimeout(resolve,seconds*1000));continue}
      if(r.status!==404)throw new Error(`${app} returned ${r.status} at ${route}: ${safeErrorText(typeof data==='string'?data:JSON.stringify(data))}`)
      break;
    }
    if(attempts.length&&attempts[attempts.length-1].status===429)throw new Error(`${app} remained rate-limited after automatic waiting. Please retry later; the completed stages have been preserved.`)
  }
  throw new Error(`${app} was not found. Tried ${attempts.map(a=>`${a.route} (${a.status})`).join(", ")}`)
}
function recursive(value, names){if(value&&typeof value==='object'){for(const [k,v] of Object.entries(value)){if(names.includes(k)&&typeof v==='string'&&v)return v;const x=recursive(v,names);if(x)return x}}return null}
function regexEscape(value){return String(value).replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}
function visibleCharacterBible(characterLock,declaredCast,visibleCast){
  if(!visibleCast.length)return "No recurring character is visible in this scene.";
  const locations=declaredCast.map(name=>({name,index:String(characterLock).search(new RegExp(`(?:^|\\s)${regexEscape(name)}\\s*:`,"i"))})).filter(x=>x.index>=0).sort((a,b)=>a.index-b.index);
  const sections=new Map();
  for(let i=0;i<locations.length;i++){
    const start=locations[i].index,end=i+1<locations.length?locations[i+1].index:String(characterLock).length;
    sections.set(locations[i].name.toLowerCase(),String(characterLock).slice(start,end).trim().replace(/[.\s]+$/,""));
  }
  const selected=visibleCast.map(name=>sections.get(String(name).toLowerCase())).filter(Boolean);
  return selected.length?selected.join(". "):`Only these visible characters are permitted: ${visibleCast.join(", ")}. Preserve their declared design exactly.`;
}
function hideAbsentNames(value,declaredCast,visibleCast){let text=String(value||"");for(const name of declaredCast){if(!visibleCast.some(visible=>String(visible).toLowerCase()===String(name).toLowerCase()))text=text.replace(new RegExp(`\\b${regexEscape(name)}\\b`,"gi"),"the missing companion")}return text}
function planQuality(plan,expectedScenes){
  const reasons=[],scenes=Array.isArray(plan?.scenes)?plan.scenes:[],cast=Array.isArray(plan?.cast)?plan.cast.map(x=>typeof x==="string"?x:x.name).filter(Boolean):[];
  if(scenes.length!==expectedScenes)reasons.push(`expected ${expectedScenes} scenes, received ${scenes.length}`);
  if(!plan?.character_bible)reasons.push("missing character bible");if(!plan?.visual_style)reasons.push("missing visual style");if(!plan?.environment_bible)reasons.push("missing environment bible");
  const titles=new Set(),actions=[];
  scenes.forEach((scene,index)=>{const label=`scene ${index+1}`;if(!scene.story_action)reasons.push(`${label} has no visible action`);if(!scene.narration)reasons.push(`${label} has no narration`);if(!Array.isArray(scene.visible_characters)||!scene.visible_characters.length)reasons.push(`${label} has no visible-character whitelist`);else{for(const name of scene.visible_characters){if(!cast.some(x=>String(x).toLowerCase()===String(name).toLowerCase()))reasons.push(`${label} uses undeclared character ${name}`)}if(new Set(scene.visible_characters.map(x=>String(x).toLowerCase())).size!==scene.visible_characters.length)reasons.push(`${label} duplicates a visible character`)}if(!Array.isArray(scene.required_visible_objects)&&!Array.isArray(scene.allowed_objects))reasons.push(`${label} has no required-object list`);const title=String(scene.title||"").trim().toLowerCase();if(title&&titles.has(title))reasons.push(`${label} repeats the title '${scene.title}'`);titles.add(title);const action=String(scene.story_action||"").toLowerCase().replace(/[^a-z0-9 ]/g," ").split(/\s+/).filter(x=>x.length>3);actions.push(new Set(action))});
  for(let i=1;i<actions.length;i++){const intersection=[...actions[i]].filter(x=>actions[i-1].has(x)).length,union=new Set([...actions[i],...actions[i-1]]).size;if(union&&intersection/union>.72)reasons.push(`scenes ${i} and ${i+1} are too visually similar`)}
  return {pass:reasons.length===0,reasons};
}
function compactPlanForRepair(plan){return {story_title:plan.story_title,story_summary:plan.story_summary,cast:plan.cast,character_bible:plan.character_bible,visual_style:plan.visual_style,environment_bible:plan.environment_bible,scenes:(plan.scenes||[]).map(scene=>({scene_id:scene.scene_id,title:scene.title,story_action:scene.story_action,motion_intent:scene.motion_intent,narration:scene.narration,continuity_constraints:scene.continuity_constraints,visible_characters:scene.visible_characters,required_visible_objects:scene.required_visible_objects,allowed_objects:scene.allowed_objects}))}}
function clarifyPlan(plan){
  if(!plan||!Array.isArray(plan.scenes))return plan;
  const first=plan.scenes[0]||{};
  const sceneTotal=plan.scenes.length;
  const characterLock=plan.character_bible||`${first.story_action||""} ${first.continuity_constraints||""}`.trim()||"Keep every recurring character visually identical in all scenes.";
  const styleLock=`${HOUSE_STYLE} EXACT STYLE INVARIANT FOR ALL ${sceneTotal} SCENES: use HOUSE STYLE HS3D-01 verbatim, with identical character stylization, material response, texture density, lens family, depth of field, lighting model, contrast, saturation, and post-processing. Preserve the environment palette and intentional time-of-day progression without changing the rendering medium. Only the story action, framing, and intentionally progressing time of day may change.`;
  const rawEnvironmentLock=plan.environment_bible||"One coherent recurring world with consistent geography, weather, lighting progression, vegetation, terrain, landmarks, and atmosphere.";
  const environmentLock=typeof rawEnvironmentLock==="string"?rawEnvironmentLock:JSON.stringify(rawEnvironmentLock);
  plan.story_summary=plan.story_summary||plan.scenes.map(s=>s.story_action).filter(Boolean).join(" Then ");
  plan.character_bible=characterLock;
  plan.visual_style=styleLock;
  plan.environment_bible=environmentLock;
  plan.identity_schema_version="v12-fixed-house-style";
  const castRecords=Array.isArray(plan.cast)?plan.cast.map(member=>typeof member==="string"?{name:member,instance_count:1}:{...member,name:member.name||member.character_name||member.unique_name||"",instance_count:Number(member.instance_count)||1}).filter(member=>member.name):[];
  const declaredCast=castRecords.map(member=>member.name);
  plan.scenes=plan.scenes.map((scene,index)=>{
    const sceneDesign=index===0
      ?"OPENING BEAT: wide establishing discovery; introduce characters, setting, goal, and starting state"
      :index===sceneTotal-1
        ?"FINAL BEAT: wide emotional resolution at the destination; visibly show the completed outcome in a new closing composition"
        :index===sceneTotal-2
          ?"TURNING-POINT BEAT: medium decisive solution; visibly show the key solution happening"
          :`PROGRESSION BEAT ${index+1}: show a new obstacle, decision, or attempt in a visibly different arrangement`;
    const allowedObjects=Array.isArray(scene.allowed_objects)?scene.allowed_objects.join(", "):"only the essential setting elements and props explicitly named in the story action";
    const continuity=`${scene.continuity_constraints||characterLock} OBJECT WHITELIST: ${allowedObjects}. Exactly these non-character objects may appear; do not add furniture, tools, signs, containers, vehicles, rocks, plants, decorations, devices, or background props unless named in this whitelist or required by the environment bible. ENVIRONMENT LOCK: ${environmentLock}. DETAIL QUALITY: premium feature-animation finish through surface resolution, lighting, shadows, reflections, and atmospheric depth—not by adding more objects. SPATIAL EFFECTS LOCK: lightning, electricity, glow trails, sun rays, fire, smoke, rain streaks, sparks, and magical effects must remain clearly separated from character silhouettes and may never originate from, touch, intersect, or align with a face, mouth, trunk, horn, hand, paw, wing, tail, or limb unless the user's story explicitly requests that exact ability. Storm lightning belongs only in the distant sky or background with visible empty space between it and every character. Characters have no magical powers unless explicitly requested.`;
    const action=`${sceneDesign}. REQUIRED PROGRESSION: do not repeat the previous scene's pose, staging, action, camera distance, or character placement; show an unmistakable new event and visible state change. ${scene.story_action||scene.title||`Story beat ${index+1}`}`;
    return {...scene,character_bible:characterLock,image_prompt:`PURE CINEMATIC IMAGE ONLY. ZERO TYPOGRAPHY. NO WORDS OR LETTERS ANYWHERE, INCLUDING THE BOTTOM EDGE. SCENE ${index+1} OF ${sceneTotal} — ${scene.title||"Story beat"}. ${action} SINGLE-MOMENT RULE: depict only the current scene action just stated. Do not visualize, reenact, overlay, echo, or include any character pose or event from an earlier or later scene. MANDATORY VISUAL GROUNDING: visibly depict every concrete character, object, obstacle, location feature, and action described in the current story action above. These visual elements must be large, unobstructed, recognizable, and inside the frame; none may be implied off-screen. CHARACTER BIBLE (repeat exactly): ${characterLock}. EXACT CAST COUNT LOCK: show exactly ONE visible instance of each named recurring character unless the character bible explicitly declares another number. If the story contains a hare and a tortoise, the entire frame must contain exactly one hare and exactly one tortoise. Do not place any second instance of any named character, duplicate, companion animal, background person, background animal, distant person, distant animal, crowd, relative, silhouette, reflection, portrait, statue, toy, shadow shaped like a character, or character-like object anywhere in the image. STRICT ANATOMY LOCK: show exactly and only the body parts, facial features, limbs, locomotion system, clothing, and accessories explicitly listed in the character bible. Every character must have the anatomically correct exact count of each body part with no duplication: an elephant has exactly one trunk, one head, two ears, four legs, and one tail; no second trunk or trunk-like appendage is allowed. Never invent a mouth, nose, ears, arms, legs, paws, feet, wheels, tank tracks, treads, wings, tail, clothing, or accessory that is not listed. Never replace a listed leg with a wheel or track, and never replace a wheel or track with a leg. Keep identical feature count, shape, position, size, and material in every scene. VISUAL STYLE LOCK: ${styleLock}. COMPOSITION: one immediately readable action, recurring characters clearly visible, faces and gaze direction show the relationship, foreground and background uncluttered, widescreen 16:9 cinematic frame with a completely clean bottom margin. CONTINUITY: ${continuity}. Do not redesign, replace, omit, duplicate, recolor, resize, or add recurring characters. This is not a poster, book page, storyboard panel, or subtitled frame. Absolutely no captions, subtitles, dialogue, labels, logos, watermarks, symbols, text-like marks, montage, split screen, or unrelated objects.`};
  });
  for(const [sceneIndex,scene] of plan.scenes.entries()){const sceneText=`${scene.story_action||""} ${scene.narration||""}`.toLowerCase();const inferredCast=declaredCast.filter(name=>sceneText.includes(String(name).toLowerCase()));const visibleCast=Array.isArray(scene.visible_characters)&&scene.visible_characters.length?scene.visible_characters:(inferredCast.length?inferredCast:(sceneIndex===plan.scenes.length-1?declaredCast:declaredCast.slice(0,1)));const castWhitelist=visibleCast.length?visibleCast.join(", "):"no recurring character unless explicitly required by the visible scene action";const requiredObjects=Array.isArray(scene.required_visible_objects)&&scene.required_visible_objects.length?scene.required_visible_objects:(Array.isArray(scene.allowed_objects)?scene.allowed_objects:[]);const objectWhitelist=requiredObjects.length?requiredObjects.join(", "):"only the essential objects explicitly named in the visible scene action";const sceneCharacterLock=visibleCharacterBible(characterLock,declaredCast,visibleCast);const visualAction=hideAbsentNames(scene.story_action,declaredCast,visibleCast);const visualNarration=hideAbsentNames(narration(scene),declaredCast,visibleCast);const botanicalLock=requiredObjects.some(x=>/flower|blossom|petal/i.test(String(x)))?" BOTANICAL OBJECT LOCK: every required flower is a rooted botanical plant with a visible stem, leaves, and petals. It is not a cat, animal, creature, face, eye, or character, and no animal may replace or emerge from it.":"";scene.visible_characters=visibleCast;scene.required_visible_objects=requiredObjects;scene.character_bible=sceneCharacterLock;scene.image_prompt=(scene.image_prompt
    .replace(`CHARACTER BIBLE (repeat exactly): ${characterLock}.`,`VISIBLE-CAST BIBLE (repeat exactly; hidden characters are intentionally omitted): ${sceneCharacterLock}.`)
    .replace("EXACT CAST COUNT LOCK: show exactly ONE visible instance of each named recurring character unless the character bible explicitly declares another number. ","SCENE CAST COUNT LOCK: show exactly the declared instance count of only the characters in this scene's visible-character whitelist. Recurring characters absent from this whitelist must not appear. ")
    .replace("If the story contains a hare and a tortoise, the entire frame must contain exactly one hare and exactly one tortoise. ","")
    .replace("Every character must have the anatomically correct exact count of each body part with no duplication: an elephant has exactly one trunk, one head, two ears, four legs, and one tail; no second trunk or trunk-like appendage is allowed. ","Every character must have exactly the body-part counts declared in the character bible, with no missing, additional, doubled, or fused anatomy. ")
    .replace("Never invent a mouth, nose, ears, arms, legs, paws, feet, wheels, tank tracks, treads, wings, tail, clothing, or accessory that is not listed. ","Do not invent any anatomical feature, locomotion feature, clothing, or accessory absent from the character bible. ")
    .replace("Never replace a listed leg with a wheel or track, and never replace a wheel or track with a leg. ","Do not substitute one declared anatomical or locomotion feature for another. ")
    .replace("Do not redesign, replace, omit, duplicate, recolor, resize, or add recurring characters. ","Do not redesign, replace, duplicate, recolor, resize, add, or omit any character required by this scene's visible-character whitelist. "))+` FINAL CAST WHITELIST: ${castWhitelist}. Render only this scene's declared visible cast. Any recurring character not listed here must remain completely absent. REQUIRED VISIBLE OBJECTS: ${objectWhitelist}. Every required object must be clearly visible, recognizable, and central to the scene logic.${botanicalLock} Do not render any unlisted person, animal, creature, machine, mascot, or character anywhere, including the distant background. NARRATION-VISUAL LOCK: the final image must visibly and unambiguously match this exact narration without adding or omitting subjects, objects, locations, or outcomes: ${narration(scene)}.`;
    const castCount=visibleCast.map(name=>{const record=castRecords.find(item=>item.name.toLowerCase()===String(name).toLowerCase());return `exactly ${record?.instance_count||1} ${name}`}).join(", ")||"no person or animal";
    scene.image_prompt=[
      `CINEMATIC STORY FRAME ${sceneIndex+1} OF ${plan.scenes.length}. NO TEXT, CAPTIONS, LETTERS, LOGOS, WATERMARKS, PANELS, OR MONTAGE.`,
      `NON-NEGOTIABLE ART DIRECTION: ${styleLock}`,
      `DEPICT THIS ONE EXACT MOMENT: ${visualAction}.`,
      `VISIBLE CAST: ${castCount}. A character being carried, held, reflected, pictured, or seen in the background still counts as an instance. Show no second copy. Show no other person, animal, creature, silhouette, reflection, portrait, statue, or toy.`,
      `VISIBLE-CAST DESIGN: ${sceneCharacterLock}.`,
      `REQUIRED STORY OBJECTS: ${objectWhitelist}. Make every required object large, recognizable, unobstructed, and visibly involved in the action.${botanicalLock}`,
      `WORLD CONTINUITY: ${environmentLock}. The scene must remain inside this same established world; do not replace it with a field, town, studio, beach, or unrelated location.`,
      `COMPOSITION: clean 16:9 frame, one readable action, natural contact and scale, uncluttered silhouettes, physically plausible lighting and shadows. This scene must use a visibly different pose and camera arrangement from adjacent scenes while preserving identity.`,
      `NARRATION MATCH: ${visualNarration}. Do not add anything that contradicts this narration or reveal a searched-for subject before the action says it is found.`
    ].join(" ");
  }
  return plan;
}
function parsePlan(value){let raw=recursive(value,["output","llm_response","response"]);if(!raw&&typeof value==='string')raw=value;if(typeof raw==='string'){const a=raw.indexOf('{'),b=raw.lastIndexOf('}');if(a>=0&&b>a)return clarifyPlan(JSON.parse(raw.slice(a,b+1)))}if(value&&Array.isArray(value.scenes))return clarifyPlan(value);throw new Error("Gemma4 response did not contain a parseable storyboard")}
function latestWebhook(uid){if(!fs.existsSync(eventDir))return null;const files=fs.readdirSync(eventDir).filter(f=>f.endsWith(`-${uid}.json`)).map(f=>path.join(eventDir,f)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);if(!files.length)return null;return JSON.parse(fs.readFileSync(files[0],"utf8")).payload}
async function waitWebhook(uid, timeoutMs=900000, requireOutput=true){const start=Date.now();while(Date.now()-start<timeoutMs){const p=latestWebhook(uid);if(p){const code=Number(p.code||0),url=outputUrl(p),llm=recursive(p,["output","llm_response","response"]);if(!requireOutput||(code===200&&(url||llm)))return p;if(p.status===false&&code>=400)throw new Error(`${uid} failed: ${safeErrorText(p.message||p.log_message||JSON.stringify(p))}`)}await new Promise(r=>setTimeout(r,2500))}throw new Error(`Timed out waiting for the completed webhook for ${uid}`)}
function outputUrl(value){return recursive(value,["out_path","out_path_server","output_url","url","file_url","audio_url"])}
async function download(url,file){const r=await fetch(url);if(!r.ok)throw new Error(`Download failed ${r.status}: ${url}`);fs.writeFileSync(file,Buffer.from(await r.arrayBuffer()))}
function audioDuration(file){const p=spawnSync(ffmpeg,["-hide_banner","-i",file,"-f","null",nullDevice],{encoding:"utf8"});const m=(p.stderr||"").match(/Duration:\s*(\d+):(\d+):([\d.]+)/);if(!m)throw new Error(`Could not measure audio duration: ${file}`);return Number(m[1])*3600+Number(m[2])*60+Number(m[3])}
function mediaQuality(file,type){
  if(!fs.existsSync(file))return {pass:false,reason:"file is missing"};const size=fs.statSync(file).size,minimum=type==="image"?50000:type==="video"?100000:8000;if(size<minimum)return {pass:false,reason:`undersized ${type} file (${size} bytes)`};
  const inspect=spawnSync(ffmpeg,["-hide_banner","-i",file,"-f","null",nullDevice],{encoding:"utf8"}),log=inspect.stderr||"";if(inspect.status!==0)return {pass:false,reason:`decode failure: ${log.trim().slice(-240)}`};
  if(type==="image"||type==="video"){const dimensions=log.match(/,\s*(\d{2,5})x(\d{2,5})[,\s]/);if(!dimensions)return {pass:false,reason:"missing video dimensions"};if(Number(dimensions[1])<640||Number(dimensions[2])<360)return {pass:false,reason:`resolution too low (${dimensions[1]}x${dimensions[2]})`}}
  if(type==="image"){const signal=spawnSync(ffmpeg,["-hide_banner","-i",file,"-vf","signalstats,metadata=print:key=lavfi.signalstats.YAVG","-frames:v","1","-f","null",nullDevice],{encoding:"utf8"}),match=(signal.stderr||"").match(/lavfi\.signalstats\.YAVG=([\d.]+)/),luma=match?Number(match[1]):null;if(luma!==null&&(luma<7||luma>248))return {pass:false,reason:`image exposure is unusable (average luma ${luma.toFixed(1)})`}}
  if(type==="audio"){let duration;try{duration=audioDuration(file)}catch{return {pass:false,reason:"unreadable audio duration"}}if(duration<1.2)return {pass:false,reason:"audio is too short"};const silence=spawnSync(ffmpeg,["-hide_banner","-i",file,"-af","silencedetect=noise=-45dB:d=1","-f","null",nullDevice],{encoding:"utf8"}),silenceLog=silence.stderr||"",silentDurations=[...silenceLog.matchAll(/silence_duration:\s*([\d.]+)/g)].map(x=>Number(x[1]));if(silentDurations.some(x=>x>duration*.8))return {pass:false,reason:"audio is mostly silent"}}
  if(type==="video"){const black=spawnSync(ffmpeg,["-hide_banner","-i",file,"-vf","blackdetect=d=0.5:pix_th=0.10","-an","-f","null",nullDevice],{encoding:"utf8"}),blackDurations=[...(black.stderr||"").matchAll(/black_duration:([\d.]+)/g)].map(x=>Number(x[1]));if(blackDurations.some(x=>x>1.5))return {pass:false,reason:"video contains an extended black section"}}
  return {pass:true,reason:`decoded successfully; ${size} bytes`};
}
function recordQuality(j,kind,index,attempt,result){j.quality_report=j.quality_report||[];j.quality_report.push({kind,scene:index+1,attempt,pass:result.pass,reason:result.reason});update(j.id,{quality_report:j.quality_report})}
function ltxFrames(seconds){let frames=Math.ceil((seconds+0.35)*24);while((frames-1)%8!==0)frames++;return Math.max(121,frames)}
function narration(scene){return String(scene.narration||scene.voice_over||scene.story_action||scene.end_state||scene.title).replace(/\bthick brush\b/gi,"dense ferns").replace(/\bthick bush\b/gi,"leafy shrubs")}
function videoPrompt(scene){return `Create a stable cinematic micro-motion shot from this exact supplied image. EXACT NARRATION TO SUPPORT: ${narration(scene)}. VISIBLE SCENE ACTION: ${scene.story_action}. SAFE MOTION INTENT: ${scene.motion_intent||"a small natural reaction that supports the visible scene action"}. IMMUTABLE CHARACTER SPECIFICATION: ${scene.character_bible||"Preserve every source character exactly"}. Perform only the smallest physically plausible portion of the stated motion that can occur without changing the source composition or character identity. Keep every subject anchored to its source-image position; allow only minimal movement of elements that are already clearly visible in the source image and explicitly permitted by the character or environment specification. If the requested motion would require travel, a new pose, a new feature, or an unseen object, replace it with a subtle reaction toward the visible goal. Do not animate speech. Preserve the exact cast count, silhouette, feature count, anatomy, locomotion system, proportions, materials, colors, clothing, accessories, object inventory, and relative scale in every frame. Use a locked camera and stable background. No large action, locomotion cycle, character translation, redesign, disappearance, duplication, morphing, deformation, missing or extra anatomy, substituted features, new subjects, new objects, cuts, transitions, camera travel, zoom, or environmental replacement.`}
async function runPipeline(j){try{
  let plan=j.plan,images=j.images||[];
  if(plan){plan=clarifyPlan(plan);j.plan=plan}
  if(!plan){update(j.id,{stage:"plan",message:`Gemma4 is creating the ${j.scene_count}-scene storyboard…`});const planUid=`${j.id}_plan`;const planning=`Create exactly ${j.scene_count} connected scenes for this story: ${j.story}. Return strict JSON with story_title, story_summary, cast, character_bible, visual_style, environment_bible, and scenes. cast must list each unique recurring character once with a unique name and exact instance_count; default instance_count is 1. The character_bible must be a precise invariant specification with explicit body-part counts, facial-feature presence or absence, locomotion, materials, colors, proportions, and permanent accessories for every recurring character. The visual_style must specify cinematic photorealistic feature-film imagery with physically based rendering, realistic anatomy and materials, filmic lighting, controlled color, premium detail, and one exact production recipe applied verbatim to all selected scenes. Include the same medium, rendering technique, palette, lighting model, texture treatment, lens, depth of field, contrast, saturation, and stylization. Do not use flat illustration, crude CGI, plastic surfaces, generic stock-photo staging, or documentary snapshots. Each scene must contain scene_id, title, story_action, image_prompt, motion_intent, narration, continuity_constraints, visible_characters, required_visible_objects, and allowed_objects. visible_characters must be the exhaustive list of characters physically visible in that scene. A searched-for, missing, hidden, or not-yet-revealed character must be absent until the reveal scene. required_visible_objects must list every story-critical clue, prop, obstacle, and landmark that must be clearly visible. allowed_objects must be an exhaustive array of only the non-character props needed in that scene. Each visible character must appear at exactly its declared instance_count and no other animals or people may appear, including background copies, distant copies, reflections, silhouettes, portraits, statues, toys, crowds, or relatives. The selected scenes must be visually and narratively distinct: Scene 1 establishes discovery and the initial state; middle scenes show progressive obstacles and attempts; the penultimate scene shows the decisive solution; the final scene shows the resolved outcome at the destination. Never repeat a title, pose, action, staging, camera distance, or character placement in consecutive scenes. Keep character identity, anatomy, clothing, visual style, geography, and left-to-right continuity identical. A scene may not invent a limb, tool, vehicle, costume, prop, or background object. Narration must be one short natural sentence per scene and may mention only visible elements required by story_action and required_visible_objects.`;const planResponse=await postApi(j,"vllm_gemma4_26b_a4b_nvfp4",{uid:planUid,webhook_url:webhook,user_prompt:planning});try{plan=parsePlan(planResponse)}catch{plan=parsePlan(await waitWebhook(planUid,300000))}if(!Array.isArray(plan.scenes)||plan.scenes.length!==j.scene_count)throw new Error(`Gemma4 must return exactly ${j.scene_count} scenes`);j.plan=plan;update(j.id,{plan})}
  let planCheck=planQuality(plan,j.scene_count);j.quality_report=j.quality_report||[];j.quality_report.push({kind:"storyboard",attempt:1,pass:planCheck.pass,reason:planCheck.reasons.join("; ")||"structured storyboard passed"});
  for(let attempt=2;!planCheck.pass&&attempt<=j.qa_attempts;attempt++){
    update(j.id,{stage:"plan",message:`Storyboard preflight found: ${planCheck.reasons.join("; ")}. Gemma4 is repairing the plan (attempt ${attempt}/${j.qa_attempts})…`});
    const uid=`${j.id}_plan_repair_${attempt}`,repairPrompt=`Repair this storyboard for the original request: ${j.story}. Return a complete replacement as strict JSON with exactly ${j.scene_count} scenes and root fields story_title, story_summary, cast, character_bible, visual_style, environment_bible, scenes. Every scene requires a unique title, distinct visible action, motion_intent, one-sentence narration, continuity_constraints, exhaustive visible_characters, exhaustive required_visible_objects, and allowed_objects. Missing or searched-for characters must remain absent until their reveal. Fix all of these validation failures: ${planCheck.reasons.join("; ")}. Do not merely explain the fixes. Previous compact plan: ${JSON.stringify(compactPlanForRepair(plan))}`;
    const response=await postApi(j,"vllm_gemma4_26b_a4b_nvfp4",{uid,webhook_url:webhook,user_prompt:repairPrompt});try{plan=parsePlan(response)}catch{plan=parsePlan(await waitWebhook(uid,300000))}planCheck=planQuality(plan,j.scene_count);j.quality_report.push({kind:"storyboard",attempt,pass:planCheck.pass,reason:planCheck.reasons.join("; ")||"structured storyboard passed"});
  }
  update(j.id,{plan,quality_report:j.quality_report});if(!planCheck.pass)throw new Error(`Storyboard failed production preflight after ${j.qa_attempts} attempts: ${planCheck.reasons.join("; ")}`);
  if(images.length!==j.scene_count){
    images=[];update(j.id,{stage:"image",message:`Submitting all ${j.scene_count} scene images…`});
    const imageJobs=[];
    for(let i=0;i<j.scene_count;i++){
      const uid=`${j.id}_img_${i+1}`;imageJobs.push({uid,index:i});
      await postApi(j,"prompt2image_zimage_turbo",{uid,webhook_url:webhook,prompt:plan.scenes[i].image_prompt,width:1280,height:720,seed:5000,response_format:"jpg"});
      update(j.id,{message:`Submitted image ${i+1} of ${j.scene_count}; generation is running in parallel…`});
    }
    images=await Promise.all(imageJobs.map(async({uid,index})=>{const result=await waitWebhook(uid);const url=outputUrl(result);if(!url)throw new Error(`No image URL for scene ${index+1}`);return url}));
    for(let i=0;i<images.length;i++){for(let attempt=1;attempt<=j.qa_attempts;attempt++){const file=path.join(j.dir,`image-${i+1}-attempt-${attempt}.jpg`);await download(images[i],file);const check=mediaQuality(file,"image");recordQuality(j,"image",i,attempt,check);if(check.pass)break;if(attempt===j.qa_attempts)throw new Error(`Image ${i+1} failed quality validation after ${attempt} attempts: ${check.reason}`);update(j.id,{message:`Image ${i+1} failed QA (${check.reason}); regenerating only this scene…`});const uid=`${j.id}_img_${i+1}_retry_${attempt+1}`;await postApi(j,"prompt2image_zimage_turbo",{uid,webhook_url:webhook,prompt:`${plan.scenes[i].image_prompt} QUALITY CORRECTION: the previous render failed technical validation. Produce a clean, complete, decodable image with stable anatomy and no artifacts.`,width:1280,height:720,seed:5000+(attempt*101)+i,response_format:"jpg"});const retry=await waitWebhook(uid);images[i]=outputUrl(retry);if(!images[i])throw new Error(`No retry image URL for scene ${i+1}`)}}
    j.images=images;update(j.id,{images:[...images],message:`All ${j.scene_count} images passed technical QA.`});
  }else{update(j.id,{stage:"audio",message:`Resuming from the ${j.scene_count} images already generated in the previous attempt…`})}

  update(j.id,{stage:"audio",message:`Submitting all ${j.scene_count} natural-speed narrations…`});
  const audioJobs=[];
  for(let i=0;i<j.scene_count;i++){
    const uid=`${j.id}_tts_${i+1}`;audioJobs.push({uid,index:i});
    await postApi(j,"tts_general",{uid,webhook_url:webhook,reference_text:narration(plan.scenes[i]),speaker_name:j.speaker,lang:j.lang,pace:1,emotion:"default",return_word_timestamps:false});
    update(j.id,{message:`Submitted narration ${i+1} of ${j.scene_count}; synthesis is running in parallel…`});
  }
  const audioResults=await Promise.all(audioJobs.map(async({uid,index})=>{const result=await waitWebhook(uid);const url=outputUrl(result);if(!url)throw new Error(`No audio URL for scene ${index+1}`);const file=path.join(j.dir,`audio-${index+1}.mp3`);await download(url,file);return {url,file}}));
  for(let i=0;i<audioResults.length;i++){for(let attempt=1;attempt<=j.qa_attempts;attempt++){const check=mediaQuality(audioResults[i].file,"audio");recordQuality(j,"audio",i,attempt,check);if(check.pass){audioResults[i].duration=audioDuration(audioResults[i].file);break}if(attempt===j.qa_attempts)throw new Error(`Narration ${i+1} failed quality validation after ${attempt} attempts: ${check.reason}`);update(j.id,{message:`Narration ${i+1} failed QA (${check.reason}); regenerating only this scene…`});const uid=`${j.id}_tts_${i+1}_retry_${attempt+1}`;await postApi(j,"tts_general",{uid,webhook_url:webhook,reference_text:narration(plan.scenes[i]),speaker_name:j.speaker,lang:j.lang,pace:1,emotion:"default",return_word_timestamps:true});const retry=await waitWebhook(uid),url=outputUrl(retry);if(!url)throw new Error(`No retry audio URL for scene ${i+1}`);audioResults[i].url=url;await download(url,audioResults[i].file)}}
  const audios=audioResults.map(x=>x.url),durations=audioResults.map(x=>x.duration);j.audios=audios;j.durations=durations;update(j.id,{audios:[...audios],durations:[...durations],message:`All ${j.scene_count} narrations are ready.`});

  update(j.id,{stage:"video",message:`Submitting all ${j.scene_count} duration-matched LTX videos…`});
  const videoJobs=[];
  for(let i=0;i<j.scene_count;i++){
    const uid=`${j.id}_vid_${i+1}`,frames=ltxFrames(durations[i]);videoJobs.push({uid,index:i,frames});
    await postApi(j,"image2video_ltx23comfy",{uid,webhook_url:webhook,image_path:images[i],inject_second_frame:false,chunk_reference_mode:"first_frame",width:1280,height:720,final_width:1280,final_height:720,fps:24,num_frames:frames,image_strength:1,enhance_prompt:false,seed:6000+i,prompt:videoPrompt(plan.scenes[i])});
    update(j.id,{message:`Submitted video ${i+1} of ${j.scene_count}; rendering is running in parallel…`});
  }
  const videoResults=await Promise.all(videoJobs.map(async({uid,index,frames})=>{const result=await waitWebhook(uid);const url=outputUrl(result);if(!url)throw new Error(`No video URL for scene ${index+1}`);const file=path.join(j.dir,`video-${index+1}.mp4`);await download(url,file);return {url,file,frames}}));
  for(let i=0;i<videoResults.length;i++){for(let attempt=1;attempt<=j.qa_attempts;attempt++){const check=mediaQuality(videoResults[i].file,"video");recordQuality(j,"video",i,attempt,check);if(check.pass)break;if(attempt===j.qa_attempts)throw new Error(`Video ${i+1} failed quality validation after ${attempt} attempts: ${check.reason}`);update(j.id,{message:`Video ${i+1} failed QA (${check.reason}); regenerating only this scene…`});const uid=`${j.id}_vid_${i+1}_retry_${attempt+1}`;await postApi(j,"image2video_ltx23comfy",{uid,webhook_url:webhook,image_path:images[i],inject_second_frame:false,chunk_reference_mode:"first_frame",width:1280,height:720,final_width:1280,final_height:720,fps:24,num_frames:videoResults[i].frames,image_strength:1,enhance_prompt:false,seed:6000+i+(attempt*101),prompt:`${videoPrompt(plan.scenes[i])} QUALITY CORRECTION: the previous render failed media validation. Keep geometry stable and output a clean decodable clip.`});const retry=await waitWebhook(uid),url=outputUrl(retry);if(!url)throw new Error(`No retry video URL for scene ${i+1}`);videoResults[i].url=url;await download(url,videoResults[i].file)}}
  const videos=videoResults.map(x=>x.url);j.videos=videos;update(j.id,{videos:[...videos],message:`All ${j.scene_count} scene videos passed technical QA.`});
  update(j.id,{stage:"final",message:"Assembling the final narrated MP4…"});
  const segmentFiles=[];
  for(let i=0;i<j.scene_count;i++){
    const out=path.join(j.dir,`segment-${i+1}.mp4`),video=path.join(j.dir,`video-${i+1}.mp4`),audio=path.join(j.dir,`audio-${i+1}.mp3`);
    let r=spawnSync(ffmpeg,["-y","-i",video,"-i",audio,"-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-b:a","160k","-ar","48000","-shortest","-movflags","+faststart",out],{encoding:"utf8"});
    if(r.status!==0){
      r=spawnSync(ffmpeg,["-y","-threads","1","-i",video,"-i",audio,"-map","0:v:0","-map","1:a:0","-c:v","libx264","-preset","veryfast","-threads","1","-crf","20","-pix_fmt","yuv420p","-c:a","aac","-b:a","160k","-ar","48000","-shortest","-movflags","+faststart",out],{encoding:"utf8"});
    }
    if(r.status!==0)throw new Error(`FFmpeg scene ${i+1} failed after stream-copy and low-memory fallback: ${(r.stderr||"").slice(-800)}`);
    segmentFiles.push(out);
  }
  const concatFile=path.join(j.dir,"segments.txt");
  fs.writeFileSync(concatFile,segmentFiles.map(f=>`file '${f.replace(/\\/g,"/").replace(/'/g,"'\\''")}'`).join("\n"));
  const finalPath=path.join(j.dir,"final.mp4");
  const final=spawnSync(ffmpeg,["-y","-f","concat","-safe","0","-i",concatFile,"-c","copy","-movflags","+faststart",finalPath],{encoding:"utf8"});
  if(final.status!==0)throw new Error(`Final FFmpeg assembly failed: ${(final.stderr||"").slice(-1000)}`);
  const verify=spawnSync(ffmpeg,["-v","error","-i",finalPath,"-f","null",nullDevice],{encoding:"utf8"});
  if(verify.status!==0)throw new Error(`Final MP4 validation failed: ${(verify.stderr||"").slice(-1000)}`);
  for(const temporaryFile of [...segmentFiles,concatFile]){try{if(fs.existsSync(temporaryFile))fs.unlinkSync(temporaryFile)}catch{}}
  update(j.id,{status:"complete",stage:"final",message:"Complete. Natural-speed narration was preserved.",final_url:`/runs/${j.id}/final.mp4`});
}catch(e){update(j.id,{status:"failed",message:safeErrorText(e.message),error:safeErrorText(e.stack)})}}

function reusableFailedRun(story,sceneCount){
  // Production runs never reuse images from a failed or manually rejected run.
  return null;
  if(!fs.existsSync(runRoot))return null;
  const candidates=fs.readdirSync(runRoot).map(name=>path.join(runRoot,name,"status.json")).filter(f=>fs.existsSync(f)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
  for(const file of candidates){try{const s=JSON.parse(fs.readFileSync(file,"utf8"));if(s.story!==story||s.scene_count!==sceneCount)continue;if(s.status==="failed"&&s.plan?.identity_schema_version==="v10-compact-scene-production-prompt"&&s.plan?.character_bible&&Array.isArray(s.images)&&s.images.length===sceneCount)return s}catch{}}
  return null;
}

const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,"http://localhost");
  if(req.method==="GET"&&url.pathname==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8"});return res.end(page)}
  if(req.method==="GET"&&url.pathname==="/api/pipeline/history"){const ids=String(url.searchParams.get("ids")||"").split(",").filter(id=>/^story_[a-zA-Z0-9_\-]+$/.test(id)).slice(0,30),items=[];for(const id of ids){try{const statusFile=path.join(runRoot,id,"status.json"),videoFile=path.join(runRoot,id,"final.mp4");if(!fs.existsSync(statusFile)||!fs.existsSync(videoFile))continue;const s=JSON.parse(fs.readFileSync(statusFile,"utf8"));if(s.status!=="complete")continue;items.push({id,title:s.plan?.story_title||s.story||"Generated story",scene_count:s.scene_count,created_at:s.created_at,final_url:`/runs/${id}/final.mp4`})}catch{}}return sendJson(res,200,{ok:true,items})}
  if(req.method==="POST"&&url.pathname==="/api/pipeline/start"){const b=await readBody(req);if(!webhook)return sendJson(res,503,{ok:false,error:"Server WEBHOOK_URL is not configured"});const auth=authorizeRun(b);if(auth.error)return sendJson(res,auth.status,{ok:false,error:auth.error});const sceneCount=Math.min(8,Math.max(4,Number(b.scene_count)||4)),qaAttempts=Math.min(3,Math.max(1,Number(b.qa_attempts)||2)),reusable=reusableFailedRun(b.story,sceneCount),id=`story_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,dir=path.join(runRoot,id);fs.mkdirSync(dir,{recursive:true});const j={id,dir,status:"running",stage:reusable?"audio":"plan",message:reusable?`Reusing the ${sceneCount} images from the rate-limited attempt…`:"Queued",created_at:new Date().toISOString(),base_url:auth.baseUrl,api_key:auth.apiKey,story:b.story,scene_count:sceneCount,qa_attempts:qaAttempts,cancelled:false,quality_report:[],speaker:["James Carter","Emily Walker"].includes(b.speaker)?b.speaker:"James Carter",lang:"eng",images:reusable?.images||[],plan:reusable?.plan||null,audios:[],videos:[],resolved_routes:reusable?.resolved_routes||{}};jobs.set(id,j);runPipeline(j);return sendJson(res,200,{ok:true,run_id:id,reused_images:Boolean(reusable)})}
  if(req.method==="GET"&&url.pathname==="/api/config")return sendJson(res,200,publicConfig());
  if(req.method==="GET"&&url.pathname==="/healthz")return sendJson(res,200,{ok:true});
  if(req.method==="POST"&&url.pathname==="/webhook"){const payload=await readBody(req);const uid=saveWebhook(payload,url.searchParams.get("uid"));return uid?sendJson(res,200,{ok:true,uid}):sendJson(res,400,{ok:false,error:"webhook payload has no valid uid"})}
  if(req.method==="GET"&&url.pathname==="/api/pipeline/status"){const id=url.searchParams.get("id");const j=jobs.get(id);return j?sendJson(res,200,publicJob(j)):sendJson(res,404,{error:"run_not_found"})}
  if(req.method==="GET"&&url.pathname.startsWith("/runs/")){const parts=url.pathname.split("/").filter(Boolean);if(parts.length!==3)return sendJson(res,404,{error:"not_found"});const file=path.resolve(runRoot,parts[1],parts[2]),allowed=path.resolve(runRoot,parts[1]);if(!file.startsWith(allowed+path.sep)||!fs.existsSync(file))return sendJson(res,404,{error:"not_found"});res.writeHead(200,{"content-type":"video/mp4","accept-ranges":"bytes"});return fs.createReadStream(file).pipe(res)}
  return sendJson(res,404,{error:"not_found"});
}catch(e){return sendJson(res,500,{ok:false,error:e.message})}});
server.listen(port,"0.0.0.0",()=>console.log(`Complete demo listening on http://127.0.0.1:${port}`));
