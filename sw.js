const CACHE_NAME = 'global-computer-erp-v40';
const CLOUD_ONLY_MODE = true;

const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './styles.css',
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
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(STATIC_ASSETS.map((url) => cache.add(url)))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (!CLOUD_ONLY_MODE || event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((networkRes) => {
        const clone = networkRes.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        return networkRes;
      })
      .catch(() => caches.match(event.request))
  );
});
