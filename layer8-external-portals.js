(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER8_PORTALS_V1';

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
    return `prt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  };

  const generateToken = (kind = 'PRT') => {
    const prefix = String(kind || 'PRT').toUpperCase().slice(0, 3);
    const rnd = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `${prefix}-${rnd}`;
  };

  const defaultState = () => ({
    portals: [
      {
        id: 'PRT-01',
        organization_id: 'default-org',
        branch_id: 'الفرع الرئيسي',
        kind: 'عميل',
        partyName: 'عميل بوابة تجريبي',
        token: 'CUS-DEMO01',
        balance: 1200,
        active: true,
        createdAt: new Date().toISOString().slice(0, 10)
      },
      {
        id: 'PRT-02',
        organization_id: 'default-org',
        branch_id: 'الفرع الرئيسي',
        kind: 'مورد',
        partyName: 'مورد بوابة تجريبي',
        token: 'SUP-DEMO02',
        balance: 850,
        active: true,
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
        portals: Array.isArray(parsed?.portals) ? parsed.portals : defaultState().portals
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

  const listPortals = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const state = loadState();
    return state.portals.filter((p) => {
      if (!p || typeof p !== 'object') return false;
      const rowOrg = p.organization_id || p.org_id || null;
      if (!rowOrg) return orgId === 'default-org';
      return String(rowOrg) === String(orgId);
    });
  };

  const createPortal = ({ kind = 'عميل', partyName, balance = 0, organization_id, branch_id }) => {
    const cleanName = String(partyName || '').trim();
    if (!cleanName) return { ok: false, message: 'اسم العميل أو المورد مطلوب لإنشاء البوابة.' };

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const state = loadState();
    const idempotencyKey = createKey();
    const portal = {
      id: `PRT-${(state.portals.length + 1).toString().padStart(2, '0')}`,
      idempotencyKey,
      organization_id: orgId,
      branch_id: branchId,
      kind: String(kind || 'عميل').trim(),
      partyName: cleanName,
      token: generateToken(kind),
      balance: Number(balance || 0),
      active: true,
      createdAt: new Date().toISOString().slice(0, 10)
    };

    state.portals.unshift(portal);
    saveState(state);

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'external_portal',
        refId: portal.id,
        summary: `[${orgId}] بوابة ${portal.kind}: ${cleanName} (${portal.token})`,
        payload: { ...portal, idempotencyKey },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('portal_created', `إنشاء بوابة (${portal.kind}) للطرف (${cleanName}) برمز (${portal.token})`, orgId);
    }

    return { ok: true, portal };
  };

  const settlePortalBalance = ({ token, amount = 0, date = '', organization_id, branch_id }) => {
    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const txDate = date || new Date().toISOString().slice(0, 10);
    const amt = Number(amount || 0);

    if (!token || amt <= 0) return { ok: false, message: 'رمز البوابة وقيمة التسوية مطلوبان.' };
    if (global.GC_ERP?.accounting?.isPeriodOpen && !global.GC_ERP.accounting.isPeriodOpen(txDate, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة للمنشأة (${orgId}).` };
    }

    const state = loadState();
    const portal = state.portals.find((p) => String(p.token) === String(token));
    if (!portal) return { ok: false, message: 'البوابة غير موجودة.' };

    const isSupplier = String(portal.kind).includes('مورد');
    portal.balance = Number((Number(portal.balance || 0) - amt).toFixed(2));
    saveState(state);

    if (global.GC_LAYER3_GL_COA?.postEntry) {
      global.GC_LAYER3_GL_COA.postEntry({
        desc: `تسوية رصيد بوابة ${portal.kind} (${portal.partyName})`,
        debitAcc: isSupplier ? '2010' : '1010',
        creditAcc: isSupplier ? '1010' : '1120',
        amount: amt,
        date: txDate,
        organization_id: portal.organization_id || orgId,
        branch_id: portal.branch_id || branchId
      });
    }

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'portal_settlement',
        refId: portal.id,
        idempotencyKey: createKey(),
        summary: `[${orgId}] تسوية بوابة ${portal.partyName} بمبلغ ${amt.toFixed(2)} SAR`,
        payload: { token: portal.token, amount: amt, date: txDate },
        organization_id: portal.organization_id || orgId,
        branch_id: portal.branch_id || branchId
      });
    }

    return { ok: true, portal };
  };

  global.GC_LAYER8_PORTALS = {
    loadState,
    saveState,
    listPortals,
    createPortal,
    settlePortalBalance
  };
})(window);
