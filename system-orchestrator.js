(function (global) {
  'use strict';

  function getActiveOrgId() {
    if (global.GC_BRIDGE && typeof global.GC_BRIDGE.getActiveContext === 'function') {
      return global.GC_BRIDGE.getActiveContext().organization_id || 'default-org';
    }
    if (global.GC_ERP && typeof global.GC_ERP.getTenantContext === 'function') {
      return global.GC_ERP.getTenantContext().organization_id || 'default-org';
    }
    return 'default-org';
  }

  function bootstrapSystem() {
    const orgId = getActiveOrgId();
    if (global.GC_ONBOARDING && typeof global.GC_ONBOARDING.applyProfileToUi === 'function') {
      try { global.GC_ONBOARDING.applyProfileToUi(); } catch (_) {}
    }
    if (typeof global.gcUiCheckLayers === 'function') {
      try { global.gcUiCheckLayers(); } catch (_) {}
    }
    if (global.GC_AUDIT_TRAIL && typeof global.GC_AUDIT_TRAIL.recordEvent === 'function') {
      try {
        global.GC_AUDIT_TRAIL.recordEvent('system_bootstrapped', `تهيئة المنظومة للمنشأة (${orgId})`, {
          organization_id: orgId
        });
      } catch (_) {}
    }
    return { ok: true, organization_id: orgId, bootedAt: new Date().toISOString() };
  }

  function runSystemDiagnostics(orgId = getActiveOrgId()) {
    const layers = global.GC_ERP && typeof global.GC_ERP.layersHealth === 'function'
      ? global.GC_ERP.layersHealth()
      : {};

    const coaAudit = global.GC_COA_AUDIT && typeof global.GC_COA_AUDIT.runFullCoaAudit === 'function'
      ? global.GC_COA_AUDIT.runFullCoaAudit(orgId)
      : { ok: true, warnings: [] };

    const auditSummary = global.GC_AUDIT_TRAIL && typeof global.GC_AUDIT_TRAIL.getAuditSummary === 'function'
      ? global.GC_AUDIT_TRAIL.getAuditSummary(orgId)
      : { ok: true, totalEvents: 0 };

    const readiness = global.GC_ERP && global.GC_ERP.cloud && typeof global.GC_ERP.cloud.getReadiness === 'function'
      ? global.GC_ERP.cloud.getReadiness(orgId)
      : { organization_id: orgId };

    let testsResult = { ok: false, skipped: true };
    if (global.GC_TESTS && typeof global.GC_TESTS.runAllTests === 'function') {
      try {
        testsResult = global.GC_TESTS.runAllTests();
      } catch (err) {
        testsResult = { ok: false, error: err && err.message ? err.message : 'خطأ أثناء الاختبار' };
      }
    }

    const allOk = Boolean(coaAudit.ok) && Boolean(testsResult.ok || testsResult.skipped);

    return {
      ok: allOk,
      checkedAt: new Date().toISOString(),
      organization_id: orgId,
      layers,
      readiness,
      coaAudit,
      auditSummary,
      tests: testsResult
    };
  }

  function exportDiagnosticsReport(orgId = getActiveOrgId()) {
    const diag = runSystemDiagnostics(orgId);
    const csvRows = [
      ['المنشأة', diag.organization_id],
      ['تاريخ الفحص', diag.checkedAt],
      ['سلامة الحسابات والمخزون', diag.coaAudit && diag.coaAudit.ok ? 'سليم' : 'يحتاج مراجعة'],
      ['عدد أحداث التدقيق', String((diag.auditSummary && diag.auditSummary.totalEvents) || 0)],
      ['نتيجة الاختبارات', diag.tests && diag.tests.ok ? `${diag.tests.passed}/${diag.tests.total}` : 'غير متاحة']
    ];
    const csv = global.GC_REPORTS && typeof global.GC_REPORTS.toCsv === 'function'
      ? global.GC_REPORTS.toCsv(['البند', 'القيمة'], csvRows)
      : csvRows.map((r) => r.join(',')).join('\n');

    return {
      ok: true,
      report: diag,
      csv
    };
  }

  global.GC_ORCHESTRATOR = {
    bootstrapSystem,
    runSystemDiagnostics,
    exportDiagnosticsReport
  };
})(window);
