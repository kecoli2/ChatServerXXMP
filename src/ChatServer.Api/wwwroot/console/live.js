const NS = { ps: 'http://jabber.org/protocol/pubsub', event: 'http://jabber.org/protocol/pubsub#event', live: 'urn:repzone:live:0' };
const { client, xml } = window.XMPP;
const $ = (s) => document.querySelector(s);
const status = (text) => { $('#status').textContent = text; };

const STATUS = {
  online: { label: 'Online', color: '#3fa9d6' },
  visit: { label: 'Ziyarette', color: '#3f9442' },
  pause: { label: 'Molada', color: '#e29a1d' },
  dayoff: { label: 'İzinde', color: '#6b3fc0' },
  offline: { label: 'Offline', color: '#c0392b' },
};
const OPERATION = { PAUSE: 2, LOGOUT: 3, VISITSTART: 6, DAYOFF: 8 };
const STALE_MS = 10 * 60 * 1000;

async function call(token, method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

function xmppClient(session) {
  const xmpp = client({ service: session.webSocketUrl, domain: session.domain, username: session.jid.split('@')[0], password: session.token });
  xmpp.on('error', (e) => { status(`XMPP hatası: ${e.message}`); $('#info').textContent = `XMPP hatası: ${e.message}`; });
  xmpp.on('online', () => xmpp.send(xml('presence')));
  return xmpp;
}

const reps = new Map();
const markers = L.layerGroup();
let map, filter = null, fitted = false, drawQueued = false;

const statusOf = (rep) => {
  const s = rep.state;
  if (!s || Date.now() - s.sentAt > STALE_MS) return 'offline';
  const op = s.location?.dailyOperationType;
  if (op === OPERATION.LOGOUT) return 'offline';
  if (op === OPERATION.VISITSTART) return 'visit';
  if (op === OPERATION.PAUSE) return 'pause';
  if (op === OPERATION.DAYOFF) return 'dayoff';
  return 'online';
};

const element = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};

const avatar = (rep) => {
  const a = element('div', 'avatar', rep.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase());
  a.style.borderColor = STATUS[statusOf(rep)].color;
  return a;
};

const customerOf = (rep) => {
  if (statusOf(rep) !== 'visit') return '';
  const parts = (rep.state.location?.description || '').split('|');
  return parts[2] || rep.state.visitProgress?.inProgressCustomerName || '';
};

function paintRow(rep) {
  const body = element('div', 'body');
  const top = element('div', 'top');
  top.appendChild(element('span', 'name', rep.name));
  const s = rep.state;
  if (s) {
    const battery = s.location?.batteryLevel;
    const time = new Date(s.sentAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    top.appendChild(element('span', battery < 75 ? 'meta low' : 'meta', `${battery ?? '-'}% · ${time}`));
  }
  body.appendChild(top);
  const progress = s?.visitProgress;
  const total = (s?.summary || []).reduce((sum, x) => sum + (x.totalAmount || 0), 0);
  const detail = [
    progress ? `Ziyaret ${progress.visitedRouteCustomerCount}/${progress.routeCustomerCount}` : '',
    total ? `${total.toLocaleString('tr-TR')} ₺` : '',
  ].filter(Boolean).join(' · ');
  body.appendChild(element('div', 'sub', detail || (s ? '' : 'Henüz veri yok')));
  const customer = customerOf(rep);
  if (customer) body.appendChild(element('span', 'badge', `➤ ${customer}`));
  rep.row.replaceChildren(avatar(rep), body);
}

function paintCounters() {
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, 0]));
  for (const rep of reps.values()) counts[statusOf(rep)]++;
  $('#counters').replaceChildren(...Object.entries(STATUS).map(([key, v]) => {
    const b = element('button', filter === key ? 'picked' : '');
    b.append(v.label, element('br'), String(counts[key]));
    b.style.background = v.color;
    b.onclick = () => { filter = filter === key ? null : key; refresh(); };
    return b;
  }));
}

const visible = (rep) => {
  const q = $('#search').value.trim().toLocaleLowerCase('tr-TR');
  return (!filter || statusOf(rep) === filter) && (!q || rep.name.toLocaleLowerCase('tr-TR').includes(q));
};

function drawMarkers() {
  markers.clearLayers();
  const groups = [];
  for (const rep of reps.values()) {
    const l = rep.state?.location;
    if (!l || !visible(rep) || statusOf(rep) === 'offline') continue;
    const point = map.project([l.latitude, l.longitude]);
    const near = groups.find((g) => g.point.distanceTo(point) < 42);
    if (near) near.items.push(rep);
    else groups.push({ point, items: [rep] });
  }
  for (const group of groups) {
    const [first] = group.items;
    const single = group.items.length === 1;
    const icon = L.divIcon({ className: 'pin', iconSize: [40, 40], html: single ? avatar(first) : element('div', 'cluster', String(group.items.length)) });
    const at = [first.state.location.latitude, first.state.location.longitude];
    L.marker(at, { icon, title: group.items.map((r) => r.name).join(', ') })
      .on('click', () => map.setView(at, Math.min(map.getZoom() + 2, 18)))
      .addTo(markers);
  }
}

const queueDraw = () => {
  if (drawQueued) return;
  drawQueued = true;
  setTimeout(() => { drawQueued = false; drawMarkers(); paintCounters(); fit(); }, 300);
};

function fit() {
  if (fitted) return;
  const points = [...reps.values()].filter((r) => r.state?.location).map((r) => [r.state.location.latitude, r.state.location.longitude]);
  if (!points.length) return;
  fitted = true;
  map.fitBounds(points, { padding: [60, 60], maxZoom: 14 });
}

function refresh() {
  for (const rep of reps.values()) {
    paintRow(rep);
    rep.row.hidden = !visible(rep);
  }
  const order = { visit: 0, online: 1, pause: 2, dayoff: 3, offline: 4 };
  $('#reps').append(...[...reps.values()]
    .sort((a, b) => order[statusOf(a)] - order[statusOf(b)] || a.name.localeCompare(b.name, 'tr'))
    .map((r) => r.row));
  queueDraw();
}

function apply(node, state) {
  const rep = reps.get(node);
  if (!rep) return;
  const before = statusOf(rep);
  const delay = Date.now() - state.sentAt;
  const live = rep.state !== undefined;
  rep.state = state;
  if (statusOf(rep) !== before) refresh();
  else { paintRow(rep); queueDraw(); }
  if (live) $('#info').textContent = `${reps.size} temsilci · son olayın gecikmesi ${delay} ms`;
}

async function watch(token, session) {
  const list = await call(token, 'POST', '/chat/live/watch');
  $('#login').hidden = true;
  $('#eagle').hidden = false;
  map = L.map('map', { zoomControl: false }).setView([38.42, 27.14], 11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  markers.addTo(map);
  map.on('zoomend', drawMarkers);
  for (const c of list.channels) {
    const row = element('li');
    const rep = { name: c.displayName, row };
    row.onclick = () => rep.state?.location && map.setView([rep.state.location.latitude, rep.state.location.longitude], 15);
    reps.set(c.node, rep);
  }
  $('#search').addEventListener('input', refresh);
  refresh();
  $('#info').textContent = `${reps.size} temsilci izleniyor`;
  const xmpp = xmppClient(session);
  xmpp.on('stanza', (s) => {
    const items = s.is('message') && s.getChild('event', NS.event)?.getChild('items');
    if (!items) return;
    for (const item of items.getChildren('item')) {
      const data = item.getChildText('data', NS.live);
      if (data) apply(items.attrs.node, JSON.parse(data));
    }
  });
  await xmpp.start();
  setInterval(refresh, 30000);
}

async function publish(token, session) {
  const channel = await call(token, 'POST', '/chat/live/publisher');
  const xmpp = xmppClient(session);
  await xmpp.start();
  let lat = 38.42 + (Math.random() - 0.5) / 20, lon = 27.14 + (Math.random() - 0.5) / 20, sent = 0;
  const tick = async () => {
    lat += (Math.random() - 0.5) / 1500;
    lon += (Math.random() - 0.5) / 1500;
    const state = {
      sentAt: Date.now(),
      location: { latitude: lat, longitude: lon, speed: Math.random() * 8, batteryLevel: 80, dailyOperationType: 6, description: '|M001|Deneme Market' },
      visitProgress: { routeCustomerCount: 24, visitedRouteCustomerCount: Math.floor(sent / 10), inProgressCustomerName: 'Deneme Market' },
      summary: [{ subTypeName: 'Sipariş', processCount: Math.floor(sent / 10), totalAmount: Math.floor(sent / 10) * 1250 }],
    };
    await xmpp.iqCaller.request(xml('iq', { type: 'set', to: channel.service },
      xml('pubsub', { xmlns: NS.ps }, xml('publish', { node: channel.node },
        xml('item', { id: channel.itemId }, xml('data', { xmlns: NS.live }, JSON.stringify(state)))))));
    status(`${++sent} gönderim yapıldı`);
  };
  await tick();
  setInterval(() => tick().catch((e) => status(e.message)), 3000);
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mode = e.submitter.value;
  const email = $('#email').value.trim(), password = $('#password').value;
  try {
    status('giriş yapılıyor');
    const login = await call(null, 'POST', '/dev/repzone/login', { email, password });
    $('#password').value = '';
    const session = await call(login.accessToken, 'POST', '/chat/session');
    if (mode === 'watch') await watch(login.accessToken, session);
    else await publish(login.accessToken, session);
  } catch (error) {
    status(error.message);
  }
});
