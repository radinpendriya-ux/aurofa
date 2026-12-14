import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { backup, restore, pilot, suggest, receiveDemo, overdue } from '../assets/desk-model.js';
process.env.AURORA_SESSION_SECRET = 'fixture';
const used = new Set();
globalThis.fixture = {
    eval: async () => 1,
    set: async (k) => (used.has(k) ? null : used.add(k)),
    get: async () => null,
};
registerHooks({
    resolve(name, context, next) {
        if (name === '@vercel/kv')
            return { url: 'data:text/javascript,export const kv=globalThis.fixture', shortCircuit: true };
        return next(name, context);
    },
});
const { desk, roleFor, validate, encrypt, decrypt } = await import('../api/_desk.js');
test('sample event dedup, handover and public replies', () => {
    const { faq, rows } = pilot();
    const event = { id: 'a', type: 'dm', thread: '0', text: 'Kurma ajwa tersedia?' };
    assert.ok(receiveDemo(rows, event, faq, true, false));
    assert.equal(rows[0].messages.at(-1).text, faq[0].answer);
    assert.equal(receiveDemo(rows, event, faq, true, false), false);
    receiveDemo(rows, { ...event, id: 'b' }, faq, true, true);
    assert.equal(rows[0].messages.length, 4);
    receiveDemo(rows, { ...event, id: 'c', type: 'comment', thread: '7' }, faq, true, false);
    assert.equal(rows.at(-1).messages.length, 2);
    for (const text of ['refund kurma ajwa tersedia', 'admin', 'hello', 'OTP 12345', ''])
        assert.equal(suggest(text, faq), '');
    assert.ok(overdue({ due: '2000-01-01', stage: 'New' }));
    assert.ok(!overdue({ due: '2000-01-01', stage: 'Closed' }));
});
test('workspace isolation and bounded fields', () => {
    const data = validate(pilot());
    const raw = encrypt('one', data);
    assert.deepEqual(decrypt('one', raw), data);
    assert.throws(() => decrypt('two', raw));
    assert.throws(() => validate({ ...data, contacts: [{ id: 'TikTok:1' }] }));
    assert.throws(() => validate({ ...data, faq: Array(101).fill(data.faq[0]) }));
    assert.equal(roleFor(['MODERATE']), 'operator');
    assert.equal(roleFor([]), 'viewer');
});
test('backup cannot move to another Page or open with wrong passphrase', async () => {
    const pass = 'example long passphrase';
    const data = { scope: 'one', ...validate(pilot()) };
    const file = await backup(data, pass);
    assert.deepEqual(await restore(file, pass, 'one'), data);
    await assert.rejects(restore(file, pass, 'two'));
    await assert.rejects(restore(file, pass + '!', 'one'));
});
test('fresh permissions, explicit intent, tenant binding, time window and single use', async () => {
    let tasks = ['MANAGE'],
        sent = 0,
        at = new Date().toISOString();
    const payload = { page: '1', uid: '2', channel: 'Messenger', id: '3' };
    const run = (extra) =>
        desk(
            { ...payload, ...extra },
            '2',
            {},
            { id: '1' },
            {
                graph: async () => ({ data: [{ id: '1', tasks }] }),
                actions: {
                    conversations: async () => [{ id: '3', contact: { id: '4' } }],
                    messages: async () => [{ at, mine: false }],
                    send: async (req) => {
                        assert.equal(req.body.recipient, '4');
                        sent++;
                    },
                },
            },
        );
    const { ticket } = await run({ op: 'messages' });
    const send = { op: 'send', text: 'hello', ticket, confirm: true };
    for (const override of [
        { page: '0' },
        { uid: '0' },
        { channel: 'TikTok' },
        { confirm: false },
        { ticket: 'wrong' },
    ])
        await assert.rejects(run({ ...send, ...override }));
    tasks = [];
    await assert.rejects(run(send));
    tasks = ['MANAGE'];
    assert.equal(sent, 0);
    await run(send);
    await assert.rejects(run(send));
    assert.equal(sent, 1);
    at = '2020-01-01';
    assert.equal((await run({ op: 'messages' })).ticket, null);
});
test('operator cannot restore or change FAQ and stale writes fail', async () => {
    const run = (extra) =>
        desk(
            { page: '1', uid: '2', op: 'save', rev: 0, contacts: [], faq: [], ...extra },
            '2',
            {},
            { id: '1' },
            {
                graph: async () => ({ data: [{ id: '1', tasks: ['MODERATE'] }] }),
                actions: {},
            },
        );
    await assert.rejects(run({ op: 'restore' }), { status: 403 });
    await assert.rejects(run({ faq: pilot().faq }), { status: 403 });
    await assert.rejects(run({ rev: 2 }), { status: 409 });
    assert.deepEqual(await run({}), { rev: 1 });
});
