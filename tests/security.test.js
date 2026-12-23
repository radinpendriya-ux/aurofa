import test from 'node:test';
import assert from 'node:assert/strict';
import { same, cookieValue, allowedWrite, ownedBy, startLink, finishLink, cleanupVideos } from '../api/_security.js';

test('signed values and malformed cookies fail closed', () => {
    assert.ok(same('valid', 'valid'));
    for (const bad of [undefined, '', 'é', 'other']) assert.equal(same(bad, 'a'), false);
    assert.equal(cookieValue('a=1; session=ok%20value', 'session'), 'ok value');
    assert.equal(cookieValue('session=%', 'session'), '');
});

test('only same-origin browser writes reach app handlers', () => {
    const host = 'www.aurofa.com';
    assert.ok(allowedWrite({ host, origin: 'https://' + host }));
    assert.ok(allowedWrite({ host, 'sec-fetch-site': 'same-origin' }));
    assert.ok(!allowedWrite({ host, origin: 'https://other.example' }));
    assert.ok(!allowedWrite({ host, 'sec-fetch-site': 'cross-site' }));
    assert.ok(!allowedWrite({ host }));
});

test('only the owner can use a linked grant', () => {
    assert.ok(ownedBy({ uid: '123' }, '123'));
    assert.ok(!ownedBy({ uid: '124' }, '123'));
    assert.ok(!ownedBy(null, '123'));
    assert.ok(!ownedBy({}, undefined));
});

test('OAuth link is single-use and bound to provider, user, session and page', async () => {
    const values = new Map();
    const db = {
        async set(k, v, options) { assert.equal(options.ex, 900); values.set(k, v); },
        async getdel(k) { const value = values.get(k); values.delete(k); return value; },
    };
    const issue = () => startLink(db, 'tiktok', '123', 'page1', 'session');
    const use = (state, provider = 'tiktok', uid = '123', page = 'page1', session = 'session') =>
        finishLink(db, provider, uid, page, session, state);
    const state = await issue();
    assert.notEqual(state, await issue());
    assert.ok(!await use(state, 'threads'));
    assert.ok(!await use(state, 'tiktok', '456'));
    assert.ok(!await use(state, 'tiktok', '123', 'page1', 'other'));
    assert.ok(await use(state));
    assert.ok(!await use(state));
    assert.ok(!await use(await issue(), 'tiktok', '123', 'page2'));
});

test('cleanup traverses pages, retaining new, unrelated and invalid records', async () => {
    const now = Date.now(), old = new Date(now - 86400001);
    const file = (pathname, uploadedAt = old) => ({ pathname, uploadedAt, url: 'https://store/' + pathname });
    const removed = [];
    const list = async ({ cursor, prefix }) => {
        assert.equal(prefix, 'tiktok/');
        return cursor ? { blobs: [file('tiktok/b')], hasMore: false } :
            { blobs: [file('tiktok/a'), file('other'), file('tiktok/c', new Date(now)), file('tiktok/d', null)], hasMore: true, cursor: 'next' };
    };
    assert.equal(await cleanupVideos(list, async urls => removed.push(...urls), now), 2);
    assert.deepEqual(removed, ['https://store/tiktok/a', 'https://store/tiktok/b']);
    await assert.rejects(cleanupVideos(list, async () => { throw Error('unavailable'); }, now));
});

test('two requests renewing a rotating token at once renew it only once', async () => {
    const { renewOnce } = await import('../api/_security.js');
    const store = new Map([['grant', { token: 'old', stale: true }]]);
    const db = {
        async set(k, v, { nx }) { if (nx && store.has(k)) return null; store.set(k, v); return 'OK'; },
        async del(k) { store.delete(k); },
    };
    const sent = [];
    const steps = {
        read: async () => store.get('grant'),
        stale: g => g.stale,
        renew: async g => {
            sent.push(g.token);
            await new Promise(r => setTimeout(r, 20));
            const next = { token: 'new', stale: false };
            store.set('grant', next);
            return next;
        },
    };
    const [a, b] = await Promise.all([renewOnce(db, 'lock', steps, ms => new Promise(r => setTimeout(r, ms / 50))), renewOnce(db, 'lock', steps, ms => new Promise(r => setTimeout(r, ms / 50)))]);
    assert.deepEqual(sent, ['old']);
    assert.equal(a.token, 'new');
    assert.equal(b.token, 'new');
    assert.ok(!store.has('lock'));
    store.set('grant', { token: 'x', stale: false });
    assert.equal((await renewOnce(db, 'lock', steps)).token, 'x');
    assert.deepEqual(sent, ['old']);
});
