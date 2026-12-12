// Counts visits and clicks for /traffic. No cookies; the owner's own browser is left out after opening /traffic.
(() => {
     try { if (localStorage.getItem('aurora_no_count')) return; } catch {}
     const send = (data) => navigator.sendBeacon('/api/visit', new Blob([JSON.stringify({ path: location.pathname, ...data })], { type: 'application/json' }));
     let internal = false;
     try { internal = new URL(document.referrer).hostname.endsWith('aurofa.com'); } catch {}
     send({ referrer: document.referrer, utm: new URLSearchParams(location.search).get('utm_source') || '', internal });
     document.addEventListener('click', (event) => {
          const link = event.target.closest('a[href], #fb-login');
          if (!link) return;
          const href = link.getAttribute('href') || '';
          const click = link.id === 'fb-login' || href === '/app' ? 'sign_in' : href.startsWith('mailto:') ? 'email' : /wa\.me|whatsapp\.com/.test(href) ? 'whatsapp' : null;
          if (click) send({ click });
     });
})();
