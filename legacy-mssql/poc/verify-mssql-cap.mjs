import { spawnSync, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = "http://localhost:15281/api";
const SVC = "conference.localhost";
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
const affCount = async (room) => {
  const t = await api("get_room_affiliations", { room, service: SVC });
  try { const a = JSON.parse(t); return Array.isArray(a) ? a.length : `HATA: ${t.slice(0, 60)}`; } catch { return `HATA: ${t.slice(0, 60)}`; }
};
function sql(query) {
  const r = spawnSync("docker", ["exec", "-e", `CP=${env.CHAT_DB_PASSWORD}`, "SqlServer", "bash", "-c",
    `/opt/mssql-tools18/bin/sqlcmd -S localhost -U chat_app -P "$CP" -C -d ChatDb -h -1 -W -Q "SET NOCOUNT ON; ${query}"`], { encoding: "utf8" });
  return (r.stdout || "").trim();
}
const dbBytes = (room) => parseInt(sql(`SELECT ISNULL(DATALENGTH(opts),0) FROM muc_room WHERE name='${room}'`), 10) || 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const rooms = [
  { name: "vfy-short", n: 120, user: (i) => `t7u${i}` },
  { name: "vfy-guid", n: 70, user: () => crypto.randomUUID() },
];

for (const r of rooms) {
  await api("destroy_room", { name: r.name, service: SVC });
  await api("create_room_with_opts", { name: r.name, service: SVC, host: "localhost", options: [
    { name: "title", value: "Saha Ekibi" }, { name: "persistent", value: "true" }, { name: "members_only", value: "true" },
    { name: "public_list", value: "false" }, { name: "anonymous", value: "false" }, { name: "mam", value: "true" }] });
  for (let i = 1; i <= r.n; i++)
    await api("set_room_affiliation", { room: r.name, service: SVC, user: r.user(i), host: "localhost", affiliation: "member" });
}

console.log("== Restart ONCESI (bellekteki durum) ==");
for (const r of rooms) console.log(`${r.name}: eklenen=${r.n}  bellekte=${await affCount(r.name)}  DB(opts bayt)=${dbBytes(r.name)}`);

execSync("docker restart chat-ejabberd-mssql", { stdio: "ignore" });
for (let i = 0; i < 40; i++) {
  const h = spawnSync("docker", ["inspect", "-f", "{{.State.Health.Status}}", "chat-ejabberd-mssql"], { encoding: "utf8" }).stdout.trim();
  if (h === "healthy") break;
  await sleep(2000);
}
await sleep(3000);

console.log("\n== Restart SONRASI (DB'den yuklenen, DOGRU parametre: room) ==");
for (const r of rooms) console.log(`${r.name}: eklenen=${r.n}  yuklenen=${await affCount(r.name)}`);

const errors = spawnSync("docker", ["logs", "chat-ejabberd-mssql"], { encoding: "utf8" });
const out = (errors.stdout + errors.stderr);
const trunc = (out.match(/truncated in table '[^']*', column '[^']*'/g) || []);
const counts = trunc.reduce((m, k) => (m[k] = (m[k] || 0) + 1, m), {});
console.log("\nSunucu SQL hatalari:", JSON.stringify(counts));

for (const r of rooms) await api("destroy_room", { name: r.name, service: SVC });
