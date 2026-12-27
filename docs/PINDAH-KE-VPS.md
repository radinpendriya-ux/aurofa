# Memindahkan aurofa.com dari Vercel ke VPS

Dokumen ini tidak berisi nilai kunci. **Semua 49 kunci** dicadangkan 15 Des 2026 ke Keychain Mac owner
(layanan `aurofa-env`), dikeluarkan jadi `.env` dengan `sh ~/.config/aurofa/env-export.sh > .env`.

## 1. Kunci

Vercel tidak mengembalikan nilai kunci berjenis **sensitive** lewat API atau `vercel env pull`
(hanya teks pengganti). Cadangan 15 Des diambil lewat fungsi sementara yang terenkripsi, lalu dihapus.
Kunci yang ditambahkan setelah tanggal itu harus disimpan sendiri ke Keychain. Tabel di bawah = sumber
untuk membuat ulang kunci (bila bocor atau dicabut); membuat baru aman: pasang, uji, cabut yang lama.

**Wajib sama persis:** `AURORA_SESSION_SECRET`. Ia mengenkripsi sesi dan semua sambungan yang tersimpan
(Facebook, Google Ads, LinkedIn, Threads, TikTok). Kalau berubah, semua pengguna harus login dan
menyambung ulang. Nilainya ada di Keychain.

| Kunci | Di Keychain? | Sumber kalau perlu dibuat ulang |
|---|---|---|
| AURORA_SESSION_SECRET, AURORA_VERIFY_TOKEN | ya | buatan sendiri (jangan diganti SESSION_SECRET) |
| AURORA_APP_ID, AURORA_APP_SECRET, AURORA_LOGIN_CONFIG_ID | ya | Meta app Aurora AI Agent 1211180407761002 › Pengaturan Dasar |
| AURORA_THREADS_APP_SECRET | ya | app Meta "Aurora AI Agent Threads" › Pengaturan Dasar › Tampilkan |
| META_ACCESS_TOKEN, AURORA_CLIENT_WA_TOKEN | ya | Meta Business › Pengguna sistem › Buat token |
| AURORA_META_DATASET_ID | ya | Events Manager, set data aurofa.com 1736649648168908 |
| AURORA_META_CAPI_TOKEN | ya | Events Manager › set data aurofa.com › Pengaturan › Buat token akses |
| AURORA_GOOGLE_CLIENT_ID, AURORA_YT_CLIENT_ID, AURORA_GADS_CLIENT_ID | ya | Google Cloud › Google Auth Platform › Clients |
| AURORA_GOOGLE_CLIENT_SECRET, AURORA_YT_CLIENT_SECRET, AURORA_GADS_CLIENT_SECRET, GOOGLE_CLIENT_SECRET, GSC_CLIENT_SECRET | ya | Google Cloud › Clients › client terkait › Add secret (lama dihapus setelah pindah) |
| GOOGLE_CLIENT_ID, GSC_CLIENT_ID, GOOGLE_REFRESH_TOKEN, GSC_REFRESH_TOKEN, GOOGLE_CALENDAR_ID | ya | client Google terkait; refresh token = izinkan ulang |
| AURORA_GADS_LOGIN_CUSTOMER | ya | akun pengelola Google Ads 784-844-1666 |
| AURORA_LINKEDIN_CLIENT_ID | ya | LinkedIn Developers › app Aurora Pages 266882017 › Auth |
| AURORA_LINKEDIN_CLIENT_SECRET | ya | LinkedIn Developers › Auth › Show (bisa dilihat lagi) |
| AURORA_TIKTOK_CLIENT_KEY | ya | TikTok for Developers › app Aurora |
| AURORA_TIKTOK_CLIENT_SECRET | ya | TikTok for Developers › app Aurora (bisa dilihat lagi) |
| KV_URL, KV_REST_API_URL, KV_REST_API_TOKEN, KV_REST_API_READ_ONLY_TOKEN, REDIS_URL | ya | dasbor Upstash (database KV proyek ini) |
| BLOB_READ_WRITE_TOKEN | ya | hanya berlaku di Vercel Blob; diganti penyimpanan lain di VPS |
| AURORA_OPENAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, CEREBRAS_API_KEY, DEEPSEEK_API_KEY, MISTRAL_API_KEY | ya | dasbor tiap penyedia AI, buat kunci baru |
| RESEND_API_KEY, AURORA_RESEND_ENABLED | ya | Resend › API Keys |
| MIDTRANS_SANDBOX_SERVER_KEY | ya | Midtrans (sandbox) › Settings › Access Keys |
| ADMIN_SECRET_KEY, CRON_SECRET, CRON_SECRET_KEY | ya | buatan sendiri: `openssl rand -hex 32` |
| AURORA_OWNER_IDS, AI_SYSTEM_PROMPT | ya | — |
| NOMOR_HP_SAYA | ya | nomor HP owner |

Setiap kali kunci baru dibuat, simpan juga ke Keychain:
`security add-generic-password -U -s aurofa-env -a NAMA -w 'NILAI'`.

## 2. Yang terikat ke Vercel di kode

- **Penyimpanan:** `@vercel/kv` adalah Upstash Redis lewat REST; tetap bisa dipakai dari VPS dengan
  `KV_REST_API_URL` + `KV_REST_API_TOKEN` (data tidak perlu dipindah). `@vercel/blob` (dipakai 4 tempat)
  perlu diganti ke penyimpanan lain (Cloudflare R2 / S3) atau disk VPS.
- **Fungsi:** tiap file `api/*.js` adalah fungsi serverless (`export default function handler(req, res)`
  dengan `req.query`, `req.body`, `res.status().json()`). Di VPS: satu server Node (Express) yang
  memuat file-file itu per rute `/api/<nama>`, ditambah adaptor kecil untuk `req.query`/`req.body`/`res.json`.
- **Alamat:** `vercel.json` `rewrites`, `redirects` dan `headers` dipindah ke nginx.
- **Cron:** `/api/tiktok-cleanup` tiap hari 19.00 UTC (`0 19 * * *`) dipindah ke crontab.
- **Halaman statis** (`*.html`, `assets/`, `app/`) disajikan nginx.

## 3. Urutan pindah

1. Siapkan VPS: Node LTS, nginx, certbot.
2. Jalankan server Node dengan `.env` dari Keychain + kunci yang dibuat ulang (tabel di atas).
3. Uji di subdomain sementara (mis. `baru.aurofa.com`): login Facebook, Ads, Google Ads, LinkedIn, Threads,
   TikTok, `/api/visit`, `/traffic`. Alamat balik OAuth memakai `www.aurofa.com`, jadi uji sambungan
   dilakukan setelah langkah 4 atau dengan menambah alamat balik sementara di tiap app.
4. Ganti DNS `aurofa.com` dan `www` (Cloudflare) ke IP VPS, TTL rendah dulu.
5. Setelah stabil: cabut kunci lama yang dibuat ulang, hapus proyek Vercel.

Alamat balik di Meta, Google, LinkedIn dan TikTok tidak perlu diubah: semuanya `https://www.aurofa.com/...`.

## Situs lain

syafaa.com berjalan di Cloudflare Workers (repo `syafaa`, satu-satunya aplikasi di akun Cloudflare; tidak ada
proyek Pages). Kedelapan secret-nya (`GSC_CLIENT_ID`, `GSC_CLIENT_SECRET`, `GSC_REFRESH_TOKEN`, `META_AD_ACCOUNT`,
`META_ADS_TOKEN`, `META_CAPI_TOKEN`, `META_DATASET_ID`, `SECRET`) dicadangkan 15 Des 2026 ke Keychain layanan
`syafaa-env`: `sh ~/.config/aurofa/env-export.sh syafaa-env > .env`. Cloudflare juga tidak mengembalikan nilai
secret; cadangan diambil lewat versi Worker sementara yang tidak pernah dipasang ke syafaa.com (versi
a306c8fe, alamat pratinjau dimatikan lagi). Data D1 `syafaa` bukan kunci; cadangkan terpisah dengan
`npx wrangler d1 export syafaa --remote --output syafaa.sql` bila pindah.

## Status 27 Des 2026: sudah pindah

aurofa.com dan syafaa.com sekarang di VPS IDCloudHost 103.181.142.88. Cara deploy, backup, akses, dan jalan kembali
ada di `deploy/vps/README.md`. `@vercel/kv` (Upstash) dan `@vercel/blob` tetap dipakai dari VPS dengan kunci yang sama;
proyek Vercel jangan dihapus karena penyimpanan KV dan Blob terhubung ke proyek itu.
