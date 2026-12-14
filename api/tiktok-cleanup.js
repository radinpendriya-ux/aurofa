import { del, list } from '@vercel/blob';
import { cleanupVideos, same } from './_security.js';

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') return res.status(405).end();
    const secret = process.env.CRON_SECRET;
    if (!secret || !same(req.headers.authorization, 'Bearer ' + secret)) return res.status(401).end();
    try {
        return res.json({ deleted: await cleanupVideos(list, del) });
    } catch {
        console.error('Aurora TikTok scheduled cleanup failed');
        return res.status(500).end();
    }
}
