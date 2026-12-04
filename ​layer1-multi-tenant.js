(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER1_TENANCY_V1';

  const defaultState = () => ({
    context: {
      org_id: 'default-org',
      branch_id: 'الفرع الرئيسي',
      warehouse_id: 'WH-MAIN'
    },
    organizations: [
      {
        org_id: 'default-org',
        name: 'الحاسوب العالمي — المنشأة الافتراضية',
        baseCurrency: 'SAR',
        planTier: 'growth',
        active: true
      }
    ],
    branches: [
      {
        branch_id: 'الفرع الرئيسي',
        org_id: 'default-org',
        name: 'الفرع الرئيسي',
        city: 'الرياض',
        active: true
      }
    ],
    warehouses: [
      {
        warehouse_id: 'WH-MAIN',
        org_id: 'default-org',
        branch_id: 'الفرع الرئيسي',
        name: 'المستودع الرئيسي',
        active: true
      }
    ]
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        context: { ...base.context, ...(parsed?.context || {}) },
        organizations: Array.isArray(parsed?.organizations) && parsed.organizations.length
          ? parsed.organizations
          : base.organizations,
        branches: Array.isArray(parsed?.branches) && parsed.branches.length
          ? parsed.branches
          : base.branches,
        warehouses: Array.isArray(parsed?.warehouses) && parsed.warehouses.length
          ? parsed.warehouses
          : base.warehouses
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

  const getContext = () => {
    const state = loadState();
    const domOrg = typeof document !== 'undefined'
      ? document.getElementById('gc-erp-org-id')?.value?.trim()
      : '';
    const domBranch = typeof document !== 'undefined'
      ? document.getElementById('activeBranchSelect')?.value?.trim()
      : '';

    return {
      org_id: domOrg || state.context.org_id || 'default-org',
      branch_id: domBranch || state.context.branch_id || 'الفرع الرئيسي',
      warehouse_id: state.context.warehouse_id || 'WH-MAIN'
    };
  };

  const setContext = (patch = {}) => {
    const state = loadState();
    state.context = {
      ...state.context,
      ...(patch.org_id ? { org_id: String(patch.org_id).trim() } : {}),
      ...(patch.organization_id ? { org_id: String(patch.organization_id).trim() } : {}),
      ...(patch.branch_id ? { branch_id: String(patch.branch_id).trim() } : {}),
      ...(patch.warehouse_id ? { warehouse_id: String(patch.warehouse_id).trim() } : {})
    };

    if (!state.organizations.some((o) => o.org_id === state.context.org_id)) {
      state.organizations.push({
        org_id: state.context.org_id,
        name: state.context.org_id,
        baseCurrency: 'SAR',
        planTier: 'enterprise',
        active: true
      });
    }

    if (!state.branches.some((b) => b.branch_id === state.context.branch_id)) {
      state.branches.push({
        branch_id: state.context.branch_id,
        org_id: state.context.org_id,
        name: state.context.branch_id,
        city: '-',
        active: true
      });
    }

    saveState(state);
    return state.context;
  };

  const upsertOrganization = ({ org_id, name, baseCurrency = 'SAR', planTier = 'growth', activate = false }) => {
    if (!org_id) return { ok: false, message: 'معرّف المنشأة مطلوب.' };
    const id = String(org_id).trim();
    const state = loadState();
    const idx = state.organizations.findIndex((o) => o.org_id === id);
    const record = {
      org_id: id,
      name: name || id,
      baseCurrency,
      planTier,
      active: true
    };
    if (idx === -1) state.organizations.push(record);
    else state.organizations[idx] = { ...state.organizations[idx], ...record };

    if (activate) {
      state.context.org_id = id;
      if (typeof document !== 'undefined') {
        const orgInput = document.getElementById('gc-erp-org-id');
        if (orgInput) orgInput.value = id;
      }
    }
    saveState(state);
    return { ok: true, organization: record, context: state.context };
  };

  const upsertBranch = ({ branch_id, org_id, name, city = '-', activate = false }) => {
    const ownerOrg = String(org_id || getContext().org_id).trim();
    const id = String(branch_id || name || '').trim();
    if (!id) return { ok: false, message: 'معرّف الفرع مطلوب.' };
    const state = loadState();
    const idx = state.branches.findIndex((b) => b.branch_id === id && b.org_id === ownerOrg);
    const record = { branch_id: id, org_id: ownerOrg, name: name || id, city, active: true };
    if (idx === -1) state.branches.push(record);
    else state.branches[idx] = { ...state.branches[idx], ...record };

    if (activate) {
      state.context.branch_id = id;
      if (typeof document !== 'undefined') {
        const branchSel = document.getElementById('activeBranchSelect');
        if (branchSel && !Array.from(branchSel.options).some((opt) => opt.value === id)) {
          const opt = document.createElement('option');
          opt.value = id;
          opt.textContent = name || id;
          branchSel.appendChild(opt);
        }
        if (branchSel) branchSel.value = id;
      }
    }
    saveState(state);
    return { ok: true, branch: record, context: state.context };
  };

  const upsertWarehouse = ({ warehouse_id, org_id, branch_id, name, activate = false }) => {
    const ownerOrg = String(org_id || getContext().org_id).trim();
    const ownerBranch = String(branch_id || getContext().branch_id).trim();
    const id = String(warehouse_id || '').trim();
    if (!id) return { ok: false, message: 'معرّف المستودع مطلوب.' };
    const state = loadState();
    const idx = state.warehouses.findIndex((w) => w.warehouse_id === id && w.org_id === ownerOrg);
    const record = { warehouse_id: id, org_id: ownerOrg, branch_id: ownerBranch, name: name || id, active: true };
    if (idx === -1) state.warehouses.push(record);
    else state.warehouses[idx] = { ...state.warehouses[idx], ...record };

    if (activate) state.context.warehouse_id = id;
    saveState(state);
    return { ok: true, warehouse: record, context: state.context };
  };

  global.GC_LAYER1_TENANCY = {
    loadState,
    saveState,
    getContext,
    setContext,
    upsertOrganization,
    upsertBranch,
    upsertWarehouse
  };
})(window);
