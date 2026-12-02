import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { base, httpBase, ws, domain, adminKey, signingKey, issuer, project, composeArgs, c2sPort } = cfg;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (t, u) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ iss: issuer, aud: issuer, UserId: String(u), TenantId: String(t), exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(signingKey, "utf8")).update(`${h}.${p}`).digest("base64url")}`;
};
const call = async (method, path, { tok, admin, body, raw, root = base } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  if (admin !== undefined) headers["X-Admin-Key"] = admin;
  const r = await fetch(root + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), redirect: "manual" });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, headers: r.headers };
};
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const dc = (...args) => spawnSync("docker", ["compose", "-p", project, ...composeArgs, ...args], { encoding: "utf8" });

async function xmppOnline(u) {
  const s = await call("POST", "/chat/session", { tok: token(7, u) });
  const c = client({ service: s.json.webSocketUrl.replace(`wss://${domain}`, ws.replace(/\/ws$/, "")), domain: s.json.domain, username: s.json.jid.split("@")[0], password: s.json.token });
  c.setMaxListeners(50); c.on("error", () => {}); c.stanzas = [];
  c.on("stanza", (st) => c.stanzas.push(st));
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 10000); });
  await sleep(1200);
  return { c, s };
}

console.log("== Uretim yigini smoke testi ==");

check("Kok yol 404", (await call("GET", "/")).status === 404);
check("/health/ready disariya kapali (404)", (await call("GET", "/health/ready")).status === 404);
check("Token'siz /chat/contacts 401", (await call("GET", "/chat/contacts")).status === 401);
const hdr = (await call("GET", "/chat/contacts")).headers;
check("HSTS basligi var", String(hdr.get("strict-transport-security") ?? "").includes("max-age"));
check("Sunucu surumu gizli (nginx/x.y yok)", !/\d/.test(String(hdr.get("server") ?? "")), String(hdr.get("server")));
const redirect = await call("GET", "/chat/contacts", { root: httpBase });
check("HTTP -> HTTPS yonlendirme (301)", redirect.status === 301 && String(redirect.headers.get("location")).startsWith("https://"), `${redirect.status}`);

check("Yanlis admin anahtari 401 (vekil uzerinden)", (await call("PUT", "/admin/tenants/7", { admin: "yanlis-anahtar-yanlis-anahtar", body: { name: "x" } })).status === 401);
const t = await call("PUT", "/admin/tenants/7", { admin: adminKey, body: { name: "Demo", retentionDays: 14, isActive: true } });
check("Admin (izinli CIDR) tenant olusturur", t.status === 200, `${t.status}`);
for (const [u, n] of [[1, "Ayse Supervisor"], [2, "Mehmet Temsilci"], [3, "Zeynep Temsilci"]])
  await call("PUT", `/admin/tenants/7/users/${u}`, { admin: adminKey, body: { displayName: n, role: u === 1 ? "supervisor" : "rep", isActive: true } });
await call("PUT", "/admin/tenants/7/users/1/contacts", { admin: adminKey, body: { contactUserIds: [2, 3], mutual: true } });

const s1 = await call("POST", "/chat/session", { tok: token(7, 1) });
check("Session: wss:// URL ve gercek alan adi", s1.status === 200 && s1.json.webSocketUrl === `wss://${domain}/ws` && s1.json.jid === `t7u1@${domain}` && s1.json.mucDomain === `conference.${domain}`, JSON.stringify({ u: s1.json?.webSocketUrl, j: s1.json?.jid }));

const big = await call("POST", "/chat/devices", { tok: token(7, 1), raw: JSON.stringify({ platform: "android", fcmToken: "x".repeat(70000) }) });
check("64 KB ustu govde reddedilir (413)", big.status === 413, `${big.status}`);

const u1 = await xmppOnline(1), u2 = await xmppOnline(2);
check("WSS (vekil uzerinden) ile iki kullanici baglandi", true);
const msg = `prod-${Date.now()}`;
await u1.c.send(xml("message", { type: "chat", to: u2.s.json.jid, id: crypto.randomUUID() }, xml("body", {}, msg)));
await sleep(1500);
check("1:1 mesaj WSS uzerinden iletildi", u2.c.stanzas.some(s => s.is("message") && s.getChildText("body") === msg));

const g = await call("POST", "/chat/groups", { tok: token(7, 1), body: { name: "Prod Grubu", memberUserIds: [2] } });
check("Grup olusturuldu (MUC alan adi conference.<domain>)", g.status === 201 && g.json.roomJid.endsWith(`@conference.${domain}`), `${g.status}`);
const room = g.json.roomJid;
for (const u of [u1, u2]) await u.c.send(xml("presence", { to: `${room}/${u.s.json.jid.split("@")[0]}` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
await sleep(1500);
const gm = `grup-${Date.now()}`;
await u1.c.send(xml("message", { type: "groupchat", to: room, id: crypto.randomUUID() }, xml("body", {}, gm)));
await sleep(1500);
check("Grup mesaji iletildi", u2.c.stanzas.some(s => s.is("message") && s.attrs.type === "groupchat" && s.getChildText("body") === gm));

let codes = [];
for (let i = 0; i < 7; i++) codes.push((await call("POST", "/chat/session", { tok: token(7, 3) })).status);
check("Hiz siniri: session cagrilari 429'a dusuyor", codes.slice(0, 5).every(c => c === 200) && codes.slice(5).includes(429), codes.join(","));

const sock = await new Promise((resolve) => {
  const s = net.connect(c2sPort, "localhost");
  let data = "";
  s.on("connect", () => s.write(`<stream:stream to='${domain}' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' version='1.0'>`));
  s.on("data", d => { data += d.toString(); if (data.includes("</stream:features>")) { s.destroy(); resolve(data); } });
  setTimeout(() => { s.destroy(); resolve(data); }, 5000);
});
check("c2s: STARTTLS zorunlu, TLS oncesi kimlik dogrulama sunulmuyor", sock.includes("starttls") && sock.includes("required") && !sock.includes("<mechanisms"));

const ports = spawnSync("docker", ["ps", "--filter", `label=com.docker.compose.project=${project}`, "--format", "{{.Names}}|{{.Ports}}"], { encoding: "utf8" }).stdout;
const ejPorts = ports.split("\n").find(l => l.includes("ejabberd")) ?? "";
check("ejabberd yalnizca c2s portunu yayinliyor (5280/5281/5347 ic ag)", /5222/.test(ejPorts) && !/5280|5281|5347/.test(ejPorts.replace(/5222/g, "")), ejPorts);
const apiPorts = ports.split("\n").find(l => l.includes("-api-")) ?? "";
check("API portu disariya yayinlanmiyor", !/->/.test(apiPorts), apiPorts);

const logs = dc("logs", "api").stdout;
check("Push bileseni ic adla baglandi (push.chat.internal)", logs.includes("push component connected as push.chat.internal"));
check("Uretim loglari JSON", logs.split("\n").some(l => l.includes('"Message"') || l.includes('"LogLevel"')));

await Promise.all([u1.c, u2.c].map(c => c.stop().catch(() => {})));
const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
