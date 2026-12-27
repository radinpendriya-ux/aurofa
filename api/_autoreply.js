// AI replies to Messenger / Instagram DMs for a Page whose own Meta app answers its inbox (see messagingPage in
// aurora.js). Switched on per Page with aurora:autoreply:{pageId}; the business's facts and rules are the prompt at
// aurora:prompt:{pageId}. A reply typed by a person (in the Page inbox or the Instagram app) arrives as an echo that
// Aurora did not send: the AI then stays quiet for that customer for HUMAN_HOURS.
import { kv } from '@vercel/kv';
import { unseal } from './_accounts.js';

const GRAPH = 'https://graph.facebook.com/v26.0';
const MODEL = process.env.AURORA_REPLY_MODEL || 'openai/gpt-oss-120b';
const HUMAN_HOURS = 12;
const HISTORY = 12;

const humanKey = (pageId, customer) => `aurora:human:${pageId}:${customer}`;
const historyKey = (pageId, customer) => `aurora:hist:${pageId}:${customer}`;

async function pageToken(pageId) {
    const sealed = await kv.get(`aurora:pagetoken:${pageId}`);
    return (sealed ? unseal(sealed) : null)?.token || null;
}

async function think(prompt, history) {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODEL, messages: [{ role: 'system', content: prompt }, ...history], max_tokens: 700, temperature: 0.4 }),
        signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || `Groq ${response.status}`);
    return String(data.choices?.[0]?.message?.content || '').trim();
}

// A person answered from the Page inbox or the Instagram app (an echo Aurora did not send): hand the chat to them.
export async function noteEcho(pageId, message, customer) {
    if (!message?.mid || !customer) return;
    if (await kv.get(`aurora:sent:${message.mid}`)) return;
    await kv.set(humanKey(pageId, customer), 1, { ex: HUMAN_HOURS * 3600 });
}

export async function autoReply(pageId, customer, text) {
    if (!customer || !String(text || '').trim()) return null;
    if (!await kv.get(`aurora:autoreply:${pageId}`)) return null;
    if (await kv.get(humanKey(pageId, customer))) return null;
    const [prompt, token] = await Promise.all([kv.get(`aurora:prompt:${pageId}`), pageToken(pageId)]);
    if (!prompt || !token || !process.env.GROQ_API_KEY) return null;

    const key = historyKey(pageId, customer);
    const history = [...((await kv.get(key)) || []), { role: 'user', content: String(text).slice(0, 1000) }].slice(-HISTORY);
    const reply = (await think(prompt, history)).slice(0, 1000);
    if (!reply) return null;

    const response = await fetch(`${GRAPH}/${pageId}/messages?access_token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: { id: String(customer) }, message: { text: reply }, messaging_type: 'RESPONSE' }),
    });
    const sent = await response.json();
    if (!response.ok) throw new Error(sent.error?.message || `Send ${response.status}`);
    if (sent.message_id) await kv.set(`aurora:sent:${sent.message_id}`, 1, { ex: 86400 });
    await kv.set(key, [...history, { role: 'assistant', content: reply }].slice(-HISTORY), { ex: 2 * 86400 });
    return reply;
}
