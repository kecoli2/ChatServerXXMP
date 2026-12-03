import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { requireFakeRepzone } from "./guard.mjs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = process.env.API_URL ?? "http://localhost:5290";
const STORE = process.env.BLOB_STORE ?? "http://localhost:18096";
const MODE = process.env.CDN_MODE ?? "delete";
await requireFakeRepzone(API);
const KEY = env.FAKE_REPZONE_SIGNING_KEY ?? env.DEV_REPZONE_SIGNING_KEY;
const T = 7, A = 41, B = 42, C = 43;

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (u) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ iss: "http://localhost:5001", aud: "http://localhost:5001", UserId: String(u), TenantId: String(T), exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(KEY, "utf8")).update(`${h}.${p}`).digest("base64url")}`;
};
const call = async (method, path, { user, admin, body } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (user) headers.Authorization = `Bearer ${token(user)}`;
  if (admin) headers["X-Admin-Key"] = env.DEV_ADMIN_KEY;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { }
  return { status: r.status, json };
};
const sql = (q) => {
  const r = spawnSync("docker", ["exec", "-e", `CP=${env.CHAT_DB_PASSWORD}`, "SqlServer", "bash", "-c",
    `/opt/mssql-tools18/bin/sqlcmd -S localhost -U chat_app -P "$CP" -C -d ChatApi -h -1 -W -b -Q "SET NOCOUNT ON; ${q}"`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`sql failed: ${r.stdout} ${r.stderr}`.slice(0, 400));
  return (r.stdout || "").trim().split(/\r?\n/).map(x => x.trim()).filter(Boolean);
};
const run = crypto.randomBytes(4).toString("hex");
const path = (name) => `${T}/OperationalData/Chat/test-${run}-${name}`;
const seed = (blobs) => fetch(`${STORE}/__seed`, { method: "POST", body: JSON.stringify(blobs) });
const state = async () => (await fetch(`${STORE}/__state`)).json();
const has = async (blob) => (await state()).blobs.includes(blob);
const register = (user, p, peer, extra = {}) => call("POST", "/chat/attachments", { user, body: { path: p, conversationType: "direct", conversationId: String(peer), ...extra } });
const clear = (user, peer) => call("DELETE", `/chat/conversations/direct/${peer}`, { user });
const record = (p) => sql(`SELECT CASE WHEN ExpiredAt IS NULL THEN 'acik' ELSE 'suresi' END + ' ' + CASE WHEN DeletedAt IS NULL THEN 'duruyor' ELSE 'kapandi' END + ' ' + ISNULL(LastError, '-') FROM chat.Attachments WHERE Path = '${p}' ORDER BY CreatedAt`);
const resetClears = () => sql(`DELETE FROM chat.ConversationClears WHERE TenantId = ${T} AND UserId IN (${A},${B},${C})`);

console.log(`== Sohbet ekleri ve depodan silme (mod: ${MODE}) ==`);
await call("PUT", `/admin/tenants/${T}`, { admin: true, body: { name: "Demo", retentionDays: 14 } });
for (const [u, n] of [[A, "Ek A"], [B, "Ek B"], [C, "Ek C"]]) await call("PUT", `/admin/tenants/${T}/users/${u}`, { admin: true, body: { displayName: n, isActive: true } });
await call("PUT", `/admin/tenants/${T}/users/${A}/contacts`, { admin: true, body: { contactUserIds: [B, C], mutual: true } });
resetClears();

let groupId;
try {
  if (MODE === "dryrun") {
    const p = path("deneme.pdf"), img = path("deneme.jpg");
    await seed([`files/${p}`, `image-raw/${img}`, `images/xs/${img}`]);
    await register(A, p, B); await register(A, img, B);
    await clear(A, B); await clear(B, A);
    const s = await state();
    check("Dry-run: depoya silme istegi gitmedi", !s.requests.some(r => r.startsWith("DELETE")), s.requests.join(" | "));
    check("Dry-run: depoda dosyaya bakildi", s.requests.some(r => r === `HEAD files/${p}`));
    check("Dry-run: resimde orijinale ve bes kopyaya bakildi", [`image-raw/${img}`, ...["xs", "s", "m", "l", "xl"].map(v => `images/${v}/${img}`)].every(b => s.requests.includes(`HEAD ${b}`)));
    check("Dry-run: dosya duruyor, kayit bekliyor", (await has(`files/${p}`)) && record(p)[0].startsWith("suresi duruyor"), record(p)[0]);
  } else if (MODE === "badraw" || MODE === "noraw") {
    const img = path("resim.jpg"), doc = path("belge.pdf");
    await seed([`image-raw/${img}`, `images/xs/${img}`, `files/${doc}`]);
    await register(A, img, B); await register(A, doc, B);
    await clear(A, B); await clear(B, A);
    const s = await state();
    check("Orijinal konteyneri hazir degilken resmin hicbir kopyasi silinmiyor", s.blobs.includes(`image-raw/${img}`) && s.blobs.includes(`images/xs/${img}`) && !s.requests.some(r => r.startsWith("DELETE image")), s.requests.join(" | "));
    check("Resim kaydi acik kaliyor (sonra yeniden denenir)", record(img)[0].startsWith(MODE === "badraw" ? "suresi duruyor container_not_found: yok" : "suresi duruyor -"), record(img)[0]);
    check("Belge silme bundan etkilenmiyor", !s.blobs.includes(`files/${doc}`), record(doc)[0]);
    if (MODE === "badraw") {
      const logs = spawnSync("docker", ["logs", process.env.API_CONTAINER ?? "chat-api-verify"], { encoding: "utf8" });
      check("Bulunamayan konteyner gunluge uyari yaziyor", `${logs.stdout}${logs.stderr}`.includes("container_not_found: yok"));
    }
  } else {
    const bad = ["/cdn/a.jpg", `250/OperationalData/Chat/test-${run}-x.jpg`, `${T}/OperationalData/Product/test-${run}-x.jpg`, `${T}/OperationalData/Chat/../test-${run}-x.jpg`,
      `https://cdn.repzone.com/${path("x.jpg")}`, path("x.exe"), `${T}/OperationalData/Chat/kisa.jpg`, `${T}/MasterData/Representative/test-${run}-x.jpg`];
    const statuses = [];
    for (const p of bad) statuses.push((await register(A, p, B)).status);
    check("Sohbet klasoru disindaki ve baska tenanta ait yollar reddediliyor (400)", statuses.every(s => s === 400), statuses.join(","));
    check("Bastaki / ile gelen gecerli yol kabul ediliyor", (await register(A, "/" + path("egik.pdf"), B)).status === 201 && record(path("egik.pdf")).length === 1);

    const p1 = path("belge.pdf");
    await seed([`files/${p1}`]);
    await register(A, p1, B);
    await clear(A, B);
    check("Tek taraf silince dosya duruyor", (await has(`files/${p1}`)) && record(p1)[0].startsWith("acik duruyor"), record(p1)[0]);
    await clear(B, A);
    check("Iki taraf da silince dosya depodan siliniyor", !(await has(`files/${p1}`)) && record(p1)[0].startsWith("suresi kapandi"), record(p1)[0]);

    const p2 = path("sonraki.m4a");
    await seed([`files/${p2}`]);
    await register(B, p2, A);
    await clear(A, B);
    check("Silmeden sonra yuklenen dosya, karsinin eski silmesiyle gitmiyor", await has(`files/${p2}`), record(p2)[0]);
    await clear(B, A);
    check("Ikisi de yeniden silince gidiyor", !(await has(`files/${p2}`)), record(p2)[0]);

    resetClears();
    const p3 = path("iletilen.mp4");
    await seed([`files/${p3}`]);
    await register(A, p3, B); await register(A, p3, C);
    await clear(A, B); await clear(B, A);
    check("Iletilmis dosya baska konusmada kayitliyken duruyor", await has(`files/${p3}`), record(p3).join(" | "));
    await clear(A, C); await clear(C, A);
    check("Son konusma da silinince gidiyor", !(await has(`files/${p3}`)) && record(p3).every(r => r.startsWith("suresi kapandi")), record(p3).join(" | "));

    resetClears();
    const p4 = path("resim.jpg");
    await seed([`image-raw/${p4}`, ...["xs", "s", "m", "l", "xl"].map(v => `images/${v}/${p4}`), `files/${p4}`]);
    await register(A, p4, B);
    await clear(A, B); await clear(B, A);
    const left = (await state()).blobs;
    check("Resmin orijinali (image-raw) ve bes kopyasi siliniyor; dosya konteynerine dokunulmuyor", left.length === 1 && left[0] === `files/${p4}`, left.join(" | "));

    const g = (await call("POST", "/chat/groups", { user: A, body: { name: "Ek grubu", memberUserIds: [B] } })).json;
    groupId = g.id;
    const p5 = path("grup.pdf");
    await seed([`files/${p5}`]);
    await call("POST", "/chat/attachments", { user: A, body: { path: p5, conversationType: "group", conversationId: g.id } });
    await call("DELETE", `/chat/conversations/group/${g.id}`, { user: A });
    await call("DELETE", `/chat/conversations/group/${g.id}`, { user: B });
    check("Grup sohbetini silmek dosyayi silmiyor", await has(`files/${p5}`), record(p5)[0]);

    sql(`UPDATE chat.Attachments SET CreatedAt = DATEADD(day, -20, SYSUTCDATETIME()) WHERE Path = '${p5}'`);
    const legacy = `/cdn/test-${run}-eski.jpg`;
    sql(`INSERT INTO chat.Attachments (Id, TenantId, UploaderUserId, Path, ConversationType, ConversationId, CreatedAt, DeleteAttempts) VALUES (NEWID(), ${T}, ${A}, '${legacy}', 'direct', '${B}', DATEADD(day, -20, SYSUTCDATETIME()), 0)`);
    const kept = path("taze.pdf");
    await seed([`files/${p5}`, `files/${kept}`]);
    await register(A, kept, B);
    const ran = await call("POST", `/admin/retention/run?dryRun=false&tenantId=${T}`, { admin: true });
    check("Saklama suresi dolan dosya depodan siliniyor", !(await has(`files/${p5}`)) && ran.json?.cdn?.deleted >= 1, JSON.stringify(ran.json?.cdn));
    check("Suresi dolmayan dosya duruyor", await has(`files/${kept}`));
    check("Sohbet klasoru disindaki eski kayit icin depoya istek gitmiyor", !(await state()).requests.some(r => r.includes("eski.jpg")) && record(legacy)[0].includes("unsafe_path"), record(legacy)[0]);
  }
} finally {
  if (groupId) await call("DELETE", `/chat/groups/${groupId}`, { user: A });
  resetClears();
  sql(`DELETE FROM chat.Attachments WHERE TenantId = ${T} AND Path LIKE '%test-${run}-%'`);
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
