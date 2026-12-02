import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync("C:/ChatServer/.env", "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const API = "http://localhost:5281/api";
const SVC = "conference.localhost";
const ROOM = "sub-send-probe";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (u) => { const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${u}@localhost`, exp: Math.floor(Date.now() / 1000) + 3600 }); return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
const short = (s) => s.toString().replace(/\s+/g, " ").slice(0, 300);

async function connect(u) {
  const c = client({ service: "ws://localhost:5280/ws", domain: "localhost", username: u, password: jwt(u) });
  c.stanzas = []; c.setMaxListeners(50); c.on("error", () => {}); c.on("stanza", s => c.stanzas.push(s));
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); });
  await sleep(1200);
  return c;
}

for (const u of ["qa", "qb"]) await api("register", { user: u, host: "localhost", password: crypto.randomBytes(12).toString("hex") });
await api("destroy_room", { name: ROOM, service: SVC });
await api("create_room_with_opts", { name: ROOM, service: SVC, host: "localhost", options: [
  { name: "persistent", value: "true" }, { name: "members_only", value: "true" }, { name: "anonymous", value: "false" },
  { name: "mam", value: "true" }, { name: "allow_subscription", value: "true" }] });
for (const u of ["qa", "qb"]) {
  await api("set_room_affiliation", { room: ROOM, service: SVC, user: u, host: "localhost", affiliation: "member" });
  await api("subscribe_room", { user: u, host: "localhost", nick: u, room: ROOM, service: SVC, nodes: ["urn:xmpp:mucsub:nodes:messages"] });
}

const qa = await connect("qa"), qb = await connect("qb");
const roomJid = `${ROOM}@${SVC}`;

console.log("== Abone ama ODAYA KATILMAMIS qa, odaya mesaj gonderiyor ==");
const b0 = qb.stanzas.length, a0 = qa.stanzas.length;
await qa.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "katilmadan-gonderildi")));
await sleep(2000);
console.log("qb (abone) aldi:", qb.stanzas.slice(b0).filter(s => s.is("message")).map(short));
console.log("qa'ya donen:", qa.stanzas.slice(a0).filter(s => s.is("message") || s.is("presence")).map(short));

console.log("\n== qa odaya KATILIR, sonra eski oturumu sert kapanir (stop() yok) ==");
await qa.send(xml("presence", { to: `${roomJid}/qa` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
await sleep(1200);
qa.socket?.end?.();
await sleep(1500);
const qa2 = await connect("qa");
const a1 = qa2.stanzas.length;
await qb.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "eski-oturum-varken")));
await sleep(2500);
console.log("qa YENI oturumu aldi:", qa2.stanzas.slice(a1).filter(s => s.is("message")).map(short));

await Promise.all([qa2, qb].map(c => c.stop().catch(() => {})));
await api("destroy_room", { name: ROOM, service: SVC });
process.exit(0);
