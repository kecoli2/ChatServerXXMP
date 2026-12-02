import { client, xml } from "@xmpp/client";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(
  fs.readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
);
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost";
const MUC = "conference.localhost";
const ROOM = "poc-room";
const API = "http://localhost:5281/api";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(user, expOffset = 3600) {
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + expOffset });
  const sig = crypto.createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
async function api(cmd, body) {
  const r = await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) });
  return r.text();
}

function connect(user, token = jwt(user)) {
  const c = client({ service: "ws://localhost:5280/ws", domain: DOMAIN, username: user, password: token });
  c.stanzas = [];
  c.on("stanza", (s) => c.stanzas.push(s));
  c.on("error", () => {});
  return new Promise((resolve, reject) => {
    c.on("online", async () => { await c.send(xml("presence")); resolve(c); });
    c.on("offline", () => reject(new Error("offline")));
    c.start().catch(reject);
    setTimeout(() => reject(new Error("timeout")), 8000);
  });
}

async function mam(c, to, withJid) {
  const queryid = crypto.randomUUID();
  const fields = [xml("field", { var: "FORM_TYPE", type: "hidden" }, xml("value", {}, "urn:xmpp:mam:2"))];
  if (withJid) fields.push(xml("field", { var: "with" }, xml("value", {}, withJid)));
  const iq = xml("iq", { type: "set", id: queryid, ...(to ? { to } : {}) },
    xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
      xml("x", { xmlns: "jabber:x:data", type: "submit" }, ...fields)));
  const before = c.stanzas.length;
  let resp;
  try { resp = await c.iqCaller.request(iq, 8000); } catch (e) { return { error: String(e.message || e), items: [] }; }
  await sleep(300);
  const items = c.stanzas.slice(before).filter(s => s.is("message") && s.getChild("result", "urn:xmpp:mam:2"));
  return { error: null, items, resp };
}

console.log("== ejabberd + SQL Server PoC ==");
for (const u of ["alice","bob","carol"]) { await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") }); }

await api("create_room_with_opts", { name: ROOM, service: MUC, host: DOMAIN, options: [{name:"persistent",value:"true"},{name:"members_only",value:"true"},{name:"mam",value:"true"},{name:"anonymous",value:"false"}] });

// 1) JWT auth
let alice, bob;
try { alice = await connect("alice"); check("JWT ile giris (alice)", true); } catch (e) { check("JWT ile giris (alice)", false, e.message); process.exit(1); }
try { await connect("mallory", jwt("alice")); check("Baska kullanici adina ait JWT reddedilir", false); }
catch { check("Baska kullanici adina ait JWT reddedilir", true); }
try { await connect("alice", jwt("alice", -60)); check("Suresi dolmus JWT reddedilir", false); }
catch { check("Suresi dolmus JWT reddedilir", true); }
try { await connect("alice", "bozuk.token.x"); check("Bozuk JWT reddedilir", false); }
catch { check("Bozuk JWT reddedilir", true); }

// 2) offline mesaj (bob cevrimdisi)
const marker = `merhaba-${Date.now()}`;
await alice.send(xml("message", { type: "chat", to: `bob@${DOMAIN}`, id: crypto.randomUUID() }, xml("body", {}, marker)));
await sleep(1000);
bob = await connect("bob");
await sleep(1500);
const got = bob.stanzas.some(s => s.is("message") && s.getChildText("body") === marker);
check("Offline mesaj (mod_offline / spool) bob baglaninca teslim edildi", got);

// 3) 1:1 MAM
const m1 = await mam(bob, null, `alice@${DOMAIN}`);
const bodies = m1.items.map(s => s.getChild("result", "urn:xmpp:mam:2")?.getChild("forwarded", "urn:xmpp:forward:0")?.getChild("message")?.getChildText("body"));
check("1:1 MAM sorgusu calisti", !m1.error, m1.error || "");
check("1:1 MAM arsivde mesaj var", bodies.includes(marker), `${bodies.length} kayit`);

// 4) MUC (uyelik API ile yonetilir)
for (const u of ["alice", "bob"]) {
  await api("set_room_affiliation", { room: ROOM, service: MUC, user: u, host: DOMAIN, affiliation: "member" });
}
const carol = await connect("carol");
const joinErr = async (c, nick) => {
  const before = c.stanzas.length;
  await c.send(xml("presence", { to: `${ROOM}@${MUC}/${nick}` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
  await sleep(1200);
  return c.stanzas.slice(before).find(s => s.is("presence") && s.attrs.from?.startsWith(`${ROOM}@${MUC}`) && s.attrs.type === "error");
};
check("Uye olmayan (carol) odaya giremez", !!(await joinErr(carol, "carol")));
check("Uye (alice) odaya girer", !(await joinErr(alice, "alice")));
check("Uye (bob) odaya girer", !(await joinErr(bob, "bob")));

const roomMsg = `grup-${Date.now()}`;
await alice.send(xml("message", { type: "groupchat", to: `${ROOM}@${MUC}`, id: crypto.randomUUID() }, xml("body", {}, roomMsg)));
await sleep(1200);
check("Grup mesaji bob'a ulasti", bob.stanzas.some(s => s.is("message") && s.attrs.type === "groupchat" && s.getChildText("body") === roomMsg));
check("Uye olmayan (carol) grup mesajini almaz", !carol.stanzas.some(s => s.is("message") && s.getChildText("body") === roomMsg));

// 5) MUC MAM
const m2 = await mam(bob, `${ROOM}@${MUC}`, null);
const rb = m2.items.map(s => s.getChild("result", "urn:xmpp:mam:2")?.getChild("forwarded", "urn:xmpp:forward:0")?.getChild("message")?.getChildText("body"));
check("Grup MAM sorgusu calisti", !m2.error, m2.error || "");
check("Grup MAM arsivde mesaj var", rb.includes(roomMsg), `${rb.length} kayit`);

await Promise.all([alice, bob, carol].map(c => c.stop().catch(() => {})));
const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
