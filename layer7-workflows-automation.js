(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER7_WORKFLOWS_V1';

  const resolveOrg = (orgId) => {
    return orgId
      || global.GC_ERP?.getTenantContext?.()?.organization_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.org_id
      || 'default-org';
  };

  const resolveBranch = (branchId) => {
    return branchId
      || global.GC_ERP?.getTenantContext?.()?.branch_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.branch_id
      || 'الفرع الرئيسي';
  };

  const createKey = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  };

  const defaultState = () => ({
    approvals: [
      {
        id: 'APR-01',
        organization_id: 'default-org',
        branch_id: 'الفرع الرئيسي',
        title: 'اعتماد شراء مخزون تشغيلي',
        entityType: 'purchase',
        amount: 2500,
        status: 'pending',
        requestedBy: 'مرسل',
        createdAt: new Date().toISOString().slice(0, 10)
      }
    ]
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        approvals: Array.isArray(parsed?.approvals) ? parsed.approvals : defaultState().approvals
      };
    } catch (_) {
      return defaultState();
    }
  };

  const saveState = (state) => {
    try {
      global.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
    return state;
  };

  const listApprovals = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const state = loadState();
    return state.approvals.filter((a) => {
      if (!a || typeof a !== 'object') return false;
      const rowOrg = a.organization_id || a.org_id || null;
      if (!rowOrg) return orgId === 'default-org';
      return String(rowOrg) === String(orgId);
    });
  };

  const requestApproval = ({ title, entityType = 'general', amount = 0, organization_id, branch_id }) => {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return { ok: false, message: 'عنوان طلب الاعتماد مطلوب.' };

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const state = loadState();
    const idempotencyKey = createKey();

    const item = {
      id: `APR-${(state.approvals.length + 1).toString().padStart(2, '0')}`,
      idempotencyKey,
      organization_id: orgId,
      branch_id: branchId,
      title: cleanTitle,
      entityType,
      amount: Number(amount || 0),
      status: 'pending',
      requestedBy: global.GC_ERP?.getTenantContext?.()?.actor || 'system',
      createdAt: new Date().toISOString().slice(0, 10)
    };

    state.approvals.unshift(item);
    saveState(state);

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'workflow_approval',
        refId: item.id,
        summary: `[${orgId}] طلب اعتماد: ${cleanTitle} (${Number(amount || 0).toFixed(2)} SAR)`,
        payload: { ...item, idempotencyKey },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('approval_requested', `طلب اعتماد (${cleanTitle}) بقيمة ${Number(amount || 0).toFixed(2)} SAR`, orgId);
    }

    return { ok: true, approval: item };
  };

  const decideApproval = (approvalId, decision = 'approved', organization_id) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('workflows.manage', 'اتخاذ قرار اعتماد');
      if (!access.ok) return access;
    }

    const orgId = resolveOrg(organization_id);
    const normalized = String(decision).toLowerCase() === 'rejected' ? 'rejected' : 'approved';
    const state = loadState();
    const target = state.approvals.find((a) => String(a.id) === String(approvalId));
    if (!target) return { ok: false, message: 'طلب الاعتماد غير موجود.' };

    target.status = normalized;
    target.decidedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    target.decidedBy = global.GC_ERP?.getTenantContext?.()?.actor || 'system';
    saveState(state);

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('approval_decided', `القرار (${normalized}) على الطلب (${target.id} — ${target.title})`, target.organization_id || orgId);
    }

    return { ok: true, approval: target };
  };

  const runSmartAlerts = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const alerts = [];

    const items = global.GC_LAYER4_TRADE_INV?.listItems ? global.GC_LAYER4_TRADE_INV.listItems(orgId) : [];
    const lowStock = items.filter((it) => Number(it.qty || 0) <= 5);
    if (lowStock.length) {
      alerts.push({
        code: 'LOW_STOCK',
        severity: 'warning',
        message: `تنبيه مخزون: يوجد (${lowStock.length}) أصناف برصيد منخفض أو يساوي 5.`
      });
    }

    const pendingApprovals = listApprovals(orgId).filter((a) => a.status === 'pending');
    if (pendingApprovals.length) {
      alerts.push({
        code: 'PENDING_APPROVALS',
        severity: 'info',
        message: `يوجد (${pendingApprovals.length}) طلب اعتماد بانتظار المراجعة.`
      });
    }

    const queue = global.GC_ERP?.sync?.getQueue ? global.GC_ERP.sync.getQueue() : [];
    const pendingSync = queue.filter((q) => q.status === 'pending').length;
    const conflicts = queue.filter((q) => q.status === 'conflict').length;
    if (pendingSync > 0) {
      alerts.push({
        code: 'PENDING_SYNC',
        severity: 'warning',
        message: `توجد (${pendingSync}) عملية في طابور المزامنة بانتظار الإرسال.`
      });
    }
    if (conflicts > 0) {
      alerts.push({
        code: 'SYNC_CONFLICTS',
        severity: 'critical',
        message: `توجد (${conflicts}) حالة تعارض في المزامنة تحتاج إلى تسوية.`
      });
    }

    const closedPeriods = global.GC_ERP?.accounting?.getClosedPeriods ? global.GC_ERP.accounting.getClosedPeriods() : [];
    if (closedPeriods.length) {
      alerts.push({
        code: 'CLOSED_PERIODS',
        severity: 'info',
        message: `عدد الفترات المالية المقفلة للمنشأة: (${closedPeriods.length}).`
      });
    }

    return { organization_id: orgId, alerts };
  };

  global.GC_LAYER7_WORKFLOWS = {
    loadState,
    saveState,
    listApprovals,
    requestApproval,
    decideApproval,
    runSmartAlerts
  };
})(window);
