// Aurora AI Agent web app: talks only to /api/aurora (which holds the tokens) after Facebook Login for Business.
(() => {
     const $ = (s, el = document) => el.querySelector(s);
     const $$ = (s, el = document) => [...el.querySelectorAll(s)];
     const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
     const when = (t) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
     const state = { user: null, view: 'inbox', platform: 'messenger', network: 'facebook', conv: null, config: null };

     function toast(text, bad) {
          const el = $('#toast');
          el.textContent = text;
          el.style.background = bad ? 'var(--bad)' : 'var(--ink)';
          el.classList.add('show');
          clearTimeout(toast.t);
          toast.t = setTimeout(() => el.classList.remove('show'), 3500);
     }

     async function api(action, { method = 'GET', body, params } = {}) {
          const qs = new URLSearchParams({ a: action, ...(params || {}) });
          const res = await fetch(`/api/aurora?${qs}`, {
               method,
               credentials: 'same-origin',
               headers: body ? { 'Content-Type': 'application/json' } : undefined,
               body: body ? JSON.stringify(body) : undefined,
          });
          const json = await res.json().catch(() => ({}));
          if (res.status === 401 && action !== 'login') {
               showSignIn();
               throw new Error(json.error || 'Please sign in');
          }
          if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
          return json;
     }

     // ---------- Facebook Login for Business ----------
     function loadSdk(config) {
          return new Promise((resolve) => {
               window.fbAsyncInit = () => {
                    FB.init({ appId: config.appId, cookie: false, xfbml: false, version: config.graphVersion });
                    resolve();
               };
               const s = document.createElement('script');
               s.src = 'https://connect.facebook.net/en_US/sdk.js';
               s.async = true;
               s.crossOrigin = 'anonymous';
               document.body.appendChild(s);
          });
     }

     function login() {
          $('#login-error').hidden = true;
          const options = state.config.configId ? { config_id: state.config.configId } : { scope: 'pages_show_list,pages_messaging,pages_manage_metadata,pages_read_engagement,pages_read_user_content,pages_manage_engagement,read_insights,instagram_basic,instagram_manage_messages,instagram_manage_comments,instagram_manage_insights,business_management' };
          FB.login((response) => {
               const token = response.authResponse?.accessToken;
               if (!token) {
                    $('#login-error').textContent = 'Sign in was cancelled.';
                    $('#login-error').hidden = false;
                    return;
               }
               api('login', { method: 'POST', body: { accessToken: token } })
                    .then((user) => { setUser(user); toast(`Signed in as ${user.name}`); })
                    .catch((e) => { $('#login-error').textContent = e.message; $('#login-error').hidden = false; });
          }, options);
     }

     // ---------- shell ----------
     function showSignIn() {
          state.user = null;
          $('#signin').hidden = false;
          $('#shell').hidden = true;
          $('#who').innerHTML = '<a href="/">Home</a><a href="/help">Help</a>';
     }

     function page() {
          return state.user?.pages.find((p) => p.id === state.user.selected) || null;
     }

     function setUser(user) {
          state.user = user;
          $('#signin').hidden = true;
          $('#shell').hidden = false;
          const p = page();
          $('#who').innerHTML = `${p ? `<span class="badge fb">${esc(p.name)}</span>${p.ig ? `<span class="badge ig">@${esc(p.ig.username)}</span>` : ''}` : ''}<span class="muted">${esc(user.name)}</span>`;
          $('#need-page').hidden = !!p;
          renderPages();
          show(p ? state.view : 'settings');
     }

     function show(view) {
          state.view = view;
          $$('.side button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
          $$('[data-panel]').forEach((s) => (s.hidden = s.dataset.panel !== view));
          if (!page() && view !== 'settings' && view !== 'business') return;
          ({ inbox: loadConversations, comments: loadPosts, insights: loadInsights, business: loadBusiness, activity: loadEvents, settings: loadLive })[view]();
     }

     // ---------- inbox ----------
     const convRow = (c) => `<button data-id="${esc(c.id)}" data-to="${esc(c.contact.id)}" data-name="${esc(c.contact.name)}" aria-selected="${state.conv?.id === c.id}">
                         <div class="row" style="justify-content:space-between"><b>${esc(c.contact.name)}</b><span class="muted" style="font-size:12px">${when(c.updated)}</span></div>
                         <div class="muted" style="font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.last)}</div></button>`;

     async function loadConversations() {
          const list = $('#convs');
          const platform = state.platform;
          const current = () => state.platform === platform && state.view === 'inbox';
          list.innerHTML = '<p class="muted" style="padding:14px">Loading conversations…</p>';
          let recent = [];
          // Instagram's full list is slow on Meta's side: the latest threads come first, older ones follow.
          if (platform === 'instagram') {
               recent = await api('conversations', { params: { platform, recent: 1 } }).catch(() => []);
               if (!current()) return;
               if (recent.length) list.innerHTML = recent.map(convRow).join('') + '<p class="muted" style="padding:14px;font-size:14px">Loading older conversations…</p>';
          }
          try {
               const all = await api('conversations', { params: { platform } });
               if (!current()) return;
               const seen = new Set(recent.map((c) => c.id));
               const convs = [...recent, ...all.filter((c) => !seen.has(c.id))];
               list.innerHTML = convs.length
                    ? convs.map(convRow).join('')
                    : `<p class="muted" style="padding:14px">No ${platform === 'instagram' ? 'Instagram Direct' : 'Messenger'} conversations yet. Send a message to your ${platform === 'instagram' ? 'Instagram account' : 'Page'} to see it here.</p>`;
          } catch (e) {
               if (!current()) return;
               list.innerHTML = recent.length
                    ? recent.map(convRow).join('') + '<p class="muted" style="padding:14px;font-size:14px">Older conversations are not available right now.</p>'
                    : `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`;
          }
     }

     async function openConversation(btn) {
          state.conv = { id: btn.dataset.id, to: btn.dataset.to, name: btn.dataset.name };
          $$('#convs button').forEach((b) => b.setAttribute('aria-selected', b === btn));
          $('#thread-title').textContent = state.conv.name;
          $('#thread-badge').innerHTML = `<span class="badge ${state.platform === 'instagram' ? 'ig' : 'fb'}">${state.platform === 'instagram' ? 'Instagram' : 'Messenger'}</span>`;
          $('#reply').disabled = $('#send').disabled = false;
          await loadMessages();
     }

     async function loadMessages() {
          if (!state.conv) return;
          const box = $('#msgs');
          try {
               const msgs = await api('messages', { params: { id: state.conv.id } });
               box.innerHTML = msgs.map((m) => `<div class="bubble ${m.mine ? 'mine' : ''}">${esc(m.text)}<div style="font-size:11px;opacity:.7;margin-top:2px">${when(m.at)}</div></div>`).join('') || '<p class="muted">No messages.</p>';
               box.scrollTop = box.scrollHeight;
          } catch (e) {
               box.innerHTML = `<p class="notice error">${esc(e.message)}</p>`;
          }
     }

     async function sendReply(event) {
          event.preventDefault();
          const text = $('#reply').value.trim();
          if (!text || !state.conv) return;
          $('#send').disabled = true;
          try {
               await api('send', { method: 'POST', body: { recipient: state.conv.to, text, humanAgent: $('#human').checked } });
               $('#reply').value = '';
               toast('Reply sent');
               await loadMessages();
          } catch (e) {
               toast(e.message, true);
          } finally {
               $('#send').disabled = false;
          }
     }

     // ---------- comments ----------
     async function loadPosts() {
          const box = $('#posts');
          box.innerHTML = '<p class="muted" style="padding:16px">Loading…</p>';
          try {
               const posts = await api('posts', { params: { platform: state.network } });
               box.innerHTML = posts.length ? posts.map(renderPost).join('') : `<p class="muted" style="padding:16px">${state.network === 'instagram' && !page()?.ig ? 'No Instagram professional account is linked to this Page.' : 'No posts yet.'}</p>`;
          } catch (e) {
               box.innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`;
          }
     }

     function renderPost(p) {
          const comments = p.comments.map((c) => `
               <div class="comment ${c.hidden ? 'hidden' : ''}">
                    <div class="row" style="justify-content:space-between"><span><b>${esc(c.from)}</b> <span class="muted" style="font-size:12px">${when(c.at)}</span>${c.hidden ? ' <span class="badge warn">Hidden</span>' : ''}</span>
                    <button class="btn ghost small" data-hide="${esc(c.id)}" data-hidden="${c.hidden ? 0 : 1}">${c.hidden ? 'Show' : 'Hide'}</button><button class="btn ghost small" data-remove="${esc(c.id)}">Delete</button></div>
                    <div>${esc(c.text)}</div>
                    ${c.replies.map((r) => `<div class="muted" style="font-size:14px;margin-left:12px">↳ <b>${esc(r.from)}</b> ${esc(r.text)} <button class="btn ghost small" style="padding:2px 8px;font-size:12px" data-remove="${esc(r.id)}">Delete</button></div>`).join('')}
                    <form class="row" data-reply="${esc(c.id)}" style="margin-top:6px"><input type="text" placeholder="Reply publicly…" maxlength="2000" style="flex:1"><button class="btn small">Reply</button></form>
               </div>`).join('');
          return `<article class="post">
               ${p.image ? `<img src="${esc(p.image)}" alt="">` : '<div style="width:120px;height:120px;border-radius:10px;background:#e2e8f0"></div>'}
               <div><div class="row" style="justify-content:space-between"><span class="muted" style="font-size:13px">${when(p.at)}</span>${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener" style="font-size:13px">Open post</a>` : ''}</div>
               <p style="margin:4px 0 8px">${esc(p.text) || '<span class="muted">(no caption)</span>'}</p>
               ${comments || '<p class="muted" style="font-size:14px">No comments yet.</p>'}</div></article>`;
     }

     // ---------- insights ----------
     async function loadInsights() {
          const box = $('#insights');
          box.innerHTML = '<p class="muted">Loading…</p>';
          try {
               const data = await api('insights');
               const card = (title, value, note) => `<div class="card"><p class="muted" style="margin:0">${esc(title)}</p><div class="kpi">${value ?? '–'}</div><p>${note || ''}</p></div>`;
               const sum = (metrics, name) => metrics.find((m) => m.name === name)?.values.reduce((a, v) => a + (Number(v.value) || 0), 0);
               let html = card('Facebook followers', data.page?.followers?.toLocaleString('en-US'), esc(data.page?.name))
                    + card('Post engagements (28 days)', sum(data.page?.metrics || [], 'page_post_engagements')?.toLocaleString('en-US'), 'Reactions, comments, shares and clicks on Page posts');
               if (data.instagram) {
                    html += card('Instagram followers', data.instagram.followers?.toLocaleString('en-US'), '@' + esc(data.instagram.username))
                         + card('Instagram reach (28 days, daily total)', sum(data.instagram.metrics || [], 'reach')?.toLocaleString('en-US'), `${data.instagram.media} posts`);
               }
               box.innerHTML = html;
          } catch (e) {
               box.innerHTML = `<p class="notice error">${esc(e.message)}</p>`;
          }
     }

     // ---------- business ----------
     async function loadBusiness() {
          const box = $('#business');
          box.innerHTML = '<p class="muted">Loading…</p>';
          const assets = (title, rows) => `<div><p class="muted" style="margin:0 0 6px;font-weight:600">${title}</p>${
               rows === null ? '<p class="muted" style="margin:0">Not available with the current permissions.</p>'
               : rows.length ? rows.map((a) => `<div class="row" style="justify-content:space-between;border:1px solid var(--line);border-radius:10px;padding:9px 12px;margin-bottom:6px"><span><b>${esc(a.name)}</b><br><span class="muted" style="font-size:12px">ID ${esc(a.id)}</span></span>${a.connected ? '<span class="badge ok">Connected to Aurora</span>' : '<span class="badge warn">Not connected</span>'}</div>`).join('')
               : '<p class="muted" style="margin:0">None</p>'}</div>`;
          const status = { verified: ['ok', 'Verified business'], not_verified: ['warn', 'Not verified'], pending: ['warn', 'Verification pending'], rejected: ['warn', 'Not verified'], failed: ['warn', 'Not verified'] };
          try {
               const list = await api('business');
               box.innerHTML = list.length ? list.map((b) => {
                    const [tone, label] = status[b.verification] || ['warn', 'Verification unknown'];
                    return `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:12px"><div><h3 style="margin:0">${esc(b.name)}</h3><span class="muted" style="font-size:13px">Business ID ${esc(b.id)}</span></div><span class="badge ${tone}">${label}</span></div>
                    <div class="grid">${assets('Facebook Pages', b.pages)}${assets('Instagram accounts', b.instagram)}${b.clientPages?.length ? assets('Pages shared by clients', b.clientPages) : ''}</div></div>`;
               }).join('') + '<p class="muted" style="margin:0;font-size:14px">To connect another Page, open Settings and press “Change permissions”.</p>'
                    : '<p class="muted">No business was chosen when signing in.</p>';
          } catch (e) {
               box.innerHTML = `<p class="notice error">${esc(e.message)}</p>`;
          }
     }

     // ---------- activity ----------
     async function loadEvents() {
          const box = $('#events');
          try {
               const events = await api('events');
               box.innerHTML = events.length
                    ? events.map((e) => `<div style="padding:12px 16px;border-bottom:1px solid var(--line)"><span class="badge ${e.platform === 'instagram' ? 'ig' : 'fb'}">${esc(e.platform)} ${esc(e.type)}</span> <b>${esc(e.from || '')}</b> ${esc(e.text)} <span class="muted" style="font-size:12px">${when(e.at)}</span></div>`).join('')
                    : '<p class="muted" style="padding:16px">Nothing yet. Send a message or comment to your Page or Instagram account.</p>';
          } catch (e) {
               box.innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`;
          }
     }

     // ---------- settings ----------
     function showLive(live) {
          $('#live-status').textContent = live.on ? 'On' : 'Off';
          $('#live-status').className = `badge ${live.on ? 'ok' : 'warn'}`;
          $('#live-toggle').textContent = live.on ? 'Turn off live updates' : 'Turn on live updates';
          $('#live-toggle').dataset.on = live.on ? '1' : '0';
          $('#live-toggle').disabled = false;
          $('#live-fields').textContent = live.on ? `Subscribed to: ${live.fields.join(', ')}` : '';
     }

     async function loadLive() {
          $('#live-card').hidden = !page();
          if (!page()) return;
          try { showLive(await api('live')); } catch (e) { $('#live-status').textContent = 'Unknown'; $('#live-fields').textContent = e.message; }
     }

     function renderPages() {
          const box = $('#pages');
          const pages = state.user?.pages || [];
          box.innerHTML = pages.length
               ? pages.map((p) => `<div class="row" style="justify-content:space-between;border:1px solid var(--line);border-radius:10px;padding:10px 12px">
                    <span class="row">${p.picture ? `<img src="${esc(p.picture)}" alt="" width="36" height="36" style="border-radius:50%">` : ''}<span><b>${esc(p.name)}</b><br><span class="muted" style="font-size:13px">${p.ig ? 'Instagram: @' + esc(p.ig.username) : 'No Instagram account linked'}</span></span></span>
                    ${p.id === state.user.selected ? '<span class="badge ok">Managing</span>' : `<button class="btn small" data-use="${esc(p.id)}">Use this Page</button>`}</div>`).join('')
               : '<p class="muted">No Pages were shared. Press “Change permissions” and select at least one Page.</p>';
     }

     // ---------- events ----------
     document.addEventListener('click', async (event) => {
          const t = event.target.closest('button, a');
          if (!t) return;
          if (t.matches('.side button')) return show(t.dataset.view);
          if (t.dataset.go) { event.preventDefault(); return show(t.dataset.go); }
          if (t.dataset.platform) {
               state.platform = t.dataset.platform; state.conv = null;
               $$('[data-platform]').forEach((b) => b.setAttribute('aria-pressed', b === t));
               $('#msgs').innerHTML = ''; $('#thread-title').textContent = 'Select a conversation'; $('#thread-badge').innerHTML = '';
               $('#reply').disabled = $('#send').disabled = true;
               return loadConversations();
          }
          if (t.dataset.network) {
               state.network = t.dataset.network;
               $$('[data-network]').forEach((b) => b.setAttribute('aria-pressed', b === t));
               return loadPosts();
          }
          if (t.closest('#convs')) return openConversation(t);
          if (t.dataset.hide) {
               try {
                    await api('hide', { method: 'POST', body: { id: t.dataset.hide, hidden: t.dataset.hidden === '1', platform: state.network } });
                    toast(t.dataset.hidden === '1' ? 'Comment hidden' : 'Comment shown again');
                    return loadPosts();
               } catch (e) { return toast(e.message, true); }
          }
          if (t.dataset.remove) {
               if (!confirm('Delete this comment? This cannot be undone.')) return;
               try { await api('remove', { method: 'POST', body: { id: t.dataset.remove } }); toast('Comment deleted'); return loadPosts(); } catch (e) { return toast(e.message, true); }
          }
          if (t.dataset.use) {
               try { setUser(await api('select', { method: 'POST', body: { pageId: t.dataset.use } })); toast('Page selected'); } catch (e) { toast(e.message, true); }
               return;
          }
          if (t.id === 'fb-login' || t.id === 'relogin') return login();
          if (t.id === 'live-toggle') {
               const on = t.dataset.on !== '1';
               t.disabled = true;
               try { showLive(await api('setLive', { method: 'POST', body: { on } })); toast(on ? 'Live updates are on' : 'Live updates are off'); } catch (e) { t.disabled = false; toast(e.message, true); }
               return;
          }
          if (t.id === 'refresh-pages') { try { setUser(await api('refreshPages', { method: 'POST' })); toast('Page list refreshed'); } catch (e) { toast(e.message, true); } return; }
          if (t.id === 'logout') { await api('logout', { method: 'POST' }).catch(() => {}); return showSignIn(); }
          if (t.id === 'delete-data') {
               if (!confirm('Delete everything Aurora AI Agent stores for you? You will be signed out.')) return;
               try { await api('deleteData', { method: 'POST' }); toast('Your data was deleted'); showSignIn(); } catch (e) { toast(e.message, true); }
          }
     });

     document.addEventListener('submit', async (event) => {
          const form = event.target;
          if (form.id === 'composer') return sendReply(event);
          if (form.dataset.reply) {
               event.preventDefault();
               const input = $('input', form);
               if (!input.value.trim()) return;
               try {
                    await api('reply', { method: 'POST', body: { id: form.dataset.reply, text: input.value.trim(), platform: state.network } });
                    toast('Reply posted');
                    loadPosts();
               } catch (e) { toast(e.message, true); }
          }
     });

     // New messages appear without reloading: the open thread and list refresh every 15 seconds.
     setInterval(() => {
          if (!state.user || !page() || document.hidden) return;
          if (state.view === 'inbox') { loadMessages(); }
          if (state.view === 'activity') loadEvents();
     }, 15000);

     (async () => {
          try {
               state.config = await api('config');
          } catch (e) {
               $('#login-error').textContent = e.message;
               $('#login-error').hidden = false;
          }
          try {
               setUser(await api('me'));
          } catch {
               showSignIn();
          }
          if (state.config) {
               await loadSdk(state.config);
               $('#fb-login').disabled = false;
          }
     })();
})();
