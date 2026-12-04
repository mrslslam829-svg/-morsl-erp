(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER3_GL_COA_V1';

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
    return `gl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  };

  const defaultAccounts = () => ([
    { code: '1010', name: 'الصندوق والبنك', type: 'asset', organization_id: 'default-org' },
    { code: '1120', name: 'العملاء والذمم المدينة', type: 'asset', organization_id: 'default-org' },
    { code: '1200', name: 'المخزون', type: 'asset', organization_id: 'default-org' },
    { code: '2010', name: 'الموردون والذمم الدائنة', type: 'liability', organization_id: 'default-org' },
    { code: '2150', name: 'ضريبة القيمة المضافة', type: 'liability', organization_id: 'default-org' },
    { code: '3010', name: 'رأس المال', type: 'equity', organization_id: 'default-org' },
    { code: '4010', name: 'إيرادات المبيعات', type: 'revenue', organization_id: 'default-org' },
    { code: '4090', name: 'أرباح فروق العملة', type: 'revenue', organization_id: 'default-org' },
    { code: '5010', name: 'تكلفة البضاعة والمشتريات والرواتب', type: 'expense', organization_id: 'default-org' },
    { code: '5090', name: 'خسائر فروق العملة', type: 'expense', organization_id: 'default-org' }
  ]);

  const defaultState = () => ({
    accounts: defaultAccounts(),
    entries: []
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        accounts: Array.isArray(parsed?.accounts) && parsed.accounts.length ? parsed.accounts : defaultAccounts(),
        entries: Array.isArray(parsed?.entries) ? parsed.entries : []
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

  const listAccounts = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const state = loadState();
    return state.accounts.filter((acc) => !acc.organization_id || String(acc.organization_id) === String(orgId) || String(acc.organization_id) === 'default-org');
  };

  const addAccount = ({ code, name, type = 'asset', organization_id }) => {
    const cleanCode = String(code || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) return { ok: false, message: 'رمز الحساب واسمه مطلوبان.' };

    const orgId = resolveOrg(organization_id);
    const state = loadState();
    const exists = state.accounts.some((a) => String(a.code) === cleanCode && (!a.organization_id || String(a.organization_id) === String(orgId)));
    if (exists) return { ok: false, message: 'رمز الحساب موجود مسبقًا.' };

    const acc = { code: cleanCode, name: cleanName, type, organization_id: orgId };
    state.accounts.push(acc);
    saveState(state);
    return { ok: true, account: acc };
  };

  const postEntry = ({
    desc = 'قيد يومية',
    debitAcc,
    creditAcc,
    amount,
    currency = 'SAR',
    fxRate = 1,
    date = '',
    organization_id,
    branch_id
  }) => {
    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const txDate = date || new Date().toISOString().slice(0, 10);

    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('gl.create', 'ترحيل قيد يومية');
      if (!access.ok) return access;
    }

    const amtBase = Number((Number(amount || 0) * (Number(fxRate) > 0 ? Number(fxRate) : 1)).toFixed(2));
    if (global.GC_ERP?.accounting?.validateBalancedEntry) {
      const check = global.GC_ERP.accounting.validateBalancedEntry({
        debitAcc,
        creditAcc,
        debitTotal: amtBase,
        creditTotal: amtBase,
        date: txDate,
        orgId
      });
      if (!check.ok) return check;
    } else if (!debitAcc || !creditAcc || String(debitAcc) === String(creditAcc) || amtBase <= 0) {
      return { ok: false, message: 'بيانات القيد غير مكتملة أو غير متوازنة.' };
    }

    const state = loadState();
    const idempotencyKey = createKey();
    const entry = {
      id: state.entries.length + 1,
      idempotencyKey,
      organization_id: orgId,
      branch_id: branchId,
      desc,
      debitAcc: String(debitAcc),
      creditAcc: String(creditAcc),
      amount: amtBase,
      currency,
      fxRate: Number(fxRate) || 1,
      date: txDate,
      actor: global.GC_ERP?.getTenantContext?.()?.actor || 'system'
    };

    state.entries.push(entry);
    if (state.entries.length > 500) state.entries.length = 500;
    saveState(state);

    if (typeof db !== 'undefined' && db && Array.isArray(db.journals)) {
      if (!db.journals.some((j) => j.idempotencyKey === idempotencyKey)) {
        db.journals.push({
          id: db.journals.length + 1,
          idempotencyKey,
          organization_id: orgId,
          branch: branchId,
          branch_id: branchId,
          desc,
          debitAcc: entry.debitAcc,
          creditAcc: entry.creditAcc,
          amount: amtBase,
          currency,
          fxRate: entry.fxRate,
          syncStatus: global.GC_ERP?.sync?.isOnline?.() ? 'synced' : 'pending',
          user: entry.actor,
          date: txDate
        });
        if (typeof saveDb === 'function') {
          try { saveDb(); } catch (_) {}
        }
      }
    }

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'journal',
        refId: entry.id,
        summary: `[${orgId}] ${desc} (${amtBase.toFixed(2)} SAR)`,
        payload: { ...entry, idempotencyKey },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('gl_entry_posted', `قيد (${desc}) بقيمة ${amtBase.toFixed(2)} SAR [${entry.debitAcc} -> ${entry.creditAcc}]`, orgId);
    }

    return { ok: true, entry };
  };

  const getTrialBalance = (organization_id, branch_id = 'ALL') => {
    const orgId = resolveOrg(organization_id);
    const state = loadState();
    const accMap = new Map();

    for (const acc of listAccounts(orgId)) {
      accMap.set(String(acc.code), {
        code: String(acc.code),
        name: acc.name,
        type: acc.type,
        debit: 0,
        credit: 0
      });
    }

    const dbJournals = typeof db !== 'undefined' && Array.isArray(db?.journals) ? db.journals : [];
    const seenKeys = new Set();

    const combined = [...state.entries, ...dbJournals].filter((j) => {
      if (!j || typeof j !== 'object') return false;
      const key = j.idempotencyKey || `${j.date || ''}-${j.debitAcc}-${j.creditAcc}-${j.amount}-${j.desc}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);

      const rowOrg = j.organization_id || j.org_id || null;
      const matchOrg = !rowOrg ? orgId === 'default-org' : String(rowOrg) === String(orgId);
      if (!matchOrg) return false;

      if (branch_id && branch_id !== 'ALL') {
        const rowBranch = j.branch_id || j.branch || 'الفرع الرئيسي';
        if (String(rowBranch) !== String(branch_id)) return false;
      }
      return true;
    });

    for (const j of combined) {
      const amt = Number(j.amount || 0);
      const dCode = String(j.debitAcc || '');
      const cCode = String(j.creditAcc || '');
      if (dCode) {
        if (!accMap.has(dCode)) accMap.set(dCode, { code: dCode, name: `حساب ${dCode}`, type: 'asset', debit: 0, credit: 0 });
        accMap.get(dCode).debit += amt;
      }
      if (cCode) {
        if (!accMap.has(cCode)) accMap.set(cCode, { code: cCode, name: `حساب ${cCode}`, type: 'liability', debit: 0, credit: 0 });
        accMap.get(cCode).credit += amt;
      }
    }

    return Array.from(accMap.values()).map((r) => ({
      ...r,
      debit: Number(r.debit.toFixed(2)),
      credit: Number(r.credit.toFixed(2)),
      balance: Number((r.debit - r.credit).toFixed(2))
    }));
  };

  const getBalances = (organization_id, branch_id = 'ALL') => {
    const tb = getTrialBalance(organization_id, branch_id);
    const out = {};
    for (const row of tb) out[row.code] = row.balance;
    return out;
  };

  global.GC_LAYER3_GL_COA = {
    loadState,
    saveState,
    listAccounts,
    addAccount,
    postEntry,
    getTrialBalance,
    getBalances
  };
})(window);
