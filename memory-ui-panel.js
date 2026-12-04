(function (global) {
  'use strict';

  function getOrgId() {
    const cfg =
      global.SUPABASE_CONFIG ||
      global.GC_SUPABASE_CONFIG ||
      global.MORS_SUPABASE_CONFIG ||
      {};
    if (cfg.organizationId && String(cfg.organizationId).trim()) {
      return String(cfg.organizationId).trim();
    }
    if (cfg.defaultOrgId && String(cfg.defaultOrgId).trim()) {
      return String(cfg.defaultOrgId).trim();
    }
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      const ctxOrg = global.GC_INFRA_SCALING.normalizeTenantContext().organization_id;
      if (ctxOrg && String(ctxOrg).trim() && String(ctxOrg).trim() !== 'default-org') {
        return String(ctxOrg).trim();
      }
    }
    return 'default-org';
  }

  function ensurePanelHost() {
    if (typeof document === 'undefined' || !document.body) return null;
    let host = document.getElementById('gc-deep-memory-panel');
    if (!host) {
      host = document.createElement('section');
      host.id = 'gc-deep-memory-panel';
      host.style.cssText = [
        'margin:16px 0',
        'padding:14px',
        'border-radius:12px',
        'border:1px solid rgba(255,255,255,0.12)',
        'background:rgba(15,23,42,0.75)',
        'color:#f8fafc',
        'font-family:inherit'
      ].join(';');
      document.body.appendChild(host);
    }
    return host;
  }

  function renderMemoryPanel(orgId = null) {
    const host = ensurePanelHost();
    if (!host) return { ok: false, message: 'تعذر الوصول إلى واجهة الصفحة.' };

    const activeOrg = String(orgId || getOrgId()).trim();
    const digest = global.GC_MEMORY_RECALL_DIGEST && typeof global.GC_MEMORY_RECALL_DIGEST.buildOrgMemoryDigest === 'function'
      ? global.GC_MEMORY_RECALL_DIGEST.buildOrgMemoryDigest(activeOrg)
      : { totals: { decisions: 0, observations: 0, activePatterns: 0 }, latestDecisions: [], latestObservations: [] };

    const readiness = global.GC_MEMORY_RECALL_DIGEST && typeof global.GC_MEMORY_RECALL_DIGEST.getMemoryReadiness === 'function'
      ? global.GC_MEMORY_RECALL_DIGEST.getMemoryReadiness()
      : { ready: 0, total: 5 };

    const decisionsHtml = (digest.latestDecisions || [])
      .map((d) => `<li><strong>${d.decision || d.topic}</strong> — ${d.rationale || ''} <small>(${d.entityId || 'عام'})</small></li>`)
      .join('') || '<li>لا توجد قرارات مسجلة في الذاكرة بعد.</li>';

    const obsHtml = (digest.latestObservations || [])
      .map((o) => `<li>[${o.severity || 'info'}] ${o.summary || o.category}</li>`)
      .join('') || '<li>لا توجد ملاحظات تشغيلية مسجلة بعد.</li>';

    host.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
        <div>
          <div style="font-weight:700;font-size:15px;">ذاكرة النظام العميقة — المنشأة: ${activeOrg}</div>
          <div style="font-size:12px;opacity:0.8;">جاهزية طبقات الذاكرة: ${readiness.ready} / ${readiness.total}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" id="gc-btn-run-mem-test" style="padding:6px 10px;border-radius:8px;border:none;background:#2563eb;color:#fff;cursor:pointer;">تشغيل فحص الذاكرة</button>
          <button type="button" id="gc-btn-refresh-mem" style="padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:transparent;color:#fff;cursor:pointer;">تحديث العرض</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px;text-align:center;">
        <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.05);">
          <div style="font-size:12px;opacity:0.75;">القرارات</div>
          <div style="font-size:16px;font-weight:700;">${digest.totals?.decisions ?? 0}</div>
        </div>
        <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.05);">
          <div style="font-size:12px;opacity:0.75;">الملاحظات</div>
          <div style="font-size:16px;font-weight:700;">${digest.totals?.observations ?? 0}</div>
        </div>
        <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.05);">
          <div style="font-size:12px;opacity:0.75;">الأنماط النشطة</div>
          <div style="font-size:16px;font-weight:700;">${digest.totals?.activePatterns ?? 0}</div>
        </div>
      </div>

      <div style="display:flex;gap:6px;margin-bottom:10px;">
        <input id="gc-causal-query-input" type="text" placeholder="ابحث بمرجع أو صنف أو عملية لتتبع السلسلة السببية..." style="flex:1;padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(0,0,0,0.25);color:#fff;" />
        <button type="button" id="gc-btn-trace-causal" style="padding:6px 10px;border-radius:8px;border:none;background:#059669;color:#fff;cursor:pointer;">تتبع</button>
      </div>

      <div id="gc-causal-trace-output" style="font-size:12px;margin-bottom:10px;padding:8px;border-radius:8px;background:rgba(0,0,0,0.2);display:none;"></div>

      <div style="display:grid;grid-template-columns:1fr;gap:8px;font-size:12px;">
        <div>
          <div style="font-weight:700;margin-bottom:4px;">أحدث القرارات والسلاسل</div>
          <ul style="margin:0;padding-right:18px;line-height:1.6;">${decisionsHtml}</ul>
        </div>
        <div>
          <div style="font-weight:700;margin-bottom:4px;">أحدث الملاحظات التشغيلية</div>
          <ul style="margin:0;padding-right:18px;line-height:1.6;">${obsHtml}</ul>
        </div>
      </div>
    `;

    const refreshBtn = document.getElementById('gc-btn-refresh-mem');
    if (refreshBtn) refreshBtn.onclick = () => renderMemoryPanel(activeOrg);

    const testBtn = document.getElementById('gc-btn-run-mem-test');
    if (testBtn) testBtn.onclick = () => triggerMemoryCheckFromUi(activeOrg);

    const traceBtn = document.getElementById('gc-btn-trace-causal');
    const traceInput = document.getElementById('gc-causal-query-input');
    if (traceBtn && traceInput) {
      traceBtn.onclick = () => renderCausalTraceView(traceInput.value, activeOrg);
    }

    return { ok: true, organization_id: activeOrg };
  }

  function renderCausalTraceView(query = '', orgId = null) {
    const out = document.getElementById('gc-causal-trace-output');
    if (!out) return null;
    out.style.display = 'block';

    const activeOrg = String(orgId || getOrgId()).trim();
    const chain = global.GC_CAUSAL_CHAIN && typeof global.GC_CAUSAL_CHAIN.traceCausalChain === 'function'
      ? global.GC_CAUSAL_CHAIN.traceCausalChain(query, activeOrg)
      : { totalLinks: 0, timeline: [] };

    if (!chain.timeline || !chain.timeline.length) {
      out.innerHTML = `<div>لا توجد حلقات مرتبطة بالبحث "${query || 'الكل'}" في المنشأة ${activeOrg}.</div>`;
      return chain;
    }

    const rows = chain.timeline
      .slice(0, 15)
      .map((t) => `<li><strong>[${t.layer}]</strong> ${t.summary} <small>(${t.ref || '-'})</small></li>`)
      .join('');

    out.innerHTML = `<div style="font-weight:700;margin-bottom:4px;">نتائج السلسلة السببية (${chain.totalLinks}):</div><ul style="margin:0;padding-right:18px;line-height:1.6;">${rows}</ul>`;
    return chain;
  }

  function triggerMemoryCheckFromUi(orgId = null) {
    const activeOrg = String(orgId || getOrgId()).trim();
    const res = global.GC_MEMORY_BOOT_CHECK && typeof global.GC_MEMORY_BOOT_CHECK.runFullMemoryCheck === 'function'
      ? global.GC_MEMORY_BOOT_CHECK.runFullMemoryCheck(activeOrg, true)
      : { ok: false };

    renderMemoryPanel(activeOrg);
    const out = document.getElementById('gc-causal-trace-output');
    if (out && res.suiteResult) {
      out.style.display = 'block';
      const failedList = (res.suiteResult.results || [])
        .filter((r) => !r.ok)
        .map((r) => `<li><strong>${r.name}</strong>: ${r.error || 'فشل'}</li>`)
        .join('');

      out.innerHTML = `
        <div><strong>نتيجة اختبارات الذاكرة:</strong> ${res.suiteResult.passed} / ${res.suiteResult.total} ناجحة (${res.ok ? 'جاهز' : 'يحتاج مراجعة'})</div>
        ${failedList ? `<ul style="margin:6px 0 0;padding-right:18px;color:#fca5a5;">${failedList}</ul>` : ''}
      `;
    }
    return res;
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => renderMemoryPanel());
    } else {
      renderMemoryPanel();
    }
  }

  global.GC_MEMORY_UI_PANEL = {
    renderMemoryPanel,
    renderCausalTraceView,
    triggerMemoryCheckFromUi
  };
})(window);
