// Aurora AI Agent webhooks (Meta app 1211180407761002): Page (Messenger, feed) and Instagram (messages, comments)
// events for the Pages businesses connected in /app, kept as a short list per Page so the inbox shows them live.
// ?deletion=1 is Meta's data deletion callback (signed_request): everything Aurora keeps for that user is removed.
import { same } from './_security.js';
import { eraseAccount, loadUser } from './_accounts.js';
import { kv } from '@vercel/kv';
import { autoReply, noteEcho } from './_autoreply.js';
import crypto from 'node:crypto';

const APP_SECRET = process.env.AURORA_APP_SECRET;
const VERIFY_TOKEN = process.env.AURORA_VERIFY_TOKEN;
const THREADS_APP_SECRET = process.env.AURORA_THREADS_APP_SECRET;
// Clients' own Meta apps (see messagingPage in aurora.js) send their Page / Instagram webhooks to ?app={appId}, signed
// with that app's secret: AURORA_CLIENT_APP_SECRETS = "appId:secret,appId:secret".
const CLIENT_APP_SECRETS = Object.fromEntries(String(process.env.AURORA_CLIENT_APP_SECRETS || '').split(',').map((pair) => pair.trim().split(':')).filter(([id, secret]) => id && secret));

async function rawBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    return Buffer.concat(chunks);
}

function validSignature(raw, header, secret = APP_SECRET) {
    if (!secret || !header?.startsWith('sha256=')) return false;
    const good = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
    return same(header, good);
}

function parseSignedRequest(signed, secret = APP_SECRET) {
    const [sig, payload] = String(signed || '').split('.');
    if (!secret || !sig || !payload) return null;
    const expected = crypto.createHmac('sha256', String(secret)).update(payload).digest('base64url');
    if (!same(sig, expected)) return null;
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

async function remember(pageId, event) {
    const key = `aurora:events:${pageId}`;
    await kv.lpush(key, { ...event, at: new Date().toISOString() });
    await kv.ltrim(key, 0, 49);
    await kv.expire(key, 30 * 86400);
}

// What an inbox needs beyond the text: Meta's message id, the attachment to download, the quoted message, a reaction.
function waExtra(m) {
    const file = ['image', 'audio', 'video', 'document', 'sticker'].includes(m.type) ? m[m.type] : null;
    return {
        id: m.id,
        ...(file?.id ? { media: { id: file.id, mime: file.mime_type, name: file.filename, caption: file.caption } } : {}),
        ...(m.context?.id ? { reply_to: m.context.id } : {}),
        ...(m.type === 'reaction' ? { reaction: { id: m.reaction?.message_id, emoji: m.reaction?.emoji || '' } } : {}),
        ...(m.type === 'location' ? { location: { latitude: m.location?.latitude, longitude: m.location?.longitude, name: m.location?.name, address: m.location?.address } } : {}),
    };
}

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET') {
        const ok = req.query['hub.mode'] === 'subscribe' && VERIFY_TOKEN && req.query['hub.verify_token'] === VERIFY_TOKEN;
        return ok ? res.status(200).send(req.query['hub.challenge']) : res.status(403).send('Forbidden');
    }
    if (req.method !== 'POST') return res.status(405).end();
    const raw = await rawBody(req);

    // Threads app (separate Meta app): ?threads=uninstall when a person removes Aurora from Threads, ?threads=delete to
    // delete their data. Either way the Threads connection is forgotten; the deletion gets a confirmation code.
    if (req.query.threads) {
        const params = new URLSearchParams(raw.toString('utf8'));
        const data = THREADS_APP_SECRET ? parseSignedRequest(params.get('signed_request'), THREADS_APP_SECRET) : null;
        if (!data?.user_id) return res.status(400).json({ error: 'Invalid signed_request' });
        await kv.del(`aurora:threads:${data.user_id}`);
        if (req.query.threads !== 'delete') return res.json({ ok: true });
        const code = crypto.randomBytes(8).toString('hex');
        await kv.set(`aurora:deletion:${code}`, { threads: data.user_id, at: new Date().toISOString() }, { ex: 60 * 60 * 24 * 90 });
        return res.json({ url: `https://www.aurofa.com/data-deletion?code=${code}`, confirmation_code: code });
    }

    if (req.query.deletion) {
        const params = new URLSearchParams(raw.toString('utf8'));
        const data = parseSignedRequest(params.get('signed_request'));
        if (!data?.user_id) return res.status(400).json({ error: 'Invalid signed_request' });
        const code = crypto.randomBytes(8).toString('hex');
        // The user id Meta sends is app-scoped: the same id /app stored the user under.
        const uid = String(data.user_id);
        const account = await loadUser(uid);
        if (account) await eraseAccount(uid, account);
        await kv.set(`aurora:deletion:${code}`, { user: data.user_id, at: new Date().toISOString() }, { ex: 60 * 60 * 24 * 90 });
        return res.json({ url: `https://www.aurofa.com/data-deletion?code=${code}`, confirmation_code: code });
    }

    const clientApp = req.query.app ? CLIENT_APP_SECRETS[String(req.query.app)] : null;
    if (req.query.app && !clientApp) return res.status(404).json({ error: 'Unknown app' });
    if (!validSignature(raw, req.headers['x-hub-signature-256'], clientApp || APP_SECRET)) return res.status(403).json({ error: 'Invalid signature' });
    const body = JSON.parse(raw.toString('utf8') || '{}');
    // WhatsApp numbers of Aurora's clients (the app's default callback). YAIJ's own numbers never come here: each of
    // their accounts is subscribed with its own callback to core.yaij.id. Kept per number, last 200 events, 30 days.
    if (body.object === 'whatsapp_business_account') {
        // Asista (asista.id, Aurora's other product) received these before aurofa.com took the app's callback: it still
        // gets every WhatsApp event, byte for byte with Meta's own signature, so its clients keep working.
        const relay = fetch('https://asista.id/api/webhooks/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': req.headers['x-hub-signature-256'] }, body: raw, signal: AbortSignal.timeout(3000) })
            .then((r) => { if (!r.ok) console.error('asista relay', r.status); })
            .catch((error) => console.error('asista relay failed', error.message));
        for (const entry of body.entry || []) {
            for (const change of entry.changes || []) {
                const v = change.value || {};
                const number = v.metadata?.phone_number_id || `waba:${entry.id}`;
                const items = [
                    ...(v.messages || []).map((m) => ({ type: 'message', sent: m.timestamp, from: m.from, kind: m.type, text: m.text?.body || m.button?.text || m.interactive?.button_reply?.title || `[${m.type}]`, ad: m.referral?.source_id || null, name: v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name, ...waExtra(m) })),
                    ...(v.message_echoes || []).map((m) => ({ type: 'echo', to: m.to, kind: m.type, text: m.text?.body || `[${m.type}]`, sent: m.timestamp, ...waExtra(m) })),
                    ...(v.statuses || []).map((st) => ({ type: 'status', id: st.id, to: st.recipient_id, status: st.status, error: st.errors?.[0]?.code || null })),
                ];
                if (!items.length && !['history', 'smb_app_state_sync'].includes(change.field)) items.push({ type: change.field, event: v.event || null });
                const key = `aurora:wa:${number}`;
                for (const item of items) await kv.lpush(key, { ...item, waba: entry.id, at: new Date().toISOString() });
                if (items.length) { await kv.ltrim(key, 0, 199); await kv.expire(key, 30 * 86400); }
            }
        }
        await relay;
        return res.status(200).json({ ok: true });
    }

    for (const entry of body.entry || []) {
        // Instagram events carry the Instagram account id; the inbox files them under its Page.
        const pageId = body.object === 'instagram' ? await kv.get(`aurora:ig:${entry.id}`) : entry.id;
        if (!pageId) continue;
        const platform = body.object === 'instagram' ? 'instagram' : 'messenger';
        for (const m of entry.messaging || []) {
            if (!m.message) continue;
            if (m.message.is_echo) {
                if (clientApp) await noteEcho(pageId, m.message, m.recipient?.id);
                continue;
            }
            // Aurora's own app and the client's app may both deliver one message: keep it once, answer it once.
            const mid = m.message.mid;
            if (!mid || await kv.set(`aurora:seen:${mid}`, 1, { nx: true, ex: 86400 })) await remember(pageId, { type: 'message', platform, from: m.sender?.id, text: m.message.text || '[attachment]' });
            if (clientApp && m.message.text && (!mid || await kv.set(`aurora:replied:${mid}`, 1, { nx: true, ex: 86400 }))) {
                await autoReply(pageId, m.sender?.id, m.message.text).catch((error) => console.error('autoreply failed', error.message));
            }
        }
        for (const change of entry.changes || []) {
            const v = change.value || {};
            if (change.field === 'leadgen') await remember(pageId, { type: 'lead', platform: 'facebook', from: 'Lead Ads', text: `New lead ${v.leadgen_id || ''} from form ${v.form_id || ''}`.trim() });
            if (change.field === 'feed' && v.item === 'comment' && v.verb === 'add') await remember(pageId, { type: 'comment', platform: 'facebook', from: v.from?.name, text: v.message || '' });
            if (change.field === 'comments') await remember(pageId, { type: 'comment', platform: 'instagram', from: v.from?.username, text: v.text || '' });
        }
    }
    return res.status(200).json({ ok: true });
}
