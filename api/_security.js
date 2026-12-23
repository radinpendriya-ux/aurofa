import crypto from 'node:crypto';

export function same(actual, expected) {
    if (!actual || !expected || typeof actual !== 'string' || typeof expected !== 'string') return false;
    const a = Buffer.from(actual), b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function cookieValue(header, name) {
    const item = (header || '').split(/;\s*/).find(v => v.startsWith(name + '='));
    try { return item ? decodeURIComponent(item.slice(name.length + 1)) : ''; }
    catch { return ''; }
}

export function allowedWrite(headers) {
    const { origin, host } = headers;
    if (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin') return false;
    if (!origin) return headers['sec-fetch-site'] === 'same-origin';
    return !!host && (origin === 'https://' + host ||
        (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) && origin === 'http://' + host));
}

export function ownedBy(record, uid) {
    return !!uid && !!record?.uid && String(record.uid) === String(uid);
}

function linkKey(provider, uid, session, state) {
    const digest = crypto.createHash('sha256').update(session).digest('hex');
    return 'aurora:link:' + [provider, uid, digest, state].join(':');
}

export async function startLink(db, provider, uid, page, session) {
    const state = crypto.randomBytes(32).toString('hex');
    await db.set(linkKey(provider, uid, session, state), { page: page || null }, { ex: 900 });
    return state;
}

export async function finishLink(db, provider, uid, page, session, state) {
    if (!uid || !session || typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state)) return false;
    const pending = await db.getdel(linkKey(provider, uid, session, state));
    return pending?.page === (page || null);
}

export async function cleanupVideos(list, remove, now = Date.now()) {
    let cursor, count = 0;
    do {
        const batch = await list({ prefix: 'tiktok/', limit: 100, cursor });
        const expired = batch.blobs.filter(b => b.pathname.startsWith('tiktok/') &&
            b.uploadedAt && new Date(b.uploadedAt).getTime() < now - 86400e3);
        if (expired.length) await remove(expired.map(b => b.url));
        count += expired.length;
        if (!batch.hasMore) break;
        if (!batch.cursor || batch.cursor === cursor) throw Error('Missing continuation cursor');
        cursor = batch.cursor;
    } while (cursor);
    return count;
}

// One token renewal at a time per grant: TikTok voids the old refresh token on every renewal (rotation, required by
// 31 Jan 2027), so two requests renewing at once would break the connection. The grant is read again inside the lock;
// a request that waited uses the token the other one just saved instead of renewing with the voided one.
export async function renewOnce(db, lockKey, { read, stale, renew }, wait = ms => new Promise(r => setTimeout(r, ms))) {
    let locked = false;
    for (let i = 0; i < 20 && !(locked = !!await db.set(lockKey, 1, { nx: true, ex: 15 })); i++) await wait(500);
    try {
        const current = await read();
        if (!current || !stale(current)) return current;
        if (!locked) throw Object.assign(new Error('Access is being renewed. Please try again.'), { status: 503 });
        return await renew(current);
    } finally {
        if (locked) await db.del(lockKey);
    }
}
