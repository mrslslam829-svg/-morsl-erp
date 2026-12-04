(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_ERP_COMPLETE_CORE_V1';

  function getUnifiedState() {
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        const st = global.GC_ERP_CORE.getState();
        if (st && typeof st === 'object') return st;
      } catch (_) {}
    }
    if (global.GC_CORE && typeof global.GC_CORE.getDb === 'function') {
      try {
        const db = global.GC_CORE.getDb();
        if (db && typeof db === 'object') return db;
      } catch (_) {}
    }
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw);
      }
    } catch (_) {}
    return {};
  }

  function normalizeTenantContext(input = {}) {
    const st = getUnifiedState();
    const tenant = global.GC_ERP && typeof global.GC_ERP.getTenantContext === 'function'
      ? global.GC_ERP.getTenantContext()
      : {};

    const organization_id = String(
      input.organization_id ||
      input.orgId ||
      tenant.organization_id ||
      st.meta?.organizationId ||
      'default-org'
    ).trim() || 'default-org';

    const branch_id = String(
      input.branch_id ||
      input.branchId ||
      input.branch ||
      tenant.branch_id ||
      'الفرع الرئيسي'
    ).trim() || 'الفرع الرئيسي';

    const actor = String(
      input.actor ||
      tenant.actor ||
      'مرسل'
    ).trim() || 'مرسل';

    return { organization_id, branch_id, actor };
  }

  function syncUnifiedState(targetState = null) {
    const stateToSave = targetState && typeof targetState === 'object' ? targetState : getUnifiedState();
    if (!stateToSave || typeof stateToSave !== 'object') {
      return { ok: false, message: 'لا توجد حالة صالحة للحفظ.' };
    }

    if (global.GC_CORE && typeof global.GC_CORE.saveDb === 'function') {
      try { global.GC_CORE.saveDb(); } catch (_) {}
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
      }
    } catch (err) {
      return {
        ok: false,
        code: 'STORAGE_WRITE_FAILED',
        message: err && err.message ? err.message : 'تعذر الحفظ في التخزين المحلي.'
      };
    }

    return { ok: true, savedAt: new Date().toISOString() };
  }

  function partitionByOrgAndPeriod(records = [], organization_id = 'default-org') {
    const targetOrg = String(organization_id || 'default-org').trim();
    const partitions = {};
    let totalMatched = 0;

    for (const row of Array.isArray(records) ? records : []) {
      if (!row || typeof row !== 'object') continue;
      const rowOrg = String(row.organization_id || row.org_id || 'default-org').trim();
      if (rowOrg !== targetOrg) continue;

      const dateVal = String(row.date || row.tx_date || row.createdAt || '').slice(0, 7);
      const periodKey = /^\d{4}-\d{2}$/.test(dateVal) ? dateVal : 'unscheduled';

      if (!partitions[periodKey]) {
        partitions[periodKey] = [];
      }
      partitions[periodKey].push(row);
      totalMatched += 1;
    }

    return {
      ok: true,
      organization_id: targetOrg,
      totalMatched,
      periodsCount: Object.keys(partitions).length,
      partitions
    };
  }

  function getScalingProfile(organization_id = null) {
    const st = getUnifiedState();
    const ctx = normalizeTenantContext({ organization_id });
    const orgId = ctx.organization_id;

    const journalsPart = partitionByOrgAndPeriod(st.journals, orgId);
    const salesPart = partitionByOrgAndPeriod(st.sales, orgId);
    const purchasesPart = partitionByOrgAndPeriod(st.purchases, orgId);
    const returnsPart = partitionByOrgAndPeriod(st.returns, orgId);

    const queue = Array.isArray(st.syncQueue)
      ? st.syncQueue.filter((q) => q && String(q.organization_id || 'default-org') === orgId)
      : [];

    const audits = Array.isArray(st.auditLogs)
      ? st.auditLogs.filter((a) => a && String(a.organization_id || 'default-org') === orgId)
      : [];

    return {
      ok: true,
      organization_id: orgId,
      branch_id: ctx.branch_id,
      counts: {
        journals: journalsPart.totalMatched,
        sales: salesPart.totalMatched,
        purchases: purchasesPart.totalMatched,
        returns: returnsPart.totalMatched,
        syncQueue: queue.length,
        auditLogs: audits.length
      },
      activePeriods: {
        journals: Object.keys(journalsPart.partitions),
        sales: Object.keys(salesPart.partitions),
        purchases: Object.keys(purchasesPart.partitions)
      }
    };
  }

  global.GC_INFRA_SCALING = {
    getUnifiedState,
    normalizeTenantContext,
    syncUnifiedState,
    partitionByOrgAndPeriod,
    getScalingProfile
  };
})(window);
