/* Farm Tally optional cloud sync, using per-user Supabase storage. */
(function(){
"use strict";
const cfg=window.FARM_TALLY_SUPABASE||{};
const STORE="farm-tally-cloud-v1";
const DETAILS=(()=>{try{return JSON.parse(localStorage.getItem(STORE)||"{}")}catch{return {}}})();
let client=null,user=null,revision=Number(DETAILS.revision||0),pairedUser=DETAILS.userId||"",dirty=!!DETAILS.dirty;
let busy=false,conflict=false,checking=false,lastMessage="",lastCheck=0,saveTimer=null,pendingEmail="";
const configured=()=>!!(cfg.url&&cfg.publishableKey);
const isPaired=()=>!!user&&pairedUser===user.id;
const esc=x=>escapeHTML(x);
function remember(){localStorage.setItem(STORE,JSON.stringify({userId:pairedUser,revision,dirty}))}
function status(msg){lastMessage=msg;render()}
function button(action,label,cls="btn ghost"){return '<button type="button" class="'+cls+'" data-cloud="'+action+'">'+label+'</button>'}
function settingsHTML(){
  if(!configured())return '<article class="card"><h3>☁ Cloud sync</h3><p>Your farms are currently saved on this device. Cloud sync has been prepared but still needs the Supabase project connected by the site owner. Your counts remain safe here.</p><p class="muted">Until then, use Export backup and Import backup to move your counts between devices.</p></article>';
  if(!client)return '<article class="card"><h3>☁ Cloud sync</h3><p>Connecting to cloud service… Local saving is still available.</p></article>';
  let out='<article class="card"><h3>☁ Cloud sync</h3><p class="muted">Use the same email address on both devices, even if your Google accounts are different.</p>';
  if(!user){
    out+='<form id="cloud-login"><label class="field">Your email address<input name="email" type="email" autocomplete="email" placeholder="you@example.com" required></label><button class="btn" type="submit">Send sign-in code</button></form>';
    out+='<details style="margin:12px 0"><summary style="cursor:pointer;font-weight:700;color:#285e3c">Already set a password? Sign in without email</summary><form id="cloud-password-login"><label class="field">Email<input name="email" type="email" autocomplete="username" required></label><label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label><button class="btn" type="submit">Sign in with password</button></form></details>';
    out+='<p class="muted">Use the same email on your phone and tablet. Stay on this page, then enter the code from your email below.</p>';
    out+='<form id="cloud-verify"><label class="field">Email address<input name="email" type="email" autocomplete="email" value="'+esc(pendingEmail)+'" placeholder="you@example.com" required></label><label class="field">6-digit email code<input name="token" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,8}" maxlength="8" placeholder="123456" required></label><button class="btn" type="submit">Verify code and sign in</button></form>';
    out+='<p class="muted">The email must contain a code, not only a link. If it only contains a link, the Supabase email template needs changing as described in the setup instructions.</p>';
  }else{
    out+='<p><strong>Signed in:</strong> '+esc(user.email||"Farm Tally user")+'</p>';
    out+='<p class="tip">'+(isPaired()?(conflict?'⚠ Your device and cloud have different unsaved changes. Choose which copy to keep.':dirty?'Local changes waiting to sync.':'✓ Linked to this account. Changes sync automatically when online.'):'This device is not linked to this account yet. Choose where to start:')+'</p>';
    out+='<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700;color:#285e3c">Set or change a password for future sign-ins</summary><p class="muted">After you set a password, you can sign into Farm Tally on your other device without requesting an email every time.</p><form id="cloud-set-password"><label class="field">New password (at least 12 characters)<input name="password" type="password" autocomplete="new-password" minlength="12" required></label><button class="btn ghost" type="submit">Save password</button></form></details>';
    out+='<div class="buttons">';
    out+=button("pull","⬇ Use cloud data on this device","btn");
    out+=button("push","⬆ Upload this device to cloud");
    out+=button("check","↻ Check for changes");
    out+=button("logout","Sign out");
    out+='</div><p class="muted">Choosing a copy can replace the other one. Export a backup first if you have different counts on both devices. You will be asked to confirm.</p>';
  }
  if(lastMessage)out+='<p role="status" class="muted">'+esc(lastMessage)+'</p>';
  return out+'</article>';
}
function render(){const el=document.getElementById("cloud-settings");if(el)el.innerHTML=settingsHTML()}
function loadScript(src){return new Promise((resolve,reject)=>{const script=document.createElement("script");script.src=src;script.onload=resolve;script.onerror=()=>reject(new Error("Could not load cloud service"));document.head.append(script)})}
async function init(){
  if(!configured()){render();return}
  try{
    if(!window.supabase)await loadScript("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js");
    client=window.supabase.createClient(cfg.url,cfg.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
    client.auth.onAuthStateChange((event,session)=>{setTimeout(()=>sessionChanged(session),0)});
    const {data,error}=await client.auth.getSession();
    if(error)throw error;
    await sessionChanged(data.session);
    setInterval(()=>{if(document.visibilityState==="visible"&&isPaired()&&!dirty&&!busy)checkCloud(false)},20000);
    document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&isPaired())checkCloud(false)});
  }catch(e){status("Cloud unavailable: "+(e.message||"Connection error")+". Your local counts still work.")}
}
async function sessionChanged(session){
 const newUser=session?.user||null;
 const changed=(user?.id||"")!==(newUser?.id||"");
 user=newUser;
 if(changed){conflict=false;lastMessage=""}
 render();
 if(isPaired()&&!dirty&&!busy)await checkCloud(false);
}
function localChanged(){
  if(!isPaired()||conflict)return;
  dirty=true;remember();if(saveTimer)clearTimeout(saveTimer);
  saveTimer=setTimeout(saveCloud,750);
}
async function getRemote(){
  const {data,error}=await client.from("farm_tally_data").select("data,revision,updated_at").eq("user_id",user.id).maybeSingle();
  if(error)throw error;
  return data;
}
async function saveCloud(){
 if(!isPaired()||!dirty||busy||conflict||!navigator.onLine)return;
 busy=true;
 const snapshot=JSON.stringify(state);
 const expected=revision;
 try{
   const {data,error}=await client.rpc("farm_tally_save",{expected_revision:expected,new_data:JSON.parse(snapshot)});
   if(error)throw error;
   const row=Array.isArray(data)?data[0]:data;
   if(!row||!Number.isFinite(Number(row.saved_revision)))throw new Error("Cloud did not confirm the save");
   revision=Number(row.saved_revision);
   dirty=JSON.stringify(state)!==snapshot;
   remember();
   if(dirty){setTimeout(saveCloud,250)}else{lastMessage="All changes saved to the cloud.";render()}
 }catch(e){
   if(/SYNC_CONFLICT/i.test(e.message||"")){conflict=true;status("Cloud has newer changes. Export a backup, then choose Upload or Use cloud data to resolve the conflict.")}
   else status("Could not sync: "+(e.message||"Unknown error")+". Changes remain saved on this device.");
 }finally{busy=false}
}
async function checkCloud(showMessage=true){
 if(!user||busy||checking||conflict||!navigator.onLine)return;
 if(Date.now()-lastCheck<2000&&!showMessage)return;
 checking=true;lastCheck=Date.now();
 try{
   const row=await getRemote();
   if(!row){if(showMessage)status("No cloud backup yet. Upload this device when ready.");return}
   if(!isPaired()){if(showMessage)status("Cloud data is available. Choose 'Use cloud data on this device' to link it.");return}
   if(Number(row.revision)!==revision){
     if(dirty){conflict=true;status("This device and the cloud both changed. Export a backup and choose which copy to keep.");return}
     if(document.activeElement?.matches("input,select,textarea"))return;
     if(!Array.isArray(row.data?.farms)||!row.data.farms.length)throw new Error("Cloud data is invalid");
     state=row.data;revision=Number(row.revision);dirty=false;remember();selected=main().id;draw();
     if(showMessage)status("Latest farm counts downloaded.");
   }else if(showMessage)status("Your counts are up to date.");
 }catch(e){if(showMessage)status("Cloud check failed: "+e.message)}
 finally{checking=false}
}
async function pull(){
 if(!user||busy)return;
 if(!confirm("Replace this device's farm counts with the cloud copy? Export a local backup first if there are counts you need to keep."))return;
 busy=true;
 try{
   const row=await getRemote();
   if(!row||!Array.isArray(row.data?.farms)||!row.data.farms.length)throw new Error("No valid cloud data yet. Upload from your main device first.");
   state=row.data;selected=main().id;revision=Number(row.revision);pairedUser=user.id;dirty=false;conflict=false;remember();save();draw();status("Cloud counts downloaded. This device will now sync automatically.");
 }catch(e){status(e.message)}
 finally{busy=false}
}
async function push(){
 if(!user||busy)return;
 busy=true;
 try{
   const row=await getRemote();
   const existing=!!row;
   if(existing&&!confirm("Replace the cloud copy with ALL counts currently on this device? Another device may have newer data. Export backups first."))return;
   if(!existing&&!confirm("Upload this device's farms and counts as your starting cloud copy?"))return;
   const {data,error}=await client.rpc("farm_tally_save",{expected_revision:existing?Number(row.revision):0,new_data:state});
   if(error)throw error;
   const saved=Array.isArray(data)?data[0]:data;
   revision=Number(saved.saved_revision);pairedUser=user.id;dirty=false;conflict=false;remember();status("This device's data uploaded. Automatic syncing is on.");
 }catch(e){status("Upload failed: "+e.message+". Local counts were not deleted.")}
 finally{busy=false}
}
async function login(email){
 if(!client)return;
 // The redirect setting belongs under options, not at the root of credentials.
 // For code-only emails, Supabase does not need to navigate to this URL.
 const {error}=await client.auth.signInWithOtp({email,options:{emailRedirectTo:location.origin+location.pathname}});
 if(error)throw error;
 pendingEmail=email;
 status("Sign-in email sent. Copy the 6-digit code here without leaving Farm Tally.");
}
async function verifyCode(email,token){
 if(!client)return;
 const {data,error}=await client.auth.verifyOtp({email,token,type:"email"});
 if(error)throw error;
 if(!data?.session)throw new Error("The code wasn't accepted. Check the email and try again.");
 pendingEmail="";
 await sessionChanged(data.session);
 status("Signed in successfully. Choose your phone's existing counts or download your cloud counts.");
}
document.addEventListener("submit",async e=>{
 const id=e.target.id;
 if(!["cloud-login","cloud-verify","cloud-password-login","cloud-set-password"].includes(id))return;
 e.preventDefault();
 const formData=new FormData(e.target);
 const email=String(formData.get("email")||"").trim();
 const password=String(formData.get("password")||"");
 if(id==="cloud-login"){
   if(!email)return;
   try{await login(email)}catch(ex){
     const limit=/rate limit/i.test(ex.message||"");
     status(limit?"Supabase has reached its email limit. Do not keep requesting emails. If you already have a password, use password sign-in; otherwise try again after the email limit resets.":"Could not send sign-in email: "+ex.message)
   }
 }else if(id==="cloud-verify"){
   if(!email)return;
   const token=String(formData.get("token")||"").trim().replace(/\\s+/g,"");
   try{await verifyCode(email,token)}catch(ex){status("Could not verify code: "+ex.message)}
 }else if(id==="cloud-password-login"){
   if(!email||!password)return;
   try{
     const {data,error}=await client.auth.signInWithPassword({email,password});
     if(error)throw error;
     await sessionChanged(data.session);
     status("Signed in using your password.");
   }catch(ex){status("Password sign-in failed: "+ex.message)}
 }else if(id==="cloud-set-password"){
   if(!user||password.length<12){status("Sign in first and use a password of at least 12 characters.");return}
   try{
     const {error}=await client.auth.updateUser({password});
     if(error)throw error;
     status("Password saved. You can now sign in on your phone or tablet without another email.");
   }catch(ex){status("Could not save password: "+ex.message)}
 }
});
document.addEventListener("click",async e=>{
 const button=e.target.closest("button[data-cloud]");
 if(!button)return;
 const action=button.dataset.cloud;
 if(action==="pull")await pull();
 else if(action==="push")await push();
 else if(action==="check")await checkCloud(true);
 else if(action==="logout"&&client){await client.auth.signOut();user=null;conflict=false;status("Signed out. Local counts are still saved on this device.")}
});
window.farmCloud={settingsHTML,localChanged,checkCloud};
init();
})();
