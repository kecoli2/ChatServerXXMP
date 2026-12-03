import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost", MUC = `conference.${DOMAIN}`;
const WS = process.env.XMPP_WS ?? "ws://localhost:5280/ws";
const API = process.env.XMPP_API ?? "http://localhost:5281/api";
const PG = process.env.PG_CONTAINER ?? "chat-postgres";
const NS_RETRACT = "urn:xmpp:message-retract:1";
const A = "probe-retract-a", B = "probe-retract-b", C = "probe-retract-c", ROOM = "probe-retract-room";
const room = `${ROOM}@${MUC}`;
const jidOf = (u) => `${u}@${DOMAIN}`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
const psql = (q) => spawnSync("docker", ["exec", PG, "psql", "-U", "chat_app", "-d", "chatdb", "-tAc", q], { encoding: "utf8" }).stdout.trim();
const rows = (owner, peer, text) => Number(psql(`select count(*) from archive where username='${owner}' and bare_peer='${peer}' and xml like '%<body>${text}</body>%'`));
const pushRows = () => Number(psql(`select count(*) from push_session where username='${B}'`));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: jidOf(user), exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};

async function connect(user) {
  const c = client({ service: WS, domain: DOMAIN, username: user, password: jwt(user) });
  c.stanzas = []; c.setMaxListeners(50); c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => { });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return c;
}
const send = async (c, to, body, { id = crypto.randomUUID(), type = "chat" } = {}) => {
  await c.send(xml("message", { type, to, id }, xml("body", {}, body)));
  await sleep(700);
  return id;
};
const retract = async (c, to, target, type = "chat") => {
  const id = crypto.randomUUID();
  await c.send(xml("message", { type, to, id }, xml("retract", { xmlns: NS_RETRACT, id: target }), xml("store", { xmlns: "urn:xmpp:hints" })));
  await sleep(900);
  return id;
};
const gotRetraction = (c, target) => c.stanzas.some(s => s.is("message") && s.attrs.type !== "error" && s.getChild("retract", NS_RETRACT)?.attrs.id === target);
const gotError = (c, id) => c.stanzas.some(s => s.is("message") && s.attrs.type === "error" && s.attrs.id === id);
const intact = (text) => rows(A, jidOf(B), text) === 1 && rows(B, jidOf(A), text) === 1;
const gone = (text) => rows(A, jidOf(B), text) === 0 && rows(B, jidOf(A), text) === 0;

console.log(`== Mesaj geri alma (XEP-0424): yalniz gonderen silebilmeli  [${WS}] ==`);
for (const u of [A, B, C]) await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });

try {
  let a = await connect(A);
  let b = await connect(B);
  const c = await connect(C);

  const id1 = await send(a, jidOf(B), "yazar geri alacak");
  check("On kosul: mesaj iki arsivde de var", intact("yazar geri alacak"));
  await retract(a, jidOf(B), id1);
  check("Yazarin geri almasi aliciya ulasti", gotRetraction(b, id1));
  check("Yazarin geri almasi iki arsivden de sildi", gone("yazar geri alacak"));

  const id2 = await send(a, jidOf(B), "baskasi silemesin");
  const f2 = await retract(b, jidOf(A), id2);
  check("Alici yazarin mesajini sildiremiyor", intact("baskasi silemesin"), `A=${rows(A, jidOf(B), "baskasi silemesin")} B=${rows(B, jidOf(A), "baskasi silemesin")}`);
  check("Sahte geri alma yazara iletilmiyor", !gotRetraction(a, id2));
  check("Sahte geri almayi gonderen hata aliyor", gotError(b, f2));

  await retract(b, `${jidOf(A)}/herhangi`, id2);
  await retract(b, jidOf(A), id2, "normal");
  await retract(b, jidOf(A), id2, "groupchat");
  check("Tam JID, normal ve groupchat turleriyle de sildiremiyor", intact("baskasi silemesin"));

  const id3 = await send(a, jidOf(B), "alici once kendi arsivini temizledi");
  await api("remove_mam_for_user_with_peer", { user: B, host: DOMAIN, with: jidOf(A) });
  await retract(b, jidOf(A), id3);
  check("Kendi arsivini temizleyen alici da sildiremiyor", rows(A, jidOf(B), "alici once kendi arsivini temizledi") === 1);

  const id4 = await send(a, jidOf(B), "yazar cevrimdisiyken");
  await a.stop(); await sleep(1500);
  await retract(b, jidOf(A), id4);
  await sleep(800);
  check("Yazar cevrimdisiyken de sildiremiyor", intact("yazar cevrimdisiyken"));
  a = await connect(A);

  const id5 = await send(a, jidOf(B), "ayni kimlikle taklit");
  await send(b, jidOf(A), "taklit mesaji", { id: id5 });
  await retract(b, jidOf(A), id5);
  check("Ayni kimlikle mesaj gonderip sildiremiyor", intact("ayni kimlikle taklit"));

  const id6 = await send(a, jidOf(B), "ucuncu kisi");
  await retract(c, jidOf(A), id6);
  await retract(c, jidOf(B), id6);
  check("Konusmada olmayan ucuncu kisi sildiremiyor", intact("ucuncu kisi"));

  const id7 = await send(a, jidOf(B), "yazar once kendi arsivini temizledi");
  await api("remove_mam_for_user_with_peer", { user: A, host: DOMAIN, with: jidOf(B) });
  await retract(a, jidOf(B), id7);
  check("Kendi arsivini temizleyen yazar yine geri alabiliyor", rows(B, jidOf(A), "yazar once kendi arsivini temizledi") === 0);

  await api("create_room_with_opts", { name: ROOM, service: MUC, host: DOMAIN, options: [{ name: "persistent", value: "true" }, { name: "members_only", value: "true" }, { name: "mam", value: "true" }, { name: "allow_subscription", value: "true" }] });
  for (const u of [A, B]) {
    await api("set_room_affiliation", { room: ROOM, service: MUC, user: u, host: DOMAIN, affiliation: "member" });
    await api("subscribe_room", { user: u, host: DOMAIN, nick: u, room: ROOM, service: MUC, nodes: ["urn:xmpp:mucsub:nodes:messages"] });
  }
  const g1 = await send(a, room, "grup mesaji", { type: "groupchat" });
  const roomRows = () => Number(psql(`select count(*) from archive where username='${room}' and xml like '%<body>grup mesaji</body>%'`));
  const copyRows = () => rows(A, room, "grup mesaji");
  const originOf = (owner) => psql(`select origin_id from archive where username='${owner}' and xml like '%<body>grup mesaji</body>%' limit 1`);
  check("On kosul: grup mesaji oda arsivinde ve yazarin kendi arsivinde", roomRows() === 1 && copyRows() === 1, `oda=${roomRows()} kendi=${copyRows()}`);
  const targets = [...new Set([g1, originOf(room), originOf(A)].filter(Boolean))];
  for (const target of targets) await retract(b, room, target, "groupchat");
  check("Grup uyesi baskasinin oda mesajini sildiremiyor", roomRows() === 1, `${roomRows()}`);
  check("Grup uyesi baskasinin kendi arsivindeki kopyayi sildiremiyor", copyRows() === 1, `${copyRows()}`);
  await b.send(xml("presence", { to: `${room}/${B}` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
  await sleep(1000);
  for (const target of targets) await retract(b, `${room}/${A}`, target);
  check("Odadan ozel mesajla kopya silinemiyor (alici odaya katilmamis)", copyRows() === 1, `${copyRows()}`);
  await a.send(xml("presence", { to: `${room}/${A}` }, xml("x", { xmlns: "http://jabber.org/protocol/muc" })));
  await sleep(1000);
  for (const target of targets) await retract(b, `${room}/${A}`, target);
  check("Odadan ozel mesajla kopya silinemiyor (alici odada)", copyRows() === 1, `${copyRows()}`);
  await a.send(xml("presence", { to: `${room}/${A}`, type: "unavailable" }));
  await b.send(xml("presence", { to: `${room}/${B}`, type: "unavailable" }));
  await sleep(700);

  const id8 = await send(a, jidOf(B), "cevrimdisi aliciya geri alma");
  await b.iqCaller.request(xml("iq", { type: "set" }, xml("enable", { xmlns: "urn:xmpp:push:0", jid: "push.localhost", node: "probe-bilinmeyen-dugum" })), 8000);
  await b.stop(); await sleep(1500);
  check("Cevrimdisi alicida push kaydi hazir", pushRows() === 1, `${pushRows()}`);
  await retract(a, jidOf(B), id8);
  await sleep(2500);
  check("Geri alma push URETMEDI", pushRows() === 1, `${pushRows()}`);
  check("Cevrimdisi aliciya geri alma iki arsivden de sildi", gone("cevrimdisi aliciya geri alma"));
  b = await connect(B);
  await sleep(800);
  check("Cevrimdisiyken gonderilen geri alma baglaninca teslim edildi", gotRetraction(b, id8));

  await Promise.all([a, b, c].map(x => x.stop().catch(() => { })));
} finally {
  await api("destroy_room", { name: ROOM, service: MUC });
  for (const u of [A, B, C]) await api("unregister", { user: u, host: DOMAIN });
  await sleep(500);
  psql(`delete from archive where username='${room}' or username like 'probe-retract-%'; delete from spool where username like 'probe-retract-%'`);
  const left = psql(`select (select count(*) from archive where username like 'probe-retract-%') + (select count(*) from spool where username like 'probe-retract-%') + (select count(*) from push_session where username like 'probe-retract-%')`);
  console.log(`BILGI  Deneme kullanicilarindan kalan kayit: ${left}`);
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
