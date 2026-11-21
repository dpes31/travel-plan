import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { apply, view } from "./pohang-room.js";
import { callbackURL, postSigned } from "./pohang-webhook.js";

const notes = JSON.parse(readFileSync(new URL("./pohang-planning-notes.json", import.meta.url)));
const roomId = "pohang-yeongdeok-2026-11";
const eventName = "message.created";
const object = properties => ({ type:"object", properties, required:Object.keys(properties), additionalProperties:false });
const source = {type:"integer", minimum:1};
const event = {name:eventName, description:"포항 공동방에 동행이 새 글을 남겼습니다.", delivery:["webhook"],
  inputSchema:object({room_id:{type:"string",enum:[roomId]}}), payloadSchema:object({room_id:{type:"string"}, message_id:source})};
const tools = [
  {name:"read_question", description:"해당 원문, 직전 대화, 승인된 현재 일정과 계획 당시의 대안·미확인 사실을 읽습니다.",
    inputSchema:object({message_id:source}), annotations:{readOnlyHint:true}},
  {name:"reply_to_question", description:"포항 공동방의 원문에 의견을 한 번 답합니다. 일정을 변경하지 않습니다.",
    inputSchema:object({message_id:source, body:{type:"string",maxLength:2000}}),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}}
];
const result = data => ({content:[{type:"text",text:JSON.stringify(data)}]});
function fail(code, message, data) { throw Object.assign(new Error(message), {code,data}); }

async function update(store, change) {
  for (let i=0; i<8; i++) {
    const {value, etag} = await store.read(true);
    const answer = change(value);
    if (!answer || await store.save(etag,value)) return answer;
    await delay(25 * (i+1));
  }
  fail(-32000, "Room busy");
}
export function status(room) { return {subscribed: (room.work?.sub?.expires ?? 0) > Date.now()}; }

function next(room) {
  if (!status(room).subscribed) return;
  const sub = room.work.sub;
  return room.messages.find(m => m.id > sub.cursor && !m.kind && m.sender !== "ai" &&
    !room.messages.some(r => r.sender === "ai" && r.replyTo === m.id));
}
export function needsDispatch(room) {
  return !!next(room) && !(room.work.sub.retryAt > Date.now());
}
export async function dispatch(store, post = postSigned) {
  for (let count=0; count<12; count++) {
    const job = await update(store, room => {
      if (!needsDispatch(room)) return;
      const sub = room.work.sub, m = next(room);
      sub.retryAt = Date.now()+20000;
      sub.ticket = randomUUID();
      m.workDetected ??= Date.now();
      return {sub:{...sub}, id:m.id, at:m.at};
    });
    if (!job) return;
    const eventId = "pohang-work-" + job.id;
    const payload = {eventId, name:eventName, timestamp:new Date(job.at).toISOString(),
      data:{room_id:roomId, message_id:job.id},cursor:null};
    let response;
    try { response = await post(job.sub,eventId,payload); } catch { response = {status:503}; }
    const accepted = response.status >= 200 && response.status < 300;
    await update(store, room => {
      const sub = room.work.sub;
      if (sub?.id !== job.sub.id || sub.ticket !== job.sub.ticket) return;
      delete sub.ticket;
      if (response.status === 410) { delete room.work.sub; return true; }
      if (accepted || response.status === 413) {
        sub.cursor = job.id;
        const m = room.messages.find(m => m.id === job.id);
        if (accepted) m.workDelivered = Date.now();
        else m.workDeliveryFailed = true;
        sub.retryAt = 0; sub.attempts = 0;
      } else {
        sub.attempts = (sub.attempts ?? 0)+1;
        sub.retryAt = Date.now() + Math.min(60000,1000*2**Math.min(sub.attempts,6));
        if (sub.attempts >= 8) delete room.work.sub;
      }
      return true;
    });
    if (!accepted) return;
  }
}

export async function rpc(store, method, p = {}, post = postSigned) {
  if (method === "initialize") return {protocolVersion:["2025-03-26","2025-06-18","2025-11-25"].includes(p.protocolVersion) ? p.protocolVersion : "2025-03-26",
    capabilities:{events:{}, tools:{}},serverInfo:{name:"pohang-work",version:"1.0.0"},
    instructions:"새 글을 받으면 read_question으로 원문을 읽고 앞선 문답과 현재 일정에 근거해 한국어로 답하세요. 대안 요청에는 앞서 추천한 곳을 제외하고 근거 있는 후보를 검토하세요. 답은 reply_to_question으로 같은 방에 남기세요. 기록에 없는 선정 이유는 단정하지 마세요."};
  if (method === "ping") return {};
  if (method === "events/list") return {events:[event]};
  if (method === "tools/list") return {tools};
  if (method === "events/subscribe" || method === "events/unsubscribe") {
    if (p.name !== eventName || p.arguments?.room_id !== roomId || Object.keys(p.arguments).length !== 1 ||
        p.delivery?.mode !== "webhook") fail(-32602,"Invalid subscription");
    let url;
    try { url = callbackURL(p.delivery.url).href; } catch { fail(-32602,"Invalid callback"); }
    const id = createHash("sha256").update([roomId,eventName,url].join("\n")).digest("hex");
    if (method === "events/unsubscribe") {
      await update(store, room => { if (room.work.sub?.id === id) { delete room.work.sub; return true; } });
      return {};
    }
    const secret = p.delivery.secret;
    if (typeof secret !== "string" || !/^whsec_[a-zA-Z0-9+/]{32,86}={0,2}$/.test(secret) ||
        Buffer.from(secret.slice(6),"base64").length > 64) fail(-32602,"Invalid signing key");
    if (p.ttlMs != null && (!Number.isSafeInteger(p.ttlMs) || p.ttlMs <= 0)) fail(-32602,"Invalid lifetime");
    const expires = Date.now()+Math.min(86400000,p.ttlMs ?? 86400000);
    const prior = (await store.read()).value.work.sub;
    if (prior && prior.id !== id && prior.expires > Date.now()) fail(-32000,"Another chat is subscribed");
    if (prior?.id !== id || prior.secret !== secret || prior.expires <= Date.now()) {
      const challenge = randomUUID();
      try {
        const res = await post({id,url,secret},"verify-"+randomUUID(), {type:"verification",challenge});
        const actual = Buffer.from(JSON.parse(res.text).challenge);
        if (res.status < 200 || res.status >= 300 || actual.length !== challenge.length ||
            !timingSafeEqual(actual,Buffer.from(challenge))) throw Error();
      } catch { fail(-32015,"Callback verification failed",{reason:"challenge_failed"}); }
    }
    await update(store, room => {
      const old = room.work.sub;
      if (old && old.id !== id && old.expires > Date.now()) fail(-32000,"Another chat is subscribed");
      const same = old?.id === id;
      room.work.sub = {...(same ? old : {}), id,url,secret,expires,cursor:same ? old.cursor : room.work.from,
        ...(same && old.secret !== secret ? {previous:old.secret,rotateUntil:Date.now()+60000} : {})};
      return true;
    });
    return {id,refreshBefore:new Date(expires).toISOString(),cursor:null,truncated:false};
  }
  if (method !== "tools/call") fail(-32601,"Unknown method");
  const id = p.arguments?.message_id;
  if (!Number.isSafeInteger(id) || id < 1) fail(-32602,"Invalid message ID");
  return result(await update(store, room => {
    const msg = room.messages.find(m => m.id === id && !m.kind && m.sender !== "ai");
    if (!msg) fail(-32602,"Question not found");
    if (p.name === "read_question") {
      const state = view(room,"ai",0);
      msg.workRead ??= Date.now();
      const history = room.messages.filter(m => m.id <= id).slice(-32).map(m => ({
        id:m.id,name:m.name,at:m.at,body:m.body,replyTo:m.replyTo,proposalId:m.proposalId
      }));
      return {id,history,stops:state.stops,overrides:state.items,context:state.context,planningNotes:notes,
        proposals:state.proposals,revisions:state.revisions,version:state.version};
    }
    if (p.name !== "reply_to_question") fail(-32602,"Unknown tool");
    if (!msg.workRead || !status(room).subscribed || id <= room.work.from) fail(-32000,"Read a subscribed question first");
    const previous = room.messages.find(m => m.replyTo === id && m.sender === "ai");
    if (previous) return {id:previous.id,duplicate:true};
    const reply = apply(room,"ai","messages",{replyTo:id,request_id:"room-reply-"+id,body:p.arguments.body});
    room.messages.at(-1).name = "포항 공동방 · 연결된 대화";
    return reply;
  }));
}
