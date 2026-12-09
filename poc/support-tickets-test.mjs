// Destek kaydı: açılışta kayıt, üstlenme/bırakma, tek gelen kutusu, özetli kapatma (kullanıcı tarafı silinir,
// "support-closed" sinyali gider), rapor ve mobil anket (1-5 yıldız + çözüldü mü).
// Sentetik tenant kullanır (TENANT, varsayılan 97002); gerçek kullanıcılara dokunmaz.
// Anket uçları Repzone token'ı ister: DEV_REPZONE_SIGNING_KEY ile imzalanır; API bu imzayı kabul etmiyorsa o adımlar atlanır.
import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const KEY = env.FAKE_REPZONE_SIGNING_KEY ?? env.DEV_REPZONE_SIGNING_KEY;
const ADMIN = env.DEV_ADMIN_KEY;
const DOMAIN = "localhost";
const WS = process.env.XMPP_WS ?? "ws://localhost:5280/ws";
const XAPI = process.env.XMPP_API ?? "http://localhost:5281/api";
const API = process.env.CHAT_API ?? "http://127.0.0.1:5290";
const T = Number(process.env.TENANT ?? 97002);
const U = 1;
const local = (u) => `t${T}u${u}`;
const SUPPORT = `${local(0)}@${DOMAIN}`;
const NS = "urn:repzone:chat:support";

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const xapi = async (cmd, body) => { const t = await (await fetch(`${XAPI}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text(); try { return JSON.parse(t); } catch { return t; } };
const req = async (method, path, { body, admin, user } = {}) => {
  const headers = { ...(body ? { "Content-Type": "application/json" } : {}) };
  if (admin) headers["X-Admin-Key"] = ADMIN;
  if (user) headers.Authorization = `Bearer ${repzoneToken(user)}`;
  const r = await fetch(`${API}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { }
  return { status: r.status, json, text };
};
const ad = (method, path, body) => req(method, path, { body, admin: true });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const xmppJwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};
function repzoneToken(userId) {
  const h = b64({ alg: "HS256", typ: "JWT" });
  const p = b64({ iss: "http://localhost:5001", aud: "http://localhost:5001", UserId: String(userId), TenantId: String(T), exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(KEY ?? "", "utf8")).update(`${h}.${p}`).digest("base64url")}`;
}
async function connect(user) {
  const c = client({ service: WS, domain: DOMAIN, username: user, password: xmppJwt(user) });
  c.on("error", () => { }); c.reconnect.stop();
  c.all = [];
  c.on("stanza", (st) => { if (st.is("message")) c.all.push(st); });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(600);
  return c;
}
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(150); } return null; };
async function archiveWith(c, peer) {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(r); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set" }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("x", { xmlns: "jabber:x:data", type: "submit" }, xml("field", { var: "FORM_TYPE", type: "hidden" }, xml("value", {}, "urn:xmpp:mam:2")), xml("field", { var: "with" }, xml("value", {}, peer))))), 8000);
  await sleep(300);
  c.off("stanza", h);
  return items.filter(r => r.getChild("forwarded", "urn:xmpp:forward:0")?.getChild("message")?.getChildText("body"));
}

console.log(`== Destek kaydı  [${API}, tenant ${T}] ==`);
const open = [];
try {
  let r = await ad("PUT", `/admin/tenants/${T}/settings`, { name: "Destek Test", isActive: true, retentionDays: 14, groupsEnabled: true, maxGroupMembers: null, attachmentsEnabled: true, maxAttachmentMb: null, supportEnabled: true, supportName: "Test Destek" });
  check("Hat açık", r.status === 200 && r.json.supportEnabled, r.text);
  await ad("POST", `/admin/tenants/${T}/support/conversations/${U}/close`, { askRating: false }); // önceki koşudan kalan

  r = await ad("POST", `/admin/tenants/${T}/support/conversations/${U}`, { operatorId: 9, operatorName: "Ayşe" });
  const ticketId = r.json?.ticketId;
  check("Açılış destek kaydı oluşturur, açan üstlenir", r.status === 200 && !!ticketId && r.json.assigneeId === 9 && r.json.assigneeName === "Ayşe" && r.json.tenantId === T, `${r.status} ${r.text}`);
  r = await ad("POST", `/admin/tenants/${T}/support/conversations/${U}`, { operatorId: 10, operatorName: "Mehmet" });
  check("Açıkken yeniden açmak aynı kaydı döner", r.json?.ticketId === ticketId && r.json.assigneeName === "Ayşe", r.text);

  r = await ad("GET", `/admin/support/inbox?tenantIds=${T}`);
  const row = r.json?.find?.(x => x.conversation.userId === U);
  check("Tek gelen kutusu: tenant adı, destek adı, kayıt", r.status === 200 && row?.tenantName === "Destek Test" && row.supportName === "Test Destek" && row.conversation.ticketId === ticketId, r.text.slice(0, 300));
  r = await ad("GET", `/admin/support/inbox?tenantIds=x`);
  check("Bozuk tenant listesi 400", r.status === 400, r.text);

  r = await ad("POST", `/admin/tenants/${T}/support/conversations/${U}/assign`, { operatorId: 10, operatorName: "Mehmet" });
  check("Devretme", r.status === 200 && r.json.assigneeId === 10 && r.json.assigneeName === "Mehmet", r.text);
  r = await ad("POST", `/admin/tenants/${T}/support/conversations/${U}/assign`, {});
  check("Üstlenmeyi bırakma", r.status === 200 && r.json.assigneeId === null, r.text);
  r = await ad("POST", `/admin/tenants/${T}/support/conversations/${U}/assign`, { operatorId: 9, operatorName: "Ayşe" });

  // Mesajlaşma: kullanıcının arşivinde destek konuşması olsun.
  await ad("POST", `/admin/tenants/${T}/support/session`);
  const sup = await connect(local(0)); open.push(sup);
  const usr = await connect(local(U)); open.push(usr);
  await sup.send(xml("message", { type: "chat", to: `${local(U)}@${DOMAIN}`, id: crypto.randomUUID() }, xml("body", {}, "Merhaba, nasıl yardımcı olabilirim?")));
  await usr.send(xml("message", { type: "chat", to: SUPPORT, id: crypto.randomUUID() }, xml("body", {}, "Sipariş gitmiyor")));
  await sleep(800);
  check("Kapatmadan önce kullanıcının arşivinde konuşma var", (await archiveWith(usr, SUPPORT)).length >= 2);

  const firstResponseAt = new Date().toISOString();
  r = await ad("POST", `/admin/tenants/${T}/support/conversations/${U}/close`, { operatorId: 9, operatorName: "Ayşe", inCount: 1, outCount: 1, firstResponseAt, operators: ["Ayşe", "Ayşe", " Mehmet "], askRating: true });
  check("Özetli kapatma", r.status === 200 && r.json.closed === true && r.json.ticketId === ticketId, `${r.status} ${r.text}`);
  const sig = await waitFor(() => usr.all.find(m => m.getChild("support-closed", NS)?.attrs.ticket === ticketId));
  const el = sig?.getChild("support-closed", NS);
  check("Kullanıcıya support-closed sinyali (anket isteğiyle, gövdesiz)", !!el && el.attrs.ticket === ticketId && el.attrs.rating === "true" && !sig.getChildText("body") && (sig.attrs.from ?? "").startsWith(SUPPORT));
  check("Kullanıcı tarafında konuşma silindi", (await archiveWith(usr, SUPPORT)).length === 0);
  check("Destek hesabının arşivi duruyor", (await archiveWith(sup, `${local(U)}@${DOMAIN}`)).length >= 2);
  const roster = await xapi("get_roster", { user: local(U), host: DOMAIN });
  check("Destek kişisi kullanıcının listesinden kalktı", Array.isArray(roster) && !roster.some(i => i.jid === SUPPORT));

  r = await ad("GET", `/admin/support/tickets?tenantIds=${T}&take=5`);
  const tk = r.json?.find?.(x => x.id === ticketId);
  check("Rapor: kapanış, özet, operatörler", r.status === 200 && tk?.closedByName === "Ayşe" && tk.inCount === 1 && tk.outCount === 1 && tk.operators === "Ayşe, Mehmet" && tk.ratingRequested && tk.userName && tk.tenantName === "Destek Test" && !!tk.firstResponseAt, r.text.slice(0, 400));

  // Mobil anket
  r = await req("GET", "/chat/support/rating", { user: U });
  if (r.status === 401 || r.status === 403) {
    console.log(`SKIP  Anket uçları: Repzone token kabul edilmedi (${r.status}); sahte Repzone modunda çalıştırın`);
  } else {
    check("Bekleyen anket", r.status === 200 && r.json.ticketId === ticketId && r.json.supportName === "Test Destek", r.text);
    r = await req("POST", "/chat/support/rating", { user: U, body: { ticketId, stars: 6, resolved: true } });
    check("Geçersiz yıldız 400", r.status === 400 && r.json?.error === "invalid_stars", r.text);
    r = await req("POST", "/chat/support/rating", { user: U, body: { ticketId, stars: 4, resolved: false, comment: "  Hızlıydı ama çözülmedi  " } });
    check("Anket cevabı kaydedilir", r.status === 200, r.text);
    r = await req("POST", "/chat/support/rating", { user: U, body: { ticketId, stars: 5, resolved: true } });
    check("İkinci cevap 409", r.status === 409, r.text);
    r = await req("GET", "/chat/support/rating", { user: U });
    check("Cevaplanınca bekleyen anket yok (204)", r.status === 204, r.text);
    r = await req("POST", "/chat/support/rating", { user: 2, body: { ticketId, stars: 5, resolved: true } });
    check("Başkasının kaydına cevap 404", r.status === 404, r.text);
    r = await ad("GET", `/admin/support/tickets?tenantIds=${T}&take=5`);
    const rated = r.json?.find?.(x => x.id === ticketId);
    check("Rapor anket cevabını gösterir", rated?.rating === 4 && rated.resolved === false && rated.ratingComment === "Hızlıydı ama çözülmedi" && !!rated.ratedAt, JSON.stringify(rated));
  }

  r = await ad("GET", `/admin/tenants/${T}/support/conversations`);
  check("Kapanınca konuşma listesinden çıkar", r.status === 200 && !r.json.some(x => x.userId === U), r.text);
} catch (e) {
  check("beklenmeyen hata", false, e.stack);
} finally {
  for (const c of open) { try { await c.stop(); } catch { } }
  await ad("PUT", `/admin/tenants/${T}/settings`, { name: "Destek Test", isActive: true, retentionDays: 14, groupsEnabled: true, maxGroupMembers: null, attachmentsEnabled: true, maxAttachmentMb: null, supportName: "" });
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
