import { pilot, channels, stages, suggest, receiveDemo, backup, restore, overdue } from './desk-model.js';
const $ = (id) => document.getElementById(id);
const demo = new URLSearchParams(location.search).get('demo') === '1';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const when = (t) =>
    t ? new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '';
const options = (items, value) =>
    items.map((x) => `<option ${x === value ? 'selected' : ''}>${esc(x)}</option>`).join('');
const button = (label, act, i = '', primary = false) =>
    `<button data-act="${act}" data-i="${i}" class="${primary ? 'primary' : ''}">${esc(label)}</button>`;
const notify = (s) => ($('notice').textContent = s);
let data,
    uid,
    page,
    business,
    number = '',
    yt,
    tab = 'Inbox',
    rows = [],
    row,
    filter = 'All channels',
    search = '',
    auto = false;
const health = new Map();
const idOf = (r) => r.channel + ':' + r.id;
const profile = (r) => data.contacts.find((c) => c.id === idOf(r));
const admin = () => data.role === 'admin';
const edit = () => data.role !== 'viewer';
const latest = (r) => r.messages.at(-1);
async function api(name, body, service = 'aurora') {
    if (demo) throw Error('Offline simulation');
    const res = await fetch('/api/' + service + '?a=' + name, {
        cache: 'no-store',
        signal: AbortSignal.timeout(25000),
        ...(body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {}),
    });
    if (!res.ok) throw Error('Request failed (' + res.status + '). Check permissions and reload.');
    return res.json();
}
const call = (op, extra = {}) => api('desk', { page, uid, number, op, ...extra });
async function save({ faq = data.faq, contacts = data.contacts }, op = 'save') {
    if (!demo) data.rev = (await call(op, { rev: data.rev, faq, contacts })).rev;
    Object.assign(data, { faq, contacts });
    data.events.unshift({ action: op, at: Date.now() });
    render();
    notify('Saved' + (demo ? ' in simulation only.' : '.'));
}
async function sync(channel) {
    try {
        let items;
        if (channel === 'YouTube') {
            const result = await api('ytComments', undefined, 'work');
            if (result.deskChannel !== yt.id) throw Error('Channel changed');
            items = result.threads.map((t) => ({
                id: t.top.id,
                name: t.top.author,
                public: true,
                context: t.title,
                messages: [t.top, ...t.replies],
                ticket: t.canReply,
            }));
        } else items = await call('list', { channel });
        rows.push(...items.map((r) => ({ ...r, channel })));
        health.set(channel, items.length + ' recent');
    } catch {
        health.set(channel, 'Sync failed');
    }
}
async function start() {
    if (demo) {
        data = pilot();
        rows = data.rows;
        business = 'Syafaa Kurma · Simulation';
        $('switch').textContent = 'Exit demo';
        $('switch').href = '/desk';
        for (const channel of channels) health.set(channel, 'Sample data');
    } else {
        const me = await api('me');
        uid = String(me.id);
        page = me.selected;
        const active = me.pages.find((p) => p.id === page);
        if (!active) throw Error('Select a Page in Aurora first.');
        business = active.name;
        data = await call('load');
        health.set('TikTok', 'Simulation only · messaging permission pending');
        if (edit())
            for (const c of [
                'Messenger',
                'Facebook',
                ...(active.ig ? ['Instagram'] : []),
                ...(me.threads ? ['Threads'] : []),
            ]) {
                notify('Loading ' + c + '…');
                await sync(c);
            }
        rows.sort((a, b) => Date.parse(latest(b)?.at) - Date.parse(latest(a)?.at));
    }
    $('business').textContent = business + ' · ' + data.role;
    $('nav').hidden = false;
    render();
}
function list() {
    const filtered = rows.filter(
        (r) =>
            (filter === 'All channels' || filter === r.channel) &&
            [r.name, r.channel, latest(r)?.text].join(' ').toLowerCase().includes(search.toLowerCase()),
    );
    $('list').innerHTML =
        filtered
            .map(
                (r) =>
                    `<button class="row ${r === row ? 'active' : ''}" data-act="open" data-i="${rows.indexOf(r)}"><small>${r.channel} · ${r.public ? 'Public' : 'DM'} ${overdue(profile(r) || {}) ? '· Due' : ''}</small><span><b>${esc(r.name)}</b></span><span>${esc(latest(r)?.text)}</span></button>`,
            )
            .join('') || 'No matching conversations.';
}
function contactForm(c) {
    return `<h3>Customer record</h3><form id="contact"><label>Name<input name="name" required maxlength="120" value="${esc(c.name)}"></label>
    <label>Stage<select name="stage">${options(stages, c.stage)}</select></label>
    <label>Follow up · WIB<input type="date" name="due" value="${esc(c.due)}"></label>
    <label>Internal note<textarea name="note" maxlength="500" placeholder="No sensitive details">${esc(c.note)}</textarea></label>
    <p><label><input name="human" type="checkbox" ${c.human ? 'checked' : ''}> Human takeover</label></p>
    <button class="primary">Save record</button></form>`;
}
function inbox() {
    const c = row && profile(row);
    const manual = c?.human;
    const canSend = row && edit() && (demo || row.ticket);
    const sample = row?.channel === 'TikTok' && demo;
    const external = row?.channel === 'YouTube' && !demo;
    return `<div class="grid"><aside><h2>Inbox · ${rows.length}</h2>
    <input type="search" aria-label="Search recent conversations" id="search" placeholder="Search recent conversations" value="${esc(search)}">
    <select id="filter" aria-label="Channel">${options(['All channels', ...channels], filter)}</select><div id="list"></div></aside>
    <section>${
        row
            ? `<h2>${esc(row.name)}</h2><span class="tag">${row.channel} · ${row.public ? 'Public comment' : 'Private message'}</span> ${manual ? 'Human takeover' : ''}
    ${row.context ? `<p>${esc(row.context)}</p>` : ''}
    <div class="chat">${row.messages.map((m) => `<p class="${m.mine ? 'mine' : ''}"><small>${esc(m.from || m.author || (m.mine ? 'You' : row.name))} · ${when(m.at)}</small><br>${esc(m.text)}</p>`).join('')}</div>
    ${canSend ? `<textarea id="reply" rows="3" maxlength="500" aria-label="Reply" placeholder="Write a reply"></textarea><div class="line">${!manual && !external ? button('Suggest from FAQ', 'suggest') : ''}${button('Review reply', 'reply', '', true)}</div>` : 'Read only. Check role, reply window or reload.'}
    ${sample ? `<hr><form id="simulate"><label>Simulate incoming TikTok ${row.public ? 'comment' : 'DM'}<input name="text" required maxlength="500"></label><button>Receive sample</button> <label><input id="auto" type="checkbox" ${auto ? 'checked' : ''}> Auto-reply to sample DMs</label></form>` : ''}`
            : '<h2>Select a conversation</h2><p>Open a recent message or public comment. Every live reply needs your confirmation.</p>' +
              button('View connections', 'overview')
    }</section>
    <aside>${external ? 'YouTube · ' + esc(yt.title) + ' · Session only' : row && edit() ? contactForm(c || { name: row.name }) : '<h3>Follow-ups</h3>' + data.contacts.filter(overdue).length + ' due · Jakarta time'}</aside></div>`;
}
function content() {
    const { contacts, faq, events } = data;
    if (tab === 'Customers')
        return (
            `<p>${contacts.filter(overdue).length} due · reminders only</p>` +
            [...contacts]
                .sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'))
                .map((c) => {
                    const i = contacts.indexOf(c);
                    return `<article><b>${esc(c.name)}</b> · ${esc(c.id.split(':')[0])} · ${esc(c.stage)} ${esc(c.due)} ${overdue(c) ? ' · Due' : ''}<p>${esc(c.note)}</p>${edit() ? button('Edit', 'edit', i) + button('Delete', 'delete', i) : ''}</article>`;
                })
                .join('')
        );
    if (tab === 'Knowledge')
        return (
            `<p>Approved answers for this workspace. Suggestions use local word matching. Never include private information.</p>
    ${admin() ? '<form id="faq"><label>Question or keywords<input name="question" required maxlength="180"></label><label>Answer<textarea name="answer" required maxlength="500"></textarea></label><button class="primary">Add answer</button></form>' : ''}` +
            faq
                .map(
                    (f, i) =>
                        `<article><strong>${esc(f.question)}</strong><p>${esc(f.answer)}</p>${admin() ? button('Remove', 'remove', i) : ''}</article>`,
                )
                .join('')
        );
    if (tab === 'Overview')
        return (
            `<p>Recent sample · ${rows.filter((r) => !r.public).length} private threads · ${rows.filter((r) => r.public).length} public threads · ${contacts.filter(overdue).length} follow-ups due</p>
    <p>${stages.map((s) => s + ' ' + contacts.filter((c) => c.stage === s).length).join(' · ')}</p>` +
            channels
                .map((c) => `<article><strong>${c}</strong> · ${esc(health.get(c) || 'Not loaded')}</article>`)
                .join('') +
            button('Reload workspace', 'reload')
        );
    if (tab === 'Activity')
        return (
            '<p>Desk actions · Jakarta time · up to 100 entries for 90 days. YouTube runs separately in Aurora Work.</p>' +
            events.map((e) => `<article>${when(e.at)} · ${esc(e.action)} ${esc(e.channel)}</article>`).join('')
        );
    return `<p>Private workspace · ${esc(business)} · ${data.role}. Page managers maintain knowledge and backups. Messaging or moderation staff can manage their records and review replies. Other roles can view the workspace overview only.</p>
    <p>Live automation and paid AI are off. Reloading clears sample data and optional connections.</p>
    ${
        demo
            ? button('Reset demo', 'reload')
            : `<article><a href="/work">Aurora Work</a> ${!yt ? (edit() ? button('Include YouTube comments', 'yt') : '') : esc(yt.title)}</article>
    ${data.wa && !number ? '<form id="wa"><label>WhatsApp phone number ID<input name="number" required pattern="[0-9]{5,30}"></label><button>Include WhatsApp</button></form>' : ''}
    ${
        admin()
            ? `<article><h3>Encrypted backup</h3><p>Includes records and knowledge only. Keep your passphrase separately. A restore replaces both lists.</p>
    <label>Passphrase<input id="pass" type="password" autocomplete="new-password" minlength="14"></label>${button('Download encrypted copy', 'backup')}
    <label><input type="file" id="file" accept=".aurora"></label>${button('Restore backup', 'restore')}</article>`
            : ''
    }`
    }`;
}
function render() {
    notify(
        demo
            ? 'Simulation only · Fictional data · No messages leave this page.'
            : ([...health.values()].includes('Sync failed') ? 'Some channels failed. See Overview. ' : '') +
                  'Manual replies only · Refresh to update.',
    );
    for (const el of $('nav').children) el.classList.toggle('active', el.textContent === tab);
    $('panel').innerHTML = tab === 'Inbox' ? inbox() : `<div class="box"><h2>${tab}</h2>${content()}</div>`;
    if (tab === 'Inbox') {
        list();
        $('search').oninput = (e) => {
            search = e.target.value;
            list();
        };
        $('filter').onchange = (e) => {
            filter = e.target.value;
            row = null;
            render();
        };
        if ($('auto')) $('auto').onchange = (e) => (auto = e.target.checked);
        const chat = document.querySelector('.chat');
        if (chat) chat.scrollTop = chat.scrollHeight;
    }
}
let editing;
async function reply() {
    const text = $('reply').value.trim();
    if (!text) return notify('Write a reply first.');
    $('target').textContent = [
        demo ? 'Simulation' : business,
        row.channel === 'YouTube' && !demo ? yt.title : row.channel === 'WhatsApp' && !demo ? number : row.channel,
        row.public ? 'PUBLIC' : 'Private',
        row.name,
    ].join(' · ');
    $('preview').textContent = text;
    const dialog = $('review');
    dialog.returnValue = '';
    $('approve').textContent = demo ? 'Simulate reply' : 'Confirm send';
    dialog.showModal();
    await new Promise((done) => (dialog.onclose = done));
    if (dialog.returnValue !== 'ok') return;
    if (!demo) {
        const ticket = row.ticket;
        row.ticket = null;
        try {
            if (row.channel === 'YouTube')
                await api('ytReply', { parent: row.id, deskChannel: yt.id, confirm: true, text }, 'work');
            else await call('send', { channel: row.channel, ticket, confirm: true, text });
        } catch {
            render();
            return notify('Delivery unconfirmed. Check the original channel before retrying.');
        }
    }
    row.messages.push({ mine: true, text, at: new Date().toISOString() });
    if (demo || row.channel !== 'YouTube')
        data.events.unshift({ action: demo ? 'Simulated' : 'Accepted', channel: row.channel, at: Date.now() });
    render();
    notify(demo ? 'Simulated reply.' : 'Accepted by provider. Refresh before replying again.');
}
async function act(action, i) {
    const { faq, contacts } = data;
    if (action === 'reload') return location.reload();
    if (action === 'overview') tab = 'Overview';
    if (action === 'open') {
        const next = rows[i];
        if (next.detail) {
            const detail = await call('messages', { id: next.id, channel: next.channel });
            if (!detail.messages.length) return notify('No messages available.');
            Object.assign(next, detail);
        }
        row = next;
    }
    if (action === 'suggest') {
        const m = latest(row);
        const answer = m && !m.mine && suggest(m.text, faq, profile(row)?.human);
        if (!answer) return notify('No clear FAQ match. Please respond manually.');
        if (!$('reply').value || confirm('Replace draft?')) $('reply').value = answer;
        return;
    }
    if (action === 'reply') return reply();
    if (action === 'edit') {
        editing = contacts[i];
        $('panel').innerHTML = '<div class="box">' + contactForm(editing) + '</div>';
        return;
    }
    if (action === 'delete' && confirm('Delete this record?'))
        return save({ contacts: contacts.filter((_, j) => j !== i) });
    if (action === 'remove' && confirm('Remove this answer?')) return save({ faq: faq.filter((_, j) => j !== i) });
    if (action === 'yt') {
        const account = (await api('me', undefined, 'work')).youtube;
        if (!account?.id) return notify('Connect YouTube in Aurora Work first.');
        if (!confirm('Include comments from ' + account.title + ' for this session?')) return;
        yt = account;
        await sync('YouTube');
        tab = 'Overview';
    }
    if (action === 'backup' || action === 'restore') {
        const pass = $('pass').value,
            scope = uid + ':' + page;
        $('pass').value = '';
        if (action === 'backup') {
            const url = URL.createObjectURL(await backup({ scope, faq, contacts }, pass));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'desk-' + page + '.aurora';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            return notify('Backup download requested.');
        }
        const file = $('file').files[0];
        if (!file) return notify('Select a backup.');
        const copy = await restore(file, pass, scope);
        if (confirm('Replace records and knowledge for ' + business + '?')) {
            await save({ contacts: copy.contacts, faq: copy.faq }, 'restore');
            location.reload();
        }
    }
    render();
}
async function submit(form) {
    const values = Object.fromEntries(new FormData(form));
    if (form.id === 'contact') {
        const id = tab === 'Inbox' ? idOf(row) : editing.id;
        return save({
            contacts: [...data.contacts.filter((c) => c.id !== id), { ...values, id, human: !!values.human }],
        });
    }
    if (form.id === 'faq') return save({ faq: [...data.faq, values] });
    if (form.id === 'simulate' && demo) {
        receiveDemo(
            rows,
            { type: row.public ? 'comment' : 'dm', id: crypto.randomUUID(), thread: row.id, text: values.text },
            data.faq,
            auto,
            profile(row)?.human,
        );
        render();
    }
    if (form.id === 'wa' && confirm('Load client number ID ' + values.number + ' in ' + business + '?')) {
        number = values.number;
        await sync('WhatsApp');
        tab = 'Overview';
        render();
    }
}
async function run(fn) {
    const main = document.querySelector('main');
    if (main.inert) return;
    main.inert = true;
    try {
        await fn();
    } catch (e) {
        notify(
            data
                ? 'Could not complete action. Check inputs, connection and workspace. Reload if permissions or records changed.'
                : 'Open Aurora, sign in and choose a Page, or try the demo.',
        );
    } finally {
        main.inert = false;
    }
}
$('nav').onclick = (e) => {
    if (e.target.tagName === 'BUTTON') {
        tab = e.target.textContent;
        render();
    }
};
$('panel').onclick = (e) => {
    const b = e.target.closest('[data-act]');
    if (b) run(() => act(b.dataset.act, Number(b.dataset.i)));
};
$('panel').onsubmit = (e) => {
    e.preventDefault();
    run(() => submit(e.target));
};
run(start);
