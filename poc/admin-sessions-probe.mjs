// Studio yönetimi için ejabberd komutlarını doğrular: bağlı oturumlar, oturum düşürme, engelleme.
// Doğrudan XMPP + ejabberd REST; her modda çalışır. XMPP_WS, XMPP_API ile başka sunucuya yönlendirilir.
import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost";
const WS = process.env.XMPP_WS ?? "ws://localhost:5280/ws";
const API = process.env.XMPP_API ?? "http://localhost:5281/api";
const U = "probe-admin-a";

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const api = async (cmd, body) => { const r = await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) }); return { status: r.status, text: await r.text() }; };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};

async function connect(user) {
  const c = client({ service: WS, domain: DOMAIN, username: user, password: jwt(user) });
  c.on("error", () => { });
  c.reconnect.stop();
  c.offline = false; c.on("offline", () => { c.offline = true; }); c.on("disconnect", () => { c.offline = true; });
  await new Promise((res, rej) => {
    c.on("online", async () => { await c.send(xml("presence", {}, xml("show", {}, "dnd"), xml("status", {}, "probe"))); res(); });
    c.start().catch(rej);
    setTimeout(() => rej(new Error("timeout")), 8000);
  });
  await sleep(800);
  return c;
}
const tryConnect = async (user) => { try { const c = await connect(user); return c; } catch (e) { return e; } };
const sessionsOf = async (user) => JSON.parse((await api("connected_users_info", {})).text).filter(s => s.jid.startsWith(`${user}@`));

console.log(`== Studio yönetim komutları  [${WS}] ==`);
await api("register", { user: U, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
await api("unban_account", { user: U, host: DOMAIN });

try {
  const a = await connect(U);
  const s = await sessionsOf(U);
  check("connected_users_info oturumu gösterir", s.length === 1, JSON.stringify(s[0]));
  check("durum ve bağlantı türü gelir", s[0]?.status === "dnd" && !!s[0]?.connection && typeof s[0]?.uptime === "number");

  const kick = await api("kick_user", { user: U, host: DOMAIN });
  await sleep(1200);
  check("kick_user oturumu düşürür", (await sessionsOf(U)).length === 0 && a.offline, kick.text);
  await a.stop().catch(() => { });

  const again = await tryConnect(U);
  check("kick sonrası yeniden bağlanılabilir", !(again instanceof Error));
  if (!(again instanceof Error)) {
    const ban = await api("ban_account", { user: U, host: DOMAIN, reason: "studio-probe" });
    await sleep(1200);
    check("ban_account oturumu düşürür", (await sessionsOf(U)).length === 0, ban.text);
    await again.stop().catch(() => { });
  }

  const banned = await tryConnect(U);
  check("engelli hesap yeni JWT ile giremez", banned instanceof Error, banned instanceof Error ? banned.message : "girdi");
  if (!(banned instanceof Error)) await banned.stop().catch(() => { });

  const details = await api("get_ban_details", { user: U, host: DOMAIN });
  check("get_ban_details sebebi döner", details.text.includes("studio-probe"), details.text);

  const unban = await api("unban_account", { user: U, host: DOMAIN });
  const back = await tryConnect(U);
  check("unban_account sonrası girebilir", !(back instanceof Error), unban.text);
  if (!(back instanceof Error)) await back.stop().catch(() => { });
} finally {
  await api("unban_account", { user: U, host: DOMAIN });
  await api("unregister", { user: U, host: DOMAIN });
}

const failed = results.filter(r => !r).length;
console.log(failed ? `\n${failed} FAIL` : "\nALL PASS");
process.exit(failed ? 1 : 0);
