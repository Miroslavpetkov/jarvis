/**
 * Jarvis: чете и променя пощата, календара, файловете, задачите и контактите на собственика.
 * Всяка промяна минава първо през preview: приложението показва точните данни и ги праща пак едва след натиснато „Потвърди“.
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
      const has = o => Object.prototype.hasOwnProperty.call(o, q.tool), a = q.args || {};
      if (q.tool === 'can') out = Object.keys(ACT_);
      else if (has(TOOLS_)) out = TOOLS_[q.tool](a);
      else if (!has(ACT_)) throw new Error('unknown tool');
      else if (q.preview) out = ACT_[q.tool].see(a);
      else out = ACT_[q.tool].run(a);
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
      (Tasks.Tasks.list(l.id, { showCompleted: false, maxResults: 50 }).items || []).forEach(t => out.push({ id: t.id, listId: l.id, list: l.title, title: t.title, due: t.due ? t.due.slice(0, 10) : undefined, notes: t.notes ? t.notes.slice(0, 300) : undefined })));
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
      (r.items || []).forEach(v => out.push({ id: v.id, calendarId: c.id, calendar: c.summary, title: v.summary || '(без име)', start: at_(v.start), end: at_(v.end), place: v.location, notes: strip_(v.description || '').slice(0, 400) || undefined }));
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

/* ---- changing: see() checks the request and returns { args, rows } for the confirmation card, run() takes those args ---- */
const MAIL_ = { trash: ['В кошчето', ['TRASH'], []], archive: ['Архивиране', [], ['INBOX']], read: ['Отбелязване като прочетено', [], ['UNREAD']], unread: ['Отбелязване като непрочетено', ['UNREAD'], []], star: ['Слагане на звезда', ['STARRED'], []], spam: ['Преместване в спам', ['SPAM'], ['INBOX']] };
const REPEAT_ = { daily: 'всеки ден', weekly: 'всяка седмица', monthly: 'всеки месец', yearly: 'всяка година' };
const ACT_ = {
  send_mail: {
    see(a) {
      const to = mails_(a.to), cc = mails_(a.cc), files = (a.file_ids || []).slice(0, 5).map(id => Drive.Files.get(String(id), { fields: 'id,name,mimeType' }));
      if (!to.length) throw new Error('A full email address is needed');
      const text = String(a.text || '').trim(), subject = line_(a.subject);
      if (!text) throw new Error('The text is empty');
      const re = a.reply_id ? Gmail.Users.Messages.get('me', String(a.reply_id), { format: 'metadata', metadataHeaders: ['From', 'Subject'] }) : null;
      return { args: { to, cc, subject, text, reply_id: re ? re.id : '', file_ids: files.map(f => f.id), draft: a.draft === true },
        rows: rows_([['До', to.join(', ')], ['Копие', cc.join(', ')], ['Тема', subject || '(без тема)'], ['Отговор на', re && head_(re, 'From') + ': ' + head_(re, 'Subject')], ['Файлове', files.map(f => f.name).join(', ')], ['', text]]) };
    },
    run(a) {
      const orig = a.reply_id ? Gmail.Users.Messages.get('me', String(a.reply_id), { format: 'metadata', metadataHeaders: ['Message-ID', 'References'] }) : null;
      const files = (a.file_ids || []).map(id => { const f = DriveApp.getFileById(String(id)); return /google-apps/.test(f.getMimeType()) ? f.getAs('application/pdf') : f.getBlob(); });
      const m = { raw: Utilities.base64EncodeWebSafe(mime_(mails_(a.to), mails_(a.cc), line_(a.subject), String(a.text), orig, files)) };
      if (orig) m.threadId = orig.threadId;
      if (a.draft === true) { Gmail.Users.Drafts.create({ message: m }, 'me'); return 'Черновата е записана'; }
      Gmail.Users.Messages.send(m, 'me');
      return 'Имейлът е изпратен';
    }
  },
  change_mail: {
    see(a) {
      const act = own_(MAIL_, a.action), ids = (a.ids || []).slice(0, 15).map(String);
      if (!ids.length) throw new Error('No emails given');
      return { args: { ids, action: a.action }, rows: [['Действие', act[0]]].concat(ids.map(id => {
        const x = Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['From', 'Subject'] });
        return [head_(x, 'From').replace(/<.*/, '').trim(), head_(x, 'Subject') || '(без тема)'];
      })) };
    },
    run(a) {
      const act = own_(MAIL_, a.action);
      a.ids.forEach(id => a.action === 'trash' ? Gmail.Users.Messages.trash('me', String(id)) : Gmail.Users.Messages.modify({ addLabelIds: act[1], removeLabelIds: act[2] }, 'me', String(id)));
      return 'Готово, писма: ' + a.ids.length;
    }
  },
  add_event: {
    see(a) {
      const title = line_(a.title), t = span_(a.start, a.end), guests = mails_(a.guests);
      if (!title) throw new Error('Title needed');
      const repeat = a.repeat ? (own_(REPEAT_, a.repeat), a.repeat) : '', until = repeat && a.repeat_until ? ymd_(a.repeat_until) : '';
      const remind = a.remind_minutes == null || a.remind_minutes === '' ? null : Math.min(Math.max(Math.round(Number(a.remind_minutes)) || 0, 0), 40320);
      const args = { title, start: t.start, end: t.end, place: line_(a.place), notes: String(a.notes || ''), guests, repeat, repeat_until: until, remind_minutes: remind };
      return { args, rows: rows_([['Какво', title], ['Кога', t.start.replace('T', ' ')], ['До', t.end.replace('T', ' ')], ['Къде', args.place], ['Повтаря се', repeat && REPEAT_[repeat] + (until ? ' до ' + until : '')], ['Напомняне', remind === null ? '' : remind + ' мин. по-рано'], ['Покани до', guests.join(', ')], ['Бележки', args.notes]]) };
    },
    run(a) {
      const e = Object.assign({ summary: a.title, location: a.place, description: a.notes }, times_(a));
      if (a.guests.length) e.attendees = a.guests.map(email => ({ email }));
      if (a.repeat) e.recurrence = ['RRULE:FREQ=' + a.repeat.toUpperCase() + (a.repeat_until ? ';UNTIL=' + a.repeat_until.replace(/-/g, '') + (a.start.length > 10 ? 'T215959Z' : '') : '')];
      if (a.remind_minutes !== null) e.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: a.remind_minutes }] };
      Calendar.Events.insert(e, 'primary', { sendUpdates: a.guests.length ? 'all' : 'none' });
      return 'Събитието е в календара';
    }
  },
  change_event: {
    see(a) {
      const v = Calendar.Events.get(String(a.calendar_id || 'primary'), String(a.id)), n = {}, was = at_(v.start), rows = [['Събитие', (v.summary || '(без име)') + ', ' + was]];
      n.id = v.id; n.calendar_id = String(a.calendar_id || 'primary');
      if (a.delete === true) { n.delete = true; rows.push(['Действие', 'Изтриване']); }
      else {
        if (a.title) { n.title = line_(a.title); rows.push(['Ново име', n.title]); }
        if (a.start || a.end) {
          const len = Date.parse(v.end.dateTime || v.end.date) - Date.parse(v.start.dateTime || v.start.date);
          const old = was.replace(' ', 'T'), start = String(a.start || old);
          let end = a.end;
          if (!end && start.length > 10 && v.start.dateTime) end = when_(Date.parse(day_(start)) + len).replace(' ', 'T');
          if (!end && start.length <= 10 && v.start.date) end = when_(Date.parse(day_(start)) + len - 432e5).slice(0, 10);
          const t = span_(start, end);
          n.start = t.start; n.end = t.end; rows.push(['Ново време', t.start.replace('T', ' ') + ' до ' + t.end.replace('T', ' ')]);
        }
        if (a.place) { n.place = line_(a.place); rows.push(['Ново място', n.place]); }
        if (a.notes) { n.notes = String(a.notes); rows.push(['Нови бележки', n.notes]); }
        if (rows.length === 1) throw new Error('Nothing to change');
      }
      const g = (v.attendees || []).filter(x => !x.self).map(x => x.email);
      if (g.length) rows.push(['Ще получат известие', g.join(', ')]);
      return { args: n, rows };
    },
    run(a) {
      if (a.delete === true) { Calendar.Events.remove(a.calendar_id, a.id, { sendUpdates: 'all' }); return 'Събитието е изтрито'; }
      const e = a.start ? times_(a) : {};
      if (a.title) e.summary = a.title;
      if (a.place) e.location = a.place;
      if (a.notes) e.description = a.notes;
      Calendar.Events.patch(e, a.calendar_id, a.id, { sendUpdates: 'all' });
      return 'Събитието е променено';
    }
  },
  add_task: {
    see(a) {
      const args = { title: line_(a.title), due: a.due ? ymd_(a.due) : '', notes: String(a.notes || '') };
      if (!args.title) throw new Error('Title needed');
      return { args, rows: rows_([['Задача', args.title], ['Срок', args.due], ['Бележки', args.notes]]) };
    },
    run(a) { Tasks.Tasks.insert(Object.assign({ title: a.title, notes: a.notes }, a.due ? { due: a.due + 'T00:00:00.000Z' } : {}), '@default'); return 'Задачата е записана'; }
  },
  change_task: {
    see(a) {
      const t = Tasks.Tasks.get(String(a.list_id), String(a.id)), act = { done: 'Отмятане като свършена', delete: 'Изтриване', edit: 'Промяна' };
      own_(act, a.action);
      const args = { id: t.id, list_id: String(a.list_id), action: a.action, title: line_(a.title), due: a.due ? ymd_(a.due) : '' };
      if (a.action === 'edit' && !args.title && !args.due) throw new Error('Nothing to change');
      return { args, rows: rows_([['Задача', t.title], ['Действие', act[a.action]], ['Ново име', a.action === 'edit' && args.title], ['Нов срок', a.action === 'edit' && args.due]]) };
    },
    run(a) {
      if (a.action === 'delete') Tasks.Tasks.remove(a.list_id, a.id);
      else Tasks.Tasks.patch(a.action === 'done' ? { status: 'completed' } : Object.assign({}, a.title ? { title: a.title } : {}, a.due ? { due: a.due + 'T00:00:00.000Z' } : {}), a.list_id, a.id);
      return 'Задачата е обновена';
    }
  },
  create_doc: {
    see(a) {
      const args = { title: line_(a.title) || 'Без име', text: String(a.text || '') };
      return { args, rows: rows_([['Нов Google Doc', args.title], ['', args.text]]) };
    },
    run(a) {
      const d = Docs.Documents.create({ title: a.title });
      if (a.text) Docs.Documents.batchUpdate({ requests: [{ insertText: { location: { index: 1 }, text: a.text } }] }, d.documentId);
      return { note: 'Документът е създаден', id: d.documentId };
    }
  },
  add_to_file: {
    see(a) {
      const f = Drive.Files.get(String(a.id), { fields: 'id,name,mimeType' }), sheet = /spreadsheet$/.test(f.mimeType);
      if (!sheet && !/google-apps\.document$/.test(f.mimeType)) throw new Error('Text can be added only to a Google Doc or Google Sheet');
      const text = String(a.text || '').trim();
      if (!text) throw new Error('The text is empty');
      return { args: { id: f.id, sheet, text }, rows: [['Файл', f.name], [sheet ? 'Нови редове' : 'Добавя се накрая', text]] };
    },
    run(a) {
      if (a.sheet) Sheets.Spreadsheets.Values.append({ values: a.text.split('\n').map(r => r.split('|').map(c => c.trim())) }, a.id, 'A1', { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
      else Docs.Documents.batchUpdate({ requests: [{ insertText: { endOfSegmentLocation: {}, text: '\n' + a.text } }] }, a.id);
      return 'Добавено';
    }
  },
  change_file: {
    see(a) {
      const f = Drive.Files.get(String(a.id), { fields: 'id,name' }), act = { rename: 'Преименуване', trash: 'В кошчето', share: 'Споделяне' };
      own_(act, a.action);
      const args = { id: f.id, action: a.action, name: line_(a.name), email: a.action === 'share' ? mails_(a.email)[0] : '', edit: a.can_edit === true };
      if (a.action === 'rename' && !args.name) throw new Error('New name needed');
      if (a.action === 'share' && !args.email) throw new Error('A full email address is needed');
      return { args, rows: rows_([['Файл', f.name], ['Действие', act[a.action]], ['Ново име', a.action === 'rename' && args.name], ['С кого', args.email], ['Права', args.email && (args.edit ? 'чете и променя' : 'само чете')]]) };
    },
    run(a) {
      if (a.action === 'share') Drive.Permissions.create({ type: 'user', role: a.edit === true ? 'writer' : 'reader', emailAddress: a.email }, a.id, { sendNotificationEmail: true });
      else Drive.Files.update(a.action === 'trash' ? { trashed: true } : { name: a.name }, a.id);
      return 'Файлът е обновен';
    }
  },
  add_contact: {
    see(a) {
      const args = { name: line_(a.name), phone: line_(a.phone), email: mails_(a.email)[0] || '' };
      if (!args.name || !(args.phone || args.email)) throw new Error('Name and a phone or email needed');
      return { args, rows: rows_([['Име', args.name], ['Телефон', args.phone], ['Имейл', args.email]]) };
    },
    run(a) {
      People.People.createContact(Object.assign({ names: [{ givenName: a.name }] }, a.phone ? { phoneNumbers: [{ value: a.phone }] } : {}, a.email ? { emailAddresses: [{ value: a.email }] } : {}));
      return 'Контактът е записан';
    }
  }
};
function rows_(r) { return r.filter(x => x[1]); }
function own_(o, k) { if (!Object.prototype.hasOwnProperty.call(o, String(k))) throw new Error('Use one of: ' + Object.keys(o).join(', ')); return o[k]; }
function line_(s) { return String(s || '').replace(/[\r\n\t\0]+/g, ' ').trim().slice(0, 300); }
function ymd_(s) { const m = /^\d{4}-\d\d-\d\d/.exec(String(s)); if (!m) throw new Error('Use a date such as 2026-04-30'); return m[0]; }
/* Bare addresses only, so nothing can hide in a display name or break into another header. */
function mails_(v) {
  return (Array.isArray(v) ? v : String(v || '').split(/[,;]/)).map(x => String(x).trim()).filter(Boolean).map(x => {
    if (!/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(x)) throw new Error('Not a full email address: ' + x.slice(0, 80));
    return x;
  });
}
/* Local start and end. For a whole-day event both are dates and the end is the last day. */
function span_(start, end) {
  const s = String(start || ''), whole = /^\d{4}-\d\d-\d\d$/.test(s), t0 = Date.parse(day_(s));
  if (whole) { const e = end ? ymd_(end) : s; if (e < s) throw new Error('The end is before the start'); return { start: s, end: e }; }
  const e = end ? Date.parse(day_(end)) : t0 + 36e5;
  if (e <= t0) throw new Error('The end is before the start');
  return { start: when_(t0).replace(' ', 'T'), end: when_(e).replace(' ', 'T') };
}
function times_(a) {
  if (a.start.length <= 10) return { start: { date: a.start, dateTime: null, timeZone: null }, end: { date: new Date(Date.parse(a.end + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10), dateTime: null, timeZone: null } };
  const f = t => ({ dateTime: t + ':00', timeZone: 'Europe/Sofia', date: null });
  return { start: f(a.start), end: f(a.end) };
}
function mime_(to, cc, subject, text, orig, files) {
  const b64 = v => Utilities.base64Encode(v, Utilities.Charset.UTF_8), wrap = s => s.replace(/.{76}/g, '$&\r\n');
  const word = s => (/^[\x20-\x7e]*$/.test(s) ? s : (s.match(/[\s\S]{1,10}/gu) || []).map(c => '=?UTF-8?B?' + b64(c) + '?=').join('\r\n '));
  const id = orig ? line_(head_(orig, 'Message-ID')) : '', h = ['MIME-Version: 1.0', 'To: ' + to.join(', ')];
  if (cc.length) h.push('Cc: ' + cc.join(', '));
  h.push('Subject: ' + word(subject));
  if (id) h.push('In-Reply-To: ' + id, 'References: ' + (head_(orig, 'References').replace(/\s+/g, ' ') + ' ' + id).trim());
  const body = 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + wrap(b64(text));
  if (!files.length) return h.join('\r\n') + '\r\n' + body;
  const cut = 'jarvis' + Utilities.getUuid(), bytes = files.map(f => f.getBytes());
  if (bytes.reduce((n, b) => n + b.length, 0) > 17e6) throw new Error('The files are too big for one email');
  return h.concat('Content-Type: multipart/mixed; boundary="' + cut + '"', '', '--' + cut, body).concat(...files.map((f, i) => ['--' + cut, 'Content-Type: ' + (f.getContentType() || 'application/octet-stream'), "Content-Disposition: attachment; filename*=UTF-8''" + encodeURIComponent(f.getName()).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)), 'Content-Transfer-Encoding: base64', '', wrap(Utilities.base64Encode(bytes[i]))]), '--' + cut + '--').join('\r\n');
}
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
