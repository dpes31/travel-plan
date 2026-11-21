import { createHmac } from "node:crypto";
import { request } from "node:https";
import { lookup } from "node:dns/promises";
import { BlockList } from "node:net";

const reserved = new BlockList();
for (const [base, bits] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],
  ["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.88.99.0",24],
  ["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],
  ["224.0.0.0",4],["240.0.0.0",4]]) reserved.addSubnet(base, bits);

export function callbackURL(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      !/(^|\.)(openai\.com|chatgpt\.com)$/.test(url.hostname)) throw new Error("callback_host");
  return url;
}

export async function postSigned(sub, id, payload) {
  const url = callbackURL(sub.url);
  const records = await lookup(url.hostname, {all:true, family:4});
  if (!records.length || records.some(r => reserved.check(r.address))) throw new Error("callback_address");
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now()/1000);
  const sign = key => "v1," + createHmac("sha256", Buffer.from(key.slice(6), "base64"))
    .update(id + "." + timestamp + "." + body).digest("base64");
  const keys = [sub.secret];
  if (sub.previous && sub.rotateUntil > Date.now()) keys.push(sub.previous);
  return new Promise((resolve, reject) => {
    const req = request(url, {method:"POST", agent:false, family:4, autoSelectFamily:false,
      lookup: (_hostname, _opts, done) => done(null, records[0].address, 4),
      signal: AbortSignal.timeout(8000), headers: {"Content-Type":"application/json",
        "webhook-id":id, "webhook-timestamp":String(timestamp), "webhook-signature":keys.map(sign).join(" "),
        "X-MCP-Subscription-Id":sub.id}}, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; if (text.length > 8192) req.destroy(new Error("response_size")); });
      res.on("error", reject);
      res.on("end", () => resolve({status:res.statusCode, text}));
    });
    req.on("error", reject);
    req.end(body);
  });
}
