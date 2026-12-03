import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost", MUC = "conference.localhost", API = "http://localhost:5281/api";
const A = "probe-sig-a", B = "probe-sig-b", C = "probe-sig-c", ROOM = "probe-sig-room";
const room = `${ROOM}@${MUC}`;
const NS = { reactions: "urn:xmpp:reactions:0", markers: "urn:xmpp:chat-markers:0", receipts: "urn:xmpp:receipts", hints: "urn:xmpp:hints", reply: "urn:xmpp:reply:0", forward: "urn:repzone:chat:0", event: "http://jabber.org/protocol/pubsub#event" };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
const psql = (q) => spawnSync("docker", ["exec", "chat-postgres", "psql", "-U", "chat_app", "-d", "chatdb", "-tAc", q], { encoding: "utf8" }).stdout.trim();
const pushRows = (u) => Number(psql(`select count(*) from push_session where username='${u}'`));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};
async function connect(user) {
  const c = client({ service: "ws://localhost:5280/ws", domain: DOMAIN, username: user, password: jwt(user) });
  c.stanzas = []; c.setMaxListeners(50); c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => { });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return c;
}
const unwrap = (m) => m.getChild("event", NS.event)?.getChild("items")?.getChild("item")?.getChild("message") ?? m;
const received = (c, id) => c.stanzas.filter(s => s.is("message") && !s.getChild("result", "urn:xmpp:mam:2")).map(unwrap).filter(m => m.attrs.id === id);
async function archive(c, to) {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(unwrap(r.getChild("forwarded", "urn:xmpp:forward:0").getChild("message"))); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set", ...(to ? { to } : {}) }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "100"), xml("before")))), 8000);
  await sleep(300); c.off("stanza", h);
  return items;
}
const group = async (c, ...kids) => { const id = crypto.randomUUID(); await c.send(xml("message", { type: "groupchat", to: room, id }, ...kids)); return id; };
const store = () => xml("store", { xmlns: NS.hints });
const reaction = (target, ...emoji) => xml("reactions", { xmlns: NS.reactions, id: target }, ...emoji.map(e => xml("reaction", {}, e)));

console.log("== Govdesiz grup mesajlari (MUC/Sub, odaya katilmadan) ==");
for (const u of [A, B, C]) await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
try {
  await api("create_room_with_opts", { name: ROOM, service: MUC, host: DOMAIN, options: [{ name: "persistent", value: "true" }, { name: "members_only", value: "true" }, { name: "mam", value: "true" }, { name: "allow_subscription", value: "true" }] });
  for (const u of [A, B, C]) {
    await api("set_room_affiliation", { room: ROOM, service: MUC, user: u, host: DOMAIN, affiliation: "member" });
    await api("subscribe_room", { user: u, host: DOMAIN, nick: u, room: ROOM, service: MUC, nodes: ["urn:xmpp:mucsub:nodes:messages"] });
  }
  const a = await connect(A);
  let b = await connect(B);
  const c = await connect(C);

  const msg = await group(a, xml("body", {}, "govdeli mesaj"), xml("markable", { xmlns: NS.markers }), xml("reply", { xmlns: NS.reply, id: "x", to: `${room}/${B}` }), xml("forward-mark", { xmlns: NS.forward }));
  await sleep(1000);
  const got = received(b, msg)[0];
  check("Govdeli mesajin markable, reply ve forward-mark alanlari iletiliyor", !!got?.getChild("markable", NS.markers) && !!got?.getChild("reply", NS.reply) && !!got?.getChild("forward-mark", NS.forward));

  const cases = [
    ["Tepki", () => [reaction(msg, "👍"), store()], (m) => m.getChild("reactions", NS.reactions)?.getChildText("reaction") === "👍"],
    ["Tepki kaldirma (bos reactions)", () => [reaction(msg), store()], (m) => !!m.getChild("reactions", NS.reactions) && !m.getChild("reactions", NS.reactions).getChild("reaction")],
    ["Teslim (received)", () => [xml("received", { xmlns: NS.receipts, id: msg }), store()], (m) => m.getChild("received", NS.receipts)?.attrs.id === msg],
    ["Okundu (displayed)", () => [xml("displayed", { xmlns: NS.markers, id: msg }), store()], (m) => m.getChild("displayed", NS.markers)?.attrs.id === msg],
  ];
  const sent = [];
  for (const [name, kids, ok] of cases) {
    const id = await group(b, ...kids());
    await sleep(900);
    sent.push([name, id, ok]);
    const toA = received(a, id)[0], toC = received(c, id)[0], echo = received(b, id)[0];
    check(`${name}: diger abonelere iletiliyor, gonderen yanki aliyor`, !!toA && ok(toA) && !!toC && ok(toC) && !!echo, `a=${!!toA} c=${!!toC} yanki=${!!echo}`);
    check(`${name}: gonderen nick'i from'da`, toA?.attrs.from === `${room}/${B}`, toA?.attrs.from);
  }
  const roomArchive = await archive(a, room);
  const own = await archive(a);
  for (const [name, id, ok] of sent) {
    const r = roomArchive.find(m => m.attrs.id === id);
    check(`${name}: oda arsivinde saklaniyor`, !!r && ok(r));
    console.log(`BILGI  ${name}: abonenin kendi arsivinde ${own.some(m => m.attrs.id === id) ? "var" : "yok"}`);
  }
  const noStore = await group(b, xml("received", { xmlns: NS.receipts, id: msg }));
  await sleep(900);
  console.log(`BILGI  store ipucu olmadan: oda arsivinde ${(await archive(a, room)).some(m => m.attrs.id === noStore) ? "var" : "yok"}`);

  await b.iqCaller.request(xml("iq", { type: "set" }, xml("enable", { xmlns: "urn:xmpp:push:0", jid: "push.localhost", node: "probe-bilinmeyen-dugum" })), 8000);
  await b.stop();
  await sleep(1500);
  check("Cevrimdisi abonede push kaydi hazir", pushRows(B) === 1, `${pushRows(B)}`);
  const offline = [];
  for (const [name, kids] of cases) offline.push([name, await group(a, ...kids())]);
  await sleep(4000);
  check("Govdesiz grup mesajlari push URETMEDI", pushRows(B) === 1, `${pushRows(B)}`);
  await group(a, xml("body", {}, "push kontrol"));
  await sleep(4000);
  check("Kontrol: govdeli grup mesaji push uretti (bilinmeyen dugum kaydi silindi)", pushRows(B) === 0, `${pushRows(B)}`);
  b = await connect(B);
  await sleep(1200);
  for (const [name, id] of offline) console.log(`BILGI  ${name}: cevrimdisi abone baglaninca ${received(b, id).length ? "teslim edildi" : "teslim edilmedi (oda arsivinden okunmali)"}`);

  const direct = crypto.randomUUID();
  await a.send(xml("message", { type: "chat", to: `${B}@${DOMAIN}`, id: direct }, reaction("hedef", "❤️"), store()));
  await sleep(1200);
  check("1:1 tepki iletiliyor", received(b, direct).length === 1);
  check("1:1 tepki iki arsivde de saklaniyor", (await archive(a)).some(m => m.attrs.id === direct) && (await archive(b)).some(m => m.attrs.id === direct));

  await Promise.all([a, b, c].map(x => x.stop().catch(() => { })));
} finally {
  await api("destroy_room", { name: ROOM, service: MUC });
  for (const u of [A, B, C]) await api("unregister", { user: u, host: DOMAIN });
  await sleep(500);
  psql(`delete from archive where username='${room}' or username like 'probe-sig-%'; delete from spool where username like 'probe-sig-%'`);
  const left = psql(`select (select count(*) from archive where username like 'probe-sig-%') + (select count(*) from spool where username like 'probe-sig-%') + (select count(*) from push_session where username like 'probe-sig-%')`);
  console.log(`BILGI  Deneme kullanicilarindan kalan kayit: ${left}`);
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
