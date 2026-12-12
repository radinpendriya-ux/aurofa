// Aurora AI Agent: inbox for Facebook Pages and Instagram professional accounts (PT Aurora Teknologi Nusantara).
// One serverless function, routed by ?a=. A business signs in with Facebook Login for Business, picks one Page (and
// its linked Instagram account), then reads and answers Messenger / Instagram DMs, moderates comments and reads
// insights. Tokens live encrypted in Vercel KV, keyed by the Facebook user; the browser only holds a signed session.
import { kv } from '@vercel/kv';
import crypto from 'node:crypto';
import { searchReport } from './_search.js';
import { today } from './visit.js';

const GRAPH = 'https://graph.facebook.com/v26.0';
const APP_ID = process.env.AURORA_APP_ID || '1211180407761002';
const APP_SECRET = process.env.AURORA_APP_SECRET;
const SESSION_SECRET = process.env.AURORA_SESSION_SECRET || APP_SECRET;
const COOKIE = 'aurora_session';
const SESSION_DAYS = 30;

// ---------- crypto helpers ----------
const key = () => crypto.createHash('sha256').update(String(SESSION_SECRET)).digest();
function seal(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}
function unseal(text) {
    try {
        const raw = Buffer.from(text, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    } catch {
        return null;
    }
}
function sign(uid) {
    const exp = Date.now() + SESSION_DAYS * 86400e3;
    const body = `${uid}.${exp}`;
    return `${body}.${crypto.createHmac('sha256', key()).update(body).digest('hex')}`;
}
function sessionUser(req) {
    const cookie = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
    if (!cookie) return null;
    const [uid, exp, mac] = decodeURIComponent(cookie.slice(COOKIE.length + 1)).split('.');
    if (!uid || !exp || !mac || Number(exp) < Date.now()) return null;
    const good = crypto.createHmac('sha256', key()).update(`${uid}.${exp}`).digest('hex');
    return mac.length === good.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good)) ? uid : null;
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

// ---------- storage ----------
const userKey = (uid) => `aurora:user:${uid}`;
async function loadUser(uid) {
    const sealed = await kv.get(userKey(uid));
    return sealed ? unseal(sealed) : null;
}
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
        const user = { id: me.id, name: me.name, token, pages: await fetchPages(token), selected: old.selected || null, connectedAt: new Date().toISOString() };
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
        const page = mustPage(user);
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
        const page = mustPage(user);
        const data = await graph(String(req.query.id), page.token, { params: { fields: 'messages.limit(20){id,message,created_time,from,attachments}' } });
        const own = new Set([page.id, page.ig?.id].filter(Boolean));
        return (data.messages?.data || []).reverse().map((m) => ({
            id: m.id, text: m.message || (m.attachments ? '[attachment]' : ''), at: m.created_time, mine: own.has(m.from?.id), from: m.from?.name || m.from?.username || '',
        }));
    },

    // Reply to a person: inside 24 h a normal response; up to 7 days later only as a human agent (HUMAN_AGENT tag).
    async send(req, res, uid, user) {
        const page = mustPage(user);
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
            if (data.paging?.next) res.setHeader('X-After', data.paging.cursors.after);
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
        const targets = [].concat(req.body?.targets || []).filter((t) => t === 'facebook' || t === 'instagram');
        if (!targets.length) throw Object.assign(new Error('Choose Facebook, Instagram or both.'), { status: 400 });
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
        for (const page of user.pages || []) {
            await kv.del(`aurora:page:${page.id}`, `aurora:events:${page.id}`, hiddenKey(page), ...(page.ig ? [`aurora:ig:${page.ig.id}`] : []));
        }
        await kv.del(userKey(uid));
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
const hiddenKey = (page) => `aurora:hidden:${page.id}`;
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
    };
}

function mustPage(user) {
    const page = currentPage(user);
    if (!page) throw Object.assign(new Error('Choose a Page first'), { status: 409 });
    return page;
}

function series(result) {
    return (result.data || []).map((m) => ({ name: m.name, title: m.title, values: (m.values || []).map((v) => ({ at: v.end_time, value: typeof v.value === 'object' ? Object.values(v.value).reduce((a, b) => a + b, 0) : v.value })) }));
}

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const name = String(req.query.a || '');
    const action = actions[name];
    if (!action) return res.status(404).json({ error: 'Unknown action' });
    if (!APP_SECRET) return res.status(500).json({ error: 'AURORA_APP_SECRET is not set' });
    const open = name === 'login' || name === 'logout' || name === 'config' || name === 'media';
    const reads = ['config', 'me', 'conversations', 'messages', 'posts', 'insights', 'business', 'live', 'events', 'traffic', 'waEvents', 'media', 'publishLimit', 'leadForms', 'leads'];
    if (req.method !== (reads.includes(name) ? 'GET' : 'POST')) return res.status(405).json({ error: 'Method not allowed' });
    try {
        if (open) { const out = await action(req, res); return res.writableEnded ? undefined : res.json(out); }
        const uid = sessionUser(req);
        const user = uid ? await loadUser(uid) : null;
        if (!user) return res.status(401).json({ error: 'Please sign in with Facebook' });
        return res.json(await action(req, res, uid, user));
    } catch (error) {
        return res.status(error.status || 500).json({ error: error.message || 'Something went wrong' });
    }
}
