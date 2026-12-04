import { client, xml } from "@xmpp/client";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SECRET = Buffer.from(env.JWT_HS256_SECRET, "base64url");
const DOMAIN = "localhost", MUC = "conference.localhost", API = "http://localhost:5281/api";
const A = "probe-pt-a", B = "probe-pt-b", C = "probe-pt-c", ROOM = "probe-pt-room";
const room = `${ROOM}@${MUC}`;
const NS = { reactions: "urn:xmpp:reactions:0", markers: "urn:xmpp:chat-markers:0", receipts: "urn:xmpp:receipts", hints: "urn:xmpp:hints", states: "http://jabber.org/protocol/chatstates", repzone: "urn:repzone:chat:0", event: "http://jabber.org/protocol/pubsub#event" };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };
const api = async (cmd, body) => (await fetch(`${API}/${cmd}`, { method: "POST", body: JSON.stringify(body) })).text();
const psql = (q) => spawnSync("docker", ["exec", "chat-postgres", "psql", "-U", "chat_app", "-d", "chatdb", "-tAc", q], { encoding: "utf8" }).stdout.trim();
const pushRows = (u) => Number(psql(`select count(*) from push_session where username='${u}'`));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (user) => {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ jid: `${user}@${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600 });
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
};
async function connect(user) {
  const c = client({ service: "ws://localhost:5280/ws", domain: DOMAIN, username: user, password: jwt(user) });
  c.stanzas = []; c.setMaxListeners(50); c.on("stanza", s => c.stanzas.push(s)); c.on("error", () => { });
  await new Promise((res, rej) => { c.on("online", async () => { await c.send(xml("presence")); res(); }); c.start().catch(rej); setTimeout(() => rej(new Error("timeout")), 8000); });
  await sleep(1200);
  return c;
}
const unwrap = (m) => m.getChild("event", NS.event)?.getChild("items")?.getChild("item")?.getChild("message") ?? m;
const received = (c, id) => c.stanzas.filter(s => s.is("message") && !s.getChild("result", "urn:xmpp:mam:2")).map(unwrap).filter(m => m.attrs.id === id);
async function archive(c, to) {
  const queryid = crypto.randomUUID(), items = [];
  const h = (st) => { const r = st.is("message") && st.getChild("result", "urn:xmpp:mam:2"); if (r && r.attrs.queryid === queryid) items.push(unwrap(r.getChild("forwarded", "urn:xmpp:forward:0").getChild("message"))); };
  c.on("stanza", h);
  await c.iqCaller.request(xml("iq", { type: "set", ...(to ? { to } : {}) }, xml("query", { xmlns: "urn:xmpp:mam:2", queryid },
    xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, xml("max", {}, "100"), xml("before")))), 8000);
  await sleep(300); c.off("stanza", h);
  return items;
}
const group = async (c, ...kids) => { const id = crypto.randomUUID(); await c.send(xml("message", { type: "groupchat", to: room, id }, ...kids)); return id; };
const store = () => xml("store", { xmlns: NS.hints });
const live = (c, from) => c.stanzas.slice(from).filter(s => s.is("message") && !s.getChild("result", "urn:xmpp:mam:2"));
const states = (c, from, name) => live(c, from).filter(s => unwrap(s).getChild(name, NS.states));
const typing = (c, name) => c.send(xml("message", { type: "groupchat", to: room }, xml(name, { xmlns: NS.states }), xml("no-store", { xmlns: NS.hints })));
const spool = (u) => Number(psql(`select count(*) from spool where username='${u}'`));
const archiveRows = () => Number(psql(`select count(*) from archive where (username='${room}' or username like 'probe-pt-%') and xml like '%chatstates%'`));
const enablePush = (c) => c.iqCaller.request(xml("iq", { type: "set" }, xml("enable", { xmlns: "urn:xmpp:push:0", jid: "push.localhost", node: "probe-bilinmeyen-dugum" })), 8000);

console.log("== Grupta yaziyor, anket ve oy (MUC/Sub, odaya katilmadan) ==");
for (const u of [A, B, C]) await api("register", { user: u, host: DOMAIN, password: crypto.randomBytes(24).toString("hex") });
try {
  const options = [["title", "probe"], ["persistent", "true"], ["members_only", "true"], ["public", "false"], ["public_list", "false"], ["anonymous", "false"], ["mam", "true"], ["allow_subscription", "true"]].map(([name, value]) => ({ name, value }));
  await api("create_room_with_opts", { name: ROOM, service: MUC, host: DOMAIN, options });
  for (const u of [A, B, C]) {
    await api("set_room_affiliation", { room: ROOM, service: MUC, user: u, host: DOMAIN, affiliation: "member" });
    await api("subscribe_room", { user: u, host: DOMAIN, nick: u, room: ROOM, service: MUC, nodes: ["urn:xmpp:mucsub:nodes:messages"] });
  }
  const a = await connect(A);
  let b = await connect(B);
  const c = await connect(C);

  for (const name of ["composing", "paused"]) {
    const at = [a.stanzas.length, b.stanzas.length, c.stanzas.length];
    await typing(b, name);
    await sleep(1500);
    const toA = states(a, at[0], name), toC = states(c, at[2], name), echo = states(b, at[1], name);
    const errors = live(b, at[1]).filter(s => s.attrs.type === "error");
    check(`${name}: diger abonelere birer kez iletiliyor`, toA.length === 1 && toC.length === 1, `a=${toA.length} c=${toC.length} yanki=${echo.length} hata=${errors.length}`);
    check(`${name}: zarf icinde, groupchat, gonderen nick from kaynaginda`, !!toA[0] && toA[0] !== unwrap(toA[0]) && unwrap(toA[0]).attrs.type === "groupchat" && unwrap(toA[0]).attrs.from === `${room}/${B}`, toA[0] && unwrap(toA[0]).attrs.from);
    if (toA[0]) console.log(`BILGI  ${name} zarfi: ${toA[0].toString().slice(0, 600)}`);
  }
  check("Oda ve abone arsivlerinde chatstate kaydi yok", archiveRows() === 0, `${archiveRows()}`);

  await enablePush(b);
  await b.stop();
  await sleep(1500);
  check("Cevrimdisi abonede push kaydi hazir", pushRows(B) === 1, `${pushRows(B)}`);
  const queuedBefore = spool(B);
  await typing(a, "composing");
  await typing(a, "paused");
  await sleep(4000);
  check("Yaziyor sinyali push URETMIYOR", pushRows(B) === 1, `${pushRows(B)}`);
  check("Cevrimdisi kuyruga girmiyor", spool(B) === queuedBefore, `${queuedBefore} -> ${spool(B)}`);
  b = await connect(B);
  await sleep(1500);
  check("Baglaninca eski yaziyor sinyali gelmiyor", states(b, 0, "composing").length + states(b, 0, "paused").length === 0, `${states(b, 0, "composing").length + states(b, 0, "paused").length}`);
  check("Arsivlerde hala chatstate kaydi yok", archiveRows() === 0, `${archiveRows()}`);

  const poll = () => xml("poll", { xmlns: NS.repzone, multiple: "false" }, xml("question", {}, "Soru İŞ?"), xml("option", { id: "1" }, "Bir"), xml("option", { id: "2" }, "Iki"));
  const pollId = await group(a, xml("body", {}, "📊 Soru İŞ?\n- Bir\n- Iki"), poll(), xml("markable", { xmlns: NS.markers }));
  await sleep(1200);
  const intactPoll = (m) => m?.getChild("poll", NS.repzone)?.getChildren("option").length === 2 && m.getChild("poll", NS.repzone).getChildText("question") === "Soru İŞ?";
  check("Anket mesaji poll ogesiyle iletiliyor ve oda arsivinde", intactPoll(received(c, pollId)[0]) && intactPoll((await archive(c, room)).find(m => m.attrs.id === pollId)));

  const cases = [
    ["Oy", () => [xml("poll-vote", { xmlns: NS.repzone, poll: pollId }, xml("choice", { id: "2" })), store()], (m) => m.getChild("poll-vote", NS.repzone)?.attrs.poll === pollId && m.getChild("poll-vote", NS.repzone).getChild("choice")?.attrs.id === "2"],
    ["Oy geri alma (choice yok)", () => [xml("poll-vote", { xmlns: NS.repzone, poll: pollId }), store()], (m) => !!m.getChild("poll-vote", NS.repzone) && !m.getChild("poll-vote", NS.repzone).getChild("choice")],
    ["Anket kapatma", () => [xml("poll-close", { xmlns: NS.repzone, poll: pollId }), store()], (m) => m.getChild("poll-close", NS.repzone)?.attrs.poll === pollId],
  ];
  const sent = [];
  for (const [name, kids, ok] of cases) {
    const id = await group(b, ...kids());
    await sleep(900);
    sent.push([name, id, ok]);
    const toA = received(a, id)[0], toC = received(c, id)[0];
    check(`${name}: abonelere iletiliyor, gonderen yanki aliyor`, !!toA && ok(toA) && !!toC && ok(toC) && received(b, id).length > 0, `a=${!!toA} c=${!!toC}`);
  }
  const roomArchive = await archive(a, room);
  const own = await archive(c);
  for (const [name, id, ok] of sent) {
    const r = roomArchive.find(m => m.attrs.id === id), o = own.find(m => m.attrs.id === id);
    check(`${name}: oda ve abone arsivinde saklaniyor`, !!r && ok(r) && !!o && ok(o), `oda=${!!r} abone=${!!o}`);
  }

  await enablePush(b);
  await b.stop();
  await sleep(1500);
  const offline = [];
  for (const [name, kids, ok] of cases) offline.push([name, await group(a, ...kids()), ok]);
  await sleep(4000);
  check("Oy ve kapatma push URETMIYOR", pushRows(B) === 1, `${pushRows(B)}`);
  await group(a, xml("body", {}, "📊 Ikinci anket"), poll());
  await sleep(4000);
  check("Kontrol: anket mesaji (govdeli) push uretiyor", pushRows(B) === 0, `${pushRows(B)}`);
  b = await connect(B);
  await sleep(1500);
  for (const [name, id, ok] of offline) check(`${name}: cevrimdisi abone baglaninca aliyor`, received(b, id).length === 1 && ok(received(b, id)[0]), `${received(b, id).length}`);

  await Promise.all([a, b, c].map(x => x.stop().catch(() => { })));
} finally {
  await api("destroy_room", { name: ROOM, service: MUC });
  for (const u of [A, B, C]) await api("unregister", { user: u, host: DOMAIN });
  await sleep(500);
  psql(`delete from archive where username='${room}' or username like 'probe-pt-%'; delete from spool where username like 'probe-pt-%'`);
  const left = psql(`select (select count(*) from archive where username like 'probe-pt-%') + (select count(*) from spool where username like 'probe-pt-%') + (select count(*) from push_session where username like 'probe-pt-%')`);
  console.log(`BILGI  Deneme kullanicilarindan kalan kayit: ${left}`);
}

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
