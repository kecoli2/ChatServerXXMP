import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync("C:/ChatServer/.env", "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = "http://localhost:5290";
import { requireFakeRepzone } from "./guard.mjs";
await requireFakeRepzone(API);
const FAKE = "http://localhost:18095";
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
const contacts = async (tok, refresh = true) => (await call("GET", `/chat/contacts${refresh ? "?refresh=true" : ""}`, { tok })).json ?? [];
const names = (list) => list.map(c => c.displayName).sort();
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fakeTeam = (userId, team) => fetch(`${FAKE}/__admin/team`, { method: "POST", body: JSON.stringify({ userId, team }) });

function sql(query) {
  const r = spawnSync("docker", ["exec", "-e", `CP=${env.CHAT_DB_PASSWORD}`, "SqlServer", "bash", "-c",
    `/opt/mssql-tools18/bin/sqlcmd -S localhost -U chat_app -P "$CP" -C -d ChatApi -h -1 -W -b -Q "SET NOCOUNT ON; ${query}"`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`sql failed: ${r.stdout}`.slice(0, 300));
}

async function online(tok) {
  const s = (await call("POST", "/chat/session", { tok })).json;
  const c = client({ service: s.webSocketUrl, domain: s.domain, username: s.jid.split("@")[0], password: s.token });
  c.setMaxListeners(50); c.on("error", () => {}); c.stanzas = []; c.on("stanza", st => c.stanzas.push(st));
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return { c, s };
}

console.log("== Rehber senkronu (Repzone API) testi ==");
sql("DELETE FROM chat.ContactRules WHERE TenantId=7 AND (UserId IN (101,102,201,202,203) OR ContactUserId IN (101,102,201,202,203))");
await fakeTeam(101, [201, 202]); await fakeTeam(102, [203]);

const tok = {};
for (const [k, e] of [["sup1", "sup1@demo.test"], ["sup2", "sup2@demo.test"], ["rep1", "rep1@demo.test"], ["rep2", "rep2@demo.test"], ["rep3", "rep3@demo.test"]]) tok[k] = await login(e);
check("Gercek giris akisi: 5 kullanici token aldi", Object.values(tok).every(Boolean));
check("Yanlis parola reddedilir", (await call("POST", "/dev/repzone/login", { body: { email: "sup1@demo.test", password: "yanlis" } })).status === 401);

const sess = await call("POST", "/chat/session", { tok: tok.sup1 });
check("Session: otomatik hazirlanan kullanici, JID ve XMPP adresi", sess.status === 200 && sess.json.jid === "t7u101@localhost" && sess.json.xmppHost === (env.CHAT_PUBLIC_HOST || "localhost") && sess.json.xmppPort === 5222, JSON.stringify({ jid: sess.json?.jid, h: sess.json?.xmppHost, p: sess.json?.xmppPort }));

let c1 = await contacts(tok.sup1);
check("Amir kisileri = ekibi (Repzone Team ucundan)", eq(names(c1), ["Mehmet Temsilci", "Zeynep Temsilci"]), names(c1).join(", "));
check("Kisi rolu Repzone'dan geldi", c1.every(c => c.role === "Representative"));

const r1 = await contacts(tok.rep1);
check("Temsilci amirini gorur (karsilikli kural; kendi senkronu amirinkini silmez)", eq(names(r1), ["Ayse Supervisor"]) && r1[0].role === "Supervisor", names(r1).join(", "));

check("Baska amirin temsilcisi (rep3) henuz kimseyi gormez", (await contacts(tok.rep3)).length === 0);
const s2 = await contacts(tok.sup2);
check("Ikinci amir kendi ekibini gorur", eq(names(s2), ["Can Temsilci"]));
check("rep3 amirini (sup2) gorur", eq(names(await contacts(tok.rep3)), ["Hakan Supervisor"]));

const g = await call("POST", "/chat/groups", { tok: tok.sup1, body: { name: "Ekip Grubu", memberUserIds: [201] } });
check("Amir kendi temsilcisiyle grup kurar", g.status === 201, `${g.status}`);
const bad = await call("POST", `/chat/groups/${g.json.id}/members`, { tok: tok.sup1, body: { userIds: [203] } });
check("Baska amirin temsilcisi gruba eklenemez (403)", bad.status === 403 && bad.json?.error === "member_not_allowed");

const a = await online(tok.sup1), b = await online(tok.rep1);
const msg = `rehber-${Date.now()}`;
await a.c.send(xml("message", { type: "chat", to: b.s.jid, id: crypto.randomUUID() }, xml("body", {}, msg)));
await sleep(1500);
check("Gercek hesaplar arasi mesaj iletildi (amir -> temsilci)", b.c.stanzas.some(s => s.is("message") && s.getChildText("body") === msg));
await Promise.all([a.c, b.c].map(c => c.stop().catch(() => {})));

await fakeTeam(101, [201]);
c1 = await contacts(tok.sup1);
check("Ekip degisti: cikarilan temsilci amirin listesinden kalkti", eq(names(c1), ["Mehmet Temsilci"]), names(c1).join(", "));
check("Cikarilan temsilcinin (rep2) listesinden amir de kalkti", (await contacts(tok.rep2)).length === 0);
await fakeTeam(101, [201, 202]);
await contacts(tok.sup1);
check("Ekibe geri eklenince iki yonlu kural geri geldi", eq(names(await contacts(tok.rep2)), ["Ayse Supervisor"]));

await call("PUT", "/admin/tenants/7/users/203/contacts", { admin: true, body: { contactUserIds: [201] } });
let r3 = names(await contacts(tok.rep3));
check("Yonetici (admin) kurali Repzone kuraliyla birlikte durur", eq(r3, ["Hakan Supervisor", "Mehmet Temsilci"]), r3.join(", "));
r3 = names(await contacts(tok.rep3));
check("Kendi senkronu admin kuralini silmez", eq(r3, ["Hakan Supervisor", "Mehmet Temsilci"]));

check("Token'siz kisi listesi 401", (await call("GET", "/chat/contacts")).status === 401);

await call("DELETE", `/chat/groups/${g.json.id}`, { tok: tok.sup1 });
await call("PUT", "/admin/tenants/7/users/203/contacts", { admin: true, body: { contactUserIds: [] } });

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
