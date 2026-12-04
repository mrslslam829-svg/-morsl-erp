(function (global) {
  'use strict';

  function round2(n) {
    return Number(Number(n || 0).toFixed(2));
  }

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

  function getOrgContext(input = {}) {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext(input);
    }
    const st = getState();
    return {
      organization_id: String(input.organization_id || st.meta?.organizationId || 'default-org').trim(),
      branch_id: String(input.branch_id || 'الفرع الرئيسي').trim(),
      actor: String(input.actor || 'مرسل').trim()
    };
  }

  function ensureApprovalsBucket(st) {
    if (!Array.isArray(st.approvals)) {
      st.approvals = [];
    }
    return st.approvals;
  }

  function submitApprovalRequest(reqInput = {}) {
    const st = getState();
    const ctx = getOrgContext(reqInput);
    const approvals = ensureApprovalsBucket(st);

    const amount = round2(Number(reqInput.amount || 0));
    const moduleName = String(reqInput.module || 'general').trim();
    const title = String(reqInput.title || 'طلب اعتماد عملية').trim();

    const record = {
      id: `APR-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 90 + 10)}`,
      organization_id: ctx.organization_id,
      branch_id: ctx.branch_id,
      module: moduleName,
      title,
      amount,
      refId: reqInput.refId || null,
      requestedBy: ctx.actor,
      status: 'pending',
      createdAt: new Date().toISOString()
    };

    approvals.unshift(record);
    if (global.GC_AUDIT_TRAIL && typeof global.GC_AUDIT_TRAIL.recordEvent === 'function') {
      global.GC_AUDIT_TRAIL.recordEvent('approval_requested', `${title} (${record.id}) — ${amount}`, {
        organization_id: ctx.organization_id,
        actor: ctx.actor
      });
    }
    saveState(st);
    return { ok: true, request: record };
  }

  function decideApprovalRequest(requestId, decision = 'approved', note = '', input = {}) {
    if (global.GC_SECURITY_RBAC && typeof global.GC_SECURITY_RBAC.enforcePermission === 'function') {
      const perm = global.GC_SECURITY_RBAC.enforcePermission('period.close', 'اعتماد أو رفض طلب داخلي', getOrgContext(input).organization_id);
      if (!perm.ok) return perm;
    }

    const st = getState();
    const ctx = getOrgContext(input);
    const approvals = ensureApprovalsBucket(st);
    const cleanDecision = decision === 'rejected' ? 'rejected' : 'approved';

    const item = approvals.find((a) => String(a.id) === String(requestId));
    if (!item) {
      return { ok: false, code: 'NOT_FOUND', message: `طلب الاعتماد (${requestId}) غير موجود.` };
    }

    item.status = cleanDecision;
    item.decidedBy = ctx.actor;
    item.decisionNote = String(note || '').trim();
    item.decidedAt = new Date().toISOString();

    if (global.GC_AUDIT_TRAIL && typeof global.GC_AUDIT_TRAIL.recordEvent === 'function') {
      global.GC_AUDIT_TRAIL.recordEvent(`approval_${cleanDecision}`, `قرار ${cleanDecision} للطلب ${item.id}`, {
        organization_id: item.organization_id || ctx.organization_id,
        actor: ctx.actor
      });
    }

    saveState(st);
    return { ok: true, request: item };
  }

  function getReceivablesPayablesSummary(orgId = null) {
    const st = getState();
    const ctx = getOrgContext({ organization_id: orgId });
    const activeOrg = ctx.organization_id;

    const sales = (Array.isArray(st.sales) ? st.sales : []).filter(
      (s) => s && String(s.organization_id || 'default-org') === activeOrg
    );
    const purchases = (Array.isArray(st.purchases) ? st.purchases : []).filter(
      (p) => p && String(p.organization_id || 'default-org') === activeOrg
    );
    const returns = (Array.isArray(st.returns) ? st.returns : []).filter(
      (r) => r && String(r.organization_id || 'default-org') === activeOrg
    );

    const salesGross = round2(sales.reduce((sum, s) => sum + Number(s.grossBase ?? s.total ?? 0), 0));
    const purchasesGross = round2(purchases.reduce((sum, p) => sum + Number(p.grossBase ?? p.total ?? 0), 0));
    const returnsTotal = round2(returns.reduce((sum, r) => sum + Number(r.amount || 0), 0));

    return {
      ok: true,
      organization_id: activeOrg,
      salesCount: sales.length,
      purchasesCount: purchases.length,
      returnsCount: returns.length,
      salesGross,
      purchasesGross,
      returnsTotal
    };
  }

  function getExecutiveKpis(orgId = null) {
    const ctx = getOrgContext({ organization_id: orgId });
    const activeOrg = ctx.organization_id;

    const fin = global.GC_REPORTS && typeof global.GC_REPORTS.getFinancialAndVatSummary === 'function'
      ? global.GC_REPORTS.getFinancialAndVatSummary(activeOrg)
      : { netSales: 0, salesCogs: 0, grossProfitEstimate: 0, netVatPayable: 0 };

    const stock = global.GC_REPORTS && typeof global.GC_REPORTS.getStockValuationReport === 'function'
      ? global.GC_REPORTS.getStockValuationReport(activeOrg)
      : { totalQty: 0, totalCostValue: 0, totalRetailValue: 0 };

    const sync = global.GC_SYNC_LAYER10 && typeof global.GC_SYNC_LAYER10.getSyncStatusSummary === 'function'
      ? global.GC_SYNC_LAYER10.getSyncStatusSummary(activeOrg)
      : { pending: 0, synced: 0, conflict: 0 };

    const st = getState();
    const pendingApprovals = (Array.isArray(st.approvals) ? st.approvals : []).filter(
      (a) => a && String(a.organization_id || 'default-org') === activeOrg && a.status === 'pending'
    ).length;

    return {
      ok: true,
      organization_id: activeOrg,
      financial: {
        netSales: fin.netSales ?? 0,
        salesCogs: fin.salesCogs ?? 0,
        grossProfitEstimate: fin.grossProfitEstimate ?? 0,
        netVatPayable: fin.netVatPayable ?? 0
      },
      inventory: {
        totalQty: stock.totalQty ?? 0,
        totalCostValue: stock.totalCostValue ?? 0,
        totalRetailValue: stock.totalRetailValue ?? 0
      },
      operations: {
        pendingSync: sync.pending ?? 0,
        conflictSync: sync.conflict ?? 0,
        pendingApprovals
      }
    };
  }

  global.GC_ENTERPRISE_WORKFLOWS = {
    submitApprovalRequest,
    decideApprovalRequest,
    getReceivablesPayablesSummary,
    getExecutiveKpis
  };
})(window);
