import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';

// Use a synthetic KV endpoint with no real credentials, even on developer machines.
process.env.AURORA_APP_SECRET = 'test-app';
process.env.AURORA_SESSION_SECRET = 'test-session';
const records = new Map(), operations = [];
globalThis.testStore = {
    smembers: async () => [],
    get: async k => records.get(k),
    set: async (k, v) => records.set(k, v),
    del: async k => records.delete(k),
    exists: async k => Number(records.has(k)),
    eval: async (_, keys, args) => { operations.push({ keys, args }); return 1; },
};
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === '@vercel/kv') return { url: 'data:text/javascript,export const kv=globalThis.testStore', shortCircuit: true };
        return next(specifier, context);
    },
});
const { default: aurora } = await import('../api/aurora.js');
const { default: work } = await import('../api/work.js');
const { default: hook } = await import('../api/aurora-webhook.js');
const { default: cron } = await import('../api/tiktok-cleanup.js');
const { seal, unseal, eraseAccount, loadUser } = await import('../api/_accounts.js');

function response() {
    return {
        code: 200, headers: {},
        setHeader(k, v) { this.headers[k] = v; },
        status(n) { this.code = n; return this; },
        json(data) { this.data = data; return this; },
        end() { return this; },
    };
}
const host = 'www.aurofa.com';
const headers = { host, origin: 'https://' + host };
test('Aurora and Work allow normal logout and reject unrelated origins', async () => {
    for (const handler of [aurora, work]) {
        const req = { method: 'POST', query: { a: 'logout' }, headers };
        assert.equal((await handler(req, response())).code, 200);
        assert.equal((await handler({ ...req, headers: { host, origin: 'https://other.example' } }, response())).code, 403);
    }
});

test('cleanup requires its own configured secret', async () => {
    delete process.env.CRON_SECRET;
    assert.equal((await cron({ method: 'GET', headers }, response())).code, 401);
    process.env.CRON_SECRET = 'test-cron';
    assert.equal((await cron({ method: 'GET', headers }, response())).code, 401);
    assert.equal((await cron({ method: 'POST', headers }, response())).code, 405);
});

test('legacy encrypted profiles stay readable and account mismatch stops deletion', async () => {
    const value = { id: '123', pages: [] };
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update('test-session').digest(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    assert.deepEqual(unseal(Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')), value);
    await assert.rejects(eraseAccount('456', value));
    records.set('aurora:user:456', seal(value));
    await assert.rejects(loadUser('456'));
    records.delete('aurora:user:456');
});

test('signed deletion covers linked profiles and is repeatable', async () => {
    const user = { id: '123', pages: [{ id: 'p', ig: { id: 'ig' } }], threadsByPage: { p: { id: 'th' } }, tiktokByPage: { p: { openId: 'tt' } } };
    records.set('aurora:user:123', seal(user));
    const payload = Buffer.from(JSON.stringify({ user_id: user.id })).toString('base64url');
    const sig = crypto.createHmac('sha256', 'test-app').update(payload).digest('base64url');
    const req = { method: 'POST', query: { deletion: '1' }, async *[Symbol.asyncIterator]() { yield 'signed_request=' + sig + '.' + payload; } };
    for (let n = 0; n < 2; n++) assert.ok((await hook(req, response())).data.confirmation_code);
    assert.equal(records.has('aurora:user:123'), false);
    assert.deepEqual(operations.map(op => op.keys), [
        ['aurora:page:p', 'aurora:events:p', 'aurora:hidden:p', 'aurora:ig:ig'],
        ['aurora:threads:th'], ['aurora:tiktok:tt'],
    ]);
    assert.ok(operations.every(op => op.args[0] === user.id));
});

test('authenticated TikTok uploads are opaque and scoped to a single Page', async () => {
    const uid = '789', openId = 'demo';
    const account = { id: uid, selected: 'a', tiktokByPage: { a: { openId }, b: { openId } } };
    const key = crypto.createHash('sha256').update('test-session').digest();
    const body = uid + '.' + (Date.now() + 60000);
    const cookie = 'aurora_session=' + body + '.' + crypto.createHmac('sha256', key).update(body).digest('hex');
    const call = (a, data) => aurora({ method: 'POST', headers: { ...headers, cookie }, query: { a }, body: data }, response());
    records.set('aurora:user:' + uid, seal(account));
    const grant = { uid: 'another', data: seal({ openId, accessExp: Date.now() + 3600000 }) };
    records.set('aurora:tiktok:' + openId, grant);
    assert.equal((await call('tiktokUploadToken', {})).code, 409);
    grant.uid = uid;
    process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_DemoStore_' + 'a'.repeat(32);
    const result = await call('tiktokUploadToken', { name: 'personal-name.mp4' });
    assert.equal(result.code, 200);
    assert.match(result.data.pathname, /^tiktok\/[a-f0-9]{48}\.mp4$/);
    globalThis.testStore.getdel = async k => {
        const value = records.get(k);
        records.delete(k);
        return value;
    };
    const url = 'https://bjosfnqccskcmgzk.public.blob.vercel-storage.com/' + result.data.pathname;
    account.selected = 'b';
    records.set('aurora:user:' + uid, seal(account));
    assert.equal((await call('tiktokSend', { url })).code, 400);
    account.selected = 'a';
    records.set('aurora:user:' + uid, seal(account));
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => Response.json({ data: { publish_id: 'fixture' }, error: { code: 'ok' } });
        assert.equal((await call('tiktokSend', { url })).data.id, 'fixture');
        assert.equal((await call('tiktokSend', { url })).code, 400);
    } finally { globalThis.fetch = originalFetch; }
});
