// Serves aurofa.com outside Vercel: the static pages, api/*.js handlers and vercel.json's headers,
// redirects, rewrites and cleanUrls, so the same repo runs on Vercel and on the VPS unchanged.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const config = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY = 10 * 1024 * 1024;
// Never served as files: code, config, docs and anything hidden.
const PRIVATE = /^\/(api|node_modules|docs|tests)(\/|$)|\/\.|^\/(package(-lock)?\.json|vercel\.json|server\.mjs|Dockerfile|README\.md)$/;
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.pdf': 'application/pdf',
};

// Vercel's source patterns used here: plain paths, regex groups like /(a|b)(/.*)?, and :name* segments.
const pattern = (source) => new RegExp('^' + source.replace(/\/:(\w+)\*/g, '(?:/(.*))?') + '$');
const headerRules = config.headers.map((h) => ({ re: pattern(h.source), headers: h.headers }));
const redirects = config.redirects.map((r) => ({ re: pattern(r.source), ...r }));
const rewrites = config.rewrites.map((r) => ({ re: pattern(r.source), ...r }));

function query(params) {
    const out = {};
    for (const [k, v] of params) out[k] = k in out ? [].concat(out[k], v) : v;
    return out;
}

async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) throw Object.assign(new Error('Body too large'), { status: 413 });
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

function parseBody(raw, type) {
    if (!raw.length) return undefined;
    if (type.includes('application/json')) {
        try { return JSON.parse(raw.toString('utf8')); } catch { return raw.toString('utf8'); }
    }
    if (type.includes('application/x-www-form-urlencoded')) return query(new URLSearchParams(raw.toString('utf8')));
    if (type.startsWith('text/')) return raw.toString('utf8');
    return raw;
}

// The helpers Vercel adds to Node's req / res.
function vercelify(req, res, url, raw) {
    req.query = query(url.searchParams);
    req.body = parseBody(raw, String(req.headers['content-type'] || ''));
    req.cookies = Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
    // Handlers that verify a signature read the raw stream themselves (aurora-webhook.js).
    req[Symbol.asyncIterator] = async function* () { if (raw.length) yield raw; };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (data) => {
        if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(data));
        return res;
    };
    res.send = (data) => {
        if (data !== null && typeof data === 'object' && !Buffer.isBuffer(data)) return res.json(data);
        if (typeof data === 'string' && !res.getHeader('Content-Type')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(data);
        return res;
    };
    res.redirect = (a, b) => {
        res.statusCode = b === undefined ? 307 : a;
        res.setHeader('Location', b === undefined ? a : b);
        res.end();
        return res;
    };
}

const handlers = new Map();
async function handler(name) {
    if (!handlers.has(name)) handlers.set(name, import(path.join(ROOT, 'api', name + '.js')).then((m) => m.default));
    return handlers.get(name);
}

async function serveFile(req, res, file, status = 200) {
    const info = await stat(file);
    const etag = `"${info.size.toString(36)}-${info.mtimeMs.toString(36)}"`;
    res.setHeader('Content-Type', TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) { res.statusCode = 304; return res.end(); }
    res.statusCode = status;
    res.end(req.method === 'HEAD' ? undefined : await readFile(file));
}

// cleanUrls: /about → about.html, /app → app/index.html.
function staticFile(pathname) {
    let clean;
    try { clean = path.posix.normalize(decodeURIComponent(pathname)); } catch { return null; }
    if (PRIVATE.test(clean)) return null;
    const base = path.join(ROOT, clean);
    if (!base.startsWith(ROOT)) return null;
    const trimmed = base.replace(/\/+$/, '');
    for (const file of [trimmed + '.html', path.join(trimmed, 'index.html'), base]) {
        if (file.startsWith(ROOT) && existsSync(file) && !file.endsWith('/') && !existsSync(file + '/')) return file;
    }
    return null;
}

async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let { pathname } = url;
    for (const rule of headerRules) if (rule.re.test(pathname)) for (const h of rule.headers) res.setHeader(h.key, h.value);

    for (const r of redirects) {
        const m = r.re.exec(pathname);
        if (m) return res.writeHead(r.permanent ? 308 : 307, { Location: r.destination.replace(/:path\*/, m[1] || '') }).end();
    }
    if (pathname.endsWith('.html') && pathname !== '/index.html' && staticFile(pathname)) {
        return res.writeHead(308, { Location: pathname.slice(0, -5) + url.search }).end();
    }
    for (const r of rewrites) {
        if (!r.re.test(pathname)) continue;
        const dest = new URL(r.destination, 'http://localhost');
        for (const [k, v] of dest.searchParams) url.searchParams.set(k, v);
        pathname = dest.pathname;
        break;
    }

    const api = /^\/api\/([\w-]+)\/?$/.exec(pathname);
    if (api && !api[1].startsWith('_') && existsSync(path.join(ROOT, 'api', api[1] + '.js'))) {
        const raw = await readBody(req);
        vercelify(req, res, url, raw);
        await (await handler(api[1]))(req, res);
        return;
    }
    const file = staticFile(pathname === '/' ? '/index' : pathname);
    if (file && (req.method === 'GET' || req.method === 'HEAD')) return serveFile(req, res, file);
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not found');
}

http.createServer((req, res) => {
    route(req, res).catch((err) => {
        console.error(req.method, req.url.split('?')[0], err?.stack || err);
        if (!res.headersSent) res.writeHead(err?.status || 500, { 'Content-Type': 'text/plain; charset=utf-8' });
        if (!res.writableEnded) res.end(err?.status === 413 ? 'Payload too large' : 'Server error');
    });
}).listen(PORT, () => console.log(`aurofa listening on ${PORT}`));
