// Google Search Console of aurofa.com (impressions = awareness, clicks, position, search words), read as a service
// account that is a restricted user of the property, without any key (the organisation forbids keys). Same idea as Core's SearchConsoleInsights for yaij.id. Google
// finishes a day 2 to 3 days late. Until GSC_CONNECTED is set the dashboard says it is not connected.
import { kv } from '@vercel/kv';

const SITE = 'sc-domain:aurofa.com';

// Google account this project may act as, and where Google checks Vercel's identity token (Workload Identity Federation).
// None of these is a secret: only a token Vercel signs for this project's production deployment is accepted.
const GOOGLE = {
    audience: '//iam.googleapis.com/projects/517534749321/locations/global/workloadIdentityPools/vercel/providers/vercel',
    account: 'aurofa-traffic@project-29b0f967-746e-477c-bd3.iam.gserviceaccount.com',
};

async function post(url, body, token) {
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error_description || json.error?.message || `Google ${response.status}`);
    return json;
}

// Vercel's identity token → Google's short-lived token → the service account's token (read-only, 1 hour). No key exists.
async function accessToken(identity) {
    const federated = await post('https://sts.googleapis.com/v1/token', {
        grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
        audience: GOOGLE.audience,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
        subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
        subjectToken: identity,
    });
    const account = await post(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${GOOGLE.account}:generateAccessToken`, {
        scope: ['https://www.googleapis.com/auth/webmasters.readonly'],
    }, federated.access_token);
    return account.accessToken;
}

export async function searchReport(from, to, identity) {
    // GSC_CONNECTED is set once Google trusts this project and the account can read the property.
    if (!process.env.GSC_CONNECTED || !identity) return { connected: false };
    const cacheKey = `search:${from}:${to}`;
    const cached = await kv.get(cacheKey);
    if (cached) return cached;
    try {
        const token = await accessToken(identity);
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
        // Google has not let the reader account in yet (its form refuses service accounts for now).
        if (/sufficient permission/i.test(error.message)) return { connected: false };
        return { connected: true, error: error.message };
    }
}
