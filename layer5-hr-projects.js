(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER5_HR_PROJECTS_V1';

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
    return `hrp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  };

  const defaultState = () => ({
    employees: [
      {
        id: 'EMP-01',
        name: 'مرسل غولد',
        role: 'مدير عمليات ومنتجات',
        salary: 4500,
        organization_id: 'default-org',
        branch_id: 'الفرع الرئيسي',
        active: true
      }
    ],
    projects: [
      {
        code: 'PRJ-01',
        name: 'تطوير منصة الحاسوب العالمي SaaS',
        costCenter: 'CC-TECH',
        budget: 50000,
        spent: 12000,
        organization_id: 'default-org',
        branch_id: 'الفرع الرئيسي',
        status: 'active'
      }
    ],
    payrolls: []
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        employees: Array.isArray(parsed?.employees) && parsed.employees.length ? parsed.employees : base.employees,
        projects: Array.isArray(parsed?.projects) && parsed.projects.length ? parsed.projects : base.projects,
        payrolls: Array.isArray(parsed?.payrolls) ? parsed.payrolls : []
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

  const filterRowsByOrg = (list, orgId) => {
    const target = resolveOrg(orgId);
    return (Array.isArray(list) ? list : []).filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const rowOrg = row.organization_id || row.org_id || null;
      if (!rowOrg) return target === 'default-org';
      return String(rowOrg) === String(target);
    });
  };

  const listEmployees = (organization_id) => filterRowsByOrg(loadState().employees, organization_id);

  const addEmployee = ({ name, role = 'موظف', salary = 0, organization_id, branch_id }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('hr.manage', 'إضافة موظف');
      if (!access.ok) return access;
    }

    const cleanName = String(name || '').trim();
    const sal = Number(salary || 0);
    if (!cleanName || sal < 0) return { ok: false, message: 'اسم الموظف والراتب مطلوبان.' };

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const state = loadState();
    const emp = {
      id: `EMP-${(state.employees.length + 1).toString().padStart(2, '0')}`,
      name: cleanName,
      role: String(role || 'موظف').trim(),
      salary: sal,
      organization_id: orgId,
      branch_id: branchId,
      active: true
    };

    state.employees.push(emp);
    saveState(state);

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('hr_employee_added', `إضافة الموظف (${cleanName}) براتب ${sal.toFixed(2)} SAR`, orgId);
    }

    return { ok: true, employee: emp };
  };

  const runPayroll = ({ period = '', date = '', organization_id, branch_id } = {}) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('hr.manage', 'تنفيذ مسير الرواتب');
      if (!access.ok) return access;
    }

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const txDate = date || new Date().toISOString().slice(0, 10);
    const periodKey = period || txDate.slice(0, 7);

    if (global.GC_ERP?.accounting?.isPeriodOpen && !global.GC_ERP.accounting.isPeriodOpen(txDate, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${periodKey}) مقفلة للمنشأة (${orgId}).` };
    }

    const orgEmployees = listEmployees(orgId).filter((e) => e.active !== false);
    const totalAmount = Number(orgEmployees.reduce((sum, e) => sum + Number(e.salary || 0), 0).toFixed(2));
    if (!orgEmployees.length || totalAmount <= 0) {
      return { ok: false, message: 'لا يوجد موظفون نشطون برواتب صالحة لهذه المنشأة.' };
    }

    const state = loadState();
    const idempotencyKey = createKey();
    const payroll = {
      id: `PAY-${(state.payrolls.length + 1).toString().padStart(3, '0')}`,
      idempotencyKey,
      organization_id: orgId,
      branch_id: branchId,
      period: periodKey,
      date: txDate,
      employeesCount: orgEmployees.length,
      totalAmount
    };

    state.payrolls.unshift(payroll);
    saveState(state);

    if (global.GC_LAYER3_GL_COA?.postEntry) {
      global.GC_LAYER3_GL_COA.postEntry({
        desc: `مسير رواتب الفترة (${periodKey}) — ${orgEmployees.length} موظف`,
        debitAcc: '5010',
        creditAcc: '1010',
        amount: totalAmount,
        date: txDate,
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'payroll',
        refId: payroll.id,
        summary: `[${orgId}] مسير رواتب ${periodKey} (${totalAmount.toFixed(2)} SAR)`,
        payload: { ...payroll, idempotencyKey },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    return { ok: true, payroll };
  };

  const listProjects = (organization_id) => filterRowsByOrg(loadState().projects, organization_id);

  const addProject = ({ code, name, costCenter = 'CC-GEN', budget = 0, organization_id, branch_id }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('projects.manage', 'إضافة مشروع أو مركز تكلفة');
      if (!access.ok) return access;
    }

    const cleanName = String(name || '').trim();
    if (!cleanName) return { ok: false, message: 'اسم المشروع مطلوب.' };

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const state = loadState();
    const cleanCode = String(code || `PRJ-${(state.projects.length + 1).toString().padStart(2, '0')}`).trim();

    const project = {
      code: cleanCode,
      name: cleanName,
      costCenter: String(costCenter || 'CC-GEN').trim(),
      budget: Number(budget || 0),
      spent: 0,
      organization_id: orgId,
      branch_id: branchId,
      status: 'active'
    };

    state.projects.push(project);
    saveState(state);

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('project_added', `إضافة المشروع (${cleanName} — ${cleanCode})`, orgId);
    }

    return { ok: true, project };
  };

  const logProjectExpense = ({ code, amount = 0, desc = 'مصروف مشروع', date = '', organization_id, branch_id }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('projects.manage', 'تسجيل مصروف على مشروع');
      if (!access.ok) return access;
    }

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const txDate = date || new Date().toISOString().slice(0, 10);
    const amt = Number(amount || 0);

    if (!code || amt <= 0) return { ok: false, message: 'رمز المشروع والمبلغ مطلوبان.' };
    if (global.GC_ERP?.accounting?.isPeriodOpen && !global.GC_ERP.accounting.isPeriodOpen(txDate, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة للمنشأة (${orgId}).` };
    }

    const state = loadState();
    const proj = state.projects.find((p) => String(p.code) === String(code) && (!p.organization_id || String(p.organization_id) === String(orgId)));
    if (!proj) return { ok: false, message: 'المشروع غير موجود ضمن هذه المنشأة.' };

    proj.spent = Number((Number(proj.spent || 0) + amt).toFixed(2));
    saveState(state);

    if (global.GC_LAYER3_GL_COA?.postEntry) {
      global.GC_LAYER3_GL_COA.postEntry({
        desc: `${desc} — مشروع (${proj.name})`,
        debitAcc: '5010',
        creditAcc: '1010',
        amount: amt,
        date: txDate,
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'project_expense',
        refId: proj.code,
        idempotencyKey: createKey(),
        summary: `[${orgId}] مصروف مشروع ${proj.code} (${amt.toFixed(2)} SAR)`,
        payload: { code: proj.code, amount: amt, desc, date: txDate },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    return { ok: true, project: proj };
  };

  global.GC_LAYER5_HR_PROJECTS = {
    loadState,
    saveState,
    listEmployees,
    addEmployee,
    runPayroll,
    listProjects,
    addProject,
    logProjectExpense
  };
})(window);
