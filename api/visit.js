// Visit counter of aurofa.com (owner, 12 Dec 2026: "berapa banyak yang klik, awareness"). No cookies and nothing that
// identifies a person is kept: one counter hash per Jakarta day (views, pages, sources, countries, devices, clicks) and a
// HyperLogLog of visitors, fed with a hash that changes every day and cannot be turned back into an IP address.
// Read by the "traffic" action of api/aurora.js, shown on /traffic.
import { kv } from '@vercel/kv';
import crypto from 'node:crypto';

const PAGES = new Set(['/', '/id', '/solutions', '/whatsapp', '/security', '/about', '/help', '/contact', '/privacy', '/terms', '/data-deletion', '/app']);
const CLICKS = new Set(['sign_in', 'email', 'whatsapp']);
const BOTS = /bot|crawl|spider|slurp|preview|facebookexternalhit|lighthouse|headless|curl|wget|python|monitor/i;
const KEEP_SECONDS = 400 * 86400;

export function sourceOf(referrer, utm) {
    const tag = String(utm || '').toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 40);
    if (tag) return tag;
    let host = '';
    try { host = new URL(String(referrer)).hostname.replace(/^(www|m|l|lm|web)\./, ''); } catch { return 'direct'; }
    if (!host || host.endsWith('aurofa.com')) return 'direct';
    const known = [[/^gemini\.google/, 'gemini'], [/(^|\.)google\./, 'google'], [/(^|\.)bing\.com$/, 'bing'], [/yahoo\./, 'yahoo'], [/duckduckgo/, 'duckduckgo'], [/instagram\.com$/, 'instagram'], [/(facebook|fb)\.com$|fb\.me$/, 'facebook'], [/(whatsapp\.com|wa\.me)$/, 'whatsapp'], [/tiktok\.com$/, 'tiktok'], [/(youtube\.com|youtu\.be)$/, 'youtube'], [/(^|\.)(t\.co|x\.com|twitter\.com)$/, 'x'], [/linkedin\.com$|lnkd\.in$/, 'linkedin'], [/(chatgpt|openai)\.com$/, 'chatgpt'], [/perplexity\.ai$/, 'perplexity'], [/claude\.ai$/, 'claude']];
    return known.find(([rule]) => rule.test(host))?.[1] || host.slice(0, 60);
}

// Meta Conversions API (AURORA_META_DATASET_ID + AURORA_META_CAPI_TOKEN): what a visitor does goes from this server to
// Meta so Aurora's own ads can be measured. No Meta script or cookie in the browser; Meta gets IP, browser and the ad
// click id (fbclid) after a click on an ad.
const EVENTS = new Set(['PageView', 'ViewContent', 'Contact', 'Lead']);
export function metaEvent(data, { ip, agent, now = Date.now() }) {
    const url = String(data?.url || '');
    if (!data || !EVENTS.has(data.event) || !/^https:\/\/(www\.)?aurofa\.com(\/|$|\?)/.test(url) || url.length > 500) return null;
    const user = { client_ip_address: ip || undefined, client_user_agent: agent };
    if (/^fb\.1\.\d{10,13}\.[\w-]{10,500}$/.test(String(data.fbc || ''))) user.fbc = data.fbc;
    return { event_name: data.event, event_time: Math.floor(now / 1000), event_id: /^[a-z0-9-]{8,40}$/.test(String(data.id || '')) ? data.id : undefined, action_source: 'website', event_source_url: url, user_data: user };
}
async function sendMeta(row) {
    const { AURORA_META_DATASET_ID: dataset, AURORA_META_CAPI_TOKEN: token, AURORA_META_TEST_CODE: test } = process.env;
    if (!row || !dataset || !token) return;
    const r = await fetch(`https://graph.facebook.com/v26.0/${dataset}/events?access_token=${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: [row], ...(test ? { test_event_code: test } : {}) }) });
    if (!r.ok) console.error('meta event', r.status, (await r.text()).slice(0, 300));
}

export const today = (shift = 0) => new Date(Date.now() + 7 * 3600e3 - shift * 86400e3).toISOString().slice(0, 10);

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') return res.status(405).end();
    const agent = String(req.headers['user-agent'] || '');
    const origin = String(req.headers.origin || '');
    if (!/^https:\/\/(www\.)?aurofa\.com$/.test(origin) || !agent || BOTS.test(agent)) return res.status(204).end();

    let data = req.body;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = null; } }
    if (!data || typeof data !== 'object') return res.status(204).end();
    if (data.event) {
        const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
        await sendMeta(metaEvent(data, { ip, agent })).catch((error) => console.error('meta event', error.message));
        return res.status(204).end();
    }
    const raw = String(data.path || '/').replace(/\/+$/, '') || '/';
    const path = PAGES.has(raw) ? raw : 'other';
    const day = today();
    const key = `visit:${day}`;

    try {
        const pipe = kv.pipeline();
        if (data.click) {
            if (!CLICKS.has(data.click)) return res.status(204).end();
            pipe.hincrby(key, `click:${data.click}`, 1);
        } else {
            let source = sourceOf(data.referrer, data.utm);
            // A flood of made-up sources must not grow the day's hash without end.
            if (source.includes('.') && (await kv.hlen(key)) > 400) source = 'other';
            const country = String(req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || '').toUpperCase();
            // The site sits behind Cloudflare: Vercel's own headers describe Cloudflare's server, not the visitor.
            const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
            const visitor = crypto.createHmac('sha256', String(process.env.AURORA_SESSION_SECRET)).update(`${day}|${ip}|${agent}`).digest('hex').slice(0, 24);
            pipe.hincrby(key, 'views', 1);
            pipe.hincrby(key, `page:${path}`, 1);
            // Moving between our own pages is not a new arrival.
            if (!data.internal) pipe.hincrby(key, `source:${source}`, 1);
            pipe.hincrby(key, `country:${/^[A-Z]{2}$/.test(country) ? country : '??'}`, 1);
            pipe.hincrby(key, `device:${/Mobi|Android|iPhone/i.test(agent) ? 'mobile' : 'desktop'}`, 1);
            pipe.pfadd(`visitors:${day}`, visitor);
            pipe.expire(`visitors:${day}`, KEEP_SECONDS);
        }
        pipe.expire(key, KEEP_SECONDS);
        await pipe.exec();
    } catch (error) {
        console.error('visit not counted', error.message);
    }
    return res.status(204).end();
}
