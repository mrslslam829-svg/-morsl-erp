(function (global) {
  'use strict';

  function normalizeOrgId(orgId) {
    if (global.GC_INFRA_SCALING?.normalizeTenantContext) {
      return (
        global.GC_INFRA_SCALING.normalizeTenantContext({ organization_id: orgId }).organization_id ||
        'default-org'
      );
    }
    const clean = String(orgId || '').trim();
    return clean || 'default-org';
  }

  function roundMoney(value) {
    const num = Number(value || 0);
    return Math.round((num + Number.EPSILON) * 100) / 100;
  }

  function parseDateBoundary(dateInput, endOfDay = false) {
    if (!dateInput) return null;
    const str = String(dateInput).trim();
    if (!str) return null;
    const normalized =
      /^\d{4}-\d{2}-\d{2}$/.test(str)
        ? `${str}${endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`
        : str;
    const ts = Date.parse(normalized);
    return Number.isFinite(ts) ? ts : null;
  }

  function isWithinDateRange(dateStr, fromDate, toDate) {
    const fromTs = parseDateBoundary(fromDate, false);
    const toTs = parseDateBoundary(toDate, true);
    if (fromTs === null && toTs === null) return true;
    const currentTs = Date.parse(dateStr || '');
    if (!Number.isFinite(currentTs)) return false;
    if (fromTs !== null && currentTs < fromTs) return false;
    if (toTs !== null && currentTs > toTs) return false;
    return true;
  }

  function getLedger() {
    return global.GC_GENERAL_LEDGER || null;
  }

  function getInventory() {
    return global.GC_INVENTORY_WAC || null;
  }

  function getCoa() {
    return global.GC_CHART_OF_ACCOUNTS || null;
  }

  function collectFilteredLedgerLines(orgId, filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const gl = getLedger();
    if (!gl || typeof gl.loadLedgerState !== 'function') return [];

    const state = gl.loadLedgerState(cleanOrg);
    const branchFilter = filters.branch_id ? String(filters.branch_id).trim() : '';
    const costCenterFilter = filters.cost_center_id ? String(filters.cost_center_id).trim() : '';
    const fromDate = filters.fromDate || filters.startDate || null;
    const toDate = filters.toDate || filters.endDate || null;

    const lines = [];
    for (const entry of state.entries || []) {
      if (!isWithinDateRange(entry.date, fromDate, toDate)) continue;
      for (const line of entry.lines || []) {
        const lineBranch = String(line.branch_id || entry.branch_id || '').trim();
        const lineCostCenter = String(line.cost_center_id || entry.cost_center_id || '').trim();
        if (branchFilter && lineBranch !== branchFilter) continue;
        if (costCenterFilter && lineCostCenter !== costCenterFilter) continue;

        lines.push({
          entryId: entry.id,
          reference: entry.reference,
          eventType: entry.eventType,
          date: entry.date,
          organization_id: cleanOrg,
          branch_id: lineBranch || 'main-branch',
          cost_center_id: lineCostCenter || 'general-cc',
          itemCode: line.itemCode || null,
          accountCode: line.accountCode,
          accountName: line.accountName,
          accountType: line.accountType,
          normalBalance: line.normalBalance,
          debit: roundMoney(line.debit),
          credit: roundMoney(line.credit),
          memo: line.memo || ''
        });
      }
    }
    return lines;
  }

  function computeSignedBalance(normalBalance, debit, credit) {
    const d = roundMoney(debit);
    const c = roundMoney(credit);
    return normalBalance === 'credit' ? roundMoney(c - d) : roundMoney(d - c);
  }

  /**
   * 1. ميزان المراجعة التفصيلي (IFRS)
   */
  function getDetailedTrialBalance(orgId = 'default-org', filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const coa = getCoa();
    const filteredLines = collectFilteredLedgerLines(cleanOrg, filters);

    const totalsMap = new Map();
    for (const row of filteredLines) {
      const accTotals = totalsMap.get(row.accountCode) || { debit: 0, credit: 0 };
      accTotals.debit = roundMoney(accTotals.debit + row.debit);
      accTotals.credit = roundMoney(accTotals.credit + row.credit);
      totalsMap.set(row.accountCode, accTotals);
    }

    const baseAccounts =
      coa && Array.isArray(coa.ACCOUNTS)
        ? coa.ACCOUNTS.filter((a) => !a.isGroup)
        : [...totalsMap.keys()].map((code) => ({
            code,
            name: code,
            type: 'asset',
            normalBalance: 'debit'
          }));

    let totalDebit = 0;
    let totalCredit = 0;

    const rows = baseAccounts.map((acc) => {
      const t = totalsMap.get(acc.code) || { debit: 0, credit: 0 };
      const endingBalance = computeSignedBalance(acc.normalBalance, t.debit, t.credit);
      totalDebit = roundMoney(totalDebit + t.debit);
      totalCredit = roundMoney(totalCredit + t.credit);

      return {
        accountCode: acc.code,
        accountName: acc.name,
        accountType: acc.type,
        normalBalance: acc.normalBalance,
        debit: t.debit,
        credit: t.credit,
        endingBalance
      };
    });

    const activeRows = filters.includeZeroAccounts ? rows : rows.filter((r) => r.debit !== 0 || r.credit !== 0);

    return {
      ok: true,
      reportType: 'detailed_trial_balance',
      organization_id: cleanOrg,
      filters,
      balanced: Math.abs(totalDebit - totalCredit) <= 0.0001,
      totalDebit,
      totalCredit,
      difference: roundMoney(totalDebit - totalCredit),
      rows: activeRows
    };
  }

  /**
   * 1. قائمة الدخل (الأرباح والخسائر) مع مجمل وصافي الربح (IFRS)
   */
  function getProfitAndLossStatement(orgId = 'default-org', filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const tb = getDetailedTrialBalance(cleanOrg, { ...filters, includeZeroAccounts: true });

    const revenueRows = tb.rows.filter((r) => r.accountType === 'revenue');
    const cogsRows = tb.rows.filter((r) => r.accountType === 'expense' && String(r.accountCode).startsWith('50'));
    const opexRows = tb.rows.filter((r) => r.accountType === 'expense' && !String(r.accountCode).startsWith('50'));

    const totalRevenue = roundMoney(
      revenueRows.reduce((sum, r) => sum + (r.normalBalance === 'credit' ? r.endingBalance : -r.endingBalance), 0)
    );

    const totalCogs = roundMoney(
      cogsRows.reduce((sum, r) => sum + (r.normalBalance === 'debit' ? r.endingBalance : -r.endingBalance), 0)
    );

    const grossProfit = roundMoney(totalRevenue - totalCogs);

    const totalOperatingExpenses = roundMoney(
      opexRows.reduce((sum, r) => sum + (r.normalBalance === 'debit' ? r.endingBalance : -r.endingBalance), 0)
    );

    const netIncome = roundMoney(grossProfit - totalOperatingExpenses);
    const grossMarginPct = totalRevenue > 0 ? roundMoney((grossProfit / totalRevenue) * 100) : 0;
    const netMarginPct = totalRevenue > 0 ? roundMoney((netIncome / totalRevenue) * 100) : 0;

    return {
      ok: true,
      reportType: 'profit_and_loss',
      organization_id: cleanOrg,
      filters,
      totalRevenue,
      totalCogs,
      grossProfit,
      grossMarginPct,
      totalOperatingExpenses,
      netIncome,
      netMarginPct,
      status: netIncome >= 0 ? 'net_profit' : 'net_loss',
      revenues: revenueRows.filter((r) => r.endingBalance !== 0 || r.debit !== 0 || r.credit !== 0),
      cogs: cogsRows.filter((r) => r.endingBalance !== 0 || r.debit !== 0 || r.credit !== 0),
      operatingExpenses: opexRows.filter((r) => r.endingBalance !== 0 || r.debit !== 0 || r.credit !== 0)
    };
  }

  /**
   * 1. الميزانية العمومية (المركز المالي) المتزنة (IFRS)
   */
  function getBalanceSheetReport(orgId = 'default-org', filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const tb = getDetailedTrialBalance(cleanOrg, { ...filters, includeZeroAccounts: true });
    const pnl = getProfitAndLossStatement(cleanOrg, filters);

    const currentAssets = tb.rows.filter(
      (r) => r.accountType === 'asset' && String(r.accountCode).startsWith('10')
    );
    const nonCurrentAssets = tb.rows.filter(
      (r) => r.accountType === 'asset' && !String(r.accountCode).startsWith('10')
    );

    const currentLiabilities = tb.rows.filter(
      (r) => r.accountType === 'liability' && String(r.accountCode).startsWith('21')
    );
    const nonCurrentLiabilities = tb.rows.filter(
      (r) => r.accountType === 'liability' && !String(r.accountCode).startsWith('21')
    );

    const equityRows = tb.rows.filter((r) => r.accountType === 'equity');

    const sumAssetBucket = (list) =>
      roundMoney(list.reduce((sum, r) => sum + (r.normalBalance === 'debit' ? r.endingBalance : -r.endingBalance), 0));

    const sumCreditBucket = (list) =>
      roundMoney(list.reduce((sum, r) => sum + (r.normalBalance === 'credit' ? r.endingBalance : -r.endingBalance), 0));

    const totalCurrentAssets = sumAssetBucket(currentAssets);
    const totalNonCurrentAssets = sumAssetBucket(nonCurrentAssets);
    const totalAssets = roundMoney(totalCurrentAssets + totalNonCurrentAssets);

    const totalCurrentLiabilities = sumCreditBucket(currentLiabilities);
    const totalNonCurrentLiabilities = sumCreditBucket(nonCurrentLiabilities);
    const totalLiabilities = roundMoney(totalCurrentLiabilities + totalNonCurrentLiabilities);

    const baseEquity = sumCreditBucket(equityRows);
    const totalEquity = roundMoney(baseEquity + pnl.netIncome);
    const totalLiabilitiesAndEquity = roundMoney(totalLiabilities + totalEquity);

    return {
      ok: true,
      reportType: 'balance_sheet',
      organization_id: cleanOrg,
      filters,
      totalCurrentAssets,
      totalNonCurrentAssets,
      totalAssets,
      totalCurrentLiabilities,
      totalNonCurrentLiabilities,
      totalLiabilities,
      baseEquity,
      currentPeriodNetIncome: pnl.netIncome,
      totalEquity,
      totalLiabilitiesAndEquity,
      difference: roundMoney(totalAssets - totalLiabilitiesAndEquity),
      balanced: Math.abs(totalAssets - totalLiabilitiesAndEquity) <= 0.0001,
      currentAssets: currentAssets.filter((r) => r.endingBalance !== 0),
      nonCurrentAssets: nonCurrentAssets.filter((r) => r.endingBalance !== 0),
      currentLiabilities: currentLiabilities.filter((r) => r.endingBalance !== 0),
      nonCurrentLiabilities: nonCurrentLiabilities.filter((r) => r.endingBalance !== 0),
      equity: equityRows.filter((r) => r.endingBalance !== 0)
    };
  }

  /**
   * 2. كشف حساب تفصيلي لأي حساب أو صنف أو عميل أو مورد
   */
  function getDetailedAccountStatement(queryCode, orgId = 'default-org', filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const target = String(queryCode || '').trim();
    const coa = getCoa();
    const acc = coa && typeof coa.getAccount === 'function' ? coa.getAccount(target) : null;

    const lines = collectFilteredLedgerLines(cleanOrg, filters);
    const matched = acc
      ? lines.filter((l) => l.accountCode === acc.code)
      : lines.filter((l) => l.itemCode === target || l.accountCode === target);

    const normalBalance = acc ? acc.normalBalance : 'debit';
    let totalDebit = 0;
    let totalCredit = 0;
    let runningBalance = 0;

    const movements = matched.map((row) => {
      totalDebit = roundMoney(totalDebit + row.debit);
      totalCredit = roundMoney(totalCredit + row.credit);
      const delta =
        normalBalance === 'credit'
          ? roundMoney(row.credit - row.debit)
          : roundMoney(row.debit - row.credit);
      runningBalance = roundMoney(runningBalance + delta);
      return {
        ...row,
        runningBalance
      };
    });

    return {
      ok: true,
      reportType: 'detailed_account_statement',
      organization_id: cleanOrg,
      query: target,
      account: acc || null,
      normalBalance,
      filters,
      totalDebit,
      totalCredit,
      endingBalance: runningBalance,
      movementsCount: movements.length,
      movements
    };
  }

  /**
   * 2. تقرير أعمار الديون (Aging Report) للعملاء (1021) والموردين (2111)
   */
  function getAgingReport(orgId = 'default-org', options = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const partyType = options.partyType === 'vendor' || options.partyType === 'payables' ? 'vendor' : 'customer';
    const accountCode = options.accountCode || (partyType === 'vendor' ? '2111' : '1021');
    const asOfTs = parseDateBoundary(options.asOfDate, true) || Date.now();

    const statement = getDetailedAccountStatement(accountCode, cleanOrg, options);
    const buckets = {
      current_0_30: 0,
      days_31_60: 0,
      days_61_90: 0,
      over_90_days: 0
    };

    const items = statement.movements.map((mov) => {
      const movTs = Date.parse(mov.date || '') || asOfTs;
      const ageDays = Math.max(0, Math.floor((asOfTs - movTs) / (1000 * 60 * 60 * 24)));
      const signedImpact =
        partyType === 'vendor'
          ? roundMoney(mov.credit - mov.debit)
          : roundMoney(mov.debit - mov.credit);

      let bucketKey = 'current_0_30';
      if (ageDays > 90) bucketKey = 'over_90_days';
      else if (ageDays > 60) bucketKey = 'days_61_90';
      else if (ageDays > 30) bucketKey = 'days_31_60';

      buckets[bucketKey] = roundMoney(buckets[bucketKey] + signedImpact);

      return {
        entryId: mov.entryId,
        reference: mov.reference,
        date: mov.date,
        ageDays,
        bucket: bucketKey,
        debit: mov.debit,
        credit: mov.credit,
        signedImpact,
        branch_id: mov.branch_id,
        memo: mov.memo
      };
    });

    const totalOutstanding = roundMoney(
      buckets.current_0_30 + buckets.days_31_60 + buckets.days_61_90 + buckets.over_90_days
    );

    return {
      ok: true,
      reportType: 'aging_report',
      organization_id: cleanOrg,
      partyType,
      accountCode,
      asOfDate: new Date(asOfTs).toISOString(),
      totalOutstanding,
      buckets,
      items
    };
  }

  /**
   * 2. تقرير تقييم المخزون وربحية الأصناف
   */
  function getInventoryValuationAndProfitabilityReport(orgId = 'default-org', filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const inv = getInventory();
    const filteredLines = collectFilteredLedgerLines(cleanOrg, filters);

    const invState =
      inv && typeof inv.loadInventoryState === 'function'
        ? inv.loadInventoryState(cleanOrg)
        : { items: {}, movements: [] };

    const itemProfitMap = new Map();
    const ensureProfitEntry = (code) => {
      if (!itemProfitMap.has(code)) {
        itemProfitMap.set(code, {
          itemCode: code,
          salesAmount: 0,
          cogsAmount: 0,
          grossProfit: 0,
          profitMarginPct: 0
        });
      }
      return itemProfitMap.get(code);
    };

    for (const line of filteredLines) {
      if (!line.itemCode) continue;
      const rec = ensureProfitEntry(line.itemCode);
      if (line.accountType === 'revenue') {
        const revDelta = line.normalBalance === 'credit' ? line.credit - line.debit : line.debit - line.credit;
        rec.salesAmount = roundMoney(rec.salesAmount + revDelta);
      } else if (line.accountCode === '5010') {
        const cogsDelta = roundMoney(line.debit - line.credit);
        rec.cogsAmount = roundMoney(rec.cogsAmount + cogsDelta);
      }
    }

    const branchFilter = filters.branch_id ? String(filters.branch_id).trim() : '';
    const allCodes = new Set([
      ...Object.keys(invState.items || {}),
      ...itemProfitMap.keys()
    ]);

    const items = [...allCodes].map((code) => {
      const item = invState.items?.[code] || null;
      const profit = ensureProfitEntry(code);
      profit.grossProfit = roundMoney(profit.salesAmount - profit.cogsAmount);
      profit.profitMarginPct =
        profit.salesAmount > 0 ? roundMoney((profit.grossProfit / profit.salesAmount) * 100) : 0;

      let qty = 0;
      if (item && item.balancesByBranch) {
        if (branchFilter) {
          qty = roundMoney(item.balancesByBranch[branchFilter]?.qty || 0);
        } else {
          qty = roundMoney(
            Object.values(item.balancesByBranch).reduce((s, b) => s + Number(b.qty || 0), 0)
          );
        }
      }

      const wac = item ? roundMoney(item.wac || 0) : 0;
      const inventoryValue = roundMoney(qty * wac);

      return {
        itemCode: code,
        name: item?.name || code,
        baseUnit: item?.baseUnit || 'piece',
        branch_id: branchFilter || 'all-branches',
        qty,
        wac,
        inventoryValue,
        salesAmount: profit.salesAmount,
        cogsAmount: profit.cogsAmount,
        grossProfit: profit.grossProfit,
        profitMarginPct: profit.profitMarginPct
      };
    });

    const totalInventoryValue = roundMoney(items.reduce((s, i) => s + i.inventoryValue, 0));
    const totalSalesAmount = roundMoney(items.reduce((s, i) => s + i.salesAmount, 0));
    const totalCogsAmount = roundMoney(items.reduce((s, i) => s + i.cogsAmount, 0));
    const totalGrossProfit = roundMoney(totalSalesAmount - totalCogsAmount);

    return {
      ok: true,
      reportType: 'inventory_valuation_profitability',
      organization_id: cleanOrg,
      filters,
      totalInventoryValue,
      totalSalesAmount,
      totalCogsAmount,
      totalGrossProfit,
      items
    };
  }

  function flattenReportToRows(report = {}) {
    if (Array.isArray(report.rows) && report.rows.length > 0) return report.rows;
    if (Array.isArray(report.movements) && report.movements.length > 0) return report.movements;
    if (Array.isArray(report.items) && report.items.length > 0) return report.items;

    const summary = {};
    for (const [k, v] of Object.entries(report)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        summary[k] = v;
      }
    }
    return [summary];
  }

  function escapeCsvCell(val) {
    const str = String(val ?? '');
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  }

  /**
   * 3. التصدير إلى Excel (ملف CSV متوافق مع Excel بترميز UTF-8 BOM)
   */
  function exportReportToExcel(report = {}, filename = null) {
    const rows = flattenReportToRows(report);
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r || {})))];

    const csvLines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((row) => headers.map((h) => escapeCsvCell(row?.[h])).join(','))
    ];

    const csvContent = `\uFEFF${csvLines.join('\r\n')}`;
    const resolvedName =
      filename || `${report.reportType || 'erp-report'}-${report.organization_id || 'org'}.csv`;

    let downloaded = false;
    try {
      if (global.document && typeof global.Blob !== 'undefined') {
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = global.URL.createObjectURL(blob);
        const a = global.document.createElement('a');
        a.href = url;
        a.download = resolvedName;
        global.document.body.appendChild(a);
        a.click();
        global.document.body.removeChild(a);
        global.URL.revokeObjectURL(url);
        downloaded = true;
      }
    } catch (_) {
      downloaded = false;
    }

    return {
      ok: true,
      format: 'excel_csv',
      filename: resolvedName,
      rowsCount: rows.length,
      downloaded,
      csvContent
    };
  }

  /**
   * 3. طباعة التقرير بصيغة قابلة للحفظ كـ PDF
   */
  function printReportAsPdf(report = {}, titleText = null) {
    const title = titleText || `تقرير النظام: ${report.reportType || 'financial_report'}`;
    const rows = flattenReportToRows(report);
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r || {})))];

    const headerHtml = headers.map((h) => `<th>${String(h)}</th>`).join('');
    const bodyHtml = rows
      .map(
        (r) =>
          `<tr>${headers.map((h) => `<td>${String(r?.[h] ?? '')}</td>`).join('')}</tr>`
      )
      .join('');

    const htmlDoc = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <style>
    body { font-family: Tahoma, Arial, sans-serif; padding: 20px; color: #111827; }
    h2 { margin-bottom: 6px; }
    .meta { font-size: 12px; color: #4b5563; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #d1d5db; padding: 8px; text-align: right; }
    th { background-color: #f3f4f6; font-weight: bold; }
    @media print { button { display: none; } }
  </style>
</head>
<body>
  <h2>${title}</h2>
  <div class="meta">المنشأة: ${report.organization_id || 'default-org'} | تاريخ التوليد: ${new Date().toLocaleString('ar-SA')}</div>
  <table>
    <thead><tr>${headerHtml}</tr></thead>
    <tbody>${bodyHtml}</tbody>
  </table>
</body>
</html>`;

    let openedPrint = false;
    try {
      if (typeof global.open === 'function') {
        const win = global.open('', '_blank');
        if (win && win.document) {
          win.document.open();
          win.document.write(htmlDoc);
          win.document.close();
          win.focus();
          win.print();
          openedPrint = true;
        }
      }
    } catch (_) {
      openedPrint = false;
    }

    return {
      ok: true,
      format: 'pdf_print',
      title,
      openedPrint,
      htmlDoc
    };
  }

  global.GC_REPORTS_ENGINE = {
    normalizeOrgId,
    getDetailedTrialBalance,
    getProfitAndLossStatement,
    getBalanceSheetReport,
    getDetailedAccountStatement,
    getAgingReport,
    getInventoryValuationAndProfitabilityReport,
    exportReportToExcel,
    printReportAsPdf
  };
})(window);
