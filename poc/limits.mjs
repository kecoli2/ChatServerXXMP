import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost", MUC = "conference.localhost", API = "http://localhost:5281/api";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (u) => { const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${u}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 3600 }); return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();

function connect(user) {
  const c = client({ service: "ws://localhost:5280/ws", domain: DOMAIN, username: user, password: jwt(user) });
  c.stanzas = []; c.setMaxListeners(50);
  c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => {});
  return new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(c); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
}
async function mamBodies(c, withJid) {
  const queryid = crypto.randomUUID();
  const iq = xml("iq", { type: "set", id: queryid }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("x", { xmlns: "jabber:x:data", type: "submit" },
      xml("field", { var: "FORM_TYPE", type: "hidden" }, xml("value", {}, "urn:xmpp:mam:2")),
      xml("field", { var: "with" }, xml("value", {}, withJid)))));
  const before = c.stanzas.length;
  await c.iqCaller.request(iq, 10000);
  await sleep(500);
  return c.stanzas.slice(before).filter(s => s.is("message") && s.getChild("result", "urn:xmpp:mam:2"))
    .map(s => s.getChild("result", "urn:xmpp:mam:2").getChild("forwarded", "urn:xmpp:forward:0")?.getChild("message")?.getChildText("body"));
}

for (const u of ["alice", "bob"]) await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
const alice = await connect("alice"), bob = await connect("bob");

console.log("== Unicode ve mesaj boyutu ==");
const cases = [
  ["Turkce+Rusca+Arapca+Cince+emoji", "şğıİöüçŞĞ Привет мир مرحبا بالعالم 你好世界 😀🚚"],
  ["ASCII 1000", "a".repeat(1000)],
  ["ASCII 3000", "b".repeat(3000)],
  ["ASCII 6000", "c".repeat(6000)],
  ["ASCII 12000", "d".repeat(12000)],
  ["Kiril 3000 (6000 bayt)", "ж".repeat(3000)],
  ["Emoji 1500 (6000 bayt)", "😀".repeat(1500)],
];
const sent = [];
for (const [name, body] of cases) {
  const id = crypto.randomUUID();
  const tagged = body;
  const before = bob.stanzas.length;
  await alice.send(xml("message", { type: "chat", to: `bob@${DOMAIN}`, id }, xml("body", {}, tagged)));
  await sleep(900);
  const delivered = bob.stanzas.slice(before).some(s => s.is("message") && s.getChildText("body") === tagged);
  sent.push({ name, tagged, delivered });
}
const archived = await mamBodies(bob, `alice@${DOMAIN}`);
for (const s of sent) {
  const inArchive = archived.includes(s.tagged);
  console.log(`${s.delivered && inArchive ? "OK  " : "SORUN"}  ${s.name.padEnd(34)} teslim=${s.delivered} arsiv=${inArchive}`);
}

console.log("\n== Grup uye sayisi (muc_room.opts) ==");
for (const n of [20, 40, 60, 100, 150]) {
  const room = `limit-${n}`;
  await api("create_room_with_opts", { name: room, service: MUC, host: DOMAIN, options: [{ name: "persistent", value: "true" }, { name: "members_only", value: "true" }, { name: "mam", value: "true" }] });
  for (let i = 0; i < n; i++) {
    await api("set_room_affiliation", { room, service: MUC, user: crypto.randomUUID(), host: DOMAIN, affiliation: "member" });
  }
  console.log(`oda ${room}: ${n} uye eklendi`);
}
await Promise.all([alice, bob].map(c => c.stop().catch(() => {})));
process.exit(0);
