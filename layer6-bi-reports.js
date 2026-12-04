(function (global) {
  'use strict';

  const resolveOrg = (orgId) => {
    return orgId
      || global.GC_ERP?.getTenantContext?.()?.organization_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.org_id
      || 'default-org';
  };

  const filterByOrg = (list, orgId) => {
    const target = resolveOrg(orgId);
    if (typeof global.GC_ERP?.filterByOrg === 'function') {
      return global.GC_ERP.filterByOrg(list, target);
    }
    return (Array.isArray(list) ? list : []).filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const rowOrg = row.organization_id || row.org_id || null;
      if (!rowOrg) return target === 'default-org';
      return String(rowOrg) === String(target);
    });
  };

  const getExecutiveKpis = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const sales = filterByOrg(typeof db !== 'undefined' && Array.isArray(db?.sales) ? db.sales : [], orgId);
    const purchases = filterByOrg(typeof db !== 'undefined' && Array.isArray(db?.purchases) ? db.purchases : [], orgId);
    const items = global.GC_LAYER4_TRADE_INV?.listItems
      ? global.GC_LAYER4_TRADE_INV.listItems(orgId)
      : filterByOrg(typeof db !== 'undefined' && Array.isArray(db?.items) ? db.items : [], orgId);

    const tb = global.GC_LAYER3_GL_COA?.getTrialBalance
      ? global.GC_LAYER3_GL_COA.getTrialBalance(orgId, 'ALL')
      : [];

    const salesTotal = sales.reduce((s, r) => s + Number(r.grossBase ?? r.netBase ?? r.total ?? 0), 0);
    const purchTotal = purchases.reduce((s, r) => s + Number(r.grossBase ?? r.netBase ?? r.total ?? 0), 0);

    const glRevenue = tb
      .filter((a) => a.type === 'revenue' || String(a.code || '').startsWith('4'))
      .reduce((s, a) => s + Math.max(0, Number(a.credit || 0) - Number(a.debit || 0)), 0);

    const glExpenses = tb
      .filter((a) => a.type === 'expense' || String(a.code || '').startsWith('5'))
      .reduce((s, a) => s + Math.max(0, Number(a.debit || 0) - Number(a.credit || 0)), 0);

    const revenue = Number((glRevenue || salesTotal).toFixed(2));
    const expenses = Number((glExpenses || purchTotal).toFixed(2));
    const netProfit = Number((revenue - expenses).toFixed(2));

    const stockValue = Number(
      items.reduce((s, it) => s + (Number(it.qty || 0) * Number(it.avgCost ?? it.avg_cost ?? 0)), 0).toFixed(2)
    );

    const employeesCount = global.GC_LAYER5_HR_PROJECTS?.listEmployees
      ? global.GC_LAYER5_HR_PROJECTS.listEmployees(orgId).length
      : 0;
    const projectsCount = global.GC_LAYER5_HR_PROJECTS?.listProjects
      ? global.GC_LAYER5_HR_PROJECTS.listProjects(orgId).length
      : 0;

    return {
      organization_id: orgId,
      revenue,
      expenses,
      netProfit,
      stockValue,
      salesCount: sales.length,
      purchasesCount: purchases.length,
      employeesCount,
      projectsCount
    };
  };

  const getBranchComparison = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const tenancyState = global.GC_LAYER1_TENANCY?.loadState ? global.GC_LAYER1_TENANCY.loadState() : { branches: [] };
    const branches = (tenancyState.branches || []).filter((b) => !b.org_id || String(b.org_id) === String(orgId) || String(b.org_id) === 'default-org');
    const branchList = branches.length ? branches : [{ branch_id: 'الفرع الرئيسي', name: 'الفرع الرئيسي', city: '-' }];

    const sales = filterByOrg(typeof db !== 'undefined' && Array.isArray(db?.sales) ? db.sales : [], orgId);
    const purchases = filterByOrg(typeof db !== 'undefined' && Array.isArray(db?.purchases) ? db.purchases : [], orgId);

    return branchList.map((b) => {
      const bId = b.branch_id || b.name;
      const bSales = sales
        .filter((s) => (s.branch_id || s.branch || 'الفرع الرئيسي') === bId)
        .reduce((sum, s) => sum + Number(s.grossBase ?? s.total ?? 0), 0);
      const bPurch = purchases
        .filter((p) => (p.branch_id || p.branch || 'الفرع الرئيسي') === bId)
        .reduce((sum, p) => sum + Number(p.grossBase ?? p.total ?? 0), 0);

      return {
        branch_id: bId,
        branch_name: b.name || bId,
        city: b.city || '-',
        sales: Number(bSales.toFixed(2)),
        purchases: Number(bPurch.toFixed(2)),
        netTrade: Number((bSales - bPurch).toFixed(2))
      };
    });
  };

  const getChartSeries = (organization_id) => {
    const kpi = getExecutiveKpis(organization_id);
    return [
      { label: 'الإيرادات', value: kpi.revenue },
      { label: 'المصروفات', value: kpi.expenses },
      { label: 'صافي الربح', value: Math.max(0, kpi.netProfit) },
      { label: 'قيمة المخزون', value: kpi.stockValue }
    ];
  };

  global.GC_LAYER6_BI_REPORTS = {
    getExecutiveKpis,
    getBranchComparison,
    getChartSeries
  };
})(window);
