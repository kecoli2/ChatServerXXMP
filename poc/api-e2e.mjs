import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = process.env.API_URL ?? "http://localhost:5290";
import { requireFakeRepzone } from "./guard.mjs";
await requireFakeRepzone(API);
const ADMIN = env.DEV_ADMIN_KEY;
const DEV_KEY = env.FAKE_REPZONE_SIGNING_KEY ?? env.DEV_REPZONE_SIGNING_KEY;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function repzoneToken(tenantId, userId, opts = {}) {
  const h = b64({ alg: "HS256", typ: "JWT" });
  const p = b64({ iss: "http://localhost:5001", aud: "http://localhost:5001", UserId: String(userId), TenantId: String(tenantId), exp: Math.floor(Date.now() / 1000) + (opts.exp ?? 3600) });
  const sig = crypto.createHmac("sha256", Buffer.from(DEV_KEY, "utf8")).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${sig}`;
}
async function call(method, path, { token, admin, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (admin !== undefined) headers["X-Admin-Key"] = admin;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

function xmppConnect(sess) {
  const local = sess.jid.split("@")[0];
  const c = client({ service: sess.webSocketUrl, domain: sess.domain, username: local, password: sess.token });
  c.stanzas = []; c.setMaxListeners(50);
  c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => {});
  return new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(c); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
}
async function joinRoom(c, roomJid, nick) {
  const before = c.stanzas.length;
  await c.send(xml("presence", { to: `${roomJid}/${nick}` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
  await sleep(1200);
  return !c.stanzas.slice(before).some(s => s.is("presence") && s.attrs.type === "error" && s.attrs.from?.startsWith(roomJid));
}

const T = 7, T2 = 8;
const tok = (t, u) => repzoneToken(t, u);

console.log("== Chat API uctan uca ==");

check("Token olmadan 401", (await call("GET", "/chat/contacts")).status === 401);
check("Yanlis admin anahtari 401", (await call("PUT", `/admin/tenants/${T}`, { admin: "yanlis", body: { name: "x" } })).status === 401);
check("Gecersiz imzali Repzone token 401", (await call("GET", "/chat/contacts", { token: repzoneToken(T, 1).slice(0, -3) + "abc" })).status === 401);
check("Suresi dolmus Repzone token 401", (await call("GET", "/chat/contacts", { token: repzoneToken(T, 1, { exp: -120 }) })).status === 401);

const ad = (m, p, body) => call(m, p, { admin: ADMIN, body });
check("Tenant olustur", (await ad("PUT", `/admin/tenants/${T}`, { name: "Demo", retentionDays: 14 })).status === 200);
check("Ikinci tenant olustur", (await ad("PUT", `/admin/tenants/${T2}`, { name: "Diger" })).status === 200);
for (const [u, n] of [[1, "Ayse Supervisor"], [2, "Mehmet Temsilci"], [3, "Zeynep Temsilci"]])
  await ad("PUT", `/admin/tenants/${T}/users/${u}`, { displayName: n, role: u === 1 ? "supervisor" : "rep", isActive: true });
await ad("PUT", `/admin/tenants/${T2}/users/9`, { displayName: "Baska Tenant Kullanici" });
await ad("PUT", `/admin/tenants/${T}/users/3/contacts`, { contactUserIds: [] });
check("Kisi kurali (1<->2 karsilikli)", (await ad("PUT", `/admin/tenants/${T}/users/1/contacts`, { contactUserIds: [2], mutual: true })).status === 200);
check("Kisi kurali (1->3 tek yonlu)", (await ad("PUT", `/admin/tenants/${T}/users/1/contacts`, { contactUserIds: [2, 3] })).status === 200);

const s1 = await call("POST", "/chat/session", { token: tok(T, 1) });
check("Session (u1)", s1.status === 200 && s1.json?.jid === "t7u1@localhost", `${s1.status}`);
const s2 = await call("POST", "/chat/session", { token: tok(T, 2) });
const s3 = await call("POST", "/chat/session", { token: tok(T, 3) });
const s9 = await call("POST", "/chat/session", { token: tok(T2, 9) });
check("Tenant 8 kullanicisi session alir", s9.status === 200);
const devCfg = (await call("GET", "/dev/config")).json;
const unknown = await call("POST", "/chat/session", { token: tok(T, 55) });
check(devCfg?.autoProvision ? "Bilinmeyen kullanici otomatik hazirlanir (200)" : "Kayitsiz kullanici 403 chat_not_enabled",
  devCfg?.autoProvision ? unknown.status === 200 : unknown.json?.error === "chat_not_enabled");

const c1 = await call("GET", "/chat/contacts", { token: tok(T, 1) });
check("u1 kisi listesi = u2,u3", c1.status === 200 && JSON.stringify(c1.json.map(x => x.userId).sort()) === "[2,3]");
const c3 = await call("GET", "/chat/contacts", { token: tok(T, 3) });
check("u3 kisi listesi bos (tek yonlu kural)", c3.status === 200 && c3.json.length === 0);
const c9 = await call("GET", "/chat/contacts", { token: tok(T2, 9) });
check("Diger tenant kullanicisi u1'i goremez", c9.status === 200 && c9.json.length === 0);

const x1 = await xmppConnect(s1.json), x2 = await xmppConnect(s2.json), x3 = await xmppConnect(s3.json);
check("XMPP baglantisi session token'i ile (3 kullanici)", true);
const m = `selam-${Date.now()}`;
await x1.send(xml("message", { type: "chat", to: s2.json.jid, id: crypto.randomUUID() }, xml("body", {}, m)));
await sleep(1000);
check("1:1 mesaj u1 -> u2 ulasti", x2.stanzas.some(s => s.is("message") && s.getChildText("body") === m));

const bad = await call("POST", "/chat/groups", { token: tok(T, 1), body: { name: "Kotu", memberUserIds: [9] } });
check("Baska tenant uyesi eklenemez (403)", bad.status === 403 && bad.json?.error === "member_not_allowed");
const bad2 = await call("POST", "/chat/groups", { token: tok(T, 2), body: { name: "Kotu2", memberUserIds: [3] } });
check("Kisi listesinde olmayan eklenemez (403)", bad2.status === 403);
check("Bos isim 400", (await call("POST", "/chat/groups", { token: tok(T, 1), body: { name: " ", memberUserIds: [2] } })).status === 400);

const g = await call("POST", "/chat/groups", { token: tok(T, 1), body: { name: "Saha Ekibi", memberUserIds: [2] } });
check("Grup olustur (u1 + u2)", g.status === 201 && g.json?.memberCount === 2, `${g.status}`);
const gid = g.json?.id, room = g.json?.roomJid;
check("u2 gruplarinda gorur", (await call("GET", "/chat/groups", { token: tok(T, 2) })).json?.some(x => x.id === gid));
check("u3 henuz grubu goremez (404)", (await call("GET", `/chat/groups/${gid}`, { token: tok(T, 3) })).status === 404);
check("Uye olmayan ek kaydi yapamaz (403)", (await call("POST", "/chat/attachments", { token: tok(T, 3), body: { path: "7/OperationalData/Chat/e2e-uye-degil.jpg", conversationType: "group", conversationId: gid } })).status === 403);

check("u1 odaya girer", await joinRoom(x1, room, "ayse"));
check("u2 odaya girer", await joinRoom(x2, room, "mehmet"));
check("u3 (uye degil) odaya giremez", !(await joinRoom(x3, room, "zeynep")));

check("Owner olmayan uye ekleyemez (403)", (await call("POST", `/chat/groups/${gid}/members`, { token: tok(T, 2), body: { userIds: [3] } })).status === 403);
const add = await call("POST", `/chat/groups/${gid}/members`, { token: tok(T, 1), body: { userIds: [3] } });
check("Owner u3'u ekler", add.status === 200 && add.json?.memberCount === 3);
check("u3 artik odaya girer", await joinRoom(x3, room, "zeynep"));

const gm = `grup-${Date.now()}`;
await x1.send(xml("message", { type: "groupchat", to: room, id: crypto.randomUUID() }, xml("body", {}, gm)));
await sleep(1200);
check("Grup mesaji u2 ve u3'e ulasti", [x2, x3].every(c => c.stanzas.some(s => s.is("message") && s.attrs.type === "groupchat" && s.getChildText("body") === gm)));

const at = await call("POST", "/chat/attachments", { token: tok(T, 1), body: { path: "7/OperationalData/Chat/e2e-grup-foto1.jpg", conversationType: "group", conversationId: gid, sizeBytes: 12345 } });
check("Grup eki kaydedildi (201)", at.status === 201);
check("Kisi listesinde olmayana direct ek 403", (await call("POST", "/chat/attachments", { token: tok(T, 2), body: { path: "7/OperationalData/Chat/e2e-kisi-degil.jpg", conversationType: "direct", conversationId: "3" } })).status === 403);
check("Direct ek kaydi (u1 -> u2)", (await call("POST", "/chat/attachments", { token: tok(T, 1), body: { path: "7/OperationalData/Chat/e2e-direct-ek.jpg", conversationType: "direct", conversationId: "2" } })).status === 201);

check("Owner gruptan ayrilamaz (409)", (await call("DELETE", `/chat/groups/${gid}/members/1`, { token: tok(T, 1) })).status === 409);
check("Uye baskasini cikaramaz (403)", (await call("DELETE", `/chat/groups/${gid}/members/3`, { token: tok(T, 2) })).status === 403);
check("u3 kendi isteğiyle ayrilir (204)", (await call("DELETE", `/chat/groups/${gid}/members/3`, { token: tok(T, 3) })).status === 204);
const x3b = await xmppConnect(s3.json);
check("Ayrilan u3 odaya tekrar giremez", !(await joinRoom(x3b, room, "zeynep2")));
check("Owner olmayan grubu silemez (403)", (await call("DELETE", `/chat/groups/${gid}`, { token: tok(T, 2) })).status === 403);
check("Owner grubu siler (204)", (await call("DELETE", `/chat/groups/${gid}`, { token: tok(T, 1) })).status === 204);
check("Silinen grup 404", (await call("GET", `/chat/groups/${gid}`, { token: tok(T, 1) })).status === 404);
await sleep(800);
const rooms = await (await fetch("http://localhost:5281/api/muc_online_rooms", { method: "POST", body: JSON.stringify({ service: "conference.localhost" }) })).text();
check("Oda ejabberd'den de silindi", !rooms.includes(gid.replaceAll("-", "")), rooms.length > 60 ? "..." : rooms);

await ad("PUT", `/admin/tenants/${T}/users/3`, { displayName: "Zeynep Temsilci", isActive: false });
check("Pasif kullanici session alamaz (403)", (await call("POST", "/chat/session", { token: tok(T, 3) })).status === 403);

await Promise.all([x1, x2, x3, x3b].map(c => c.stop().catch(() => {})));
const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
