const CACHE_NAME = 'gc-erp-v47';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './supabase.min.js',
  './supabase.js',
  './supabase-config.js',
  './auth-gate.js',
  './erp_complete_core.js',
  './infra-scaling.js',
  './erp-bridge.js',
  './system-reliability.js',
  './system-orchestrator.js',
  './onboarding.js',
  './layer1-multi-tenant.js',
  './layer2-security-rbac.js',
  './layer3-gl-coa.js',
  './layer4-trade-inventory.js',
  './layer5-hr-projects.js',
  './layer6-bi-reports.js',
  './layer7-workflows-automation.js',
  './layer8-external-portals.js',
  './layer9-api-integration.js',
  './layer10-sync-backup.js',
  './chart-of-accounts.js',
  './general-ledger.js',
  './gl-engine.js',
  './coa-audit.js',
  './ledger-integrity.js',
  './inventory-purchases.js',
  './inventory-wac.js',
  './parties-pos.js',
  './parties-vouchers.js',
  './returns-notes.js',
  './workflow-inv.js',
  './enterprise-workflows.js',
  './audit-trail.js',
  './causal-chain.js',
  './security-rbac.js',
  './security-sync.js',
  './integrity-and-sync.js',
  './document-period-engine.js',
  './localization-tax-engine.js',
  './hr-payroll-engine.js',
  './advanced-inventory-trade.js',
  './fixed-assets-banking-engine.js',
  './manufacturing-bom-engine.js',
  './saas-ai-api-engine.js',
  './ai-vision-scanner.js',
  './deep-memory.js',
  './memory-audit-log.js',
  './memory-autolink.js',
  './memory-backup-restore.js',
  './memory-boot-check.js',
  './memory-recall-digest.js',
  './memory-system-bridge.js',
  './memory-ui-panel.js',
  './reports-engine.js',
  './reports_print.js',
  './advisor-reports.js',
  './app.js',
  './enterprise-suite-ui.js',
  './full-integration-runner.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        CORE_ASSETS.map((asset) =>
          cache.add(new Request(asset, { cache: 'reload' })).catch(() => null)
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isSameOriginAppAsset(request) {
  if (request.method !== 'GET') return false;
  try {
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return false;
    if (request.mode === 'navigate') return true;
    return /\.(html|css|js|json|svg|png|jpg|jpeg|webp|woff2?)$/i.test(url.pathname);
  } catch (_) {
    return false;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isSameOriginAppAsset(request)) return;

  const isHtmlOrMainEntry =
    request.mode === 'navigate' ||
    request.url.endsWith('/index.html') ||
    request.url.endsWith('/auth-gate.js') ||
    request.url.endsWith('/sw.js');

  if (isHtmlOrMainEntry) {
    event.respondWith(
      fetch(new Request(request, { cache: 'no-store' }))
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return networkResponse;
        })
        .catch(() =>
          caches.match(request, { ignoreSearch: true }).then(
            (cached) => cached || caches.match('./index.html', { ignoreSearch: true })
          )
        )
    );
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cachedResponse) => {
      const fetchAndCache = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cachedResponse) {
        event.waitUntil(fetchAndCache);
        return cachedResponse;
      }

      return fetchAndCache.then((res) => {
        if (res) return res;
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});
