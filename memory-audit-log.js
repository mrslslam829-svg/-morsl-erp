(function (global) {
  'use strict';

  const MAX_AUDIT_LOGS = 200;

  function getState() {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        return global.GC_INFRA_SCALING.getUnifiedState() || {};
      } catch (_) {}
    }
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        return global.GC_ERP_CORE.getState() || {};
      } catch (_) {}
    }
    return {};
  }

  function saveState(st) {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.syncUnifiedState === 'function') {
      global.GC_INFRA_SCALING.syncUnifiedState(st);
    }
  }

  function getOrgId(orgId = null) {
    if (orgId) return String(orgId).trim();
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext().organization_id;
    }
    return getState().meta?.organizationId || 'default-org';
  }

  function ensureAuditStore(st) {
    if (!st.deepMemory || typeof st.deepMemory !== 'object') {
      st.deepMemory = { decisions: [], observations: [] };
    }
    if (!Array.isArray(st.deepMemory.auditTrail)) {
      st.deepMemory.auditTrail = [];
    }
    return st.deepMemory.auditTrail;
  }

  function recordMemoryAudit(entry = {}, orgId = null) {
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const trail = ensureAuditStore(st);

    const record = {
      id: `MEM-AUD-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`,
      organization_id: activeOrg,
      action: String(entry.action || 'memory_event').trim(),
      status: entry.status === false || entry.status === 'failed' ? 'failed' : 'ok',
      summary: String(entry.summary || '').trim(),
      meta: entry.meta && typeof entry.meta === 'object' ? entry.meta : null,
      createdAt: new Date().toISOString()
    };

    trail.unshift(record);
    if (trail.length > MAX_AUDIT_LOGS) {
      trail.length = MAX_AUDIT_LOGS;
    }

    saveState(st);
    return { ok: true, record };
  }

  function getMemoryAuditTrail(orgId = null, limit = 25, allOrgs = false) {
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const trail = ensureAuditStore(st);
    const safeLimit = Math.max(1, Math.min(Number(limit || 25), 100));

    const filtered = trail.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      if (allOrgs) return true;
      return String(item.organization_id || 'default-org') === activeOrg;
    });

    return {
      ok: true,
      organization_id: activeOrg,
      total: filtered.length,
      entries: filtered.slice(0, safeLimit)
    };
  }

  function wrapIntegrationRunner() {
    const runner = global.GC_FULL_INTEGRATION_RUNNER;
    if (!runner || typeof runner.runCompleteSystemCheck !== 'function' || runner.__auditWrapped) {
      return;
    }

    const originalRun = runner.runCompleteSystemCheck.bind(runner);
    runner.runCompleteSystemCheck = function (orgId = null) {
      const result = originalRun(orgId);
      try {
        recordMemoryAudit(
          {
            action: 'full_integration_check',
            status: Boolean(result && result.ok) ? 'ok' : 'failed',
            summary: result && result.ok
              ? 'نجح الفحص الشامل للذاكرة والتكامل'
              : 'رصدت ملاحظات أثناء الفحص الشامل للذاكرة والتكامل',
            meta: {
              passed: result?.memorySuite?.passed ?? null,
              total: result?.memorySuite?.total ?? null,
              backupOk: result?.backupTest?.ok ?? null
            }
          },
          orgId
        );
      } catch (_) {}
      return result;
    };

    runner.__auditWrapped = true;
  }

  wrapIntegrationRunner();

  global.GC_MEMORY_AUDIT_LOG = {
    recordMemoryAudit,
    getMemoryAuditTrail,
    wrapIntegrationRunner
  };
})(window);
