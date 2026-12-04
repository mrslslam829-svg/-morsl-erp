(function (global) {
  'use strict';

  function getActiveContext() {
    if (global.GC_ERP && typeof global.GC_ERP.getTenantContext === 'function') {
      return global.GC_ERP.getTenantContext();
    }
    const profile = global.GC_ONBOARDING?.readProfile ? global.GC_ONBOARDING.readProfile() : null;
    return {
      organization_id: profile?.organizationId || 'default-org',
      branch_id: 'الفرع الرئيسي',
      actor: profile?.ownerEmail || 'مرسل',
      role: 'system_admin',
      authenticated: true
    };
  }

  function applyOnboardingAndRefresh(input = {}, options = {}) {
    if (!global.GC_ONBOARDING || typeof global.GC_ONBOARDING.runOnboarding !== 'function') {
      return { ok: false, message: 'معالج الإعداد GC_ONBOARDING غير متوفر.' };
    }
    return global.GC_ONBOARDING.runOnboarding(input, options).then((res) => {
      if (global.gcUiCheckLayers) {
        try { global.gcUiCheckLayers(); } catch (_) {}
      }
      return res;
    });
  }

  function showAccountStatement(accountCode = '1010') {
    const ctx = getActiveContext();
    const stmt = global.GC_REPORTS?.getAccountStatement
      ? global.GC_REPORTS.getAccountStatement(accountCode, ctx.organization_id)
      : { ok: false, lines: [], closingBalance: 0 };

    const rows = (stmt.lines || []).map((l) => [
      `#${l.id}`,
      l.date,
      l.desc,
      Number(l.debit || 0).toFixed(2),
      Number(l.credit || 0).toFixed(2),
      Number(l.balance || 0).toFixed(2)
    ]);

    if (typeof global.gcUiRenderInteractiveTable === 'function') {
      global.gcUiRenderInteractiveTable({
        title: `كشف حساب (${accountCode}) — المنشأة: ${ctx.organization_id}`,
        headers: ['القيد', 'التاريخ', 'البيان', 'مدين', 'دائن', 'الرصيد التراكمي'],
        rows,
        summary: [
          { label: 'رمز الحساب', value: accountCode },
          { label: 'عدد الحركات', value: String(rows.length) },
          { label: 'الرصيد الختامي', value: Number(stmt.closingBalance || 0).toFixed(2) }
        ]
      });
    }

    const outEl = document.getElementById('gc-erp-output');
    if (outEl) outEl.textContent = JSON.stringify(stmt, null, 2);
    return stmt;
  }

  function showStockValuationReport() {
    const ctx = getActiveContext();
    const rep = global.GC_REPORTS?.getStockValuationReport
      ? global.GC_REPORTS.getStockValuationReport(ctx.organization_id)
      : { ok: false, rows: [], totalQty: 0, totalCostValue: 0, totalRetailValue: 0 };

    const tableRows = (rep.rows || []).map((r) => [
      r.sku,
      r.name,
      String(r.qty),
      Number(r.avgCost || 0).toFixed(2),
      Number(r.price || 0).toFixed(2),
      Number(r.costValue || 0).toFixed(2),
      Number(r.retailValue || 0).toFixed(2)
    ]);

    if (typeof global.gcUiRenderInteractiveTable === 'function') {
      global.gcUiRenderInteractiveTable({
        title: `تقييم المخزون و WAC — المنشأة: ${ctx.organization_id}`,
        headers: ['الرمز', 'الصنف', 'الكمية', 'WAC', 'سعر البيع', 'قيمة التكلفة', 'قيمة البيع'],
        rows: tableRows,
        summary: [
          { label: 'إجمالي الكميات', value: String(rep.totalQty || 0) },
          { label: 'إجمالي التكلفة', value: Number(rep.totalCostValue || 0).toFixed(2) },
          { label: 'إجمالي البيع', value: Number(rep.totalRetailValue || 0).toFixed(2) }
        ]
      });
    }

    const outEl = document.getElementById('gc-erp-output');
    if (outEl) outEl.textContent = JSON.stringify(rep, null, 2);
    return rep;
  }

  function showFinancialAndVatSummary() {
    const ctx = getActiveContext();
    const sum = global.GC_REPORTS?.getFinancialAndVatSummary
      ? global.GC_REPORTS.getFinancialAndVatSummary(ctx.organization_id)
      : { ok: false };

    const rows = [
      ['إجمالي المبيعات (شامل الضريبة)', Number(sum.salesGross || 0).toFixed(2)],
      ['ضريبة المبيعات', Number(sum.salesVat || 0).toFixed(2)],
      ['مرتجعات المبيعات', Number(sum.salesReturns || 0).toFixed(2)],
      ['صافي المبيعات', Number(sum.netSales || 0).toFixed(2)],
      ['تكلفة البضاعة المباعة (COGS)', Number(sum.salesCogs || 0).toFixed(2)],
      ['مجمل الربح التقديري', Number(sum.grossProfitEstimate || 0).toFixed(2)],
      ['إجمالي المشتريات (شامل الضريبة)', Number(sum.purchasesGross || 0).toFixed(2)],
      ['ضريبة المشتريات', Number(sum.purchasesVat || 0).toFixed(2)],
      ['مرتجعات المشتريات', Number(sum.purchaseReturns || 0).toFixed(2)],
      ['صافي ضريبة القيمة المضافة المستحقة', Number(sum.netVatPayable || 0).toFixed(2)]
    ];

    if (typeof global.gcUiRenderInteractiveTable === 'function') {
      global.gcUiRenderInteractiveTable({
        title: `الملخص المالي والضريبي (VAT) — المنشأة: ${ctx.organization_id}`,
        headers: ['البند', 'القيمة'],
        rows,
        summary: [
          { label: 'صافي المبيعات', value: Number(sum.netSales || 0).toFixed(2) },
          { label: 'مجمل الربح', value: Number(sum.grossProfitEstimate || 0).toFixed(2) },
          { label: 'صافي الضريبة', value: Number(sum.netVatPayable || 0).toFixed(2) }
        ]
      });
    }

    const outEl = document.getElementById('gc-erp-output');
    if (outEl) outEl.textContent = JSON.stringify(sum, null, 2);
    return sum;
  }

  function exportCsvFromReport(headers = [], rows = []) {
    if (!global.GC_REPORTS || typeof global.GC_REPORTS.toCsv !== 'function') {
      return '';
    }
    return global.GC_REPORTS.toCsv(headers, rows);
  }

  function getSystemSnapshot() {
    const ctx = getActiveContext();
    return {
      capturedAt: new Date().toISOString(),
      context: ctx,
      layers: global.GC_ERP?.layersHealth ? global.GC_ERP.layersHealth() : {},
      readiness: global.GC_ERP?.cloud?.getReadiness ? global.GC_ERP.cloud.getReadiness(ctx.organization_id) : {},
      financialSummary: global.GC_REPORTS?.getFinancialAndVatSummary
        ? global.GC_REPORTS.getFinancialAndVatSummary(ctx.organization_id)
        : {},
      stockValuation: global.GC_REPORTS?.getStockValuationReport
        ? global.GC_REPORTS.getStockValuationReport(ctx.organization_id)
        : {}
    };
  }

  global.GC_BRIDGE = {
    getActiveContext,
    applyOnboardingAndRefresh,
    showAccountStatement,
    showStockValuationReport,
    showFinancialAndVatSummary,
    exportCsvFromReport,
    getSystemSnapshot
  };
})(window);
