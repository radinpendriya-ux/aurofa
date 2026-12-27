process.env.AURORA_RESEND_ENABLED="0";
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';

// Use a synthetic KV endpoint with no real credentials, even on developer machines.
process.env.AURORA_APP_SECRET = 'test-app';
process.env.AURORA_CLIENT_APP_SECRETS = '999:client-app';
process.env.AURORA_GOOGLE_CLIENT_ID = 'fixture';
process.env.AURORA_GOOGLE_CLIENT_SECRET = 'fixture';
process.env.AURORA_SESSION_SECRET = 'test-session';
const records = new Map(), operations = [];
globalThis.testStore = {
    smembers: async () => [],
    get: async k => records.get(k),
    set: async (k, v, opts) => { if (opts?.nx && records.has(k)) return null; records.set(k, v); return 'OK'; },
    del: async k => records.delete(k),
    exists: async k => Number(records.has(k)),
    eval: async (_, keys, args) => { operations.push({ keys, args }); return 1; },
    lpush: async (k, v) => records.set(k, [v, ...(records.get(k) || [])]),
    ltrim: async () => 'OK',
    expire: async () => 1,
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

test('Basic Google login binds the selected email, verifies identity and preserves existing connections', async () => {
    const email = 'sample@example.com';
    const req = {method:'POST', query:{a:'identify'}, body:{email}, headers};
    const redirect = () => ({...response(), redirect(code,url){this.code=code;this.url=url;}});
    assert.equal((await work({...req,headers:{host,origin:'https://other.example'}},response())).code,403);
    const start = redirect();
    await work(req,start);
    assert.equal(start.code,303);
    const params = new URL(start.url).searchParams;
    assert.equal(params.get('scope'),'openid email profile');
    assert.equal(params.get('login_hint'),email);
    assert.equal(params.has('access_type'),false);
    const cookie = start.headers['Set-Cookie'].split(';')[0];
    assert.ok(!cookie.includes(email));
    const query = {a:'callback',state:params.get('state'),code:'fake'};
    const callback = async (state=query.state) => {
        const res=redirect();
        await work({method:'GET',headers:{cookie},query:{...query,state}},res);
        return res;
    };
    const previous = globalThis.fetch;
    try {
        const me = {sub:'81234',email,email_verified:false};
        globalThis.fetch=async url=>Response.json(url.includes('userinfo')?me:{access_token:'fixture'});
        assert.match((await callback()).url,/google=error/);
        me.email_verified=true;
        assert.match((await callback('other')).url,/google=error/);
        me.email='somebody@example.com';
        assert.match((await callback()).url,/error=mismatch/);
        assert.equal(records.has('work:user:g81234'),false);
        me.email=email;
        assert.equal((await callback()).url,'/login?error=new');
        assert.equal(records.has('work:user:g81234'),false);
        const registration=redirect();
        await work({...req,body:{email,intent:'signup'}},registration);
        const signupState=new URL(registration.url).searchParams.get('state');
        const signup=async () => {
            const result=redirect();
            await work({method:'GET',headers:{cookie:registration.headers['Set-Cookie'].split(';')[0]},query:{...query,state:signupState}},result);
            return result;
        };
        assert.match((await callback(signupState)).url,/google=error/);
        const success=await signup();
        assert.equal(success.url,'/portal');
        assert.ok(success.headers['Set-Cookie'][0].includes('HttpOnly'));
        assert.equal(records.get('work:email:'+email),'g81234');
        const saved=records.get('work:user:g81234');
        assert.ok(saved);
        assert.equal((await signup()).url,success.url);
        assert.equal((await callback()).url,success.url);
        assert.equal(records.get('work:user:g81234'),saved);
        me.sub='8888';
        assert.match((await callback()).url,/error=mismatch/);
    } finally {globalThis.fetch=previous;}
});

test('Ads: report reads campaigns, budgets use the currency unit, bad input is refused', async () => {
    const uid = '4242';
    const key = crypto.createHash('sha256').update('test-session').digest();
    const body = uid + '.' + (Date.now() + 60000);
    const cookie = 'aurora_session=' + body + '.' + crypto.createHmac('sha256', key).update(body).digest('hex');
    records.set('aurora:user:' + uid, seal({ id: uid, token: 'user-token', pages: [] }));
    const get = (a, query) => aurora({ method: 'GET', headers: { ...headers, cookie }, query: { a, ...query } }, response());
    const post = (a, data) => aurora({ method: 'POST', headers: { ...headers, cookie }, query: { a }, body: data }, response());
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const u = new URL(url); calls.push({ path: u.pathname, params: Object.fromEntries(u.searchParams), method: init?.method });
        if (u.pathname.endsWith('/campaigns')) return Response.json({ data: [{ id: '11', name: 'Ramadan', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '50000', insights: { data: [{ spend: '1000', inline_link_clicks: '4', actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '2' }] }] } }] });
        if (u.pathname.endsWith('/insights')) return Response.json({ data: [{ spend: '1000', reach: '300' }] });
        if (u.pathname.endsWith('/act_9')) return Response.json({ name: 'Syafaa', currency: 'IDR' });
        if (u.pathname.endsWith('/11') && init?.method === 'GET') return Response.json({ daily_budget: '50000', account: { currency: 'IDR' } });
        return Response.json({ success: true });
    };
    try {
        assert.equal((await get('adReport', { account: '9' })).code, 400);
        const r = (await get('adReport', { account: 'act_9', days: '7' })).data;
        assert.equal(r.campaigns[0].dailyBudget, 50000);
        assert.equal(r.campaigns[0].results.chats, 2);
        assert.equal(r.total.reach, 300);
        assert.equal((await post('adStatus', { id: '11', status: 'DELETED' })).code, 400);
        assert.equal((await post('adStatus', { id: '11', status: 'PAUSED' })).code, 200);
        assert.equal(calls.at(-1).params.status, 'PAUSED');
        assert.equal((await post('adBudget', { id: '11', dailyBudget: 75000 })).data.dailyBudget, 75000);
        assert.equal(calls.at(-1).params.daily_budget, '75000');
        assert.equal((await post('adBudget', { id: '11', dailyBudget: -5 })).code, 400);
    } finally { globalThis.fetch = originalFetch; }
});

test('Meta events from aurofa.com: only known events from our own pages', async () => {
    const { metaEvent } = await import('../api/visit.js');
    const ctx = { ip: '1.2.3.4', agent: 'Mozilla' };
    const row = metaEvent({ event: 'Lead', url: 'https://www.aurofa.com/layanan', fbc: 'fb.1.1734230000000.AbCdEfGhIjKl', id: 'abcd1234' }, ctx);
    assert.equal(row.event_name, 'Lead');
    assert.equal(row.user_data.fbc, 'fb.1.1734230000000.AbCdEfGhIjKl');
    assert.equal(metaEvent({ event: 'Purchase', url: 'https://aurofa.com/' }, ctx), null);
    assert.equal(metaEvent({ event: 'PageView', url: 'https://aurofa.com.evil.io/' }, ctx), null);
});

test('Google Ads: not connected until a refresh token is stored, report reads client accounts through the manager', async () => {
    const uid = '4343';
    const key = crypto.createHash('sha256').update('test-session').digest();
    const body = uid + '.' + (Date.now() + 60000);
    const cookie = 'aurora_session=' + body + '.' + crypto.createHmac('sha256', key).update(body).digest('hex');
    records.set('aurora:user:' + uid, seal({ id: uid, token: 'user-token', pages: [] }));
    const get = (a, query) => aurora({ method: 'GET', headers: { ...headers, cookie }, query: { a, ...query } }, response());
    Object.assign(process.env, { AURORA_GADS_CLIENT_ID: 'cid', AURORA_GADS_CLIENT_SECRET: 'sec', AURORA_GADS_LOGIN_CUSTOMER: '784-844-1666' });
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const u = new URL(url); const q = init?.body && typeof init.body === 'string' ? JSON.parse(init.body).query : '';
        calls.push({ path: u.pathname, login: init?.headers?.['login-customer-id'], q });
        if (u.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'at' });
        if (u.pathname.endsWith('listAccessibleCustomers')) return Response.json({ resourceNames: ['customers/7848441666'] });
        if (q.includes('FROM customer_client')) return Response.json([{ results: [{ customerClient: { id: '6315282476', descriptiveName: 'Syafaa', currencyCode: 'IDR', manager: false, status: 'ENABLED' } }] }]);
        if (q.includes('FROM customer')) return Response.json([{ results: [{ customer: { id: '7848441666', descriptiveName: 'Aurora Teknologi', currencyCode: 'IDR', manager: true } }] }]);
        if (q.includes('FROM campaign')) return Response.json([{ results: [{ campaign: { id: '1', name: 'Zamzam', status: 'ENABLED' }, metrics: { costMicros: '25000000000', clicks: '50', impressions: '900', conversions: 5 } }] }]);
        return Response.json({});
    };
    try {
        assert.equal((await get('googleAdsReport')).data.connected, false);
        records.set('aurora:gads:' + uid, seal({ refresh: 'rt' }));
        const r = (await get('googleAdsReport', { days: '7' })).data;
        assert.equal(r.report.account.id, '6315282476');
        assert.equal(r.report.total.cost, 25000);
        assert.equal(r.report.total.clicks, 50);
        const campaignCall = calls.find((c) => c.q.includes('FROM campaign'));
        assert.equal(campaignCall.login, '7848441666');
        assert.match(campaignCall.q, /DURING LAST_7_DAYS/);
        assert.match(campaignCall.path, /customers\/6315282476\/googleAds:searchStream$/);
        globalThis.fetch = async (url, init) => {
            const u = new URL(url); const q = typeof init?.body === 'string' ? JSON.parse(init.body).query : '';
            if (u.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'at' });
            if (u.pathname.endsWith('listAccessibleCustomers')) return Response.json({ resourceNames: ['customers/6315282476'] });
            if (q.includes('FROM customer')) return Response.json([{ results: [{ customer: { id: '6315282476', descriptiveName: 'Syafaa', currencyCode: 'IDR', manager: false, status: 'CANCELED' } }] }]);
            return Response.json([{ error: { message: 'The caller does not have permission', details: [{ errors: [{ errorCode: { authorizationError: 'CUSTOMER_NOT_ENABLED' }, message: 'not enabled' }] }] } }], { status: 403 });
        };
        const off = (await get('googleAdsReport')).data;
        assert.equal(off.accounts.length, 1);
        assert.match(off.report.error, /cancelled or not active/);
    } finally { globalThis.fetch = originalFetch; }
});

test('LinkedIn: Page list, posting as the Page with escaped text, replies only to real post ids', async () => {
    const { linkedinText } = await import('../api/aurora.js');
    assert.equal(linkedinText('Promo (50%) #kurma @Syafaa'), 'Promo \\(50%\\) \\#kurma \\@Syafaa');
    const uid = '4444';
    const key = crypto.createHash('sha256').update('test-session').digest();
    const body = uid + '.' + (Date.now() + 60000);
    const cookie = 'aurora_session=' + body + '.' + crypto.createHmac('sha256', key).update(body).digest('hex');
    records.set('aurora:user:' + uid, seal({ id: uid, token: 'user-token', pages: [] }));
    const get = (a, query) => aurora({ method: 'GET', headers: { ...headers, cookie }, query: { a, ...query } }, response());
    const post = (a, data) => aurora({ method: 'POST', headers: { ...headers, cookie }, query: { a }, body: data }, response());
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const u = new URL(url); calls.push({ path: u.pathname, search: u.search, method: init?.method || 'GET', version: init?.headers?.['LinkedIn-Version'], body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        if (u.pathname.endsWith('/organizationAcls')) return Response.json({ elements: [{ organization: 'urn:li:organization:111' }] });
        if (u.pathname.endsWith('/organizations/111')) return Response.json({ localizedName: 'PT Aurora' });
        if (u.pathname.includes('/networkSizes/')) return Response.json({ firstDegreeSize: 10 });
        if (u.pathname.endsWith('/organizationalEntityShareStatistics')) return Response.json({ elements: [{ totalShareStatistics: { impressionCount: 500, clickCount: 7 } }] });
        if (u.pathname.endsWith('/posts') && init?.method === 'POST') return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:9' } });
        return Response.json({});
    };
    try {
        assert.equal((await get('linkedinPages')).data.connected, false);
        records.set('aurora:linkedin:' + uid, seal({ token: 'li', until: Date.now() + 30 * 86400e3 }));
        const pages = (await get('linkedinPages')).data;
        assert.equal(pages.page.name, 'PT Aurora');
        assert.equal(pages.page.followers, 10);
        assert.equal(pages.page.impressions, 500);
        assert.equal(calls.find((c) => c.path.endsWith('/organizationAcls')).version, '202611');
        const made = (await post('linkedinPublish', { page: '111', text: 'Halo #LinkedIn' })).data;
        assert.equal(made.id, 'urn:li:share:9');
        const sent = calls.find((c) => c.method === 'POST' && c.path.endsWith('/posts')).body;
        assert.equal(sent.author, 'urn:li:organization:111');
        assert.equal(sent.commentary, 'Halo \\#LinkedIn');
        assert.equal((await post('linkedinPublish', { page: 'x', text: 'a' })).code, 400);
        assert.equal((await post('linkedinComment', { page: '111', post: 'javascript:1', text: 'hi' })).code, 400);
        assert.equal((await post('linkedinComment', { page: '111', post: 'urn:li:share:9', text: 'Terima kasih' })).code, 200);
        assert.equal((await post('linkedinPublish', { page: '111', text: 'x', image: 'http://169.254.169.254/latest' })).code, 400);
    } finally { globalThis.fetch = originalFetch; }
});

test("a client's own Meta app is accepted only with that app's signature", async () => {
    const raw = JSON.stringify({ object: 'page', entry: [{ id: 'pg', messaging: [{ sender: { id: 'cust' }, message: { text: 'Halo' } }] }] });
    const signed = (secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const req = (app, secret) => ({ method: 'POST', query: app ? { app } : {}, headers: { 'x-hub-signature-256': signed(secret) }, async *[Symbol.asyncIterator]() { yield raw; } });
    assert.equal((await hook(req('999', 'test-app'), response())).code, 403);
    assert.equal((await hook(req('123', 'client-app'), response())).code, 404);
    assert.equal((await hook(req(null, 'client-app'), response())).code, 403);
    assert.equal((await hook(req('999', 'client-app'), response())).code, 200);
    assert.equal(records.get('aurora:events:pg')[0].text, 'Halo');
});

test('client app DMs get one AI reply, and a person answering by hand silences the AI', async () => {
    process.env.GROQ_API_KEY = 'fixture';
    records.set('aurora:autoreply:pg2', 1);
    records.set('aurora:prompt:pg2', 'Kamu admin toko.');
    records.set('aurora:pagetoken:pg2', seal({ token: 'page-token' }));
    const calls = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push(String(url));
        if (String(url).includes('groq.com')) return new Response(JSON.stringify({ choices: [{ message: { content: 'Halo kak' } }] }));
        return new Response(JSON.stringify({ message_id: 'm_out' }));
    };
    const post = (messaging) => {
        const raw = JSON.stringify({ object: 'page', entry: [{ id: 'pg2', messaging: [messaging] }] });
        const sig = 'sha256=' + crypto.createHmac('sha256', 'client-app').update(raw).digest('hex');
        return hook({ method: 'POST', query: { app: '999' }, headers: { 'x-hub-signature-256': sig }, async *[Symbol.asyncIterator]() { yield raw; } }, response());
    };
    try {
        await post({ sender: { id: 'c1' }, message: { mid: 'in1', text: 'Ada sukari?' } });
        await post({ sender: { id: 'c1' }, message: { mid: 'in1', text: 'Ada sukari?' } });
        assert.equal(calls.filter((u) => u.includes('groq.com')).length, 1);
        assert.ok(calls.some((u) => u.includes('/pg2/messages')));
        await post({ sender: { id: 'pg2' }, recipient: { id: 'c1' }, message: { mid: 'm_out', is_echo: true, text: 'Halo kak' } });
        assert.equal(records.has('aurora:human:pg2:c1'), false);
        await post({ sender: { id: 'pg2' }, recipient: { id: 'c1' }, message: { mid: 'by-hand', is_echo: true, text: 'Saya admin' } });
        await post({ sender: { id: 'c1' }, message: { mid: 'in2', text: 'Oke' } });
        assert.equal(calls.filter((u) => u.includes('groq.com')).length, 1);
    } finally {
        globalThis.fetch = realFetch;
    }
});
