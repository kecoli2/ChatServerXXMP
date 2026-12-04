import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = process.env.API_URL ?? "http://localhost:5299";
const STORE = process.env.BLOB_STORE ?? "http://localhost:18096";
const cfg = await (await fetch(`${API}/dev/config`)).json();
if (!String(cfg.repzoneApiBaseUrl ?? "").includes(":18095")) { console.error(`Bu test sahte Repzone kipindeki dogrulama kopyasinda, silme modu 'delete' ve sahte depoyla calismali (su an: ${cfg.repzoneApiBaseUrl}).`); process.exit(2); }
const KEY = env.FAKE_REPZONE_SIGNING_KEY ?? env.DEV_REPZONE_SIGNING_KEY;
const T = 7, OWNER = 51, MEMBER = 52, OUTSIDER = 53;

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (u, t = T) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ iss: "http://localhost:5001", aud: "http://localhost:5001", UserId: String(u), TenantId: String(t), exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(KEY, "utf8")).update(`${h}.${p}`).digest("base64url")}`;
};
const call = async (method, path, { user, tenant, admin, body } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (user) headers.Authorization = `Bearer ${token(user, tenant)}`;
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
const path = (name) => `${T}/OperationalData/Chat/foto-${run}-${name}`;
const copies = (p) => [`image-raw/${p}`, ...["xs", "s", "m", "l", "xl"].map(v => `images/${v}/${p}`)];
const state = async () => (await fetch(`${STORE}/__state`)).json();
const present = async (p) => { const s = await state(); return copies(p).filter(b => s.blobs.includes(b)).length; };
const record = (p) => sql(`SELECT ConversationType + ' ' + CASE WHEN ExpiredAt IS NULL THEN 'acik' ELSE 'suresi' END + ' ' + CASE WHEN DeletedAt IS NULL THEN 'duruyor' ELSE 'kapandi' END + ' ' + ISNULL(LastError, '-') FROM chat.Attachments WHERE Path = '${p}' ORDER BY CreatedAt`);
const photoOf = async (user, id) => {
  const list = (await call("GET", "/chat/groups", { user })).json?.find(g => g.id === id);
  const detail = (await call("GET", `/chat/groups/${id}`, { user })).json;
  return { list: list?.photoPath, detail: detail?.photoPath, listHas: !!list && "photoPath" in list, detailHas: !!detail && "photoPath" in detail };
};
const setPhoto = (user, id, p, tenant) => call("PUT", `/chat/groups/${id}/photo`, { user, tenant, body: { path: p } });
const removePhoto = (user, id, tenant) => call("DELETE", `/chat/groups/${id}/photo`, { user, tenant });

console.log("== Grup fotografi testi ==");
await call("PUT", `/admin/tenants/${T}`, { admin: true, body: { name: "Demo", retentionDays: 14 } });
for (const [u, n] of [[OWNER, "Foto Sahip"], [MEMBER, "Foto Uye"], [OUTSIDER, "Foto Disarida"]]) await call("PUT", `/admin/tenants/${T}/users/${u}`, { admin: true, body: { displayName: n, isActive: true } });
await call("PUT", `/admin/tenants/${T}/users/${OWNER}/contacts`, { admin: true, body: { contactUserIds: [MEMBER], mutual: true } });

const first = path("ilk.jpg"), second = path("ikinci.png"), third = path("ucuncu.webp"), shared = path("paylasilan.jpg"), twice = path("iki-grup.jpg");
await fetch(`${STORE}/__seed`, { method: "POST", body: JSON.stringify([first, second, third, shared, twice].flatMap(copies)) });

const created = await call("POST", "/chat/groups", { user: OWNER, body: { name: "Foto grubu", memberUserIds: [MEMBER] } });
check("Grup olusturma cevabinda photoPath null", created.status === 201 && "photoPath" in created.json && created.json.photoPath === null, `${created.status}`);
const id = created.json.id;
let p = await photoOf(MEMBER, id);
check("Liste ve ayrintida photoPath alani var, bos", p.listHas && p.detailHas && p.list === null && p.detail === null);

const forbidden = await setPhoto(MEMBER, id, first);
check("Uye fotograf ayarlayamaz (403 owner_only)", forbidden.status === 403 && forbidden.json?.error === "owner_only", `${forbidden.status}`);
check("Uye olmayan 404", (await setPhoto(OUTSIDER, id, first)).status === 404 && (await removePhoto(OUTSIDER, id)).status === 404);
check("Baska kiraci 404", (await setPhoto(61, id, first, 8)).status === 404 && (await removePhoto(61, id, 8)).status === 404);
check("Tokensiz 401", (await call("PUT", `/chat/groups/${id}/photo`, { body: { path: first } })).status === 401);
const invalid = ["", `250/OperationalData/Chat/foto-${run}-x.jpg`, `${T}/OperationalData/Product/foto-${run}-x.jpg`, `${T}/OperationalData/Chat/../foto-${run}-x.jpg`, `https://cdn.repzone.com/${first}`, path("belge.pdf"), path("film.mp4"), `${T}/MasterData/Representative/foto-${run}-x.jpg`];
const answers = [];
for (const bad of invalid) { const r = await setPhoto(OWNER, id, bad); answers.push(`${r.status}:${r.json?.error}`); }
check("Gecersiz yollar ve resim olmayan uzantilar 400 invalid_path", answers.every(a => a === "400:invalid_path"), answers.join(" "));

check("Sahip fotograf ayarlar (204)", (await setPhoto(OWNER, id, "/" + first)).status === 204);
p = await photoOf(MEMBER, id);
check("Uye listede ve ayrintida yolu gorur (bastaki / atilir)", p.list === first && p.detail === first, `${p.list}`);
check("Fotograf ek kaydi degil", record(first).length === 0);
check("Ayni yolu yeniden ayarlamak dosyaya dokunmaz", (await setPhoto(OWNER, id, first)).status === 204 && (await present(first)) === 6 && record(first).length === 0);

await call("DELETE", `/chat/conversations/group/${id}`, { user: OWNER });
await call("DELETE", `/chat/conversations/group/${id}`, { user: MEMBER });
check("'Sohbeti sil' fotografi silmez", (await present(first)) === 6 && (await photoOf(OWNER, id)).detail === first);

check("Fotografi degistirme 204", (await setPhoto(OWNER, id, second)).status === 204);
check("Eski fotograf orijinali ve bes kopyasiyla silindi, yenisi duruyor", (await present(first)) === 0 && (await present(second)) === 6, `eski=${await present(first)} yeni=${await present(second)}`);
check("Silme kaydi kapandi", record(first)[0]?.startsWith("group-photo suresi kapandi"), record(first)[0]);

const noRemove = await removePhoto(MEMBER, id);
check("Uye kaldiramaz (403 owner_only)", noRemove.status === 403 && noRemove.json?.error === "owner_only" && (await present(second)) === 6);
check("Sahip kaldirir (204), dosya silinir", (await removePhoto(OWNER, id)).status === 204 && (await present(second)) === 0 && (await photoOf(OWNER, id)).detail === null);
check("Fotografsiz grupta kaldirma 204", (await removePhoto(OWNER, id)).status === 204);

await call("POST", "/chat/attachments", { user: OWNER, body: { path: shared, conversationType: "direct", conversationId: String(MEMBER) } });
await setPhoto(OWNER, id, shared);
await call("DELETE", `/chat/conversations/direct/${MEMBER}`, { user: OWNER });
await call("DELETE", `/chat/conversations/direct/${OWNER}`, { user: MEMBER });
check("Sohbet eki iki taraftan silinse de grup fotografi olan dosya korunur", (await present(shared)) === 6 && record(shared)[0]?.includes("kept_shared"), record(shared)[0]);
await removePhoto(OWNER, id);
check("Fotograf kaldirilinca artik kullanilmayan dosya silinir", (await present(shared)) === 0, record(shared).join(" | "));

await fetch(`${STORE}/__seed`, { method: "POST", body: JSON.stringify([third, shared, twice].flatMap(copies)) });
await call("POST", "/chat/attachments", { user: OWNER, body: { path: shared, conversationType: "group", conversationId: id } });
await setPhoto(OWNER, id, shared);
await removePhoto(OWNER, id);
check("Canli sohbet eki olan dosya fotograf kaldirilinca silinmez", (await present(shared)) === 6 && record(shared).some(r => r.startsWith("group-photo suresi kapandi kept_shared")), record(shared).join(" | "));

const other = (await call("POST", "/chat/groups", { user: OWNER, body: { name: "Foto grubu 2", memberUserIds: [MEMBER] } })).json.id;
await setPhoto(OWNER, id, twice); await setPhoto(OWNER, other, twice);
await removePhoto(OWNER, id);
check("Iki grubun kullandigi dosya birinden kaldirilinca korunur", (await present(twice)) === 6 && (await photoOf(OWNER, other)).detail === twice);
check("Ikinci grup silinince dosya silinir", (await call("DELETE", `/chat/groups/${other}`, { user: OWNER })).status === 204 && (await present(twice)) === 0);

await setPhoto(OWNER, id, third);
check("Grup silinince fotografi silinir", (await call("DELETE", `/chat/groups/${id}`, { user: OWNER })).status === 204 && (await present(third)) === 0, record(third).join(" | "));
check("Silinmis grupta fotograf islemi 404", (await setPhoto(OWNER, id, third)).status === 404);

sql(`DELETE FROM chat.ConversationClears WHERE TenantId = ${T} AND UserId IN (${OWNER},${MEMBER},${OUTSIDER})`);
const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
