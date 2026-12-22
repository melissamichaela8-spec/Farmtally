/* Farm Tally sync v2: durable, idempotent field-level operations. No whole-collection writes. */
(function(){
"use strict";
const API="https://wkdxbramkyjkvihshbwd.supabase.co/functions/v1/farm-tally-pair-v2";
const STORE="farm-tally-sync-v2",PAIR="farm-tally-device-pair-v1",BACKUP="farm-tally-auto-recovery-v2";
const SITE="https://melissamichaela8-spec.github.io/Farmtally/";
const paired=(()=>{try{return JSON.parse(localStorage.getItem(PAIR)||"{}")}catch{return {}}})();
let key=typeof paired.key==="string"?paired.key:"";
const initial=(()=>{try{return JSON.parse(localStorage.getItem(STORE)||"{}")}catch{return {}}})();
let queue=Array.isArray(initial.queue)?initial.queue:[];
let baseline=initial.baseline||null;
let revision=Number(initial.revision||0),busy=false,paused=false,notice="",cloudCount=null,lastCheck=0;
let latestCloud=null,working=false,checking=false,pollStarted=false,dirtyView=false;
let needsReview=false,initialized=false;
const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const equal=(a,b)=>canonical(a)===canonical(b);
const human=x=>escapeHTML(String(x));
function persist(){localStorage.setItem(STORE,JSON.stringify({queue,baseline,revision}))}
function snapshot(label,data=state){try{
 const raw=JSON.parse(localStorage.getItem(BACKUP)||"[]");
 raw.push({savedAt:new Date().toISOString(),reason:label,data:JSON.parse(JSON.stringify(data))});
 localStorage.setItem(BACKUP,JSON.stringify(raw.slice(-8)));
 }catch(err){console.warn("Could not preserve local recovery copy",err)}
}
function rememberState(s,redraw=true){
 state=s;selected=main().id;save();
 if(redraw&&!document.activeElement?.matches("input:not([readonly]),select,textarea")){draw();dirtyView=false}
 else dirtyView=true;
}
function notify(msg){notice=msg;render()}
function keyFrom(raw){
 let value=String(raw||"").trim();
 try{if(value.includes("#"))value=new URLSearchParams(new URL(value,location.href).hash.slice(1)).get("pair")||""}catch{}
 if(value.startsWith("pair="))value=value.slice(5);
 return /^[a-zA-Z0-9_-]{43}$/.test(value)?value:null;
}
function link(){return SITE+"#pair="+key}
async function api(action,extra={},k=key){
 if(!navigator.onLine)throw Error("Offline. Changes are still saved on this device.");
 if(!k)throw Error("This device isn't paired.");
 const c=new AbortController(),timeout=setTimeout(()=>c.abort(),16000);
 try{
  const resp=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,key:k,...extra}),signal:c.signal});
  const content=await resp.json().catch(()=>({}));
  if(!resp.ok){const e=new Error(content.error||"Cloud request failed");e.conflict=!!content.conflict;e.status=resp.status;throw e}
  return content;
 }catch(e){if(e.name==="AbortError")throw Error("Connection timed out");throw e}
 finally{clearTimeout(timeout)}
}
function diff(before,after,meta={}){
 const changes=[],a=new Map((before.farms||[]).map(f=>[f.id,f])),
 b=new Map((after.farms||[]).map(f=>[f.id,f]));
 const deltas=meta.stockDeltas||(meta.stockDelta?[meta.stockDelta]:[]);
 const deltaFields=new Set(deltas.map(x=>[x.farmId,x.type,x.material].join(":")));
 if(meta.explicitDelete){
  for(const f of before.farms||[])if(!b.has(f.id))
   changes.push({kind:"deleteFarm",farmId:f.id,expectedFarm:f});
 }
 for(const f of after.farms||[]){
  const prev=a.get(f.id);
  if(!prev){changes.push({kind:"addFarm",farm:f});continue}
  if(prev.main!==f.main&&f.main)changes.push({kind:"mainFarm",farmId:f.id});
  if(prev.name!==f.name)changes.push({kind:"set",farmId:f.id,field:"name",expected:prev.name,value:f.name});
  for(const type of ["barn","silo"]){
   for(const field of ["capacity","need"]){
    if(prev[type][field]!==f[type][field])
     changes.push({kind:"set",farmId:f.id,type,field,expected:prev[type][field],value:f[type][field]});
   }
   for(const material of Object.keys(f[type].stock)){
    if(prev[type].stock[material]!==f[type].stock[material]
      &&!deltaFields.has([f.id,type,material].join(":")))
     changes.push({kind:"set",farmId:f.id,type,field:"stock",material,expected:prev[type].stock[material],value:f[type].stock[material]});
   }
  }
 }
 for(const d of deltas){
   if(!Number.isSafeInteger(d.amount)||!d.amount)continue;
   changes.push({kind:"delta",farmId:d.farmId,type:d.type,field:"stock",material:d.material,amount:d.amount});
 }
 return changes;
}
function applyLocal(data,patches){
 const copy=JSON.parse(JSON.stringify(data));
 const farms=copy.farms;
 for(const p of patches){
  const f=farms.find(x=>x.id===p.farmId);
  if(p.kind==="addFarm"){if(farms.some(x=>x.id===p.farm.id))throw Error("Farm already exists");farms.push(p.farm);continue}
  if(p.kind==="deleteFarm"){const idx=farms.findIndex(x=>x.id===p.farmId);if(idx<0)throw Error("Farm missing");farms.splice(idx,1);if(p.expectedFarm?.main&&farms.length)farms[0].main=true;continue}
  if(!f)throw Error("Farm missing on server");
  if(p.kind==="mainFarm"){for(const a of farms)a.main=a===f;continue}
  const object=p.field==="name"?f:p.field==="stock"?f[p.type].stock:f[p.type];
  const name=p.field==="name"?"name":p.field==="stock"?p.material:p.field;
  const old=object[name];
  if(p.kind==="delta"){
   const next=Number(old)+Number(p.amount);
   if(!Number.isInteger(next)||next<0||next>100000)throw Error("Stock adjustment conflicts with the cloud");
   object[name]=next;
  }else if(p.kind==="set"){
   if(!equal(old,p.expected))throw Error("A material or farm setting was edited on another device");
   object[name]=p.value;
  }
 }
 return copy;
}
function differenceList(local,remote){
 if(!remote?.farms)return [];
 const result=[],current=new Map((local.farms||[]).map(x=>[x.id,x]));
 for(const f of remote.farms){
  const mine=current.get(f.id);
  if(!mine){result.push({name:f.name,field:"Farm",device:"Missing locally",cloud:"Saved in cloud"});continue}
  if(mine.name!==f.name)result.push({name:f.name,field:"Name",device:mine.name,cloud:f.name});
  for(const type of ["barn","silo"]){
   for(const prop of ["capacity","need"])if(mine[type][prop]!==f[type][prop])result.push({name:f.name,field:type+" "+prop,device:mine[type][prop],cloud:f[type][prop]});
   for(const mat of Object.keys(f[type].stock))if(mine[type].stock[mat]!==f[type].stock[mat])
    result.push({name:f.name,field:type+" "+mat,device:mine[type].stock[mat],cloud:f[type].stock[mat]});
  }
 }
 for(const f of local.farms||[])if(!remote.farms.some(x=>x.id===f.id))result.push({name:f.name,field:"Farm",device:"Saved on device",cloud:"Not in cloud"});
 return result;
}
function settingsHTML(){
 let out='<article class="card"><h3>☁ Shared farm inventory</h3><p class="muted">Phone and tablet use individual, safely recorded changes. No email login is needed.</p>';
 if(!key){
  return out+'<p>This device is not paired yet. Your local counts are untouched.</p><form id="v2-pair"><label class="field">Private pairing link<input name="pair" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste the link from your other device" required></label><button class="btn" type="submit">Connect this device</button></form></article>';
 }
 const status=paused||needsReview?'⚠ Review needed before syncing':queue.length?'📱 '+queue.length+' change(s) waiting to sync':checking?'🔄 Checking shared inventory':lastCheck?'✓ Checked against shared inventory':'🔗 Paired, not yet checked';
 out+='<p class="tip">'+status+'</p>';
 out+='<p class="muted">On device: '+state.farms.length+' farms · Cloud: '+(cloudCount===null?'Not checked':cloudCount+' farms')+' · Pending changes: '+queue.length+'</p>';
 out+='<div class="buttons"><button class="btn ghost" data-v2="check">↻ Check changes</button><button class="btn ghost" data-v2="export">⬇ Backup counts</button><button class="btn ghost" data-v2="copy">Copy private pairing link</button></div>';
 if(needsReview||paused){
  out+='<div class="tip" style="margin-top:12px"><strong>Your existing counts are being protected.</strong> Different data was found on your device and in the cloud. Neither copy will be overwritten automatically.</div>';
  const diffs=differenceList(state,latestCloud?.data||baseline);
  if(diffs.length){
   out+='<details open style="margin:12px 0"><summary><strong>Compare device and shared counts ('+diffs.length+')</strong></summary><div class="tablewrap"><table><tr><th>Farm / material</th><th>Device</th><th>Cloud</th></tr>';
   for(const d of diffs.slice(0,80))out+='<tr><td>'+human(d.name)+' / '+human(d.field)+'</td><td>'+human(d.device??"")+'</td><td>'+human(d.cloud??"")+'</td></tr>';
   out+='</table></div></details>';
  }
  out+='<p class="muted">First save a backup. Then choose which numbers are correct. Keeping device counts applies only differences, never deletes cloud-only farms.</p><div class="buttons"><button class="btn" data-v2="upload-local">Keep device corrections</button><button class="btn ghost" data-v2="download">Use shared counts</button></div>';
 }else{
  out+='<p class="muted">Edits made offline are queued here until the internet returns. A repeated request is only counted once.</p>';
 }
 if(notice)out+='<p role="status" class="muted">'+human(notice)+'</p>';
 out+='<details style="margin-top:14px"><summary>Pairing and recovery</summary><label class="field">Private pairing link<input id="v2-pair-link" readonly value="'+human(link())+'"></label><p class="muted">Keep this private. Anyone holding this link can access your farms. Your old local backups remain available.</p></details></article>';
 return out;
}
function render(){const el=document.getElementById("cloud-settings");if(el)el.innerHTML=settingsHTML()}
async function loadCloud(manual=false){
 if(!key||busy||checking||!navigator.onLine)return;
 checking=true;render();
 try{
  const remote=await api("read");
  if(!Array.isArray(remote.data?.farms))throw Error("Invalid cloud farm list");
  latestCloud=remote;cloudCount=remote.data.farms.length;lastCheck=Date.now();
  if(queue.length){
    if(!baseline){
      needsReview=true;notice="Unsynced edits were found, but this device has no cloud starting point. Review and preserve them before syncing.";
      return;
    }
    initialized=true;
    if(!paused)setTimeout(()=>flush(),0);
    return;
  }
  if(!baseline){
   if(equal(state,remote.data)){baseline=remote.data;revision=Number(remote.revision);initialized=true;persist();notice="Both devices match the cloud."}
   else{needsReview=true;notice="Your device and cloud differ. Review before syncing."}
  }else if(!equal(state,baseline)){
   needsReview=true;notice="Your local counts differ from the last saved cloud copy. Review before syncing.";
  }else if(!equal(baseline,remote.data)){
   snapshot("Before cloud download");
   baseline=remote.data;revision=Number(remote.revision);initialized=true;persist();rememberState(remote.data);
   notice="Received updated farm counts.";
  }else{revision=Number(remote.revision);initialized=true;persist();if(manual)notice="Cloud verified: your counts are current."}
 }catch(e){notice="Cloud check failed: "+e.message}
 finally{checking=false;render()}
}
function localChanged(before,after,meta={}){
 if(!key)return;
 const patches=diff(before,after,meta);
 if(!patches.length)return;
 const id=crypto.randomUUID();
 queue.push({id,patches,at:new Date().toISOString()});
 persist();render();
 if(!paused&&!needsReview&&initialized)void flush();
}
async function flush(){
 if(!key||busy||checking||paused||needsReview||!initialized||!queue.length||!navigator.onLine)return;
 busy=true;render();
 try{
  while(queue.length&&!paused){
   const op=queue[0];
   const result=await api("patch",{operationId:op.id,patches:op.patches});
   if(!Array.isArray(result.data?.farms))throw Error("Invalid response from farm cloud");
   snapshot("Before applying confirmed cloud change");
   queue.shift();baseline=result.data;revision=Number(result.revision);
   let next=baseline;
   try{for(const pending of queue)next=applyLocal(next,pending.patches)}
   catch(e){paused=true;notice="A newer change conflicts with an unsent adjustment: "+e.message;persist();break}
   persist();
   if(!equal(state,next))rememberState(next);
   else{save();render()}
  }
  if(!paused&&queue.length===0)notice="All changes saved to the shared inventory.";
 }catch(e){
  if(e.conflict){
   paused=true;
   notice="A change conflicts with another device. Nothing was discarded. Review the two copies in Settings.";
   try{
    latestCloud=await api("read");
    cloudCount=latestCloud.data?.farms?.length??null;
    lastCheck=Date.now();
   }catch(error){console.warn("Unable to compare latest shared counts",error)}
  }
  else notice="Cloud currently unavailable. Your "+queue.length+" queued change(s) remain on this device: "+e.message;
 }
 finally{busy=false;render()}
}
async function keepLocal(){
 if(busy||!key)return;
 try{
  const cloud=await api("read");
  latestCloud=cloud;
  const changed=diff(cloud.data,state);
  if(!changed.length){
    if(queue.length){snapshot("Before discarding resolved pending edits");}
    needsReview=false;paused=false;queue=[];initialized=true;baseline=cloud.data;revision=Number(cloud.revision);persist();
    if(!equal(state,cloud.data))rememberState(cloud.data);
    notice="Cloud inventory now matches this device.";render();return;
  }
  if(!confirm("Apply "+changed.length+" device correction(s) to shared farms? Cloud-only farms will not be deleted. A conflicting material will stop the upload. Export a backup first."))return;
  snapshot("Before manual cloud reconciliation");
  // Existing queued operations are represented by the local state; replace with explicit reconciliation changes.
  queue=[];
  for(let i=0;i<changed.length;i+=25){
    queue.push({id:crypto.randomUUID(),patches:changed.slice(i,i+25),at:new Date().toISOString()});
  }
  baseline=cloud.data;revision=Number(cloud.revision);
  needsReview=false;paused=false;initialized=true;persist();
  await flush();
 }catch(e){notice="Could not prepare correction: "+e.message;render()}
}
async function useShared(){
 if(busy||!key)return;
 if(!confirm("Replace this device's displayed counts with the shared inventory? A local recovery copy will be preserved first."))return;
 try{
  const cloud=await api("read");
  if(!Array.isArray(cloud.data?.farms)||!cloud.data.farms.length)throw Error("Cloud collection is invalid");
  snapshot("Before restoring shared farm counts");
  queue=[];baseline=cloud.data;revision=Number(cloud.revision);needsReview=false;paused=false;initialized=true;
  latestCloud=cloud;cloudCount=cloud.data.farms.length;lastCheck=Date.now();persist();
  rememberState(cloud.data);notice="Shared counts restored on this device.";render();
 }catch(e){notice="Restore failed: "+e.message;render()}
}
function exportBackup(){
 const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),data:state,pending:queue,baseline,revision},null,2)],{type:"application/json"});
 const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="farm-tally-v2-backup.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function pairNewDevice(raw){
 const proposed=keyFrom(raw);
 if(!proposed){notify("Invalid pairing link. Copy the complete link from your other device.");return}
 if(key&&key!==proposed){notify("This device is already paired. Back up your current farm counts before changing its collection.");return}
 try{
  const cloud=await api("read",{},proposed);
  if(!Array.isArray(cloud.data?.farms)||!cloud.data.farms.length)throw Error("Shared farms are invalid");
  if(!confirm("Connect this device to "+cloud.data.farms.length+" existing shared farms? Your local counts will be preserved until you choose which copy to use."))return;
  key=proposed;
  localStorage.setItem(PAIR,JSON.stringify({...paired,key:proposed}));
  latestCloud=cloud;cloudCount=cloud.data.farms.length;lastCheck=Date.now();
  initialized=false;paused=false;
  if(equal(state,cloud.data)){
   baseline=cloud.data;revision=Number(cloud.revision);initialized=true;needsReview=false;notice="Connected. Your farm counts match.";
  }else{
   needsReview=true;notice="Device connected. Compare your local counts with the shared copy before replacing anything.";
  }
  persist();view="settings";draw();render();
 }catch(e){notify("Could not pair this device: "+e.message)}
}
document.addEventListener("submit",e=>{
 if(e.target.id!=="v2-pair")return;
 e.preventDefault();
 void pairNewDevice(new FormData(e.target).get("pair"));
});
document.addEventListener("click",e=>{
 const el=e.target.closest("button[data-v2]");if(!el)return;
 const act=el.dataset.v2;
 if(act==="check")void loadCloud(true);
 else if(act==="export")exportBackup();
 else if(act==="upload-local")void keepLocal();
 else if(act==="download")void useShared();
 else if(act==="copy"){
  navigator.clipboard?.writeText(link()).then(()=>notify("Private link copied."),()=>{const box=document.getElementById("v2-pair-link");box?.focus();box?.select();notify("Copy the link from the field below.")})
 }
});
document.addEventListener("focusout",()=>{if(dirtyView)setTimeout(()=>{if(!document.activeElement?.matches("input:not([readonly]),select,textarea")&&dirtyView){draw();dirtyView=false}},100)});
window.addEventListener("online",()=>{if(queue.length&&initialized)void flush();else void loadCloud()});
function monitor(){
 if(pollStarted)return;pollStarted=true;
 setInterval(()=>{if(document.visibilityState!=="visible")return;if(queue.length&&initialized)void flush();else void loadCloud()},12000);
 document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"){if(queue.length&&initialized)void flush();else void loadCloud()}});
}
window.farmCloud={settingsHTML,localChanged,checkCloud:()=>loadCloud(true),hasPending:()=>queue.length>0,isPaired:()=>!!key};
monitor();
const invite=new URLSearchParams(location.hash.replace(/^#/,"")).get("pair");
if(invite){
 try{history.replaceState(null,"",location.pathname+location.search)}catch{}
 if(!key){view="settings";draw();void pairNewDevice(invite)}
 else if(invite!==key){notice="This device already has a different pairing key. Export a backup before changing collections.";render()}
}
if(key)setTimeout(()=>{if(queue.length&&initialized)void flush();else void loadCloud()},300);
})();
