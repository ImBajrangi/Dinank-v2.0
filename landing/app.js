(() => {
  'use strict';

  const STORAGE_THEME = 'dinank_theme_mode';
  const STORAGE_HUE = 'dinank_m3_hue';
  const CACHE_KEY = 'dinank_release_cache_v1';
  const CACHE_TTL = 15 * 60 * 1000;

  const FALLBACK = {
    version: 'v2.2.1',
    sizeLabel: '37.0 MB',
    apkUrl: 'https://github.com/ImBajrangi/Dinank-v2.0/releases/download/v2.2.1/Dinank-v2.2.1.apk',
    releaseUrl: 'https://github.com/ImBajrangi/Dinank-v2.0/releases/tag/v2.2.1',
  };

  let currentRelease = { ...FALLBACK };
  let toastTimer = null;

  const root = document.documentElement;
  const themeBtn = document.getElementById('theme-toggle');
  const hueButtons = Array.from(document.querySelectorAll('[data-hue]'));
  const toastEl = document.getElementById('toast-banner');

  const showToast = (msg) => {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('is-visible'), 3000);
  };

  /* -------------------- Light / Dark Theme -------------------- */
  const syncThemeUi = () => {
    if (!themeBtn) return;
    const isDark = root.classList.contains('dark');
    themeBtn.setAttribute('aria-pressed', String(isDark));
    const sun = themeBtn.querySelector('.icon-sun');
    const moon = themeBtn.querySelector('.icon-moon');
    if (sun && moon) {
      sun.style.display = isDark ? 'block' : 'none';
      moon.style.display = isDark ? 'none' : 'block';
    }
  };

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const dark = !root.classList.contains('dark');
      root.classList.toggle('dark', dark);
      try {
        localStorage.setItem(STORAGE_THEME, dark ? 'dark' : 'light');
      } catch {}
      syncThemeUi();
    });
    syncThemeUi();
  }

  /* -------------------- Material 3 Dynamic Hue -------------------- */
  const setHue = (hue, persist = true) => {
    const clean = String(hue || '213').replace(/[^\d]/g, '') || '213';
    root.style.setProperty('--h', clean);
    hueButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.hue === clean)));
    if (persist) {
      try {
        localStorage.setItem(STORAGE_HUE, clean);
      } catch {}
    }
  };

  try {
    const saved = localStorage.getItem(STORAGE_HUE);
    if (saved) setHue(saved, false);
  } catch {}

  hueButtons.forEach((btn) => btn.addEventListener('click', () => setHue(btn.dataset.hue, true)));

  /* -------------------- Interactive Hero Calendar -------------------- */
  const calCells = Array.from(document.querySelectorAll('.cal-cell[data-day]'));
  const calNumEl = document.getElementById('hero-cal-num');
  const calEventEl = document.getElementById('hero-cal-event');

  calCells.forEach((cell) => {
    cell.addEventListener('click', () => {
      calCells.forEach((c) => c.classList.remove('is-active'));
      cell.classList.add('is-active');
      if (calNumEl) calNumEl.textContent = cell.dataset.day.padStart(2, '0');
      if (calEventEl) calEventEl.textContent = cell.dataset.note || 'Date pinned';
    });
  });

  /* -------------------- Interactive 2x2 One-Tap Instrument -------------------- */
  const tapTiles = Array.from(document.querySelectorAll('.tap-tile'));
  const tapHintEl = document.getElementById('tap-inst-hint');
  tapTiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      tapTiles.forEach((t) => t.setAttribute('aria-pressed', 'false'));
      tile.setAttribute('aria-pressed', 'true');
      if (tapHintEl) tapHintEl.textContent = tile.dataset.actionLabel || 'Ready';
    });
  });

  /* -------------------- Interactive Card Deck Instrument -------------------- */
  const deckBtn = document.getElementById('greeting-deck');
  if (deckBtn) {
    const cards = Array.from(deckBtn.querySelectorAll('.greeting-card'));
    const order = ['front', 'mid', 'back'];
    let step = 0;
    deckBtn.addEventListener('click', () => {
      step = (step + 1) % cards.length;
      cards.forEach((card, idx) => {
        card.setAttribute('data-pos', order[(idx + step) % cards.length]);
      });
    });
  }

  /* -------------------- Live Manifest + Direct APK Download -------------------- */
  const updateDom = (rel) => {
    document.querySelectorAll('[data-release-version]').forEach((el) => {
      el.textContent = rel.version;
    });
    document.querySelectorAll('[data-release-size]').forEach((el) => {
      el.textContent = rel.sizeLabel;
    });
    document.querySelectorAll('[data-download-apk]').forEach((el) => {
      el.setAttribute('href', rel.apkUrl);
    });
    document.querySelectorAll('[data-release-notes]').forEach((el) => {
      el.setAttribute('href', rel.releaseUrl);
    });
  };

  const resolveLatest = async () => {
    try {
      const raw = sessionStorage.getItem(CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Date.now() - parsed.ts < CACHE_TTL && parsed.data?.apkUrl) return parsed.data;
      }
    } catch {}

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 3500);
    try {
      const res = await fetch('https://raw.githubusercontent.com/ImBajrangi/Dinank-v2.0/main/version.json', {
        signal: ctrl.signal,
        cache: 'no-store',
      });
      if (!res.ok) return currentRelease;
      const m = await res.json();
      if (m && typeof m.apkUrl === 'string' && m.apkUrl.endsWith('.apk')) {
        const mb = Number(m.apkSize) > 0 ? `${(Number(m.apkSize) / 1048576).toFixed(1)} MB` : FALLBACK.sizeLabel;
        const resolved = {
          version: `v${String(m.version || '2.2.1').replace(/^v/, '')}`,
          sizeLabel: mb,
          apkUrl: m.apkUrl,
          releaseUrl: typeof m.htmlUrl === 'string' ? m.htmlUrl : FALLBACK.releaseUrl,
        };
        try {
          sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data: resolved }));
        } catch {}
        return resolved;
      }
    } catch {
      return currentRelease;
    } finally {
      window.clearTimeout(timer);
    }
    return currentRelease;
  };

  resolveLatest().then((rel) => {
    currentRelease = rel;
    updateDom(rel);
  });

  const dlTriggers = Array.from(document.querySelectorAll('[data-download-apk]'));
  let dlBusy = false;

  dlTriggers.forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (dlBusy) return;
      dlBusy = true;

      const lbl = btn.querySelector('[data-cta-text]');
      const prev = lbl ? lbl.textContent : '';
      btn.setAttribute('aria-busy', 'true');
      dlTriggers.forEach((x) => x.setAttribute('aria-disabled', 'true'));
      if (lbl) lbl.textContent = 'Downloading...';

      try {
        const rel = await resolveLatest();
        currentRelease = rel;
        updateDom(rel);
        const fileName = `Dinank-${rel.version}.apk`;
        showToast(`Starting ${fileName} (${rel.sizeLabel})`);

        const a = document.createElement('a');
        a.href = rel.apkUrl;
        a.setAttribute('download', fileName);
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();

        await new Promise((r) => window.setTimeout(r, 420));
      } finally {
        btn.removeAttribute('aria-busy');
        dlTriggers.forEach((x) => x.removeAttribute('aria-disabled'));
        if (lbl && prev) lbl.textContent = prev;
        dlBusy = false;
      }
    });
  });
})();
