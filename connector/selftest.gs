/* Live check of every action with throwaway items. Run it from the editor; it is not published. Logs outcomes only. */
function selfTest() {
  const tag = 'Проба Jarvis ' + Utilities.getUuid().slice(0, 8), log = [], clean = [];
  const act = (tool, a) => { const p = ACT_[tool].see(a); return ACT_[tool].run(JSON.parse(JSON.stringify(p.args))); };
  const step = (n, f) => { try { const r = f(); log.push('OK  ' + n + (typeof r === 'string' ? ': ' + r : '')); } catch (e) { log.push('ERR ' + n + ': ' + String(e.message || e).slice(0, 200)); } };
  const must = (v, m) => { if (!v) throw new Error(m); return v; };
  const me = Gmail.Users.getProfile('me').emailAddress;
  const day = when_(Date.now() + 40 * 864e5).slice(0, 10);
  const find = () => (Calendar.Events.list('primary', { q: tag, timeMin: day_(day), singleEvents: true }).items || []).filter(v => v.summary.indexOf(tag) === 0);

  step('draft', () => {
    act('send_mail', { to: me, subject: tag + ' чернова', text: 'Проба', draft: true });
    const d = must((Gmail.Users.Drafts.list('me', { q: 'subject:"' + tag + '"' }).drafts || [])[0], 'draft not found');
    must(head_(Gmail.Users.Messages.get('me', d.message.id, { format: 'full' }), 'Subject') === tag + ' чернова', 'subject differs');
    Gmail.Users.Drafts.remove('me', d.id);
  });
  let doc;
  step('create_doc', () => { doc = act('create_doc', { title: tag, text: 'Първи ред' }).id; clean.push(doc); });
  step('add_to_file doc', () => { act('add_to_file', { id: doc, text: 'Втори ред' }); must(TOOLS_.read_file({ id: doc }).text.trim() === 'Първи ред\nВтори ред', 'text differs'); });
  step('rename', () => { act('change_file', { id: doc, action: 'rename', name: tag + ' нов' }); must(Drive.Files.get(doc, { fields: 'name' }).name === tag + ' нов', 'name differs'); });
  step('add_to_file sheet', () => {
    const id = Sheets.Spreadsheets.create({ properties: { title: tag } }).spreadsheetId; clean.push(id);
    act('add_to_file', { id, text: 'а | б\nв | г' }); must(/а \| б\nв \| г/.test(TOOLS_.read_file({ id }).text), 'rows differ');
  });
  let msg;
  step('send_mail to self with file', () => {
    act('send_mail', { to: me, subject: tag, text: 'Автоматична проба. Отива в кошчето сама.', file_ids: [doc] });
    for (let i = 0; i < 8 && !msg; i++) { Utilities.sleep(1500); msg = (Gmail.Users.Messages.list('me', { q: 'subject:"' + tag + '"' }).messages || [])[0]; }
    const r = TOOLS_.read_mail({ id: must(msg, 'mail not found').id });
    must(r.subject === tag && r.text.indexOf('Автоматична проба') === 0 && r.attachments.length === 1, 'mail differs');
  });
  step('reply in thread to self', () => {
    act('send_mail', { to: me, subject: 'Re: ' + tag, text: 'Отговор', reply_id: msg.id }); Utilities.sleep(2500);
    must(Gmail.Users.Threads.get('me', msg.threadId, { format: 'minimal' }).messages.length >= 2, 'not in the thread');
  });
  ['star', 'read', 'archive'].forEach(action => step('mail ' + action, () => act('change_mail', { ids: [msg.id], action })));
  step('add_event', () => { act('add_event', { title: tag, start: day + 'T10:00', end: day + 'T10:30', remind_minutes: 10 }); must(find().length === 1, 'event not found'); });
  step('change_event', () => { act('change_event', { id: find()[0].id, calendar_id: 'primary', start: day + 'T12:00' }); must(at_(find()[0].end) === day + ' 12:30', 'time differs'); });
  step('delete event', () => { act('change_event', { id: find()[0].id, calendar_id: 'primary', delete: true }); must(!find().length, 'still there'); });
  const task = () => TOOLS_.list_tasks().find(t => t.title.indexOf(tag) === 0);
  step('add_task', () => { act('add_task', { title: tag, due: day }); must(task() && task().due === day, 'task not found'); });
  step('edit and finish task', () => {
    const t = must(task(), 'no task'); act('change_task', { id: t.id, list_id: t.listId, action: 'edit', title: tag + ' 2' }); must(task().title === tag + ' 2', 'title differs');
    act('change_task', { id: t.id, list_id: t.listId, action: 'done' }); act('change_task', { id: t.id, list_id: t.listId, action: 'delete' });
  });
  step('add_contact', () => {
    act('add_contact', { name: tag, email: 'proba@example.com' }); let c;
    for (let i = 0, page; i < 10 && !c; i++) { const r = People.People.Connections.list('people/me', { personFields: 'names', pageSize: 1000, ...(page ? { pageToken: page } : {}) }); c = (r.connections || []).find(p => p.names && p.names[0].displayName === tag); page = r.nextPageToken; if (!page && !c) Utilities.sleep(1500); }
    People.People.deleteContact(must(c, 'contact not found').resourceName);
  });
  clean.forEach(id => step('file to trash', () => { act('change_file', { id, action: 'trash' }); must(Drive.Files.get(id, { fields: 'trashed' }).trashed, 'not trashed'); }));
  step('test mail to trash', () => { const ids = (Gmail.Users.Messages.list('me', { q: 'subject:"' + tag + '"' }).messages || []).map(m => m.id); act('change_mail', { ids, action: 'trash' }); return ids.length + ' писма'; });
  console.log(log.join('\n'));
}
