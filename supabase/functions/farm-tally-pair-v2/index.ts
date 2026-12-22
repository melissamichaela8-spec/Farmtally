// Farm Tally device pairing API.
// A random 256-bit pairing key acts as the sole secret for one farm collection.
// Supabase service credentials are read only inside the Edge Function.
const ORIGIN = "https://melissamichaela8-spec.github.io";
const SITE = "https://melissamichaela8-spec.github.io/Farmtally/";
const CORS = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Vary": "Origin"
};
function send(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" }
  });
}
async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}
function validData(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const farms = (data as Record<string,unknown>).farms;
  if (!Array.isArray(farms) || farms.length < 1 || farms.length > 300) return false;
  if (!farms.every((f: unknown) => f && typeof f === "object" && !Array.isArray(f))) return false;
  return JSON.stringify(data).length < 250000;
}
function env(name: string): string {
  return Deno.env.get(name) || "";
}
async function database(method: string, path: string, payload?: unknown) {
  const url = env("SUPABASE_URL");
  const secret = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !secret) throw new Error("Backend credentials unavailable");
  const response = await fetch(url + "/rest/v1/farm_tally_pair_vaults" + path,{
    method,
    headers:{
      "Authorization": "Bearer " + secret,
      "apikey": secret,
      "Content-Type": "application/json",
      "Prefer": "return=representation",
      "Cache-Control": "no-store"
    },
    body: payload ? JSON.stringify(payload) : undefined
  });
  const text = await response.text();
  let data: unknown = [];
  try {data = text ? JSON.parse(text) : []}catch{}
  if (!response.ok) {
    if (response.status === 409) return { code:409, rows:[] };
    // Do not expose backend errors or query details to callers.
    console.error("Farm Tally DB operation failed:",response.status);
    return { code:502, rows:[] };
  }
  return { code:response.status, rows:Array.isArray(data)?data:[] };
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:CORS});
  if (req.method !== "POST") return send({error:"Method not allowed"},405);
  const origin = req.headers.get("origin");
  if (origin && origin !== ORIGIN) return send({error:"Origin not allowed"},403);
  const size = Number(req.headers.get("content-length") || 0);
  if (size > 350000) return send({error:"Request too large"},413);
  try {
    const input = await req.json();
    const key = input?.key;
    if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(key))
      return send({error:"Invalid pairing key"},400);
    const action = input?.action;
    if (action !== "create" && action !== "read" && action !== "save" && action !== "patch")
      return send({error:"Unknown action"},400);
    const hash = await sha256("farm-tally-v1:" + key);
    const filter = "?key_hash=eq." + hash;
    if (action === "read") {
      const response = await database("GET",filter+"&select=data,revision,updated_at");
      if (response.code >= 400) return send({error:"Cloud unavailable"},502);
      if (!response.rows.length) return send({error:"No farms found for that pairing key"},404);
      const row = response.rows[0] as Record<string,unknown>;
      return send({data:row.data,revision:row.revision,updated_at:row.updated_at});
    }
    if (action === "patch") {
      const operationId=input.operationId;
      const patches=input.patches;
      if (typeof operationId !== "string" || !/^[a-zA-Z0-9_-]{12,120}$/.test(operationId)
        || !Array.isArray(patches) || patches.length < 1 || patches.length > 40)
        return send({error:"Invalid patch operation"},400);
      const backend=env("SUPABASE_URL"),serviceKey=env("SUPABASE_SERVICE_ROLE_KEY");
      if(!backend||!serviceKey)return send({error:"Backend unavailable"},503);
      const response=await fetch(backend+"/rest/v1/rpc/farm_tally_apply_patches",{
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":"Bearer "+serviceKey,
          "apikey":serviceKey,"Cache-Control":"no-store"},
        body:JSON.stringify({p_key_hash:hash,p_operation_id:operationId,p_patches:patches})
      });
      const result=await response.json().catch(()=>({}));
      if(!response.ok){
        const err=String(result?.message||"");
        if(err.includes("SYNC_CONFLICT")||err.includes("Farm not found"))
          return send({error:"Conflict: the other device changed this value. Your local changes are preserved.",conflict:true},409);
        console.error("Farm Tally patch error:",response.status,err.slice(0,160));
        return send({error:"Could not safely apply this change. Local data is preserved."},502);
      }
      return send(result);
    }
    if(action==="save"){
      return send({error:"Legacy full-farm uploads are disabled. Refresh the Farm Tally website to use the new sync system.",conflict:true},409);
    }
    if (!validData(input.data)) return send({error:"Farm data is invalid or too large"},400);
    if (action === "create") {
      const result = await database("POST","?select=revision",{
        key_hash:hash,data:input.data,revision:1
      });
      if (result.code === 409) return send({error:"A collection already uses that pairing key"},409);
      if (result.code >= 400 || !result.rows.length) return send({error:"Unable to create shared collection"},502);
      return send({revision:1});
    }
    const expected = input.expectedRevision;
    if (!Number.isSafeInteger(expected) || expected < 1)
      return send({error:"Invalid revision"},400);
    const result = await database("PATCH",filter+"&revision=eq."+expected+"&select=revision",{
      data:input.data,revision:expected+1,updated_at:new Date().toISOString()
    });
    if (result.code >= 400) return send({error:"Cloud unavailable"},502);
    if (!result.rows.length) return send({error:"Newer changes exist on the other device",conflict:true},409);
    return send({revision:expected+1});
  } catch(e) {
    console.error("Farm Tally pairing request error:",String(e));
    return send({error:"Cloud request failed. Your local farm counts are safe."},500);
  }
});
