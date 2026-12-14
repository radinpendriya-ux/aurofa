import { kv } from '@vercel/kv';
import crypto from 'node:crypto';
import { ownedBy } from './_security.js';

const secret = process.env.AURORA_SESSION_SECRET || process.env.AURORA_APP_SECRET;
export const key = () => crypto.createHash('sha256').update(secret).digest();
export const userKey = uid => 'aurora:user:' + uid;
export const hiddenKey = page => 'aurora:hidden:' + page.id;

export function seal(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}
export function unseal(text) {
    try {
        const raw = Buffer.from(text, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    } catch {
        return null;
    }
}
export async function loadUser(uid) {
    const sealed = await kv.get(userKey(uid));
    const user = sealed ? unseal(sealed) : null;
    if (sealed && (!user?.id || String(user.id) !== String(uid))) throw Error('Account could not be verified');
    return user;
}

// Compare inside Redis so a concurrent reconnect cannot be removed or overwritten by an old refresh.
export async function changeGrant(grant, uid, previous = '', next = '') {
    if (!uid) return false;
    return !!await kv.eval(`
        local raw = redis.call('GET', KEYS[1])
        if not raw then return 0 end
        local grant = cjson.decode(raw)
        if tostring(grant.uid) ~= ARGV[1] then return 0 end
        if ARGV[2] ~= '' and grant.data ~= ARGV[2] then return 0 end
        if ARGV[3] == '' then return redis.call('DEL', KEYS[1]) end
        grant.data = ARGV[3]
        redis.call('SET', KEYS[1], cjson.encode(grant))
        return 1
    `, [grant], [String(uid), previous, next]);
}

export async function eraseAccount(uid, user) {
    if (!ownedBy({ uid: user?.id }, uid)) throw Error('Account mismatch');
    for (const page of user.pages || []) {
        // Shared Pages may have been reassigned since the user's last login.
        const keys = ['aurora:page:' + page.id, 'aurora:events:' + page.id, hiddenKey(page)];
        if (page.ig) keys.push('aurora:ig:' + page.ig.id);
        await kv.eval(`
            if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
            if KEYS[4] and redis.call('GET', KEYS[4]) == ARGV[2] then redis.call('DEL', KEYS[4]) end
            return redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
        `, keys, [String(uid), String(page.id)]);
    }
    for (const t of [user.threads, ...Object.values(user.threadsByPage || {})].filter(Boolean)) {
        await changeGrant('aurora:threads:' + t.id, uid);
    }
    for (const t of Object.values(user.tiktokByPage || {})) await changeGrant('aurora:tiktok:' + t.openId, uid);
    const index = 'desk:index:' + uid;
    for (const scope of await kv.smembers(index)) {
        if (!scope.startsWith('desk:' + uid + ':')) continue;
        const log = scope + ':log';
        const ids = await kv.lrange(log, 0, 99);
        await kv.del(scope, log, ...ids.map(id => log + ':' + id));
    }
    await kv.del(index);
    await kv.del(userKey(uid));
}
