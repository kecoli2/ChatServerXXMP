import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost", API = "http://localhost:5281/api";
const NS_RETRACT = "urn:xmpp:message-retract:1";
const A = "probe-retract-a", B = "probe-retract-b", C = "probe-retract-c", ROOM = "probe-retract-room";

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};

async function connect(user) {
  const c = client({ service: "ws://localhost:5280/ws", domain: DOMAIN, username: user, password: jwt(user) });
  c.stanzas = []; c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => {});
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return c;
}
async function archive(c, withJid, to) {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(r.getChild("forwarded", "urn:xmpp:forward:0").getChild("message")); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set", ...(to ? { to } : {}) }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("x", { xmlns: "jabber:x:data", type: "submit" },
      xml("field", { var: "FORM_TYPE", type: "hidden" }, xml("value", {}, "urn:xmpp:mam:2")),
      ...(withJid ? [xml("field", { var: "with" }, xml("value", {}, withJid))] : [])),
    xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "50"), xml("before")))), 8000)
    .catch(e => { console.log("BILGI  arsiv sorgusu hatasi:", String(e.element ?? e.message)); throw e; });
  await sleep(300); c.off("stanza", h);
  return items;
}
const send = (c, to, id, ...kids) => c.send(xml("message", { type: "chat", to: `${to}@${DOMAIN}`, id }, ...kids));
const retract = (c, to, id) => send(c, to, crypto.randomUUID(), xml("retract", { xmlns: NS_RETRACT, id }), xml("store", { xmlns: "urn:xmpp:hints" }));
const retraction = (list, id) => list.some(s => s.is("message") && s.getChild("retract", NS_RETRACT)?.attrs.id === id);

console.log("== Mesaj geri alma (XEP-0424) olcumu ==");
for (const u of [A, B, C]) await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
const psql = (q) => spawnSync("docker", ["exec", "chat-postgres", "psql", "-U", "chat_app", "-d", "chatdb", "-tAc", q], { encoding: "utf8" }).stdout.trim();
const pushRows = () => Number(psql(`select count(*) from push_session where username='${B}'`));

try {
  const a = await connect(A);
  let b = await connect(B);
  const id1 = crypto.randomUUID();
  await send(a, B, id1, xml("body", {}, "geri alinacak metin"));
  await sleep(600);
  await retract(a, B, id1);
  await sleep(800);
  check("Cevrimici aliciya geri alma ulasti", retraction(b.stanzas, id1));
  const mam = await archive(b, `${A}@${DOMAIN}`);
  check("Alicinin arsivinde geri alma kaydi var", retraction(mam, id1));
  const originalKept = mam.some(m => m.attrs.id === id1 && m.getChildText("body") === "geri alinacak metin");
  check("Asil mesaj alicinin arsivinden silindi", !originalKept);
  check("Asil mesaj gonderenin arsivinden de silindi", !(await archive(a, `${B}@${DOMAIN}`)).some(m => m.getChildText("body") === "geri alinacak metin"));
  if (process.env.DUMP) console.log(mam.map(String).join("\n"));

  const id2 = crypto.randomUUID();
  await send(a, B, id2, xml("body", {}, "baskasi silemesin"));
  await sleep(1000);
  const has = (list) => list.some(m => m.attrs.id === id2 && m.getChildText("body") === "baskasi silemesin");
  check("On kosul: mesaj iki arsivde de var", has(await archive(a, `${B}@${DOMAIN}`)) && has(await archive(b, `${A}@${DOMAIN}`)));
  await retract(b, A, id2);
  await sleep(1000);
  const inA = has(await archive(a, `${B}@${DOMAIN}`)), inB = has(await archive(b, `${A}@${DOMAIN}`));
  console.log(`BILGI  Alicinin sahte geri almasindan sonra: gonderenin arsivinde ${inA ? "duruyor" : "SILINDI"}, alicinin kendi arsivinde ${inB ? "duruyor" : "silindi"}`);
  check("Alici, gonderenin arsivindeki mesaji sildiremiyor", inA);

  const id4 = crypto.randomUUID();
  await send(a, B, id4, xml("body", {}, "ucuncu kisi silemesin"));
  const c = await connect(C);
  await retract(c, A, id4);
  await retract(c, B, id4);
  await sleep(1000);
  const has4 = (list) => list.some(m => m.attrs.id === id4 && m.getChildText("body"));
  check("Konusmada olmayan ucuncu kisi sildiremiyor", has4(await archive(a, `${B}@${DOMAIN}`)) && has4(await archive(b, `${A}@${DOMAIN}`)));

  const room = `${ROOM}@conference.${DOMAIN}`;
  await api("create_room_with_opts", { name: ROOM, service: `conference.${DOMAIN}`, host: DOMAIN, options: [{ name: "persistent", value: "true" }, { name: "mam", value: "true" }] });
  for (const u of [A, B]) await api("set_room_affiliation", { room: ROOM, service: `conference.${DOMAIN}`, user: u, host: DOMAIN, affiliation: "member" });
  for (const [x, nick] of [[a, A], [b, B]]) await x.send(xml("presence", { to: `${room}/${nick}` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
  await sleep(1000);
  const id5 = crypto.randomUUID();
  await a.send(xml("message", { type: "groupchat", to: room, id: id5 }, xml("body", {}, "grup mesaji")));
  await sleep(800);
  const roomHas = async () => (await archive(a, null, room)).some(m => m.attrs.id === id5 && m.getChildText("body"));
  const roomBefore = await roomHas();
  await b.send(xml("message", { type: "groupchat", to: room, id: crypto.randomUUID() }, xml("retract", { xmlns: NS_RETRACT, id: id5 }), xml("store", { xmlns: "urn:xmpp:hints" })));
  await sleep(1000);
  check("Grup uyesi baskasinin oda mesajini sildiremiyor", roomBefore && await roomHas(), `once: ${roomBefore}`);

  await b.iqCaller.request(xml("iq", { type: "set" }, xml("enable", { xmlns: "urn:xmpp:push:0", jid: "push.localhost", node: "probe-bilinmeyen-dugum" })), 8000);
  await b.stop();
  await sleep(1500);
  check("Cevrimdisi alicida push kaydi hazir", pushRows() === 1, `${pushRows()}`);

  await retract(a, B, id1);
  await sleep(3500);
  check("Geri alma push URETMEDI (bilinmeyen dugum kaydi yerinde duruyor)", pushRows() === 1, `${pushRows()}`);
  await send(a, B, crypto.randomUUID(), xml("body", {}, "kontrol mesaji"));
  await sleep(3500);
  check("Kontrol: govdeli mesaj push uretti (bilinmeyen dugum reddedilip kayit silindi)", pushRows() === 0, `${pushRows()}`);

  b = await connect(B);
  await sleep(800);
  check("Cevrimdisiyken gonderilen geri alma baglaninca teslim edildi", retraction(b.stanzas, id1));
  await Promise.all([a, b, c].map(x => x.stop().catch(() => {})));
} finally {
  await api("destroy_room", { name: ROOM, service: `conference.${DOMAIN}` });
  for (const u of [A, B, C]) await api("unregister", { user: u, host: DOMAIN });
  await sleep(500);
  psql(`delete from archive where username='${ROOM}@conference.${DOMAIN}' or username like 'probe-retract-%'; delete from spool where username like 'probe-retract-%'`);
  const left = psql(`select (select count(*) from archive where username like 'probe-retract-%') + (select count(*) from spool where username like 'probe-retract-%') + (select count(*) from push_session where username like 'probe-retract-%')`);
  console.log(`BILGI  Deneme kullanicilarindan kalan kayit: ${left}`);
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
