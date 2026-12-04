(() => {
  const { client, xml } = XMPP;
  const NS_MAM = 'urn:xmpp:mam:2';
  const NS_FWD = 'urn:xmpp:forward:0';
  const NS_DELAY = 'urn:xmpp:delay';
  const NS_SID = 'urn:xmpp:sid:0';
  const NS_EVENT = 'http://jabber.org/protocol/pubsub#event';
  const NS_RECEIPTS = 'urn:xmpp:receipts';
  const NS_MARKERS = 'urn:xmpp:chat-markers:0';
  const NS_HINTS = 'urn:xmpp:hints';
  const NS_STATES = 'http://jabber.org/protocol/chatstates';
  const NS_RETRACT = 'urn:xmpp:message-retract:1';
  const NS_REACTIONS = 'urn:xmpp:reactions:0';
  const NS_REPLY = 'urn:xmpp:reply:0';
  const NS_FORWARD = 'urn:repzone:chat:0';
  const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '👏', '🎉', '✅'];
  const RETRACTED_TEXT = 'Bu mesaj geri alındı';
  const CHAT_STATES = ['composing', 'paused', 'active', 'inactive', 'gone'];
  const PAUSE_AFTER = 5000, REPEAT_COMPOSING = 20000, TYPING_EXPIRES = 60000;
  const GROUP_PAUSE = 4000, GROUP_REPEAT = 5000, GROUP_EXPIRES = 12000;
  const POLL_QUESTION_MAX = 250, POLL_OPTION_MAX = 100, POLL_MAX_OPTIONS = 10;
  const SHOWS = { available: 'Çevrimiçi', chat: 'Sohbete açık', away: 'Uzakta', xa: 'Uzun süre uzakta', dnd: 'Rahatsız etmeyin', offline: 'Çevrimdışı' };
  const STATES = { sent: '✓ gönderildi', delivered: '✓✓ teslim edildi', read: '✓✓ okundu' };
  const MAX_LEN = 2000;
  const GROUP_POLL = 30000;
  const STORE = 'chatconsole.accounts';
  const CDN_IMAGES = 'https://cdn.repzone.com/images/';
  const CDN_IMAGES_RAW = 'https://cdn.repzone.com/image-raw/';
  const CDN_FILES = 'https://pikachuprodstore.blob.core.windows.net/files/';
  const NS_OOB = 'jabber:x:oob';
  const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic'];
  const VIDEO_EXT = ['mp4', 'mov', '3gp'];
  const AUDIO_EXT = ['m4a', 'aac', 'mp3', 'ogg'];
  const AVATAR_COLORS = ['#5b6ee1', '#0f9d8a', '#d9822b', '#c0507a', '#7a58c1', '#2f855a', '#b7791f', '#3182ce'];
  const brokenImages = new Set();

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

  function cdnUrl(path, tenantId) {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    let p = path.replace(/^\/+/, '').replace(/^t\//, '');
    if (!p.includes('/')) p = `${tenantId}/MasterData/Representative/${p}`;
    return CDN_IMAGES + 'xs/' + p.split('/').map(encodeURIComponent).join('/');
  }

  function avatar(name, path, tenantId, { dot, small, title } = {}) {
    const words = String(name || '?').trim().split(/\s+/);
    const initials = (words.length > 1 ? words[0][0] + words.at(-1)[0] : words[0].slice(0, 1)).toLocaleUpperCase('tr');
    const hash = [...String(name)].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 0);
    const box = el('span', { class: 'avatar' + (small ? ' sm' : ''), style: `background:${AVATAR_COLORS[hash % AVATAR_COLORS.length]}`, title }, initials);
    const url = cdnUrl(path, tenantId);
    if (url && !brokenImages.has(url)) {
      const img = el('img', { src: url, alt: '', referrerpolicy: 'no-referrer' });
      let raw = String(path).includes('/OperationalData/Chat/') ? CDN_IMAGES_RAW + String(path).replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/') : null;
      img.addEventListener('error', () => {
        if (raw) { img.src = raw; raw = null; return; }
        brokenImages.add(url);
        img.remove();
      });
      box.append(img);
    }
    if (dot) box.append(el('span', { class: 'dot ' + dot }));
    return box;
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

  async function api(acc, method, path, body, quiet = false) {
    const headers = { 'Content-Type': 'application/json' };
    if (acc) headers.Authorization = 'Bearer ' + acc.token;
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { }
    if (acc && !(quiet && res.ok)) log(acc, res.ok ? 'api' : 'err', `${method} ${path} -> ${res.status}${json && json.error ? ' ' + json.error : ''}`);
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
      sessionStorage.setItem(STORE, JSON.stringify(state.accounts.map(a => ({ id: a.id, email: a.email, token: a.token, label: a.label, myShow: a.myShow, myStatus: a.myStatus }))));
    } catch { }
  }

  function newAccount(token, email) {
    const c = decodeJwt(token);
    const userId = c.UserId, tenantId = c.TenantId;
    const label = c.FullName || email || `Kullanici ${userId}`;
    return {
      id: `${tenantId}:${userId}`, userId: Number(userId), tenantId, email: email || '', label, token,
      session: null, xmpp: null, status: 'offline', myBare: '', myLocal: '',
      myShow: 'available', myStatus: '', presence: {}, photo: c.PhotoPath || '',
      contacts: [], groups: [], groupDetail: {}, convs: {}, names: {}, photos: {}, cleared: {},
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
    clearInterval(acc.groupTimer);
    if (acc.xmpp) { try { await acc.xmpp.stop(); } catch { } }
    state.accounts = state.accounts.filter(a => a.id !== id);
    if (state.activeId === id) state.activeId = state.accounts[0]?.id ?? null;
    saveAccounts();
    if (!redraw) return;
    render();
    if (active()) refreshGroups(active());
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
    try {
      const cleared = await api(acc, 'GET', '/chat/conversations/cleared');
      for (const x of cleared) acc.cleared[x.jid] = Date.parse(x.clearedAt);
    } catch (e) { log(acc, 'err', 'silinen sohbetler alınamadı: ' + e.message); }
    acc.myBare = acc.session.jid;
    acc.myLocal = acc.session.jid.split('@')[0];
    acc.names[acc.myLocal] = acc.label;
    if (acc.xmpp) { const old = acc.xmpp; acc.xmpp = null; try { await old.stop(); } catch { } }

    const c = client({ service: acc.session.webSocketUrl, domain: acc.session.domain, username: acc.myLocal, password: acc.session.token });
    acc.xmpp = c;
    acc.presence = {};
    c.on('input', x => log(acc, 'in', x));
    c.on('output', x => log(acc, 'out', x));
    c.on('error', e => log(acc, 'err', 'xmpp: ' + (e && e.message ? e.message : e)));
    c.on('offline', () => { if (acc.xmpp === c) { acc.status = 'offline'; acc.presence = {}; renderAccounts(); refreshPresenceViews(acc); } });
    c.on('online', async () => {
      acc.status = 'online';
      await sendPresence(acc);
      renderAccounts();
      await Promise.allSettled([loadContacts(acc), loadGroups(acc)]);
      if (acc.id === state.activeId) render();
      await sleep(1000);
      await loadRecent(acc);
    });
    c.on('stanza', st => onStanza(acc, st));
    clearInterval(acc.refreshTimer);
    acc.refreshTimer = setInterval(() => connect(acc), 45 * 60 * 1000);
    clearInterval(acc.groupTimer);
    acc.groupTimer = setInterval(() => { if (acc.id === state.activeId && !document.hidden) refreshGroups(acc); }, GROUP_POLL);
    try { await c.start(); } catch (e) { log(acc, 'err', 'xmpp start: ' + (e.message || e)); }
  }

  async function loadContacts(acc, refresh = false) {
    acc.contacts = await api(acc, 'GET', '/chat/contacts' + (refresh ? '?refresh=true' : ''));
    for (const c of acc.contacts) {
      acc.names[c.jid.split('@')[0]] = c.displayName;
      acc.photos[c.jid.split('@')[0]] = c.photoPath;
    }
    if (acc.id === state.activeId) { renderChatList(acc); renderGroupsList(acc); }
  }

  async function loadGroups(acc, quiet = false) {
    const list = await api(acc, 'GET', '/chat/groups', undefined, quiet);
    const known = new Map(acc.groups.map(g => [g.id, g]));
    for (const g of list) {
      const unchanged = known.get(g.id)?.memberCount === g.memberCount && acc.groupDetail[g.id];
      if (quiet && unchanged && acc.activeGroup !== 'group:' + g.roomJid) continue;
      try {
        const d = await api(acc, 'GET', `/chat/groups/${g.id}`, undefined, quiet);
        acc.groupDetail[g.id] = d;
        for (const m of d.members) acc.names[m.jid.split('@')[0]] = m.displayName;
      } catch { }
    }
    const rooms = new Set(list.map(g => g.roomJid));
    const gone = acc.groups.filter(g => !rooms.has(g.roomJid));
    acc.groups = list;
    gone.forEach(g => dropGroup(acc, g));
    refreshGroupViews(acc);
    renderAccounts();
  }

  function refreshGroups(acc) {
    if (acc.status === 'online') loadGroups(acc, true).catch(() => { });
  }

  const isFormerGroup = (acc, conv) => conv.type === 'group' && !acc.groups.some(g => g.roomJid === conv.jid);
  const formerGroups = (acc) => Object.values(acc.convs).filter(c => c.type === 'group' && c.msgs.length && isFormerGroup(acc, c));

  function dropGroup(acc, g) {
    const key = 'group:' + g.roomJid;
    const conv = acc.convs[key];
    if (conv) Object.assign(conv, { title: g.name, unread: 0, loaded: false, replyTo: null, reactingTo: null });
    delete acc.groupDetail[g.id];
    if (conv) { conv.typers.forEach(clearTimeout); conv.typers.clear(); }
    if (acc.activeGroup !== key) return;
    acc.activeGroup = null;
    toast(`${acc.label}: "${g.name}" grubunda artık değilsiniz`, true);
    if (acc.id === state.activeId && state.tab === 'groups') renderGroupsTab(acc);
  }

  function refreshGroupViews(acc) {
    if (acc.id !== state.activeId) return;
    renderGroupsList(acc);
    const bar = $('#memberBar');
    const conv = viewingConv(acc);
    if (!bar || conv?.type !== 'group') return;
    const next = groupExtra(acc, conv);
    if (next && next.dataset.sig !== bar.dataset.sig) {
      bar.replaceWith(next);
      $('#paneGroups .pane .head .avatar')?.replaceWith(avatar(titleOf(conv), groupPhoto(acc, conv.jid), acc.tenantId));
      updateMessages(acc);
    }
  }

  function getConv(acc, key, init) {
    if (!acc.convs[key]) acc.convs[key] = { key, msgs: [], seen: new Set(), unread: 0, loaded: false, draft: '', deliveredIds: new Set(), readIds: new Set(), retractedIn: new Set(), retractedOut: new Set(), readSent: null, reactions: new Map(), groupMarks: new Map(), replyTo: null, reactingTo: null, openAlbums: new Set(), pollEvents: new Map(), typers: new Map(), closingPoll: null, ...init };
    return acc.convs[key];
  }

  const chatConv = (acc, peer) => getConv(acc, 'chat:' + peer, { type: 'chat', jid: peer, title: acc.names[peer.split('@')[0]] || peer });

  function outStates(conv) {
    let readUpTo = -1;
    conv.msgs.forEach((m, i) => { if (m.out && conv.readIds.has(m.id)) readUpTo = i; });
    return (m, i) => i <= readUpTo ? 'read' : conv.deliveredIds.has(m.id) ? 'delivered' : 'sent';
  }

  const isRetracted = (conv, m) => !!m.id && (m.out ? conv.retractedOut : conv.retractedIn).has(m.id);
  const previewText = (conv, m) => isRetracted(conv, m) ? RETRACTED_TEXT : m.poll && conv.type === 'group' ? '📊 ' + m.poll.question : m.body;
  const groupOf = (acc, roomJid) => acc.groups.find(g => g.roomJid === roomJid);
  const groupPhoto = (acc, roomJid) => groupOf(acc, roomJid)?.photoPath || null;

  function refreshConv(acc, conv) {
    if (acc.id !== state.activeId) return;
    if (viewingConv(acc) === conv) updateMessages(acc);
    renderChatList(acc);
  }

  function applyRetract(acc, msg, ts) {
    const retract = msg.getChild('retract', NS_RETRACT);
    if (!retract || msg.attrs.type !== 'chat') return false;
    const from = (msg.attrs.from || '').split('/')[0];
    const mine = from === acc.myBare;
    const conv = chatConv(acc, mine ? (msg.attrs.to || '').split('/')[0] : from);
    const id = retract.attrs.id;
    (mine ? conv.retractedOut : conv.retractedIn).add(id);
    if (id && !conv.msgs.some(m => m.id === id)) pushMsg(acc, conv, { who: '', out: mine, body: '', id, ts, keys: ['m:' + id], hist: true });
    refreshConv(acc, conv);
    return true;
  }

  async function retractMessage(acc, conv, m) {
    if (acc.status !== 'online') { toast('Bağlı değil', true); return; }
    if (outStates(conv)(m, conv.msgs.indexOf(m)) === 'read') { toast('Mesaj okunmuş, geri alınamaz', true); updateMessages(acc); return; }
    try {
      await acc.xmpp.send(xml('message', { type: 'chat', to: conv.jid, id: uid() }, xml('retract', { xmlns: NS_RETRACT, id: m.id }), xml('store', { xmlns: NS_HINTS })));
    } catch (e) { toast(`Geri alınamadı: ${e.message || e}`, true); return; }
    conv.retractedOut.add(m.id);
    refreshConv(acc, conv);
  }

  async function sendMark(acc, peer, name, xmlns, id, type = 'chat') {
    try {
      await acc.xmpp.send(xml('message', { type, to: peer, id: uid() }, xml(name, { xmlns, id }), xml('store', { xmlns: NS_HINTS })));
    } catch (e) { log(acc, 'err', `${name}: ${e.message || e}`); }
  }

  function markRead(acc, conv) {
    if (!conv || acc.status !== 'online' || document.hidden || isFormerGroup(acc, conv)) return;
    if (acc.id !== state.activeId || viewingConv(acc) !== conv) return;
    const last = [...conv.msgs].reverse().find(m => !m.out && m.markable && m.id && !isRetracted(conv, m));
    if (!last || conv.readSent === last.id) return;
    conv.readSent = last.id;
    sendMark(acc, conv.jid, 'displayed', NS_MARKERS, last.id, conv.type === 'group' ? 'groupchat' : 'chat');
  }

  function refreshOpen(acc, conv) {
    if (acc.id === state.activeId && viewingConv(acc) === conv) updateMessages(acc);
  }

  function applySignal(acc, msg, ts) {
    if (msg.attrs.type === 'error') return false;
    if (applyReaction(acc, msg, ts)) return true;
    if (applyPoll(acc, msg, ts)) return true;
    return msg.attrs.type === 'groupchat' ? applyGroupMarks(acc, msg) : applyMarks(acc, msg);
  }

  function applyReaction(acc, msg, ts) {
    const node = msg.getChild('reactions', NS_REACTIONS);
    if (!node) return false;
    const [from, nick] = (msg.attrs.from || '').split('/');
    const group = msg.attrs.type === 'groupchat';
    if (group && !nick) return true;
    const conv = group ? groupConv(acc, from) : chatConv(acc, from === acc.myBare ? (msg.attrs.to || '').split('/')[0] : from);
    setReaction(acc, conv, node.attrs.id, group ? nick : from.split('@')[0], node.getChildren('reaction').map(r => r.text().trim()).filter(Boolean), ts);
    return true;
  }

  function setReaction(acc, conv, target, sender, emojis, ts) {
    if (!target) return;
    const bySender = conv.reactions.get(target) || new Map();
    conv.reactions.set(target, bySender);
    if (bySender.get(sender)?.ts > ts) return;
    bySender.set(sender, { emojis, ts });
    refreshOpen(acc, conv);
  }

  function mergedReactions(conv, msgs) {
    const merged = new Map();
    for (const m of msgs) {
      for (const [sender, { emojis }] of conv.reactions.get(m.id) || [])
        if (emojis.length && !merged.has(sender)) merged.set(sender, emojis);
    }
    return merged;
  }

  const albumMessages = (conv, m) => messageRuns(conv).find(run => run.items.some(x => x.m === m)).items.map(x => x.m);

  async function react(acc, conv, m, emoji) {
    if (acc.status !== 'online') { toast('Bağlı değil', true); return; }
    const msgs = albumMessages(conv, m).filter(x => x.id);
    const next = mergedReactions(conv, msgs).get(acc.myLocal)?.includes(emoji) ? [] : [emoji];
    const writes = msgs
      .map((x, n) => ({ id: x.id, emojis: n === 0 ? next : [], had: !!conv.reactions.get(x.id)?.get(acc.myLocal)?.emojis.length }))
      .filter(w => w.emojis.length || w.had);
    conv.reactingTo = null;
    for (const { id, emojis } of writes) {
      try {
        await acc.xmpp.send(xml('message', { type: conv.type === 'group' ? 'groupchat' : 'chat', to: conv.jid, id: uid() },
          xml('reactions', { xmlns: NS_REACTIONS, id }, ...emojis.map(e => xml('reaction', {}, e))), xml('store', { xmlns: NS_HINTS })));
      } catch (e) { toast(`Tepki gönderilemedi: ${e.message || e}`, true); break; }
      setReaction(acc, conv, id, acc.myLocal, emojis, Date.now());
    }
    updateMessages(acc);
  }

  function applyGroupMarks(acc, msg) {
    const received = msg.getChild('received', NS_RECEIPTS);
    const displayed = msg.getChild('displayed', NS_MARKERS);
    if (!received && !displayed) return false;
    const [room, nick] = (msg.attrs.from || '').split('/');
    if (!nick) return true;
    const conv = groupConv(acc, room);
    if (nick === acc.myLocal) { if (displayed) conv.readSent = displayed.attrs.id; return true; }
    const marks = conv.groupMarks.get(nick) || { delivered: new Set(), read: new Set() };
    conv.groupMarks.set(nick, marks);
    if (received) marks.delivered.add(received.attrs.id);
    if (displayed) marks.read.add(displayed.attrs.id);
    refreshOpen(acc, conv);
    return true;
  }

  function groupStates(acc, conv) {
    const index = new Map(conv.msgs.map((m, i) => [m.id, i]));
    const upTo = (ids) => [...ids].reduce((max, id) => Math.max(max, index.get(id) ?? -1), -1);
    const members = [...conv.groupMarks].map(([nick, marks]) => {
      const read = upTo(marks.read);
      return { name: senderName(acc, nick), read, delivered: Math.max(read, upTo(marks.delivered)) };
    });
    const total = (acc.groups.find(g => g.roomJid === conv.jid)?.memberCount ?? members.length + 1) - 1;
    return (i) => {
      const read = members.filter(x => x.read >= i).map(x => x.name);
      const delivered = members.filter(x => x.delivered >= i).map(x => x.name);
      const title = `Okuyan: ${read.join(', ') || 'yok'}\nTeslim: ${delivered.join(', ') || 'yok'}`;
      if (read.length) return { cls: 'read', text: `✓✓ okundu ${read.length}/${total}`, title };
      if (delivered.length) return { cls: 'delivered', text: `✓✓ teslim ${delivered.length}/${total}`, title };
      return { cls: 'sent', text: STATES.sent, title };
    };
  }

  function applyMarks(acc, msg) {
    const received = msg.getChild('received', NS_RECEIPTS);
    const displayed = msg.getChild('displayed', NS_MARKERS);
    if (!received && !displayed) return false;
    const from = (msg.attrs.from || '').split('/')[0];
    const to = (msg.attrs.to || '').split('/')[0];
    if (from === acc.myBare) {
      if (displayed) chatConv(acc, to).readSent = displayed.attrs.id;
      return true;
    }
    const conv = chatConv(acc, from);
    if (received) conv.deliveredIds.add(received.attrs.id);
    if (displayed) { conv.deliveredIds.add(displayed.attrs.id); conv.readIds.add(displayed.attrs.id); }
    if (acc.id === state.activeId) { if (viewingConv(acc) === conv) updateMessages(acc); renderChatList(acc); }
    return true;
  }

  const extrasOf = (msg) => ({ markable: !!msg.getChild('markable', NS_MARKERS), replyTo: msg.getChild('reply', NS_REPLY)?.attrs.id || null, forwarded: !!msg.getChild('forward-mark', NS_FORWARD), media: mediaOf(msg), poll: pollOf(msg) });

  function pollOf(msg) {
    const node = msg.getChild('poll', NS_FORWARD);
    if (!node) return null;
    const question = (node.getChildText('question') || '').trim().slice(0, POLL_QUESTION_MAX);
    const ids = new Set();
    const options = node.getChildren('option')
      .map(o => ({ id: o.attrs.id, text: o.text().trim().slice(0, POLL_OPTION_MAX) }))
      .filter(o => o.id && o.text && !ids.has(o.id) && ids.add(o.id))
      .slice(0, POLL_MAX_OPTIONS);
    return question && options.length >= 2 ? { question, options, multiple: node.attrs.multiple === 'true' } : null;
  }

  function applyPoll(acc, msg, ts) {
    const vote = msg.getChild('poll-vote', NS_FORWARD);
    const node = vote || msg.getChild('poll-close', NS_FORWARD);
    if (!node) return false;
    const [room, nick] = (msg.attrs.from || '').split('/');
    if (msg.attrs.type !== 'groupchat' || !nick || !node.attrs.poll) return true;
    setPollEvent(acc, groupConv(acc, room), node.attrs.poll, nick, msg.attrs.id || String(ts), ts, vote ? vote.getChildren('choice').map(c => c.attrs.id) : null);
    return true;
  }

  function setPollEvent(acc, conv, poll, sender, id, ts, choices) {
    const events = conv.pollEvents.get(poll) || new Map();
    conv.pollEvents.set(poll, events);
    events.set(sender + ':' + id, { sender, ts, choices });
    refreshOpen(acc, conv);
  }

  function pollState(conv, m) {
    const events = [...(conv.pollEvents.get(m.id)?.values() || [])];
    const closedAt = events.filter(e => !e.choices && e.sender === m.who).reduce((min, e) => Math.min(min, e.ts), Infinity);
    const latest = new Map();
    for (const e of events) if (e.choices && e.ts <= closedAt && !(latest.get(e.sender)?.ts > e.ts)) latest.set(e.sender, e);
    const known = new Set(m.poll.options.map(o => o.id));
    const votes = new Map();
    for (const [sender, e] of latest) {
      const picks = [...new Set(e.choices.filter(id => known.has(id)))].slice(0, m.poll.multiple ? POLL_MAX_OPTIONS : 1);
      if (picks.length) votes.set(sender, picks);
    }
    return { closed: closedAt !== Infinity, votes };
  }

  async function sendPollSignal(acc, conv, name, poll, choices) {
    if (acc.status !== 'online') { toast('Bağlı değil', true); return; }
    const id = uid();
    try {
      await acc.xmpp.send(xml('message', { type: 'groupchat', to: conv.jid, id },
        xml(name, { xmlns: NS_FORWARD, poll }, ...(choices || []).map(c => xml('choice', { id: c }))), xml('store', { xmlns: NS_HINTS })));
    } catch (e) { toast(`Gönderilemedi: ${e.message || e}`, true); return; }
    setPollEvent(acc, conv, poll, acc.myLocal, id, Date.now(), choices);
  }

  function pollNode(acc, conv, m) {
    const { closed, votes } = pollState(conv, m);
    const mine = votes.get(acc.myLocal) || [];
    const usable = !closed && canAct(acc, conv, m);
    const vote = (id) => sendPollSignal(acc, conv, 'poll-vote', m.id, mine.includes(id) ? mine.filter(x => x !== id) : m.poll.multiple ? [...mine, id] : [id]);
    const close = () => {
      if (conv.closingPoll !== m.id) { conv.closingPoll = m.id; updateMessages(acc); return; }
      conv.closingPoll = null;
      sendPollSignal(acc, conv, 'poll-close', m.id, null);
    };
    return el('div', { class: 'poll' },
      el('div', { class: 'q' }, '📊 ' + m.poll.question),
      el('div', { class: 'hint' }, m.poll.multiple ? 'Birden fazla seçilebilir' : 'Tek seçim'),
      m.poll.options.map(o => {
        const names = [...votes].filter(([, picks]) => picks.includes(o.id)).map(([sender]) => sender === acc.myLocal ? 'Siz' : senderName(acc, sender));
        const percent = votes.size ? Math.round(names.length * 100 / votes.size) : 0;
        return el('button', { type: 'button', class: 'opt' + (mine.includes(o.id) ? ' mine' : ''), disabled: !usable, onclick: () => vote(o.id) },
          el('span', { class: 'fill', style: `width:${percent}%` }),
          el('span', { class: 'label' }, (mine.includes(o.id) ? '✓ ' : '') + o.text),
          el('span', { class: 'num' }, `${names.length} · %${percent}`),
          names.length ? el('span', { class: 'names' }, names.join(', ')) : null);
      }),
      el('div', { class: 'hint' }, `${votes.size} kişi oy verdi${closed ? ' · Anket kapatıldı' : ''}`,
        usable && m.out && groupOf(acc, conv.jid)?.isOwner ? el('button', { class: 'act', onclick: close }, conv.closingPoll === m.id ? 'Emin misiniz?' : 'Anketi kapat') : null));
  }

  let closeModal = () => { };

  function openModal(title, ...body) {
    closeModal();
    const view = el('div', { id: 'modal', onclick: (e) => { if (e.target === view) closeModal(); } },
      el('div', { class: 'box' },
        el('div', { class: 'box-head' }, el('h2', {}, title), el('button', { type: 'button', class: 'x', title: 'Kapat', onclick: () => closeModal() }, '×')),
        body));
    const keys = (e) => { if (e.key === 'Escape') closeModal(); };
    closeModal = () => { view.remove(); document.removeEventListener('keydown', keys); closeModal = () => { }; };
    document.addEventListener('keydown', keys);
    document.body.append(view);
  }

  function openPollForm(acc, conv) {
    const question = el('input', { id: 'pollQuestion', placeholder: 'Soru', maxlength: POLL_QUESTION_MAX });
    const options = el('div', { id: 'pollOptions' });
    const more = el('button', { type: 'button', class: 'secondary', onclick: () => addOption() }, 'Seçenek ekle');
    const addOption = () => {
      if (options.children.length >= POLL_MAX_OPTIONS) return;
      options.append(el('input', { class: 'pollOption', placeholder: `Seçenek ${options.children.length + 1}`, maxlength: POLL_OPTION_MAX }));
      more.hidden = options.children.length >= POLL_MAX_OPTIONS;
    };
    addOption();
    addOption();
    const multiple = el('input', { id: 'pollMultiple', type: 'checkbox', style: 'width:auto;margin:0 8px 0 0' });
    const submit = el('button', {
      type: 'button', onclick: async () => {
        const q = question.value.trim();
        const texts = [...options.children].map(i => i.value.trim()).filter(Boolean);
        if (!q || texts.length < 2) { toast('Soru ve en az iki seçenek gerekli', true); return; }
        if (acc.status !== 'online') { toast('Bağlı değil', true); return; }
        const target = conv.replyTo && conv.msgs.find(m => m.id === conv.replyTo);
        const reply = target ? [xml('reply', { xmlns: NS_REPLY, id: target.id, to: replyAuthor(acc, conv, target) })] : [];
        conv.replyTo = null;
        renderReplyBar(acc, conv);
        stopComposing(acc, conv, false);
        try {
          await acc.xmpp.send(xml('message', { type: 'groupchat', to: conv.jid, id: uid() },
            xml('body', {}, [`📊 ${q}`, ...texts.map(t => `- ${t}`)].join('\n')),
            xml('poll', { xmlns: NS_FORWARD, multiple: String(multiple.checked) }, xml('question', {}, q), ...texts.map((t, i) => xml('option', { id: String(i + 1) }, t))),
            xml('markable', { xmlns: NS_MARKERS }), ...reply));
          closeModal();
        } catch (e) { toast(`Anket gönderilemedi: ${e.message || e}`, true); }
      }
    }, 'Anketi gönder');
    openModal('Yeni anket', question, options, more, el('label', { style: 'display:block;padding:8px 0' }, multiple, 'Birden fazla seçilebilir'), submit);
    question.focus();
  }

  const isPhotoPath = (acc, path) => path.startsWith(`${acc.tenantId}/OperationalData/Chat/`) && IMAGE_EXT.includes(extensionOf(path));

  function knownImages(acc) {
    const seen = new Map();
    for (const conv of Object.values(acc.convs)) {
      for (const m of conv.msgs) {
        if (m.media?.kind !== 'image' || isGone(conv, m)) continue;
        const path = m.media.path.replace(/^\/+/, '');
        if (isPhotoPath(acc, path) && !(seen.get(path) > m.ts)) seen.set(path, m.ts);
      }
    }
    return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([path]) => path);
  }

  function openPhotoPicker(acc, pick) {
    const choose = (path) => { closeModal(); pick(path); };
    const images = knownImages(acc);
    const input = el('input', { id: 'photoPath', placeholder: `${acc.tenantId}/OperationalData/Chat/….jpg` });
    openModal('Grup fotoğrafı',
      el('div', { class: 'muted' }, 'Konsol dosya yükleyemez. Yazışmalardaki bir resmi seçin ya da yüklenmiş bir dosyanın CDN yolunu yazın.'),
      images.length ? el('div', { class: 'photo-grid' }, images.map(path => el('button', { type: 'button', title: path, onclick: () => choose(path) }, thumbNode(acc, { kind: 'image', path }))))
        : el('div', { class: 'muted' }, 'Yüklü yazışmalarda resim yok.'),
      input,
      el('button', { type: 'button', onclick: () => { const path = input.value.trim().replace(/^\/+/, ''); if (path) choose(path); } }, 'Yolu kullan'));
  }

  async function setGroupPhoto(acc, groupId, path) {
    try {
      if (path) await api(acc, 'PUT', `/chat/groups/${groupId}/photo`, { path });
      else await api(acc, 'DELETE', `/chat/groups/${groupId}/photo`);
      return true;
    } catch (e) {
      toast(`Grup fotoğrafı ${path ? 'ayarlanamadı' : 'kaldırılamadı'}: ${e.message}`, true);
      return false;
    }
  }

  async function changeGroupPhoto(acc, g, path) {
    if (!await setGroupPhoto(acc, g.id, path)) return;
    await sendGroupAdded(acc, g.id, null);
    try { await loadGroups(acc); } catch (e) { toast(e.message, true); }
    render();
  }

  const extensionOf = (path) => (path.split('.').pop() || '').toLowerCase();

  function mediaOf(msg) {
    const media = msg.getChild('media', NS_FORWARD);
    if (media?.attrs.path) {
      const { kind, path, name, mime, size, duration, thumb, album, fallback } = media.attrs;
      return { kind, path, name, mime, size: Number(size) || 0, duration: Number(duration) || 0, thumb, album, fallback: fallback === 'true' };
    }
    const url = msg.getChild('x', NS_OOB)?.getChildText('url')?.trim();
    if (!url) return null;
    const ext = extensionOf(url);
    const kind = IMAGE_EXT.includes(ext) ? 'image' : VIDEO_EXT.includes(ext) ? 'video' : AUDIO_EXT.includes(ext) ? 'audio' : 'document';
    return { kind, path: url, name: url.split('/').pop(), size: 0, duration: 0, fallback: msg.getChildText('body')?.trim() === url };
  }

  function mediaUrl(acc, path, base) {
    const clean = String(path || '').replace(/^\/+/, '');
    if (!clean.startsWith(`${acc.tenantId}/`) || clean.includes('..') || !/^[A-Za-z0-9_\-./]+$/.test(clean)) return null;
    return base + clean.split('/').map(encodeURIComponent).join('/');
  }

  const fileSize = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : bytes ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '';
  const clock = (seconds) => seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';

  function attachmentNode(acc, media) {
    const image = media.kind === 'image';
    const full = mediaUrl(acc, media.path, image ? CDN_IMAGES + 'xl/' : CDN_FILES);
    if (!full) return el('div', { class: 'att broken' }, 'Geçersiz ek yolu');
    const details = [media.name, fileSize(media.size), clock(media.duration)].filter(Boolean).join(' · ');
    const link = (...kids) => el('a', { href: full, target: '_blank', rel: 'noopener noreferrer' }, ...kids);
    const missing = (node) => node.addEventListener('error', () => node.replaceWith(el('span', { class: 'att broken' }, `Dosya açılamadı: ${media.name || media.path}`)));
    if (image) {
      const raw = mediaUrl(acc, media.path, CDN_IMAGES_RAW);
      const img = el('img', { class: 'att-img', src: mediaUrl(acc, media.path, CDN_IMAGES + 'xs/'), alt: media.name || 'resim', referrerpolicy: 'no-referrer' });
      const anchor = link(img);
      img.addEventListener('error', () => { anchor.href = raw; missing(img); img.src = raw; }, { once: true });
      return el('div', { class: 'att' }, anchor);
    }
    if (media.kind === 'video') {
      const poster = media.thumb && mediaUrl(acc, media.thumb, CDN_IMAGES + 'xs/');
      const video = el('video', { class: 'att-video', controls: true, preload: 'none', poster: poster || null, src: full });
      if (poster) {
        const probe = new Image();
        probe.referrerPolicy = 'no-referrer';
        probe.onerror = () => { video.poster = mediaUrl(acc, media.thumb, CDN_IMAGES_RAW); };
        probe.src = poster;
      }
      return el('div', { class: 'att' }, video, el('div', { class: 'att-info' }, link(details || 'video')));
    }
    if (media.kind === 'audio')
      return el('div', { class: 'att' }, el('audio', { controls: true, preload: 'none', src: full }), el('div', { class: 'att-info' }, link(details || 'ses')));
    return el('div', { class: 'att att-doc' }, link('📄 ' + (details || 'belge')));
  }

  function chatMessage(acc, msg, extra) {
    const bare = (msg.attrs.from || '').split('/')[0];
    const out = bare === acc.myBare;
    return {
      peer: out ? (msg.attrs.to || '').split('/')[0] : bare,
      m: { who: '', out, body: msg.getChildText('body'), id: msg.attrs.id, ...extrasOf(msg), ...extra },
    };
  }

  const mucsubMessage = (st) => st.getChild('event', NS_EVENT)?.getChild('items')?.getChild('item')?.getChild('message');

  const groupConv = (acc, roomJid) => getConv(acc, 'group:' + roomJid, { type: 'group', jid: roomJid, title: groupTitle(acc, roomJid) });

  function groupMessage(acc, msg, extra) {
    const res = (msg.attrs.from || '').split('/')[1] || '';
    return { who: res, out: res === acc.myLocal, body: msg.getChildText('body'), id: msg.attrs.id, ...extrasOf(msg), ...extra };
  }

  function addArchived(acc, it, conv) {
    const ts = it.stamp ? Date.parse(it.stamp) : Date.now();
    const inner = mucsubMessage(it.msg);
    const msg = inner || it.msg;
    if ((!inner && applyRetract(acc, msg, ts)) || applySignal(acc, msg, ts)) return;
    if (!msg.getChildText('body')) return;
    const keys = ['a:' + it.id];
    if (msg.attrs.id) keys.push('m:' + msg.attrs.id);
    if (msg.attrs.type === 'groupchat') {
      pushMsg(acc, conv || groupConv(acc, (msg.attrs.from || '').split('/')[0]), groupMessage(acc, msg, { ts, keys, hist: true }));
      return;
    }
    if (inner || msg.attrs.type !== 'chat') return;
    const chat = chatMessage(acc, msg, { ts, keys, hist: true });
    pushMsg(acc, conv || chatConv(acc, chat.peer), chat.m);
  }

  async function loadRecent(acc) {
    if (!acc.xmpp || acc.status !== 'online') return;
    try {
      for (const it of await mamQuery(acc, { max: 200 })) addArchived(acc, it);
      if (acc.id === state.activeId) { renderChatList(acc); updateMessages(acc); markRead(acc, viewingConv(acc)); }
    } catch (e) { log(acc, 'err', 'MAM (son yazışmalar): ' + (e.message || e)); }
  }

  async function sendPresence(acc) {
    const kids = [];
    if (acc.myShow !== 'available') kids.push(xml('show', {}, acc.myShow));
    if (acc.myStatus) kids.push(xml('status', {}, acc.myStatus));
    await acc.xmpp.send(xml('presence', {}, ...kids));
  }

  function presenceOf(acc, jid) {
    const all = Object.values(acc.presence[jid] || {});
    if (!all.length) return { show: 'offline', status: '' };
    const rank = ['dnd', 'chat', 'available', 'away', 'xa'];
    return all.sort((a, b) => rank.indexOf(a.show) - rank.indexOf(b.show))[0];
  }

  function presenceText(acc, jid) {
    const p = presenceOf(acc, jid);
    return (SHOWS[p.show] || p.show) + (p.status ? ' · ' + p.status : '');
  }

  const peerLabel = (acc, conv) => conv.typing ? 'yazıyor…' : presenceText(acc, conv.jid);

  function refreshPresenceViews(acc) {
    if (acc.id !== state.activeId) return;
    renderChatList(acc);
    const conv = viewingConv(acc);
    const label = $('#peerState');
    if (label && conv && conv.type === 'chat') {
      label.textContent = peerLabel(acc, conv);
      label.classList.toggle('typing', !!conv.typing);
    }
  }

  function setTyping(acc, conv, on) {
    clearTimeout(conv.typingTimer);
    if (on) conv.typingTimer = setTimeout(() => setTyping(acc, conv, false), TYPING_EXPIRES);
    if (!!conv.typing === on) return;
    conv.typing = on;
    refreshPresenceViews(acc);
  }

  function applyChatState(acc, msg) {
    if (msg.attrs.type !== 'chat') return false;
    const name = CHAT_STATES.find(n => msg.getChild(n, NS_STATES));
    if (!name) return false;
    const from = (msg.attrs.from || '').split('/')[0];
    if (from !== acc.myBare) setTyping(acc, chatConv(acc, from), name === 'composing');
    return !msg.getChildText('body');
  }

  async function sendState(acc, conv, name) {
    if (acc.status !== 'online' || isFormerGroup(acc, conv)) return;
    const attrs = conv.type === 'group' ? { type: 'groupchat', to: conv.jid } : { type: 'chat', to: conv.jid, id: uid() };
    try {
      await acc.xmpp.send(xml('message', attrs, xml(name, { xmlns: NS_STATES }), xml('no-store', { xmlns: NS_HINTS })));
    } catch (e) { log(acc, 'err', `${name}: ${e.message || e}`); }
  }

  function stopComposing(acc, conv, notify = true) {
    clearTimeout(conv.pauseTimer);
    if (!conv.composingSince) return;
    conv.composingSince = 0;
    if (notify) sendState(acc, conv, 'paused');
  }

  function userTyped(acc, conv, text) {
    if (!text.trim()) { stopComposing(acc, conv); return; }
    const group = conv.type === 'group';
    if (!conv.composingSince || Date.now() - conv.composingSince >= (group ? GROUP_REPEAT : REPEAT_COMPOSING)) {
      conv.composingSince = Date.now();
      sendState(acc, conv, 'composing');
    }
    clearTimeout(conv.pauseTimer);
    conv.pauseTimer = setTimeout(() => stopComposing(acc, conv), group ? GROUP_PAUSE : PAUSE_AFTER);
  }

  function applyGroupTyping(acc, msg, delayed) {
    if (msg.attrs.type !== 'groupchat' || msg.getChildText('body')) return false;
    const name = CHAT_STATES.find(n => msg.getChild(n, NS_STATES));
    if (!name) return false;
    const [room, nick] = (msg.attrs.from || '').split('/');
    if (nick && nick !== acc.myLocal && !delayed && groupOf(acc, room)) setGroupTyping(acc, groupConv(acc, room), nick, name === 'composing');
    return true;
  }

  function setGroupTyping(acc, conv, nick, on) {
    const had = conv.typers.has(nick);
    clearTimeout(conv.typers.get(nick));
    if (on) conv.typers.set(nick, setTimeout(() => setGroupTyping(acc, conv, nick, false), GROUP_EXPIRES));
    else conv.typers.delete(nick);
    if (had === on || acc.id !== state.activeId) return;
    renderGroupsList(acc);
    const label = $('#groupTyping');
    if (label && viewingConv(acc) === conv) label.textContent = typingText(acc, conv);
  }

  function typingText(acc, conv) {
    const names = [...conv.typers.keys()].map(nick => senderName(acc, nick));
    return !names.length ? '' : names.length > 3 ? `${names.length} kişi yazıyor…` : `${names.join(', ')} yazıyor…`;
  }

  function handlePresence(acc, st) {
    const [bare, res = ''] = (st.attrs.from || '').split('/');
    const type = st.attrs.type;
    if (type === 'error') { toast(`${acc.label}: presence hatası`, true); return; }
    if (bare === acc.myBare) return;
    if (type === 'subscribe') {
      if (acc.contacts.some(c => c.jid === bare)) acc.xmpp.send(xml('presence', { to: bare, type: 'subscribed' }));
      return;
    }
    if (type && type !== 'unavailable') return;
    const map = acc.presence[bare] || (acc.presence[bare] = {});
    if (type === 'unavailable') delete map[res];
    else map[res] = { show: st.getChildText('show') || 'available', status: st.getChildText('status') || '' };
    const conv = acc.convs['chat:' + bare];
    if (conv && !Object.keys(map).length) setTyping(acc, conv, false);
    refreshPresenceViews(acc);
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
    if ((m.hist || m.stamped) && m.ts <= (acc.cleared[conv.jid] || 0)) return false;
    if (m.keys.some(k => conv.seen.has(k))) return false;
    m.keys.forEach(k => conv.seen.add(k));
    conv.msgs.push(m);
    conv.msgs.sort((a, b) => a.ts - b.ts);
    const visible = acc.id === state.activeId && viewingConv(acc) === conv;
    if (visible) { updateMessages(acc); if (!m.out && !m.hist) markRead(acc, conv); }
    if ((!visible || document.hidden) && !m.out && !m.hist) conv.unread++;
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
    if (st.is('presence')) handlePresence(acc, st);
  }

  function handleMessage(acc, st) {
    if (st.getChild('event', NS_EVENT)) {
      const inner = mucsubMessage(st);
      if (!inner) return;
      const stamp = (inner.getChild('delay', NS_DELAY) || st.getChild('delay', NS_DELAY))?.attrs.stamp;
      if (applyGroupTyping(acc, inner, !!stamp)) return;
      if (!applySignal(acc, inner, stamp ? Date.parse(stamp) : Date.now())) addIncoming(acc, inner, st, true);
      return;
    }
    if (st.getChild('result', NS_MAM)) return;
    if (st.attrs.type === 'error') { sendFailed(acc, st); return; }
    if (applyGroupAdded(acc, st)) return;
    if (applyChatState(acc, st)) return;
    const delayed = st.getChild('delay', NS_DELAY);
    if (applyRetract(acc, st, delayed ? Date.parse(delayed.attrs.stamp) : Date.now())) return;
    if (applySignal(acc, st, delayed ? Date.parse(delayed.attrs.stamp) : Date.now())) return;
    if (!st.getChildText('body')) return;
    addIncoming(acc, st, st, false);
  }

  function sendFailed(acc, st) {
    const conv = acc.convs['group:' + (st.attrs.from || '').split('/')[0]];
    if (!conv) return;
    toast(`${acc.label}: "${conv.title}" grubuna mesaj gönderilemedi`, true);
    refreshGroups(acc);
  }

  function addIncoming(acc, msg, outer, envelope) {
    if (!msg.getChildText('body')) return;
    const bare = (msg.attrs.from || outer.attrs.from || '').split('/')[0];
    const delay = msg.getChild('delay', NS_DELAY) || outer.getChild('delay', NS_DELAY);
    const ts = delay ? Date.parse(delay.attrs.stamp) : Date.now();
    if (msg.attrs.type === 'groupchat') {
      ensureGroupKnown(acc, bare);
      const m = groupMessage(acc, msg, { ts, keys: keysOf(msg, outer), env: envelope, stamped: !!delay });
      if (m.who && !delay) setGroupTyping(acc, groupConv(acc, bare), m.who, false);
      if (pushMsg(acc, groupConv(acc, bare), m) && !m.out && m.markable && m.id) sendMark(acc, bare, 'received', NS_RECEIPTS, m.id, 'groupchat');
    } else {
      const { peer, m } = chatMessage(acc, msg, { ts, keys: keysOf(msg, outer), stamped: !!delay });
      if (!m.out && m.id && msg.getChild('request', NS_RECEIPTS)) sendMark(acc, peer, 'received', NS_RECEIPTS, m.id);
      pushMsg(acc, chatConv(acc, peer), m);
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

  const senderName = (acc, local) => acc.names[local] || (local ? `Eski üye (${local})` : 'oda');

  function groupTitle(acc, roomJid) {
    return acc.groups.find(g => g.roomJid === roomJid)?.name || roomJid;
  }

  async function mamQuery(acc, { to, withJid, start, max = 50 }) {
    const queryid = uid();
    const fields = [xml('field', { var: 'FORM_TYPE', type: 'hidden' }, xml('value', {}, NS_MAM))];
    if (withJid) fields.push(xml('field', { var: 'with' }, xml('value', {}, withJid)));
    if (start) fields.push(xml('field', { var: 'start' }, xml('value', {}, new Date(start).toISOString())));
    const iq = xml('iq', { type: 'set', ...(to ? { to } : {}) },
      xml('query', { xmlns: NS_MAM, queryid },
        xml('x', { xmlns: 'jabber:x:data', type: 'submit' }, ...fields),
        xml('set', { xmlns: 'http://jabber.org/protocol/rsm' }, xml('max', {}, String(max)), xml('before'))));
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
    if (conv.loaded || !acc.xmpp || acc.status !== 'online' || isFormerGroup(acc, conv)) return;
    conv.loaded = true;
    try {
      const items = await mamQuery(acc, conv.type === 'group' ? { to: conv.jid, start: acc.cleared[conv.jid], max: 200 } : { withJid: conv.jid, max: 200 });
      for (const it of items) addArchived(acc, it, conv);
      updateMessages(acc);
      markRead(acc, conv);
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
    const target = conv.replyTo && conv.msgs.find(m => m.id === conv.replyTo);
    const reply = target ? [xml('reply', { xmlns: NS_REPLY, id: target.id, to: replyAuthor(acc, conv, target) })] : [];
    conv.replyTo = null;
    renderReplyBar(acc, conv);
    if (conv.type === 'group') {
      stopComposing(acc, conv, false);
      await acc.xmpp.send(xml('message', { type: 'groupchat', to: conv.jid, id }, xml('body', {}, text), xml('markable', { xmlns: NS_MARKERS }), ...reply));
    } else {
      stopComposing(acc, conv, false);
      await acc.xmpp.send(xml('message', { type: 'chat', to: conv.jid, id }, xml('body', {}, text), ...reply,
        xml('request', { xmlns: NS_RECEIPTS }), xml('markable', { xmlns: NS_MARKERS }), xml('active', { xmlns: NS_STATES })));
      pushMsg(acc, conv, { who: '', out: true, body: text, id, ts: Date.now(), keys: ['m:' + id], replyTo: target?.id || null });
    }
  }

  function replyAuthor(acc, conv, target) {
    if (conv.type === 'group') return `${conv.jid}/${target.who || acc.myLocal}`;
    return target.out ? acc.myBare : conv.jid;
  }

  function quoteText(acc, conv, id) {
    const target = conv.msgs.find(m => m.id === id);
    if (!target) return 'Yanıtlanan mesaj';
    const author = target.out ? 'Siz' : conv.type === 'group' ? senderName(acc, target.who) : conv.title;
    const text = previewText(conv, target);
    return `${author}: ${text.length > 90 ? text.slice(0, 90) + '…' : text}`;
  }

  function renderReplyBar(acc, conv) {
    const bar = $('#replyBar');
    if (!bar) return;
    bar.hidden = !conv.replyTo;
    if (!conv.replyTo) { bar.replaceChildren(); return; }
    bar.replaceChildren(el('span', {}, 'Yanıtlanıyor · ' + quoteText(acc, conv, conv.replyTo)),
      el('button', { class: 'x', title: 'Vazgeç', onclick: () => { conv.replyTo = null; renderReplyBar(acc, conv); } }, '×'));
  }

  function reactionRow(acc, conv, msgs) {
    const totals = new Map();
    for (const [sender, emojis] of mergedReactions(conv, msgs)) {
      for (const emoji of emojis) {
        const t = totals.get(emoji) || { names: [], mine: false };
        t.names.push(sender === acc.myLocal ? 'Siz' : senderName(acc, sender));
        t.mine ||= sender === acc.myLocal;
        totals.set(emoji, t);
      }
    }
    if (!totals.size) return null;
    return el('div', { class: 'reacts' }, ...[...totals].map(([emoji, t]) =>
      el('button', { class: 'react' + (t.mine ? ' mine' : ''), title: t.names.join(', '), onclick: () => react(acc, conv, msgs[0], emoji) }, t.names.length > 1 ? `${emoji} ${t.names.length}` : emoji)));
  }

  function quoteNode(acc, conv, id) {
    const target = conv.msgs.find(m => m.id === id);
    const visual = target?.media && !isGone(conv, target) && (target.media.kind === 'image' || target.media.kind === 'video');
    return el('button', { type: 'button', class: 'quote', title: 'Mesaja git', onclick: () => jumpTo(acc, conv, id) },
      visual ? thumbNode(acc, target.media) : null,
      el('span', {}, quoteText(acc, conv, id)));
  }

  const albumId = (first) => first.id || String(first.ts);

  function jumpTo(acc, conv, id) {
    const run = messageRuns(conv).find(r => r.items.some(x => x.m.id === id));
    if (!run) { toast('Yanıtlanan mesaj yüklü değil'); return; }
    if (run.items.length > 4 && run.items.findIndex(x => x.m.id === id) >= 3) conv.openAlbums.add(albumId(run.items[0].m));
    conv.flash = id;
    updateMessages(acc);
    const find = () => [...($('#msgs')?.querySelectorAll('[data-id]') || [])].find(n => n.dataset.id === id);
    find()?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    clearTimeout(conv.flashTimer);
    conv.flashTimer = setTimeout(() => { conv.flash = null; find()?.classList.remove('flash'); }, 1800);
  }

  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('tr-TR');
  const fmtWhen = (ts) => new Date(ts).toDateString() === new Date().toDateString()
    ? new Date(ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    : new Date(ts).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' });

  function presenceBar(acc) {
    const show = el('select', {}, ...['available', 'away', 'dnd'].map(v => el('option', { value: v }, SHOWS[v])));
    show.value = acc.myShow;
    const text = el('input', { placeholder: 'Durum mesajı', maxlength: 140 });
    text.value = acc.myStatus;
    const apply = async () => {
      acc.myShow = show.value;
      acc.myStatus = text.value.trim();
      saveAccounts();
      if (acc.status !== 'online') return;
      await sendPresence(acc);
      toast('Durum güncellendi');
    };
    show.addEventListener('change', apply);
    text.addEventListener('keydown', e => { if (e.key === 'Enter') apply(); });
    return el('div', { id: 'presenceBar' }, show, text, el('button', { class: 'secondary', onclick: apply }, 'Uygula'));
  }

  function updateMessages(acc) {
    const box = $('#msgs');
    const conv = viewingConv(acc);
    if (!box || !conv) return;
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    const stateOf = outStates(conv);
    const groupState = conv.type === 'group' ? groupStates(acc, conv) : null;
    box.replaceChildren(...messageRuns(conv).map(run => run.items.length > 1
      ? albumNode(acc, conv, run.items, stateOf, groupState)
      : messageNode(acc, conv, run.items[0], stateOf, groupState)));
    if (stick) box.scrollTop = box.scrollHeight;
  }

  const isGone = (conv, m) => conv.type === 'chat' && isRetracted(conv, m);

  function albumKey(conv, m) {
    if (!m.media?.album || (m.media.kind !== 'image' && m.media.kind !== 'video') || isGone(conv, m)) return null;
    return [m.out ? '' : m.who, m.out, m.media.album, new Date(m.ts).toDateString()].join('|');
  }

  function messageRuns(conv) {
    const runs = [];
    conv.msgs.forEach((m, i) => {
      const key = albumKey(conv, m);
      if (key && runs.at(-1)?.key === key) runs.at(-1).items.push({ m, i });
      else runs.push({ key, items: [{ m, i }] });
    });
    return runs;
  }

  const bubbleClass = (m) => 'msg' + (m.out ? ' out' : '') + (m.hist ? ' hist' : '');

  const senderLine = (acc, conv, m) => conv.type === 'group' && !m.out
    ? el('div', { class: 'who' }, avatar(acc.names[m.who] || '?', acc.photos[m.who], acc.tenantId, { small: true }), senderName(acc, m.who)) : null;

  const reactionPicker = (acc, conv, m) => m.id && conv.reactingTo === m.id
    ? el('div', { class: 'picker' }, ...QUICK_REACTIONS.map(emoji => el('button', { onclick: () => react(acc, conv, m, emoji) }, emoji))) : null;

  const canAct = (acc, conv, m) => !!m.id && !isGone(conv, m) && !isFormerGroup(acc, conv);

  const reactButton = (acc, conv, m) => canAct(acc, conv, m)
    ? el('button', { class: 'act', onclick: () => { conv.reactingTo = conv.reactingTo === m.id ? null : m.id; updateMessages(acc); } }, 'Tepki') : null;

  function messageActions(acc, conv, m, st) {
    if (!canAct(acc, conv, m)) return [];
    return [
      el('button', { class: 'act', onclick: () => { conv.replyTo = m.id; renderReplyBar(acc, conv); $('#msgInput')?.focus(); } }, 'Yanıtla'),
      st && st !== 'read' ? el('button', { class: 'retract', onclick: () => retractMessage(acc, conv, m) }, 'Geri al') : null,
    ].filter(Boolean);
  }

  function timeLine(m, st, gs, actions) {
    return el('div', { class: 'time' }, fmtTime(m.ts) + (m.env ? ' · zarf' : ''), st ? el('span', { class: 'state ' + st }, STATES[st]) : null,
      gs ? el('span', { class: 'state ' + gs.cls, title: gs.title }, gs.text) : null, actions);
  }

  function messageNode(acc, conv, { m, i }, stateOf, groupState) {
    const gone = isGone(conv, m);
    const st = conv.type === 'chat' && m.out && !gone ? stateOf(m, i) : null;
    const gs = groupState && m.out ? groupState(i) : null;
    const usable = !gone && !!m.id;
    return el('div', { class: bubbleClass(m) + (gone ? ' retracted' : '') + (m.id && conv.flash === m.id ? ' flash' : ''), 'data-id': m.id },
      senderLine(acc, conv, m),
      m.forwarded && !gone ? el('div', { class: 'fwd' }, '↪ İletildi') : null,
      m.replyTo && !gone ? quoteNode(acc, conv, m.replyTo) : null,
      m.media && !gone ? attachmentNode(acc, m.media) : null,
      gone ? RETRACTED_TEXT : m.poll && conv.type === 'group' ? pollNode(acc, conv, m) : m.media?.fallback ? null : m.body,
      usable ? reactionRow(acc, conv, [m]) : null,
      usable ? reactionPicker(acc, conv, m) : null,
      timeLine(m, st, gs, [reactButton(acc, conv, m), ...messageActions(acc, conv, m, st)]));
  }

  function albumNode(acc, conv, items, stateOf, groupState) {
    const msgs = items.map(x => x.m);
    const first = msgs[0], last = msgs.at(-1);
    const key = albumId(first);
    const shown = conv.openAlbums.has(key) || msgs.length <= 4 ? msgs.length : 4;
    const states = conv.type === 'chat' && first.out ? items.map(x => stateOf(x.m, x.i)) : null;
    const weakest = states ? ['sent', 'delivered', 'read'].find(s => states.includes(s)) : null;
    const gs = groupState && first.out ? groupState(items.at(-1).i) : null;
    const quoted = msgs.find(m => m.replyTo);
    const tiles = msgs.slice(0, shown).map((m, n) => {
      const more = shown < msgs.length && n === shown - 1;
      const open = () => { if (!more) { openViewer(acc, msgs, n); return; } conv.openAlbums.add(key); updateMessages(acc); };
      return el('div', { class: 'tile' + (shown % 2 && n === shown - 1 ? ' wide' : '') + (m.id && conv.flash === m.id ? ' flash' : ''), 'data-id': more ? null : m.id },
        el('button', { type: 'button', class: 'frame', onclick: open }, thumbNode(acc, m.media), more ? el('span', { class: 'more' }, `+${msgs.length - 3}`) : null),
        more ? null : el('div', { class: 'tile-acts' }, messageActions(acc, conv, m, states?.[n])));
    });
    return el('div', { class: bubbleClass(last) },
      senderLine(acc, conv, first),
      quoted ? quoteNode(acc, conv, quoted.replyTo) : null,
      el('div', { class: 'album' }, tiles),
      msgs.filter(m => !m.media.fallback && m.body).map(m => el('div', { class: 'caption' }, m.body)),
      reactionRow(acc, conv, msgs),
      reactionPicker(acc, conv, first),
      timeLine(last, weakest, gs, [reactButton(acc, conv, first)]));
  }

  function withRawFallback(acc, img, path, onLost) {
    img.addEventListener('error', () => {
      img.addEventListener('error', onLost, { once: true });
      img.src = mediaUrl(acc, path, CDN_IMAGES_RAW);
    }, { once: true });
  }

  function thumbNode(acc, media) {
    const video = media.kind === 'video';
    const path = video ? media.thumb : media.path;
    const src = path && mediaUrl(acc, path, CDN_IMAGES + 'xs/');
    const box = el('span', { class: 'thumb' });
    if (src) {
      const img = el('img', { src, alt: media.name || (video ? 'video' : 'resim'), referrerpolicy: 'no-referrer' });
      withRawFallback(acc, img, path, () => img.replaceWith(el('span', { class: 'broken' }, video ? 'Kapak yok' : 'Dosya açılamadı')));
      box.append(img);
    } else box.append(el('span', { class: 'broken' }, video ? 'Video' : 'Geçersiz ek yolu'));
    if (video) box.append(el('span', { class: 'play' }, '▶'));
    return box;
  }

  function viewerMedia(acc, media) {
    const video = media.kind === 'video';
    const full = mediaUrl(acc, media.path, video ? CDN_FILES : CDN_IMAGES + 'xl/');
    if (!full) return el('span', { class: 'broken' }, 'Geçersiz ek yolu');
    if (video) return el('video', { controls: true, preload: 'metadata', src: full, poster: (media.thumb && mediaUrl(acc, media.thumb, CDN_IMAGES + 'xs/')) || null });
    const img = el('img', { src: full, alt: media.name || 'resim', referrerpolicy: 'no-referrer' });
    const anchor = el('a', { href: full, target: '_blank', rel: 'noopener noreferrer' }, img);
    withRawFallback(acc, img, media.path, () => anchor.replaceWith(el('span', { class: 'broken' }, `Dosya açılamadı: ${media.name || media.path}`)));
    img.addEventListener('error', () => { anchor.href = mediaUrl(acc, media.path, CDN_IMAGES_RAW); }, { once: true });
    return anchor;
  }

  let closeViewer = () => { };

  function openViewer(acc, msgs, start) {
    closeViewer();
    let at = start;
    const stage = el('div', { class: 'stage' }), counter = el('span', {}), caption = el('div', { class: 'caption' });
    const previous = el('button', { type: 'button', onclick: () => show(at - 1) }, '‹ Geri');
    const next = el('button', { type: 'button', onclick: () => show(at + 1) }, 'İleri ›');
    const view = el('div', { id: 'viewer', onclick: (e) => { if (e.target === view || e.target === stage) closeViewer(); } },
      el('button', { type: 'button', class: 'close', title: 'Kapat', onclick: () => closeViewer() }, '×'),
      stage, caption, el('div', { class: 'nav' }, previous, counter, next));
    const keys = (e) => { if (e.key === 'Escape') closeViewer(); else if (e.key === 'ArrowLeft') show(at - 1); else if (e.key === 'ArrowRight') show(at + 1); };
    function show(n) {
      if (n < 0 || n >= msgs.length) return;
      at = n;
      const m = msgs[at];
      stage.replaceChildren(viewerMedia(acc, m.media));
      caption.textContent = m.media.fallback ? '' : m.body || '';
      counter.textContent = `${at + 1} / ${msgs.length}`;
      previous.disabled = at === 0;
      next.disabled = at === msgs.length - 1;
    }
    closeViewer = () => { view.remove(); document.removeEventListener('keydown', keys); closeViewer = () => { }; };
    document.addEventListener('keydown', keys);
    document.body.append(view);
    show(at);
  }

  async function clearConversation(acc, conv) {
    const group = conv.type === 'group';
    const former = isFormerGroup(acc, conv);
    const peer = group ? null : acc.contacts.find(c => c.jid === conv.jid)?.userId;
    if (!group && peer == null) return;
    const path = !group ? `direct/${peer}` : former ? `room/${conv.jid.split('@')[0]}` : `group/${acc.groups.find(g => g.roomJid === conv.jid).id}`;
    try {
      const r = await api(acc, 'DELETE', `/chat/conversations/${path}`);
      acc.cleared[conv.jid] = Date.parse(r.clearedAt);
    } catch (e) { toast(`Sohbet silinemedi: ${e.message}`, true); return; }
    Object.assign(conv, { msgs: [], unread: 0, draft: '', readSent: null, replyTo: null, reactingTo: null });
    if (former) delete acc.convs[conv.key];
    if (group) acc.activeGroup = null; else acc.activeChat = null;
    render();
    toast('Sohbet sizden silindi');
  }

  function clearButton(acc, conv) {
    const label = 'Sohbeti sil';
    const button = el('button', { class: 'danger clear', title: 'Yalnız sizden silinir' }, label);
    let armed = 0;
    button.addEventListener('click', () => {
      clearTimeout(armed);
      if (button.textContent === label) {
        button.textContent = 'Emin misiniz?';
        armed = setTimeout(() => { button.textContent = label; }, 4000);
        return;
      }
      button.disabled = true;
      clearConversation(acc, conv).finally(() => { button.disabled = false; button.textContent = label; });
    });
    return button;
  }

  function buildPane(acc, conv, extra) {
    const input = el('textarea', { id: 'msgInput', rows: 2, maxlength: MAX_LEN, placeholder: 'Mesaj yazın (Enter: gönder, Shift+Enter: yeni satır)' });
    const replyBar = el('div', { class: 'replybar', id: 'replyBar', hidden: true });
    input.value = conv.draft || '';
    const count = el('div', { class: 'count' }, `${input.value.length}/${MAX_LEN}`);
    input.addEventListener('input', () => { conv.draft = input.value; count.textContent = `${input.value.length}/${MAX_LEN}`; userTyped(acc, conv, input.value); });
    const send = async () => { const t = input.value; input.value = ''; conv.draft = ''; count.textContent = `0/${MAX_LEN}`; await sendText(acc, conv, t); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    const pane = el('div', { class: 'pane' },
      el('div', { class: 'head' },
        avatar(titleOf(conv), conv.type === 'chat' ? acc.photos[conv.jid.split('@')[0]] : groupPhoto(acc, conv.jid), acc.tenantId),
        el('div', { class: 't' }, titleOf(conv)),
        conv.type === 'group' ? el('span', { class: 'muted typing', id: 'groupTyping' }, typingText(acc, conv)) : null,
        conv.type === 'chat' ? el('span', { class: 'muted' + (conv.typing ? ' typing' : ''), id: 'peerState' }, peerLabel(acc, conv)) : null,
        el('span', { class: 'muted' }, conv.jid),
        clearButton(acc, conv)),
      extra || null,
      el('div', { class: 'messages', id: 'msgs' }),
      replyBar,
      isFormerGroup(acc, conv)
        ? el('div', { class: 'composer muted' }, 'Bu grubun üyesi değilsiniz ya da grup silinmiş. Yalnız sizdeki kopya görünüyor.')
        : el('div', { class: 'composer' }, input, count,
          conv.type === 'group' && groupOf(acc, conv.jid)?.isOwner ? el('button', { class: 'secondary', onclick: () => openPollForm(acc, conv) }, 'Anket') : null,
          el('button', { onclick: send }, 'Gönder')));
    return pane;
  }

  async function openConv(acc, key, tabKind) {
    const conv = acc.convs[key];
    if (tabKind === 'chat') acc.activeChat = key; else { acc.activeGroup = key; acc.creatingGroup = false; }
    conv.unread = 0;
    render();
    await loadHistory(acc, conv);
    markRead(acc, conv);
  }

  const unreadOf = (acc, type) => Object.values(acc.convs)
    .filter(c => c.type === type && (type !== 'group' || acc.groups.some(g => g.roomJid === c.jid)))
    .reduce((n, c) => n + c.unread, 0);

  function renderTabBadges() {
    const acc = active();
    for (const b of document.querySelectorAll('#tabs button')) {
      if (b.dataset.tab === 'log') continue;
      b.querySelector('.badge')?.remove();
      const n = acc ? unreadOf(acc, b.dataset.tab === 'groups' ? 'group' : 'chat') : 0;
      if (n) b.append(el('span', { class: 'badge' }, n));
    }
  }

  function renderAccounts() {
    const box = $('#accountList');
    renderTabBadges();
    box.replaceChildren(...state.accounts.map(acc => {
      const unread = unreadOf(acc, 'chat') + unreadOf(acc, 'group');
      return el('div', { class: 'account' + (acc.id === state.activeId ? ' active' : ''), onclick: () => { state.activeId = acc.id; render(); refreshGroups(acc); } },
        avatar(acc.label, acc.photo, acc.tenantId, { dot: acc.status }),
        el('div', { class: 'name' }, acc.label, el('div', { class: 'sub' }, acc.myBare || acc.email || acc.id)),
        unread ? el('span', { class: 'badge' }, unread) : null,
        el('button', { class: 'x', title: 'Kaldır', onclick: (e) => { e.stopPropagation(); removeAccount(acc.id); } }, '×'));
    }));
  }

  function renderChatList(acc) {
    const box = $('#listChat');
    if (!box) return;
    const rows = acc.contacts.map(c => {
      const conv = getConv(acc, 'chat:' + c.jid, { type: 'chat', jid: c.jid, title: c.displayName });
      conv.title = c.displayName;
      return { c, conv, last: conv.msgs.at(-1) };
    }).sort((a, b) => (b.last?.ts || 0) - (a.last?.ts || 0) || a.c.displayName.localeCompare(b.c.displayName, 'tr'));
    const scroll = box.scrollTop;
    box.replaceChildren(
      el('div', { class: 'toolbar' }, el('button', { class: 'secondary', onclick: async () => { try { await loadContacts(acc, true); await sendPresence(acc); toast('Kişiler Repzone API\'sinden yenilendi'); } catch (e) { toast(e.message, true); } } }, 'Yenile (Repzone)')),
      ...(acc.contacts.length ? [] : [el('div', { class: 'muted' }, 'Kişi yok. Repzone ekibinizde kullanıcı olmayabilir.')]),
      ...rows.map(({ c, conv, last }) => {
        const p = presenceOf(acc, c.jid);
        const mark = last && last.out && !isRetracted(conv, last) ? STATES[outStates(conv)(last, conv.msgs.length - 1)].split(' ')[0] + ' ' : '';
        return el('div', { class: 'item' + (acc.activeChat === conv.key ? ' active' : ''), title: presenceText(acc, c.jid), onclick: () => openConv(acc, conv.key, 'chat') },
          avatar(c.displayName, c.photoPath, acc.tenantId, { dot: 'p-' + p.show }),
          el('div', { class: 'name' }, c.displayName,
            el('div', { class: 'meta preview' }, presenceText(acc, c.jid)),
            conv.typing ? el('div', { class: 'meta preview typing' }, 'yazıyor…') : last ? el('div', { class: 'meta preview' }, mark + previewText(conv, last)) : null),
          el('div', { class: 'right' },
            last ? el('span', { class: 'when' }, fmtWhen(last.ts)) : null,
            conv.unread ? el('span', { class: 'badge' }, conv.unread) : null));
      }));
    box.scrollTop = scroll;
  }

  function renderChatTab(acc) {
    const root = $('#tab-chat');
    root.replaceChildren(el('div', { class: 'split' }, el('div', { class: 'list', id: 'listChat' }), el('div', { id: 'paneChat', style: 'min-width:0;height:100%' })));
    renderChatList(acc);
    const conv = acc.activeChat && acc.convs[acc.activeChat];
    $('#paneChat').replaceChildren(conv ? buildPane(acc, conv) : el('div', { class: 'empty', style: 'height:100%;display:flex' }, 'Soldan bir kişi seçin.'));
    if (conv) renderReplyBar(acc, conv);
    updateMessages(acc);
  }

  function renderGroupsList(acc) {
    const box = $('#listGroups');
    if (!box) return;
    const rows = acc.groups.map(g => {
      const conv = groupConv(acc, g.roomJid);
      conv.title = g.name;
      return { g, conv, last: conv.msgs.at(-1) };
    }).sort((a, b) => (b.last?.ts || 0) - (a.last?.ts || 0) || a.g.name.localeCompare(b.g.name, 'tr'));
    const scroll = box.scrollTop;
    box.replaceChildren(
      el('div', { class: 'toolbar' },
        el('button', { onclick: () => { acc.creatingGroup = true; acc.activeGroup = null; render(); } }, 'Yeni grup'),
        el('button', { class: 'secondary', onclick: async () => { try { await loadGroups(acc); } catch (e) { toast(e.message, true); } } }, 'Yenile')),
      ...rows.map(({ g, conv, last }) => el('div', { class: 'item' + (acc.activeGroup === conv.key ? ' active' : ''), onclick: () => openConv(acc, conv.key, 'groups') },
        avatar(g.name, g.photoPath, acc.tenantId),
        el('div', { class: 'name' }, g.name,
          el('div', { class: 'meta preview' }, `${g.memberCount} üye${g.isOwner ? ' · sahibi siz' : ''}`),
          conv.typers.size ? el('div', { class: 'meta preview typing' }, typingText(acc, conv))
            : last ? el('div', { class: 'meta preview' }, `${last.out ? 'Siz' : senderName(acc, last.who)}: ${previewText(conv, last)}`) : null),
        el('div', { class: 'right' },
          last ? el('span', { class: 'when' }, fmtWhen(last.ts)) : null,
          conv.unread ? el('span', { class: 'badge' }, conv.unread) : null))),
      ...formerRows(acc));
    box.scrollTop = scroll;
  }

  const titleOf = (conv) => conv.type === 'group' && conv.title === conv.jid ? `Eski grup (${conv.jid.slice(0, 9)}…)` : conv.title;

  function formerRows(acc) {
    const convs = formerGroups(acc).sort((a, b) => b.msgs.at(-1).ts - a.msgs.at(-1).ts);
    if (!convs.length) return [];
    return [el('div', { class: 'muted section' }, 'Eski gruplar'), ...convs.map(conv => {
      const title = titleOf(conv);
      const last = conv.msgs.at(-1);
      return el('div', { class: 'item former' + (acc.activeGroup === conv.key ? ' active' : ''), onclick: () => openConv(acc, conv.key, 'groups') },
        avatar(title, null, acc.tenantId),
        el('div', { class: 'name' }, title,
          el('div', { class: 'meta preview' }, `${last.out ? 'Siz' : senderName(acc, last.who)}: ${previewText(conv, last)}`)),
        el('div', { class: 'right' }, el('span', { class: 'when' }, fmtWhen(last.ts))));
    })];
  }

  function groupExtra(acc, conv) {
    const g = acc.groups.find(x => x.roomJid === conv.jid);
    if (!g) return null;
    const d = acc.groupDetail[g.id];
    const members = d ? d.members : [];
    const inGroup = new Set(members.map(m => m.userId));
    const candidates = g.isOwner ? acc.contacts.filter(c => !inGroup.has(c.userId)) : [];
    const sig = JSON.stringify([g.id, g.isOwner, g.photoPath, members.map(m => [m.userId, m.displayName]), candidates.map(c => c.userId)]);
    const bar = el('div', { class: 'members', id: 'memberBar', 'data-sig': sig }, el('span', { class: 'muted' }, 'Üyeler:'),
      ...members.map(m => el('span', { class: 'chip' },
        avatar(m.displayName, acc.photos[m.jid.split('@')[0]], acc.tenantId, { small: true }), m.displayName + (m.isOwner ? ' (sahip)' : ''),
        g.isOwner && !m.isOwner ? el('button', { class: 'x', title: 'Çıkar', onclick: () => groupAction(acc, g, 'remove', m.userId) }, '×') : null)));
    if (g.isOwner) {
      if (candidates.length) {
        const sel = el('select', { style: 'width:auto;margin:0' }, ...candidates.map(c => el('option', { value: c.userId }, c.displayName)));
        bar.append(sel, el('button', { class: 'secondary', onclick: () => groupAction(acc, g, 'add', Number(sel.value)) }, 'Ekle'));
      }
      bar.append(el('button', { class: 'secondary', onclick: () => openPhotoPicker(acc, path => changeGroupPhoto(acc, g, path)) }, g.photoPath ? 'Fotoğrafı değiştir' : 'Fotoğraf seç'));
      if (g.photoPath) bar.append(el('button', { class: 'secondary', onclick: () => changeGroupPhoto(acc, g, null) }, 'Fotoğrafı kaldır'));
      bar.append(el('button', { class: 'danger', onclick: () => confirm('Grup silinsin mi?') && groupAction(acc, g, 'delete') }, 'Grubu sil'));
    } else {
      bar.append(el('button', { class: 'danger', onclick: () => groupAction(acc, g, 'leave') }, 'Ayrıl'));
    }
    return bar;
  }

  async function sendGroupRemoved(acc, to, room, name) {
    try {
      if (acc.status !== 'online') throw new Error('bağlı değil');
      await acc.xmpp.send(xml('message', { type: 'chat', to, id: uid() }, xml('group-removed', { xmlns: NS_FORWARD, room, name, by: acc.label }), xml('store', { xmlns: NS_HINTS })));
    } catch (e) {
      log(acc, 'err', 'group-removed: ' + (e.message || e));
      toast('Üye çıkarıldı ancak kendisine bildirim gönderilemedi', true);
    }
  }

  async function sendGroupAdded(acc, groupId, userIds) {
    try {
      if (acc.status !== 'online') throw new Error('bağlı değil');
      const d = await api(acc, 'GET', `/chat/groups/${groupId}`);
      for (const m of d.members) {
        if (m.userId === acc.userId || (userIds && !userIds.includes(m.userId))) continue;
        await acc.xmpp.send(xml('message', { type: 'chat', to: m.jid, id: uid() }, xml('group-added', { xmlns: NS_FORWARD, room: d.roomJid }), xml('no-store', { xmlns: NS_HINTS })));
      }
    } catch (e) {
      log(acc, 'err', 'group-added: ' + (e.message || e));
      toast('İşlem yapıldı ancak üyelere bildirim gönderilemedi', true);
    }
  }

  function applyGroupAdded(acc, st) {
    if (st.attrs.type !== 'chat' || !st.getChild('group-added', NS_FORWARD)) return false;
    if (st.getChild('delay', NS_DELAY) || (st.attrs.from || '').split('/')[0] === acc.myBare) return true;
    acc.groupSignal ||= setTimeout(() => { acc.groupSignal = null; refreshGroups(acc); }, 500);
    return true;
  }

  async function groupAction(acc, g, action, userId) {
    try {
      if (action === 'add') {
        await api(acc, 'POST', `/chat/groups/${g.id}/members`, { userIds: [userId] });
        await sendGroupAdded(acc, g.id, [userId]);
      }
      else if (action === 'remove') {
        const detail = acc.groupDetail[g.id];
        const member = detail?.members.find(m => m.userId === userId);
        const name = detail?.name || g.name;
        await api(acc, 'DELETE', `/chat/groups/${g.id}/members/${userId}`);
        if (member && userId !== acc.userId) await sendGroupRemoved(acc, member.jid, g.roomJid, name);
      }
      else if (action === 'leave') { await api(acc, 'DELETE', `/chat/groups/${g.id}/members/${acc.userId}`); acc.activeGroup = null; }
      else if (action === 'delete') { await api(acc, 'DELETE', `/chat/groups/${g.id}`); acc.activeGroup = null; }
      await loadGroups(acc);
      render();
    } catch (e) { toast(`İşlem başarısız: ${e.message}`, true); }
  }

  function renderCreateGroup(acc) {
    const name = el('input', { placeholder: 'Grup adı', maxlength: 100 });
    const boxes = acc.contacts.map(c => ({ c, cb: el('input', { type: 'checkbox', style: 'width:auto;margin:0 8px 0 0' }) }));
    let photo = null;
    const photoRow = el('div', { class: 'photo-row' });
    const showPhoto = (path) => {
      photo = path;
      photoRow.replaceChildren(...[
        avatar(name.value || 'Grup', path, acc.tenantId),
        el('button', { type: 'button', class: 'secondary', onclick: () => openPhotoPicker(acc, showPhoto) }, path ? 'Fotoğrafı değiştir' : 'Fotoğraf seç'),
        path ? el('button', { type: 'button', class: 'secondary', onclick: () => showPhoto(null) }, 'Fotoğrafı kaldır') : null,
      ].filter(Boolean));
    };
    showPhoto(null);
    return el('div', { class: 'form' }, el('h2', {}, 'Yeni grup'), name, photoRow,
      el('div', {}, ...boxes.map(({ c, cb }) => el('label', { style: 'display:block;padding:3px 0' }, cb, c.displayName))),
      el('button', {
        onclick: async () => {
          const ids = boxes.filter(b => b.cb.checked).map(b => b.c.userId);
          try {
            const g = await api(acc, 'POST', '/chat/groups', { name: name.value, memberUserIds: ids });
            if (photo) await setGroupPhoto(acc, g.id, photo);
            if (ids.length) await sendGroupAdded(acc, g.id, ids);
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
    if (conv) renderReplyBar(acc, conv);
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
      presenceBar(acc),
      el('button', { class: 'secondary', onclick: () => connect(acc) }, 'Yeniden bağlan'));
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('active', b.dataset.tab === state.tab);
    for (const t of ['chat', 'groups', 'log']) {
      $('#tab-' + t).hidden = state.tab !== t;
      if (state.tab !== t) $('#tab-' + t).replaceChildren();
    }
    if (state.tab === 'chat') renderChatTab(acc);
    else if (state.tab === 'groups') renderGroupsTab(acc);
    else renderLog(acc);
  }

  function render() {
    const acc = active();
    const conv = acc && viewingConv(acc);
    if (conv && !document.hidden) conv.unread = 0;
    renderAccounts();
    renderWorkspace();
    if (conv) markRead(acc, conv);
  }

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
  for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    render();
    const acc = active();
    if (acc && state.tab === 'groups') refreshGroups(acc);
  });
  document.addEventListener('visibilitychange', () => {
    const acc = active();
    if (!acc || document.hidden) return;
    refreshGroups(acc);
    const conv = viewingConv(acc);
    if (!conv) return;
    conv.unread = 0;
    markRead(acc, conv);
    renderAccounts();
    if (state.tab === 'chat') renderChatList(acc);
    else renderGroupsList(acc);
  });

  (async () => {
    try {
      const cfg = await api(null, 'GET', '/dev/config');
      $('#serverInfo').textContent = `Repzone API: ${cfg.repzoneApiConfigured ? cfg.repzoneApiBaseUrl : 'AYARLI DEĞİL'} · otomatik hazırlama: ${cfg.autoProvision ? 'açık' : 'kapalı'}`;
    } catch { $('#serverInfo').textContent = 'Sunucu bilgisi alınamadı'; }
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE) || '[]');
      for (const s of saved) {
        const acc = newAccount(s.token, s.email);
        acc.myShow = s.myShow || 'available';
        acc.myStatus = s.myStatus || '';
        state.accounts.push(acc);
        state.activeId = state.activeId || acc.id;
      }
      render();
      for (const acc of state.accounts) connect(acc);
    } catch { render(); }
  })();
})();
