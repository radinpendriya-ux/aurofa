// Google Search Console of aurofa.com (impressions = awareness, clicks, position, search words), read with the owner's
// read-only consent (scope webmasters.readonly) through the OAuth client "Traffic syafaa dan aurofa"; syafaa.com's Worker
// uses the same consent. Search Console refuses service accounts, so keyless federation could not be used. Google finishes
// a day 2 to 3 days late. Without GSC_REFRESH_TOKEN the dashboard says it is not connected.
import { kv } from '@vercel/kv';

const SITE = 'sc-domain:aurofa.com';

// Refresh token -> access token (read-only, 1 hour).
async function accessToken() {
    const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
            client_id: process.env.GSC_CLIENT_ID,
            client_secret: process.env.GSC_CLIENT_SECRET,
            refresh_token: process.env.GSC_REFRESH_TOKEN,
            grant_type: 'refresh_token',
        }),
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error_description || json.error || `Google ${response.status}`);
    return json.access_token;
}

export async function searchReport(from, to) {
    if (!process.env.GSC_REFRESH_TOKEN) return { connected: false };
    const cacheKey = `search:${from}:${to}`;
    const cached = await kv.get(cacheKey);
    if (cached) return cached;
    try {
        const token = await accessToken();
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
