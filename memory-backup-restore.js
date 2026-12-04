(function (global) {
  'use strict';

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
    } else if (global.GC_CORE && typeof global.GC_CORE.saveDb === 'function') {
      try { global.GC_CORE.saveDb(); } catch (_) {}
    }
  }

  function getOrgId(orgId = null) {
    if (orgId) return String(orgId).trim();
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext().organization_id;
    }
    return getState().meta?.organizationId || 'default-org';
  }

  function ensureMemory(st) {
    if (!st.deepMemory || typeof st.deepMemory !== 'object') {
      st.deepMemory = { decisions: [], observations: [] };
    }
    if (!Array.isArray(st.deepMemory.decisions)) st.deepMemory.decisions = [];
    if (!Array.isArray(st.deepMemory.observations)) st.deepMemory.observations = [];
    return st.deepMemory;
  }

  function exportOrgMemory(orgId = null, allOrgs = false) {
    const st = getState();
    const mem = ensureMemory(st);
    const activeOrg = getOrgId(orgId);

    const filterFn = (item) => {
      if (!item || typeof item !== 'object') return false;
      if (allOrgs) return true;
      return String(item.organization_id || 'default-org') === activeOrg;
    };

    const decisions = mem.decisions.filter(filterFn);
    const observations = mem.observations.filter(filterFn);

    return {
      ok: true,
      exportedAt: new Date().toISOString(),
      scope: allOrgs ? 'all-orgs' : activeOrg,
      counts: {
        decisions: decisions.length,
        observations: observations.length
      },
      payload: {
        decisions,
        observations
      }
    };
  }

  function importOrgMemory(bundle = {}, targetOrgId = null) {
    const payload = bundle && bundle.payload && typeof bundle.payload === 'object' ? bundle.payload : bundle;
    if (!payload || typeof payload !== 'object') {
      return { ok: false, code: 'INVALID_PAYLOAD', message: 'بيانات الذاكرة المستوردة غير صالحة.' };
    }

    const st = getState();
    const mem = ensureMemory(st);
    const overrideOrg = targetOrgId ? String(targetOrgId).trim() : null;

    const existingDecIds = new Set(mem.decisions.map((d) => String(d.id || '')));
    const existingObsIds = new Set(mem.observations.map((o) => String(o.id || '')));

    let addedDecisions = 0;
    let addedObservations = 0;

    for (const d of Array.isArray(payload.decisions) ? payload.decisions : []) {
      if (!d || typeof d !== 'object') continue;
      const copy = Object.assign({}, d);
      if (overrideOrg) copy.organization_id = overrideOrg;
      if (!copy.id) {
        copy.id = `MEM-DEC-IMP-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
      }
      if (!existingDecIds.has(String(copy.id))) {
        mem.decisions.unshift(copy);
        existingDecIds.add(String(copy.id));
        addedDecisions += 1;
      }
    }

    for (const o of Array.isArray(payload.observations) ? payload.observations : []) {
      if (!o || typeof o !== 'object') continue;
      const copy = Object.assign({}, o);
      if (overrideOrg) copy.organization_id = overrideOrg;
      if (!copy.id) {
        copy.id = `MEM-OBS-IMP-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
      }
      if (!existingObsIds.has(String(copy.id))) {
        mem.observations.unshift(copy);
        existingObsIds.add(String(copy.id));
        addedObservations += 1;
      }
    }

    saveState(st);

    return {
      ok: true,
      importedAt: new Date().toISOString(),
      addedDecisions,
      addedObservations
    };
  }

  function pruneOldMemory(keepPerOrg = 200, orgId = null) {
    const limit = Math.max(20, Number(keepPerOrg || 200));
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const mem = ensureMemory(st);

    let removedDecisions = 0;
    let removedObservations = 0;

    let seenDec = 0;
    mem.decisions = mem.decisions.filter((d) => {
      const sameOrg = String(d?.organization_id || 'default-org') === activeOrg;
      if (!sameOrg) return true;
      seenDec += 1;
      if (seenDec <= limit) return true;
      removedDecisions += 1;
      return false;
    });

    let seenObs = 0;
    mem.observations = mem.observations.filter((o) => {
      const sameOrg = String(o?.organization_id || 'default-org') === activeOrg;
      if (!sameOrg) return true;
      seenObs += 1;
      if (seenObs <= limit) return true;
      removedObservations += 1;
      return false;
    });

    saveState(st);

    return {
      ok: true,
      organization_id: activeOrg,
      keepPerOrg: limit,
      removedDecisions,
      removedObservations
    };
  }

  global.GC_MEMORY_BACKUP_RESTORE = {
    exportOrgMemory,
    importOrgMemory,
    pruneOldMemory
  };
})(window);
