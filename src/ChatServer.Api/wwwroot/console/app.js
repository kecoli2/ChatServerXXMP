(() => {
  const { client, xml } = XMPP;
  const NS_MAM = 'urn:xmpp:mam:2';
  const NS_FWD = 'urn:xmpp:forward:0';
  const NS_DELAY = 'urn:xmpp:delay';
  const NS_SID = 'urn:xmpp:sid:0';
  const NS_EVENT = 'http://jabber.org/protocol/pubsub#event';
  const NS_MUC = 'http://jabber.org/protocol/muc';
  const MAX_LEN = 2000;
  const STORE = 'chatconsole.accounts';

  const state = { accounts: [], activeId: null, tab: 'chat' };

  const $ = (s, r = document) => r.querySelector(s);
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }

  let toastTimer;
  function toast(msg, err = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = err ? 'err' : '';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
  }

  function decodeJwt(token) {
    try {
      const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
    } catch { return {}; }
  }

  const active = () => state.accounts.find(a => a.id === state.activeId);

  function log(acc, kind, text) {
    acc.log.push({ kind, text: String(text), at: new Date() });
    if (acc.log.length > 500) acc.log.shift();
    if (acc.id === state.activeId && state.tab === 'log') renderLog(acc);
  }

  async function api(acc, method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (acc) headers.Authorization = 'Bearer ' + acc.token;
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { }
    if (acc) log(acc, res.ok ? 'api' : 'err', `${method} ${path} -> ${res.status}${json && json.error ? ' ' + json.error : ''}`);
    if (!res.ok) {
      const err = new Error((json && (json.error || json.title)) || `HTTP ${res.status}`);
      err.status = res.status;
      err.detail = json && json.detail;
      throw err;
    }
    return json;
  }

  function saveAccounts() {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(state.accounts.map(a => ({ id: a.id, email: a.email, token: a.token, label: a.label }))));
    } catch { }
  }

  function newAccount(token, email) {
    const c = decodeJwt(token);
    const userId = c.UserId, tenantId = c.TenantId;
    const label = c.FullName || email || `Kullanici ${userId}`;
    return {
      id: `${tenantId}:${userId}`, userId: Number(userId), tenantId, email: email || '', label, token,
      session: null, xmpp: null, status: 'offline', myBare: '', myLocal: '',
      contacts: [], groups: [], groupDetail: {}, convs: {}, names: {}, joined: new Set(),
      activeChat: null, activeGroup: null, creatingGroup: false, log: [], refreshTimer: null,
    };
  }

  function checkProblems(check) {
    if (!check) return [];
    const p = [];
    if (!check.signatureValid) p.push("imza doğrulanamadı (DEV_REPZONE_SIGNING_KEY bu API'nin JWTSecret'i olmalı)");
    if (!check.issuerAccepted) p.push(`issuer "${check.issuer}" kabul listesinde değil (REPZONE_ISSUER)`);
    if (!check.audienceAccepted) p.push(`audience "${check.audience}" kabul listesinde değil (REPZONE_AUDIENCE)`);
    if (!check.hasUserIdClaim || !check.hasTenantIdClaim) p.push('UserId/TenantId claim yok');
    return p;
  }

  function tokenSummary(acc) {
    if (!acc.tokenCheck) return '';
    const problems = checkProblems(acc.tokenCheck);
    return problems.length ? `⚠ token: ${problems.join('; ')}` : `token ✓ (issuer ${acc.tokenCheck.issuer})`;
  }

  async function addAccount(token, email, check) {
    const acc = newAccount(token, email);
    acc.tokenCheck = check || null;
    if (!acc.userId) { toast('Token geçersiz (UserId/TenantId yok)', true); return; }
    const old = state.accounts.find(a => a.id === acc.id);
    if (old) await removeAccount(old.id, false);
    state.accounts.push(acc);
    state.activeId = acc.id;
    saveAccounts();
    render();
    const problems = checkProblems(check);
    if (check) log(acc, problems.length ? 'err' : 'api', 'token tanılama: ' + JSON.stringify({ ...check, claimNames: undefined }));
    if (problems.length) toast(`Token sorunu: ${problems.join('; ')}`, true);
    await connect(acc);
  }

  async function removeAccount(id, redraw = true) {
    const acc = state.accounts.find(a => a.id === id);
    if (!acc) return;
    clearInterval(acc.refreshTimer);
    if (acc.xmpp) { try { await acc.xmpp.stop(); } catch { } }
    state.accounts = state.accounts.filter(a => a.id !== id);
    if (state.activeId === id) state.activeId = state.accounts[0]?.id ?? null;
    saveAccounts();
    if (redraw) render();
  }

  async function connect(acc) {
    acc.status = 'connecting';
    renderAccounts();
    try {
      acc.session = await api(acc, 'POST', '/chat/session');
    } catch (e) {
      acc.status = 'offline';
      renderAccounts();
      toast(`${acc.label}: oturum alınamadı (${e.message})`, true);
      return;
    }
    acc.myBare = acc.session.jid;
    acc.myLocal = acc.session.jid.split('@')[0];
    acc.names[acc.myLocal] = acc.label;
    if (acc.xmpp) { const old = acc.xmpp; acc.xmpp = null; try { await old.stop(); } catch { } }

    const c = client({ service: acc.session.webSocketUrl, domain: acc.session.domain, username: acc.myLocal, password: acc.session.token });
    acc.xmpp = c;
    acc.joined = new Set();
    c.on('input', x => log(acc, 'in', x));
    c.on('output', x => log(acc, 'out', x));
    c.on('error', e => log(acc, 'err', 'xmpp: ' + (e && e.message ? e.message : e)));
    c.on('offline', () => { if (acc.xmpp === c) { acc.status = 'offline'; acc.joined = new Set(); renderAccounts(); } });
    c.on('online', async () => {
      acc.status = 'online';
      await c.send(xml('presence'));
      renderAccounts();
      await Promise.allSettled([loadContacts(acc), loadGroups(acc)]);
      if (acc.id === state.activeId) render();
    });
    c.on('stanza', st => onStanza(acc, st));
    clearInterval(acc.refreshTimer);
    acc.refreshTimer = setInterval(() => connect(acc), 45 * 60 * 1000);
    try { await c.start(); } catch (e) { log(acc, 'err', 'xmpp start: ' + (e.message || e)); }
  }

  async function loadContacts(acc, refresh = false) {
    acc.contacts = await api(acc, 'GET', '/chat/contacts' + (refresh ? '?refresh=true' : ''));
    for (const c of acc.contacts) acc.names[c.jid.split('@')[0]] = c.displayName;
    if (acc.id === state.activeId) { renderChatList(acc); renderGroupsList(acc); }
  }

  async function loadGroups(acc) {
    acc.groups = await api(acc, 'GET', '/chat/groups');
    for (const g of acc.groups) {
      try {
        const d = await api(acc, 'GET', `/chat/groups/${g.id}`);
        acc.groupDetail[g.id] = d;
        for (const m of d.members) acc.names[m.jid.split('@')[0]] = m.displayName;
      } catch { }
    }
    if (acc.id === state.activeId) renderGroupsList(acc);
  }

  function getConv(acc, key, init) {
    if (!acc.convs[key]) acc.convs[key] = { key, msgs: [], seen: new Set(), unread: 0, loaded: false, draft: '', ...init };
    return acc.convs[key];
  }

  function keysOf(msg, outer) {
    const keys = [];
    for (const m of [outer, msg]) {
      if (!m) continue;
      const sid = m.getChild && m.getChild('stanza-id', NS_SID);
      if (sid) keys.push('a:' + sid.attrs.id);
    }
    if (msg.attrs.id) keys.push('m:' + msg.attrs.id);
    return keys;
  }

  function pushMsg(acc, conv, m) {
    if (m.keys.some(k => conv.seen.has(k))) return false;
    m.keys.forEach(k => conv.seen.add(k));
    conv.msgs.push(m);
    conv.msgs.sort((a, b) => a.ts - b.ts);
    const visible = acc.id === state.activeId && viewingConv(acc) === conv;
    if (visible) updateMessages(acc);
    else if (!m.out && !m.hist) conv.unread++;
    if (acc.id === state.activeId) { renderChatList(acc); renderGroupsList(acc); }
    renderAccounts();
    return true;
  }

  function viewingConv(acc) {
    if (state.tab === 'chat' && acc.activeChat) return acc.convs[acc.activeChat];
    if (state.tab === 'groups' && acc.activeGroup) return acc.convs[acc.activeGroup];
    return null;
  }

  function onStanza(acc, st) {
    if (st.is('message')) return handleMessage(acc, st);
    if (st.is('presence') && st.attrs.type === 'error') toast(`${acc.label}: presence hatası`, true);
  }

  function handleMessage(acc, st) {
    const ev = st.getChild('event', NS_EVENT);
    if (ev) {
      const inner = ev.getChild('items')?.getChild('item')?.getChild('message');
      if (inner) addIncoming(acc, inner, st, true);
      return;
    }
    if (st.getChild('result', NS_MAM) || st.attrs.type === 'error') return;
    if (!st.getChildText('body')) return;
    addIncoming(acc, st, st, false);
  }

  function addIncoming(acc, msg, outer, envelope) {
    const body = msg.getChildText('body');
    if (!body) return;
    const from = msg.attrs.from || outer.attrs.from || '';
    const [bare, res] = from.split('/');
    const ts = Date.now();
    if (msg.attrs.type === 'groupchat') {
      ensureGroupKnown(acc, bare);
      const conv = getConv(acc, 'group:' + bare, { type: 'group', jid: bare, title: groupTitle(acc, bare) });
      pushMsg(acc, conv, { who: res || '', out: res === acc.myLocal, body, ts, keys: keysOf(msg, outer), env: envelope });
    } else {
      const out = bare === acc.myBare;
      const peer = out ? (msg.attrs.to || '').split('/')[0] : bare;
      const conv = getConv(acc, 'chat:' + peer, { type: 'chat', jid: peer, title: acc.names[peer.split('@')[0]] || peer });
      pushMsg(acc, conv, { who: '', out, body, ts, keys: keysOf(msg, outer) });
    }
  }

  function ensureGroupKnown(acc, roomJid) {
    if (acc.groups.some(g => g.roomJid === roomJid)) return;
    clearTimeout(acc.groupReload);
    acc.groupReload = setTimeout(async () => {
      try {
        await loadGroups(acc);
        const conv = acc.convs['group:' + roomJid];
        if (conv) conv.title = groupTitle(acc, roomJid);
        renderAccounts();
      } catch { }
    }, 300);
  }

  function groupTitle(acc, roomJid) {
    return acc.groups.find(g => g.roomJid === roomJid)?.name || roomJid;
  }

  async function mamQuery(acc, { to, withJid }) {
    const queryid = uid();
    const fields = [xml('field', { var: 'FORM_TYPE', type: 'hidden' }, xml('value', {}, NS_MAM))];
    if (withJid) fields.push(xml('field', { var: 'with' }, xml('value', {}, withJid)));
    const iq = xml('iq', { type: 'set', ...(to ? { to } : {}) },
      xml('query', { xmlns: NS_MAM, queryid },
        xml('x', { xmlns: 'jabber:x:data', type: 'submit' }, ...fields),
        xml('set', { xmlns: 'http://jabber.org/protocol/rsm' }, xml('max', {}, '50'), xml('before'))));
    const items = [];
    const handler = (st) => {
      const r = st.is('message') && st.getChild('result', NS_MAM);
      if (!r || r.attrs.queryid !== queryid) return;
      const fwd = r.getChild('forwarded', NS_FWD);
      const inner = fwd && fwd.getChild('message');
      const delay = fwd && fwd.getChild('delay', NS_DELAY);
      if (inner) items.push({ id: r.attrs.id, msg: inner, stamp: delay && delay.attrs.stamp });
    };
    acc.xmpp.on('stanza', handler);
    try {
      await acc.xmpp.iqCaller.request(iq, 12000);
      await sleep(250);
    } finally { acc.xmpp.off('stanza', handler); }
    return items;
  }

  async function loadHistory(acc, conv) {
    if (conv.loaded || !acc.xmpp || acc.status !== 'online') return;
    conv.loaded = true;
    try {
      const items = await mamQuery(acc, conv.type === 'group' ? { to: conv.jid } : { withJid: conv.jid });
      for (const it of items) {
        const body = it.msg.getChildText('body');
        if (!body) continue;
        const [bare, res] = (it.msg.attrs.from || '').split('/');
        const keys = ['a:' + it.id];
        if (it.msg.attrs.id) keys.push('m:' + it.msg.attrs.id);
        const ts = it.stamp ? Date.parse(it.stamp) : Date.now();
        if (conv.type === 'group') pushMsg(acc, conv, { who: res || '', out: res === acc.myLocal, body, ts, keys, hist: true });
        else pushMsg(acc, conv, { who: '', out: bare === acc.myBare, body, ts, keys, hist: true });
      }
      updateMessages(acc);
    } catch (e) {
      conv.loaded = false;
      log(acc, 'err', 'MAM: ' + (e.message || e));
    }
  }

  async function sendText(acc, conv, text) {
    text = text.trim();
    if (!text) return;
    if (text.length > MAX_LEN) { toast(`Mesaj en fazla ${MAX_LEN} karakter olabilir`, true); return; }
    if (acc.status !== 'online') { toast('Bağlı değil', true); return; }
    const id = uid();
    if (conv.type === 'group') {
      await acc.xmpp.send(xml('message', { type: 'groupchat', to: conv.jid, id }, xml('body', {}, text)));
    } else {
      await acc.xmpp.send(xml('message', { type: 'chat', to: conv.jid, id }, xml('body', {}, text)));
      pushMsg(acc, conv, { who: '', out: true, body: text, ts: Date.now(), keys: ['m:' + id] });
    }
  }

  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('tr-TR');

  function updateMessages(acc) {
    const box = $('#msgs');
    const conv = viewingConv(acc);
    if (!box || !conv) return;
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    box.replaceChildren(...conv.msgs.map(m => el('div', { class: 'msg' + (m.out ? ' out' : '') + (m.hist ? ' hist' : '') },
      conv.type === 'group' && !m.out ? el('div', { class: 'who' }, acc.names[m.who] || m.who || 'oda') : null,
      m.body,
      el('div', { class: 'time' }, fmtTime(m.ts) + (m.env ? ' · zarf' : '')))));
    if (stick) box.scrollTop = box.scrollHeight;
  }

  function buildPane(acc, conv, extra) {
    const input = el('textarea', { rows: 2, maxlength: MAX_LEN, placeholder: 'Mesaj yazın (Enter: gönder, Shift+Enter: yeni satır)' });
    input.value = conv.draft || '';
    const count = el('div', { class: 'count' }, `${input.value.length}/${MAX_LEN}`);
    input.addEventListener('input', () => { conv.draft = input.value; count.textContent = `${input.value.length}/${MAX_LEN}`; });
    const send = async () => { const t = input.value; input.value = ''; conv.draft = ''; count.textContent = `0/${MAX_LEN}`; await sendText(acc, conv, t); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    const pane = el('div', { class: 'pane' },
      el('div', { class: 'head' }, el('div', { class: 't' }, conv.title), el('span', { class: 'muted' }, conv.jid)),
      extra || null,
      el('div', { class: 'messages', id: 'msgs' }),
      el('div', { class: 'composer' }, input, count, el('button', { onclick: send }, 'Gönder')));
    return pane;
  }

  async function openConv(acc, key, tabKind) {
    const conv = acc.convs[key];
    if (tabKind === 'chat') acc.activeChat = key; else { acc.activeGroup = key; acc.creatingGroup = false; }
    conv.unread = 0;
    render();
    await loadHistory(acc, conv);
  }

  function renderAccounts() {
    const box = $('#accountList');
    box.replaceChildren(...state.accounts.map(acc => {
      const unread = Object.values(acc.convs).reduce((n, c) => n + c.unread, 0);
      return el('div', { class: 'account' + (acc.id === state.activeId ? ' active' : ''), onclick: () => { state.activeId = acc.id; render(); } },
        el('span', { class: 'dot ' + acc.status }),
        el('div', { class: 'name' }, acc.label, el('div', { class: 'sub' }, acc.myBare || acc.email || acc.id)),
        unread ? el('span', { class: 'badge' }, unread) : null,
        el('button', { class: 'x', title: 'Kaldır', onclick: (e) => { e.stopPropagation(); removeAccount(acc.id); } }, '×'));
    }));
  }

  function renderChatList(acc) {
    const box = $('#listChat');
    if (!box) return;
    box.replaceChildren(
      el('div', { class: 'toolbar' }, el('button', { class: 'secondary', onclick: async () => { try { await loadContacts(acc, true); toast('Kişiler Repzone API\'sinden yenilendi'); } catch (e) { toast(e.message, true); } } }, 'Yenile (Repzone)')),
      ...(acc.contacts.length ? [] : [el('div', { class: 'muted' }, 'Kişi yok. Repzone ekibinizde kullanıcı olmayabilir.')]),
      ...acc.contacts.map(c => {
        const key = 'chat:' + c.jid;
        const conv = getConv(acc, key, { type: 'chat', jid: c.jid, title: c.displayName });
        return el('div', { class: 'item' + (acc.activeChat === key ? ' active' : ''), onclick: () => openConv(acc, key, 'chat') },
          el('div', { class: 'name' }, c.displayName, el('div', { class: 'meta' }, c.role || '')),
          conv.unread ? el('span', { class: 'badge' }, conv.unread) : null);
      }));
  }

  function renderChatTab(acc) {
    const root = $('#tab-chat');
    root.replaceChildren(el('div', { class: 'split' }, el('div', { class: 'list', id: 'listChat' }), el('div', { id: 'paneChat', style: 'min-width:0;height:100%' })));
    renderChatList(acc);
    const conv = acc.activeChat && acc.convs[acc.activeChat];
    $('#paneChat').replaceChildren(conv ? buildPane(acc, conv) : el('div', { class: 'empty', style: 'height:100%;display:flex' }, 'Soldan bir kişi seçin.'));
    updateMessages(acc);
  }

  function renderGroupsList(acc) {
    const box = $('#listGroups');
    if (!box) return;
    box.replaceChildren(
      el('div', { class: 'toolbar' },
        el('button', { onclick: () => { acc.creatingGroup = true; acc.activeGroup = null; render(); } }, 'Yeni grup'),
        el('button', { class: 'secondary', onclick: async () => { try { await loadGroups(acc); } catch (e) { toast(e.message, true); } } }, 'Yenile')),
      ...acc.groups.map(g => {
        const key = 'group:' + g.roomJid;
        const conv = getConv(acc, key, { type: 'group', jid: g.roomJid, title: g.name });
        conv.title = g.name;
        return el('div', { class: 'item' + (acc.activeGroup === key ? ' active' : ''), onclick: () => openConv(acc, key, 'groups') },
          el('div', { class: 'name' }, g.name, el('div', { class: 'meta' }, `${g.memberCount} üye${g.isOwner ? ' · sahibi siz' : ''}`)),
          conv.unread ? el('span', { class: 'badge' }, conv.unread) : null);
      }));
  }

  function groupExtra(acc, conv) {
    const g = acc.groups.find(x => x.roomJid === conv.jid);
    if (!g) return null;
    const d = acc.groupDetail[g.id];
    const members = d ? d.members : [];
    const bar = el('div', { class: 'members' }, el('span', { class: 'muted' }, 'Üyeler:'),
      ...members.map(m => el('span', { class: 'chip' }, m.displayName + (m.isOwner ? ' (sahip)' : ''),
        g.isOwner && !m.isOwner ? el('button', { class: 'x', title: 'Çıkar', onclick: () => groupAction(acc, g, 'remove', m.userId) }, '×') : null)));
    if (g.isOwner) {
      const inGroup = new Set(members.map(m => m.userId));
      const candidates = acc.contacts.filter(c => !inGroup.has(c.userId));
      const sel = el('select', { style: 'width:auto;margin:0' }, ...candidates.map(c => el('option', { value: c.userId }, c.displayName)));
      bar.append(sel, el('button', { class: 'secondary', onclick: () => sel.value && groupAction(acc, g, 'add', Number(sel.value)) }, 'Ekle'));
      bar.append(el('button', { class: 'danger', onclick: () => confirm('Grup silinsin mi?') && groupAction(acc, g, 'delete') }, 'Grubu sil'));
    } else {
      bar.append(el('button', { class: 'danger', onclick: () => groupAction(acc, g, 'leave') }, 'Ayrıl'));
    }
    return bar;
  }

  async function groupAction(acc, g, action, userId) {
    try {
      if (action === 'add') await api(acc, 'POST', `/chat/groups/${g.id}/members`, { userIds: [userId] });
      else if (action === 'remove') await api(acc, 'DELETE', `/chat/groups/${g.id}/members/${userId}`);
      else if (action === 'leave') await api(acc, 'DELETE', `/chat/groups/${g.id}/members/${acc.userId}`);
      else if (action === 'delete') { await api(acc, 'DELETE', `/chat/groups/${g.id}`); acc.activeGroup = null; }
      await loadGroups(acc);
      render();
    } catch (e) { toast(`İşlem başarısız: ${e.message}`, true); }
  }

  function renderCreateGroup(acc) {
    const name = el('input', { placeholder: 'Grup adı', maxlength: 100 });
    const boxes = acc.contacts.map(c => ({ c, cb: el('input', { type: 'checkbox', style: 'width:auto;margin:0 8px 0 0' }) }));
    return el('div', { class: 'form' }, el('h2', {}, 'Yeni grup'), name,
      el('div', {}, ...boxes.map(({ c, cb }) => el('label', { style: 'display:block;padding:3px 0' }, cb, c.displayName))),
      el('button', {
        onclick: async () => {
          const ids = boxes.filter(b => b.cb.checked).map(b => b.c.userId);
          try {
            const g = await api(acc, 'POST', '/chat/groups', { name: name.value, memberUserIds: ids });
            await loadGroups(acc);
            acc.creatingGroup = false;
            await openConv(acc, 'group:' + g.roomJid, 'groups');
          } catch (e) { toast(`Grup oluşturulamadı: ${e.message}`, true); }
        }
      }, 'Oluştur'));
  }

  function renderGroupsTab(acc) {
    const root = $('#tab-groups');
    root.replaceChildren(el('div', { class: 'split' }, el('div', { class: 'list', id: 'listGroups' }), el('div', { id: 'paneGroups', style: 'min-width:0;height:100%;overflow:auto' })));
    renderGroupsList(acc);
    const pane = $('#paneGroups');
    if (acc.creatingGroup) { pane.replaceChildren(renderCreateGroup(acc)); return; }
    const conv = acc.activeGroup && acc.convs[acc.activeGroup];
    pane.replaceChildren(conv ? buildPane(acc, conv, groupExtra(acc, conv)) : el('div', { class: 'empty', style: 'height:100%;display:flex' }, 'Bir grup seçin veya yeni grup oluşturun.'));
    updateMessages(acc);
  }

  function renderLog(acc) {
    const root = $('#tab-log');
    const box = el('div', { class: 'log' }, ...acc.log.slice(-400).map(l =>
      el('div', { class: l.kind }, `${fmtTime(l.at)} ${l.kind === 'in' ? '<<' : l.kind === 'out' ? '>>' : '  '} ${l.text.length > 600 ? l.text.slice(0, 600) + '...' : l.text}`)));
    root.replaceChildren(box);
    box.scrollTop = box.scrollHeight;
  }

  function renderWorkspace() {
    const acc = active();
    $('#empty').hidden = !!acc;
    $('#workspace').hidden = !acc;
    if (!acc) return;
    $('#workspaceHeader').replaceChildren(
      el('span', { class: 'title' }, acc.label),
      el('span', { class: 'muted' }, `${acc.myBare || '...'} · ${acc.status}`),
      el('span', { class: 'muted', style: 'font-size:11px' }, tokenSummary(acc)),
      el('span', { style: 'flex:1' }),
      el('button', { class: 'secondary', onclick: () => connect(acc) }, 'Yeniden bağlan'));
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('active', b.dataset.tab === state.tab);
    for (const t of ['chat', 'groups', 'log']) $('#tab-' + t).hidden = state.tab !== t;
    if (state.tab === 'chat') renderChatTab(acc);
    else if (state.tab === 'groups') renderGroupsTab(acc);
    else renderLog(acc);
  }

  function render() { renderAccounts(); renderWorkspace(); }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#loginEmail').value.trim(), password = $('#loginPassword').value;
    try {
      const r = await api(null, 'POST', '/dev/repzone/login', { email, password });
      $('#loginPassword').value = '';
      await addAccount(r.accessToken, email, r.check);
    } catch (err) {
      toast(err.message === 'repzone_api_not_configured' ? 'Repzone API adresi ayarlı değil (REPZONE_API_BASE_URL)' : `Giriş başarısız: ${err.detail || err.message}`, true);
    }
  });
  $('#tokenAdd').addEventListener('click', async () => {
    const t = $('#tokenInput').value.trim();
    if (t) { $('#tokenInput').value = ''; await addAccount(t, ''); }
  });
  for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });

  (async () => {
    try {
      const cfg = await api(null, 'GET', '/dev/config');
      $('#serverInfo').textContent = `Repzone API: ${cfg.repzoneApiConfigured ? cfg.repzoneApiBaseUrl : 'AYARLI DEĞİL'} · otomatik hazırlama: ${cfg.autoProvision ? 'açık' : 'kapalı'}`;
    } catch { $('#serverInfo').textContent = 'Sunucu bilgisi alınamadı'; }
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE) || '[]');
      for (const s of saved) {
        const acc = newAccount(s.token, s.email);
        state.accounts.push(acc);
        state.activeId = state.activeId || acc.id;
      }
      render();
      for (const acc of state.accounts) connect(acc);
    } catch { render(); }
  })();
})();
