import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = process.env.API_URL ?? "http://localhost:5290";
import { requireFakeRepzone } from "./guard.mjs";
await requireFakeRepzone(API);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (t, u) => {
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
function sql(db, query) {
  const r = db === "ChatDb"
    ? spawnSync("docker", ["exec", "chat-postgres", "psql", "-U", "chat_app", "-d", "chatdb", "-At", "-v", "ON_ERROR_STOP=1", "-c", query], { encoding: "utf8" })
    : spawnSync("docker", ["exec", "-e", `CP=${env.CHAT_DB_PASSWORD}`, "SqlServer", "bash", "-c",
        `/opt/mssql-tools18/bin/sqlcmd -S localhost -U chat_app -P "$CP" -C -d ${db} -h -1 -W -b -Q "SET NOCOUNT ON; ${query}"`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`sql failed: ${r.stdout} ${r.stderr}`.slice(0, 400));
  return (r.stdout || "").trim().split(/\r?\n/).map(x => x.trim()).filter(Boolean);
}
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const eq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

console.log("== Retention testi ==");
const T = 7, T2 = 8;
await call("PUT", `/admin/tenants/${T}`, { admin: true, body: { name: "Demo", retentionDays: 14, isActive: true } });
await call("PUT", `/admin/tenants/${T2}`, { admin: true, body: { name: "Diger", retentionDays: 30, isActive: true } });

const g = await call("POST", "/chat/groups", { tok: token(T, 1), body: { name: "Retention Grubu", memberUserIds: [2] } });
check("Test grubu olusturuldu", g.status === 201, `${g.status}`);
const room = g.json.roomJid;

const nowMicros = BigInt(Date.now()) * 1000n;
const ageMicros = (days) => nowMicros - BigInt(Math.round(days * 86400)) * 1000000n;
const archiveRows = [
  ["t7u1", 20, "t7u1-20d"], ["t7u1", 5, "t7u1-5d"], ["t7u1", 1, "t7u1-1d"],
  ["t8u9", 20, "t8u9-20d"], ["t8u9", 40, "t8u9-40d"],
  [room, 20, "room-20d"], [room, 1, "room-1d"],
  ["alice", 400, "alice-400d"], ["t70u1", 400, "t70u1-400d"],
];
sql("ChatDb", "DELETE FROM archive WHERE origin_id LIKE 'ret-test-%'; DELETE FROM spool WHERE xml LIKE '%ret-test-%'");
for (const [user, days, tag] of archiveRows) {
  const kind = user === room ? "groupchat" : "chat";
  sql("ChatDb", `INSERT INTO archive (username, server_host, timestamp, peer, bare_peer, xml, txt, kind, origin_id) VALUES ('${user}', 'localhost', ${ageMicros(days)}, 'x@localhost', 'x@localhost', '<message/>', 'ret-test', '${kind}', 'ret-test-${tag}')`);
}
const spoolRows = [["t7u2", 20, "t7u2-20d"], ["t7u2", 1, "t7u2-1d"], ["t8u9", 20, "t8u9-20d"], ["alice", 400, "alice-400d"]];
for (const [user, days, tag] of spoolRows)
  sql("ChatDb", `INSERT INTO spool (username, server_host, xml, created_at) VALUES ('${user}', 'localhost', '<message>ret-test-${tag}</message>', now() - interval '${days} days')`);

const aOld = await call("POST", "/chat/attachments", { tok: token(T, 1), body: { path: "7/OperationalData/Chat/ret-test-old.jpg", conversationType: "direct", conversationId: "2" } });
const aNew = await call("POST", "/chat/attachments", { tok: token(T, 1), body: { path: "7/OperationalData/Chat/ret-test-new.jpg", conversationType: "direct", conversationId: "2" } });
sql("ChatApi", `UPDATE chat.Attachments SET CreatedAt = DATEADD(day, -20, SYSUTCDATETIME()) WHERE Id = '${aOld.json.id}'`);

const archiveTags = () => sql("ChatDb", "SELECT REPLACE(origin_id,'ret-test-','') FROM archive WHERE origin_id LIKE 'ret-test-%'");
const spoolTags = () => sql("ChatDb", "SELECT REPLACE(REPLACE(REPLACE(xml,'<message>ret-test-',''),'</message>',''),' ','') FROM spool WHERE xml LIKE '%ret-test-%'");
const attState = () => sql("ChatApi", `SELECT Path, CASE WHEN ExpiredAt IS NULL THEN 'null' ELSE 'set' END, CASE WHEN DeletedAt IS NULL THEN 'null' ELSE 'set' END FROM chat.Attachments WHERE Path LIKE '7/OperationalData/Chat/ret-test-%' ORDER BY Path`);
const tenantRep = (rep, id) => rep.tenants.find(t => t.tenantId === id);
const allArchive = archiveRows.map(r => r[2]);
const allSpool = spoolRows.map(r => r[2]);

const dry = await call("POST", "/admin/retention/run", { admin: true });
check("Dry-run varsayilan (dryRun=true)", dry.json?.dryRun === true);
const d7 = tenantRep(dry.json, T), d8 = tenantRep(dry.json, T2);
check("Dry-run tenant 7: 1 kullanici + 1 grup + 1 offline + 1 ek", d7.userMessages === 1 && d7.groupMessages === 1 && d7.offlineMessages === 1 && d7.attachmentsExpired === 1, JSON.stringify(d7));
check("Dry-run tenant 8: sadece 40 gunluk kayit (30 gun kurali)", d8.userMessages === 1 && d8.groupMessages === 0 && d8.offlineMessages === 0 && d8.attachmentsExpired === 0, JSON.stringify(d8));
check("Dry-run hicbir sey silmedi (arsiv + spool)", eq(archiveTags(), allArchive) && eq(spoolTags(), allSpool));
check("Dry-run ek durumunu degistirmedi", attState().every(l => l.includes("null|null") || l.endsWith("null\tnull") || /null\s+null$/.test(l) || l.split(/\s+/).slice(1).join(",") === "null,null"));

const real = await call("POST", "/admin/retention/run?dryRun=false", { admin: true });
check("Gercek calistirma basarili", real.status === 200 && real.json?.dryRun === false && real.json?.skipped === false, `${real.status}`);
check("Arsiv: sadece suresi dolanlar silindi", eq(archiveTags(), ["t7u1-5d", "t7u1-1d", "t8u9-20d", "room-1d", "alice-400d", "t70u1-400d"]), archiveTags().join(","));
check("Offline (spool): sadece suresi dolan silindi", eq(spoolTags(), ["t7u2-1d", "t8u9-20d", "alice-400d"]), spoolTags().join(","));
check("Tenant'a ait olmayan (alice) ve tanimsiz tenant (t70u1) dokunulmadi", archiveTags().includes("alice-400d") && archiveTags().includes("t70u1-400d"));
const states = attState();
const oldState = states.find(l => l.includes("old.jpg")), newState = states.find(l => l.includes("new.jpg"));
check("Eski ek ExpiredAt isaretlendi, CDN yapilandirilmadigi icin DeletedAt bos", /set\s+null$/.test(oldState), oldState);
check("Yeni ek dokunulmadi", /null\s+null$/.test(newState), newState);
check("CDN raporu: yapilandirilmamis, bekleyen >= 1", real.json?.cdn?.configured === false && real.json?.cdn?.pending >= 1, JSON.stringify(real.json?.cdn));

const again = await call("POST", "/admin/retention/run?dryRun=false", { admin: true });
const a7 = tenantRep(again.json, T);
check("Ikinci calistirma idempotent (hepsi 0)", a7.userMessages + a7.groupMessages + a7.offlineMessages + a7.attachmentsExpired === 0, JSON.stringify(a7));

await call("PUT", `/admin/tenants/${T}`, { admin: true, body: { name: "Demo", retentionDays: 3 } });
const short = await call("POST", "/admin/retention/run?dryRun=false&tenantId=7", { admin: true });
check("Tenant 7 suresi 3 gune inince 5 gunluk kayit da silindi", eq(archiveTags(), ["t7u1-1d", "t8u9-20d", "room-1d", "alice-400d", "t70u1-400d"]) && short.json.tenants.length === 1, archiveTags().join(","));
check("tenantId filtresi: tenant 8 verisi dokunulmadi", archiveTags().includes("t8u9-20d") && spoolTags().includes("t8u9-20d"));

await call("PUT", `/admin/tenants/${T}`, { admin: true, body: { name: "Demo", retentionDays: 14 } });
await call("DELETE", `/chat/groups/${g.json.id}`, { tok: token(T, 1) });
sql("ChatDb", "DELETE FROM archive WHERE origin_id LIKE 'ret-test-%'; DELETE FROM spool WHERE xml LIKE '%ret-test-%'");
sql("ChatApi", "DELETE FROM chat.Attachments WHERE Path LIKE '7/OperationalData/Chat/ret-test-%'");

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
