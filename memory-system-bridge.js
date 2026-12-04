(function (global) {
  'use strict';

  function getOrgId(orgId = null) {
    if (orgId) return String(orgId).trim();
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext().organization_id;
    }
    return 'default-org';
  }

  function exportBackupWithMemory(orgId = null, allOrgs = false) {
    const activeOrg = getOrgId(orgId);
    const st = global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function'
      ? global.GC_INFRA_SCALING.getUnifiedState()
      : {};

    const memExport = global.GC_MEMORY_BACKUP_RESTORE && typeof global.GC_MEMORY_BACKUP_RESTORE.exportOrgMemory === 'function'
      ? global.GC_MEMORY_BACKUP_RESTORE.exportOrgMemory(activeOrg, allOrgs)
      : { ok: false, payload: { decisions: [], observations: [] } };

    return {
      ok: true,
      exportedAt: new Date().toISOString(),
      organization_id: activeOrg,
      scope: allOrgs ? 'all-orgs' : activeOrg,
      state: allOrgs ? st : null,
      memory: memExport.payload || { decisions: [], observations: [] },
      memoryCounts: memExport.counts || { decisions: 0, observations: 0 }
    };
  }

  function importBackupWithMemory(bundle = {}, targetOrgId = null) {
    if (!bundle || typeof bundle !== 'object') {
      return { ok: false, code: 'INVALID_BACKUP', message: 'حزمة النسخة الاحتياطية غير صالحة.' };
    }

    let stateRestored = false;
    if (bundle.state && typeof bundle.state === 'object') {
      if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.syncUnifiedState === 'function') {
        const saved = global.GC_INFRA_SCALING.syncUnifiedState(bundle.state);
        stateRestored = Boolean(saved && saved.ok);
      }
    }

    const memPayload = bundle.memory && typeof bundle.memory === 'object' ? bundle.memory : bundle;
    const memImported = global.GC_MEMORY_BACKUP_RESTORE && typeof global.GC_MEMORY_BACKUP_RESTORE.importOrgMemory === 'function'
      ? global.GC_MEMORY_BACKUP_RESTORE.importOrgMemory(memPayload, targetOrgId)
      : { ok: false, addedDecisions: 0, addedObservations: 0 };

    return {
      ok: Boolean(memImported.ok) || stateRestored,
      restoredAt: new Date().toISOString(),
      stateRestored,
      memoryImported: memImported
    };
  }

  function getSystemMemoryOverview(orgId = null) {
    const activeOrg = getOrgId(orgId);

    const readiness = global.GC_MEMORY_RECALL_DIGEST && typeof global.GC_MEMORY_RECALL_DIGEST.getMemoryReadiness === 'function'
      ? global.GC_MEMORY_RECALL_DIGEST.getMemoryReadiness()
      : { ok: false, ready: 0, total: 5 };

    const digest = global.GC_MEMORY_RECALL_DIGEST && typeof global.GC_MEMORY_RECALL_DIGEST.buildOrgMemoryDigest === 'function'
      ? global.GC_MEMORY_RECALL_DIGEST.buildOrgMemoryDigest(activeOrg)
      : { totals: { decisions: 0, observations: 0, activePatterns: 0 } };

    const reliability = global.GC_SYSTEM_RELIABILITY && typeof global.GC_SYSTEM_RELIABILITY.getReliabilityHealthReport === 'function'
      ? global.GC_SYSTEM_RELIABILITY.getReliabilityHealthReport(activeOrg)
      : null;

    return {
      ok: Boolean(readiness.ok),
      generatedAt: new Date().toISOString(),
      organization_id: activeOrg,
      memoryReadiness: readiness,
      memoryTotals: digest.totals || { decisions: 0, observations: 0, activePatterns: 0 },
      reliabilitySummary: reliability
        ? {
            ok: reliability.ok,
            modulesActive: reliability.modules?.active ?? 0,
            modulesTotal: reliability.modules?.total ?? 0,
            incidentsCount: reliability.incidentsCount ?? 0
          }
        : null
    };
  }

  global.GC_MEMORY_SYSTEM_BRIDGE = {
    exportBackupWithMemory,
    importBackupWithMemory,
    getSystemMemoryOverview
  };
})(window);
