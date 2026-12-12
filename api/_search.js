// Google Search Console of aurofa.com (impressions = awareness, clicks, position, search words), read with a service
// account that is a restricted user of the property. Same idea as Core's SearchConsoleInsights for yaij.id. Google
// finishes a day 2 to 3 days late. GSC_SERVICE_ACCOUNT holds the key (JSON); without it the dashboard says so.
import { kv } from '@vercel/kv';
import crypto from 'node:crypto';

const SITE = 'sc-domain:aurofa.com';

async function accessToken(account) {
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
    const assertion = `${body}.${crypto.createSign('RSA-SHA256').update(body).sign(account.private_key, 'base64url')}`;
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    const json = await response.json();
    if (!json.access_token) throw new Error(json.error_description || 'Google menolak kunci service account');
    return json.access_token;
}

export async function searchReport(from, to) {
    if (!process.env.GSC_SERVICE_ACCOUNT) return { connected: false };
    const cacheKey = `search:${from}:${to}`;
    const cached = await kv.get(cacheKey);
    if (cached) return cached;
    try {
        const token = await accessToken(JSON.parse(process.env.GSC_SERVICE_ACCOUNT));
        const query = async (dimensions, rowLimit) => {
            const response = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(SITE)}/searchAnalytics/query`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ startDate: from, endDate: to, dimensions, rowLimit }),
            });
            const json = await response.json();
            if (!response.ok) throw new Error(json.error?.message || `Search Console ${response.status}`);
            return (json.rows || []).map((r) => ({ key: r.keys?.[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }));
        };
        const [total, days, words, pages] = await Promise.all([query([], 1), query(['date'], 500), query(['query'], 20), query(['page'], 20)]);
        const report = { connected: true, total: total[0] || { clicks: 0, impressions: 0, ctr: 0, position: 0 }, days, words, pages };
        await kv.set(cacheKey, report, { ex: 3600 });
        return report;
    } catch (error) {
        return { connected: true, error: error.message };
    }
}
