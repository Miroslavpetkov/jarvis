/**
 * Jarvis: чете пощата, календара, файловете, задачите и контактите на собственика. Само чете: разрешенията в appsscript.json са readonly.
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
  read_attachment(a) {
    const x = Gmail.Users.Messages.get('me', String(a.id), { format: 'full' });
    const p = flat_(x.payload).find(q => q.filename && q.filename === String(a.name));
    if (!p) throw new Error('No such attachment');
    const d = p.body.attachmentId ? Gmail.Users.Messages.Attachments.get('me', x.id, p.body.attachmentId).data : p.body.data;
    return doc_(Utilities.newBlob(typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d), p.filename, p.mimeType);
  },
  list_tasks() {
    const out = [];
    (Tasks.Tasklists.list({ maxResults: 20 }).items || []).forEach(l =>
      (Tasks.Tasks.list(l.id, { showCompleted: false, maxResults: 50 }).items || []).forEach(t => out.push({ list: l.title, title: t.title, due: t.due ? t.due.slice(0, 10) : undefined, notes: t.notes ? t.notes.slice(0, 300) : undefined })));
    return out.slice(0, 80);
  },
  find_contact(a) {
    const words = String(a.name || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) throw new Error('Name needed');
    const out = [];
    let page;
    do {
      const r = People.People.Connections.list('people/me', { personFields: 'names,emailAddresses,phoneNumbers,organizations,birthdays', pageSize: 1000, ...(page ? { pageToken: page } : {}) });
      (r.connections || []).forEach(p => {
        const n = p.names && p.names[0] ? p.names[0].displayName : '', org = (p.organizations || []).map(o => o.name).join(', ');
        if (words.every(w => (n + ' ' + org).toLowerCase().includes(w))) out.push({ name: n, organization: org || undefined, emails: (p.emailAddresses || []).map(e => e.value), phones: (p.phoneNumbers || []).map(e => e.value), birthday: ((p.birthdays || [])[0] || {}).date });
      });
      page = r.nextPageToken;
    } while (page && out.length < 10);
    return out.slice(0, 10);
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
    const s = google_(f);
    return s === null ? doc_(DriveApp.getFileById(f.id).getBlob(), f.name, f.mimeType) : { name: f.name, text: s.slice(0, LIMIT), cut: s.length > LIMIT };
  }
};
/* Text of a Google Doc, Sheet or Slides; null for other files. */
function google_(f) {
  const t = f.mimeType.replace('application/vnd.google-apps.', '');
  if (t === 'document') return body_((Docs.Documents.get(f.id).body || {}).content);
  if (t === 'spreadsheet') {
    const names = Sheets.Spreadsheets.get(f.id, { fields: 'sheets.properties.title' }).sheets.slice(0, 5).map(s => s.properties.title);
    return names.map(n => {
      const v = Sheets.Spreadsheets.Values.get(f.id, "'" + n.replace(/'/g, "''") + "'!A1:Z200").values || [];
      return '[' + n + ']\n' + v.map(r => r.join(' | ')).join('\n');
    }).join('\n\n');
  }
  if (t === 'presentation') return (Slides.Presentations.get(f.id).slides || []).map((s, i) => '[' + (i + 1) + '] ' + (s.pageElements || []).map(e => shape_(e.shape)).filter(Boolean).join('\n')).join('\n');
  if (t !== f.mimeType) throw new Error('This kind of Google file has no readable text');
  return null;
}
function body_(content) {
  return (content || []).map(e => e.paragraph ? (e.paragraph.elements || []).map(x => x.textRun ? x.textRun.content : '').join('')
    : e.table ? (e.table.tableRows || []).map(r => (r.tableCells || []).map(q => body_(q.content).trim()).join(' | ')).join('\n') + '\n' : '').join('');
}
function shape_(s) { return s && s.text ? (s.text.textElements || []).map(x => x.textRun ? x.textRun.content : '').join('').trim() : ''; }
/* Text of a Word or plain text file. A PDF goes to the app as it is, and the app takes the text out. */
function doc_(blob, name, type) {
  let s;
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    const b = blob.getBytes();
    if (b.length > 12e6) return { name: name, text: null, note: 'This PDF is too big to read here.' };
    return { name: name, pdf: Utilities.base64Encode(b) };
  }
  if (/\.docx$/i.test(name)) {
    const x = Utilities.unzip(blob.setContentType('application/zip')).find(b => b.getName() === 'word/document.xml');
    s = strip_(x.getDataAsString('UTF-8').replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, ' ').replace(/<[^>]+>/g, ''));
  } else if (/\.(txt|csv|md|json|ics|html?)$/i.test(name)) s = strip_(blob.getDataAsString('UTF-8'));
  else return { name: name, text: null, note: 'Only Google Docs, Sheets, Slides, Word (.docx), PDF and plain text can be read, not this type.' };
  return { name: name, text: s.slice(0, LIMIT), cut: s.length > LIMIT };
}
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
