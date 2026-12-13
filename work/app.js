// Aurora Work web app: talks only to /api/work (which holds the Google tokens) after Sign in with Google.
(() => {
     const $ = (s, el = document) => el.querySelector(s);
     const $$ = (s, el = document) => [...el.querySelectorAll(s)];
     const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
     const fmtDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
     const today = () => new Date().toLocaleDateString('en-CA');
     const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
     const state = { me: null, view: 'assistant', chat: JSON.parse(sessionStorage.getItem('aw-chat') || '[]'), project: null };
     const STATUS = { TODO: 'To do', IN_PROGRESS: 'In progress', DONE: 'Done' };
     const PRIORITY = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High' };

     function toast(text, bad) {
          const el = $('#toast');
          el.textContent = text;
          el.style.background = bad ? 'var(--bad)' : 'var(--ink)';
          el.classList.add('show');
          clearTimeout(toast.t);
          toast.t = setTimeout(() => el.classList.remove('show'), 3500);
     }
     async function api(action, { method = 'GET', body, params } = {}) {
          const res = await fetch(`/api/work?${new URLSearchParams({ a: action, ...(params || {}) })}`, {
               method, credentials: 'same-origin',
               headers: body ? { 'Content-Type': 'application/json' } : undefined,
               body: body ? JSON.stringify(body) : undefined,
          });
          const json = await res.json().catch(() => ({}));
          if (res.status === 401) {
               show(false);
               throw new Error(json.error || 'Please sign in');
          }
          if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
          return json;
     }
     const post = (action, body) => api(action, { method: 'POST', body });
     const guard = (fn) => async (...args) => {
          try {
               await fn(...args);
          } catch (e) {
               toast(e.message, true);
          }
     };

     function show(signedIn) {
          $('#signin').hidden = signedIn;
          $('#shell').hidden = !signedIn;
          $('#who').innerHTML = signedIn ? `<span class="muted" style="font-size:14px">${esc(state.me.email)}</span>` : '<a href="/">Aurora AI Agent</a>';
     }
     const needScope = (ok) => { $('#need-scope').hidden = ok; return ok; };

     // ---------- views ----------
     const loaders = { assistant: renderChat, tasks: loadTasks, projects: () => (state.project ? openProject(state.project) : loadProjects()), calendar: loadEvents, settings: renderSettings };
     function go(view) {
          state.view = view;
          $$('.side button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
          $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== view; });
          $('#need-scope').hidden = true;
          guard(loaders[view])();
     }

     // ---------- assistant ----------
     function renderChat() {
          const box = $('#ai-msgs');
          box.innerHTML = state.chat.length ? state.chat.map((m) => `<div class="bubble${m.role === 'user' ? ' mine' : ''}">${esc(m.content)}</div>`).join('')
               : `<p class="muted">Hi ${esc(state.me.name.split(' ')[0])}, what should we plan today?${state.me.ai ? '' : ' (The assistant is being set up.)'}</p>`;
          box.scrollTop = box.scrollHeight;
     }
     async function sendChat(event) {
          event.preventDefault();
          const text = $('#ai-text').value.trim();
          if (!text) return;
          state.chat.push({ role: 'user', content: text });
          $('#ai-text').value = '';
          $('#ai-send').disabled = true;
          renderChat();
          $('#ai-msgs').insertAdjacentHTML('beforeend', '<div class="bubble" id="ai-wait">…</div>');
          try {
               const r = await post('chat', { messages: state.chat.slice(-20) });
               state.chat.push({ role: 'assistant', content: r.reply || 'Done.' });
          } catch (e) {
               state.chat.pop();
               $('#ai-text').value = text;
               toast(e.message, true);
          } finally {
               $('#ai-send').disabled = false;
               sessionStorage.setItem('aw-chat', JSON.stringify(state.chat.slice(-40)));
               renderChat();
          }
     }

     // ---------- tasks ----------
     async function loadTasks() {
          if (!needScope(state.me.tasks)) return;
          const list = $('#task-list');
          list.innerHTML = '<p class="muted" style="padding:14px">Loading…</p>';
          const tasks = await api('tasks');
          const late = (t) => !t.done && t.due && t.due < today();
          list.innerHTML = tasks.length ? tasks.map((t) => `<div class="task${t.done ? ' done' : ''}">
<input type="checkbox" data-task="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="Done">
<div style="flex:1"><div class="t">${esc(t.title)}</div>
<div class="row" style="gap:6px;font-size:13px">${t.due ? `<span class="badge${late(t) ? ' bad' : ''}">${late(t) ? 'Late · ' : ''}${fmtDate(t.due)}</span>` : ''}${t.project ? `<a href="#project=${esc(t.project.id)}" class="badge ok" data-open="${esc(t.project.id)}">${esc(t.project.name)}</a>` : ''}${t.notes && !t.project ? `<span class="muted">${esc(t.notes.slice(0, 120))}</span>` : ''}</div></div>
${t.project ? '' : `<button class="btn ghost small" data-del-task="${esc(t.id)}" aria-label="Delete">✕</button>`}</div>`).join('')
               : '<p class="muted" style="padding:14px">No tasks yet. Add one above or ask the assistant.</p>';
     }

     // ---------- projects ----------
     async function loadProjects() {
          $('#proj-index').hidden = false;
          $('#proj-detail').hidden = true;
          const list = $('#proj-list');
          list.innerHTML = '<p class="muted" style="padding:14px">Loading…</p>';
          const projects = await api('projects');
          list.innerHTML = projects.length ? `<div class="list" style="border:0">${projects.map((p) => `<button data-open="${esc(p.id)}">
<div class="row" style="justify-content:space-between"><b>${esc(p.name)}</b><span class="badge${p.status === 'COMPLETED' ? ' ok' : ''}">${p.status === 'COMPLETED' ? 'Completed' : 'Active'}</span></div>
<div class="muted" style="font-size:13px">${p.open} open of ${p.total} action items · ${p.role === 'OWNER' ? 'Owner' : `${p.role === 'EDITOR' ? 'Editor' : 'Viewer'} · owner ${esc(p.ownerName || p.ownerEmail)}`}</div></button>`).join('')}</div>`
               : '<p class="muted" style="padding:14px">No projects yet. Create one above, or ask a teammate to add your Google email to theirs.</p>';
     }
     async function openProject(id) {
          state.project = id;
          const p = await api('project', { params: { id } });
          $('#proj-index').hidden = true;
          const box = $('#proj-detail');
          box.hidden = false;
          const owner = p.role === 'OWNER';
          const edit = owner || p.role === 'EDITOR';
          const people = [{ email: p.ownerEmail, role: 'OWNER' }, ...p.members];
          const picSel = (it) => `<select data-field="pic" data-item="${esc(it.id)}" ${edit ? '' : 'disabled'}>${people.map((m) => `<option value="${esc(m.email)}" ${m.email === it.pic ? 'selected' : ''}>${esc(m.email)}</option>`).join('')}</select>`;
          const opt = (map, v) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('');
          const canStatus = (it) => edit || it.pic === state.me.email;
          box.innerHTML = `<p><a href="#" data-back>← All projects</a></p>
<div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(p.name)}</h2>
${owner ? `<div class="row"><button class="btn ghost small" data-pstatus="${p.status === 'ACTIVE' ? 'COMPLETED' : 'ACTIVE'}">${p.status === 'ACTIVE' ? 'Mark project completed' : 'Reopen project'}</button><button class="btn ghost small" data-pdelete>Delete</button></div>` : `<button class="btn ghost small" data-leave>Leave project</button>`}</div>
${p.description ? `<p class="muted">${esc(p.description)}</p>` : ''}
<h3 style="margin:20px 0 8px">Action items</h3>
${edit ? `<form class="card row" id="item-form" style="margin-bottom:12px">
<input type="text" name="title" placeholder="New action item" required style="flex:2;min-width:200px">
<select name="pic" style="width:auto">${people.map((m) => `<option value="${esc(m.email)}" ${m.email === state.me.email ? 'selected' : ''}>${esc(m.email)}</option>`).join('')}</select>
<select name="priority" style="width:auto">${opt(PRIORITY, 'MEDIUM')}</select>
<input type="date" name="due" aria-label="Due date">
<button class="btn">Add</button></form>` : ''}
<div class="panel" style="overflow:auto"><table class="items"><thead><tr><th>Action item</th><th>Person in charge</th><th>Priority</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>
${p.items.length ? p.items.map((it) => `<tr>
<td><b>${esc(it.title)}</b>${it.notes ? `<div class="muted">${esc(it.notes)}</div>` : ''}${it.syncError ? `<div class="badge bad" title="${esc(it.syncError)}">Not synced to Google Tasks</div>` : ''}</td>
<td>${picSel(it)}</td>
<td><select data-field="priority" data-item="${esc(it.id)}" ${edit ? '' : 'disabled'}>${opt(PRIORITY, it.priority)}</select></td>
<td><input type="date" data-field="due" data-item="${esc(it.id)}" value="${esc(it.due || '')}" ${edit ? '' : 'disabled'}></td>
<td><select data-field="status" data-item="${esc(it.id)}" ${canStatus(it) ? '' : 'disabled'}>${opt(STATUS, it.status)}</select></td>
<td>${edit ? `<button class="btn ghost small" data-del-item="${esc(it.id)}" aria-label="Delete">✕</button>` : ''}</td></tr>`).join('') : '<tr><td colspan="6" class="muted">No action items yet.</td></tr>'}
</tbody></table></div>
<p class="muted" style="font-size:13px">Each action item also appears in its person's "Aurora - Tasks" list in Google Tasks once they have signed in to Aurora Work. Ticking it there marks it done here.</p>
<h3 style="margin:20px 0 8px">Members</h3>
<div class="panel">${people.map((m) => `<div class="task"><div style="flex:1">${esc(m.email)} <span class="badge">${m.role === 'OWNER' ? 'Owner' : m.role === 'EDITOR' ? 'Editor' : 'Viewer'}</span></div>${owner && m.role !== 'OWNER' ? `<button class="btn ghost small" data-remove="${esc(m.email)}">Remove</button>` : ''}</div>`).join('')}</div>
${owner ? `<form class="card row" id="member-form" style="margin-top:12px">
<input type="email" name="email" placeholder="Teammate's Google email" required style="flex:1;min-width:200px">
<select name="role" style="width:auto"><option value="EDITOR">Editor</option><option value="VIEWER">Viewer</option></select>
<button class="btn">Add member</button></form>
<p class="muted" style="font-size:13px">Tell your teammate to sign in at www.aurofa.com/work with that Google account; the project appears for them.</p>` : ''}`;
          box.dataset.id = p.id;
     }

     // ---------- calendar ----------
     async function loadEvents() {
          if (!needScope(state.me.calendar)) return;
          const list = $('#ev-list');
          list.innerHTML = '<p class="muted" style="padding:14px">Loading…</p>';
          const events = await api('events');
          let last = '';
          list.innerHTML = events.length ? events.map((e) => {
               const d = String(e.start).slice(0, 10);
               const head = d !== last ? `<div class="day" style="padding:0 14px">${fmtDate(d)}</div>` : '';
               last = d;
               const time = e.allDay ? 'All day' : `${new Date(e.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}–${new Date(e.end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
               return `${head}<div class="ev"><div class="tm">${time}</div><div style="flex:1"><a href="${esc(e.link)}" target="_blank" rel="noopener"><b>${esc(e.title)}</b></a>${e.notes ? `<div class="muted" style="font-size:14px">${esc(e.notes)}</div>` : ''}</div><button class="btn ghost small" data-del-ev="${esc(e.id)}" aria-label="Delete">✕</button></div>`;
          }).join('') : '<p class="muted" style="padding:14px">Nothing on the Aurora calendar in the next 60 days.</p>';
     }

     // ---------- settings ----------
     function renderSettings() {
          const m = state.me;
          $('#set-account').innerHTML = `${m.picture ? `<img src="${esc(m.picture)}" alt="" width="32" height="32" style="border-radius:50%;vertical-align:middle;margin-right:8px" referrerpolicy="no-referrer">` : ''}<b>${esc(m.name)}</b> · ${esc(m.email)} · time zone ${esc(m.tz)}`;
          $('#set-scopes').innerHTML = `Google Tasks: <span class="badge ${m.tasks ? 'ok' : 'warn'}">${m.tasks ? 'Allowed' : 'Not allowed'}</span> · Google Calendar: <span class="badge ${m.calendar ? 'ok' : 'warn'}">${m.calendar ? 'Allowed' : 'Not allowed'}</span>`;
     }

     // ---------- events ----------
     document.addEventListener('click', guard(async (event) => {
          const t = event.target.closest('button, a');
          if (!t) return;
          if (t.matches('.side button')) return go(t.dataset.view);
          if (t.dataset.open) {
               event.preventDefault();
               if (state.view !== 'projects') {
                    state.project = t.dataset.open;
                    return go('projects');
               }
               return openProject(t.dataset.open);
          }
          if (t.hasAttribute('data-back')) {
               event.preventDefault();
               state.project = null;
               history.replaceState(null, '', '/work');
               return loadProjects();
          }
          const pid = $('#proj-detail').dataset.id;
          if (t.dataset.delTask && confirm('Delete this task from Google Tasks?')) {
               await post('deleteTask', { id: t.dataset.delTask });
               return loadTasks();
          }
          if (t.dataset.delEv && confirm('Delete this event from your Aurora calendar?')) {
               await post('deleteEvent', { id: t.dataset.delEv });
               return loadEvents();
          }
          if (t.dataset.delItem && confirm('Delete this action item?')) {
               await post('deleteItem', { id: pid, item: t.dataset.delItem });
               return openProject(pid);
          }
          if (t.dataset.pstatus) {
               await post('updateProject', { id: pid, status: t.dataset.pstatus });
               return openProject(pid);
          }
          if (t.hasAttribute('data-pdelete') && confirm('Delete this project and remove its action items from everyone\'s Google Tasks?')) {
               await post('deleteProject', { id: pid });
               state.project = null;
               return loadProjects();
          }
          if (t.dataset.remove && confirm(`Remove ${t.dataset.remove} from the project?`)) {
               await post('removeMember', { id: pid, email: t.dataset.remove });
               return openProject(pid);
          }
          if (t.hasAttribute('data-leave') && confirm('Leave this project?')) {
               await post('removeMember', { id: pid, email: state.me.email });
               state.project = null;
               return loadProjects();
          }
          if (t.id === 'logout') {
               await post('logout');
               sessionStorage.removeItem('aw-chat');
               return location.replace('/work');
          }
          if (t.id === 'delete-account' && confirm('Disconnect Google and delete your Aurora Work data? This cannot be undone.')) {
               await post('deleteAccount');
               sessionStorage.removeItem('aw-chat');
               return location.replace('/work?deleted=1');
          }
     }));
     document.addEventListener('change', guard(async (event) => {
          const el = event.target;
          if (el.dataset.task) {
               await post('updateTask', { id: el.dataset.task, done: el.checked });
               return loadTasks();
          }
          if (el.id === 'ev-allday') {
               for (const id of ['ev-start', 'ev-end']) {
                    const i = $(`#${id}`);
                    const v = i.value;
                    i.type = el.checked ? 'date' : 'datetime-local';
                    i.value = el.checked ? v.slice(0, 10) : v ? `${v.slice(0, 10)}T09:00` : '';
               }
               return;
          }
          if (el.dataset.item && el.dataset.field) {
               const pid = $('#proj-detail').dataset.id;
               await post('updateItem', { id: pid, item: el.dataset.item, [el.dataset.field]: el.value });
               toast('Saved');
               return openProject(pid);
          }
     }));
     document.addEventListener('submit', guard(async (event) => {
          const form = event.target;
          if (form.id === 'ai-form') return sendChat(event);
          event.preventDefault();
          const pid = $('#proj-detail').dataset.id;
          const data = Object.fromEntries(new FormData(form));
          if (form.id === 'task-form') {
               await post('createTask', { title: $('#task-title').value, due: $('#task-due').value || undefined });
               form.reset();
               return loadTasks();
          }
          if (form.id === 'proj-form') {
               const p = await post('createProject', { name: $('#proj-name').value });
               form.reset();
               return openProject(p.id);
          }
          if (form.id === 'item-form') {
               await post('addItem', { id: pid, ...data });
               return openProject(pid);
          }
          if (form.id === 'member-form') {
               await post('addMember', { id: pid, ...data });
               return openProject(pid);
          }
          if (form.id === 'ev-form') {
               await post('createEvent', { title: $('#ev-title').value, start: $('#ev-start').value, end: $('#ev-end').value || undefined, allDay: $('#ev-allday').checked, notes: $('#ev-notes').value });
               form.reset();
               toast('Added to Google Calendar');
               return loadEvents();
          }
     }));
     $('#ai-text').addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
               e.preventDefault();
               $('#ai-form').requestSubmit();
          }
     });

     // ---------- start ----------
     (async () => {
          const q = new URLSearchParams(location.search);
          const note = { connected: ['Signed in with Google'], partial: ['Some Google access was not allowed. Tasks or Calendar may not work until you allow it in Settings.', true], cancelled: ['Sign in was cancelled', true], error: ['Google sign-in failed. Please try again.', true] }[q.get('google')];
          if (q.get('deleted')) toast('Your Aurora Work data was deleted');
          if (q.has('google') || q.has('deleted')) history.replaceState(null, '', '/work' + location.hash);
          try {
               state.me = await api('me', { params: { tz } });
          } catch {
               if (note && note[1]) {
                    $('#login-error').textContent = note[0];
                    $('#login-error').hidden = false;
               }
               return show(false);
          }
          show(true);
          if (note) toast(...note);
          const hash = location.hash.match(/project=([\w-]+)/);
          if (hash) state.project = hash[1];
          go(hash ? 'projects' : 'assistant');
     })();
})();
