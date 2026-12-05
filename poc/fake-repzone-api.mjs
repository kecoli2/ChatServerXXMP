import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

const envFile = Object.fromEntries(fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const PORT = Number(process.env.PORT ?? 18095);
const KEY = process.env.SIGNING_KEY ?? envFile.DEV_REPZONE_SIGNING_KEY;
const ISSUER = process.env.ISSUER ?? "http://localhost:5001";

const TENANT = 7;
const users = [
  { email: "sup1@demo.test", password: "Test1234", userId: 101, first: "Ayse", last: "Supervisor", role: "Supervisor", team: [201, 202] },
  { email: "sup2@demo.test", password: "Test1234", userId: 102, first: "Hakan", last: "Supervisor", role: "Supervisor", team: [203] },
  { email: "rep1@demo.test", password: "Test1234", userId: 201, first: "Mehmet", last: "Temsilci", role: "Representative", team: [] },
  { email: "rep2@demo.test", password: "Test1234", userId: 202, first: "Zeynep", last: "Temsilci", role: "Representative", team: [] },
  { email: "rep3@demo.test", password: "Test1234", userId: 203, first: "Can", last: "Temsilci", role: "Representative", team: [] },
  { email: "office1@demo.test", password: "Test1234", userId: 204, first: "Deniz", last: "Ofis", role: "Supervisor", team: [], representativeId: 0 },
];
const byId = (id) => users.find(u => u.userId === id);
const repId = (u) => u.representativeId ?? u.userId + 4000;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function mint(u) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64({ alg: "HS256", typ: "JWT" });
  const p = b64({ iss: ISSUER, aud: ISSUER, TenantId: String(TENANT), UserId: String(u.userId), RepresentativeId: String(repId(u)),
    FullName: `${u.first} ${u.last}`, Role: u.role, PhotoPath: "", Email: u.email, iat: now, exp: now + 720 * 3600 });
  return `${h}.${p}.${crypto.createHmac("sha256", Buffer.from(KEY, "utf8")).update(`${h}.${p}`).digest("base64url")}`;
}
function verify(auth) {
  const token = (auth ?? "").replace(/^Bearer\s+/i, "");
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return null;
  const expected = crypto.createHmac("sha256", Buffer.from(KEY, "utf8")).update(`${h}.${p}`).digest("base64url");
  if (expected !== s) return null;
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  return claims.exp * 1000 > Date.now() ? claims : null;
}
const member = (u) => ({ UserId: u.userId, TenantId: TENANT, RepresentativeId: repId(u), FirstName: u.first, LastName: u.last, PhotoPath: null, Role: u.role, Email: u.email });

const send = (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", d => raw += d);
  req.on("end", () => {
    const path = req.url.split("?")[0];
    console.log(`${new Date().toISOString().slice(11, 19)} ${req.method} ${path}`);

    if (req.method === "POST" && path === "/api/Auth/Login") {
      let body = {}; try { body = JSON.parse(raw); } catch {}
      const u = users.find(x => x.email.toLowerCase() === String(body.Email ?? "").toLowerCase() && x.password === body.Password);
      if (!u) return send(res, 401, { Message: "invalid credentials" });
      return send(res, 200, {
        TenantId: String(TENANT), UserId: u.userId, RepresentativeId: repId(u), FirstName: u.first, LastName: u.last, Phone: null, Email: u.email, ProfileImageUrl: null,
        TokenResponse: { AccessToken: mint(u), TokenType: "Bearer", FirstName: u.first, LastName: u.last, Role: u.role, UserName: u.email, Email: u.email,
          FirstLogin: false, UserId: u.userId, PhotoPath: null, IsAuthSuccessful: true, NeedToChangePassword: false, TwoFactorVerifyRequired: false, TwoFactorType: 0,
          TenantId: TENANT, RepresentativeId: repId(u), OrganizationId: 1 }
      });
    }

    if (req.method === "GET" && path === "/api/Auth/Info/ChatMember") {
      const claims = verify(req.headers.authorization);
      if (!claims) return send(res, 401, { Message: "unauthorized" });
      const me = byId(Number(claims.UserId));
      return send(res, 200, (me?.team ?? []).map(id => byId(id)).filter(Boolean).map(member));
    }

    if (req.method === "POST" && path === "/__admin/team") {
      const body = JSON.parse(raw);
      const u = byId(body.userId);
      if (!u) return send(res, 404, {});
      u.team = body.team;
      return send(res, 200, { userId: u.userId, team: u.team });
    }

    if (req.method === "POST" && path === "/__admin/representative") {
      const body = JSON.parse(raw);
      const u = byId(body.userId);
      if (!u) return send(res, 404, {});
      u.representativeId = body.representativeId ?? undefined;
      return send(res, 200, { userId: u.userId, representativeId: repId(u) });
    }

    if (req.method === "GET" && path === "/__users") return send(res, 200, users.map(u => ({ email: u.email, password: u.password, userId: u.userId, name: `${u.first} ${u.last}`, role: u.role, team: u.team })));
    send(res, 404, {});
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`fake Repzone API listening on :${PORT} (issuer ${ISSUER})`));
