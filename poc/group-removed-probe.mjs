import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost", API = "http://localhost:5281/api";
const A = "probe-rm-a", B = "probe-rm-b";
const NS = { hints: "urn:xmpp:hints", repzone: "urn:repzone:chat:0" };
const ROOM = "gprobe@conference.localhost", NAME = "Saha Ekibi İŞÇĞÜÖ", BY = "Çağrı Öztürk";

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
  c.stanzas = []; c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => { });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return c;
}
const received = (c, id) => c.stanzas.filter(s => s.is("message") && !s.getChild("result", "urn:xmpp:mam:2") && s.attrs.id === id);
async function archive(c) {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(r.getChild("forwarded", "urn:xmpp:forward:0")); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set" }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "100"), xml("before")))), 8000);
  await sleep(300); c.off("stanza", h);
  return items;
}
const archived = async (c, id) => (await archive(c)).find(f => f.getChild("message").attrs.id === id);
const intact = (m) => {
  const e = m?.getChild("group-removed", NS.repzone);
  return !!e && m.attrs.type === "chat" && !m.getChild("body") && e.attrs.room === ROOM && e.attrs.name === NAME && e.attrs.by === BY;
};
const signal = async (from, to) => {
  const id = crypto.randomUUID();
  await from.send(xml("message", { type: "chat", to: `${to}@${DOMAIN}`, id },
    xml("group-removed", { xmlns: NS.repzone, room: ROOM, name: NAME, by: BY }), xml("store", { xmlns: NS.hints })));
  return id;
};

console.log("== Gruptan cikarma sinyali (govdesiz group-removed) ==");
for (const u of [A, B]) await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
try {
  const a = await connect(A);
  let b = await connect(B);

  const live = await signal(a, B);
  await sleep(1200);
  check("Cevrimici alici sinyali eksiksiz aliyor", received(b, live).length === 1 && intact(received(b, live)[0]));
  check("Alicinin arsivine yaziliyor", intact((await archived(b, live))?.getChild("message")));
  check("Gonderenin arsivine de yaziliyor", intact((await archived(a, live))?.getChild("message")));

  await b.iqCaller.request(xml("iq", { type: "set" }, xml("enable", { xmlns: "urn:xmpp:push:0", jid: "push.localhost", node: "probe-bilinmeyen-dugum" })), 8000);
  await b.stop();
  await sleep(1500);
  check("Cevrimdisi alicida push kaydi hazir", pushRows(B) === 1, `${pushRows(B)}`);
  const sentAt = Date.now();
  const offline = await signal(a, B);
  await sleep(4000);
  check("Sinyal push URETMIYOR", pushRows(B) === 1, `${pushRows(B)}`);
  check("Cevrimdisi kuyruga giriyor", Number(psql(`select count(*) from spool where username='${B}'`)) === 1);
  b = await connect(B);
  await sleep(1500);
  const late = received(b, offline)[0];
  const stamp = Date.parse(late?.getChild("delay", "urn:xmpp:delay")?.attrs.stamp ?? "");
  check("Cevrimdisi alici baglaninca sinyali eksiksiz aliyor (bir kez)", received(b, offline).length === 1 && intact(late));
  check("Teslimde gonderim zamani (delay) var", Math.abs(stamp - sentAt) < 3000, `${stamp - sentAt} ms`);
  const record = await archived(b, offline);
  check("Cevrimdisiyken gelen sinyal alicinin arsivinde", intact(record?.getChild("message")) && !!record.getChild("delay", "urn:xmpp:delay"));

  await b.iqCaller.request(xml("iq", { type: "set" }, xml("enable", { xmlns: "urn:xmpp:push:0", jid: "push.localhost", node: "probe-bilinmeyen-dugum" })), 8000);
  await b.stop();
  await sleep(1500);
  await a.send(xml("message", { type: "chat", to: `${B}@${DOMAIN}`, id: crypto.randomUUID() }, xml("body", {}, "push kontrol")));
  await sleep(4000);
  check("Kontrol: govdeli mesaj push uretiyor (bilinmeyen dugum kaydi siliniyor)", pushRows(B) === 0, `${pushRows(B)}`);
  await a.stop().catch(() => { });
} finally {
  for (const u of [A, B]) await api("unregister", { user: u, host: DOMAIN });
  await sleep(500);
  psql(`delete from archive where username like 'probe-rm-%'; delete from spool where username like 'probe-rm-%'`);
  const left = psql(`select (select count(*) from archive where username like 'probe-rm-%') + (select count(*) from spool where username like 'probe-rm-%') + (select count(*) from push_session where username like 'probe-rm-%')`);
  console.log(`BILGI  Deneme kullanicilarindan kalan kayit: ${left}`);
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
