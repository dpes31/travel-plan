import { createHash, timingSafeEqual } from "node:crypto";
import { roomStore } from "./pohang-collab.js";
import { dispatch, rpc } from "../lib/pohang-work.js";

const json = (data,status=200) => Response.json(data,{status,headers:{"cache-control":"private, no-store"}});
export default {async fetch(request) {
  const env = process.env;
  if (env.VERCEL_ENV !== "preview" || !env.BLOB_READ_WRITE_TOKEN ||
      !/^[a-f0-9]{64}$/.test(env.POHANG_PREVIEW_AI_SHA256 ?? "")) return json({},404);
  const key = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.get("authorization"));
  if (!key || !timingSafeEqual(createHash("sha256").update(key[1]).digest(),Buffer.from(env.POHANG_PREVIEW_AI_SHA256,"hex"))) return json({},401);
  if (request.method !== "POST") return json({},405);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return json({},415);
  const body = await request.text();
  if (Buffer.byteLength(body) > 16000) return json({},413);
  let input;
  try { input = JSON.parse(body); } catch { return json({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}},400); }
  if (input?.jsonrpc !== "2.0" || typeof input.method !== "string") return json({jsonrpc:"2.0",id:null,error:{code:-32600,message:"Invalid request"}},400);
  if (input.id == null) return new Response(null,{status:202});
  const envelope = {jsonrpc:"2.0",id:input.id};
  try {
    const store = roomStore(await import("@vercel/blob"),true);
    const result = await rpc(store,input.method,input.params);
    if (input.method === "events/subscribe") {
      const {waitUntil} = await import("@vercel/functions");
      waitUntil(dispatch(store).catch(err => console.error("pohang subscription",err.name)));
    }
    return json({...envelope,result});
  } catch (e) {
    return json({...envelope,error:Number.isInteger(e.code) ? {code:e.code,message:e.message,data:e.data} :
      {code:-32603,message:"Room operation failed"}});
  }
}};
