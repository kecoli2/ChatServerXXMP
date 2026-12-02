import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync("C:/ChatServer/.env", "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const API = "http://localhost:5281/api";
const SVC = "conference.localhost";
const ROOM = "sub-probe";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (u) => { const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${u}@localhost`, exp: Math.floor(Date.now() / 1000) + 3600 }); return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();

async function connect(u) {
  const c = client({ service: "ws://localhost:5280/ws", domain: "localhost", username: u, password: jwt(u) });
  c.stanzas = []; c.setMaxListeners(50); c.on("error", () => {}); c.on("stanza", s => c.stanzas.push(s));
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); });
  await sleep(1500);
  return c;
}
const short = (s) => s.toString().replace(/\s+/g, " ").slice(0, 330);

for (const u of ["pa", "pb"]) await api("register", { user: u, host: "localhost", password: crypto.randomBytes(12).toString("hex") });
await api("destroy_room", { name: ROOM, service: SVC });
console.log("oda:", await api("create_room_with_opts", { name: ROOM, service: SVC, host: "localhost", options: [
  { name: "persistent", value: "true" }, { name: "members_only", value: "true" }, { name: "anonymous", value: "false" },
  { name: "mam", value: "true" }, { name: "allow_subscription", value: "true" }] }));
for (const u of ["pa", "pb"]) await api("set_room_affiliation", { room: ROOM, service: SVC, user: u, host: "localhost", affiliation: "member" });
console.log("subscribe pb:", await api("subscribe_room", { user: "pb", host: "localhost", nick: "pb", room: ROOM, service: SVC, nodes: ["urn:xmpp:mucsub:nodes:messages"] }));
console.log("aboneler:", await api("get_subscribers", { room: ROOM, service: SVC }));

const pa = await connect("pa");
const pb = await connect("pb");
const roomJid = `${ROOM}@${SVC}`;
await pa.send(xml("presence", { to: `${roomJid}/pa` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
await sleep(1200);

console.log("\n== 1) pb ODAYA KATILMADAN (sadece abone) ==");
let before = pb.stanzas.length;
await pa.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "mesaj-1")));
await sleep(1500);
for (const s of pb.stanzas.slice(before).filter(x => x.is("message"))) console.log("pb aldi:", short(s));

console.log("\n== 2) pb odaya KATILIRSA (abone + katilimci) ==");
await pb.send(xml("presence", { to: `${roomJid}/pb` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
await sleep(1500);
before = pb.stanzas.length;
await pa.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "mesaj-2")));
await sleep(1500);
const got2 = pb.stanzas.slice(before).filter(x => x.is("message"));
console.log("pb mesaj-2 icin alinan stanza sayisi:", got2.length);
for (const s of got2) console.log("  ", short(s));

console.log("\n== 3) pb CEVRIMDISI iken ==");
await pb.stop().catch(() => {});
await sleep(2000);
await pa.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "mesaj-3-offline")));
await sleep(2000);
const q = spawnSync("docker", ["exec", "chat-postgres", "psql", "-U", "chat_app", "-d", "chatdb", "-At", "-c", "SELECT username, left(xml, 220) FROM spool WHERE username='pb' ORDER BY seq DESC LIMIT 2"], { encoding: "utf8" });
console.log("pb offline kuyrugu:", (q.stdout || "").trim() || "(BOS)");

await pa.stop().catch(() => {});
await api("destroy_room", { name: ROOM, service: SVC });
process.exit(0);
