import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";
import { requireFakeRepzone } from "./guard.mjs";

const env = Object.fromEntries(fs.readFileSync("C:/ChatServer/.env", "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = process.env.CHAT_API ?? "http://localhost:5290";
await requireFakeRepzone(API);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

const call = async (method, path, { tok, admin, body } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  if (admin) headers["X-Admin-Key"] = env.DEV_ADMIN_KEY;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json };
};
const login = async (email) => (await call("POST", "/dev/repzone/login", { body: { email, password: "Test1234" } })).json?.accessToken;
const session = async (tok) => (await call("POST", "/chat/session", { tok })).json;

async function connect(s) {
  const c = client({ service: s.webSocketUrl, domain: s.domain, username: s.jid.split("@")[0], password: s.token });
  c.setMaxListeners(50); c.on("error", () => {}); c.stanzas = []; c.on("stanza", st => c.stanzas.push(st));
  await new Promise((res, rej) => { c.on("online", res); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(500);
  return c;
}
const roster = async (c) => {
  const res = await c.iqCaller.request(xml("iq", { type: "get" }, xml("query", { xmlns: "jabber:iq:roster" })), 8000);
  return res.getChild("query", "jabber:iq:roster").getChildren("item").map(i => i.attrs);
};
const presencesFrom = (c, jid) => c.stanzas.filter(s => s.is("presence") && (s.attrs.from || "").split("/")[0] === jid);

const archive = async (c, withJid) => {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(r.getChild("forwarded", "urn:xmpp:forward:0").getChild("message")); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set" }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("x", { xmlns: "jabber:x:data", type: "submit" },
      xml("field", { var: "FORM_TYPE", type: "hidden" }, xml("value", {}, "urn:xmpp:mam:2")),
      xml("field", { var: "with" }, xml("value", {}, withJid))),
    xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "20"), xml("before")))), 8000);
  await sleep(300); c.off("stanza", h);
  return items;
};

console.log("== Presence / roster ve teslim-okundu testi ==");
const supTok = await login("sup1@demo.test"), repTok = await login("rep1@demo.test");
await call("GET", "/chat/contacts?refresh=true", { tok: supTok });
const sSup = await session(supTok), sRep = await session(repTok);
check("Iki kullanici oturum aldi", !!sSup?.jid && !!sRep?.jid);

const a = await connect(sSup);
let items = await roster(a);
const rep = items.find(i => i.jid === sRep.jid);
check("Amirin roster'inda temsilci var (both)", rep?.subscription === "both", JSON.stringify(rep));
await a.send(xml("presence"));

const b = await connect(sRep);
await b.send(xml("presence", {}, xml("show", {}, "away"), xml("status", {}, "ogle arasi")));
await sleep(1500);
const got = presencesFrom(a, sRep.jid).at(-1);
check("Amir temsilcinin durumunu gordu (away + metin)", got?.getChildText("show") === "away" && got?.getChildText("status") === "ogle arasi", String(got));
check("Sonradan baglanan temsilci amiri cevrimici gordu", presencesFrom(b, sSup.jid).some(p => !p.attrs.type));

await b.send(xml("presence", {}, xml("show", {}, "dnd")));
await sleep(800);
check("Durum degisikligi aninda iletildi (dnd)", presencesFrom(a, sRep.jid).at(-1)?.getChildText("show") === "dnd");

const id = crypto.randomUUID();
await a.send(xml("message", { type: "chat", to: sRep.jid, id }, xml("body", {}, "makbuz testi"),
  xml("request", { xmlns: "urn:xmpp:receipts" }), xml("markable", { xmlns: "urn:xmpp:chat-markers:0" })));
await sleep(800);
await b.send(xml("message", { type: "chat", to: sSup.jid, id: crypto.randomUUID() }, xml("received", { xmlns: "urn:xmpp:receipts", id }), xml("store", { xmlns: "urn:xmpp:hints" })));
await b.send(xml("message", { type: "chat", to: sSup.jid, id: crypto.randomUUID() }, xml("displayed", { xmlns: "urn:xmpp:chat-markers:0", id }), xml("store", { xmlns: "urn:xmpp:hints" })));
await sleep(1200);
check("Teslim bilgisi gonderene ulasti", a.stanzas.some(s => s.is("message") && s.getChild("received", "urn:xmpp:receipts")?.attrs.id === id));
check("Okundu bilgisi gonderene ulasti", a.stanzas.some(s => s.is("message") && s.getChild("displayed", "urn:xmpp:chat-markers:0")?.attrs.id === id));
const mam = await archive(a, sRep.jid);
check("Gonderenin arsivinde teslim bilgisi saklaniyor", mam.some(m => m.getChild("received", "urn:xmpp:receipts")?.attrs.id === id));
check("Gonderenin arsivinde okundu bilgisi saklaniyor", mam.some(m => m.getChild("displayed", "urn:xmpp:chat-markers:0")?.attrs.id === id));

const NS_STATES = "http://jabber.org/protocol/chatstates";
const typing = (name) => a.send(xml("message", { type: "chat", to: sRep.jid, id: crypto.randomUUID() }, xml(name, { xmlns: NS_STATES }), xml("no-store", { xmlns: "urn:xmpp:hints" })));
const hasState = (list) => list.some(s => s.is("message") && s.getChild("composing", NS_STATES));
await typing("composing");
await sleep(800);
check("Yaziyor bilgisi cevrimici aliciya ulasti", hasState(b.stanzas));
check("Yaziyor bilgisi arsive yazilmiyor", !(await archive(a, sRep.jid)).some(m => m.getChild("composing", NS_STATES)));

await b.stop();
await sleep(800);
check("Temsilci cikinca amir unavailable aldi", presencesFrom(a, sRep.jid).at(-1)?.attrs.type === "unavailable");

await typing("composing");
await sleep(800);
const b2 = await connect(sRep);
await b2.send(xml("presence"));
await sleep(1200);
check("Cevrimdisiyken gelen yaziyor bilgisi sonradan teslim edilmiyor", !hasState(b2.stanzas));
a.stanzas.length = 0; b2.stanzas.length = 0;
await call("PUT", "/admin/tenants/7/users/201/contacts", { admin: true, body: { contactUserIds: [203] } });
const sRep3 = await session(await login("rep3@demo.test"));
const c3 = await connect(sRep3);
await c3.send(xml("presence"));
await sleep(1200);
items = await roster(b2);
check("Tek yonlu yonetici kurali: gören taraf 'to'", items.find(i => i.jid === sRep3.jid)?.subscription === "to", JSON.stringify(items.find(i => i.jid === sRep3.jid)));
check("Tek yonlu: kurali olan kisinin durumunu gorur", presencesFrom(b2, sRep3.jid).some(p => !p.attrs.type));
check("Tek yonlu: ters yonde durum sizmaz", presencesFrom(c3, sRep.jid).length === 0);

a.stanzas.length = 0;
await call("PUT", "/admin/tenants/7/users/201/contacts", { admin: true, body: { contactUserIds: [] } });
await sleep(800);
items = await roster(b2);
check("Kural silinince roster kaydi kalkar", !items.some(i => i.jid === sRep3.jid));
b2.stanzas.length = 0;
await c3.send(xml("presence", {}, xml("show", {}, "away")));
await sleep(800);
check("Kural silinince durum artik iletilmez", presencesFrom(b2, sRep3.jid).filter(p => !p.attrs.type).length === 0);

b2.stanzas.length = 0;
await call("PUT", "/admin/tenants/7/users/201/contacts", { admin: true, body: { contactUserIds: [203] } });
await sleep(1500);
const immediately = presencesFrom(b2, sRep3.jid).some(p => !p.attrs.type);
await c3.send(xml("presence", {}, xml("show", {}, "dnd")));
await sleep(800);
check("Ikisi de cevrimiciyken eklenen kisi: en gec sonraki presence ile gorunur", presencesFrom(b2, sRep3.jid).some(p => !p.attrs.type), `ekleme aninda: ${immediately}`);
await call("PUT", "/admin/tenants/7/users/201/contacts", { admin: true, body: { contactUserIds: [] } });

const rc = await call("GET", "/chat/contacts", { tok: supTok });
check("Kisi rolu metin olarak donuyor", rc.json.every(c => c.role === "Representative"));

await Promise.all([a, b2, c3].map(c => c.stop().catch(() => {})));
const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
