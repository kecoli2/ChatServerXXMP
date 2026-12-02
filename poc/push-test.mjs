import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

const ROOT = "C:/ChatServer";
const env = Object.fromEntries(fs.readFileSync(`${ROOT}/.env`, "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = "http://localhost:5290";
import { requireFakeRepzone } from "./guard.mjs";
await requireFakeRepzone(API);
const FAKE_PORT = 18090;
const OVERRIDE = `${ROOT}/.push-test.override.yml`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
const serviceAccount = JSON.stringify({
  type: "service_account", project_id: "test-project", client_email: "fake@test-project.iam.gserviceaccount.com",
  private_key: privatePem, token_uri: `http://host.docker.internal:${FAKE_PORT}/token`
});

const fcm = { tokenRequests: [], sends: [], badAuth: 0, assertionOk: 0 };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", d => body += d);
  req.on("end", () => {
    if (req.url === "/token") {
      const assertion = new URLSearchParams(body).get("assertion") ?? "";
      const [h, p, s] = assertion.split(".");
      const ok = h && p && s && crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url"));
      const claims = ok ? JSON.parse(Buffer.from(p, "base64url").toString()) : {};
      const claimsOk = claims.iss === "fake@test-project.iam.gserviceaccount.com" && claims.aud === `http://host.docker.internal:${FAKE_PORT}/token` && String(claims.scope).includes("firebase.messaging");
      fcm.tokenRequests.push({ ok, claimsOk });
      if (ok && claimsOk) fcm.assertionOk++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: "fake-access-token", expires_in: 3600 }));
      return;
    }
    if (req.url === "/v1/projects/test-project/messages:send") {
      if (req.headers.authorization !== "Bearer fake-access-token") fcm.badAuth++;
      const msg = JSON.parse(body).message;
      fcm.sends.push({ at: Date.now(), msg });
      if (msg.token === "BAD-TOKEN") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: 404, status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: `projects/test-project/messages/${fcm.sends.length}` }));
      }
      return;
    }
    res.writeHead(404); res.end();
  });
});
await new Promise(r => server.listen(FAKE_PORT, "0.0.0.0", r));

const compose = (...args) => spawnSync("docker", ["compose", ...args], { cwd: ROOT, encoding: "utf8" });
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

async function waitForApi() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${API}/health`); if (r.ok) break; } catch {}
    await sleep(1500);
  }
  for (let i = 0; i < 20; i++) {
    const logs = spawnSync("docker", ["logs", "chat-api"], { encoding: "utf8" });
    if ((logs.stdout + logs.stderr).includes("push component connected")) return;
    await sleep(1500);
  }
}

const repzoneToken = (t, u) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ iss: "http://localhost:5001", aud: "http://localhost:5001", UserId: String(u), TenantId: String(t), exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(env.DEV_REPZONE_SIGNING_KEY, "utf8")).update(`${h}.${p}`).digest("base64url")}`;
};
const call = async (method, path, { tok, admin, body } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  if (admin) headers["X-Admin-Key"] = env.DEV_ADMIN_KEY;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json };
};
const T = 7;
const tok = (u) => repzoneToken(T, u);

async function xmppOnline(u) {
  const s = await call("POST", "/chat/session", { tok: tok(u) });
  const c = client({ service: s.json.webSocketUrl, domain: s.json.domain, username: s.json.jid.split("@")[0], password: s.json.token });
  c.setMaxListeners(50); c.on("error", () => {});
  c.jid = s.json.jid;
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1500);
  return c;
}
async function enablePush(c, dev, secretOverride) {
  await c.iqCaller.request(xml("iq", { type: "set" },
    xml("enable", { xmlns: "urn:xmpp:push:0", jid: dev.pushJid, node: dev.node },
      xml("x", { xmlns: "jabber:x:data", type: "submit" },
        xml("field", { var: "FORM_TYPE" }, xml("value", {}, "http://jabber.org/protocol/pubsub#publish-options")),
        xml("field", { var: "secret" }, xml("value", {}, secretOverride ?? dev.secret))))), 8000);
}
const sendChat = (c, to, body) => c.send(xml("message", { type: "chat", to, id: crypto.randomUUID() }, xml("body", {}, body)));
const ej = async (cmd, body) => (await fetch(`http://localhost:5281/api/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
async function kickAll() {
  for (const u of [1, 2, 3]) await ej("kick_user", { user: `t7u${u}`, host: "localhost" });
  await sleep(1500);
}
async function waitOffline(u) {
  for (let i = 0; i < 40; i++) {
    const t = await ej("user_resources", { user: `t7u${u}`, host: "localhost" });
    if (t.trim() === "[]") return true;
    await sleep(300);
  }
  return false;
}
async function waitForSends(n, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end && fcm.sends.length < n) await sleep(200);
  return fcm.sends.length >= n;
}

console.log("== Push bildirimi testi ==");
fs.writeFileSync(OVERRIDE, `services:\n  api:\n    environment:\n      Push__Fcm__ServiceAccountJson: ${JSON.stringify(serviceAccount)}\n      Push__Fcm__ApiBaseUrl: "http://host.docker.internal:${FAKE_PORT}"\n      Logging__LogLevel__ChatServer.Api.Services.XmppPushComponent: Debug\n`);

try {
  const up = compose("-f", "docker-compose.yml", "-f", ".push-test.override.yml", "up", "-d", "api");
  check("API sahte FCM yapilandirmasiyla baslatildi", up.status === 0, up.status === 0 ? "" : up.stderr.slice(0, 200));
  await waitForApi();

  const ad = (m, p, body) => call(m, p, { admin: true, body });
  await ad("PUT", `/admin/tenants/${T}`, { name: "Demo", retentionDays: 14, isActive: true });
  for (const [u, n] of [[1, "Ayse Supervisor"], [2, "Mehmet Temsilci"], [3, "Zeynep Temsilci"]])
    await ad("PUT", `/admin/tenants/${T}/users/${u}`, { displayName: n, role: u === 1 ? "supervisor" : "rep", isActive: true });
  await ad("PUT", `/admin/tenants/${T}/users/1/contacts`, { contactUserIds: [2, 3], mutual: true });

  for (const u of [1, 2, 3]) for (const d of (await call("GET", "/chat/devices", { tok: tok(u) })).json ?? []) await call("DELETE", `/chat/devices/${d.id}`, { tok: tok(u) });

  await kickAll();
  check("Gecersiz platform 400", (await call("POST", "/chat/devices", { tok: tok(2), body: { platform: "windows", fcmToken: "x" } })).status === 400);
  check("Bos token 400", (await call("POST", "/chat/devices", { tok: tok(2), body: { platform: "android", fcmToken: "  " } })).status === 400);
  check("Token olmadan 401", (await call("POST", "/chat/devices", { body: { platform: "android", fcmToken: "x" } })).status === 401);

  const regA = await call("POST", "/chat/devices", { tok: tok(2), body: { platform: "android", fcmToken: "TOKEN-U2" } });
  check("Cihaz kaydi (u2) 201 + push jid/node/secret", regA.status === 201 && regA.json.pushJid === "push.localhost" && regA.json.node?.length === 32 && regA.json.secret?.length === 48, `${regA.status}`);
  const regA2 = await call("POST", "/chat/devices", { tok: tok(2), body: { platform: "android", fcmToken: "TOKEN-U2" } });
  check("Ayni token tekrar kaydi idempotent (200, ayni node)", regA2.status === 200 && regA2.json.node === regA.json.node && regA2.json.id === regA.json.id);

  const u2 = await xmppOnline(2);
  await enablePush(u2, regA.json);
  check("XEP-0357 enable (u2) kabul edildi", true);

  const u1 = await xmppOnline(1);
  await sendChat(u1, "t7u2@localhost", "online-mesaj");
  await sleep(2500);
  check("u2 cevrimiciyken push GONDERILMEDI", fcm.sends.length === 0, `${fcm.sends.length} gonderim`);

  await u2.stop().catch(() => {});
  check("u2 gercekten cevrimdisi (acik/bekleyen oturum yok)", await waitOffline(2));
  await sendChat(u1, "t7u2@localhost", "offline-mesaj");
  const got = await waitForSends(1);
  const s1 = fcm.sends[0]?.msg;
  check("u2 cevrimdisiyken FCM'e push gitti", got);
  check("Push alicisi dogru FCM token (TOKEN-U2)", s1?.token === "TOKEN-U2", s1?.token);
  check("Baslik gonderenin gorunen adi (Ayse Supervisor)", s1?.notification?.title === "Ayse Supervisor", s1?.notification?.title);
  check("Govde mesaj icerigini sizdirmiyor (sabit metin)", s1?.notification?.body === "Yeni mesaj" && !JSON.stringify(s1).includes("offline-mesaj"), s1?.notification?.body);
  check("Veri yuku: type=chat, sender=u1 JID", s1?.data?.type === "chat" && String(s1?.data?.sender).startsWith("t7u1@localhost"), JSON.stringify(s1?.data));
  check("FCM OAuth: RS256 imzali JWT dogrulandi (iss/aud/scope)", fcm.assertionOk >= 1, JSON.stringify(fcm.tokenRequests[0]));
  check("FCM istegi Bearer erisim belirteciyle", fcm.badAuth === 0);
  const devs = await call("GET", "/chat/devices", { tok: tok(2) });
  check("LastPushAt guncellendi", devs.json?.[0]?.lastPushAt != null);

  const beforeReceipt = fcm.sends.length;
  for (const mark of [xml("received", { xmlns: "urn:xmpp:receipts", id: "x1" }), xml("displayed", { xmlns: "urn:xmpp:chat-markers:0", id: "x1" })])
    await u1.send(xml("message", { type: "chat", to: "t7u2@localhost", id: crypto.randomUUID() }, mark, xml("store", { xmlns: "urn:xmpp:hints" })));
  await sleep(3000);
  check("Teslim/okundu bildirimi cevrimdisi aliciya push URETMEZ", fcm.sends.length === beforeReceipt, `${fcm.sends.length - beforeReceipt} ek gonderim`);

  const regB = await call("POST", "/chat/devices", { tok: tok(3), body: { platform: "ios", fcmToken: "BAD-TOKEN" } });
  const u3 = await xmppOnline(3);
  await enablePush(u3, regB.json);
  await u3.stop().catch(() => {});
  await waitOffline(3);
  const before = fcm.sends.length;
  await sendChat(u1, `t7u3@localhost`, "gecersiz-token-mesaji");
  await waitForSends(before + 1);
  await sleep(1500);
  check("Gecersiz FCM token icin FCM denendi (404 UNREGISTERED)", fcm.sends.length === before + 1 && fcm.sends.at(-1).msg.token === "BAD-TOKEN");
  const devs3 = await call("GET", "/chat/devices", { tok: tok(3) });
  check("Gecersiz token cihazi otomatik silindi", Array.isArray(devs3.json) && devs3.json.length === 0, JSON.stringify(devs3.json));

  const regC = await call("POST", "/chat/devices", { tok: tok(1), body: { platform: "android", fcmToken: "TOKEN-U1" } });
  const u3b = await xmppOnline(3);
  await enablePush(u3b, regC.json, "yanlis-secret");
  await u3b.stop().catch(() => {});
  await waitOffline(3);
  const before2 = fcm.sends.length;
  await sendChat(u1, "t7u3@localhost", "yanlis-secret-mesaji");
  await sleep(3000);
  check("Yanlis secret ile kayit: FCM'e push gitmedi", fcm.sends.length === before2, `${fcm.sends.length - before2} ek gonderim`);

  const takeover = await call("POST", "/chat/devices", { tok: tok(1), body: { platform: "android", fcmToken: "TOKEN-U2" } });
  check("Token baska kullaniciya gecince node doner (eski node gecersiz)", takeover.status === 200 && takeover.json.node !== regA.json.node);
  check("Eski sahibin (u2) cihaz listesi bosaldi", (await call("GET", "/chat/devices", { tok: tok(2) })).json?.length === 0);
  const before3 = fcm.sends.length;
  await sendChat(u1, `t7u2@localhost`, "eski-node-mesaji");
  await sleep(3000);
  check("Eski node'a push gitmedi (item-not-found)", fcm.sends.length === before3);

  check("Baskasinin cihazi silinemez (404)", (await call("DELETE", `/chat/devices/${takeover.json.id}`, { tok: tok(2) })).status === 404);
  check("Kendi cihazini sil (204)", (await call("DELETE", `/chat/devices/${takeover.json.id}`, { tok: tok(1) })).status === 204);

  const MUC = "conference.localhost";
  const gcreate = await call("POST", "/chat/groups", { tok: tok(1), body: { name: "Saha Grubu", memberUserIds: [2, 3] } });
  check("Grup olusturuldu (u1, u2, u3)", gcreate.status === 201, `${gcreate.status}`);
  const roomJid = gcreate.json.roomJid, roomLocal = roomJid.split("@")[0], gid = gcreate.json.id;
  const subscribers = async () => JSON.parse(await ej("get_subscribers", { room: roomLocal, service: MUC }));
  const roomOpt = async (name) => JSON.parse(await ej("get_room_options", { room: roomLocal, service: MUC }))[name];

  let subs = await subscribers();
  check("Uc uye odaya otomatik abone edildi", subs.length === 3 && ["t7u1", "t7u2", "t7u3"].every(l => subs.includes(`${l}@localhost`)), JSON.stringify(subs));
  check("Oda allow_subscription=true", (await roomOpt("allow_subscription")) === "true");

  const regG = await call("POST", "/chat/devices", { tok: tok(2), body: { platform: "android", fcmToken: "TOKEN-U2-GROUP" } });
  const u2g = await xmppOnline(2);
  await enablePush(u2g, regG.json);
  await u2g.stop().catch(() => {});
  check("u2 cevrimdisi (grup push icin)", await waitOffline(2));

  await u1.send(xml("presence", { to: `${roomJid}/t7u1` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
  await sleep(1500);
  const g0 = fcm.sends.length;
  await u1.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "grup-gizli-mesaj")));
  const gGot = await waitForSends(g0 + 1);
  const gs = fcm.sends[g0]?.msg;
  check("Cevrimdisi uyeye grup mesaji icin push gitti", gGot);
  check("Grup push alicisi dogru token", gs?.token === "TOKEN-U2-GROUP", gs?.token);
  check("Baslik grup adi", gs?.notification?.title === "Saha Grubu", gs?.notification?.title);
  check("Govde sabit metin, mesaji sizdirmiyor (gonderen adi grup push'unda yok)", gs?.notification?.body?.includes("Yeni mesaj") && !JSON.stringify(gs).includes("grup-gizli-mesaj"), gs?.notification?.body);
  check("Veri yuku: type=groupchat, groupId", gs?.data?.type === "groupchat" && gs?.data?.groupId === gid, JSON.stringify(gs?.data));

  check("Uye cikarilir (204)", (await call("DELETE", `/chat/groups/${gid}/members/2`, { tok: tok(1) })).status === 204);
  subs = await subscribers();
  check("Cikarilan uyenin aboneligi kalkti", !subs.includes("t7u2@localhost") && subs.length === 2, JSON.stringify(subs));
  const g1 = fcm.sends.length;
  await u1.send(xml("message", { type: "groupchat", to: roomJid, id: crypto.randomUUID() }, xml("body", {}, "cikarildiktan-sonra")));
  await sleep(3500);
  check("Cikarilan uyeye push gitmedi", fcm.sends.length === g1);

  const readd = await call("POST", `/chat/groups/${gid}/members`, { tok: tok(1), body: { userIds: [2] } });
  subs = await subscribers();
  check("Uye geri eklenince yeniden abone oldu", readd.status === 200 && subs.includes("t7u2@localhost"), JSON.stringify(subs));

  await ej("unsubscribe_room", { user: "t7u3", host: "localhost", room: roomLocal, service: MUC });
  await ej("change_room_option", { room: roomLocal, service: MUC, option: "allow_subscription", value: "false" });
  check("Eski grup simulasyonu: abonelik yok, secenek kapali", !(await subscribers()).includes("t7u3@localhost") && (await roomOpt("allow_subscription")) === "false");
  const sync = await call("POST", "/admin/groups/sync-subscriptions?tenantId=7", { admin: true });
  subs = await subscribers();
  check("Backfill: abonelikler ve secenek geri geldi", sync.status === 200 && sync.json?.failed?.length === 0 && subs.includes("t7u3@localhost") && (await roomOpt("allow_subscription")) === "true", JSON.stringify(sync.json));

  check("Grup silindi (204)", (await call("DELETE", `/chat/groups/${gid}`, { tok: tok(1) })).status === 204);

  await Promise.all([u1].map(c => c.stop().catch(() => {})));
} finally {
  const apiLogs = spawnSync("docker", ["logs", "chat-api"], { encoding: "utf8" });
  fs.writeFileSync(`${ROOT}/.push-test-api.log`, apiLogs.stdout + apiLogs.stderr);
  server.close();
  fs.rmSync(OVERRIDE, { force: true });
  compose("up", "-d", "api");
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
