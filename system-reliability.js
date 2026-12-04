(function (global) {
  'use strict';

  const INCIDENT_LIMIT = 100;
  const incidents = [];

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function logIncident(source, errorOrMessage, meta = {}) {
    const message = typeof errorOrMessage === 'string'
      ? errorOrMessage
      : (errorOrMessage && errorOrMessage.message) || 'خطأ غير محدد';

    const record = {
      id: `INC-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`,
      source: String(source || 'system').trim(),
      message: String(message),
      organization_id: String(meta.organization_id || 'default-org').trim(),
      severity: String(meta.severity || 'warning').trim(),
      timestamp: new Date().toISOString()
    };

    incidents.unshift(record);
    if (incidents.length > INCIDENT_LIMIT) {
      incidents.length = INCIDENT_LIMIT;
    }

    if (global.GC_AUDIT_TRAIL && typeof global.GC_AUDIT_TRAIL.recordEvent === 'function') {
      try {
        global.GC_AUDIT_TRAIL.recordEvent('system_incident', `[${record.source}] ${record.message}`, {
          organization_id: record.organization_id
        });
      } catch (_) {}
    }

    return record;
  }

  function getIncidents(limit = 30) {
    const safeLimit = Math.max(1, Math.min(Number(limit || 30), INCIDENT_LIMIT));
    return incidents.slice(0, safeLimit);
  }

  function measureOperation(label, fn) {
    const start = nowMs();
    try {
      const result = typeof fn === 'function' ? fn() : null;
      const durationMs = Number((nowMs() - start).toFixed(2));
      return {
        ok: true,
        label: String(label || 'operation'),
        durationMs,
        result
      };
    } catch (err) {
      const durationMs = Number((nowMs() - start).toFixed(2));
      const inc = logIncident(label || 'operation', err, { severity: 'error' });
      return {
        ok: false,
        label: String(label || 'operation'),
        durationMs,
        error: inc.message,
        incidentId: inc.id
      };
    }
  }

  function getReliabilityHealthReport(orgId = 'default-org') {
    const targetOrg = String(orgId || 'default-org').trim();

    const modulesCheck = {
      core: Boolean(global.GC_ERP_CORE),
      infraScaling: Boolean(global.GC_INFRA_SCALING),
      ledgerIntegrity: Boolean(global.GC_LEDGER_INTEGRITY),
      securityRbac: Boolean(global.GC_SECURITY_RBAC),
      enterpriseWorkflows: Boolean(global.GC_ENTERPRISE_WORKFLOWS),
      reports: Boolean(global.GC_REPORTS),
      auditTrail: Boolean(global.GC_AUDIT_TRAIL),
      coaAudit: Boolean(global.GC_COA_AUDIT),
      syncLayer10: Boolean(global.GC_SYNC_LAYER10),
      orchestrator: Boolean(global.GC_ORCHESTRATOR),
      tests: Boolean(global.GC_TESTS)
    };

    const totalModules = Object.keys(modulesCheck).length;
    const activeModules = Object.values(modulesCheck).filter(Boolean).length;

    const integrityRun = measureOperation('financial_integrity', () => {
      if (global.GC_LEDGER_INTEGRITY && typeof global.GC_LEDGER_INTEGRITY.runFinancialIntegrityCheck === 'function') {
        return global.GC_LEDGER_INTEGRITY.runFinancialIntegrityCheck(targetOrg);
      }
      return { ok: true };
    });

    const syncSummary = global.GC_SYNC_LAYER10 && typeof global.GC_SYNC_LAYER10.getSyncStatusSummary === 'function'
      ? global.GC_SYNC_LAYER10.getSyncStatusSummary(targetOrg)
      : { pending: 0, conflict: 0, synced: 0 };

    const activeIncidents = incidents.filter(
      (i) => String(i.organization_id || 'default-org') === targetOrg
    );

    return {
      ok: activeModules === totalModules && Boolean(integrityRun.result?.ok),
      checkedAt: new Date().toISOString(),
      organization_id: targetOrg,
      modules: {
        active: activeModules,
        total: totalModules,
        details: modulesCheck
      },
      integrity: {
        ok: Boolean(integrityRun.result?.ok),
        durationMs: integrityRun.durationMs
      },
      sync: {
        pending: syncSummary.pending ?? 0,
        conflict: syncSummary.conflict ?? 0,
        synced: syncSummary.synced ?? 0
      },
      incidentsCount: activeIncidents.length
    };
  }

  global.GC_SYSTEM_RELIABILITY = {
    logIncident,
    getIncidents,
    measureOperation,
    getReliabilityHealthReport
  };
})(window);
