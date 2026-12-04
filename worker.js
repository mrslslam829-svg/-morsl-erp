const SUPABASE_URL = 'https://YOUR_PROJECT_REF.supabase.co';
const SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY';
const SUPABASE_TABLE = 'erp_sync_logs';

const ENTERPRISE_SUITE_UI_JS = String.raw`
(function (global) {
  'use strict';

  const ORG_ID = 'default-org';

  const ENGINES_META = [
    { key: 'docPeriod', globalName: 'GC_DOC_PERIOD_ENGINE', label: 'الدورة المستندية والفترات' },
    { key: 'localization', globalName: 'GC_LOCALIZATION_TAX_ENGINE', label: 'التوطين والضرائب' },
    { key: 'hrPayroll', globalName: 'GC_HR_PAYROLL_ENGINE', label: 'الموارد البشرية والرواتب' },
    { key: 'advInventory', globalName: 'GC_ADVANCED_INVENTORY_TRADE', label: 'المخزون المتقدم والمشتريات' },
    { key: 'fixedAssetsBanking', globalName: 'GC_FIXED_ASSETS_BANKING_ENGINE', label: 'الأصول والبنوك والشيكات' },
    { key: 'manufacturingBom', globalName: 'GC_MANUFACTURING_BOM_ENGINE', label: 'التصنيع وBOM' },
    { key: 'saasAiApi', globalName: 'GC_SAAS_AI_API_ENGINE', label: 'SaaS وAPI والذكاء' }
  ];

  function currentPeriod() {
    return new Date().toISOString().slice(0, 7);
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function writeOutput(title, payload, isError = false) {
    const outEl = document.getElementById('gc-es-output');
    if (!outEl) return;
    const text =
      typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    outEl.style.borderColor = isError ? '#dc2626' : '#16a34a';
    outEl.textContent = '[' + new Date().toLocaleTimeString('ar-EG') + '] ' + title + '\n' + text;
  }

  function ensureSupabaseSyncBridge() {
    global.GC_ERP = global.GC_ERP || {};
    global.GC_ERP.sync = global.GC_ERP.sync || {};

    if (typeof global.GC_ERP.sync.syncSummary === 'function') {
      return;
    }

    global.GC_ERP.sync.syncSummary = async function (summary) {
      const cfg = global.__GC_SUPABASE_CONFIG__ || {};
      const baseUrl = String(cfg.url || '').replace(/\/+$/, '');
      const apiKey = String(cfg.anonKey || '');
      const table = String(cfg.table || 'erp_sync_logs');

      if (!baseUrl || baseUrl.includes('YOUR_PROJECT_REF') || !apiKey || apiKey.includes('YOUR_SUPABASE_ANON_KEY')) {
        throw new Error('إعدادات Supabase غير مكتملة (SUPABASE_URL أو SUPABASE_ANON_KEY)');
      }

      const row = {
        organization_id: summary?.organization_id || ORG_ID,
        period: summary?.period || currentPeriod(),
        source_tag: summary?.sourceTag || 'manual_button',
        source_app: 'morsl_erp',
        synced_at: summary?.syncedAt || new Date().toISOString(),
        payroll_total_net: roundMoney(summary?.payrollTotalNet || 0),
        fixed_assets_cost: roundMoney(summary?.fixedAssetsCost || 0),
        fixed_assets_accum_dep: roundMoney(summary?.fixedAssetsAccumDep || 0),
        fixed_assets_net_book_value: roundMoney(summary?.fixedAssetsNetBookValue || 0),
        manufacturing_completed_cost: roundMoney(summary?.manufacturingCompletedCost || 0),
        procurement_docs_count: Number(summary?.procurementDocsCount || 0),
        country_code: summary?.countryCode || 'YE',
        currency_code: summary?.currencyCode || 'YER',
        payload: summary
      };

      const endpoint = baseUrl + '/rest/v1/' + encodeURIComponent(table);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': apiKey,
          'Authorization': 'Bearer ' + apiKey,
          'Prefer': 'return=representation'
        },
        body: JSON.stringify(row)
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const errMsg = data?.message || data?.error || ('HTTP ' + response.status);
        throw new Error(errMsg);
      }

      const savedRow = Array.isArray(data) ? data[0] : data;
      return {
        id: savedRow?.id ?? null,
        period: savedRow?.period ?? row.period,
        source_app: savedRow?.source_app ?? row.source_app
      };
    };
  }

  function postSafeJournal(payload) {
    const gl = global.GC_GENERAL_LEDGER;
    if (!gl || typeof gl.postJournalEntry !== 'function') {
      return { posted: false, reason: 'GC_GENERAL_LEDGER غير متاح' };
    }
    try {
      const res = gl.postJournalEntry(payload);
      return { posted: res?.ok !== false, result: res };
    } catch (e) {
      return { posted: false, reason: e.message || String(e) };
    }
  }

  async function pushSummaryToSupabase(summary) {
    ensureSupabaseSyncBridge();
    const syncFn = global.GC_ERP?.sync?.syncSummary;
    if (typeof syncFn !== 'function') {
      return {
        ok: false,
        error: 'دالة GC_ERP.sync.syncSummary غير متاحة'
      };
    }

    try {
      const saved = await syncFn(summary);
      return {
        ok: true,
        id: saved?.id || null,
        period: saved?.period || summary?.period,
        source_app: saved?.source_app || 'morsl_erp'
      };
    } catch (err) {
      return {
        ok: false,
        error: err?.message || String(err)
      };
    }
  }

  function syncEnterpriseToLedgerAndReports(orgId = ORG_ID, sourceTag = 'manual_sync') {
    const period = currentPeriod();
    const hrSnap = global.GC_HR_PAYROLL_ENGINE?.getSnapshot
      ? global.GC_HR_PAYROLL_ENGINE.getSnapshot(orgId)
      : {};
    const faSnap = global.GC_FIXED_ASSETS_BANKING_ENGINE?.getSnapshot
      ? global.GC_FIXED_ASSETS_BANKING_ENGINE.getSnapshot(orgId)
      : {};
    const invSnap = global.GC_ADVANCED_INVENTORY_TRADE?.getSnapshot
      ? global.GC_ADVANCED_INVENTORY_TRADE.getSnapshot(orgId)
      : {};
    const locSnap = global.GC_LOCALIZATION_TAX_ENGINE?.getSnapshot
      ? global.GC_LOCALIZATION_TAX_ENGINE.getSnapshot(orgId)
      : {};

    const mfgState = global.GC_MANUFACTURING_BOM_ENGINE?.loadState
      ? global.GC_MANUFACTURING_BOM_ENGINE.loadState(orgId)
      : { workOrders: {} };
    const completedMfgCost = roundMoney(
      Object.values(mfgState.workOrders || {})
        .filter((w) => w.status === 'completed')
        .reduce((s, w) => s + Number(w.actualTotalCost || 0), 0)
    );

    const summary = {
      organization_id: orgId,
      period,
      sourceTag,
      syncedAt: new Date().toISOString(),
      payrollTotalNet: roundMoney(hrSnap.totalNetPayroll || 0),
      fixedAssetsCost: roundMoney(faSnap.totalAssetsCost || 0),
      fixedAssetsAccumDep: roundMoney(faSnap.totalAccumDep || 0),
      fixedAssetsNetBookValue: roundMoney(faSnap.netBookValue || 0),
      manufacturingCompletedCost: completedMfgCost,
      procurementDocsCount: invSnap.procurementDocsCount || 0,
      countryCode: locSnap.countryCode || 'YE',
      currencyCode: locSnap.currencyCode || 'YER'
    };

    let journalSync = { posted: false, note: 'تم تجميع الأرصدة وتمريرها للتقارير والمستشار' };
    if (completedMfgCost > 0) {
      journalSync = postSafeJournal({
        organization_id: orgId,
        branch_id: 'main-branch',
        reference: 'SYNC-MFG-' + period,
        eventType: 'enterprise_mfg_sync',
        idempotencyKey: 'idem-sync-mfg-' + orgId + '-' + period + '-' + completedMfgCost,
        memo: 'انعكاس تكلفة التصنيع التام للفترة ' + period,
        lines: [
          { accountCode: '1031', debit: completedMfgCost, credit: 0, memo: 'مخزون منتجات تامة' },
          { accountCode: '1032', debit: 0, credit: completedMfgCost, memo: 'مواد خام/تشغيل' }
        ]
      });
    }

    const reportHooks = {
      reportsEngine: Boolean(global.GC_REPORTS_ENGINE),
      advisorReports: Boolean(global.GC_ADVISOR_REPORTS),
      reportsPrint: Boolean(global.GC_REPORTS_PRINT),
      appRefresh: typeof global.renderAll === 'function' || typeof global.refreshReports === 'function'
    };

    const bridgeBox = document.getElementById('gc-es-bridge-summary');
    if (bridgeBox) {
      bridgeBox.textContent =
        'آخر مزامنة (' + period + '): أصول صافية=' + summary.fixedAssetsNetBookValue +
        ' | رواتب صافية=' + summary.payrollTotalNet +
        ' | تصنيع مكتمل=' + summary.manufacturingCompletedCost +
        ' | عملة=' + summary.currencyCode;
    }

    return { ok: true, summary, journalSync, reportHooks };
  }

  function renderEnginesStatus() {
    const grid = document.getElementById('gc-es-status-grid');
    const badge = document.getElementById('gc-es-ready-count');
    if (!grid || !badge) return;

    let readyCount = 0;
    grid.innerHTML = ENGINES_META.map((m) => {
      const alive = Boolean(global[m.globalName]);
      if (alive) readyCount += 1;
      return '<div style="background:' + (alive ? '#f0fdf4' : '#fef2f2') +
        ';border:1px solid ' + (alive ? '#86efac' : '#fecaca') +
        ';border-radius:10px;padding:10px;font-size:13px;">' +
        '<div style="font-weight:700;color:' + (alive ? '#166534' : '#991b1b') + ';">' +
        (alive ? '● جاهز' : '○ غير محمّل') + ' — ' + m.label + '</div>' +
        '<div style="color:#64748b;font-size:11px;margin-top:4px;direction:ltr;text-align:left;">window.' +
        m.globalName + '</div></div>';
    }).join('');

    badge.textContent = readyCount + ' / ' + ENGINES_META.length + ' جاهز';
    badge.style.background = readyCount === ENGINES_META.length ? '#15803d' : '#b45309';
  }

  function wireQuickActions() {
    document.getElementById('gc-es-btn-sync-ledger')?.addEventListener('click', async () => {
      const res = syncEnterpriseToLedgerAndReports(ORG_ID, 'manual_button');
      writeOutput('جاري إرسال ملخص المزامنة إلى Supabase...', { ...res, supabaseSync: 'pending' }, false);

      const supabaseSync = await pushSummaryToSupabase(res.summary);
      const finalPayload = { ...res, supabaseSync };
      writeOutput(
        'مزامنة المحركات مع دفتر الأستاذ والتقارير والمستشار المالي وSupabase',
        finalPayload,
        !res.ok || !supabaseSync.ok
      );
    });
  }

  function mountEnterpriseSuitePanel() {
    ensureSupabaseSyncBridge();
    if (document.getElementById('gc-enterprise-suite-root')) return;

    const root = document.createElement('section');
    root.id = 'gc-enterprise-suite-root';
    root.dir = 'rtl';
    root.style.cssText =
      'max-width:1100px;margin:16px auto;padding:16px;background:#ffffff;border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 4px 16px rgba(15,23,42,0.06);font-family:inherit;color:#0f172a;';

    root.innerHTML =
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #e2e8f0;padding-bottom:12px;">' +
      '<div><h2 style="margin:0;font-size:18px;font-weight:800;">المنظومة الموسّعة — Enterprise Suite</h2></div>' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">' +
      '<span id="gc-es-ready-count" style="background:#15803d;color:#fff;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:700;">0 / 7 جاهز</span>' +
      '<button id="gc-es-btn-sync-ledger" type="button" style="background:#0f766e;color:#fff;border:none;padding:8px 12px;border-radius:10px;font-size:12px;font-weight:700;cursor:pointer;">مزامنة مع الأستاذ والتقارير</button>' +
      '</div></div>' +
      '<div id="gc-es-bridge-summary" style="margin-top:10px;padding:8px 12px;background:#f1f5f9;border-radius:8px;font-size:12px;color:#1e293b;font-weight:600;">جسر التقارير والمستشار المالي جاهز</div>' +
      '<div id="gc-es-status-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-top:14px;"></div>' +
      '<pre id="gc-es-output" style="margin-top:14px;padding:12px;background:#0f172a;color:#e2e8f0;border:2px solid #334155;border-radius:10px;font-size:12px;line-height:1.5;max-height:280px;overflow:auto;direction:ltr;text-align:left;">جاهز للمزامنة...</pre>';

    if (document.body.firstChild) {
      document.body.insertBefore(root, document.body.firstChild);
    } else {
      document.body.appendChild(root);
    }

    renderEnginesStatus();
    wireQuickActions();
    syncEnterpriseToLedgerAndReports(ORG_ID, 'initial_mount');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountEnterpriseSuitePanel);
  } else {
    mountEnterpriseSuitePanel();
  }

  global.GC_ENTERPRISE_SUITE_UI = {
    mount: mountEnterpriseSuitePanel,
    refreshStatus: renderEnginesStatus,
    syncToLedgerAndReports: syncEnterpriseToLedgerAndReports
  };
})(window);
`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const sbUrl = env?.SUPABASE_URL || SUPABASE_URL;
    const sbKey = env?.SUPABASE_ANON_KEY || SUPABASE_ANON_KEY;
    const sbTable = env?.SUPABASE_TABLE || SUPABASE_TABLE;

    if (url.pathname === '/enterprise-suite-ui.js') {
      return new Response(ENTERPRISE_SUITE_UI_JS, {
        headers: {
          'content-type': 'application/javascript; charset=utf-8',
          'cache-control': 'no-store'
        }
      });
    }

    const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>morsl-erp</title>
</head>
<body>
  <script>
    window.__GC_SUPABASE_CONFIG__ = {
      url: ${JSON.stringify(sbUrl)},
      anonKey: ${JSON.stringify(sbKey)},
      table: ${JSON.stringify(sbTable)}
    };
  </script>
  <script src="/enterprise-suite-ui.js"></script>
</body>
</html>`;

    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }
    });
  }
};
