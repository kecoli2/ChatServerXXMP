const API = process.env.API ?? "http://localhost:5290";
const FAKE = process.env.FAKE ?? "http://localhost:18095";
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -> " + extra : ""}`); };

const cfg = await (await fetch(`${API}/dev/config`)).json();
if (!String(cfg.repzoneApiBaseUrl ?? "").includes(new URL(FAKE).port)) {
  console.error(`Bu test sahte Repzone API'siyle calismali (API su an: ${cfg.repzoneApiBaseUrl}, FAKE: ${FAKE}).`);
  process.exit(2);
}

const call = async (method, path, tok, body) => {
  const headers = { "Content-Type": "application/json" };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json };
};
const fake = (path, body) => fetch(`${FAKE}${path}`, { method: "POST", body: JSON.stringify(body) });
const setRep = (userId, representativeId) => fake("/__admin/representative", { userId, representativeId });
const setTeam = (userId, team) => fake("/__admin/team", { userId, team });
const login = async (email) => (await call("POST", "/dev/repzone/login", null, { email, password: "Test1234" })).json?.accessToken;
const contacts = async (tok, refresh = true) => (await call("GET", `/chat/contacts${refresh ? "?refresh=true" : ""}`, tok)).json ?? [];
const of = (list, userId) => list.find(c => c.userId === userId);
const random = () => 100000 + Math.floor(Math.random() * 800000);

console.log("== Kisi listesinde representativeId testi ==");
await setTeam(101, [201, 202]); await setTeam(102, [203]);
for (const id of [101, 102, 201, 202, 203]) await setRep(id);

let sup1 = await login("sup1@demo.test");
const rep1 = await login("rep1@demo.test");
let list = await contacts(sup1);
check("Amir ekibinde representativeId (Team yanitindan)", of(list, 201)?.representativeId === 4201 && of(list, 202)?.representativeId === 4202, JSON.stringify(list.map(c => [c.userId, c.representativeId])));
let seen = of(await contacts(rep1), 101);
check("Temsilci amirinin representativeId degerini gorur (amirin token'indan)", seen?.representativeId === 4101, String(seen?.representativeId));

const teamValue = random();
await setRep(202, teamValue);
list = await contacts(sup1);
check("Hic yeni giris yapmayan uyenin degeri Team yanitindan guncellenir", of(list, 202)?.representativeId === teamValue, String(of(list, 202)?.representativeId));
await setRep(202, 0);
list = await contacts(sup1);
check("Team yanitinda deger yoksa bilinen deger silinmez", of(list, 202)?.representativeId === teamValue, String(of(list, 202)?.representativeId));

const claimValue = random();
await setRep(101, claimValue);
sup1 = await login("sup1@demo.test");
await contacts(sup1, false);
seen = of(await contacts(rep1), 101);
check("Ters yonlu kisi: amirin yeni token'indaki deger temsilciye yansir", seen?.representativeId === claimValue, String(seen?.representativeId));

await setTeam(102, [203, 204]);
const sup2 = await login("sup2@demo.test");
list = await contacts(sup2);
const office = of(list, 204);
check("Temsilci kaydi olmayan kiside representativeId null (alan yanitta var)", office && "representativeId" in office && office.representativeId === null, JSON.stringify(office));
const officeToken = await login("office1@demo.test");
seen = of(await contacts(officeToken), 102);
check("Token'inda deger 0 olan kisi baskalarini normal gorur", seen?.representativeId === 4102, String(seen?.representativeId));
check("Kendi token'inda 0 olan kisi null kalir", of(await contacts(sup2), 204)?.representativeId === null);

await setTeam(102, [203]);
list = await contacts(sup2);
check("Ekip temizligi: gecici uye listeden kalkti", !of(list, 204));

for (const id of [101, 102, 201, 202, 203]) await setRep(id);
sup1 = await login("sup1@demo.test");
list = await contacts(sup1);
check("Demo degerleri geri yazildi", of(list, 201)?.representativeId === 4201 && of(list, 202)?.representativeId === 4202);

const failed = results.filter(r => !r).length;
console.log(`\nSonuc: ${results.length - failed}/${results.length} gecti`);
process.exit(failed ? 1 : 0);
