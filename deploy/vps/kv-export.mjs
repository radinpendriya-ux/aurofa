// Prints every key of aurofa's Upstash KV as JSON (type, value, ttl), read-only token.
const url = process.env.KV_REST_API_URL, token = process.env.KV_REST_API_READ_ONLY_TOKEN || process.env.KV_REST_API_TOKEN;
const call = async (...cmd) => { const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(cmd) }); const j = await r.json(); if (j.error) throw new Error(j.error); return j.result; };
const out = {};
let cursor = "0";
do {
  const [next, keys] = await call("SCAN", cursor, "COUNT", 500);
  cursor = String(next);
  for (const key of keys) {
    const type = await call("TYPE", key);
    const read = { string: ["GET"], hash: ["HGETALL"], list: ["LRANGE", 0, -1], set: ["SMEMBERS"], zset: ["ZRANGE", 0, -1, "WITHSCORES"] }[type];
    out[key] = { type, ttl_ms: await call("PTTL", key), value: read ? await call(read[0], key, ...read.slice(1)) : null };
  }
} while (cursor !== "0");
process.stdout.write(JSON.stringify(out));
