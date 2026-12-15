import {notify} from './_notify.js';
import {orders,eraseOrders,settle} from './_orders.js';
import {payConfig,validSignature} from './_midtrans.js';
import { business, scopes as businessScopes } from './_business.js';
import { allowedWrite, same, cookieValue } from './_security.js';
// Aurora Work: projects, tasks and a calendar for any Google account, with an AI assistant (OpenAI) that can act on them.
// One serverless function, routed by ?a=. People sign in with Google; Aurora keeps its own task list ("Aurora - Tasks")
// in Google Tasks and its own calendar ("Aurora") in Google Calendar, and never reads the person's other lists or
// calendars. Projects live in Vercel KV; Google tokens are sealed (AES-256-GCM) in KV, the browser holds a signed cookie.
import { kv } from '@vercel/kv';
import crypto from 'node:crypto';

const CLIENT_ID = process.env.AURORA_GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.AURORA_GOOGLE_CLIENT_SECRET;
const SECRET = process.env.AURORA_SESSION_SECRET || process.env.AURORA_APP_SECRET;
const OPENAI_KEY = process.env.AURORA_OPENAI_API_KEY;
const OPENAI_MODEL = process.env.AURORA_OPENAI_MODEL || 'gpt-4.1-mini';
const REDIRECT = 'https://www.aurofa.com/api/google-callback';
const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const SCOPES = ['openid', 'email', 'profile', TASKS_SCOPE, CAL_SCOPE].join(' ');
const LIST_NAME = 'Aurora - Tasks';
const CAL_NAME = 'Aurora';
const COOKIE = 'aurora_work';
const DAYS = 30;
const CHAT_PER_DAY = Number(process.env.AURORA_WORK_CHAT_PER_DAY || 100);
const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------- crypto + session ----------
const key = () => crypto.createHash('sha256').update('work:' + String(SECRET)).digest();
function seal(value) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function unseal(text) {
    try {
        const raw = Buffer.from(text, 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
        d.setAuthTag(raw.subarray(12, 28));
        return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
    } catch {
        return null;
    }
}
const mac = (body) => crypto.createHmac('sha256', key()).update(body).digest('hex');
function readCookie(req, name) {
    return cookieValue(req.headers.cookie, name);
}
function sessionUid(req) {
    const [uid, exp, sig] = readCookie(req, COOKIE).split('.');
    if (!uid || !exp || !sig || Number(exp) < Date.now()) return null;
    return same(sig, mac(`${uid}.${exp}`)) ? uid : null;
}
function setCookies(res, ...cookies) {
    res.setHeader('Set-Cookie', cookies);
}
const sessionCookie = (uid) => {
    if (!uid) return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
    const exp = Date.now() + DAYS * 86400e3;
    return `${COOKIE}=${encodeURIComponent(`${uid}.${exp}.${mac(`${uid}.${exp}`)}`)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`;
};

// ---------- storage ----------
const userKey = (uid) => `work:user:${uid}`;
const emailKey = (email) => `work:email:${email}`;
const projectKey = (id) => `work:project:${id}`;
const indexKey = (email) => `work:projects:${email}`;
const linkKey = (taskId) => `work:gtask:${taskId}`;
// Only reconnecting or refreshing a YouTube grant extends its lifetime.
const ytKey = (uid) => `work:youtube:${uid}`;
const ytTTL = 30 * 86400;
const saveUser = ({ yt, ...profile }) => kv.set(userKey(profile.id), seal(profile));
async function loadUser(uid) {
    const v = await kv.get(userKey(uid));
    const profile = v && unseal(v);
    if (!profile) return null;
    if (profile.yt) {
        // Move legacy grants atomically, without overwriting a concurrent disconnect.
        const { yt, ...rest } = profile;
        await kv.eval(`
            if redis.call('GET',KEYS[1]) == ARGV[1] then
                redis.call('SET',KEYS[2],ARGV[2],'EX',ARGV[3],'NX')
                redis.call('SET',KEYS[1],ARGV[4])
            end
            return 1`, [userKey(uid), ytKey(uid)], [v, seal(yt), ytTTL, seal(rest)]);
        delete profile.yt;
    }
    const grant = await kv.get(ytKey(uid));
    if (grant) {
        profile.yt = unseal(grant);
        if (profile.yt) Object.defineProperty(profile.yt, 'revision', { value: grant });
    }
    return profile;
}
const loadProject = (id) => kv.get(projectKey(id));
const saveProject = (p) => kv.set(projectKey(p.id), { ...p, updatedAt: new Date().toISOString() });
const newId = () => crypto.randomUUID();
const clean = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const normEmail = (v) => clean(v, 200).toLowerCase();
const has = (user, scope) => (user.scopes || []).includes(scope);

// ---------- Google ----------
async function token(params, creds = { client_id: CLIENT_ID, client_secret: CLIENT_SECRET }) {
    const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...creds, ...params }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok && j.error === 'invalid_grant' && params.grant_type === 'refresh_token' && creds === YT_CREDS) throw Object.assign(fail(409, 'Reconnect YouTube in Settings.'), { invalidGrant: true });
    if (!r.ok) throw fail(r.status === 400 ? 401 : 424, j.error === 'invalid_grant' ? 'Your Google connection expired. Please sign in with Google again.' : 'Google sign-in failed');
    return j;
}
async function accessToken(user) {
    if (user.access && user.exp > Date.now() + 60e3) return user.access;
    if (!user.refresh) throw fail(401, 'Please sign in with Google again');
    const t = await token({ grant_type: 'refresh_token', refresh_token: user.refresh });
    user.access = t.access_token;
    user.exp = Date.now() + (t.expires_in || 3600) * 1000;
    await saveUser(user);
    return user.access;
}
async function google(user, url, { method = 'GET', body, query, plain } = {}) {
    const u = new URL(url);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined) u.searchParams.set(k, v);
    const r = await fetch(u, {
        method,
        headers: { Authorization: `Bearer ${await accessToken(user)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    if (plain && r.ok) return r.text();
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(fail(r.status === 404 ? 404 : r.status === 403 ? 403 : 424, j.error?.message || `Google error ${r.status}`), { google: true });
    return j;
}
const TASKS = 'https://tasks.googleapis.com/tasks/v1';
const CAL = 'https://www.googleapis.com/calendar/v3';

function needTasks(user) {
    if (!has(user, TASKS_SCOPE)) throw fail(403, 'Allow Google Tasks access in Settings to use tasks.');
}
function needCalendar(user) {
    if (!has(user, CAL_SCOPE)) throw fail(403, 'Allow Google Calendar access in Settings to use the calendar.');
}
// Aurora's own task list; recreated if the person deleted it in Google Tasks.
async function listId(user, fresh = false) {
    needTasks(user);
    if (user.listId && !fresh) return user.listId;
    const lists = await google(user, `${TASKS}/users/@me/lists`, { query: { maxResults: 100 } });
    const found = (lists.items || []).find((l) => l.title === LIST_NAME);
    user.listId = found ? found.id : (await google(user, `${TASKS}/users/@me/lists`, { method: 'POST', body: { title: LIST_NAME } })).id;
    await saveUser(user);
    return user.listId;
}
async function onList(user, fn) {
    try {
        return await fn(await listId(user));
    } catch (e) {
        if (e.google && e.status === 404) return fn(await listId(user, true));
        throw e;
    }
}
async function calendarId(user, fresh = false) {
    needCalendar(user);
    if (user.calId && !fresh) return user.calId;
    user.calId = (await google(user, `${CAL}/calendars`, { method: 'POST', body: { summary: CAL_NAME, description: 'Created by Aurora Work (www.aurofa.com/work)', timeZone: user.tz || 'Asia/Jakarta' } })).id;
    await saveUser(user);
    return user.calId;
}
async function onCalendar(user, fn) {
    try {
        return await fn(await calendarId(user));
    } catch (e) {
        if (e.google && e.status === 404) return fn(await calendarId(user, true));
        throw e;
    }
}
const due = (d) => (isDate(d) ? `${d}T00:00:00.000Z` : undefined);
const shortTask = (t) => ({ id: t.id, title: t.title || '', notes: t.notes || '', due: t.due ? t.due.slice(0, 10) : null, done: t.status === 'completed', updated: t.updated });

// ---------- tasks (the person's "Aurora - Tasks" list) ----------
async function listTasks(user) {
    const items = await onList(user, (id) => google(user, `${TASKS}/lists/${id}/tasks`, { query: { showCompleted: 'true', showHidden: 'true', maxResults: 100 } }));
    const tasks = (items.items || []).filter((t) => t.title).map(shortTask);
    // Tasks that mirror a project action item: show the project and pull a completion done in Google back into it.
    const links = tasks.length ? await kv.mget(...tasks.map((t) => linkKey(t.id))) : [];
    for (let i = 0; i < tasks.length; i++) {
        const link = links[i];
        if (!link) continue;
        tasks[i].project = { id: link.pid, item: link.item, name: link.name };
        if (tasks[i].done) await markItemFromGoogle(link, user);
    }
    return tasks.sort((a, b) => a.done - b.done || String(a.due || '9').localeCompare(String(b.due || '9')));
}
async function createTask(user, { title, notes, due: d }) {
    title = clean(title, 300);
    if (!title) throw fail(400, 'Write a task title');
    const t = await onList(user, (id) => google(user, `${TASKS}/lists/${id}/tasks`, { method: 'POST', body: { title, notes: clean(notes, 4000) || undefined, due: due(d) } }));
    return shortTask(t);
}
async function updateTask(user, taskId, patch) {
    const body = {};
    if (patch.title !== undefined) body.title = clean(patch.title, 300);
    if (patch.notes !== undefined) body.notes = clean(patch.notes, 4000);
    if (patch.due !== undefined) body.due = patch.due ? due(patch.due) : null;
    if (patch.done !== undefined) {
        body.status = patch.done ? 'completed' : 'needsAction';
        if (!patch.done) body.completed = null;
    }
    const t = await onList(user, (id) => google(user, `${TASKS}/lists/${id}/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body }));
    const link = await kv.get(linkKey(taskId));
    if (link && patch.done !== undefined) await setItemStatus(link, patch.done ? 'DONE' : 'IN_PROGRESS', user);
    return shortTask(t);
}
async function deleteTask(user, taskId) {
    await onList(user, (id) => google(user, `${TASKS}/lists/${id}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' }));
    return { ok: true };
}

// ---------- calendar (the person's "Aurora" calendar) ----------
const shortEvent = (e) => ({ id: e.id, title: e.summary || '(no title)', notes: e.description || '', start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, allDay: !!e.start?.date, link: e.htmlLink, location: e.location || '' });
async function listEvents(user, { from, to } = {}) {
    const timeMin = from ? new Date(from).toISOString() : new Date(Date.now() - 86400e3).toISOString();
    const timeMax = to ? new Date(to).toISOString() : new Date(Date.now() + 60 * 86400e3).toISOString();
    const r = await onCalendar(user, (id) => google(user, `${CAL}/calendars/${encodeURIComponent(id)}/events`, { query: { timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: 100 } }));
    return (r.items || []).map(shortEvent);
}
async function createEvent(user, { title, notes, start, end, allDay, location }) {
    title = clean(title, 300);
    if (!title) throw fail(400, 'Write an event title');
    const tz = user.tz || 'Asia/Jakarta';
    let body;
    if (allDay) {
        const s = String(start || '').slice(0, 10);
        if (!isDate(s)) throw fail(400, 'Choose a date');
        const e = isDate(String(end || '').slice(0, 10)) ? String(end).slice(0, 10) : s;
        const next = new Date(`${e}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        body = { start: { date: s }, end: { date: next.toISOString().slice(0, 10) } };
    } else {
        // Local wall-clock time "YYYY-MM-DDTHH:MM" in the person's time zone, or a full ISO time.
        const ok = (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(v || ''));
        if (!ok(start)) throw fail(400, 'Choose a start date and time');
        const s = String(start).slice(0, 16);
        let e = ok(end) ? String(end).slice(0, 16) : null;
        if (!e) {
            const d = new Date(`${s}:00Z`);
            d.setUTCMinutes(d.getUTCMinutes() + 60);
            e = d.toISOString().slice(0, 16);
        }
        if (e <= s) throw fail(400, 'The end must be after the start');
        body = { start: { dateTime: `${s}:00`, timeZone: tz }, end: { dateTime: `${e}:00`, timeZone: tz } };
    }
    const ev = await onCalendar(user, (id) => google(user, `${CAL}/calendars/${encodeURIComponent(id)}/events`, { method: 'POST', body: { summary: title, description: clean(notes, 4000) || undefined, location: clean(location, 300) || undefined, ...body } }));
    return shortEvent(ev);
}
async function deleteEvent(user, eventId) {
    await onCalendar(user, (id) => google(user, `${CAL}/calendars/${encodeURIComponent(id)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' }));
    return { ok: true };
}

// ---------- projects ----------
const STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'];
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];
function roleIn(p, user) {
    if (p.ownerEmail === user.email) return 'OWNER';
    return p.members.find((m) => m.email === user.email)?.role || null;
}
async function mustProject(user, id, need = 'VIEWER') {
    const p = id ? await loadProject(clean(id, 80)) : null;
    const role = p && roleIn(p, user);
    if (!role) throw fail(404, 'Project not found');
    const rank = { VIEWER: 0, EDITOR: 1, OWNER: 2 };
    if (rank[role] < rank[need]) throw fail(403, need === 'OWNER' ? 'Only the project owner can do this' : 'You can only view this project');
    return { p, role };
}
const projectView = (p, role) => ({ ...p, role });
async function listProjects(user) {
    const ids = (await kv.smembers(indexKey(user.email))) || [];
    const all = ids.length ? await kv.mget(...ids.map(projectKey)) : [];
    return all.filter(Boolean).filter((p) => roleIn(p, user)).map((p) => ({
        id: p.id, name: p.name, status: p.status, ownerEmail: p.ownerEmail, ownerName: p.ownerName, role: roleIn(p, user),
        open: p.items.filter((i) => i.status !== 'DONE').length, total: p.items.length, updatedAt: p.updatedAt,
    })).sort((a, b) => (a.status === b.status ? String(b.updatedAt).localeCompare(String(a.updatedAt)) : a.status === 'ACTIVE' ? -1 : 1));
}
async function createProject(user, { name, description }) {
    name = clean(name, 150);
    if (!name) throw fail(400, 'Write a project name');
    const p = { id: newId(), name, description: clean(description, 4000), status: 'ACTIVE', ownerEmail: user.email, ownerName: user.name, members: [], items: [], createdAt: new Date().toISOString() };
    await saveProject(p);
    await kv.sadd(indexKey(user.email), p.id);
    return projectView(p, 'OWNER');
}
// The PIC's own Google Tasks list gets a copy of the action item when the PIC has signed in to Aurora Work.
async function syncItem(p, item) {
    const picUid = item.pic ? await kv.get(emailKey(item.pic)) : null;
    const pic = picUid ? await loadUser(picUid) : null;
    if (item.g && (!pic || item.g.uid !== pic.id)) {
        const old = await loadUser(item.g.uid);
        if (old) await deleteTask(old, item.g.id).catch(() => {});
        await kv.del(linkKey(item.g.id));
        item.g = null;
    }
    if (!pic || !has(pic, TASKS_SCOPE)) return;
    const body = { title: item.title, notes: [`Project: ${p.name}`, item.notes, `Open: https://www.aurofa.com/work#project=${p.id}`].filter(Boolean).join('\n'), due: due(item.due) || null, status: item.status === 'DONE' ? 'completed' : 'needsAction' };
    try {
        if (item.g) await onList(pic, (id) => google(pic, `${TASKS}/lists/${id}/tasks/${encodeURIComponent(item.g.id)}`, { method: 'PATCH', body }));
        else {
            const t = await onList(pic, (id) => google(pic, `${TASKS}/lists/${id}/tasks`, { method: 'POST', body }));
            item.g = { uid: pic.id, id: t.id };
        }
        await kv.set(linkKey(item.g.id), { pid: p.id, item: item.id, name: p.name });
        item.syncError = null;
    } catch (e) {
        if (e.google && e.status === 404 && item.g) {
            item.g = null;
            return syncItem(p, item);
        }
        item.syncError = e.message;
    }
}
async function setItemStatus(link, status, user) {
    const p = await loadProject(link.pid);
    const item = p?.items.find((i) => i.id === link.item);
    if (!item || item.status === status || (status !== 'DONE' && item.status !== 'DONE')) return;
    item.status = status;
    item.doneAt = status === 'DONE' ? new Date().toISOString() : null;
    item.doneBy = status === 'DONE' ? user.email : null;
    await saveProject(p);
}
const markItemFromGoogle = (link, user) => setItemStatus(link, 'DONE', user);
function itemFields(body, p) {
    const f = {};
    if (body.title !== undefined) f.title = clean(body.title, 300);
    if (body.notes !== undefined) f.notes = clean(body.notes, 4000);
    if (body.link !== undefined) f.link = /^https?:\/\//.test(clean(body.link, 1000)) ? clean(body.link, 1000) : '';
    if (body.due !== undefined) f.due = isDate(body.due) ? body.due : null;
    if (body.priority !== undefined) f.priority = PRIORITIES.includes(body.priority) ? body.priority : 'MEDIUM';
    if (body.status !== undefined) {
        if (!STATUSES.includes(body.status)) throw fail(400, 'Unknown status');
        f.status = body.status;
    }
    if (body.pic !== undefined) {
        const pic = normEmail(body.pic);
        if (pic && pic !== p.ownerEmail && !p.members.some((m) => m.email === pic)) throw fail(400, 'The person in charge must be a member of the project');
        f.pic = pic || null;
    }
    return f;
}
async function addItem(user, pid, body) {
    const { p } = await mustProject(user, pid, 'EDITOR');
    if (p.items.length >= 500) throw fail(400, 'A project can hold up to 500 action items');
    const item = { id: newId(), title: '', notes: '', link: '', due: null, priority: 'MEDIUM', status: 'TODO', pic: user.email, createdBy: user.email, createdAt: new Date().toISOString(), ...itemFields(body, p) };
    if (!item.title) throw fail(400, 'Write the action item');
    p.items.push(item);
    await syncItem(p, item);
    await saveProject(p);
    return projectView(p, roleIn(p, user));
}
async function updateItem(user, pid, itemId, body) {
    const { p, role } = await mustProject(user, pid);
    const item = p.items.find((i) => i.id === itemId);
    if (!item) throw fail(404, 'Action item not found');
    const f = itemFields(body, p);
    // A viewer who is the PIC may still move their own item along.
    if (role === 'VIEWER' && !(item.pic === user.email && Object.keys(f).every((k) => k === 'status'))) throw fail(403, 'You can only view this project');
    if (f.title === '') delete f.title;
    if (f.status && f.status !== item.status) {
        f.doneAt = f.status === 'DONE' ? new Date().toISOString() : null;
        f.doneBy = f.status === 'DONE' ? user.email : null;
    }
    Object.assign(item, f, { updatedAt: new Date().toISOString() });
    await syncItem(p, item);
    await saveProject(p);
    return projectView(p, role);
}
async function deleteItem(user, pid, itemId) {
    const { p, role } = await mustProject(user, pid, 'EDITOR');
    const item = p.items.find((i) => i.id === itemId);
    if (!item) throw fail(404, 'Action item not found');
    if (item.g) {
        const pic = await loadUser(item.g.uid);
        if (pic) await deleteTask(pic, item.g.id).catch(() => {});
        await kv.del(linkKey(item.g.id));
    }
    p.items = p.items.filter((i) => i !== item);
    await saveProject(p);
    return projectView(p, role);
}
async function removeProjectData(p) {
    for (const item of p.items) {
        if (!item.g) continue;
        const pic = await loadUser(item.g.uid);
        if (pic) await deleteTask(pic, item.g.id).catch(() => {});
        await kv.del(linkKey(item.g.id));
    }
    for (const email of [p.ownerEmail, ...p.members.map((m) => m.email)]) await kv.srem(indexKey(email), p.id);
    await kv.del(projectKey(p.id));
}

// ---------- AI assistant ----------
const TOOLS = [
    ['list_tasks', 'List the user\'s tasks in their "Aurora - Tasks" Google Tasks list.', {}],
    ['create_task', 'Create a task in the user\'s "Aurora - Tasks" Google Tasks list.', { title: { type: 'string' }, notes: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD' } }, ['title']],
    ['complete_task', 'Mark a task done (or not done).', { task_id: { type: 'string' }, done: { type: 'boolean' } }, ['task_id']],
    ['list_events', 'List events in the user\'s "Aurora" Google Calendar between two dates.', { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } }],
    ['create_event', 'Create an event in the user\'s "Aurora" Google Calendar. Times are local wall-clock times in the user\'s time zone.', { title: { type: 'string' }, start: { type: 'string', description: 'YYYY-MM-DDTHH:MM, or YYYY-MM-DD when all_day' }, end: { type: 'string', description: 'YYYY-MM-DDTHH:MM (default one hour after start)' }, all_day: { type: 'boolean' }, notes: { type: 'string' }, location: { type: 'string' } }, ['title', 'start']],
    ['list_projects', 'List the projects the user owns or is a member of, with counts of open action items.', {}],
    ['get_project', 'Get one project with its members and action items.', { project_id: { type: 'string' } }, ['project_id']],
    ['create_project', 'Create a project owned by the user.', { name: { type: 'string' }, description: { type: 'string' } }, ['name']],
    ['add_action_item', 'Add an action item to a project. pic is the email of the person in charge (a project member; default the user).', { project_id: { type: 'string' }, title: { type: 'string' }, pic: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD' }, priority: { type: 'string', enum: PRIORITIES }, notes: { type: 'string' } }, ['project_id', 'title']],
    ['update_action_item', 'Change an action item\'s status, due date, priority or person in charge.', { project_id: { type: 'string' }, item_id: { type: 'string' }, status: { type: 'string', enum: STATUSES }, due: { type: 'string' }, priority: { type: 'string', enum: PRIORITIES }, pic: { type: 'string' }, title: { type: 'string' } }, ['project_id', 'item_id']],
].map(([name, description, properties, required = []]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } }));

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
async function runTool(user, name, a) {
    switch (name) {
        case 'list_tasks': return (await listTasks(user)).slice(0, 60);
        case 'create_task': return createTask(user, a);
        case 'complete_task': return updateTask(user, a.task_id, { done: a.done !== false });
        case 'list_events': return listEvents(user, { from: a.from, to: a.to && `${a.to}T23:59:59` });
        case 'create_event': return createEvent(user, { ...a, allDay: a.all_day });
        case 'list_projects': return listProjects(user);
        case 'get_project': return (await mustProject(user, a.project_id)).p;
        case 'create_project': return createProject(user, a);
        case 'add_action_item': return addItem(user, a.project_id, pick(a, ['title', 'pic', 'due', 'priority', 'notes'])).then((p) => ({ ok: true, project: p.name, items: p.items.length }));
        case 'update_action_item': return updateItem(user, a.project_id, a.item_id, pick(a, ['status', 'due', 'priority', 'pic', 'title'])).then((p) => ({ ok: true, project: p.name }));
        default: throw fail(400, 'Unknown tool');
    }
}
async function openai(messages) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: OPENAI_MODEL, messages, tools: TOOLS, parallel_tool_calls: false }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(424, r.status === 429 ? 'The AI assistant is busy or out of credit. Please try again later.' : 'The AI assistant is not available right now.');
    return j.choices?.[0]?.message;
}
async function chat(user, body) {
    if (!OPENAI_KEY) throw fail(503, 'The AI assistant is not set up yet.');
    const day = new Date().toISOString().slice(0, 10);
    const used = await kv.incr(`work:chat:${user.id}:${day}`);
    if (used === 1) await kv.expire(`work:chat:${user.id}:${day}`, 2 * 86400);
    if (used > CHAT_PER_DAY) throw fail(429, `You reached today's limit of ${CHAT_PER_DAY} messages to the assistant.`);
    const history = (Array.isArray(body.messages) ? body.messages : []).slice(-20)
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
    if (!history.length || history.at(-1).role !== 'user') throw fail(400, 'Write a message');
    const tz = user.tz || 'Asia/Jakarta';
    const now = new Date().toLocaleString('en-GB', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const messages = [{
        role: 'system',
        content: `You are the assistant inside Aurora Work (www.aurofa.com/work). You help ${user.name} (${user.email}) manage tasks, projects and their calendar. Now: ${now}, time zone ${tz}. `
            + 'Use the tools to read or change data; never claim you did something you did not do. Tasks go to the "Aurora - Tasks" list in Google Tasks and events to the "Aurora" calendar in Google Calendar; you cannot see other lists or calendars. '
            + 'Before deleting or reassigning anything, or when the request is ambiguous (which project, which date), ask a short question first. Reply in the language the user writes in, briefly, and list what you created or changed.',
    }, ...history];
    const done = [];
    for (let step = 0; step < 6; step++) {
        const msg = await openai(messages);
        if (!msg) throw fail(424, 'The AI assistant did not answer');
        messages.push(msg);
        if (!msg.tool_calls?.length) return { reply: msg.content || '', actions: done };
        for (const call of msg.tool_calls) {
            let result;
            try {
                result = await runTool(user, call.function.name, JSON.parse(call.function.arguments || '{}'));
                if (!call.function.name.startsWith('list_') && call.function.name !== 'get_project') done.push(call.function.name);
            } catch (e) {
                result = { error: e.message };
            }
            messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12000) });
        }
    }
    return { reply: 'I stopped after several steps. Please check the result and tell me what to do next.', actions: done };
}


// ---------- YouTube (separate Google Cloud project "Aurora Creator", connected from Settings) ----------
const YT_CREDS = { client_id: process.env.AURORA_YT_CLIENT_ID, client_secret: process.env.AURORA_YT_CLIENT_SECRET };
const YT_REDIRECT = 'https://www.aurofa.com/api/youtube-callback';
const YT_SCOPES = ['https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
const YT = 'https://www.googleapis.com/youtube/v3';
function mustYt(user) {
    if (!user.yt?.refresh) throw fail(409, 'Connect your YouTube channel in Settings first.');
    return user.yt;
}
async function ytToken(user) {
    const yt = mustYt(user);
    if (yt.access && yt.exp > Date.now() + 60e3) return yt.access;
    let t;
    try {
        t = await token({ grant_type: 'refresh_token', refresh_token: yt.refresh }, YT_CREDS);
    } catch (e) {
        if (!e.invalidGrant) throw e;
        if (yt.revision) await kv.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", [ytKey(user.id)], [yt.revision]);
        throw fail(409, 'Reconnect YouTube in Settings.');
    }
    yt.access = t.access_token;
    yt.exp = Date.now() + (t.expires_in || 3600) * 1000;
    if (yt.revision) await kv.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]) end return 0", [ytKey(user.id)], [yt.revision, seal(yt), ytTTL]);
    return yt.access;
}
async function youtube(user, url, { method = 'GET', body, query } = {}) {
    const u = new URL(url);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') u.searchParams.set(k, v);
    const r = await fetch(u, { method, headers: { Authorization: `Bearer ${await ytToken(user)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
        const reason = j.error?.errors?.[0]?.reason;
        throw fail(r.status === 403 || r.status === 404 ? r.status : 424, reason === 'quotaExceeded' ? 'YouTube daily quota reached. Please try again tomorrow.' : j.error?.message || `YouTube error ${r.status}`);
    }
    return j;
}
const ytState = (uid) => { const exp = Date.now() + 600e3; return `${uid}.${exp}.${mac(`yt.${uid}.${exp}`)}`; };
function ytStateUid(state) {
    const [uid, exp, sig] = String(state || '').split('.');
    return uid && exp && sig && Number(exp) > Date.now() && same(sig, mac(`yt.${uid}.${exp}`)) ? uid : null;
}
const ytVideo = (v) => ({ id: v.id, title: v.snippet?.title, published: v.snippet?.publishedAt, thumb: v.snippet?.thumbnails?.medium?.url, privacy: v.status?.privacyStatus, duration: v.contentDetails?.duration, views: +v.statistics?.viewCount || 0, likes: +v.statistics?.likeCount || 0, comments: +v.statistics?.commentCount || 0 });
const ytActions = {
    ytConnect(req, res, user) {
        if (!YT_CREDS.client_id) throw fail(500, 'YouTube is not set up');
        const params = new URLSearchParams({ client_id: YT_CREDS.client_id, redirect_uri: YT_REDIRECT, response_type: 'code', scope: YT_SCOPES.join(' '), access_type: 'offline', prompt: 'consent', login_hint: user.email, state: ytState(user.id) });
        res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
    },
    async ytCallback(req, res) {
        const uid = ytStateUid(req.query.state);
        const back = (q) => res.redirect(302, `/work?youtube=${q}#youtube`);
        if (!uid || uid !== sessionUid(req)) return back('error');
        if (req.query.error || !req.query.code) return back('cancelled');
        const user = await loadUser(uid);
        if (!user) return back('error');
        const t = await token({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: YT_REDIRECT }, YT_CREDS);
        user.yt = { refresh: t.refresh_token || user.yt?.refresh, access: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000, scopes: String(t.scope || '').split(' ') };
        const ch = await youtube(user, `${YT}/channels`, { query: { part: 'snippet', mine: 'true' } });
        const c = ch.items?.[0];
        if (!c) {
            await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(user.yt.refresh)}`, { method: 'POST' }).catch(() => {});
            delete user.yt;
            await kv.del(ytKey(user.id));
            return back('nochannel');
        }
        user.yt.channel = { id: c.id, title: c.snippet?.title, thumb: c.snippet?.thumbnails?.default?.url };
        await kv.set(ytKey(user.id), seal(user.yt), { ex: ytTTL });
        return back(YT_SCOPES.every((s) => user.yt.scopes.includes(s)) ? 'connected' : 'partial');
    },
    async ytDisconnect(req, res, user) {
        if (user.yt?.refresh) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(user.yt.refresh)}`, { method: 'POST' }).catch(() => {});
        delete user.yt;
        await kv.del(ytKey(user.id));
        return { ok: true };
    },
    async ytOverview(req, res, user) {
        const yt = mustYt(user);
        const ch = await youtube(user, `${YT}/channels`, { query: { part: 'snippet,statistics', id: yt.channel.id } });
        const c = ch.items?.[0] || {};
        const day = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
        let daily = [];
        try {
            const a = await youtube(user, 'https://youtubeanalytics.googleapis.com/v2/reports', { query: { ids: 'channel==MINE', startDate: day(28), endDate: day(1), metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost,likes,comments', dimensions: 'day', sort: 'day' } });
            daily = (a.rows || []).map(([date, views, minutes, gained, lost, likes, comments]) => ({ date, views, minutes, gained, lost, likes, comments }));
        } catch (e) {
            daily = { error: e.message };
        }
        return { channel: { id: c.id, title: c.snippet?.title, handle: c.snippet?.customUrl, thumb: c.snippet?.thumbnails?.default?.url, subscribers: +c.statistics?.subscriberCount || 0, hidden: !!c.statistics?.hiddenSubscriberCount, views: +c.statistics?.viewCount || 0, videos: +c.statistics?.videoCount || 0 }, daily };
    },
    async ytVideos(req, res, user) {
        const yt = mustYt(user);
        const ch = await youtube(user, `${YT}/channels`, { query: { part: 'contentDetails', id: yt.channel.id } });
        const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
        if (!uploads) return { videos: [] };
        const list = await youtube(user, `${YT}/playlistItems`, { query: { part: 'contentDetails', playlistId: uploads, maxResults: 25, pageToken: clean(req.query.page, 200) } });
        const ids = (list.items || []).map((i) => i.contentDetails.videoId).join(',');
        const v = ids ? await youtube(user, `${YT}/videos`, { query: { part: 'snippet,statistics,status,contentDetails', id: ids } }) : { items: [] };
        return { videos: (v.items || []).map(ytVideo), next: list.nextPageToken || null };
    },
    async ytComments(req, res, user) {
        const yt = mustYt(user);
        const r = await youtube(user, `${YT}/commentThreads`, { query: { part: 'snippet,replies', textFormat: 'plainText', allThreadsRelatedToChannelId: req.query.video ? undefined : yt.channel.id, videoId: clean(req.query.video, 40) || undefined, maxResults: 30, order: 'time', pageToken: clean(req.query.page, 200) } });
        const ids = [...new Set((r.items || []).map(t => t.snippet.videoId).filter(Boolean))];
        const videos = ids.length ? await youtube(user, `${YT}/videos`, { query: { part: 'snippet', id: ids.join(','), fields: 'items(id,snippet(title,channelTitle))' } }) : {};
        const info = new Map((videos.items || []).map(v => [v.id, v.snippet]));
        const c = (s) => ({ id: s.id, author: s.snippet.authorDisplayName, avatar: s.snippet.authorProfileImageUrl, text: s.snippet.textDisplay, at: s.snippet.publishedAt, likes: s.snippet.likeCount, mine: s.snippet.authorChannelId?.value === yt.channel.id });
        return { deskChannel: yt.channel.id, threads: (r.items || []).map((t) => ({ id: t.id, video: t.snippet.videoId, title: info.get(t.snippet.videoId)?.title, channel: info.get(t.snippet.videoId)?.channelTitle, top: c({ id: t.snippet.topLevelComment.id, snippet: t.snippet.topLevelComment.snippet }), replies: (t.replies?.comments || []).map((x) => c(x)).reverse(), canReply: t.snippet.canReply })), next: r.nextPageToken || null };
    },
    async ytReply(req, res, user) {
        const yt = mustYt(user);
        if (req.body?.deskChannel !== undefined && (req.body.deskChannel !== yt.channel.id || req.body.confirm !== true)) throw fail(409, 'Check YouTube channel');
        const parentId = clean(req.body?.parent, 100);
        const text = clean(req.body?.text, 10000);
        if (!parentId || !text) throw fail(400, 'Write a reply');
        const r = await youtube(user, `${YT}/comments`, { method: 'POST', query: { part: 'snippet' }, body: { snippet: { parentId, textOriginal: text } } });
        return { id: r.id };
    },
    // Start a resumable upload; the browser sends the file straight to Google with the returned session URL.
    async ytUpload(req, res, user) {
        mustYt(user);
        const b = req.body || {};
        const title = clean(b.title, 100);
        const size = Number(b.size);
        const type = clean(b.type, 60);
        if (!title) throw fail(400, 'Write a title');
        if (!/^video\//.test(type) || !(size > 0)) throw fail(400, 'Choose a video file');
        const privacy = ['private', 'unlisted', 'public'].includes(b.privacy) ? b.privacy : 'private';
        const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=${b.notify ? 'true' : 'false'}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${await ytToken(user)}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(size), Origin: 'https://www.aurofa.com' },
            body: JSON.stringify({ snippet: { title, description: clean(b.description, 5000), categoryId: '22' }, status: { privacyStatus: privacy, selfDeclaredMadeForKids: !!b.kids } }),
        });
        if (!r.ok) {
            const j = await r.json().catch(() => ({}));
            throw fail(r.status === 403 ? 403 : 424, j.error?.message || 'YouTube did not accept the upload');
        }
        return { url: r.headers.get('location') };
    },
};

// ---------- actions ----------
// Midtrans payment notifications: settle() asks Midtrans for the status itself; the signature is only checked and logged.
async function midtransNotify(req, res) {
    const n = req.body || {};
    // The body is never trusted: settle() asks Midtrans for the status itself. Genuine Midtrans notifications failed the
    // signature check (16 Des 2026, Midtrans kept getting 403 and e-mailed errors), so a mismatch is only logged.
    if (!validSignature(n, payConfig()?.key)) console.warn('midtrans signature mismatch', String(n.order_id || '').slice(0, 60));
    return res.json({ result: await settle(kv, n.order_id) });
}
// One password account for payment-provider reviewers (AURORA_REVIEW_EMAIL + AURORA_REVIEW_PASSWORD = 'salt:scrypt-hex').
// Unset either variable to switch it off. It only opens the customer portal; it has no Google access.
async function reviewLogin(req, res) {
    const email = normEmail(req.body?.email), password = String(req.body?.password || '');
    const [salt, hash] = String(process.env.AURORA_REVIEW_PASSWORD || '').split(':');
    const target = normEmail(process.env.AURORA_REVIEW_EMAIL);
    if (!target || !salt || !hash) return res.redirect(303, '/login?error=review');
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    const tries = `work:review:try:${crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32)}`;
    const count = await kv.incr(tries);
    if (count === 1) await kv.expire(tries, 900);
    if (count > 5) return res.redirect(303, '/login?error=wait');
    const given = crypto.scryptSync(password.slice(0, 200), salt, 32).toString('hex');
    if (!same(email, target) || !same(given, hash)) return res.redirect(303, '/login?error=review');
    await kv.del(tries);
    const uid = 'r' + crypto.createHash('sha256').update(target).digest('hex').slice(0, 24);
    if (!(await loadUser(uid))) {
        await saveUser({ id: uid, email: target, name: 'Peninjau pembayaran', picture: null, scopes: [], connectedAt: new Date().toISOString() });
        await kv.set(emailKey(target), uid, { nx: true });
    }
    setCookies(res, sessionCookie(uid));
    return res.redirect(303, '/portal');
}

const actions = {
    orders: (req,res,user) => orders(kv,user,req.body || {}),
    midtransNotify,
    reviewLogin,
    // Identity only. Do not request offline access or replace existing integration grants.
    async identify(req, res) {
        if (!CLIENT_ID || !CLIENT_SECRET) throw fail(500, 'Google sign-in is not set up');
        if (req.body?.email != null && typeof req.body.email !== 'string') return res.redirect(303, '/login?error=email');
        const email = normEmail(req.body?.email);
        if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || req.body.email.trim().length > 200)) {
            return res.redirect(303, '/login?error=email');
        }
        const nonce = (req.body?.intent === 'signup' ? 'signup-' : 'identity-') + crypto.randomBytes(16).toString('hex');
        const binding = email ? mac(nonce + ':' + email) : 'any';
        const params = new URLSearchParams({
            client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: 'code', scope: 'openid email profile',
            state: nonce, ...(email ? {login_hint:email} : {prompt:'select_account'}),
        });
        const state = nonce + '.' + binding;
        res.setHeader('Set-Cookie', `aurora_work_state=${state}.${mac(state)}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
        return res.redirect(303, 'https://accounts.google.com/o/oauth2/v2/auth?' + params);
    },
    async business(req, res, user) {
        return business(user, req.body || {}, google);
    },
    // Start Google sign-in. ?consent=1 forces the consent screen (to get a refresh token or a scope the person unticked).
    async login(req, res) {
        if (!CLIENT_ID || !CLIENT_SECRET) throw fail(500, 'Google sign-in is not set up');
        const extra = Object.hasOwn(businessScopes,req.query.connect) ? req.query.connect : '';
        const nonce = (extra ? extra + '-' : '') + crypto.randomBytes(16).toString('hex');
        const params = new URLSearchParams({
            client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: 'code', scope: extra ? 'openid email profile '+businessScopes[extra] : SCOPES, access_type: 'offline',
            include_granted_scopes: 'true', state: nonce, prompt: extra || req.query.consent ? 'consent' : 'select_account',
        });
        res.setHeader('Set-Cookie', `aurora_work_state=${nonce}.${mac(nonce)}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
        res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
    },
    async callback(req, res) {
        const back = (q) => res.redirect(302, `/work?${q}`);
        const parts = readCookie(req, 'aurora_work_state').split('.');
        const sig = parts.pop();
        const [nonce, binding] = parts;
        const signup = nonce?.startsWith('signup-');
        const identity = signup || nonce?.startsWith('identity-');
        const entry = signup ? '/signup' : '/login';
        if (parts.length !== (identity ? 2 : 1) || !nonce || !sig || !same(sig, mac(parts.join('.'))) || nonce !== String(req.query.state || '')) return back('google=error');
        if (req.query.error || !req.query.code) return identity ? res.redirect(302, entry + '?error=cancelled') : back('google=cancelled');
        const t = await token({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: REDIRECT });
        const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` } }).then((r) => r.json());
        if (!me.sub || !me.email || ![true, 'true'].includes(me.email_verified)) return back('google=error');
        if (identity && binding !== 'any' && !same(binding, mac(nonce + ':' + normEmail(me.email)))) {
            return res.redirect(302, entry + '?error=mismatch');
        }
        const uid = `g${me.sub}`;
        const old = (await loadUser(uid)) || {};
        if (identity) {
            const email = normEmail(me.email);
            const owner = await kv.get(emailKey(email));
            if ((owner && owner !== uid) || (old.email && old.email !== email)) return res.redirect(302, entry + '?error=mismatch');
            if (!old.id && !signup) return res.redirect(302, '/login?error=new');
            await kv.set(emailKey(email), uid, {nx:true});
            if (await kv.get(emailKey(email)) !== uid) return res.redirect(302, entry + '?error=mismatch');
            if (!old.id) {
                const profile = {id:uid, email, name:me.name || email, picture:me.picture || null, scopes:[], connectedAt:new Date().toISOString()};
                if(await kv.set(userKey(uid), seal(profile), {nx:true})) await notify('welcome',email,crypto.randomUUID());
            }
            setCookies(res, sessionCookie(uid), 'aurora_work_state=; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
            return res.redirect(302, '/portal');
        }
        const user = {
            ...old, id: uid, email: normEmail(me.email), name: me.name || me.email, picture: me.picture || null,
            access: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000, refresh: t.refresh_token || old.refresh,
            scopes: String(t.scope || '').split(' '), connectedAt: old.connectedAt || new Date().toISOString(),
        };
        // Google gives a refresh token only on consent; ask once more if we have none.
        if (!user.refresh) return res.redirect(302, '/api/work?a=login&consent=1');
        await saveUser(user);
        await kv.set(emailKey(user.email), uid);
        setCookies(res, sessionCookie(uid), 'aurora_work_state=; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
        if (/^(files|profile)-/.test(nonce)) return res.redirect(302, '/business');
        const missing = !has(user, TASKS_SCOPE) || !has(user, CAL_SCOPE);
        return back(missing ? 'google=partial' : 'google=connected');
    },
    async logout(req, res) {
        setCookies(res, sessionCookie(null));
        return { ok: true };
    },
    async me(req, res, user) {
        if (req.query.tz && /^[A-Za-z_]+\/[A-Za-z_\/-]+$/.test(String(req.query.tz)) && req.query.tz !== user.tz) {
            user.tz = String(req.query.tz);
            await saveUser(user);
        }
        return { id: user.id, email: user.email, name: user.name, picture: user.picture, tz: user.tz || 'Asia/Jakarta', tasks: has(user, TASKS_SCOPE), calendar: has(user, CAL_SCOPE), ai: !!OPENAI_KEY, youtube: user.yt?.channel ? { id: user.yt.channel.id, title: user.yt.channel.title, thumb: user.yt.channel.thumb } : null };
    },
    tasks: (req, res, user) => listTasks(user),
    createTask: (req, res, user) => createTask(user, req.body || {}),
    updateTask: (req, res, user) => updateTask(user, clean(req.body?.id, 200), req.body || {}),
    deleteTask: async (req, res, user) => {
        const id = clean(req.body?.id, 200);
        if (await kv.get(linkKey(id))) throw fail(400, 'This task belongs to a project. Change it in the project.');
        return deleteTask(user, id);
    },
    events: (req, res, user) => listEvents(user, { from: req.query.from, to: req.query.to }),
    createEvent: (req, res, user) => createEvent(user, req.body || {}),
    deleteEvent: (req, res, user) => deleteEvent(user, clean(req.body?.id, 300)),
    projects: (req, res, user) => listProjects(user),
    project: async (req, res, user) => {
        const { p, role } = await mustProject(user, req.query.id);
        return projectView(p, role);
    },
    createProject: (req, res, user) => createProject(user, req.body || {}),
    async updateProject(req, res, user) {
        const { p, role } = await mustProject(user, req.body?.id, 'OWNER');
        const b = req.body;
        if (b.name !== undefined && clean(b.name, 150)) p.name = clean(b.name, 150);
        if (b.description !== undefined) p.description = clean(b.description, 4000);
        if (b.status === 'ACTIVE' || b.status === 'COMPLETED') {
            p.status = b.status;
            p.completedAt = b.status === 'COMPLETED' ? new Date().toISOString() : null;
        }
        await saveProject(p);
        return projectView(p, role);
    },
    async deleteProject(req, res, user) {
        const { p } = await mustProject(user, req.body?.id, 'OWNER');
        await removeProjectData(p);
        return { ok: true };
    },
    async addMember(req, res, user) {
        const { p, role } = await mustProject(user, req.body?.id, 'OWNER');
        const email = normEmail(req.body?.email);
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail(400, 'Write a valid email address');
        if (email === p.ownerEmail) throw fail(400, 'The owner is already in the project');
        const r = req.body?.role === 'VIEWER' ? 'VIEWER' : 'EDITOR';
        const m = p.members.find((x) => x.email === email);
        if (m) m.role = r;
        else {
            if (p.members.length >= 50) throw fail(400, 'A project can have up to 50 members');
            p.members.push({ email, role: r, invitedAt: new Date().toISOString() });
        }
        await kv.sadd(indexKey(email), p.id);
        await saveProject(p);
        return projectView(p, role);
    },
    async removeMember(req, res, user) {
        const email = normEmail(req.body?.email);
        const { p, role } = await mustProject(user, req.body?.id, email === user.email ? 'VIEWER' : 'OWNER');
        if (email === p.ownerEmail) throw fail(400, 'The owner cannot leave; delete the project instead');
        p.members = p.members.filter((m) => m.email !== email);
        for (const item of p.items.filter((i) => i.pic === email)) {
            item.pic = p.ownerEmail;
            await syncItem(p, item);
        }
        await kv.srem(indexKey(email), p.id);
        await saveProject(p);
        return email === user.email ? { left: true } : projectView(p, role);
    },
    addItem: (req, res, user) => addItem(user, req.body?.id, req.body || {}),
    updateItem: (req, res, user) => updateItem(user, req.body?.id, clean(req.body?.item, 80), req.body || {}),
    deleteItem: (req, res, user) => deleteItem(user, req.body?.id, clean(req.body?.item, 80)),
    chat: (req, res, user) => chat(user, req.body || {}),
    ...ytActions,
    // Remove everything Aurora Work keeps about the person and revoke its Google access.
    async deleteAccount(req, res, user) {
        const ids = (await kv.smembers(indexKey(user.email))) || [];
        for (const id of ids) {
            const p = await loadProject(id);
            if (!p) continue;
            if (p.ownerEmail === user.email) await removeProjectData(p);
            else {
                p.members = p.members.filter((m) => m.email !== user.email);
                for (const item of p.items.filter((i) => i.pic === user.email)) {
                    item.pic = p.ownerEmail;
                    await syncItem(p, item);
                }
                await saveProject(p);
            }
        }
        if (user.yt?.refresh) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(user.yt.refresh)}`, { method: 'POST' }).catch(() => {});
        if (user.refresh) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(user.refresh)}`, { method: 'POST' }).catch(() => {});
        await eraseOrders(kv,user.id);
        await kv.del(userKey(user.id), ytKey(user.id), emailKey(user.email), indexKey(user.email));
        setCookies(res, sessionCookie(null));
        return { ok: true };
    },
};

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const name = String(req.query.a || '');
    const action = Object.hasOwn(actions, name) ? actions[name] : null;
    if (!action) return res.status(404).json({ error: 'Unknown action' });
    if (!SECRET) return res.status(500).json({ error: 'Session secret is not set' });
    const reads = ['login', 'callback', 'me', 'tasks', 'events', 'projects', 'project', 'ytConnect', 'ytCallback', 'ytOverview', 'ytVideos', 'ytComments'];
    if (req.method !== (reads.includes(name) ? 'GET' : 'POST')) return res.status(405).json({ error: 'Method not allowed' });
    if (name === 'midtransNotify') {
        try { return await midtransNotify(req, res); }
        catch { return res.status(500).json({ error: 'Try again' }); }
    }
    if (req.method === 'POST' && !allowedWrite(req.headers)) return res.status(403).json({ error: 'Please use Aurora directly.' });
    try {
        if (name === 'identify' || name === 'reviewLogin' || name === 'login' || name === 'callback' || name === 'logout' || name === 'ytCallback') {
            const out = await action(req, res);
            return res.writableEnded ? undefined : res.json(out);
        }
        const uid = sessionUid(req);
        const user = uid ? await loadUser(uid) : null;
        if (!user) return res.status(401).json({ error: 'Please sign in with Google' });
        const out = await action(req, res, user);
        return res.writableEnded ? undefined : res.json(out);
    } catch (error) {
        if (name === 'callback') return res.redirect(302, '/work?google=error');
        if (name === 'ytCallback') return res.redirect(302, '/work?youtube=error#youtube');
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
        return res.status(status).json({ error: status === 500 ? 'Service unavailable. Please try again.' : error.message });
    }
}
