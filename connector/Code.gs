/**
 * Jarvis: чете пощата, календара и файловете на собственика. Само чете: разрешенията в appsscript.json са readonly.
 * За да спреш достъпа, пусни unpairAll() или изтрий внедряването.
 */
const LIMIT = 9000;

function doGet() {
  return ContentService.createTextOutput('Jarvis');
}

function doPost(e) {
  let out;
  try {
    const q = JSON.parse(e.postData.contents);
    if (q.tool === 'pair') out = pair_(String(q.code || ''));
    else {
      if (!allowed_(String(q.key || ''))) throw new Error('unauthorized');
      const f = TOOLS_[q.tool];
      if (!Object.prototype.hasOwnProperty.call(TOOLS_, q.tool)) throw new Error('unknown tool');
      out = f(q.args || {});
    }
    out = { ok: true, result: out };
  } catch (err) {
    out = { ok: false, error: String(err.message || err).slice(0, 300) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---- pairing: a one-time code is swapped for a long random key; only the key's hash is kept here ---- */
function newPairingCode() {
  const code = String(parseInt(hash_(Utilities.getUuid() + Utilities.getUuid()).slice(0, 12), 16) % 1e8).padStart(8, '0');
  PropertiesService.getScriptProperties().setProperty('pair', JSON.stringify({ h: hash_(code), until: Date.now() + 24 * 36e5, tries: 0 }));
  console.log('Код за Jarvis (важи 24 часа, за едно ползване): ' + code);
}
function unpairAll() {
  PropertiesService.getScriptProperties().deleteAllProperties();
}
function pair_(code) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const store = PropertiesService.getScriptProperties();
    const p = JSON.parse(store.getProperty('pair') || 'null');
    if (!p || p.until < Date.now() || p.tries >= 5) { store.deleteProperty('pair'); throw new Error('expired'); }
    if (hash_(code.replace(/\D/g, '')) !== p.h) {
      p.tries++;
      store.setProperty('pair', JSON.stringify(p));
      throw new Error('wrong code');
    }
    store.deleteProperty('pair');
    const key = Utilities.getUuid() + Utilities.getUuid();
    store.setProperty('key', hash_(key));
    return key;
  } finally { lock.releaseLock(); }
}
function allowed_(key) {
  const h = PropertiesService.getScriptProperties().getProperty('key');
  return !!h && key.length > 60 && hash_(key) === h;
}
function hash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}

/* ---- reading ---- */
const TOOLS_ = {
  search_mail(a) {
    const n = Math.min(Math.max(Number(a.max) || 10, 1), 15);
    const r = Gmail.Users.Messages.list('me', { q: String(a.query || 'in:inbox'), maxResults: n });
    return (r.messages || []).map(m => {
      const x = Gmail.Users.Messages.get('me', m.id, { format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] });
      return { id: x.id, from: head_(x, 'From'), subject: head_(x, 'Subject'), date: when_(Number(x.internalDate)), unread: (x.labelIds || []).includes('UNREAD'), snippet: x.snippet };
    });
  },
  read_mail(a) {
    const x = Gmail.Users.Messages.get('me', String(a.id), { format: 'full' });
    const parts = flat_(x.payload);
    const pick = t => parts.filter(p => p.mimeType === t && !p.filename && p.body && p.body.data).map(text_).join('\n');
    const body = pick('text/plain') || strip_(pick('text/html')) || x.snippet;
    return { from: head_(x, 'From'), to: head_(x, 'To'), subject: head_(x, 'Subject'), date: when_(Number(x.internalDate)), text: body.slice(0, LIMIT), attachments: parts.filter(p => p.filename).map(p => p.filename) };
  },
  calendar_events(a) {
    const t0 = day_(a.start), t1 = day_(a.end);
    const out = [];
    (Calendar.CalendarList.list({ maxResults: 50 }).items || []).filter(c => c.selected || c.primary).forEach(c => {
      let r;
      try { r = Calendar.Events.list(c.id, { timeMin: t0, timeMax: t1, singleEvents: true, orderBy: 'startTime', maxResults: 40 }); } catch (e) { return; }
      (r.items || []).forEach(v => out.push({ calendar: c.summary, title: v.summary || '(без име)', start: at_(v.start), end: at_(v.end), place: v.location, notes: strip_(v.description || '').slice(0, 400) || undefined }));
    });
    return out.sort((x, y) => (x.start < y.start ? -1 : 1)).slice(0, 60);
  },
  search_files(a) {
    const s = String(a.words || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const r = Drive.Files.list({ q: (s ? `(name contains '${s}' or fullText contains '${s}') and ` : '') + 'trashed = false', pageSize: 10, fields: 'files(id,name,mimeType,modifiedTime)', ...(s ? {} : { orderBy: 'modifiedTime desc' }) });
    return (r.files || []).map(f => ({ id: f.id, name: f.name, type: f.mimeType, changed: when_(Date.parse(f.modifiedTime)) }));
  },
  read_file(a) {
    const f = Drive.Files.get(String(a.id), { fields: 'id,name,mimeType,size' });
    const as = { 'application/vnd.google-apps.document': 'text/plain', 'application/vnd.google-apps.presentation': 'text/plain', 'application/vnd.google-apps.spreadsheet': 'text/csv' }[f.mimeType];
    let r;
    if (as) r = Drive.Files.export(f.id, as, { alt: 'media' });
    else if (/^text\/|json/.test(f.mimeType) && Number(f.size) < 2e6) r = Drive.Files.get(f.id, { alt: 'media' });
    else return { name: f.name, text: null, note: 'This file type cannot be read here, only Google Docs, Sheets, Slides and plain text.' };
    const s = typeof r === 'string' ? r : r && r.getDataAsString ? r.getDataAsString('UTF-8') : JSON.stringify(r);
    return { name: f.name, text: s.slice(0, LIMIT), cut: s.length > LIMIT };
  }
};
function head_(m, n) { const h = (m.payload.headers || []).find(x => x.name.toLowerCase() === n.toLowerCase()); return h ? h.value : ''; }
function flat_(p) { return p ? [p].concat(...(p.parts || []).map(flat_)) : []; }
function text_(p) { const d = p.body.data; return Utilities.newBlob(typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d).getDataAsString('UTF-8'); }
function strip_(h) { return h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim(); }
function when_(ms) { return Utilities.formatDate(new Date(ms), 'Europe/Sofia', 'yyyy-MM-dd HH:mm'); }
function at_(t) { return t.date || when_(Date.parse(t.dateTime)); }
function day_(s) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d))?/.exec(String(s || ''));
  if (!m) throw new Error('Use local time such as 2026-04-30T00:00');
  return Utilities.parseDate(m[1] + ' ' + (m[2] || '00:00'), 'Europe/Sofia', 'yyyy-MM-dd HH:mm').toISOString();
}
