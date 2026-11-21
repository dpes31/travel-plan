import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { apply, migrate, view } from "../lib/pohang-room.js";
import { rpc, dispatch, status } from "../lib/pohang-work.js";
import { callbackURL } from "../lib/pohang-webhook.js";

let value = migrate(), version = 0;
value.work = {from:0};
const store = {
  async read() {return {value:structuredClone(value),etag:version};},
  async save(tag, next) { if (tag !== version) return false; value = next; version++; return true; }
};
const secret = "whsec_"+randomBytes(32).toString("base64");
const sub = {name:"message.created",arguments:{room_id:"pohang-yeongdeok-2026-11"},
  delivery:{mode:"webhook",url:"https://chatgpt.com/fixture",secret}};
const ids = [];
const post = async (_sub, id, body) => {
  if (body.type === "verification") return {status:200,text:JSON.stringify({challenge:body.challenge})};
  ids.push(id);
  return {status:202,text:""};
};
const read = message_id => rpc(store,"tools/call",{name:"read_question",arguments:{message_id}});
const reply = (message_id,body) => rpc(store,"tools/call",{name:"reply_to_question",arguments:{message_id,body}});
assert.throws(()=>callbackURL("https://chatgpt.com.bad.example"));
assert.equal(status(value).subscribed,false);
await assert.rejects(rpc(store,"events/subscribe",sub,async()=>({status:200,text:'{}'})));
const first = apply(value,"guest","messages",{request_id:"q1",body:"내일 아점 먹을만한 곳 있어?"}).id;
await read(first);
await assert.rejects(reply(first,"fixture"));
const registration = await rpc(store,"events/subscribe",sub,post);
assert.equal((await rpc(store,"events/subscribe",sub,post)).id, registration.id);
await Promise.all([dispatch(store,post), dispatch(store,post)]);
assert.deepEqual(ids,["pohang-work-1"]);
await reply(first,"나비산기사식당");
const follow = apply(value,"guest","messages",{request_id:"q2",body:"다른 장소 없나?"}).id;
await dispatch(store,post);
const context = JSON.parse((await read(follow)).content[0].text);
assert.deepEqual(context.history.map(m=>m.body),["내일 아점 먹을만한 곳 있어?","나비산기사식당","다른 장소 없나?"]);
assert.match(context.stops.bansong.title,/반송정/);
assert.ok(context.planningNotes.bansong);
await Promise.all([reply(follow,"모의 답변 A"),reply(follow,"모의 답변 B")]);
assert.equal(value.messages.filter(m=>m.replyTo===follow).length,1);
assert.equal(value.version,1);
assert.ok(!JSON.stringify(view(value,"guest",0)).includes(secret));
await rpc(store,"events/unsubscribe",sub);
await rpc(store,"events/subscribe",sub,post);
await dispatch(store,post);
assert.equal(ids.length,2);
console.log("Work event protocol: challenge, queued human post, concurrent delivery, follow-up context, one reply, reconnect and room privacy passed (simulated receiver)");
