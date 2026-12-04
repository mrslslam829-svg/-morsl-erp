(function (global) {
  'use strict';

  function round2(n) {
    return Number(Number(n || 0).toFixed(2));
  }

  function getCoreState() {
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        return global.GC_ERP_CORE.getState() || {};
      } catch (_) {}
    }
    if (global.GC_CORE && typeof global.GC_CORE.getDb === 'function') {
      try {
        return global.GC_CORE.getDb() || {};
      } catch (_) {}
    }
    return {};
  }

  function getActiveOrgId() {
    if (global.GC_ERP && typeof global.GC_ERP.getTenantContext === 'function') {
      return global.GC_ERP.getTenantContext().organization_id || 'default-org';
    }
    return getCoreState().meta?.organizationId || 'default-org';
  }

  function byOrg(list, orgId) {
    if (!Array.isArray(list)) return [];
    return list.filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const rOrg = row.organization_id || row.org_id || null;
      if (!rOrg) return String(orgId) === 'default-org';
      return String(rOrg) === String(orgId);
    });
  }

  function getAccountStatement(accountCode = '1010', orgId = getActiveOrgId()) {
    const st = getCoreState();
    const journals = byOrg(st.journals, orgId);
    const code = String(accountCode || '').trim();
    let runningBalance = 0;

    const lines = journals
      .filter((j) => String(j.debitAcc) === code || String(j.creditAcc) === code)
      .map((j) => {
        const isDebit = String(j.debitAcc) === code;
        const isCredit = String(j.creditAcc) === code;
        const amt = Number(j.amount || 0);
        const debit = isDebit ? amt : 0;
        const credit = isCredit ? amt : 0;
        runningBalance = round2(runningBalance + debit - credit);
        return {
          id: j.id,
          date: j.date || '-',
          desc: j.desc || '-',
          debit: round2(debit),
          credit: round2(credit),
          balance: runningBalance
        };
      });

    return {
      ok: true,
      organization_id: orgId,
      accountCode: code,
      closingBalance: runningBalance,
      lines
    };
  }

  function getStockValuationReport(orgId = getActiveOrgId()) {
    const st = getCoreState();
    const allItems = Array.isArray(st.items) ? st.items : [];
    const scopedItems = allItems.some((i) => i && (i.organization_id || i.org_id))
      ? byOrg(allItems, orgId)
      : allItems;

    let totalQty = 0;
    let totalCostValue = 0;
    let totalRetailValue = 0;

    const rows = scopedItems.map((it) => {
      const qty = Number(it.qty || 0);
      const wac = Number(it.avgCost ?? it.avg_cost ?? 0);
      const price = Number(it.price || 0);
      const costVal = round2(qty * wac);
      const retailVal = round2(qty * price);

      totalQty += qty;
      totalCostValue = round2(totalCostValue + costVal);
      totalRetailValue = round2(totalRetailValue + retailVal);

      return {
        sku: it.sku || '-',
        name: it.name || '-',
        qty,
        avgCost: round2(wac),
        price: round2(price),
        costValue: costVal,
        retailValue: retailVal
      };
    });

    return {
      ok: true,
      organization_id: orgId,
      totalQty,
      totalCostValue,
      totalRetailValue,
      rows
    };
  }

  function getItemMovementLedger(sku = 'ITM-01', orgId = getActiveOrgId()) {
    const st = getCoreState();
    const cleanSku = String(sku || '').trim();
    const movements = [];

    for (const p of byOrg(st.purchases, orgId)) {
      if (String(p.sku || '').trim() === cleanSku) {
        movements.push({
          date: p.date || '-',
          kind: 'مشتريات',
          ref: `PUR-${p.id}`,
          party: p.supplier || '-',
          qtyChange: Number(p.qty || 0),
          unitRate: round2(p.unitCost ?? p.cost ?? 0),
          total: round2(p.grossBase ?? 0)
        });
      }
    }

    for (const s of byOrg(st.sales, orgId)) {
      if (String(s.sku || '').trim() === cleanSku) {
        movements.push({
          date: s.date || '-',
          kind: 'مبيعات',
          ref: `SAL-${s.id}`,
          party: s.customer || '-',
          qtyChange: -Number(s.qty || 0),
          unitRate: round2(s.unitPrice ?? s.price ?? 0),
          total: round2(s.grossBase ?? 0)
        });
      }
    }

    for (const r of byOrg(st.returns, orgId)) {
      if (String(r.sku || '').trim() === cleanSku) {
        const sign = String(r.type || '').includes('مشتريات') ? -1 : 1;
        movements.push({
          date: r.date || '-',
          kind: r.type || 'مرتجع',
          ref: String(r.id || '-'),
          party: r.partyName || '-',
          qtyChange: sign * Number(r.qty || 0),
          unitRate: round2(r.amount || 0),
          total: round2(r.amount || 0)
        });
      }
    }

    movements.sort((a, b) => String(a.date).localeCompare(String(b.date)));

    let runningQty = 0;
    const rows = movements.map((m) => {
      runningQty = round2(runningQty + Number(m.qtyChange || 0));
      return { ...m, balanceQty: runningQty };
    });

    return {
      ok: true,
      organization_id: orgId,
      sku: cleanSku,
      closingQty: runningQty,
      rows
    };
  }

  function getFinancialAndVatSummary(orgId = getActiveOrgId()) {
    const st = getCoreState();
    const sales = byOrg(st.sales, orgId);
    const purchases = byOrg(st.purchases, orgId);
    const returns = byOrg(st.returns, orgId);

    const salesGross = round2(sales.reduce((acc, s) => acc + Number(s.grossBase ?? s.total ?? 0), 0));
    const salesVat = round2(sales.reduce((acc, s) => acc + Number(s.taxBase ?? 0), 0));
    const salesCogs = round2(sales.reduce((acc, s) => acc + Number(s.cogsBase ?? 0), 0));

    const purchasesGross = round2(purchases.reduce((acc, p) => acc + Number(p.grossBase ?? p.total ?? 0), 0));
    const purchasesVat = round2(purchases.reduce((acc, p) => acc + Number(p.taxBase ?? 0), 0));

    const salesReturns = round2(
      returns
        .filter((r) => String(r.type || '').includes('مبيعات'))
        .reduce((acc, r) => acc + Number(r.amount || 0), 0)
    );
    const purchaseReturns = round2(
      returns
        .filter((r) => String(r.type || '').includes('مشتريات'))
        .reduce((acc, r) => acc + Number(r.amount || 0), 0)
    );

    const netSales = round2(salesGross - salesVat - salesReturns);
    const grossProfitEstimate = round2(netSales - salesCogs);
    const netVatPayable = round2(salesVat - purchasesVat);

    return {
      ok: true,
      organization_id: orgId,
      salesGross,
      salesVat,
      salesCogs,
      purchasesGross,
      purchasesVat,
      salesReturns,
      purchaseReturns,
      netSales,
      grossProfitEstimate,
      netVatPayable
    };
  }

  function toCsv(headers = [], rows = []) {
    const escapeCell = (val) => {
      const str = String(val ?? '');
      const needsQuotes = str.includes(',') || str.includes('"') || str.includes('\n');
      const safe = str.replace(/"/g, '""');
      return needsQuotes ? `"${safe}"` : safe;
    };
    const lines = [
      headers.map(escapeCell).join(','),
      ...rows.map((r) => (Array.isArray(r) ? r.map(escapeCell).join(',') : ''))
    ];
    return lines.join('\n');
  }

  function triggerPrint() {
    if (typeof global !== 'undefined' && typeof global.print === 'function') {
      global.print();
      return { ok: true };
    }
    return { ok: false, message: 'الطباعة غير متاحة في البيئة الحالية.' };
  }

  global.GC_REPORTS = {
    getAccountStatement,
    getStockValuationReport,
    getItemMovementLedger,
    getFinancialAndVatSummary,
    toCsv,
    triggerPrint
  };
})(window);
