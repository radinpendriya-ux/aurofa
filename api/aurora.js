import {orders} from './_orders.js';
import { sandbox } from './_midtrans.js';
import { desk } from './_desk.js';
// Aurora AI Agent: inbox for Facebook Pages and Instagram professional accounts (PT Aurora Teknologi Nusantara).
// One serverless function, routed by ?a=. A business signs in with Facebook Login for Business, picks one Page (and
// its linked Instagram account), then reads and answers Messenger / Instagram DMs, moderates comments and reads
// insights. Tokens live encrypted in Vercel KV, keyed by the Facebook user; the browser only holds a signed session.
import { allowedWrite, cookieValue, same, startLink, finishLink, ownedBy, renewOnce } from './_security.js';
import { key, userKey, hiddenKey, loadUser, seal, unseal, eraseAccount, changeGrant } from './_accounts.js';
import { kv } from '@vercel/kv';
import crypto from 'node:crypto';
import { searchReport } from './_search.js';
import { today } from './visit.js';
import { del as blobDel } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';

const GRAPH = 'https://graph.facebook.com/v26.0';
const APP_ID = process.env.AURORA_APP_ID || '1211180407761002';
const APP_SECRET = process.env.AURORA_APP_SECRET;
const COOKIE = 'aurora_session';
// Threads is a separate Meta app (Threads use cases cannot be added to a Business app): its own id and secret.
const THREADS_GRAPH = 'https://graph.threads.net/v1.0';
const THREADS_APP_ID = process.env.AURORA_THREADS_APP_ID || '1676496403922948';
const THREADS_APP_SECRET = process.env.AURORA_THREADS_APP_SECRET;
const THREADS_REDIRECT = 'https://www.aurofa.com/api/aurora?a=threadsCallback';
const THREADS_SCOPES = 'threads_basic,threads_content_publish,threads_delete,threads_read_replies,threads_manage_replies,threads_manage_mentions,threads_manage_insights';
// TikTok (TikTok for Developers app "Aurora AI Agent", Login Kit + Content Posting API "Upload to TikTok").
const TIKTOK_API = 'https://open.tiktokapis.com/v2';
const TIKTOK_KEY = process.env.AURORA_TIKTOK_CLIENT_KEY;
const TIKTOK_SECRET = process.env.AURORA_TIKTOK_CLIENT_SECRET;
const TIKTOK_REDIRECT = 'https://www.aurofa.com/api/tiktok-callback';
const TIKTOK_SCOPES = 'user.info.basic,user.info.profile,user.info.stats,video.list,video.upload';
// Videos for TikTok wait in Aurora's Vercel Blob store (a URL prefix verified in the TikTok app) until TikTok pulls them.
const TIKTOK_MEDIA_PREFIX = 'https://bjosfnqccskcmgzk.public.blob.vercel-storage.com/tiktok/';
const SESSION_DAYS = 30;
// Google Ads API (Google Cloud project aurora-ads-517802, Explorer access; developer tokens are gone, the OAuth client's
// project decides access). AURORA_GADS_LOGIN_CUSTOMER = Aurora's manager account (MCC) id, used for client accounts.
const GADS_API = 'https://googleads.googleapis.com/v26';
const GADS_REDIRECT = 'https://www.aurofa.com/api/google-ads-callback';
const gadsKey = (uid) => `aurora:gads:${uid}`;
// LinkedIn Community Management API (app "Aurora Pages" 266882017, verified with the PT Aurora Teknologi Nusantara Page).
const LINKEDIN_REDIRECT = 'https://www.aurofa.com/api/linkedin-callback';
const LINKEDIN_SCOPES = 'r_organization_social w_organization_social rw_organization_admin';
const LINKEDIN_VERSION = '202611';
const linkedinKey = (uid) => `aurora:linkedin:${uid}`;

// Only the account and Page that requested an upload can send it to TikTok.
function uploadKey(user, openId, url) {
    const binding = JSON.stringify([user.id, user.selected, openId, url]);
    return 'aurora:upload:' + crypto.createHash('sha256').update(binding).digest('hex');
}

// ---------- crypto helpers ----------
function sign(uid) {
    const exp = Date.now() + SESSION_DAYS * 86400e3;
    const body = `${uid}.${exp}`;
    return `${body}.${crypto.createHmac('sha256', key()).update(body).digest('hex')}`;
}
function sessionUser(req) {
    const [uid, exp, mac] = cookieValue(req.headers.cookie, COOKIE).split('.');
    if (!uid || !exp || !mac || Number(exp) < Date.now()) return null;
    const good = crypto.createHmac('sha256', key()).update(`${uid}.${exp}`).digest('hex');
    return same(mac, good) ? uid : null;
}
function setSession(res, uid) {
    const value = uid ? encodeURIComponent(sign(uid)) : '';
    const age = uid ? SESSION_DAYS * 86400 : 0;
    res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`);
}

// ---------- Graph API ----------
async function graph(path, token, { method = 'GET', params = {}, body } = {}) {
    const url = new URL(`${GRAPH}/${path.replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    if (token) url.searchParams.set('access_token', token);
    const response = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.error) {
        const err = new Error(json.error?.error_user_msg || json.error?.message || `Graph API ${response.status}`);
        err.status = 400;
        throw err;
    }
    return json;
}

async function threadsGraph(path, token, { method = 'GET', params = {} } = {}) {
    const url = new URL(`${THREADS_GRAPH}/${path.replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    if (token) url.searchParams.set('access_token', token);
    const response = await fetch(url, { method });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.error) throw Object.assign(new Error(json.error?.error_user_msg || json.error?.message || `Threads API ${response.status}`), { status: 400 });
    return json;
}

// The Threads profile connected by this user, unless Meta told us (uninstall / deletion callback) it was removed.
// The token lives (encrypted) under aurora:threads:{threads-user-id}, so the deletion callback can remove it.
// One Threads profile per Page (user.threadsByPage); user.threads is the older single connection, kept for its Page.
function threadsProfile(user) {
    const byPage = user.threadsByPage || {};
    if (user.selected && byPage[user.selected]) return byPage[user.selected];
    // The older single connection belongs to the Page whose Instagram has the same username (Threads uses it).
    const page = (user.pages || []).find((p) => p.id === user.selected);
    if (user.threads && page?.ig?.username === user.threads.username) return user.threads;
    return null;
}
async function threadsOf(user) {
    const profile = threadsProfile(user);
    if (!profile) return null;
    const stored = await kv.get(`aurora:threads:${profile.id}`);
    const t = ownedBy(stored, user.id) && stored.data ? unseal(stored.data) : null;
    // Long-lived tokens last 60 days; refresh them when fewer than 7 days are left.
    if (t && t.expires - Date.now() < 7 * 86400e3) {
        const fresh = await threadsGraph('../refresh_access_token', t.token, { params: { grant_type: 'th_refresh_token' } }).catch(() => null);
        if (fresh?.access_token) {
            t.token = fresh.access_token;
            t.expires = Date.now() + (fresh.expires_in || 5184000) * 1000;
            if (!await changeGrant(`aurora:threads:${profile.id}`, user.id, stored.data, seal(t))) return null;
        }
    }
    return t;
}
function mustThreads(t) {
    if (!t) throw Object.assign(new Error('Connect a Threads profile in Settings first.'), { status: 409 });
    return t;
}
async function threadsPublish(t, params) {
    const container = await threadsGraph(`${t.id}/threads`, t.token, { method: 'POST', params });
    for (let i = 0; i < 10; i++) {
        const st = await threadsGraph(container.id, t.token, { params: { fields: 'status,error_message' } });
        if (st.status === 'FINISHED') break;
        if (st.status === 'ERROR') throw Object.assign(new Error(st.error_message || 'Threads could not process the post.'), { status: 400 });
        await new Promise((r) => setTimeout(r, 1500));
    }
    const done = await threadsGraph(`${t.id}/threads_publish`, t.token, { method: 'POST', params: { creation_id: container.id } });
    const post = await threadsGraph(done.id, t.token, { params: { fields: 'permalink' } }).catch(() => ({}));
    return { id: done.id, link: post.permalink || null };
}

// ---------- TikTok ----------
// One TikTok account per Page (user.tiktokByPage), like Threads. Its tokens live encrypted under aurora:tiktok:{open_id}.
// Access tokens last 2 hours, refresh tokens 180 days; every refresh returns a new refresh token, which replaces the old one.
async function tiktokCall(path, token, { method = 'GET', query, body } = {}) {
    const url = new URL(`${TIKTOK_API}/${path}`);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
    const response = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || (json.error && json.error.code && json.error.code !== 'ok')) {
        const known = {
            spam_risk_too_many_pending_share: 'TikTok allows at most 5 videos waiting in your TikTok inbox per 24 hours. Finish or delete the ones waiting in TikTok, then try again.',
            rate_limit_exceeded: 'TikTok is receiving too many requests. Wait a minute and try again.',
            scope_not_authorized: 'Aurora does not have this TikTok permission. Reconnect TikTok in Settings and allow it.',
            access_token_invalid: 'Your TikTok connection expired. Reconnect TikTok in Settings.',
        };
        const code = json.error?.code;
        throw Object.assign(new Error(known[code] || json.error?.message || `TikTok ${response.status}`), { status: response.status === 401 ? 409 : 400 });
    }
    return json.data || {};
}
async function tiktokToken(params) {
    const response = await fetch(`${TIKTOK_API}/oauth/token/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cache-Control': 'no-cache' },
        body: new URLSearchParams({ client_key: TIKTOK_KEY, client_secret: TIKTOK_SECRET, ...params }),
    });
    const json = await response.json().catch(() => ({}));
    if (!json.access_token) throw Object.assign(new Error(json.error_description || 'TikTok did not return a token'), { status: 400 });
    return json;
}
const tiktokProfile = (user) => (user.selected && user.tiktokByPage?.[user.selected]) || null;
async function tiktokOf(user) {
    const profile = tiktokProfile(user);
    if (!profile) return null;
    const grant = `aurora:tiktok:${profile.openId}`;
    const read = async () => {
        const stored = await kv.get(grant);
        return ownedBy(stored, user.id) && stored.data ? { stored, t: unseal(stored.data) } : null;
    };
    const stale = ({ t }) => t.accessExp < Date.now() + 120e3;
    let current = await read();
    if (current && stale(current)) current = await renewOnce(kv, grant + ':renewing', { read, stale, renew: async ({ stored, t }) => {
        if (t.refreshExp < Date.now()) return null;
        // Every renewal returns a new refresh token and voids the previous one: always keep the one just returned.
        const fresh = await tiktokToken({ grant_type: 'refresh_token', refresh_token: t.refresh });
        Object.assign(t, { access: fresh.access_token, accessExp: Date.now() + fresh.expires_in * 1000, refresh: fresh.refresh_token || t.refresh, refreshExp: fresh.refresh_expires_in ? Date.now() + fresh.refresh_expires_in * 1000 : t.refreshExp, scope: fresh.scope || t.scope });
        return await changeGrant(grant, user.id, stored.data, seal(t)) ? { stored, t } : null;
    } });
    return current?.t || null;
}
function mustTiktok(t) {
    if (!t) throw Object.assign(new Error('Connect TikTok in Settings first.'), { status: 409 });
    return t;
}
// ---------- storage ----------
async function saveUser(uid, user) {
    await kv.set(userKey(uid), seal(user));
    for (const page of user.pages || []) {
        await kv.set(`aurora:page:${page.id}`, uid);
        if (page.ig) await kv.set(`aurora:ig:${page.ig.id}`, page.id);
    }
}
function currentPage(user) {
    return (user.pages || []).find((p) => p.id === user.selected) || null;
}

// ---------- actions ----------
const actions = {
    async orders(req,res,uid){
        if(!isOwner(uid)) throw Object.assign(new Error('Khusus pemilik Aurora.'),{status:403});
        return orders(kv,{id:uid},req.body || {},true);
    },
    async sandbox(req, res, uid) {
        return sandbox({owner:isOwner(uid),uid,body:req.body||{},kv,key:process.env.MIDTRANS_SANDBOX_SERVER_KEY});
    },
    async desk(req, res, uid, user) {
        return desk(req.body || {}, uid, user, mustPage(user), {actions, graph, isOwner, threadsProfile});
    },
    // Public: what the browser needs to start Facebook Login for Business.
    async config() {
        return { appId: APP_ID, configId: process.env.AURORA_LOGIN_CONFIG_ID || null, graphVersion: 'v26.0' };
    },

    // Facebook Login for Business returned a user token: check it is ours, make it long-lived, remember the Pages.
    async login(req, res) {
        const shortToken = String(req.body?.accessToken || '');
        if (!shortToken) throw Object.assign(new Error('Missing access token'), { status: 400 });
        const debug = await graph('debug_token', `${APP_ID}|${APP_SECRET}`, { params: { input_token: shortToken } });
        if (!debug.data?.is_valid || String(debug.data.app_id) !== APP_ID) throw Object.assign(new Error('Invalid login'), { status: 401 });
        const exchanged = await graph('oauth/access_token', null, {
            params: { grant_type: 'fb_exchange_token', client_id: APP_ID, client_secret: APP_SECRET, fb_exchange_token: shortToken },
        });
        const token = exchanged.access_token || shortToken;
        const me = await graph('me', token, { params: { fields: 'id,name' } });
        const old = (await loadUser(me.id)) || {};
        const user = { id: me.id, name: me.name, token, pages: await fetchPages(token), selected: old.selected || null, threads: old.threads, threadsByPage: old.threadsByPage, tiktokByPage: old.tiktokByPage, connectedAt: new Date().toISOString() };
        if (!currentPage(user)) user.selected = null;
        await saveUser(me.id, user);
        setSession(res, me.id);
        return publicUser(user);
    },

    async me(req, res, uid, user) {
        return publicUser(user);
    },

    async refreshPages(req, res, uid, user) {
        user.pages = await fetchPages(user.token);
        if (!currentPage(user)) user.selected = null;
        await saveUser(uid, user);
        return publicUser(user);
    },

    // Choose the Page to manage and subscribe it to this app's webhooks (new messages and comments arrive live).
    async select(req, res, uid, user) {
        const page = (user.pages || []).find((p) => p.id === String(req.body?.pageId));
        if (!page) throw Object.assign(new Error('Page not found'), { status: 404 });
        await subscribePage(page);
        user.selected = page.id;
        await saveUser(uid, user);
        return publicUser(user);
    },

    // Live updates (pages_manage_metadata): is this app subscribed to the Page's webhooks, and switch it on or off.
    async live(req, res, uid, user) {
        const page = mustPage(user);
        const apps = (await graph(`${page.id}/subscribed_apps`, page.token, { params: { fields: 'id,subscribed_fields' } })).data || [];
        const mine = apps.find((a) => String(a.id) === APP_ID);
        return { on: !!mine, fields: mine?.subscribed_fields || [] };
    },
    async setLive(req, res, uid, user) {
        const page = mustPage(user);
        if (req.body?.on) await subscribePage(page);
        else await graph(`${page.id}/subscribed_apps`, page.token, { method: 'DELETE' });
        return actions.live(req, res, uid, user);
    },

    async conversations(req, res, uid, user) {
        const page = await messagingPage(user);
        const platform = req.query.platform === 'instagram' ? 'instagram' : 'messenger';
        const list = platform === 'instagram'
            ? await (req.query.recent ? recentInstagramConversations(page) : instagramConversations(page))
            : (await graph(`${page.id}/conversations`, page.token, {
                params: { platform, fields: 'id,updated_time,unread_count,participants,messages.limit(1){message,created_time,from}', limit: 25 },
            })).data || [];
        return list.map((c) => {
            const other = (c.participants?.data || []).find((p) => p.id !== page.id && p.id !== page.ig?.id) || {};
            const last = c.messages?.data?.[0] || {};
            return { id: c.id, updated: c.updated_time, unread: c.unread_count || 0, contact: { id: other.id, name: other.name || other.username || 'Customer' }, last: last.message || '' };
        });
    },

    async messages(req, res, uid, user) {
        const page = await messagingPage(user);
        const data = await graph(String(req.query.id), page.token, { params: { fields: 'messages.limit(20){id,message,created_time,from,attachments}' } });
        const own = new Set([page.id, page.ig?.id].filter(Boolean));
        return (data.messages?.data || []).reverse().map((m) => ({
            id: m.id, text: m.message || (m.attachments ? '[attachment]' : ''), at: m.created_time, mine: own.has(m.from?.id), from: m.from?.name || m.from?.username || '',
        }));
    },

    // Reply to a person: inside 24 h a normal response; up to 7 days later only as a human agent (HUMAN_AGENT tag).
    async send(req, res, uid, user) {
        const page = await messagingPage(user);
        const { recipient, text, humanAgent } = req.body || {};
        if (!recipient || !String(text || '').trim()) throw Object.assign(new Error('Recipient and text are required'), { status: 400 });
        const body = {
            recipient: { id: String(recipient) },
            message: { text: String(text).slice(0, 1000) },
            messaging_type: humanAgent ? 'MESSAGE_TAG' : 'RESPONSE',
            ...(humanAgent ? { tag: 'HUMAN_AGENT' } : {}),
        };
        return graph(`${page.id}/messages`, page.token, { method: 'POST', body });
    },

    async posts(req, res, uid, user) {
        const page = mustPage(user);
        if (req.query.platform === 'instagram') {
            if (!page.ig) return [];
            const data = await graph(`${page.ig.id}/media`, page.token, {
                params: { fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,comments_count,like_count,comments.limit(10){id,text,username,timestamp,hidden,replies{id,text,username}}', limit: 10, ...(req.query.after ? { after: String(req.query.after).slice(0, 500) } : {}) },
            });
            // Older posts: the caller sends this cursor back as `after`.
            if (data.paging?.next) res?.setHeader('X-After', data.paging.cursors.after);
            const hidden = await hiddenInstagramComments(page);
            return (data.data || []).map((m) => {
                const shown = m.comments?.data || [];
                const missing = hidden.filter((c) => c.media?.id === m.id && !shown.some((x) => x.id === c.id));
                return {
                    id: m.id, text: m.caption || '', image: m.thumbnail_url || m.media_url, link: m.permalink, at: m.timestamp, likes: m.like_count, commentsCount: m.comments_count,
                    comments: [...missing, ...shown].map((c) => ({ id: c.id, text: c.text, from: c.username, at: c.timestamp, hidden: !!c.hidden, replies: (c.replies?.data || []).map((r) => ({ id: r.id, text: r.text, from: r.username })) })),
                };
            });
        }
        const data = await graph(`${page.id}/feed`, page.token, {
            params: { fields: 'id,message,created_time,full_picture,permalink_url,comments.limit(10){id,message,from,created_time,is_hidden,comments{id,message,from}}', limit: 10 },
        });
        return (data.data || []).map((p) => ({
            id: p.id, text: p.message || '', image: p.full_picture, link: p.permalink_url, at: p.created_time,
            comments: (p.comments?.data || []).map((c) => ({ id: c.id, text: c.message, from: c.from?.name || 'Visitor', at: c.created_time, hidden: !!c.is_hidden, replies: (c.comments?.data || []).map((r) => ({ id: r.id, text: r.message, from: r.from?.name })) })),
        }));
    },

    async reply(req, res, uid, user) {
        const page = mustPage(user);
        const { id, text, platform } = req.body || {};
        if (!id || !String(text || '').trim()) throw Object.assign(new Error('Comment and text are required'), { status: 400 });
        return platform === 'instagram'
            ? graph(`${id}/replies`, page.token, { method: 'POST', params: { message: String(text).slice(0, 2000) } })
            : graph(`${id}/comments`, page.token, { method: 'POST', params: { message: String(text).slice(0, 2000) } });
    },

    async hide(req, res, uid, user) {
        const page = mustPage(user);
        const { id, hidden, platform } = req.body || {};
        if (!id) throw Object.assign(new Error('Comment is required'), { status: 400 });
        if (platform !== 'instagram') return graph(String(id), page.token, { method: 'POST', params: { is_hidden: hidden ? 'true' : 'false' } });
        const result = await graph(String(id), page.token, { method: 'POST', params: { hide: hidden ? 'true' : 'false' } });
        await (hidden ? kv.sadd(hiddenKey(page), String(id)) : kv.srem(hiddenKey(page), String(id)));
        return result;
    },

    // Delete a comment or a reply (spam, or the business's own reply written by mistake).
    async remove(req, res, uid, user) {
        const page = mustPage(user);
        const { id } = req.body || {};
        if (!id) throw Object.assign(new Error('Comment is required'), { status: 400 });
        return graph(String(id), page.token, { method: 'DELETE' });
    },

    async insights(req, res, uid, user) {
        const page = mustPage(user);
        const out = { page: null, instagram: null };
        // The last 28 days: Meta's default of one or two days says little about a small Page.
        const now = Math.floor(Date.now() / 1000);
        const range = { since: now - 28 * 86400, until: now };
        const info = await graph(page.id, page.token, { params: { fields: 'name,fan_count,followers_count' } });
        const metrics = await graph(`${page.id}/insights`, page.token, { params: { metric: 'page_post_engagements,page_follows', period: 'day', ...range } }).catch(() => ({ data: [] }));
        out.page = { name: info.name, fans: info.fan_count, followers: info.followers_count, metrics: series(metrics) };
        if (page.ig) {
            const ig = await graph(page.ig.id, page.token, { params: { fields: 'username,followers_count,media_count' } });
            const igm = await graph(`${page.ig.id}/insights`, page.token, { params: { metric: 'reach', period: 'day', ...range } }).catch(() => ({ data: [] }));
            out.instagram = { username: ig.username, followers: ig.followers_count, media: ig.media_count, metrics: series(igm) };
        }
        return out;
    },

    // Business screen (business_management): the portfolios chosen at sign-in, the Pages and Instagram accounts each one
    // owns, and which of them this person already connected to Aurora. Read only.
    async business(req, res, uid, user) {
        const debug = await graph('debug_token', `${APP_ID}|${APP_SECRET}`, { params: { input_token: user.token } });
        const scope = (debug.data?.granular_scopes || []).find((g) => g.scope === 'business_management');
        if (!scope) throw Object.assign(new Error('Business access was not granted. Press "Change permissions" in Settings to add it.'), { status: 403 });
        const all = (await graph('me/businesses', user.token, { params: { fields: 'id,name,verification_status', limit: 50 } })).data || [];
        // No target_ids = every business was allowed.
        const chosen = scope.target_ids?.length ? all.filter((b) => scope.target_ids.includes(b.id)) : all;
        const connected = new Set((user.pages || []).flatMap((p) => [p.id, p.ig?.id]).filter(Boolean));
        const list = (path, fields) => graph(path, user.token, { params: { fields, limit: 50 } }).then((r) => r.data || []).catch(() => null);
        return Promise.all(chosen.slice(0, 10).map(async (b) => {
            const [owned, client] = await Promise.all([
                list(`${b.id}/owned_pages`, 'id,name,instagram_business_account{id,username}'),
                list(`${b.id}/client_pages`, 'id,name'),
            ]);
            // The Instagram professional accounts linked to the Pages this business owns.
            const instagram = owned && owned.map((p) => p.instagram_business_account).filter(Boolean);
            const asset = (a) => ({ id: a.id, name: a.name || (a.username ? `@${a.username}` : a.id), connected: connected.has(a.id), selected: a.id === user.selected });
            return {
                id: b.id, name: b.name, verification: b.verification_status || null,
                pages: owned && owned.map(asset), clientPages: client && client.map(asset), instagram: instagram && instagram.map(asset),
            };
        }));
    },

    // Latest webhook events for the selected Page (filled by api/aurora-webhook.js).
    async events(req, res, uid, user) {
        const page = mustPage(user);
        return (await kv.lrange(`aurora:events:${page.id}`, 0, 19)) || [];
    },

    // Website traffic of aurofa.com for its owner (AURORA_OWNER_IDS, the app-scoped Facebook ids), shown on /traffic.
    async traffic(req, res, uid) {
        if (!isOwner(uid)) throw Object.assign(new Error('Halaman ini hanya untuk pemilik aurofa.com.'), { status: 403 });
        const days = [7, 28, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 28;
        // This period and the one before it, to show the change.
        const dates = Array.from({ length: days * 2 }, (_, i) => today(days * 2 - 1 - i));
        const pipe = kv.pipeline();
        dates.forEach((d) => { pipe.hgetall(`visit:${d}`); pipe.pfcount(`visitors:${d}`); });
        const rows = await pipe.exec();
        const daily = dates.map((date, i) => ({ date, counts: rows[i * 2] || {}, visitors: rows[i * 2 + 1] || 0 }));
        const sum = (list) => {
            const out = { views: 0, visitors: 0, page: {}, source: {}, country: {}, device: {}, click: {} };
            for (const day of list) {
                out.visitors += day.visitors;
                for (const [field, value] of Object.entries(day.counts)) {
                    if (field === 'views') { out.views += Number(value); continue; }
                    const at = field.indexOf(':');
                    const group = out[field.slice(0, at)];
                    if (group) group[field.slice(at + 1)] = (group[field.slice(at + 1)] || 0) + Number(value);
                }
            }
            return out;
        };
        const [search, searchBefore] = await Promise.all([searchReport(today(days + 1), today(2)), searchReport(today(days * 2 + 1), today(days + 2))]);
        return {
            days, from: dates[days], to: dates.at(-1), now: sum(daily.slice(days)), before: sum(daily.slice(0, days)),
            daily: daily.slice(days).map((d) => ({ date: d.date, views: Number(d.counts.views || 0), visitors: d.visitors })),
            search, searchBefore: searchBefore.total || null,
        };
    },

    // ---------- Publish (pages_manage_posts, instagram_content_publish) ----------
    // A photo the business picked in the browser (already resized to a JPEG there). Kept one day under a random id so
    // Facebook and Instagram can fetch it from a public URL while publishing; nothing else links to it.
    async upload(req, res, uid) {
        const data = String(req.body?.data || '');
        if (!/^[A-Za-z0-9+/=]+$/.test(data) || data.length > 1_000_000) throw Object.assign(new Error('Send a JPEG under 700 KB.'), { status: 400 });
        const raw = Buffer.from(data, 'base64');
        if (raw[0] !== 0xff || raw[1] !== 0xd8) throw Object.assign(new Error('Only JPEG images.'), { status: 400 });
        const id = crypto.randomBytes(16).toString('hex');
        await kv.set(`aurora:media:${id}`, data, { ex: 86400 });
        return { url: `https://${req.headers.host}/api/aurora?a=media&id=${id}` };
    },

    // Public: serves an uploaded photo to Facebook / Instagram while they publish it.
    async media(req, res) {
        const id = String(req.query.id || '');
        const data = /^[a-f0-9]{32}$/.test(id) ? await kv.get(`aurora:media:${id}`) : null;
        if (!data) { res.status(404).end(); return undefined; }
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.end(Buffer.from(String(data), 'base64'));
        return undefined;
    },

    // Post to the Facebook Page and/or the linked Instagram account. Instagram needs a photo; Facebook takes text alone.
    async publish(req, res, uid, user) {
        const page = mustPage(user);
        const text = String(req.body?.text || '').trim().slice(0, 2200);
        const image = String(req.body?.image || '').trim();
        const targets = [].concat(req.body?.targets || []).filter((t) => t === 'facebook' || t === 'instagram' || t === 'threads');
        if (!targets.length) throw Object.assign(new Error('Choose Facebook, Instagram or Threads.'), { status: 400 });
        if (image && !/^https:\/\//.test(image)) throw Object.assign(new Error('The photo must be an https:// link.'), { status: 400 });
        if (!text && !image) throw Object.assign(new Error('Write a caption or add a photo.'), { status: 400 });
        const out = {};
        if (targets.includes('instagram')) {
            if (!page.ig) throw Object.assign(new Error('No Instagram professional account is linked to this Page.'), { status: 400 });
            if (!image) throw Object.assign(new Error('Instagram posts need a photo.'), { status: 400 });
            const container = await graph(`${page.ig.id}/media`, page.token, { method: 'POST', params: { image_url: image, caption: text } });
            for (let i = 0; i < 10; i++) {
                const state = await graph(container.id, page.token, { params: { fields: 'status_code' } });
                if (state.status_code === 'FINISHED') break;
                if (state.status_code === 'ERROR') throw Object.assign(new Error('Instagram could not process the photo.'), { status: 400 });
                await new Promise((r) => setTimeout(r, 1500));
            }
            const done = await graph(`${page.ig.id}/media_publish`, page.token, { method: 'POST', params: { creation_id: container.id } });
            const media = await graph(done.id, page.token, { params: { fields: 'permalink' } }).catch(() => ({}));
            out.instagram = { id: done.id, link: media.permalink || null };
        }
        if (targets.includes('facebook')) {
            const done = image
                ? await graph(`${page.id}/photos`, page.token, { method: 'POST', params: { url: image, caption: text } })
                : await graph(`${page.id}/feed`, page.token, { method: 'POST', params: { message: text } });
            const id = done.post_id || done.id;
            const post = await graph(id, page.token, { params: { fields: 'permalink_url' } }).catch(() => ({}));
            out.facebook = { id, link: post.permalink_url || null };
        }
        if (targets.includes('threads')) {
            const t = mustThreads(await threadsOf(user));
            out.threads = await threadsPublish(t, image ? { media_type: 'IMAGE', image_url: image, text: text.slice(0, 500) } : { media_type: 'TEXT', text: text.slice(0, 500) });
        }
        return out;
    },

    // How many Instagram posts the account may still publish today (Meta allows a limited number per 24 hours).
    async publishLimit(req, res, uid, user) {
        const page = mustPage(user);
        if (!page.ig) return null;
        const data = await graph(`${page.ig.id}/content_publishing_limit`, page.token, { params: { fields: 'config,quota_usage' } });
        const row = data.data?.[0] || {};
        return { used: row.quota_usage ?? 0, total: row.config?.quota_total ?? null };
    },

    // Delete a Facebook Page post the business published (for example one posted by mistake).
    async deletePost(req, res, uid, user) {
        const page = mustPage(user);
        const id = String(req.body?.id || '');
        if (!/^\d+_\d+$|^\d+$/.test(id)) throw Object.assign(new Error('Post is required'), { status: 400 });
        return graph(id, page.token, { method: 'DELETE' });
    },

    // ---------- Lead Ads (pages_manage_ads, leads_retrieval) ----------
    // The Page's instant forms and the people who filled them in, so the business can call or message them quickly.
    async leadForms(req, res, uid, user) {
        const page = mustPage(user);
        const data = await graph(`${page.id}/leadgen_forms`, page.token, { params: { fields: 'id,name,status,leads_count,created_time', limit: 25 } });
        return (data.data || []).map((f) => ({ id: f.id, name: f.name, status: f.status, count: f.leads_count ?? null, at: f.created_time }));
    },
    // A simple instant form (name, phone, email) the business can use in a Lead Ad; its privacy link is the business's own.
    async createLeadForm(req, res, uid, user) {
        const page = mustPage(user);
        const name = String(req.body?.name || '').trim().slice(0, 100);
        const privacy = String(req.body?.privacy || '').trim();
        if (!name || !/^https:\/\//.test(privacy)) throw Object.assign(new Error('Form name and an https:// privacy policy link are required.'), { status: 400 });
        const form = await graph(`${page.id}/leadgen_forms`, page.token, {
            method: 'POST',
            params: {
                name,
                locale: 'id_ID',
                questions: JSON.stringify([{ type: 'FULL_NAME' }, { type: 'PHONE' }, { type: 'EMAIL' }]),
                privacy_policy: JSON.stringify({ url: privacy, link_text: 'Kebijakan Privasi' }),
                follow_up_action_url: privacy.replace(/\/[^/]*$/, '/'),
            },
        });
        return { id: form.id };
    },
    async leads(req, res, uid, user) {
        const page = mustPage(user);
        const form = String(req.query.form || '');
        if (!/^\d+$/.test(form)) throw Object.assign(new Error('Form is required'), { status: 400 });
        const data = await graph(`${form}/leads`, page.token, { params: { fields: 'id,created_time,field_data,ad_name,is_organic', limit: 25 } });
        return (data.data || []).map((l) => ({ id: l.id, at: l.created_time, organic: !!l.is_organic, ad: l.ad_name || null, fields: (l.field_data || []).map((f) => ({ name: f.name, value: (f.values || []).join(', ') })) }));
    },

    // ---------- Ads (Marketing API: ads_read, ads_management) ----------
    // The ad accounts this person can open, each campaign's results over a period, and the two changes a small business
    // makes most: pause / resume a campaign and change its daily budget.
    async adAccounts(req, res, uid, user) {
        const data = await adsGraph('me/adaccounts', user.token, { params: { fields: 'id,name,account_status,currency,business{id,name}', limit: 50 } });
        return (data.data || []).map((a) => ({ id: a.id, name: a.name, active: a.account_status === 1, currency: a.currency, business: a.business?.name || null }));
    },
    async adReport(req, res, uid, user) {
        const account = String(req.query.account || '');
        if (!/^act_\d+$/.test(account)) throw Object.assign(new Error('Choose an ad account'), { status: 400 });
        const days = [7, 28, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 28;
        const fields = 'spend,impressions,reach,inline_link_clicks,actions,purchase_roas';
        const [info, total, campaigns] = await Promise.all([
            adsGraph(account, user.token, { params: { fields: 'name,currency' } }),
            adsGraph(`${account}/insights`, user.token, { params: { fields, date_preset: `last_${days}d` } }),
            adsGraph(`${account}/campaigns`, user.token, { params: { fields: `id,name,status,effective_status,objective,daily_budget,insights.date_preset(last_${days}d){${fields}}`, limit: 50 } }),
        ]);
        const offset = MINOR_UNIT_ONE.has(info.currency) ? 1 : 100;
        return {
            account: { id: account, name: info.name, currency: info.currency }, days, total: adResults(total.data?.[0]),
            campaigns: (campaigns.data || []).map((c) => ({
                id: c.id, name: c.name, status: c.status, delivery: c.effective_status, objective: c.objective,
                dailyBudget: c.daily_budget ? Number(c.daily_budget) / offset : null, results: adResults(c.insights?.data?.[0]),
            })),
        };
    },
    async adStatus(req, res, uid, user) {
        const id = String(req.body?.id || '');
        const status = req.body?.status === 'ACTIVE' ? 'ACTIVE' : req.body?.status === 'PAUSED' ? 'PAUSED' : null;
        if (!/^\d+$/.test(id) || !status) throw Object.assign(new Error('Campaign and status are required'), { status: 400 });
        await adsGraph(id, user.token, { method: 'POST', params: { status } });
        return { id, status };
    },
    // Daily budget of a campaign that has one (campaign budget); in the account's currency, e.g. 50000 = Rp50.000.
    async adBudget(req, res, uid, user) {
        const id = String(req.body?.id || '');
        const amount = Number(req.body?.dailyBudget);
        if (!/^\d+$/.test(id) || !Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error('Campaign and a daily budget are required'), { status: 400 });
        const campaign = await adsGraph(id, user.token, { params: { fields: 'daily_budget,account{currency}' } });
        if (!campaign.daily_budget) throw Object.assign(new Error('This campaign sets its budget per ad set. Change it in Ads Manager.'), { status: 400 });
        const offset = MINOR_UNIT_ONE.has(campaign.account?.currency) ? 1 : 100;
        await adsGraph(id, user.token, { method: 'POST', params: { daily_budget: Math.round(amount * offset) } });
        return { id, dailyBudget: Math.round(amount * offset) / offset };
    },

    // ---------- Google Ads (scope adwords, read-only reports) ----------
    async googleAdsConnect(req, res, uid, user) {
        if (!process.env.AURORA_GADS_CLIENT_ID) return res.writeHead(302, { Location: '/app?googleads=off' }).end();
        const state = await startLink(kv, 'gads', uid, user.selected, cookieValue(req.headers.cookie, COOKIE));
        res.writeHead(302, { Location: `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: process.env.AURORA_GADS_CLIENT_ID, redirect_uri: GADS_REDIRECT, response_type: 'code', scope: 'https://www.googleapis.com/auth/adwords', access_type: 'offline', prompt: 'consent', state })}` }).end();
    },
    async googleAdsCallback(req, res) {
        const back = (q) => res.writeHead(302, { Location: `/app?${q}` }).end();
        const uid = sessionUser(req);
        const account = uid && await loadUser(uid);
        if (!account || !await finishLink(kv, 'gads', uid, account.selected, cookieValue(req.headers.cookie, COOKIE), req.query.state)) return back('googleads=error');
        if (!req.query.code) return back('googleads=cancelled');
        const tok = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code: String(req.query.code), client_id: process.env.AURORA_GADS_CLIENT_ID, client_secret: process.env.AURORA_GADS_CLIENT_SECRET, redirect_uri: GADS_REDIRECT, grant_type: 'authorization_code' }) })).json();
        if (!tok.refresh_token) return back('googleads=error');
        await kv.set(gadsKey(uid), seal({ refresh: tok.refresh_token, at: Date.now() }));
        return back('googleads=connected');
    },
    async googleAdsDisconnect(req, res, uid) {
        const stored = await kv.get(gadsKey(uid));
        const grant = stored && unseal(stored);
        if (grant?.refresh) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(grant.refresh)}`, { method: 'POST' }).catch(() => {});
        await kv.del(gadsKey(uid));
        return { connected: false };
    },
    // The Google Ads accounts this person can open (directly or under Aurora's manager account) and, for one of them,
    // cost, clicks and conversions per campaign over 7 / 28 / 90 days.
    async googleAdsReport(req, res, uid) {
        const stored = await kv.get(gadsKey(uid));
        const grant = stored && unseal(stored);
        if (!grant?.refresh) return { connected: false };
        const auth = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: process.env.AURORA_GADS_CLIENT_ID, client_secret: process.env.AURORA_GADS_CLIENT_SECRET, refresh_token: grant.refresh, grant_type: 'refresh_token' }) })).json();
        if (!auth.access_token) return { connected: false, error: 'Google Ads access ended. Connect again.' };
        const call = async (path, { body, login } = {}) => {
            const r = await fetch(`${GADS_API}/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json', ...(login ? { 'login-customer-id': login } : {}) }, body: body ? JSON.stringify(body) : undefined });
            const data = await r.json().catch(() => ({}));
            if (!r.ok) {
                const err = (Array.isArray(data) ? data[0] : data)?.error || {};
                const detail = (err.details || []).flatMap((d) => d.errors || [])[0];
                const code = detail ? Object.values(detail.errorCode || {})[0] : '';
                const known = { CUSTOMER_NOT_ENABLED: 'This Google Ads account is cancelled or not active yet. Turn it on again in Google Ads to see its campaigns.', USER_PERMISSION_DENIED: 'Your Google account cannot open this Google Ads account.' };
                throw Object.assign(new Error(known[code] || detail?.message || err.message || `Google Ads ${r.status}`), { status: 400, code });
            }
            return data;
        };
        const mcc = String(process.env.AURORA_GADS_LOGIN_CUSTOMER || '').replace(/\D/g, '');
        const direct = ((await call('customers:listAccessibleCustomers')).resourceNames || []).map((n) => n.split('/')[1]);
        const rows = (stream) => (Array.isArray(stream) ? stream : [stream]).flatMap((b) => b.results || []);
        const accounts = new Map();
        for (const id of direct.slice(0, 20)) {
            const info = rows(await call(`customers/${id}/googleAds:searchStream`, { body: { query: 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager, customer.status FROM customer' } }).catch(() => []))[0]?.customer;
            if (info) accounts.set(String(info.id), { id: String(info.id), name: info.descriptiveName || String(info.id), currency: info.currencyCode, manager: !!info.manager, status: info.status, login: null });
        }
        if (mcc && accounts.has(mcc)) {
            const kids = rows(await call(`customers/${mcc}/googleAds:searchStream`, { login: mcc, body: { query: 'SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.level = 1' } }).catch(() => []));
            for (const k of kids) { const c = k.customerClient; accounts.set(String(c.id), { id: String(c.id), name: c.descriptiveName || String(c.id), currency: c.currencyCode, manager: !!c.manager, status: c.status, login: mcc }); }
        }
        const list = [...accounts.values()];
        const chosen = list.find((a) => a.id === String(req.query.customer || '').replace(/\D/g, '')) || list.find((a) => !a.manager && a.status === 'ENABLED') || list.find((a) => !a.manager);
        if (!chosen) return { connected: true, accounts: list, report: null };
        const days = [7, 28, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 28;
        const during = days === 7 ? 'LAST_7_DAYS' : days === 28 ? 'LAST_30_DAYS' : null;
        const since = new Date(Date.now() - days * 86400e3).toISOString().slice(0, 10), until = new Date().toISOString().slice(0, 10);
        const where = during ? `segments.date DURING ${during}` : `segments.date BETWEEN '${since}' AND '${until}'`;
        let campaigns;
        try { campaigns = rows(await call(`customers/${chosen.id}/googleAds:searchStream`, { login: chosen.login, body: { query: `SELECT campaign.id, campaign.name, campaign.status, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE ${where}` } })); } catch (error) { return { connected: true, accounts: list, report: { account: chosen, days, error: error.message } }; }
        const out = campaigns.map((r) => ({ id: r.campaign.id, name: r.campaign.name, status: r.campaign.status, cost: Number(r.metrics?.costMicros || 0) / 1e6, impressions: Number(r.metrics?.impressions || 0), clicks: Number(r.metrics?.clicks || 0), conversions: Number(r.metrics?.conversions || 0), value: Number(r.metrics?.conversionsValue || 0) }));
        const total = out.reduce((t, c) => ({ cost: t.cost + c.cost, impressions: t.impressions + c.impressions, clicks: t.clicks + c.clicks, conversions: t.conversions + c.conversions, value: t.value + c.value }), { cost: 0, impressions: 0, clicks: 0, conversions: 0, value: 0 });
        return { connected: true, accounts: list, report: { account: chosen, days, total, campaigns: out } };
    },

    // ---------- LinkedIn Pages (Community Management API) ----------
    async linkedinConnect(req, res, uid, user) {
        if (!process.env.AURORA_LINKEDIN_CLIENT_ID) return res.writeHead(302, { Location: '/app?linkedin=off' }).end();
        const state = await startLink(kv, 'linkedin', uid, user.selected, cookieValue(req.headers.cookie, COOKIE));
        res.writeHead(302, { Location: `https://www.linkedin.com/oauth/v2/authorization?${new URLSearchParams({ response_type: 'code', client_id: process.env.AURORA_LINKEDIN_CLIENT_ID, redirect_uri: LINKEDIN_REDIRECT, scope: LINKEDIN_SCOPES, state })}` }).end();
    },
    async linkedinCallback(req, res) {
        const back = (q) => res.writeHead(302, { Location: `/app?${q}` }).end();
        const uid = sessionUser(req);
        const account = uid && await loadUser(uid);
        if (!account || !await finishLink(kv, 'linkedin', uid, account.selected, cookieValue(req.headers.cookie, COOKIE), req.query.state)) return back('linkedin=error');
        if (req.query.error) return back(`linkedin=${req.query.error === 'user_cancelled_authorize' || req.query.error === 'user_cancelled_login' ? 'cancelled' : /scope/.test(req.query.error) ? 'pending' : 'error'}`);
        const tok = await (await fetch('https://www.linkedin.com/oauth/v2/accessToken', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: LINKEDIN_REDIRECT, client_id: process.env.AURORA_LINKEDIN_CLIENT_ID, client_secret: process.env.AURORA_LINKEDIN_CLIENT_SECRET }) })).json().catch(() => ({}));
        if (!tok.access_token) return back('linkedin=error');
        await kv.set(linkedinKey(uid), seal({ token: tok.access_token, until: Date.now() + (tok.expires_in || 0) * 1000, refresh: tok.refresh_token || null, refreshUntil: tok.refresh_token_expires_in ? Date.now() + tok.refresh_token_expires_in * 1000 : null }));
        return back('linkedin=connected');
    },
    async linkedinDisconnect(req, res, uid) {
        const grant = await linkedinGrant(uid).catch(() => null);
        if (grant?.token) await fetch('https://www.linkedin.com/oauth/v2/revoke', { method: 'POST', body: new URLSearchParams({ token: grant.token, client_id: process.env.AURORA_LINKEDIN_CLIENT_ID, client_secret: process.env.AURORA_LINKEDIN_CLIENT_SECRET }) }).catch(() => {});
        await kv.del(linkedinKey(uid));
        return { connected: false };
    },
    // The LinkedIn Pages this person administers, with followers and post totals of the chosen one.
    async linkedinPages(req, res, uid) {
        const grant = await linkedinGrant(uid);
        if (!grant) return { connected: false };
        const acls = await linkedin('organizationAcls', grant.token, { params: { q: 'roleAssignee', role: 'ADMINISTRATOR', state: 'APPROVED', count: 50 } });
        const ids = [...new Set((acls.elements || []).map((e) => String(e.organization || '').split(':').pop()).filter((id) => /^\d+$/.test(id)))];
        const pages = await Promise.all(ids.slice(0, 20).map(async (id) => {
            const o = await linkedin(`organizations/${id}`, grant.token).catch(() => ({}));
            return { id, name: o.localizedName || id, vanity: o.vanityName || null };
        }));
        const page = pages.find((p) => p.id === String(req.query.page || '')) || pages[0];
        if (!page) return { connected: true, pages, page: null };
        const urn = `urn:li:organization:${page.id}`;
        const [size, share] = await Promise.all([
            linkedin(`networkSizes/${encodeURIComponent(urn)}`, grant.token, { params: { edgeType: 'COMPANY_FOLLOWED_BY_MEMBER' } }).catch(() => ({})),
            linkedin('organizationalEntityShareStatistics', grant.token, { params: { q: 'organizationalEntity', organizationalEntity: urn } }).catch(() => ({})),
        ]);
        const total = share.elements?.[0]?.totalShareStatistics || {};
        return { connected: true, pages, page: { ...page, followers: size.firstDegreeSize ?? null, impressions: total.impressionCount ?? null, clicks: total.clickCount ?? null, reactions: total.likeCount ?? null, comments: total.commentCount ?? null, engagement: total.engagement ?? null } };
    },
    // The Page's latest posts with their comments.
    async linkedinPosts(req, res, uid) {
        const grant = await mustLinkedin(uid);
        const page = linkedinPageId(req.query.page);
        const urn = `urn:li:organization:${page}`;
        const data = await linkedin('posts', grant.token, { params: { q: 'author', author: urn, count: 10, sortBy: 'LAST_MODIFIED' } });
        return Promise.all((data.elements || []).map(async (p) => {
            const comments = await linkedin(`socialActions/${encodeURIComponent(p.id)}/comments`, grant.token, { params: { count: 20 } }).catch(() => ({ elements: [] }));
            return { id: p.id, text: p.commentary || '', at: p.publishedAt || p.createdAt || null, link: `https://www.linkedin.com/feed/update/${p.id}/`,
                comments: (comments.elements || []).map((c) => ({ id: c.$URN || c.id, text: c.message?.text || '', at: c.created?.time || null, mine: c.actor === urn })) };
        }));
    },
    // Publish text, with an optional picture from the Publish upload or a public https link, as the Page.
    async linkedinPublish(req, res, uid) {
        const grant = await mustLinkedin(uid);
        const page = linkedinPageId(req.body?.page);
        const text = String(req.body?.text || '').trim();
        if (!text || text.length > 3000) throw Object.assign(new Error('Write between 1 and 3000 characters.'), { status: 400 });
        const urn = `urn:li:organization:${page}`;
        const post = { author: urn, commentary: linkedinText(text), visibility: 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false };
        const image = String(req.body?.image || '');
        if (image) {
            let type, bytes;
            const own = image.match(/^https:\/\/(?:www\.)?aurofa\.com\/api\/aurora\?a=media&id=([a-f0-9]{32})$/);
            if (own) {
                const data = await kv.get(`aurora:media:${own[1]}`);
                if (!data) throw Object.assign(new Error('The uploaded picture expired. Choose it again.'), { status: 400 });
                type = 'image/jpeg'; bytes = Buffer.from(String(data), 'base64');
            } else {
                if (!/^https:\/\/[^/]+\//.test(image)) throw Object.assign(new Error('The picture must be an https link.'), { status: 400 });
                const pic = await fetch(image, { signal: AbortSignal.timeout(10000), redirect: 'error' }).catch(() => null);
                type = pic?.headers.get('content-type')?.split(';')[0] || '';
                if (!pic?.ok || !/^image\/(jpeg|png|gif)$/.test(type)) throw Object.assign(new Error('The picture must be a JPG, PNG or GIF link.'), { status: 400 });
                bytes = Buffer.from(await pic.arrayBuffer());
            }
            if (bytes.length > 8 * 1024 * 1024) throw Object.assign(new Error('The picture is larger than 8 MB.'), { status: 400 });
            const init = await linkedin('images?action=initializeUpload', grant.token, { method: 'POST', body: { initializeUploadRequest: { owner: urn } } });
            const up = await fetch(init.value.uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${grant.token}`, 'Content-Type': type }, body: bytes });
            if (!up.ok) throw Object.assign(new Error('LinkedIn did not accept the picture.'), { status: 400 });
            post.content = { media: { id: init.value.image, altText: String(req.body?.alt || '').slice(0, 300) } };
        }
        const made = await linkedin('posts', grant.token, { method: 'POST', body: post, raw: true });
        return { id: made.headers.get('x-restli-id') };
    },
    async linkedinComment(req, res, uid) {
        const grant = await mustLinkedin(uid);
        const page = linkedinPageId(req.body?.page);
        const post = String(req.body?.post || '');
        const text = String(req.body?.text || '').trim();
        if (!/^urn:li:(share|ugcPost):\d+$/.test(post) || !text || text.length > 1250) throw Object.assign(new Error('Write a reply of up to 1250 characters.'), { status: 400 });
        await linkedin(`socialActions/${encodeURIComponent(post)}/comments`, grant.token, { method: 'POST', body: { actor: `urn:li:organization:${page}`, object: post, message: { text } } });
        return { ok: true };
    },
    async linkedinDeletePost(req, res, uid) {
        const grant = await mustLinkedin(uid);
        const post = String(req.body?.post || '');
        if (!/^urn:li:(share|ugcPost):\d+$/.test(post)) throw Object.assign(new Error('Unknown post'), { status: 400 });
        await linkedin(`posts/${encodeURIComponent(post)}`, grant.token, { method: 'DELETE', raw: true });
        return { ok: true };
    },

    // ---------- Threads (separate Meta app, Threads Login) ----------
    // Bind the one-time callback to this session and Page.
    async threadsConnect(req, res, uid, user) {
        const state = await startLink(kv, 'threads', uid, user.selected, cookieValue(req.headers.cookie, COOKIE));
        const url = `https://threads.net/oauth/authorize?${new URLSearchParams({ client_id: THREADS_APP_ID, redirect_uri: THREADS_REDIRECT, scope: THREADS_SCOPES, response_type: 'code', state })}`;
        res.writeHead(302, { Location: url }).end();
    },
    // Public: Threads sends the person back here with a code.
    async threadsCallback(req, res) {
        const back = (q) => res.writeHead(302, { Location: `/app?${q}` }).end();
        const uid = sessionUser(req);
        const account = uid && await loadUser(uid);
        if (!account || !await finishLink(kv, 'threads', uid, account.selected, cookieValue(req.headers.cookie, COOKIE), req.query.state)) return back('threads=error');
        if (!req.query.code) return back('threads=cancelled');
        const form = new URLSearchParams({ client_id: THREADS_APP_ID, client_secret: THREADS_APP_SECRET, grant_type: 'authorization_code', redirect_uri: THREADS_REDIRECT, code: String(req.query.code).replace(/#_$/, '') });
        const short = await (await fetch('https://graph.threads.net/oauth/access_token', { method: 'POST', body: form })).json();
        if (!short.access_token) return back('threads=error');
        const long = await threadsGraph('../access_token', null, { params: { grant_type: 'th_exchange_token', client_secret: THREADS_APP_SECRET, access_token: short.access_token } }).catch(() => ({}));
        const token = long.access_token || short.access_token;
        const me = await threadsGraph('me', token, { params: { fields: 'id,username,threads_profile_picture_url' } });
        const user = await loadUser(uid);
        if (!user || user.selected !== account.selected) return back('threads=error');
        const profile = { id: me.id, username: me.username, picture: me.threads_profile_picture_url || null };
        await kv.set(`aurora:threads:${me.id}`, { uid, data: seal({ ...profile, token, expires: Date.now() + (long.expires_in || 3600) * 1000 }) });
        user.threadsByPage = { ...(user.threadsByPage || {}), ...(user.selected ? { [user.selected]: profile } : {}) };
        if (!user.selected) user.threads = profile;
        await saveUser(uid, user);
        return back('threads=connected');
    },
    async threadsDisconnect(req, res, uid, user) {
        const profile = threadsProfile(user);
        if (profile) await changeGrant(`aurora:threads:${profile.id}`, uid);
        if (user.threadsByPage && user.selected) delete user.threadsByPage[user.selected];
        if (profile && user.threads?.id === profile.id) delete user.threads;
        await saveUser(uid, user);
        return publicUser(user);
    },
    // The profile's recent threads with their replies (threads_basic, threads_read_replies).
    async threadsPosts(req, res, uid, user) {
        const t = mustThreads(await threadsOf(user));
        const data = await threadsGraph(`${t.id}/threads`, t.token, { params: { fields: 'id,text,media_type,media_url,thumbnail_url,permalink,timestamp', limit: 10 } });
        return Promise.all((data.data || []).map(async (p) => {
            const replies = await threadsGraph(`${p.id}/replies`, t.token, { params: { fields: 'id,text,username,timestamp,hide_status', reverse: false } }).catch(() => ({ data: [] }));
            return { id: p.id, text: p.text || '', image: p.thumbnail_url || (p.media_type === 'IMAGE' ? p.media_url : null), link: p.permalink, at: p.timestamp,
                replies: (replies.data || []).map((r) => ({ id: r.id, text: r.text || '', from: r.username, at: r.timestamp, hidden: r.hide_status === 'HIDDEN' })) };
        }));
    },
    // Reply publicly under a thread or a reply (threads_manage_replies + threads_content_publish).
    async threadsReply(req, res, uid, user) {
        const t = mustThreads(await threadsOf(user));
        const { id, text } = req.body || {};
        if (!id || !String(text || '').trim()) throw Object.assign(new Error('Reply and text are required'), { status: 400 });
        return threadsPublish(t, { media_type: 'TEXT', text: String(text).slice(0, 500), reply_to_id: String(id) });
    },
    // Hide or show a reply to the business's thread (threads_manage_replies).
    async threadsHide(req, res, uid, user) {
        const t = mustThreads(await threadsOf(user));
        const { id, hidden } = req.body || {};
        if (!id) throw Object.assign(new Error('Reply is required'), { status: 400 });
        return threadsGraph(`${id}/manage_reply`, t.token, { method: 'POST', params: { hide: hidden ? 'true' : 'false' } });
    },
    // Delete one of the business's own threads (threads_delete).
    async threadsRemove(req, res, uid, user) {
        const t = mustThreads(await threadsOf(user));
        const id = String(req.body?.id || '');
        if (!/^\d+$/.test(id)) throw Object.assign(new Error('Thread is required'), { status: 400 });
        return threadsGraph(id, t.token, { method: 'DELETE' });
    },
    // Posts by other people that mention the profile (threads_manage_mentions).
    async threadsMentions(req, res, uid, user) {
        const t = mustThreads(await threadsOf(user));
        const data = await threadsGraph(`${t.id}/mentions`, t.token, { params: { fields: 'id,text,username,permalink,timestamp', limit: 20 } });
        return (data.data || []).map((m) => ({ id: m.id, text: m.text || '', from: m.username, link: m.permalink, at: m.timestamp }));
    },
    // Profile totals for the last 28 days (threads_manage_insights).
    async threadsInsights(req, res, uid, user) {
        const t = mustThreads(await threadsOf(user));
        const now = Math.floor(Date.now() / 1000);
        const data = await threadsGraph(`${t.id}/threads_insights`, t.token, { params: { metric: 'views,likes,replies,reposts,followers_count', since: now - 28 * 86400, until: now } });
        const out = {};
        for (const m of data.data || []) out[m.name] = m.total_value?.value ?? (m.values || []).reduce((a, v) => a + (Number(v.value) || 0), 0);
        return { username: t.username, ...out };
    },

    // ---------- TikTok (Login Kit, Display data, Upload to TikTok) ----------
    // Start TikTok Login Kit for the chosen Page. The callback consumes a single-use state tied to this session and Page.
    async tiktokConnect(req, res, uid, user) {
        if (!TIKTOK_KEY || !TIKTOK_SECRET) throw Object.assign(new Error('TikTok is not configured yet.'), { status: 500 });
        if (!user.selected) { res.writeHead(302, { Location: '/app?tiktok=page' }).end(); return; }
        const state = await startLink(kv, 'tiktok', uid, user.selected, cookieValue(req.headers.cookie, COOKIE));
        const url = `https://www.tiktok.com/v2/auth/authorize/?${new URLSearchParams({ client_key: TIKTOK_KEY, scope: TIKTOK_SCOPES, response_type: 'code', redirect_uri: TIKTOK_REDIRECT, state, disable_auto_auth: '1' })}`;
        res.writeHead(302, { Location: url }).end();
    },
    // Public: TikTok sends the person back here (https://www.aurofa.com/api/tiktok-callback, a rewrite to this action).
    async tiktokCallback(req, res) {
        const back = (q) => res.writeHead(302, { Location: `/app?${q}` }).end();
        const uid = sessionUser(req);
        const account = uid && await loadUser(uid);
        if (!account || !await finishLink(kv, 'tiktok', uid, account.selected, cookieValue(req.headers.cookie, COOKIE), req.query.state)) return back('tiktok=error');
        if (req.query.error || !req.query.code) return back('tiktok=cancelled');
        const tok = await tiktokToken({ code: String(req.query.code), grant_type: 'authorization_code', redirect_uri: TIKTOK_REDIRECT }).catch(() => null);
        if (!tok) return back('tiktok=error');
        const me = await tiktokCall('user/info/', tok.access_token, { query: { fields: 'open_id,avatar_url,display_name,username' } }).then((d) => d.user || {}).catch(() => ({}));
        const user = await loadUser(uid);
        if (!user?.selected || user.selected !== account.selected) return back('tiktok=error');
        const profile = { openId: tok.open_id, username: me.username || null, name: me.display_name || null, picture: me.avatar_url || null };
        await kv.set(`aurora:tiktok:${tok.open_id}`, { uid, data: seal({ ...profile, access: tok.access_token, accessExp: Date.now() + tok.expires_in * 1000, refresh: tok.refresh_token, refreshExp: Date.now() + tok.refresh_expires_in * 1000, scope: tok.scope }) });
        user.tiktokByPage = { ...(user.tiktokByPage || {}), [user.selected]: profile };
        await saveUser(uid, user);
        return back(`tiktok=${(tok.scope || '').includes('video.upload') ? 'connected' : 'partial'}`);
    },
    // Disconnect: revoke the token at TikTok (Aurora leaves the person's connected apps) and forget it here.
    async tiktokDisconnect(req, res, uid, user) {
        const profile = tiktokProfile(user);
        if (profile) {
            const t = await tiktokOf(user).catch(() => null);
            const revoked = t && await fetch(`${TIKTOK_API}/oauth/revoke/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_key: TIKTOK_KEY, client_secret: TIKTOK_SECRET, token: t.access }), signal: AbortSignal.timeout(5000) }).then(response => response.ok).catch(() => false);
            await changeGrant(`aurora:tiktok:${profile.openId}`, uid);
            delete user.tiktokByPage[user.selected];
            await saveUser(uid, user);
            if (!revoked) return { ...publicUser(user), revokePending: true };
        }
        return publicUser(user);
    },
    // Profile and totals (user.info.basic, user.info.profile, user.info.stats), read live.
    async tiktokProfile(req, res, uid, user) {
        const t = mustTiktok(await tiktokOf(user));
        const data = await tiktokCall('user/info/', t.access, { query: { fields: 'open_id,avatar_url,display_name,username,bio_description,profile_deep_link,is_verified,follower_count,following_count,likes_count,video_count' } });
        return data.user || {};
    },
    // The account's public videos with their numbers (video.list), newest first, 20 per page.
    async tiktokVideos(req, res, uid, user) {
        const t = mustTiktok(await tiktokOf(user));
        const cursor = Number(req.query.cursor) || undefined;
        const data = await tiktokCall('video/list/', t.access, {
            method: 'POST',
            query: { fields: 'id,title,video_description,cover_image_url,share_url,create_time,duration,view_count,like_count,comment_count,share_count' },
            body: { max_count: 20, ...(cursor ? { cursor } : {}) },
        });
        return { videos: data.videos || [], cursor: data.cursor || null, more: !!data.has_more };
    },
    // A short-lived token that lets the browser put one video straight into Aurora's Blob store (videos are too big
    // to pass through this function). Only under tiktok/, only video types, at most 1 GB.
    async tiktokUploadToken(req, res, uid, user) {
        const t = mustTiktok(await tiktokOf(user));
        const extension = String(req.body?.name || '').match(/\.(mp4|mov|webm)$/i)?.[1].toLowerCase() || 'mp4';
        const filename = crypto.randomBytes(24).toString('hex') + '.' + extension;
        const pathname = 'tiktok/' + filename;
        const clientToken = await generateClientTokenFromReadWriteToken({
            pathname, allowedContentTypes: ['video/mp4', 'video/quicktime', 'video/webm'], maximumSizeInBytes: 1024 * 1024 * 1024,
            validUntil: Date.now() + 30 * 60e3, addRandomSuffix: false,
        });
        await kv.set(uploadKey(user, t.openId, TIKTOK_MEDIA_PREFIX + filename), 'ready', { ex: 3600 });
        return { pathname, clientToken };
    },
    // Send the uploaded video to the creator's TikTok inbox (video.upload, PULL_FROM_URL from the verified prefix).
    // The creator finishes it in the TikTok app (sound, effects, caption, privacy) and posts it there.
    async tiktokSend(req, res, uid, user) {
        const t = mustTiktok(await tiktokOf(user));
        const url = String(req.body?.url || '');
        if (!url.startsWith(TIKTOK_MEDIA_PREFIX) || await kv.getdel(uploadKey(user, t.openId, url)) !== 'ready') throw Object.assign(new Error('Upload the video first.'), { status: 400 });
        const data = await tiktokCall('post/publish/inbox/video/init/', t.access, { method: 'POST', body: { source_info: { source: 'PULL_FROM_URL', video_url: url } } });
        await kv.set(`aurora:ttpub:${data.publish_id}`, url, { ex: 86400 });
        return { id: data.publish_id };
    },
    // Where the video is: TikTok downloading it, waiting in the creator's inbox, or failed. Once TikTok has it, the
    // copy in Aurora's store is deleted.
    async tiktokStatus(req, res, uid, user) {
        const t = mustTiktok(await tiktokOf(user));
        const id = String(req.body?.id || '');
        if (!/^[\w.~:-]{1,100}$/.test(id)) throw Object.assign(new Error('Video is required'), { status: 400 });
        const data = await tiktokCall('post/publish/status/fetch/', t.access, { method: 'POST', body: { publish_id: id } });
        if (['SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE', 'FAILED'].includes(data.status)) {
            const url = await kv.get(`aurora:ttpub:${id}`);
            if (typeof url === 'string' && url.startsWith(TIKTOK_MEDIA_PREFIX)) {
                try {
                    await blobDel(url);
                    await kv.del(`aurora:ttpub:${id}`);
                } catch {
                    console.error('Aurora TikTok video deletion deferred to scheduled cleanup');
                }
            }
        }
        return { status: data.status, reason: data.fail_reason || null };
    },

    // WhatsApp numbers of Aurora's clients (owner only): the last events api/aurora-webhook.js kept for one number.
    async waEvents(req, res, uid) {
        if (!isOwner(uid)) throw Object.assign(new Error('Hanya pemilik.'), { status: 403 });
        const number = String(req.query.number || '').replace(/\D/g, '');
        if (!number) throw Object.assign(new Error('number wajib'), { status: 400 });
        return (await kv.lrange(`aurora:wa:${number}`, 0, 49)) || [];
    },

    // Reply from a client's WhatsApp number (owner only), with the "Aurora - Klien" system user token. Only numbers whose
    // events Aurora keeps (clients connected through Coexistence), plain text, inside the customer's 24-hour window.
    async waSend(req, res, uid) {
        if (!isOwner(uid)) throw Object.assign(new Error('Hanya pemilik.'), { status: 403 });
        const number = String(req.body?.number || '').replace(/\D/g, '');
        const to = String(req.body?.to || '').replace(/\D/g, '');
        const text = String(req.body?.text || '').trim();
        if (!number || !to || !text || text.length > 4096) throw Object.assign(new Error('number, to dan text wajib (teks maks. 4096).'), { status: 400 });
        if (!(await kv.exists(`aurora:wa:${number}`))) throw Object.assign(new Error('Nomor ini bukan nomor klien Aurora.'), { status: 400 });
        const token = process.env.AURORA_CLIENT_WA_TOKEN;
        if (!token) throw Object.assign(new Error('AURORA_CLIENT_WA_TOKEN belum diisi.'), { status: 500 });
        const response = await fetch(`${GRAPH}/${number}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
        });
        const json = await response.json();
        if (!response.ok) throw Object.assign(new Error(json.error?.message || `WhatsApp ${response.status}`), { status: 502 });
        return { id: json.messages?.[0]?.id || null };
    },

    async logout(req, res) {
        setSession(res, null);
        return { ok: true };
    },

    // Remove everything Aurora keeps for this user (same as the data deletion callback).
    async deleteData(req, res, uid, user) {
        await eraseAccount(uid, user);
        setSession(res, null);
        return { ok: true };
    },
};

// Instagram often refuses a nested conversation list ("Please reduce the amount of data"), also for small ones. So the
// threads are listed bare, with fewer per try while Meta refuses, and each thread's details are read on their own.
async function instagramConversations(page) {
    let threads = null;
    let refusal = null;
    for (const limit of [10, 5, 3, 1]) {
        try {
            threads = (await graph(`${page.id}/conversations`, page.token, { params: { platform: 'instagram', fields: 'id,updated_time', limit } })).data || [];
            break;
        } catch (error) {
            refusal = error;
            if (!/reduce the amount of data|timeout|unknown error|try again/i.test(error.message)) throw error;
        }
    }
    if (!threads) throw refusal;
    return Promise.all(threads.map(async (thread) => {
        const fields = 'participants,messages.limit(1){message}';
        const details = await graph(thread.id, page.token, { params: { fields } })
            .catch(() => graph(thread.id, page.token, { params: { fields: 'participants' } }))
            .catch(() => ({}));
        return { ...thread, ...details };
    }));
}

// Instagram leaves a hidden comment out of its media's comments, so nobody could show it again. Aurora remembers the ids
// (only the ids) of the comments hidden here and reads them one by one.
async function hiddenInstagramComments(page) {
    const ids = ((await kv.smembers(hiddenKey(page))) || []).slice(0, 30);
    const found = await Promise.all(ids.map((id) => graph(String(id), page.token, {
        params: { fields: 'id,text,username,timestamp,hidden,media{id},replies{id,text,username}' },
    }).catch(() => null)));
    return found.filter((c) => c?.hidden);
}

// The full Instagram list takes Meta 15 seconds or more; asking for one person's thread takes 2 or 3. So the people who
// wrote lately (known from the webhook) are shown first, and the app loads the full list after that.
async function recentInstagramConversations(page) {
    const events = (await kv.lrange(`aurora:events:${page.id}`, 0, 49)) || [];
    const senders = [...new Set(events.filter((e) => e.type === 'message' && e.platform === 'instagram' && e.from).map((e) => e.from))].slice(0, 8);
    const found = await Promise.all(senders.map((id) => graph(`${page.id}/conversations`, page.token, {
        params: { platform: 'instagram', user_id: id, fields: 'id,updated_time,participants,messages.limit(1){message}' },
    }).then((r) => r.data?.[0]).catch(() => null)));
    return found.filter(Boolean);
}

// New leads (leadgen) need leads_retrieval; without it Meta refuses the field, so subscribe to the rest.
const subscribePage = (page) => graph(`${page.id}/subscribed_apps`, page.token, {
    method: 'POST',
    params: { subscribed_fields: 'messages,messaging_postbacks,message_echoes,feed,leadgen' },
}).catch(() => graph(`${page.id}/subscribed_apps`, page.token, {
    method: 'POST',
    params: { subscribed_fields: 'messages,messaging_postbacks,message_echoes,feed' },
}));

async function fetchPages(token) {
    const data = await graph('me/accounts', token, { params: { fields: 'id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}', limit: 50 } });
    return (data.data || []).map((p) => ({
        id: p.id, name: p.name, token: p.access_token, picture: p.picture?.data?.url || null,
        ig: p.instagram_business_account ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username, picture: p.instagram_business_account.profile_picture_url || null } : null,
    }));
}

const isOwner = (uid) => String(process.env.AURORA_OWNER_IDS || '').split(',').map((v) => v.trim()).filter(Boolean).includes(String(uid));

function publicUser(user) {
    return {
        id: user.id, name: user.name, selected: user.selected,
        pages: (user.pages || []).map(({ token, ...rest }) => rest),
        threads: (() => { const t = threadsProfile(user); return t ? { id: t.id, username: t.username, picture: t.picture } : null; })(),
        tiktok: (() => { const t = tiktokProfile(user); return t ? { username: t.username, name: t.name, picture: t.picture } : null; })(),
    };
}

function mustPage(user) {
    const page = currentPage(user);
    if (!page) throw Object.assign(new Error('Choose a Page first'), { status: 409 });
    return page;
}

// A client whose own Meta app (in its own business portfolio, Live with standard access) answers its DMs: Aurora's
// app still waits for App Review, and standard access only reaches people with a role on the app. That app's Page
// token is kept sealed at aurora:pagetoken:{pageId} and used for the inbox only (conversations, messages, send).
async function messagingPage(user) {
    const page = mustPage(user);
    const sealed = await kv.get(`aurora:pagetoken:${page.id}`);
    const own = sealed ? unseal(sealed) : null;
    return own?.token ? { ...page, token: own.token } : page;
}

// Meta keeps budgets in the currency's smallest unit; these currencies have none below 1 (Rp50.000 = 50000).
const MINOR_UNIT_ONE = new Set(['CLP', 'COP', 'CRC', 'HUF', 'IDR', 'ISK', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
// Marketing API call: a missing ads permission becomes a clear message instead of Meta's code.
// ---------- LinkedIn helpers ----------
export async function linkedinGrant(uid) {
    const stored = await kv.get(linkedinKey(uid));
    const grant = stored && unseal(stored);
    if (!grant?.token) return null;
    if (grant.until > Date.now() + 86400e3) return grant;
    if (!grant.refresh || (grant.refreshUntil && grant.refreshUntil < Date.now())) return grant.until > Date.now() ? grant : null;
    const tok = await (await fetch('https://www.linkedin.com/oauth/v2/accessToken', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: grant.refresh, client_id: process.env.AURORA_LINKEDIN_CLIENT_ID, client_secret: process.env.AURORA_LINKEDIN_CLIENT_SECRET }) })).json().catch(() => ({}));
    if (!tok.access_token) return grant.until > Date.now() ? grant : null;
    const next = { token: tok.access_token, until: Date.now() + tok.expires_in * 1000, refresh: tok.refresh_token || grant.refresh, refreshUntil: tok.refresh_token_expires_in ? Date.now() + tok.refresh_token_expires_in * 1000 : grant.refreshUntil };
    await kv.set(linkedinKey(uid), seal(next));
    return next;
}
async function mustLinkedin(uid) {
    const grant = await linkedinGrant(uid);
    if (!grant) throw Object.assign(new Error('Connect LinkedIn first.'), { status: 409 });
    return grant;
}
function linkedinPageId(value) {
    const id = String(value || '');
    if (!/^\d{1,20}$/.test(id)) throw Object.assign(new Error('Choose a LinkedIn Page'), { status: 400 });
    return id;
}
// LinkedIn's "little text" format: these characters are markup unless escaped.
export function linkedinText(text) {
    return text.replace(/[\\|{}@\[\]()<>#*_~]/g, (c) => '\\' + c);
}
async function linkedin(path, token, { method = 'GET', params, body, raw } = {}) {
    const qs = params ? '?' + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '';
    const r = await fetch(`https://api.linkedin.com/rest/${path}${qs}`, { method, headers: { Authorization: `Bearer ${token}`, 'LinkedIn-Version': LINKEDIN_VERSION, 'X-Restli-Protocol-Version': '2.0.0', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        const message = r.status === 403 ? 'LinkedIn has not allowed this yet. The Page tools work after LinkedIn approves Aurora (Community Management API).' : r.status === 401 ? 'LinkedIn access ended. Connect again.' : data.message || `LinkedIn ${r.status}`;
        throw Object.assign(new Error(message), { status: 400 });
    }
    if (raw) return r;
    return r.status === 204 ? {} : r.json();
}

async function adsGraph(path, token, options) {
    try { return await graph(path, token, options); } catch (error) {
        if (/permission|Unsupported get request|\(#(10|100|200|272|294)\)/i.test(error.message)) error.message = 'Aurora cannot open your ads yet. Press "Change permissions" in Settings and allow ad accounts.';
        throw error;
    }
}
function adResults(row = {}) {
    const action = (type) => Number((row.actions || []).find((a) => a.action_type === type)?.value || 0);
    return {
        spend: Number(row.spend || 0), impressions: Number(row.impressions || 0), reach: Number(row.reach || 0), clicks: Number(row.inline_link_clicks || 0),
        chats: action('onsite_conversion.messaging_conversation_started_7d'), leads: action('lead'),
        checkouts: action('offsite_conversion.fb_pixel_initiate_checkout'), purchases: action('omni_purchase'),
        roas: Number(row.purchase_roas?.find((r) => r.action_type === 'omni_purchase')?.value || 0) || null,
    };
}

function series(result) {
    return (result.data || []).map((m) => ({ name: m.name, title: m.title, values: (m.values || []).map((v) => ({ at: v.end_time, value: typeof v.value === 'object' ? Object.values(v.value).reduce((a, b) => a + b, 0) : v.value })) }));
}

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const name = String(req.query.a || '');
    const action = Object.hasOwn(actions, name) ? actions[name] : null;
    if (!action) return res.status(404).json({ error: 'Unknown action' });
    if (!APP_SECRET) return res.status(500).json({ error: 'AURORA_APP_SECRET is not set' });
    const open = name === 'login' || name === 'logout' || name === 'config' || name === 'media' || name === 'threadsCallback' || name === 'tiktokCallback' || name === 'googleAdsCallback' || name === 'linkedinCallback';
    const reads = ['config', 'me', 'conversations', 'messages', 'posts', 'insights', 'business', 'live', 'events', 'traffic', 'waEvents', 'media', 'publishLimit', 'leadForms', 'leads', 'threadsConnect', 'threadsCallback', 'threadsPosts', 'threadsMentions', 'threadsInsights', 'tiktokConnect', 'tiktokCallback', 'tiktokProfile', 'tiktokVideos', 'adAccounts', 'adReport', 'googleAdsConnect', 'googleAdsCallback', 'googleAdsReport', 'linkedinConnect', 'linkedinCallback', 'linkedinPages', 'linkedinPosts'];
    if (req.method !== (reads.includes(name) ? 'GET' : 'POST')) return res.status(405).json({ error: 'Method not allowed' });
    if (req.method === 'POST' && !allowedWrite(req.headers)) return res.status(403).json({ error: 'Please use Aurora directly.' });
    try {
        if (open) { const out = await action(req, res); return res.writableEnded ? undefined : res.json(out); }
        const uid = sessionUser(req);
        const user = uid ? await loadUser(uid) : null;
        if (!user) return res.status(401).json({ error: 'Please sign in with Facebook' });
        const out = await action(req, res, uid, user);
        return res.writableEnded ? undefined : res.json(out);
    } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
        return res.status(status).json({ error: status === 500 ? 'Service unavailable. Please try again.' : error.message });
    }
}
