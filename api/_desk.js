import { kv } from '@vercel/kv';
import { randomUUID, createHmac, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { key, seal, unseal } from './_accounts.js';

function requireValue(ok, status = 400) {
    if (!ok)
        throw Object.assign(
            Error(
                status === 409
                    ? 'Workspace changed. Reload before continuing.'
                    : 'Operation unavailable. Check account and permissions.',
            ),
            { status },
        );
}
export function roleFor(tasks = []) {
    return tasks.includes('MANAGE')
        ? 'admin'
        : tasks.some((t) => ['MODERATE', 'MESSAGING'].includes(t))
          ? 'operator'
          : 'viewer';
}
function field(s, max, optional = false) {
    requireValue(typeof s === 'string' && s.length <= max && (optional || s.trim()));
    return s.trim();
}
export function validate(data) {
    requireValue(
        Array.isArray(data?.faq) &&
            data.faq.length <= 100 &&
            Array.isArray(data.contacts) &&
            data.contacts.length <= 300,
    );
    const faq = data.faq.map((f) => ({ question: field(f?.question, 180), answer: field(f?.answer, 500) }));
    const ids = new Set();
    const contacts = data.contacts.map((c) => {
        const id = field(c?.id, 250);
        requireValue(/^(Messenger|Instagram|Facebook|Threads|WhatsApp):[\w.:-]+$/.test(id) && !ids.has(id));
        ids.add(id);
        requireValue(['New', 'Interested', 'Customer', 'Closed'].includes(c.stage) && typeof c.human === 'boolean');
        requireValue(
            c.due === '' ||
                (/^\d{4}-\d\d-\d\d$/.test(c.due) &&
                    Number.isFinite(Date.parse(c.due)) &&
                    new Date(c.due).toISOString().startsWith(c.due)),
        );
        return {
            id,
            name: field(c.name, 120),
            note: field(c.note, 500, true),
            stage: c.stage,
            due: c.due,
            human: c.human,
        };
    });
    return { faq, contacts };
}
export function encrypt(scope, data) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHmac('sha256', key()).update(scope).digest(), iv);
    const body = cipher.update(JSON.stringify(data));
    return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString('base64');
}
export function decrypt(scope, raw) {
    const buf = Buffer.from(raw, 'base64');
    const cipher = createDecipheriv(
        'aes-256-gcm',
        createHmac('sha256', key()).update(scope).digest(),
        buf.subarray(0, 12),
    );
    cipher.setAuthTag(buf.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(buf.subarray(12, -16)), cipher.final()]));
}

// Each event expires independently. The index holds only random identifiers.
async function audit(scope, action, channel = '') {
    const id = randomUUID();
    await kv.eval(
        `
        redis.call('SADD',KEYS[3],ARGV[3])
        redis.call('SET',KEYS[2],ARGV[2],'EX',7776000)
        redis.call('LPUSH',KEYS[1],ARGV[1])
        if redis.call('LLEN',KEYS[1]) > 100 then
            local old = redis.call('RPOP',KEYS[1])
            redis.call('DEL',KEYS[1]..':'..old)
        end
        redis.call('EXPIRE',KEYS[1],7776000)
        return 1`,
        [scope + ':log', scope + ':log:' + id, 'desk:index:' + scope.split(':')[1]],
        [id, encrypt(scope, { action, channel, at: Date.now() }), scope],
    );
}
export async function desk(body, uid, user, page, { actions, graph, isOwner, threadsProfile }) {
    const { op, channel, number } = body;
    requireValue(body.page === page.id && body.uid === String(uid), 409);
    const pages = await graph('me/accounts', user.token, { params: { fields: 'id,tasks', limit: 50 } });
    const current = pages.data?.find((p) => p.id === page.id);
    requireValue(current, 403);
    const role = roleFor(current.tasks);
    const scope = 'desk:' + uid + ':' + page.id;
    const call = (name, query = {}, payload = {}) => actions[name]({ query, body: payload }, null, uid, user);
    const write = role !== 'viewer';
    if (!write && op === 'load') return { role, contacts: [], faq: [], events: [], wa: false, rev: 0 };
    requireValue(write, 403);
    if (op === 'load' || op === 'save' || op === 'restore') {
        const raw = await kv.get(scope);
        const old = raw ? decrypt(scope, raw) : { rev: 0, faq: [], contacts: [] };
        if (op === 'load') {
            const ids = await kv.lrange(scope + ':log', 0, 99);
            const events = ids.length ? await kv.mget(...ids.map((id) => scope + ':log:' + id)) : [];
            return { ...old, role, wa: isOwner(uid), events: events.filter(Boolean).map((v) => decrypt(scope, v)) };
        }
        requireValue(write && (op !== 'restore' || role === 'admin'), 403);
        requireValue(old.rev === body.rev, 409);
        const data = validate(body);
        requireValue(role === 'admin' || JSON.stringify(data.faq) === JSON.stringify(old.faq), 403);
        const rev = old.rev + 1;
        const ok = await kv.eval(
            `
            if (redis.call('GET',KEYS[1]) or '') ~= ARGV[1] then return 0 end
            redis.call('SADD',KEYS[2],KEYS[1])
            redis.call('SET',KEYS[1],ARGV[2])
            return 1`,
            [scope, 'desk:index:' + uid],
            [raw || '', encrypt(scope, { ...data, rev })],
        );
        requireValue(ok, 409);
        await audit(scope, op);
        return { rev };
    }
    requireValue(['Facebook', 'Instagram', 'Messenger', 'Threads', 'WhatsApp'].includes(channel));
    const platform = channel.toLowerCase();
    const account =
        channel === 'Threads'
            ? threadsProfile(user)?.id
            : channel === 'Instagram'
              ? page.ig?.id
              : channel === 'WhatsApp'
                ? number
                : page.id;
    requireValue(account && (channel !== 'WhatsApp' || (isOwner(uid) && /^\d{5,30}$/.test(number))), 403);
    const ticket = (kind, id, until = Date.now() + 900000) =>
        write && id && until > Date.now()
            ? seal({
                  scope,
                  channel,
                  account,
                  kind,
                  id,
                  until: Math.min(until, Date.now() + 900000),
                  nonce: randomUUID(),
              })
            : null;
    const windowEnd = (at) => Date.parse(at) + 86400000;
    if (op === 'send') {
        const t = unseal(body.ticket);
        requireValue(
            write &&
                body.confirm === true &&
                t?.scope === scope &&
                t.channel === channel &&
                t.account === account &&
                t.until > Date.now(),
            403,
        );
        const text = field(body.text, 500);
        requireValue(await kv.set('desk:used:' + t.nonce, '1', { nx: true, ex: 900 }), 409);
        await audit(scope, 'Confirmed', channel);
        try {
            if (t.kind === 'dm') await call('send', {}, { recipient: t.id, text });
            else if (t.kind === 'wa') await call('waSend', {}, { number, to: t.id, text });
            else await call(channel === 'Threads' ? 'threadsReply' : 'reply', {}, { platform, id: t.id, text });
        } catch (e) {
            await audit(scope, 'Check delivery', channel);
            throw e;
        }
        await audit(scope, 'Accepted', channel);
        return { ok: true };
    }
    if (op === 'messages') {
        requireValue(['Messenger', 'Instagram'].includes(channel));
        const c = (await call('conversations', { platform })).find((c) => c.id === body.id);
        requireValue(c, 409);
        const messages = await call('messages', { id: c.id });
        return { messages, ticket: ticket('dm', c.contact.id, windowEnd(messages.findLast((m) => !m.mine)?.at)) };
    }
    requireValue(op === 'list');
    try {
        if (channel === 'WhatsApp') {
            const groups = new Map();
            for (const e of (await call('waEvents', { number })).reverse()) {
                if (!['message', 'echo'].includes(e.type)) continue;
                const name = e.from || e.to;
                if (!name) continue;
                if (!groups.has(name)) groups.set(name, { id: number + ':' + name, name, messages: [] });
                const row = groups.get(name);
                row.messages.push({ text: e.text, at: e.at, mine: e.type === 'echo' });
                if (e.type === 'message') row.ticket = ticket('wa', name, Number(e.sent) * 1000 + 86400000);
            }
            return [...groups.values()];
        }
        const rows = [];
        if (channel === 'Messenger' || channel === 'Instagram') {
            for (const c of await call('conversations', { platform }))
                rows.push({
                    id: c.id,
                    name: c.contact.name,
                    detail: true,
                    messages: [{ text: c.last, at: c.updated }],
                });
        }
        if (channel !== 'Messenger') {
            for (const p of await call(channel === 'Threads' ? 'threadsPosts' : 'posts', { platform })) {
                for (const c of p.comments || p.replies || [])
                    if (!c.hidden)
                        rows.push({
                            id: c.id,
                            name: c.from || 'Visitor',
                            public: true,
                            context: p.text,
                            messages: [c, ...(c.replies || [])],
                            ticket: ticket('comment', c.id),
                        });
            }
        }
        return rows;
    } catch (e) {
        await audit(scope, 'Sync failed', channel);
        throw e;
    }
}
