import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { registerHooks } from 'node:module';
process.env.AURORA_APP_SECRET = 'uji';
const kept = [], relayed = [];
globalThis.waFixture = { lpush: async (key, item) => kept.unshift({ key, ...item }), ltrim: async () => 1, expire: async () => 1, get: async () => null, set: async () => 1 };
registerHooks({ resolve: (name, context, next) => (name === '@vercel/kv' ? { url: 'data:text/javascript,export const kv=globalThis.waFixture', shortCircuit: true } : next(name, context)) });
const { default: handler } = await import('../api/aurora-webhook.js');
async function post(value, field = 'messages', secret = 'uji') {
    const raw = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [{ field, value: { metadata: { phone_number_id: 'N' }, ...value } }] }] }));
    const req = Object.assign(Readable.from([raw]), { method: 'POST', query: {}, headers: { 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex') } });
    let code = 0; const res = { setHeader() {}, status(c) { code = c; return this; }, json() { return this; }, send() { return this; }, end() { return this; } };
    const real = globalThis.fetch; globalThis.fetch = async (url, o) => { relayed.push([url, o.body.equals(raw)]); return new Response('{}'); };
    kept.length = 0; try { await handler(req, res); } finally { globalThis.fetch = real; }
    return [code, ...kept];
}
test('WhatsApp events keep what an inbox needs, and are still relayed untouched', async () => {
    const [code, photo] = await post({ contacts: [{ wa_id: '62811', profile: { name: 'Aisyah' } }], messages: [{ id: 'wamid.A', from: '62811', timestamp: '1', type: 'image', image: { id: 'M1', mime_type: 'image/jpeg', caption: 'bukti' }, context: { id: 'wamid.0' } }] });
    assert.equal(code, 200);
    assert.deepEqual({ ...photo, at: 0 }, { key: 'aurora:wa:N', type: 'message', sent: '1', from: '62811', kind: 'image', text: '[image]', ad: null, name: 'Aisyah', id: 'wamid.A', media: { id: 'M1', mime: 'image/jpeg', name: undefined, caption: 'bukti' }, reply_to: 'wamid.0', waba: 'W', at: 0 });
    const [, text] = await post({ messages: [{ id: 'wamid.B', from: '62811', timestamp: '2', type: 'text', text: { body: 'halo' } }] });
    assert.equal(text.text, 'halo'); assert.equal(text.id, 'wamid.B'); assert.equal('media' in text, false);
    const [, react] = await post({ messages: [{ id: 'wamid.C', from: '62811', timestamp: '3', type: 'reaction', reaction: { message_id: 'wamid.B', emoji: '🙏' } }] });
    assert.deepEqual(react.reaction, { id: 'wamid.B', emoji: '🙏' });
    const [, echo] = await post({ message_echoes: [{ id: 'wamid.D', to: '62811', timestamp: '4', type: 'audio', audio: { id: 'M2', mime_type: 'audio/ogg' } }] }, 'smb_message_echoes');
    assert.equal(echo.type, 'echo'); assert.equal(echo.media.id, 'M2');
    const [, status] = await post({ statuses: [{ id: 'wamid.E', recipient_id: '62811', status: 'read' }] });
    assert.equal(status.id, 'wamid.E'); assert.equal(status.status, 'read');
    assert.ok(relayed.length === 5 && relayed.every(([url, same]) => url.startsWith('https://asista.id/') && same));
});
test('A wrong signature is refused', async () => { assert.deepEqual(await post({ messages: [] }, 'messages', 'salah'), [403]); });
