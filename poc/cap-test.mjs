import { spawnSync } from "node:child_process";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const API = "http://localhost:5281/api";
const DOMAIN = process.argv[2] ?? "localhost";
const ROOM = "cap-test";
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();

function sql(query) {
  const r = spawnSync('docker', ['exec', 'chat-postgres', 'psql', '-U', 'chat_app', '-d', 'chatdb', '-At', '-c', query], { encoding: 'utf8' });
  return (r.stdout || '').trim();
}
const bytes = () => parseInt(sql(`SELECT COALESCE(octet_length(opts),0) FROM muc_room WHERE name='${ROOM}'`), 10) || 0;

await api("destroy_room", { name: ROOM, service: "conference.localhost" });
await api("create_room_with_opts", { name: ROOM, service: "conference.localhost", host: "localhost", options: [
  { name: "title", value: "Saha Ekibi" }, { name: "persistent", value: "true" }, { name: "members_only", value: "true" },
  { name: "public", value: "false" }, { name: "public_list", value: "false" }, { name: "anonymous", value: "false" }, { name: "mam", value: "true" }] });

const base = bytes();
console.log(`bos oda opts boyutu: ${base} bayt`);

await api("set_room_affiliation", { room: ROOM, service: "conference.localhost", user: "t7u1", host: DOMAIN, affiliation: "member" });
await api("set_room_affiliation", { room: ROOM, service: "conference.localhost", user: "t7u2", host: DOMAIN, affiliation: "member" });
console.log("\n2 uyeli odanin opts metni (saklanan hali):");
console.log(sql(`SELECT opts FROM muc_room WHERE name='${ROOM}'`).replace(/\s+/g, " ").slice(0, 1800));

console.log("\nN uye -> saklanan bayt");
let last = bytes(), plateauAt = null;
const marks = new Set([2, 5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 120]);
for (let n = 3; n <= 120; n++) {
  await api("set_room_affiliation", { room: ROOM, service: "conference.localhost", user: `t7u${n}`, host: DOMAIN, affiliation: "member" });
  if (marks.has(n)) {
    const b = bytes();
    console.log(`${String(n).padStart(4)} uye -> ${b} bayt${b === last ? "  (artmadi: kayit basarisiz)" : ""}`);
    if (b === last && plateauAt === null) plateauAt = n;
    last = b;
  }
}
const grow = [];
console.log(`\nuye basina yaklasik bayt: ${(() => { return "" })()}`);
await api("destroy_room", { name: ROOM, service: "conference.localhost" });
