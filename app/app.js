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
          const options = state.config.configId ? { config_id: state.config.configId } : { scope: 'pages_show_list,pages_messaging,pages_manage_metadata,pages_read_engagement,pages_read_user_content,pages_manage_engagement,read_insights,instagram_basic,instagram_manage_messages,instagram_manage_comments,instagram_manage_insights,business_management,pages_manage_posts,instagram_content_publish,pages_manage_ads,leads_retrieval,ads_read,ads_management' };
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
          $('#th-status').textContent = user.threads ? '@' + user.threads.username : 'Not connected';
          $('#th-status').className = `badge ${user.threads ? 'ok' : 'warn'}`;
          $('#th-connect').textContent = user.threads ? 'Reconnect Threads' : 'Connect Threads';
          $('#th-disconnect').hidden = !user.threads;
          $('#pub-th').disabled = !user.threads;
          $('#tt-status').textContent = user.tiktok ? '@' + (user.tiktok.username || user.tiktok.name) : 'Not connected';
          $('#tt-status').className = `badge ${user.tiktok ? 'ok' : 'warn'}`;
          $('#tt-connect').textContent = user.tiktok ? 'Reconnect TikTok' : 'Continue with TikTok';
          $('#tt-disconnect').hidden = !user.tiktok;
          show(p ? state.view : 'settings');
     }

     function show(view) {
          state.view = view;
          $$('.side button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
          $$('[data-panel]').forEach((s) => (s.hidden = s.dataset.panel !== view));
          if (!page() && view !== 'settings' && view !== 'business') return;
          ({ inbox: loadConversations, publish: loadPublish, threads: loadThreads, linkedin: loadLinkedin, tiktok: loadTiktok, leads: loadForms, ads: loadAds, comments: loadPosts, insights: loadInsights, business: loadBusiness, activity: loadEvents, settings: loadLive })[view]();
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


     // ---------- publish ----------
     // The chosen photo is resized to a JPEG under ~700 KB in the browser, then kept by Aurora for a day so Meta can fetch it.
     function toJpeg(file) {
          return new Promise((resolve, reject) => {
               const img = new Image();
               img.onload = () => {
                    let size = 1440;
                    for (let q = 0.86; ; q -= 0.08) {
                         const scale = Math.min(1, size / Math.max(img.width, img.height));
                         const c = document.createElement('canvas');
                         c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
                         c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                         const data = c.toDataURL('image/jpeg', q).split(',')[1];
                         if (data.length < 950000 || q < 0.5) return resolve(data);
                         if (q < 0.62) size = 1080;
                    }
               };
               img.onerror = () => reject(new Error('This file is not an image.'));
               img.src = URL.createObjectURL(file);
          });
     }

     async function loadPublish() {
          $('#pub-ig').disabled = !page()?.ig;
          if (!page()?.ig) { $('#pub-ig').checked = false; $('#pub-quota').textContent = 'No Instagram account linked to this Page.'; return; }
          try {
               const q = await api('publishLimit');
               $('#pub-quota').textContent = q && q.total ? `Instagram: ${q.used} of ${q.total} posts used in the last 24 hours` : '';
          } catch (e) { $('#pub-quota').textContent = ''; }
     }

     async function publish(event) {
          event.preventDefault();
          const targets = [$('#pub-fb').checked && 'facebook', $('#pub-ig').checked && 'instagram', $('#pub-th').checked && 'threads'].filter(Boolean);
          const btn = $('#pub-go');
          btn.disabled = true; btn.textContent = 'Publishing…';
          try {
               let image = $('#pub-url').value.trim();
               const file = $('#pub-file').files[0];
               if (file) image = (await api('upload', { method: 'POST', body: { data: await toJpeg(file) } })).url;
               const out = await api('publish', { method: 'POST', body: { text: $('#pub-text').value, image, targets } });
               $('#pub-result').innerHTML = `<p class="notice">Published. ${out.facebook ? `<a href="${esc(out.facebook.link || '#')}" target="_blank" rel="noopener">See it on Facebook</a> ` : ''}${out.instagram ? `<a href="${esc(out.instagram.link || '#')}" target="_blank" rel="noopener">See it on Instagram</a> ` : ''}${out.threads ? `<a href="${esc(out.threads.link || '#')}" target="_blank" rel="noopener">See it on Threads</a>` : ''}</p>`;
               toast('Post published');
               $('#publish-form').reset(); $('#pub-preview').hidden = true;
               loadPublish();
          } catch (e) {
               toast(e.message, true);
          } finally {
               btn.disabled = false; btn.textContent = 'Publish now';
          }
     }


     // ---------- TikTok ----------
     const num = (v) => (v === undefined || v === null ? '–' : Number(v).toLocaleString('en-US'));
     async function loadTiktok() {
          const connected = !!state.user?.tiktok;
          $('#tt-need').hidden = connected;
          $('#tt-body').hidden = !connected;
          $('#tt-who').textContent = connected ? '@' + (state.user.tiktok.username || state.user.tiktok.name) : '';
          if (!connected) return;
          const card = (title, value) => `<div class="card"><p class="muted" style="margin:0">${esc(title)}</p><div class="kpi">${value}</div></div>`;
          api('tiktokProfile').then((u) => {
               $('#tt-profile').innerHTML = `<div class="row" style="gap:14px">${u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="" width="64" height="64" style="border-radius:50%">` : ''}<div><b style="font-size:18px">${esc(u.display_name)}</b>${u.is_verified ? ' <span class="badge ok">Verified</span>' : ''}<br><span class="muted">@${esc(u.username)}</span>${u.bio_description ? `<p style="margin:6px 0 0;white-space:pre-line">${esc(u.bio_description)}</p>` : ''}${u.profile_deep_link ? `<p style="margin:6px 0 0"><a href="${esc(u.profile_deep_link)}" target="_blank" rel="noopener">Open profile on TikTok</a></p>` : ''}</div></div>`;
               $('#tt-stats').innerHTML = card('Followers', num(u.follower_count)) + card('Following', num(u.following_count)) + card('Likes', num(u.likes_count)) + card('Videos', num(u.video_count));
          }).catch((e) => { $('#tt-profile').innerHTML = `<p class="notice error">${esc(e.message)}</p>`; $('#tt-stats').innerHTML = ''; });
          $('#tt-videos').innerHTML = '<p class="muted" style="padding:16px">Loading…</p>';
          loadTiktokVideos();
     }
     async function loadTiktokVideos(cursor) {
          try {
               const d = await api('tiktokVideos', { params: cursor ? { cursor } : {} });
               const rows = d.videos.map((v) => `<article class="item" style="display:flex;gap:12px;align-items:flex-start">${v.cover_image_url ? `<img src="${esc(v.cover_image_url)}" alt="" width="72" style="border-radius:8px;aspect-ratio:9/16;object-fit:cover">` : ''}<div style="flex:1"><div class="row" style="justify-content:space-between"><span class="muted" style="font-size:13px">${when(v.create_time * 1000)}${v.duration ? ` · ${v.duration}s` : ''}</span>${v.share_url ? `<a href="${esc(v.share_url)}" target="_blank" rel="noopener" style="font-size:13px">Open on TikTok</a>` : ''}</div><div style="margin:4px 0">${esc(v.title || v.video_description || '(no caption)')}</div><div class="row muted" style="font-size:14px;gap:14px"><span>▶ ${num(v.view_count)} views</span><span>♥ ${num(v.like_count)} likes</span><span>💬 ${num(v.comment_count)} comments</span><span>↗ ${num(v.share_count)} shares</span></div></div></article>`).join('');
               if (!cursor) $('#tt-videos').innerHTML = rows || '<p class="muted" style="padding:16px">No public videos yet.</p>';
               else $('#tt-videos').insertAdjacentHTML('beforeend', rows);
               $('#tt-more').hidden = !d.more;
               $('#tt-more').dataset.cursor = d.cursor || '';
          } catch (e) { $('#tt-videos').innerHTML = `<p class="notice error">${esc(e.message)}</p>`; }
     }
     function pickTiktokVideo() {
          const file = $('#tt-file').files[0];
          const video = $('#tt-preview');
          $('#tt-result').innerHTML = '';
          if (!file) { video.hidden = true; video.removeAttribute('src'); $('#tt-send').disabled = true; $('#tt-meta').textContent = ''; return; }
          video.src = URL.createObjectURL(file);
          video.hidden = false;
          video.onloadedmetadata = () => {
               const tooLong = video.duration > 600;
               const tooBig = file.size > 1024 * 1048576;
               $('#tt-meta').textContent = `${file.name} · ${(file.size / 1048576).toFixed(1)} MB · ${Math.round(video.duration)} s${tooLong ? ' · longer than 10 minutes, TikTok will not accept it' : ''}${tooBig ? ' · larger than 1 GB' : ''}`;
               $('#tt-send').disabled = tooLong || tooBig;
          };
     }
     async function sendTiktokVideo(event) {
          event.preventDefault();
          const file = $('#tt-file').files[0];
          if (!file) return;
          const btn = $('#tt-send');
          btn.disabled = true;
          const say = (html) => { $('#tt-result').innerHTML = html; };
          try {
               say('<p class="muted">Uploading your video…</p>');
               const { pathname, clientToken } = await api('tiktokUploadToken', { method: 'POST', body: { name: file.name } });
               const { put } = await import('https://esm.sh/@vercel/blob@2.9.0');
               const blob = await put(pathname, file, { access: 'public', token: clientToken, contentType: file.type || 'video/mp4', multipart: file.size > 50 * 1048576 });
               say('<p class="muted">Sending to TikTok…</p>');
               const { id } = await api('tiktokSend', { method: 'POST', body: { url: blob.url } });
               for (let i = 0; i < 40; i++) {
                    const st = await api('tiktokStatus', { method: 'POST', body: { id } });
                    if (st.status === 'SEND_TO_USER_INBOX' || st.status === 'PUBLISH_COMPLETE') {
                         say('<p class="notice">Sent. Open the TikTok app: a notification in your inbox lets you finish the video (sound, caption, who can see it) and post it. After you post, it can take a few minutes to appear on your profile.</p>');
                         $('#tt-file').value = '';
                         $('#tt-preview').hidden = true; $('#tt-meta').textContent = '';
                         return;
                    }
                    if (st.status === 'FAILED') throw new Error(`TikTok could not take the video${st.reason ? ` (${st.reason})` : ''}.`);
                    say(`<p class="muted">TikTok is receiving the video… (${esc(st.status || 'processing')})</p>`);
                    await new Promise((r) => setTimeout(r, 3000));
               }
               say('<p class="notice">TikTok is still processing the video. Check your TikTok inbox in a few minutes.</p>');
          } catch (e) {
               say(`<p class="notice error">${esc(e.message)}</p>`);
               btn.disabled = false;
          }
     }

     // ---------- threads ----------
     async function loadThreads() {
          const connected = !!state.user?.threads;
          $('#th-need').hidden = connected;
          $('#th-who').textContent = connected ? '@' + state.user.threads.username : '';
          if (!connected) { $('#th-insights').innerHTML = $('#th-posts').innerHTML = $('#th-mentions').innerHTML = ''; return; }
          const card = (title, value) => `<div class="card"><p class="muted" style="margin:0">${esc(title)}</p><div class="kpi">${value ?? '–'}</div></div>`;
          api('threadsInsights').then((d) => {
               $('#th-insights').innerHTML = card('Followers', d.followers_count) + card('Views (28 days)', d.views) + card('Likes (28 days)', d.likes) + card('Replies (28 days)', d.replies);
          }).catch((e) => { $('#th-insights').innerHTML = `<p class="notice error">${esc(e.message)}</p>`; });
          $('#th-posts').innerHTML = '<p class="muted" style="padding:16px">Loading…</p>';
          api('threadsPosts').then((posts) => {
               $('#th-posts').innerHTML = posts.length ? posts.map((p) => `<article class="post">
                    ${p.image ? `<img src="${esc(p.image)}" alt="">` : '<div style="width:120px;height:120px;border-radius:10px;background:#e2e8f0"></div>'}
                    <div><div class="row" style="justify-content:space-between"><span class="muted" style="font-size:13px">${when(p.at)}</span><span class="row">${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener" style="font-size:13px">Open on Threads</a>` : ''}<button class="btn ghost small" data-thdel="${esc(p.id)}">Delete thread</button></span></div>
                    <p style="margin:4px 0 8px">${esc(p.text) || '<span class="muted">(no text)</span>'}</p>
                    ${p.replies.map((r) => `<div class="comment ${r.hidden ? 'hidden' : ''}"><div class="row" style="justify-content:space-between"><span><b>${esc(r.from)}</b> <span class="muted" style="font-size:12px">${when(r.at)}</span>${r.hidden ? ' <span class="badge warn">Hidden</span>' : ''}</span><span class="row">${r.from === state.user.threads.username ? `<button class="btn ghost small" data-thdel="${esc(r.id)}">Delete</button>` : `<button class="btn ghost small" data-thhide="${esc(r.id)}" data-hidden="${r.hidden ? 0 : 1}">${r.hidden ? 'Show' : 'Hide'}</button>`}</span></div><div>${esc(r.text)}</div></div>`).join('') || '<p class="muted" style="font-size:14px">No replies yet.</p>'}
                    <form class="row" data-threply="${esc(p.id)}" style="margin-top:6px"><input type="text" placeholder="Reply on Threads…" maxlength="500" style="flex:1"><button class="btn small">Reply</button></form></div></article>`).join('')
                    : '<p class="muted" style="padding:16px">No threads yet. Publish one from Publish.</p>';
          }).catch((e) => { $('#th-posts').innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`; });
          api('threadsMentions').then((list) => {
               $('#th-mentions').innerHTML = list.length ? list.map((m) => `<div style="padding:12px 16px;border-bottom:1px solid var(--line)"><b>@${esc(m.from)}</b> ${esc(m.text)} <span class="muted" style="font-size:12px">${when(m.at)}</span> ${m.link ? `<a href="${esc(m.link)}" target="_blank" rel="noopener" style="font-size:13px">Open</a>` : ''}</div>`).join('')
                    : '<p class="muted" style="padding:16px">Nobody has mentioned this profile yet.</p>';
          }).catch((e) => { $('#th-mentions').innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`; });
     }

     // ---------- linkedin ----------
     async function loadLinkedin() {
          const select = $('#li-page'), note = $('#li-note');
          note.innerHTML = '<p class="muted">Loading…</p>'; $('#li-body').hidden = true;
          try {
               const r = await api('linkedinPages', { params: { page: select.value } });
               $('#li-connect').hidden = r.connected; $('#li-disconnect').hidden = !r.connected; select.hidden = !r.connected || !r.pages?.length;
               if (!r.connected) { note.innerHTML = ''; return; }
               select.innerHTML = r.pages.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
               if (!r.page) { note.innerHTML = '<p class="muted">Your LinkedIn account administers no company Page yet.</p>'; return; }
               select.value = r.page.id; note.innerHTML = ''; $('#li-body').hidden = false;
               const p = r.page, card = (title, value, sub) => `<div class="card"><p class="muted" style="margin:0">${esc(title)}</p><div class="kpi">${value ?? '–'}</div><p>${sub || ''}</p></div>`;
               const n = (v) => (v === null || v === undefined ? '–' : Number(v).toLocaleString('id-ID'));
               $('#li-stats').innerHTML = card('Followers', n(p.followers)) + card('Impressions', n(p.impressions), 'All posts') + card('Clicks', n(p.clicks)) + card('Reactions · comments', `${n(p.reactions)} · ${n(p.comments)}`, p.engagement ? `Engagement ${(p.engagement * 100).toFixed(1)}%` : '');
               loadLinkedinPosts();
          } catch (e) { note.innerHTML = `<p class="notice error">${esc(e.message)}</p>`; }
     }
     async function loadLinkedinPosts() {
          const box = $('#li-posts');
          box.innerHTML = '<p class="muted" style="padding:16px">Loading…</p>';
          try {
               const posts = await api('linkedinPosts', { params: { page: $('#li-page').value } });
               box.innerHTML = posts.length ? posts.map((p) => `<article style="padding:14px 16px;border-bottom:1px solid var(--line)">
                    <div class="row" style="justify-content:space-between"><span class="muted" style="font-size:13px">${when(p.at)}</span><span class="row"><a href="${esc(p.link)}" target="_blank" rel="noopener" style="font-size:13px">Open on LinkedIn</a><button class="btn ghost small" data-lidel="${esc(p.id)}">Delete post</button></span></div>
                    <p style="margin:4px 0 8px;white-space:pre-wrap">${esc(p.text) || '<span class="muted">(no text)</span>'}</p>
                    ${p.comments.map((c) => `<div class="comment"><b>${c.mine ? 'Your Page' : 'LinkedIn member'}</b> <span class="muted" style="font-size:12px">${when(c.at)}</span><div>${esc(c.text)}</div></div>`).join('') || '<p class="muted" style="font-size:14px">No comments yet.</p>'}
                    <form class="row" data-lireply="${esc(p.id)}" style="margin-top:6px"><input type="text" placeholder="Reply as the Page…" maxlength="1250" style="flex:1"><button class="btn small">Reply</button></form></article>`).join('')
                    : '<p class="muted" style="padding:16px">No posts on this Page yet.</p>';
          } catch (e) { box.innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`; }
     }

     // ---------- leads ----------
     async function loadForms() {
          const box = $('#forms');
          box.innerHTML = '<p class="muted" style="padding:16px">Loading…</p>';
          try {
               const forms = await api('leadForms');
               box.innerHTML = forms.length
                    ? forms.map((f) => `<button class="btn ghost" style="display:block;width:100%;text-align:left;border:0;border-bottom:1px solid var(--line);border-radius:0;padding:12px 16px" data-form="${esc(f.id)}"><b>${esc(f.name)}</b><br><span class="muted" style="font-size:13px">${esc(f.status)}${f.count !== null ? ` · ${f.count} leads` : ''}</span></button>`).join('')
                    : '<p class="muted" style="padding:16px">This Page has no Lead Ads forms yet. Create one in Meta Business Suite › Instant forms.</p>';
          } catch (e) {
               box.innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`;
          }
     }

     async function loadLeads(form) {
          const box = $('#leads');
          box.innerHTML = '<p class="muted" style="padding:16px">Loading…</p>';
          try {
               const leads = await api('leads', { params: { form } });
               box.innerHTML = leads.length
                    ? leads.map((l) => `<div style="padding:12px 16px;border-bottom:1px solid var(--line)"><div class="row" style="justify-content:space-between"><b>${esc(l.fields.find((f) => /name/i.test(f.name))?.value || 'Lead')}</b><span class="muted" style="font-size:12px">${when(l.at)}${l.organic ? ' · organic' : l.ad ? ' · ' + esc(l.ad) : ''}</span></div>${l.fields.map((f) => `<div style="font-size:14px"><span class="muted">${esc(f.name)}:</span> ${esc(f.value)}</div>`).join('')}</div>`).join('')
                    : '<p class="muted" style="padding:16px">No leads in this form yet.</p>';
          } catch (e) {
               box.innerHTML = `<p class="notice error" style="margin:12px">${esc(e.message)}</p>`;
          }
     }

     // ---------- ads ----------
     state.adDays = 28;
     const money = (v, currency) => (v === null || v === undefined ? '–' : Number(v).toLocaleString('id-ID', { style: 'currency', currency: currency || 'IDR', maximumFractionDigits: 0 }));
     const count = (v) => Number(v || 0).toLocaleString('id-ID');
     async function loadAds() {
          const select = $('#ad-account');
          if (!select.options.length) {
               $('#ad-total').innerHTML = '<p class="muted">Loading…</p>';
               try {
                    const accounts = await api('adAccounts');
                    if (!accounts.length) { $('#ad-total').innerHTML = '<p class="muted">No ad account was shared with Aurora. Open Settings, press “Change permissions” and select your ad account.</p>'; $('#ad-campaigns').innerHTML = ''; return; }
                    select.innerHTML = accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.business ? ' · ' + esc(a.business) : ''}${a.active ? '' : ' (inactive)'}</option>`).join('');
               } catch (e) { $('#ad-total').innerHTML = `<p class="notice error">${esc(e.message)}</p>`; $('#ad-campaigns').innerHTML = ''; return loadGoogleAds(); }
          }
          return loadAdReport();
     }
     async function loadAdReport() {
          const account = $('#ad-account').value;
          $$('[data-addays]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.addays) === state.adDays)));
          $('#ad-total').innerHTML = '<p class="muted">Loading…</p>'; $('#ad-campaigns').innerHTML = '';
          try {
               const r = await api('adReport', { params: { account, days: state.adDays } });
               const cur = r.account.currency, t = r.total;
               state.adCurrency = cur;
               const card = (title, value, note) => `<div class="card"><p class="muted" style="margin:0">${esc(title)}</p><div class="kpi">${value}</div><p>${note || ''}</p></div>`;
               $('#ad-total').innerHTML = card('Spent', money(t.spend, cur), `Last ${r.days} days`)
                    + card('People reached', count(t.reach), `${count(t.impressions)} impressions`)
                    + card('Link clicks', count(t.clicks), t.clicks ? `${money(t.spend / t.clicks, cur)} per click` : '')
                    + card('WhatsApp / Messenger chats', count(t.chats), t.chats ? `${money(t.spend / t.chats, cur)} per chat` : 'From click-to-message ads')
                    + card('Leads · orders started', `${count(t.leads)} · ${count(t.checkouts)}`, t.roas ? `ROAS ${t.roas.toFixed(2)}×` : 'Instant forms · orders sent from the website');
               $('#ad-campaigns').innerHTML = r.campaigns.length ? `<table style="width:100%;border-collapse:collapse;font-size:14px"><tr style="text-align:left"><th style="padding:10px 16px">Campaign</th><th>Delivery</th><th>Spent</th><th>Clicks</th><th>Chats</th><th>Leads</th><th>Daily budget</th><th></th></tr>${r.campaigns.map((c) => `<tr style="border-top:1px solid var(--line)"><td style="padding:10px 16px"><b>${esc(c.name)}</b><br><span class="muted" style="font-size:12px">${esc((c.objective || '').replace('OUTCOME_', '').toLowerCase())}</span></td>
                    <td><span class="badge ${c.delivery === 'ACTIVE' ? 'ok' : 'warn'}">${esc(c.delivery.toLowerCase().replace(/_/g, ' '))}</span></td><td>${money(c.results.spend, cur)}</td><td>${count(c.results.clicks)}</td><td>${count(c.results.chats)}</td><td>${count(c.results.leads)}</td>
                    <td>${c.dailyBudget !== null ? `<form class="row" data-adbudget="${esc(c.id)}"><input type="number" min="1" step="1000" value="${c.dailyBudget}" aria-label="Daily budget for ${esc(c.name)}" style="width:110px"><button class="btn small ghost">Save</button></form>` : '<span class="muted" style="font-size:12px">per ad set</span>'}</td>
                    <td style="padding-right:16px">${c.status === 'ARCHIVED' || c.status === 'DELETED' ? '' : `<button class="btn small ${c.status === 'ACTIVE' ? 'ghost' : ''}" data-adstatus="${esc(c.id)}" data-to="${c.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'}">${c.status === 'ACTIVE' ? 'Pause' : 'Resume'}</button>`}</td></tr>`).join('')}</table>`
                    : '<p class="muted" style="padding:16px">No campaigns in this ad account yet.</p>';
          } catch (e) { $('#ad-total').innerHTML = `<p class="notice error">${esc(e.message)}</p>`; }
          return loadGoogleAds();
     }
     async function loadGoogleAds() {
          const select = $('#gads-account'), total = $('#gads-total'), list = $('#gads-campaigns');
          total.innerHTML = '<p class="muted">Loading…</p>'; list.hidden = true;
          try {
               const r = await api('googleAdsReport', { params: { customer: select.value, days: state.adDays } });
               $('#gads-connect').hidden = r.connected; $('#gads-disconnect').hidden = !r.connected; select.hidden = !r.connected || !r.accounts?.length;
               if (!r.connected) { total.innerHTML = r.error ? `<p class="notice error">${esc(r.error)}</p>` : ''; return; }
               select.innerHTML = r.accounts.map((a) => `<option value="${esc(a.id)}" ${a.manager ? 'disabled' : ''}>${esc(a.name)} · ${esc(a.id.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3'))}${a.manager ? ' (manager)' : a.status && a.status !== 'ENABLED' ? ` (${esc(a.status.toLowerCase())})` : ''}</option>`).join('');
               if (!r.report) { total.innerHTML = '<p class="muted">No Google Ads account with campaigns yet. Link a client account to the manager account in Google Ads.</p>'; return; }
               select.value = r.report.account.id;
               if (r.report.error) { total.innerHTML = `<p class="notice error">${esc(r.report.error)}</p>`; return; }
               const cur = r.report.account.currency, t = r.report.total;
               const card = (title, value, note) => `<div class="card"><p class="muted" style="margin:0">${esc(title)}</p><div class="kpi">${value}</div><p>${note || ''}</p></div>`;
               total.innerHTML = card('Spent', money(t.cost, cur), `Last ${r.report.days} days`)
                    + card('Impressions', count(t.impressions), '')
                    + card('Clicks', count(t.clicks), t.clicks ? `${money(t.cost / t.clicks, cur)} per click` : '')
                    + card('Conversions', count(Math.round(t.conversions)), t.conversions ? `${money(t.cost / t.conversions, cur)} each${t.value ? ` · ROAS ${(t.value / t.cost).toFixed(2)}×` : ''}` : '');
               list.hidden = false;
               list.innerHTML = r.report.campaigns.length ? `<table style="width:100%;border-collapse:collapse;font-size:14px"><tr style="text-align:left"><th style="padding:10px 16px">Campaign</th><th>Status</th><th>Spent</th><th>Clicks</th><th>Conversions</th></tr>${r.report.campaigns.map((c) => `<tr style="border-top:1px solid var(--line)"><td style="padding:10px 16px"><b>${esc(c.name)}</b></td><td><span class="badge ${c.status === 'ENABLED' ? 'ok' : 'warn'}">${esc(String(c.status).toLowerCase())}</span></td><td>${money(c.cost, cur)}</td><td>${count(c.clicks)}</td><td>${count(Math.round(c.conversions))}</td></tr>`).join('')}</table>`
                    : '<p class="muted" style="padding:16px">No campaigns ran in this period.</p>';
          } catch (e) { total.innerHTML = `<p class="notice error">${esc(e.message)}</p>`; }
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
               <div><div class="row" style="justify-content:space-between"><span class="muted" style="font-size:13px">${when(p.at)}</span><span class="row">${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener" style="font-size:13px">Open post</a>` : ''}${state.network === 'facebook' ? `<button class="btn ghost small" data-delpost="${esc(p.id)}">Delete post</button>` : ''}</span></div>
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
          if (t.dataset.thhide) {
               try { await api('threadsHide', { method: 'POST', body: { id: t.dataset.thhide, hidden: t.dataset.hidden === '1' } }); toast(t.dataset.hidden === '1' ? 'Reply hidden' : 'Reply shown again'); return loadThreads(); } catch (e) { return toast(e.message, true); }
          }
          if (t.dataset.thdel) {
               if (!confirm('Delete this from your Threads profile? This cannot be undone.')) return;
               try { await api('threadsRemove', { method: 'POST', body: { id: t.dataset.thdel } }); toast('Thread deleted'); return loadThreads(); } catch (e) { return toast(e.message, true); }
          }
          if (t.id === 'tt-disconnect') {
               if (!confirm('Disconnect TikTok? Aurora removes its access at TikTok and forgets this account.')) return;
               try {
                    const result = await api('tiktokDisconnect', { method: 'POST' });
                    setUser(result);
                    if (result.revokePending) alert('Disconnected locally. Please remove Aurora from connected apps in TikTok to confirm revocation.');
                    else toast('TikTok disconnected');
               } catch (e) { toast(e.message, true); }
               return;
          }
          if (t.id === 'tt-more') return loadTiktokVideos(t.dataset.cursor);
          if (t.id === 'th-disconnect') { try { setUser(await api('threadsDisconnect', { method: 'POST' })); toast('Threads disconnected'); } catch (e) { toast(e.message, true); } return; }
          if (t.id === 'li-disconnect') { if (!confirm('Disconnect LinkedIn from Aurora?')) return; try { await api('linkedinDisconnect', { method: 'POST' }); $('#li-page').innerHTML = ''; toast('LinkedIn disconnected'); return loadLinkedin(); } catch (e) { return toast(e.message, true); } }
          if (t.dataset.lidel) { if (!confirm('Delete this post from LinkedIn?')) return; try { await api('linkedinDeletePost', { method: 'POST', body: { post: t.dataset.lidel } }); toast('Post deleted'); return loadLinkedinPosts(); } catch (e) { return toast(e.message, true); } }
          if (t.id === 'gads-disconnect') { if (!confirm('Disconnect Google Ads from Aurora?')) return; try { await api('googleAdsDisconnect', { method: 'POST' }); $('#gads-account').innerHTML = ''; toast('Google Ads disconnected'); return loadGoogleAds(); } catch (e) { return toast(e.message, true); } }
          if (t.dataset.addays) { state.adDays = Number(t.dataset.addays); return loadAdReport(); }
          if (t.dataset.adstatus) {
               if (t.dataset.to === 'ACTIVE' && !confirm('Resume this campaign? It will start spending again.')) return;
               try { await api('adStatus', { method: 'POST', body: { id: t.dataset.adstatus, status: t.dataset.to } }); toast(t.dataset.to === 'ACTIVE' ? 'Campaign resumed' : 'Campaign paused'); return loadAdReport(); } catch (e) { return toast(e.message, true); }
          }
          if (t.dataset.form) { $$('[data-form]').forEach((b) => (b.style.background = b === t ? 'var(--line)' : '')); return loadLeads(t.dataset.form); }
          if (t.dataset.delpost) {
               if (!confirm('Delete this post from your Facebook Page? This cannot be undone.')) return;
               try { await api('deletePost', { method: 'POST', body: { id: t.dataset.delpost } }); toast('Post deleted'); return loadPosts(); } catch (e) { return toast(e.message, true); }
          }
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
          if (form.dataset.adbudget) {
               event.preventDefault();
               const value = Number(form.querySelector('input').value);
               if (!confirm(`Change the daily budget to ${money(value, state.adCurrency)}?`)) return;
               try { await api('adBudget', { method: 'POST', body: { id: form.dataset.adbudget, dailyBudget: value } }); toast('Daily budget saved'); return loadAdReport(); } catch (e) { return toast(e.message, true); }
          }
          if (form.id === 'publish-form') return publish(event);
          if (form.id === 'tt-form') return sendTiktokVideo(event);
          if (form.id === 'li-form') {
               event.preventDefault();
               const text = $('#li-text').value.trim();
               if (!text) return toast('Write something first', true);
               if (!confirm('Publish this post on LinkedIn as the Page?')) return;
               const button = $('#li-send'); button.disabled = true;
               try {
                    const file = $('#li-file').files[0];
                    const image = file ? (await api('upload', { method: 'POST', body: { data: await toJpeg(file) } })).url : '';
                    await api('linkedinPublish', { method: 'POST', body: { page: $('#li-page').value, text, image } });
                    $('#li-text').value = ''; $('#li-file').value = ''; toast('Posted on LinkedIn'); loadLinkedinPosts();
               } catch (e) { toast(e.message, true); } finally { button.disabled = false; }
               return;
          }
          if (form.dataset.lireply) {
               event.preventDefault();
               const input = form.querySelector('input');
               if (!input.value.trim()) return;
               try { await api('linkedinComment', { method: 'POST', body: { page: $('#li-page').value, post: form.dataset.lireply, text: input.value } }); input.value = ''; toast('Reply posted'); return loadLinkedinPosts(); } catch (e) { return toast(e.message, true); }
          }
          if (form.dataset.threply) {
               event.preventDefault();
               const input = $('input', form);
               if (!input.value.trim()) return;
               try { await api('threadsReply', { method: 'POST', body: { id: form.dataset.threply, text: input.value.trim() } }); toast('Reply posted on Threads'); return loadThreads(); } catch (e) { return toast(e.message, true); }
          }
          if (form.id === 'form-new') {
               event.preventDefault();
               try { await api('createLeadForm', { method: 'POST', body: { name: $('#form-name').value, privacy: $('#form-privacy').value } }); toast('Form created'); form.reset(); return loadForms(); } catch (e) { return toast(e.message, true); }
          }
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

     document.addEventListener('change', (event) => {
          if (event.target.id === 'ad-account') return loadAdReport();
          if (event.target.id === 'gads-account') return loadGoogleAds();
          if (event.target.id === 'li-page') return loadLinkedin();
          if (event.target.id === 'pub-file' && event.target.files[0]) { $('#pub-url').value = ''; $('#pub-preview').src = URL.createObjectURL(event.target.files[0]); $('#pub-preview').hidden = false; }
          if (event.target.id === 'pub-url' && event.target.value) { $('#pub-file').value = ''; $('#pub-preview').src = event.target.value; $('#pub-preview').hidden = false; }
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
          const th = new URLSearchParams(location.search).get('threads');
          if (th) { state.view = 'settings'; setTimeout(() => toast({ connected: 'Threads connected', cancelled: 'Threads was not connected', error: 'Threads could not be connected. Try again.' }[th] || th, th !== 'connected'), 800); history.replaceState(null, '', '/app'); }
          const lk = new URLSearchParams(location.search).get('linkedin');
          if (lk) { state.view = 'linkedin'; setTimeout(() => toast({ connected: 'LinkedIn connected', cancelled: 'LinkedIn was not connected', pending: 'LinkedIn has not approved Aurora for company Pages yet. Try again after the approval email.', off: 'LinkedIn is not set up yet.', error: 'LinkedIn could not be connected. Try again.' }[lk] || lk, lk !== 'connected'), 800); history.replaceState(null, '', '/app'); }
          const ga = new URLSearchParams(location.search).get('googleads');
          if (ga) { state.view = 'ads'; setTimeout(() => toast({ connected: 'Google Ads connected', cancelled: 'Google Ads was not connected', off: 'Google Ads is not set up yet.', error: 'Google Ads could not be connected. Try again.' }[ga] || ga, ga !== 'connected'), 800); history.replaceState(null, '', '/app'); }
          const tt = new URLSearchParams(location.search).get('tiktok');
          if (tt) { state.view = tt === 'connected' ? 'tiktok' : 'settings'; setTimeout(() => toast({ connected: 'TikTok connected', partial: 'TikTok connected without every permission. Reconnect and allow all of them to send videos.', cancelled: 'TikTok was not connected', page: 'Choose a Page first, then connect TikTok.', error: 'TikTok could not be connected. Try again.' }[tt] || tt, tt !== 'connected'), 800); history.replaceState(null, '', '/app'); }
          $('#tt-file').addEventListener('change', pickTiktokVideo);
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
