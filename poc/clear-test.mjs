import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { requireFakeRepzone } from "./guard.mjs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = process.env.API_URL ?? "http://localhost:5290";
await requireFakeRepzone(API);
const KEY = env.FAKE_REPZONE_SIGNING_KEY ?? env.DEV_REPZONE_SIGNING_KEY;
const T = 7, A = 31, B = 32, C = 33;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(userId, tenantId = T) {
  const h = b64({ alg: "HS256", typ: "JWT" });
  const p = b64({ iss: "http://localhost:5001", aud: "http://localhost:5001", UserId: String(userId), TenantId: String(tenantId), exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(KEY, "utf8")).update(`${h}.${p}`).digest("base64url")}`;
}
async function call(method, path, { user, tenant, admin, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (user) headers.Authorization = `Bearer ${token(user, tenant)}`;
  if (admin) headers["X-Admin-Key"] = env.DEV_ADMIN_KEY;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { }
  return { status: r.status, json };
}
async function connect(user) {
  const s = (await call("POST", "/chat/session", { user })).json;
  const c = client({ service: s.webSocketUrl, domain: s.domain, username: s.jid.split("@")[0], password: s.token });
  c.jid_ = s.jid; c.stanzas = []; c.setMaxListeners(50);
  c.on("stanza", x => c.stanzas.push(x)); c.on("error", () => { });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return c;
}
async function archive(c, { with: withJid, to, start, raw } = {}) {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(r.getChild("forwarded", "urn:xmpp:forward:0").getChild("message")); };
  c.on("stanza", h);
  const field = (name, value, type) => xml("field", { var: name, ...(type ? { type } : {}) }, xml("value", {}, value));
  await c.iqCaller.request(xml("iq", { type: "set", ...(to ? { to } : {}) }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("x", { xmlns: "jabber:x:data", type: "submit" }, field("FORM_TYPE", "urn:xmpp:mam:2", "hidden"),
      ...(withJid ? [field("with", withJid)] : []), ...(start ? [field("start", start)] : [])),
    xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "100"), xml("before")))), 8000);
  await sleep(300); c.off("stanza", h);
  if (raw) return items;
  return items.map(m => {
    const inner = m.getChild("event", "http://jabber.org/protocol/pubsub#event")?.getChild("items")?.getChild("item")?.getChild("message");
    return (inner ?? m).getChildText("body");
  }).filter(Boolean);
}
const unwrap = (m) => m.getChild("event", "http://jabber.org/protocol/pubsub#event")?.getChild("items")?.getChild("item")?.getChild("message") ?? m;
const fromRoom = async (c, room) => (await archive(c, { raw: true })).filter(m => [m, unwrap(m)].some(x => (x.attrs.from ?? "").split("/")[0] === room)).length;
const stampedFrom = async (c, room) => {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(r.getChild("forwarded", "urn:xmpp:forward:0")); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set" }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid }, xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "100"), xml("before")))), 8000);
  await sleep(300); c.off("stanza", h);
  return items.map(f => ({ message: unwrap(f.getChild("message")), at: Date.parse(f.getChild("delay", "urn:xmpp:delay")?.attrs.stamp ?? "") }))
    .filter(x => (x.message.attrs.from ?? "").split("/")[0] === room);
};
const send = (c, to, body, type = "chat") => c.send(xml("message", { type, to, id: crypto.randomUUID() }, xml("body", {}, body)));
const psql = (q) => spawnSync("docker", ["exec", "chat-postgres", "psql", "-U", "chat_app", "-d", "chatdb", "-tAc", q], { encoding: "utf8" }).stdout.trim();
const resetClears = () => {
  const r = spawnSync("docker", ["exec", "-e", `CP=${env.CHAT_DB_PASSWORD}`, "SqlServer", "bash", "-c",
    `/opt/mssql-tools18/bin/sqlcmd -S localhost -U chat_app -P "$CP" -C -d ChatApi -b -Q "DELETE FROM chat.ConversationClears WHERE TenantId = ${T} AND UserId IN (${A},${B},${C})"`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`sql failed: ${r.stdout} ${r.stderr}`.slice(0, 300));
};
const clean = () => psql(`delete from archive where username in ('t7u${A}','t7u${B}','t7u${C}'); delete from spool where username in ('t7u${A}','t7u${B}','t7u${C}')`);

console.log("== Konusmayi yalniz kendinden silme ==");
await call("PUT", `/admin/tenants/${T}`, { admin: true, body: { name: "Demo", retentionDays: 14 } });
for (const [u, n] of [[A, "Silme A"], [B, "Silme B"], [C, "Silme C"]]) await call("PUT", `/admin/tenants/${T}/users/${u}`, { admin: true, body: { displayName: n, isActive: true } });
await call("PUT", `/admin/tenants/${T}/users/${A}/contacts`, { admin: true, body: { contactUserIds: [B, C], mutual: true } });

resetClears();

let groupId;
try {
  const a = await connect(A);
  let b = await connect(B);
  let c = await connect(C);

  await send(a, b.jid_, "a-b bir"); await send(b, a.jid_, "b-a iki"); await send(a, c.jid_, "a-c bir");
  await sleep(1000);
  check("On kosul: A arsivinde B ile 2 mesaj", (await archive(a, { with: b.jid_ })).length === 2);

  const del = await call("DELETE", `/chat/conversations/direct/${B}`, { user: A });
  check("Birebir silme 200 ve UTC zaman doner", del.status === 200 && del.json?.jid === b.jid_ && /Z$/.test(del.json?.clearedAt ?? ""), `${del.status} ${del.json?.clearedAt}`);
  check("Silenin arsivinde B ile mesaj kalmadi", (await archive(a, { with: b.jid_ })).length === 0);
  const bSees = await archive(b, { with: a.jid_ });
  check("Karsi tarafin arsivi duruyor", bSees.includes("a-b bir") && bSees.includes("b-a iki"), bSees.join("|"));
  check("Silenin baska konusmasi duruyor", (await archive(a, { with: c.jid_ })).includes("a-c bir"));
  const all = await archive(a);
  check("Silenin 'son yazismalar' sorgusunda da yok", !all.includes("a-b bir") && !all.includes("b-a iki"));

  await send(b, a.jid_, "silmeden sonra");
  await sleep(800);
  check("Silmeden sonraki mesaj gorunuyor", JSON.stringify(await archive(a, { with: b.jid_ })) === '["silmeden sonra"]');

  const listA = (await call("GET", "/chat/conversations/cleared", { user: A })).json;
  check("Silinenler listesi silende dolu", listA?.some(x => x.conversationType === "direct" && x.jid === b.jid_));
  check("Silinenler listesi karsi tarafta bos", !(await call("GET", "/chat/conversations/cleared", { user: B })).json?.length);
  const again = await call("DELETE", `/chat/conversations/direct/${B}`, { user: A });
  const listAgain = (await call("GET", "/chat/conversations/cleared", { user: A })).json;
  check("Tekrar silme zamani ilerletir, kayit tek kalir", again.status === 200 && listAgain.length === 1 && Date.parse(again.json.clearedAt) > Date.parse(del.json.clearedAt));

  check("Kendisiyle konusma 404", (await call("DELETE", `/chat/conversations/direct/${A}`, { user: A })).status === 404);
  check("Olmayan kullanici 404", (await call("DELETE", "/chat/conversations/direct/999999", { user: A })).status === 404);
  check("Tokensiz 401", (await call("DELETE", `/chat/conversations/direct/${B}`)).status === 401);

  const g = (await call("POST", "/chat/groups", { user: A, body: { name: "Silme grubu", memberUserIds: [B, C] } })).json;
  groupId = g.id;
  await sleep(500);
  await send(a, g.roomJid, "grup bir", "groupchat"); await send(b, g.roomJid, "grup iki", "groupchat");
  await sleep(1200);
  check("On kosul: B kendi arsivinde grup mesajlarini goruyor", (await archive(b)).includes("grup bir"));

  const delG = await call("DELETE", `/chat/conversations/group/${g.id}`, { user: B });
  check("Grup sohbeti silme 200", delG.status === 200 && delG.json?.jid === g.roomJid, `${delG.status}`);
  const bOwn = await archive(b);
  const served = await stampedFrom(b, g.roomJid);
  check("Grup mesajlari oda arsivinden gelmeye devam eder, damgalari clearedAt'ten eski (istemci eler)", served.length >= 2 && served.every(x => x.at <= Date.parse(delG.json.clearedAt)), `${served.length}`);
  check("Silen uyenin birebir mesajlari duruyor", bOwn.includes("a-b bir"));
  check("Diger uyenin arsivi duruyor", (await archive(c)).includes("grup bir"));
  check("Oda arsivi ortak, silinmedi", (await archive(b, { to: g.roomJid })).includes("grup bir"));
  check("start=clearedAt ile oda gecmisi bos", (await archive(b, { to: g.roomJid, start: delG.json.clearedAt })).length === 0);
  await send(a, g.roomJid, "grup uc", "groupchat");
  await sleep(1000);
  check("Silen uye gruptan cikmadi, yeni mesaji aliyor", JSON.stringify(await archive(b, { to: g.roomJid, start: delG.json.clearedAt })) === '["grup uc"]');
  check("Uye olmayan grup silemez (404)", (await call("DELETE", `/chat/conversations/group/${crypto.randomUUID()}`, { user: B })).status === 404);

  await b.stop(); await sleep(1500);
  await send(a, b.jid_, "cevrimdisiyken");
  await sleep(1000);
  const delOff = await call("DELETE", `/chat/conversations/direct/${A}`, { user: B });
  b = await connect(B);
  await sleep(1000);
  const late = b.stanzas.filter(s => s.is("message") && s.getChildText("body") === "cevrimdisiyken");
  const stamp = late[0]?.getChild("delay", "urn:xmpp:delay")?.attrs.stamp;
  console.log(`BILGI  Silmeden once kuyruga dusen cevrimdisi mesaj baglaninca ${late.length ? "yine geldi" : "gelmedi"}`);
  check("Cevrimdisi kuyruktan gelen eski mesajin zamani clearedAt'ten once (istemci eler)", !late.length || (!!stamp && Date.parse(stamp) <= Date.parse(delOff.json.clearedAt)), stamp ?? "");

  console.log("== Cikarilan uye ve silinmis grup ==");
  await call("PUT", "/admin/tenants/8", { admin: true, body: { name: "Diger", retentionDays: 14 } });
  await call("PUT", `/admin/tenants/8/users/${B}`, { admin: true, body: { displayName: "Diger B", isActive: true } });
  check("Diger tenant kullanicisi taniniyor", (await call("GET", "/chat/conversations/cleared", { user: B, tenant: 8 })).status === 200);
  const old = (await call("POST", "/chat/groups", { user: A, body: { name: "Eski grup", memberUserIds: [B, C] } })).json;
  const room = old.roomJid, roomName = room.split("@")[0];
  await sleep(500);
  await send(a, room, "eski bir", "groupchat"); await send(c, room, "eski iki", "groupchat");
  await sleep(1200);
  await c.stop(); await sleep(1500);
  await send(a, room, "eski uc", "groupchat");
  await sleep(1000);
  check("Uye cikariliyor", (await call("DELETE", `/chat/groups/${old.id}/members/${C}`, { user: A })).status === 204);
  c = await connect(C);
  await sleep(800);
  check("Cikarilan uye grup mesajlarini son yazismalardan alamaz", (await fromRoom(c, room)) === 0, `${await fromRoom(c, room)}`);
  check("Cikarilan uye oda gecmisini de alamaz", await archive(c, { to: room }).then(r => r.length === 0, () => true));

  await c.stop(); await sleep(1500);
  const gone = await call("DELETE", `/chat/conversations/room/${roomName}`, { user: C });
  check("Cikarilan uye oda adiyla silebiliyor", gone.status === 200 && gone.json?.conversationId === old.id && gone.json?.jid === room && gone.json?.conversationType === "group", `${gone.status} ${JSON.stringify(gone.json)}`);
  c = await connect(C);
  await sleep(800);
  check("Cikarilan uyenin 'son yazismalar' sorgusunda odadan hic kayit yok", (await fromRoom(c, room)) === 0, `${await fromRoom(c, room)}`);
  check("Cikarilan uyenin birebir mesaji duruyor", (await archive(c)).includes("a-c bir"));
  check("Diger uye son yazismalarda odayi goruyor", (await fromRoom(b, room)) >= 3);
  check("Cikarilan uyenin silinenler listesinde oda var", (await call("GET", "/chat/conversations/cleared", { user: C })).json?.some(x => x.jid === room));
  check("Grup kimligiyle de silinebiliyor", (await call("DELETE", `/chat/conversations/group/${old.id}`, { user: C })).status === 200);

  check("Baska tenant oda adiyla silemiyor (404)", (await call("DELETE", `/chat/conversations/room/${roomName}`, { user: B, tenant: 8 })).status === 404);
  check("Baska tenant grup kimligiyle silemiyor (404)", (await call("DELETE", `/chat/conversations/group/${old.id}`, { user: B, tenant: 8 })).status === 404);
  check("Baska tenant denemesi uyenin gorunumune dokunmadi", (await fromRoom(b, room)) >= 3);
  check("Olmayan oda 404", (await call("DELETE", "/chat/conversations/room/gyok", { user: C })).status === 404);
  check("Tokensiz oda silme 401", (await call("DELETE", `/chat/conversations/room/${roomName}`)).status === 401);

  check("Sahip grubu siliyor", (await call("DELETE", `/chat/groups/${old.id}`, { user: A })).status === 204);
  await sleep(800);
  check("Grup silinince uyenin ve sahibin son yazismalarinda odadan kayit kalmaz", (await fromRoom(b, room)) === 0 && (await fromRoom(a, room)) === 0);
  const byMember = await call("DELETE", `/chat/conversations/room/${roomName}`, { user: B });
  check("Silinmis grubu uye silebiliyor", byMember.status === 200, `${byMember.status}`);
  check("Silinmis grup: uyenin arsivinde odadan hic kayit yok", (await fromRoom(b, room)) === 0, `${await fromRoom(b, room)}`);
  check("Silinmis grubu sahibi de silebiliyor", (await call("DELETE", `/chat/conversations/group/${old.id}`, { user: A })).status === 200);
  check("Silinmis grup: sahibin arsivinde odadan hic kayit yok", (await fromRoom(a, room)) === 0, `${await fromRoom(a, room)}`);
  for (const [name, u] of [["sahip", A], ["uye", B], ["cikarilan", C]])
    check(`Silinmis grup ${name} silinenler listesinde donuyor`, (await call("GET", "/chat/conversations/cleared", { user: u })).json?.some(x => x.jid === room));

  const away = (await call("POST", "/chat/groups", { user: A, body: { name: "Kuyruk grubu", memberUserIds: [C] } })).json;
  await sleep(500);
  await c.stop(); await sleep(1500);
  await send(a, away.roomJid, "kuyrukta", "groupchat");
  await sleep(1200);
  await call("DELETE", `/chat/groups/${away.id}`, { user: A });
  const cleared = await call("DELETE", `/chat/conversations/room/${away.roomJid.split("@")[0]}`, { user: C });
  c = await connect(C);
  await sleep(1200);
  const queued = c.stanzas.filter(s => s.is("message") && unwrap(s).getChildText("body") === "kuyrukta");
  const when = queued[0] && (unwrap(queued[0]).getChild("delay", "urn:xmpp:delay") ?? queued[0].getChild("delay", "urn:xmpp:delay"))?.attrs.stamp;
  console.log(`BILGI  Silmeden once kuyruga dusen grup mesaji baglaninca ${queued.length ? "yine geldi" : "gelmedi"}`);
  check("Kuyruktan gelen eski grup mesaji clearedAt'ten onceki damgayi tasiyor (istemci eler)", !queued.length || (!!when && Date.parse(when) <= Date.parse(cleared.json.clearedAt)), when ?? "damga yok");
  check("Silme sonrasi arsivde kuyruk grubundan kayit yok", (await fromRoom(c, away.roomJid)) === 0, `${await fromRoom(c, away.roomJid)}`);

  await Promise.all([a, b, c].map(x => x.stop().catch(() => { })));
} finally {
  if (groupId) await call("DELETE", `/chat/groups/${groupId}`, { user: A });
  await sleep(500);
  clean();
  resetClears();
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
