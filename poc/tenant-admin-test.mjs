// Studio yönetim uçları: tenant ayarları, bağlı kullanıcılar, oturum düşürme, engelleme, sohbeti kapatma.
// Admin uçlarını (X-Admin-Key) ve doğrudan XMPP'yi kullanır; Repzone token'ı gerekmez, her modda çalışır.
// Sentetik tenant kullanır (TENANT, varsayılan 97001); gerçek kullanıcılara dokunmaz.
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
const T = Number(process.env.TENANT ?? 97001);
const local = (u) => `t${T}u${u}`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const xapi = async (cmd, body) => (await fetch(`${XAPI}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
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
async function connect(user) {
  const c = client({ service: WS, domain: DOMAIN, username: user, password: jwt(user) });
  c.on("error", () => { }); c.reconnect.stop();
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(700);
  return c;
}
const tryConnect = async (u) => { try { return await connect(u); } catch (e) { return e; } };
const settings = (over = {}) => ({ name: "Studio Test", isActive: true, retentionDays: 14, groupsEnabled: true, maxGroupMembers: null, attachmentsEnabled: true, maxAttachmentMb: null, ...over });

console.log(`== Tenant yönetimi  [${API}, tenant ${T}] ==`);
const open = [];
try {
  let r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ groupsEnabled: false, maxGroupMembers: 12, attachmentsEnabled: false, maxAttachmentMb: 20 }));
  check("Ayarlar kaydedilir", r.status === 200 && r.json.groupsEnabled === false && r.json.maxGroupMembers === 12 && r.json.maxAttachmentMb === 20, r.text);
  r = await ad("GET", `/admin/tenants/${T}/settings`);
  check("Ayarlar geri okunur", r.status === 200 && r.json.attachmentsEnabled === false && r.json.retentionDays === 14 && !!r.json.updatedAt);
  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ maxGroupMembers: 1 }));
  check("Geçersiz grup sınırı 400", r.status === 400 && r.json.error === "invalid_max_group_members");
  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ retentionDays: 0 }));
  check("Geçersiz saklama süresi 400", r.status === 400 && r.json.error === "invalid_retention_days");
  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings());
  check("Varsayılana dönülür (null sınırlar)", r.status === 200 && r.json.maxGroupMembers === null && r.json.maxAttachmentMb === null);

  for (const u of [1, 2]) {
    await ad("PUT", `/admin/tenants/${T}/users/${u}`, { displayName: `Studio Test ${u}` });
    await xapi("register", { user: local(u), host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
    await xapi("unban_account", { user: local(u), host: DOMAIN });
  }
  const a = await connect(local(1)); open.push(a);
  const b = await connect(local(2)); open.push(b);

  r = await ad("GET", `/admin/tenants/${T}/sessions`);
  check("Bağlı kullanıcılar listelenir", r.status === 200 && r.json.length === 2 && r.json[0].sessions.length === 1 && !!r.json[0].sessions[0].connectedAt, r.text.slice(0, 200));
  r = await ad("GET", `/admin/tenants?ids=${T}`);
  check("Tenant listesinde çevrimiçi sayısı", r.status === 200 && r.json.length === 1 && r.json[0].onlineUserCount === 2 && r.json[0].userCount === 2);
  r = await ad("GET", `/admin/tenants/${T}/users`);
  check("Kullanıcı listesinde online bayrağı", r.status === 200 && r.json.filter(u => u.online).length === 2);

  r = await ad("POST", `/admin/tenants/${T}/users/1/kick`);
  await sleep(800);
  const afterKick = (await ad("GET", `/admin/tenants/${T}/sessions`)).json;
  check("Oturum düşürülür", r.status === 200 && r.json.kicked === 1 && afterKick.length === 1 && afterKick[0].userId === 2, r.text);

  r = await ad("POST", `/admin/tenants/${T}/users/2/block`, { reason: "studio test" });
  await sleep(800);
  check("Engelleme oturumu düşürür", r.status === 200 && (await ad("GET", `/admin/tenants/${T}/sessions`)).json.length === 0, r.text);
  const blocked = await tryConnect(local(2));
  check("Engelli kullanıcı yeni JWT ile giremez", blocked instanceof Error);
  if (!(blocked instanceof Error)) open.push(blocked);
  r = await ad("GET", `/admin/tenants/${T}/users`);
  const u2 = r.json.find(u => u.userId === 2);
  check("Engel bilgisi listede", !!u2?.blockedAt && u2.blockedReason === "studio test");
  check("Tenant'ta engelli sayısı", (await ad("GET", `/admin/tenants/${T}/settings`)).json.blockedUserCount === 1);

  r = await ad("POST", `/admin/tenants/${T}/users/2/unblock`);
  const back = await tryConnect(local(2));
  check("Engel kaldırılınca girebilir", r.status === 200 && !(back instanceof Error));
  if (!(back instanceof Error)) open.push(back);

  const c = await connect(local(1)); open.push(c);
  r = await ad("PUT", `/admin/tenants/${T}/settings`, settings({ isActive: false }));
  await sleep(900);
  check("Sohbet kapatılınca tüm oturumlar düşer", r.status === 200 && r.json.isActive === false && (await ad("GET", `/admin/tenants/${T}/sessions`)).json.length === 0);

  r = await ad("POST", `/admin/tenants/${T}/users/99/block`, {});
  check("Bilinmeyen kullanıcı 404", r.status === 404);
} finally {
  for (const c of open) await c.stop().catch(() => { });
  for (const u of [1, 2]) {
    await xapi("unban_account", { user: local(u), host: DOMAIN });
    await xapi("unregister", { user: local(u), host: DOMAIN });
  }
  await ad("POST", `/admin/tenants/${T}/users/2/unblock`);
  await ad("PUT", `/admin/tenants/${T}/settings`, settings());
}

const failed = results.filter(r => !r).length;
console.log(failed ? `\n${failed} FAIL` : "\nALL PASS");
process.exit(failed ? 1 : 0);
