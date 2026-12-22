/* Farm Tally secure device pairing, no email and no account required. */
(function(){
"use strict";
const API="https://wkdxbramkyjkvihshbwd.supabase.co/functions/v1/farm-tally-pair";
const STORAGE="farm-tally-device-pair-v1";
const SITE="https://melissamichaela8-spec.github.io/Farmtally/";
const old=(()=>{try{return JSON.parse(localStorage.getItem(STORAGE)||"{}")}catch{return {}}})();
let key=typeof old.key==="string"?old.key:"";
let revision=Number.isSafeInteger(old.revision)?old.revision:0;
let dirty=!!old.dirty;
let busy=false, conflict=false, notice="", lastCheck=0, timer=null;
let draft="";
let ready=!!key,monitorStarted=false,serverFarmCount=null,lastVerified=0;
function persist(){if(key)localStorage.setItem(STORAGE,JSON.stringify({key,revision,dirty}));else localStorage.removeItem(STORAGE)}
function toast(text){notice=text;render()}
function esc(s){return escapeHTML(s)}
function validData(data){return Array.isArray(data?.farms)&&data.farms.length>0}
function newKey(){const bytes=crypto.getRandomValues(new Uint8Array(32));let binary="";bytes.forEach(b=>binary+=String.fromCharCode(b));return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=/g,"")}
function extractKey(s){
 let t=String(s||"").trim();
 try{if(t.includes("#")){const u=new URL(t,location.href);t=new URLSearchParams(u.hash.slice(1)).get("pair")||""}}catch{}
 if(t.startsWith("pair="))t=t.slice(5);
 return /^[A-Za-z0-9_-]{43}$/.test(t)?t:null;
}
async function api(action,params={},authKey=key){
 if(!authKey)throw Error("No pairing key is linked to this device.");
 if(!navigator.onLine)throw Error("This device is offline. Your counts are still saved here.");
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),15000);
 try{
  const res=await fetch(API,{method:"POST",mode:"cors",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,key:authKey,...params}),signal:controller.signal});
  const json=await res.json().catch(()=>({}));
  if(!res.ok){const e=new Error(json.error||"The shared farm collection is unavailable.");e.conflict=!!json.conflict;e.code=res.status;throw e}
  return json;
 }catch(e){if(e.name==="AbortError")throw Error("Cloud check timed out. Your counts remain saved on this device.");throw e}
 finally{clearTimeout(timeout)}
}
function shareLink(){return SITE+"#pair="+key}
function statusHTML(){
 let out='<article class="card"><h3>🔗 Share farms between devices</h3><p class="muted">No emails, Google accounts or sign-in links. Your phone and tablet can use one private shared collection.</p>';
 if(!ready){
  out+='<p class="tip">On the device that already has all your farm counts, choose <strong>Start sharing these farms</strong>. Keep its pairing link private. Then open that link on your other device.</p>';
  out+='<div class="buttons"><button type="button" class="btn" data-pair="create">Start sharing these farms</button></div>';
  out+='<details style="margin-top:16px"><summary style="cursor:pointer;font-weight:750">Already have a pairing link? Join here</summary>'+joinForm()+'</details>';
 }else{
  out+='<p class="tip">'+(conflict?'⚠ Sync paused. This device and cloud differ; review both copies before replacing either.':dirty?'📱 Changes saved on this device. Cloud upload is still pending.':lastVerified?'✓ Cloud checked. This device is connected to the shared collection.':'🔗 Device paired. Cloud contents have not been checked in this session yet.')+'</p>';
  out+='<label class="field">Your private pairing link<input id="pair-link" readonly value="'+esc(shareLink())+'" aria-label="Private pairing link"></label>';
  out+='<div class="buttons"><button type="button" class="btn" data-pair="copy">📋 Copy pairing link</button><button type="button" class="btn ghost" data-pair="check">↻ Check sync</button><button type="button" class="btn ghost" data-pair="get">⬇ Restore shared farms</button></div>';
  out+='<p class="muted">Device: '+(Array.isArray(state?.farms)?state.farms.length:0)+' farm(s) · Shared: '+(Number.isFinite(serverFarmCount)?serverFarmCount+' farm(s)':'not checked')+' · Last cloud check: '+(lastVerified?new Date(lastVerified).toLocaleTimeString():'not checked')+'</p>';
  if(conflict)out+='<div class="buttons"><button type="button" class="btn ghost" data-pair="get">Use shared copy</button><button type="button" class="btn ghost" data-pair="replace">Upload this device instead</button></div>';
  out+='<details style="margin-top:16px"><summary style="cursor:pointer;font-weight:750">Change or disconnect pairing</summary><p class="muted">Disconnecting does not delete your farm counts on this device or the shared copy. Export a backup before switching collections.</p>'+joinForm()+'<div class="buttons"><button type="button" class="btn danger" data-pair="disconnect">Disconnect this device</button></div></details>';
 }
 if(notice)out+='<p class="muted" role="status">'+esc(notice)+'</p>';
 out+='<p class="muted">Keep the pairing link secret. Anyone with the full link can read or change these farm counts. Save a backup in Settings so you can recover if the link is lost.</p></article>';
 return out;
}
function joinForm(){return '<form id="pair-join"><label class="field">Paste a pairing link or key<input name="pair" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste your private link" required></label><button class="btn" type="submit">Join shared farms</button></form>'}
function render(){const el=document.getElementById("cloud-settings");if(el)el.innerHTML=statusHTML()}
function localChanged(){
 if(!ready)return;
 dirty=true;persist();render();if(timer)clearTimeout(timer);
 if(!conflict)timer=setTimeout(()=>syncSave(),850);
}
async function syncSave(){
 if(!ready||busy||conflict||!dirty||!navigator.onLine)return;
 busy=true;
 const snapshot=JSON.stringify(state),expected=revision;
 try{
  // Preflight: a device with an incomplete/stale farm list must never erase cloud farms.
  const remote=await api("read");
  const remoteFarms=remote.data?.farms;
  const localFarms=JSON.parse(snapshot).farms;
  if(!Array.isArray(remoteFarms)||!Array.isArray(localFarms))throw Error("Unable to verify the complete farm list.");
  const localIds=new Set(localFarms.map(f=>f.id));
  const cloudOnly=remoteFarms.filter(f=>!localIds.has(f.id));
  if(cloudOnly.length){
    conflict=true;
    toast("Sync paused: this device is missing "+cloudOnly.length+" farm(s) that are safely stored in the cloud. Export a backup, then select Use shared copy in Settings to restore them. No farms were overwritten.");
    return;
  }
  if(Number(remote.revision)!==expected){
    conflict=true;
    toast("Sync paused because another device has newer changes. Your counts remain saved here. Check Settings to choose which copy to keep.");
    return;
  }
  const result=await api("save",{data:JSON.parse(snapshot),expectedRevision:expected});
  revision=Number(result.revision);
  lastVerified=Date.now();serverFarmCount=localFarms.length;
  dirty=JSON.stringify(state)!==snapshot;
  persist();
  if(dirty)timer=setTimeout(()=>syncSave(),400);else{notice="All changes synced.";render()}
 }catch(e){
  if(e.conflict){conflict=true;toast("Both devices changed. Export a backup and choose which copy to keep.")}
  else toast("Could not sync yet: "+e.message);
 }finally{busy=false}
}
async function readRemote(manual=false){
 if(!ready||busy||!navigator.onLine)return;
 if(Date.now()-lastCheck<1800)return;
 lastCheck=Date.now();busy=true;
 try{
  const remote=await api("read");
  if(!validData(remote.data))throw Error("The shared data is invalid.");
  serverFarmCount=remote.data.farms.length;
  lastVerified=Date.now();
  const remoteChanged=Number(remote.revision)!==revision||JSON.stringify(remote.data)!==JSON.stringify(state);
  if(remoteChanged){
   if(dirty){
     conflict=true;
     toast("Sync paused: this device has changes that differ from the cloud. Your cloud farms are safe. Export a backup, then choose which copy to use in Settings.");
     return;
   }
   // Do not interrupt an active material count input, or the mobile keyboard.
   if(document.activeElement?.matches("input:not([readonly]),select,textarea")){
     if(manual)toast("Tap outside the current input and check again. Your cloud still has "+serverFarmCount+" farms.");
     return;
   }
   // Keep the previous device snapshot in case this cloud version lacks newer counts.
   try{localStorage.setItem("farm-tally-before-auto-sync",JSON.stringify({savedAt:new Date().toISOString(),data:state}));}catch(e){console.warn("Could not keep auto-sync recovery copy",e)}
   state=remote.data;revision=Number(remote.revision);dirty=false;persist();
   selected=main().id;
   save(); // IMPORTANT: keep the downloaded farm list after page reload.
   draw();
   toast("Latest shared farms and counts saved to this device.");
  }else if(dirty){setTimeout(syncSave,100)}
  else if(manual)toast("Verified with the cloud: "+serverFarmCount+" farm(s). This device has "+state.farms.length+" farm(s).");
 }catch(e){toast("Sync check failed: "+e.message)}
 finally{busy=false}
}
async function create(){
 if(busy||ready)return;
 if(!confirm("Start sharing this device's farms? Your current counts will be copied to a private cloud collection. Export a backup first if you want an extra copy."))return;
 busy=true;toast("Creating your private shared farm collection…");
 try{
  const secret=newKey();
  const remote=await api("create",{data:state},secret);
  key=secret;ready=true;revision=Number(remote.revision)||1;dirty=false;conflict=false;persist();
  beginMonitoring();toast("Your farms are ready to share. Copy the pairing link to your other device.");
 }catch(e){toast("Could not create collection: "+e.message+". Your local counts are safe.")}
 finally{busy=false}
}
async function join(value){
 const secret=extractKey(value);
 if(!secret){toast("That is not a valid Farm Tally pairing link.");return}
 if(busy)return;
 busy=true;
 try{
  const remote=await api("read",{},secret);
  if(!validData(remote.data))throw Error("The shared farms could not be read.");
  if(!confirm("Use the shared farms on this device? This will replace the counts shown here. Export a backup first if you need this device's current counts."))return;
  key=secret;ready=true;revision=Number(remote.revision);dirty=false;conflict=false;persist();
  state=remote.data;selected=main().id;save();draw();
  beginMonitoring();toast("Connected! This device now uses the same farms as your other device.");
 }catch(e){toast("Unable to join: "+e.message+". Local counts have not been changed.")}
 finally{busy=false}
}
async function getShared(){
 if(!ready||busy)return;
 if(!confirm("Replace this device's farm counts with the shared version? Export a backup first if you need your current local changes."))return;
 busy=true;
 try{
  const remote=await api("read");
  if(!validData(remote.data))throw Error("Shared data is invalid");
  serverFarmCount=remote.data.farms.length;lastVerified=Date.now();
  // Preserve the local version before explicitly restoring a cloud snapshot.
  localStorage.setItem("farm-tally-before-restore",JSON.stringify({savedAt:new Date().toISOString(),data:state}));
  state=remote.data;selected=main().id;save();revision=Number(remote.revision);dirty=false;conflict=false;persist();draw();
  toast("This device now has the shared counts.");
 }catch(e){toast("Could not download shared counts: "+e.message)}
 finally{busy=false}
}
async function replaceShared(){
 if(!ready||busy)return;
 if(!confirm("Replace the SHARED farms with this device's counts? Your other device will receive this copy. Export a backup before continuing."))return;
 busy=true;
 try{
  const current=await api("read");
  if(!validData(current.data))throw Error("Shared farm data could not be verified.");
  const localIds=new Set((state.farms||[]).map(f=>f.id));
  const cloudOnly=current.data.farms.filter(f=>!localIds.has(f.id));
  if(cloudOnly.length){
    conflict=true;
    toast("Upload blocked to protect "+cloudOnly.length+" farm(s) missing from this device. Your complete shared collection is still safe. Export a backup, then choose Use shared copy.");
    return;
  }
  const result=await api("save",{data:state,expectedRevision:Number(current.revision)});
  revision=Number(result.revision);dirty=false;conflict=false;persist();
  toast("Shared collection updated from this device.");
 }catch(e){conflict=!!e.conflict;toast("Could not upload your copy: "+e.message+". Your local data is untouched.")}
 finally{busy=false}
}
async function copyLink(){
 if(!ready)return;
 try{await navigator.clipboard.writeText(shareLink());toast("Pairing link copied. Open it on your tablet or send it privately to yourself.")}
 catch{const input=document.getElementById("pair-link");input?.focus();input?.select();toast("Select and copy the link above, then open it on your other device.")}
}
function disconnect(){
 if(!ready)return;
 if(!confirm("Stop syncing this device? Its current farm counts will remain saved here."))return;
 key="";ready=false;revision=0;dirty=false;conflict=false;persist();toast("Disconnected. Your farm counts are still saved on this device.");
}
document.addEventListener("submit",e=>{
 if(e.target.id!=="pair-join")return;
 e.preventDefault();
 const value=new FormData(e.target).get("pair");
 join(value);
});
document.addEventListener("click",e=>{
 const button=e.target.closest("button[data-pair]");if(!button)return;
 const action=button.dataset.pair;
 if(action==="create")create();
 else if(action==="copy")copyLink();
 else if(action==="check"){lastCheck=0;readRemote(true)}
 else if(action==="disconnect")disconnect();
 else if(action==="get")getShared();
 else if(action==="replace")replaceShared();
});
function beginMonitoring(){
 if(monitorStarted)return;
 monitorStarted=true;
 setInterval(()=>{if(ready&&document.visibilityState==="visible"&&!busy&&!conflict){if(dirty)syncSave();else readRemote()}},12000);
 document.addEventListener("visibilitychange",()=>{if(ready&&document.visibilityState==="visible"&&!busy){if(dirty)syncSave();else readRemote()}});
 setTimeout(()=>{if(ready){if(dirty)syncSave();else readRemote()}},1500);
}
function start(){
 const match=new URLSearchParams(location.hash.replace(/^#/,"")).get("pair");
 if(match){
  try{history.replaceState(null,"",location.pathname+location.search)}catch{}
  draft=match;
  view="settings";draw();
  if(!ready){toast("Pairing link detected. Confirm to connect your farms.");join(draft)}
  else{toast("This device already has a pairing key. You can join a different collection in Settings.");}
 }
 render();
 if(ready)beginMonitoring();
}

window.farmCloud={settingsHTML:statusHTML,localChanged,checkCloud:readRemote};
start();
})();
