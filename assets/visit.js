// Counts visits and clicks for /traffic. No cookies; the owner's own browser is left out after opening /traffic.
(() => {
     try { if (localStorage.getItem('aurora_no_count')) return; } catch {}
     const send = (data) => navigator.sendBeacon('/api/visit', new Blob([JSON.stringify({ path: location.pathname, ...data })], { type: 'application/json' }));
     // Meta ad measurement through our own server (/api/visit): the ad click id is kept 7 days in this browser, no cookie.
     let fbc = '';
     try {
          const click = new URLSearchParams(location.search).get('fbclid');
          if (click) localStorage.setItem('aurora_fbc', JSON.stringify({ v: `fb.1.${Date.now()}.${click}`, t: Date.now() }));
          const kept = JSON.parse(localStorage.getItem('aurora_fbc') || 'null');
          if (kept && Date.now() - kept.t < 7 * 86400e3) fbc = kept.v; else localStorage.removeItem('aurora_fbc');
     } catch {}
     const meta = (event) => navigator.sendBeacon('/api/visit', new Blob([JSON.stringify({ event, id: crypto.randomUUID?.() || String(Math.random()).slice(2, 14), url: location.href.split('#')[0].slice(0, 500), fbc })], { type: 'application/json' }));
     meta('PageView');
     if (/^\/(layanan|produk-aurora|solutions|whatsapp)\/?$/.test(location.pathname)) meta('ViewContent');
     let internal = false;
     try { internal = new URL(document.referrer).hostname.endsWith('aurofa.com'); } catch {}
     send({ referrer: document.referrer, utm: new URLSearchParams(location.search).get('utm_source') || '', internal });
     document.addEventListener('click', (event) => {
          const link = event.target.closest('a[href], #fb-login');
          if (!link) return;
          const href = link.getAttribute('href') || '';
          const click = link.id === 'fb-login' || href === '/app' ? 'sign_in' : href.startsWith('mailto:') ? 'email' : /wa\.me|whatsapp\.com/.test(href) ? 'whatsapp' : null;
          if (click) send({ click });
          if (link.id === 'request' || href === '/signup' || href === '/portal') meta('Lead');
          else if (click === 'email' || click === 'whatsapp') meta('Contact');
     });
})();
