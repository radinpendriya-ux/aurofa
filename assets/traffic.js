// /traffic: how many people see (Google), visit and click on aurofa.com. Data from /api/aurora?a=traffic (owner only).
(() => {
     const $ = (s) => document.querySelector(s);
     const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
     const num = (v, digits = 0) => Number(v || 0).toLocaleString('id-ID', { maximumFractionDigits: digits });
     const date = (d) => new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
     const SOURCES = { direct: 'Langsung (ketik alamat / tautan tanpa asal)', google: 'Google', bing: 'Bing', instagram: 'Instagram', facebook: 'Facebook', whatsapp: 'WhatsApp', tiktok: 'TikTok', youtube: 'YouTube', linkedin: 'LinkedIn', chatgpt: 'ChatGPT', claude: 'Claude', perplexity: 'Perplexity', other: 'Lainnya' };
     const PAGES = { '/': 'Beranda (Inggris)', '/id': 'Beranda (Indonesia)', '/solutions': 'Solutions', '/whatsapp': 'WhatsApp', '/security': 'Security', '/about': 'About', '/help': 'Help', '/contact': 'Contact', '/privacy': 'Privacy', '/terms': 'Terms', '/data-deletion': 'Data deletion', '/app': 'Aplikasi', '/syafaa': 'Toko Syafaa Kurma', other: 'Lainnya' };
     const CLICKS = { sign_in: 'Tombol masuk / buka aplikasi', email: 'Alamat email', whatsapp: 'Tautan WhatsApp' };
     const region = (c) => { try { return new Intl.DisplayNames(['id'], { type: 'region' }).of(c); } catch { return 'Tidak diketahui'; } };

     function change(now, before, lowerIsBetter) {
          if (!before) return '<span class="chg muted">belum ada pembanding</span>';
          const diff = ((now - before) / before) * 100;
          const good = lowerIsBetter ? diff < 0 : diff > 0;
          return `<span class="chg ${Math.abs(diff) < 0.5 ? 'muted' : good ? 'up' : 'down'}">${diff > 0 ? '▲' : '▼'} ${num(Math.abs(diff))}% dari periode sebelumnya</span>`;
     }
     const card = (title, value, note, chg) => `<div class="card"><p class="muted" style="margin:0">${title}</p><div class="kpi">${value}</div>${chg || ''}<p style="font-size:13px">${note}</p></div>`;
     const chart = (rows, key, label) => {
          const max = Math.max(0, ...rows.map((r) => r[key]));
          return rows.length ? `<div class="chart" role="img" aria-label="${label}">${rows.map((r) => `<div style="height:${(r[key] / (max || 1)) * 100}%" title="${date(r.date)}: ${num(r[key])}"></div>`).join('')}</div><div class="axis"><span>${date(rows[0].date)}</span><span>Tertinggi ${num(max)}</span><span>${date(rows.at(-1).date)}</span></div>` : '';
     };
     const bars = (title, group, name) => {
          const rows = Object.entries(group).sort((a, b) => b[1] - a[1]).slice(0, 10);
          const max = rows[0]?.[1] || 1;
          return `<div class="card"><h3>${title}</h3>${rows.length ? rows.map(([k, v]) => `<div class="bar"><i style="width:${(v / max) * 100}%"></i><span>${esc(name(k))}</span><b>${num(v)}</b></div>`).join('') : '<p>Belum ada data.</p>'}</div>`;
     };
     const table = (title, rows, head, clean = (v) => v) => `<div class="card" style="overflow-x:auto"><h3>${title}</h3>${rows.length ? `<table><tr><th>${head}</th><th>Tampil</th><th>Klik</th><th>Posisi</th></tr>${rows.slice(0, 10).map((r) => `<tr><td style="overflow-wrap:anywhere">${esc(clean(r.key))}</td><td>${num(r.impressions)}</td><td>${num(r.clicks)}</td><td>${num(r.position, 1)}</td></tr>`).join('')}</table>` : '<p>Belum ada data dari Google untuk periode ini.</p>'}</div>`;

     async function load(days) {
          document.querySelectorAll('#range button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.days === String(days))));
          $('#out').innerHTML = '<p class="muted">Memuat…</p>';
          const res = await fetch(`/api/aurora?a=traffic&days=${days}`);
          const d = await res.json().catch(() => ({ error: 'Gagal memuat' }));
          if (res.status === 401) { $('#out').innerHTML = '<p class="notice">Masuk dulu dengan Facebook di <a href="/app">aurofa.com/app</a>, lalu buka halaman ini lagi.</p>'; return; }
          if (!res.ok) { $('#out').innerHTML = `<p class="notice error">${esc(d.error)}</p>`; return; }
          try { localStorage.setItem('aurora_no_count', '1'); } catch {}
          const s = d.search;
          const clicks = Object.values(d.now.click).reduce((a, b) => a + b, 0);
          const clicksBefore = Object.values(d.before.click).reduce((a, b) => a + b, 0);
          const google = !s.connected ? '<p class="notice">Google Search Console belum tersambung ke halaman ini.</p>'
               : s.error ? `<p class="notice error">Google Search Console: ${esc(s.error)}</p>`
               : `<div class="grid">${card('Tampil di Google (awareness)', num(s.total.impressions), 'Berapa kali aurofa.com muncul di hasil pencarian', change(s.total.impressions, d.searchBefore?.impressions))}
                    ${card('Klik dari Google', num(s.total.clicks), 'Orang yang mengeklik hasil pencarian', change(s.total.clicks, d.searchBefore?.clicks))}
                    ${card('Rasio klik', num(s.total.ctr * 100, 1) + '%', 'Klik dibagi tampil')}
                    ${card('Posisi rata-rata', s.total.position ? num(s.total.position, 1) : '–', 'Makin kecil makin baik; 1–10 = halaman pertama', change(s.total.position, d.searchBefore?.position, true))}</div>
                    <div class="card" style="margin-top:16px"><h3>Tampil di Google per hari</h3>${chart(s.days.map((r) => ({ date: r.key, v: r.impressions })), 'v', 'Tampil di Google per hari') || '<p>Belum ada data.</p>'}</div>
                    <div class="grid" style="margin-top:16px">${table('Kata yang dicari orang', s.words, 'Kata')}${table('Halaman yang muncul', s.pages, 'Halaman', (v) => v.replace(/^https?:\/\/(www\.)?aurofa\.com/, '') || '/')}</div>`;
          $('#out').innerHTML = `<h2>1. Awareness: terlihat di Google</h2><p class="sub">Data Google terlambat 2–3 hari.</p>${google}
               <h2>2. Kunjungan ke situs</h2><p class="sub">${date(d.from)} sampai ${date(d.to)}, dihitung langsung. Robot dan browser Anda sendiri tidak dihitung.</p>
               <div class="grid">${card('Pengunjung', num(d.now.visitors), 'Orang berbeda per hari, dijumlahkan', change(d.now.visitors, d.before.visitors))}
               ${card('Halaman dibuka', num(d.now.views), 'Semua halaman', change(d.now.views, d.before.views))}
               ${card('Halaman per pengunjung', d.now.visitors ? num(d.now.views / d.now.visitors, 1) : '–', 'Makin tinggi, makin tertarik')}</div>
               <div class="card" style="margin-top:16px"><h3>Pengunjung per hari</h3>${chart(d.daily, 'visitors', 'Pengunjung per hari')}</div>
               <div class="grid" style="margin-top:16px">${bars('Datang dari mana', d.now.source, (k) => SOURCES[k] || k)}${bars('Halaman terpopuler', d.now.page, (k) => PAGES[k] || k)}${bars('Negara', d.now.country, region)}${bars('Perangkat', d.now.device, (k) => (k === 'mobile' ? 'HP' : 'Komputer'))}</div>
               <h2>3. Tindakan</h2><p class="sub">Klik yang menunjukkan minat.</p>
               <div class="grid">${card('Klik tombol penting', num(clicks), 'Masuk, email, dan WhatsApp', change(clicks, clicksBefore))}${bars('Rincian klik', d.now.click, (k) => CLICKS[k] || k)}</div>
               <h2>Melacak promosi</h2><p class="sub">Tambahkan <b>?utm_source=nama</b> di akhir tautan yang Anda bagikan, misalnya <b>aurofa.com/id?utm_source=brosur</b>. Nama itu akan muncul di “Datang dari mana”.</p>`;
     }
     $('#range').addEventListener('click', (e) => { if (e.target.dataset.days) load(Number(e.target.dataset.days)); });
     load(28);
})();
