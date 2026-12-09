// Studio destek hattı: ortak destek hesabı (t{T}u0), konuşma açma/kapama, iki yönlü mesaj, hattı kapatma.
// Admin uçlarını (X-Admin-Key) ve doğrudan XMPP'yi kullanır; Repzone token'ı gerekmez.
// Sentetik tenant kullanır (TENANT, varsayılan 97002); gerçek kullanıcılara dokunmaz.
import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const ADMIN = env.DEV_ADMIN_KEY;
const DOMAIN = "localhost";
const WS = process.env.XMPP_WS ?? "ws://localhost:5280/ws";
const XAPI = process.env.XMPP_API ?? "http://localhost:5281/api";
const API = process.env.CHAT_API ?? "http://127.0.0.1:5290";
const T = Number(process.env.TENANT ?? 97002);
const local = (u) => `t${T}u${u}`;
const SUPPORT = `${local(0)}@${DOMAIN}`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const xapi = async (cmd, body) => { const t = await (await fetch(`${XAPI}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text(); try { return JSON.parse(t); } catch { return t; } };
const ad = async (method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { "X-Admin-Key": ADMIN, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { }
  return { status: r.status, json, text };
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};
async function connect(user, password = jwt(user), service = WS) {
  const c = client({ service, domain: DOMAIN, username: user, password });
  c.on("error", () => { }); c.reconnect.stop();
  c.inbox = [];
  c.on("stanza", (st) => { if (st.is("message") && st.getChildText("body")) c.inbox.push(st); });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(700);
  return c;
}
const tryConnect = async (u, p, s) => { try { return await connect(u, p, s); } catch (e) { return e; } };
const rosterJids = async (u) => { const r = await xapi("get_roster", { user: local(u), host: DOMAIN }); return Array.isArray(r) ? r.map(i => i.jid) : []; };
const settings = (over = {}) => ({ name: "Destek Test", isActive: true, retentionDays: 14, groupsEnabled: true, maxGroupMembers: null, attachmentsEnabled: true, maxAttachmentMb: null, ...over });
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(150); } return false; };

console.log(`== Destek hattı  [${API}, tenant ${T}] ==`);
const open = [];
try {
  let r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ supportEnabled: false, supportName: "" }));
  check("Hat kapalıyken ayar kaydı", r.status === 200 && r.json.supportEnabled === false && r.json.supportName === "Repzone Destek", r.text);
  r = await ad("POST", `/admin/tenants/${T}/support/session`);
  check("Hat kapalı: oturum 403 support_disabled", r.status === 403 && r.json?.error === "support_disabled", r.text);

  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ supportEnabled: true, supportName: "Test Destek" }));
  check("Hat açılır, ad kaydedilir", r.status === 200 && r.json.supportEnabled === true && r.json.supportName === "Test Destek", r.text);
  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings());
  check("Destek alanlarını göndermeyen kayıt hattı değiştirmez", r.status === 200 && r.json.supportEnabled === true && r.json.supportName === "Test Destek", r.text);

  for (const u of [1, 2]) {
    await ad("PUT", `/admin/tenants/${T}/users/${u}`, { displayName: `Destek Test ${u}` });
    await xapi("register", { user: local(u), host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
  }
  await ad("DELETE", `/admin/tenants/${T}/support/conversations/1`);

  r = await ad("POST", `/admin/tenants/${T}/support/session`);
  check("Oturum verilir (destek JID'i, token, ad)", r.status === 200 && r.json.jid === SUPPORT && !!r.json.token && r.json.displayName === "Test Destek", r.text);
  const session = r.json;

  r = await ad("GET", `/admin/tenants/${T}/users`);
  check("Destek hesabı kullanıcı listesinde yok", r.status === 200 && !r.json.some(u => u.userId === 0));
  r = await ad("POST", `/admin/tenants/${T}/users/0/kick`);
  check("Destek hesabına bağlantı kesme 400", r.status === 400 && r.json?.error === "support_account");

  check("Konuşma açılmadan kullanıcı destek hesabını görmez", !(await rosterJids(1)).includes(SUPPORT));

  const support = await connect(local(0), session.token, session.webSocketUrl.includes("localhost") ? session.webSocketUrl : WS); open.push(support);
  const u1 = await connect(local(1)); open.push(u1);

  r = await ad("POST", `/admin/tenants/${T}/support/conversations/1`);
  check("Konuşma açılır", r.status === 200 && r.json.userId === 1 && r.json.online === true, r.text);
  check("Kullanıcının kişi listesinde destek görünür", (await rosterJids(1)).includes(SUPPORT));
  check("Diğer kullanıcı destek hesabını görmez", !(await rosterJids(2)).includes(SUPPORT));
  r = await ad("GET", `/admin/tenants/${T}/support/conversations`);
  check("Konuşma listesinde görünür", r.status === 200 && r.json.length === 1 && r.json[0].userId === 1);
  r = await ad("GET", `/admin/tenants/${T}/settings`);
  check("Ayarlarda konuşma sayısı 1", r.json.supportConversationCount === 1);

  const id1 = crypto.randomUUID();
  await support.send(xml("message", { type: "chat", to: `${local(1)}@${DOMAIN}`, id: id1 }, xml("body", {}, "Merhaba, destek"), xml("operator", { xmlns: "urn:repzone:chat:support", name: "Ayşe" })));
  check("Kullanıcı destek mesajını alır (operatör bilgisiyle)", await waitFor(() => u1.inbox.some(m => m.attrs.id === id1 && m.getChild("operator", "urn:repzone:chat:support")?.attrs.name === "Ayşe")));
  const id2 = crypto.randomUUID();
  await u1.send(xml("message", { type: "chat", to: SUPPORT, id: id2 }, xml("body", {}, "Teşekkürler")));
  check("Destek kullanıcının yanıtını alır", await waitFor(() => support.inbox.some(m => m.attrs.id === id2)));

  r = await ad("DELETE", `/admin/tenants/${T}/support/conversations/1`);
  check("Konuşma kapatılır", r.status === 200 && r.json.closed === true);
  check("Kapatınca kişi listesinden düşer", !(await rosterJids(1)).includes(SUPPORT));

  await ad("POST", `/admin/tenants/${T}/support/conversations/1`);
  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ supportEnabled: false }));
  check("Hat kapatılır", r.status === 200 && r.json.supportEnabled === false);
  check("Açık destek bağlantısı kesilir", await waitFor(() => support.status !== "online", 5000), support.status);
  r = await ad("POST", `/admin/tenants/${T}/support/conversations/2`);
  check("Hat kapalıyken konuşma açılamaz", r.status === 403);
} finally {
  for (const c of open) { try { await c.stop(); } catch { } }
  await ad("DELETE", `/admin/tenants/${T}/support/conversations/1`);
}

const failed = results.filter(x => !x).length;
console.log(failed ? `\n${failed}/${results.length} FAIL` : `\nALL PASS (${results.length})`);
process.exit(failed ? 1 : 0);
