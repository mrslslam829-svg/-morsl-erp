(function (global) {
  'use strict';

  const AUDIT_PREFIX = 'gc_system_integrity_v1__';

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

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function computeChecksum(str) {
    const text = String(str || '');
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function getAuditKey(orgId) {
    return `${AUDIT_PREFIX}${normalizeOrgId(orgId)}`;
  }

  /**
   * فحص سلامة المحاسبة والمخزون وعزل المنشأة
   */
  function runIntegrityAudit(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const gl = global.GC_GENERAL_LEDGER;
    const inv = global.GC_INVENTORY_WAC;
    const coa = global.GC_CHART_OF_ACCOUNTS;

    const issues = [];
    const warnings = [];

    if (!coa) issues.push('وحدة GC_CHART_OF_ACCOUNTS غير محمّلة.');
    if (!gl) issues.push('وحدة GC_GENERAL_LEDGER غير محمّلة.');
    if (!inv) issues.push('وحدة GC_INVENTORY_WAC غير محمّلة.');

    let trialBalanceSummary = { balanced: false, totalDebit: 0, totalCredit: 0 };
    let balanceSheetSummary = { balanced: false, totalAssets: 0, totalLiabilitiesAndEquity: 0 };
    let ledgerEntriesCount = 0;

    if (gl) {
      const state = gl.loadLedgerState(cleanOrg);
      ledgerEntriesCount = state.entries.length;

      for (const entry of state.entries) {
        if (entry.organization_id !== cleanOrg) {
          issues.push(`قيد ${entry.id} يحمل organization_id غير مطابق (${entry.organization_id}).`);
        }
        const check = gl.validatePostingPayload(entry);
        if (!check.ok) {
          issues.push(`قيد غير سليم ${entry.reference || entry.id}: ${check.error}`);
        }
      }

      const tb = gl.getTrialBalance(cleanOrg);
      trialBalanceSummary = {
        balanced: Boolean(tb.balanced),
        totalDebit: tb.totalDebit,
        totalCredit: tb.totalCredit
      };
      if (!tb.balanced) {
        issues.push(`ميزان المراجعة غير متوازن: مدين ${tb.totalDebit} مقابل دائن ${tb.totalCredit}.`);
      }

      const bs = gl.getBalanceSheet(cleanOrg);
      balanceSheetSummary = {
        balanced: Boolean(bs.balanced),
        totalAssets: bs.totalAssets,
        totalLiabilitiesAndEquity: bs.totalLiabilitiesAndEquity
      };
      if (!bs.balanced) {
        warnings.push(`قائمة المركز المالي غير متوازنة: أصول ${bs.totalAssets} مقابل التزامات وحقوق ملكية ${bs.totalLiabilitiesAndEquity}.`);
      }
    }

    let inventorySummary = { itemsCount: 0, movementsCount: 0, grandTotalValue: 0 };
    if (inv) {
      const invState = inv.loadInventoryState(cleanOrg);
      const valuation = inv.getStockValuationReport(cleanOrg);
      inventorySummary = {
        itemsCount: Object.keys(invState.items || {}).length,
        movementsCount: (invState.movements || []).length,
        grandTotalValue: valuation.grandTotalValue
      };

      for (const [code, item] of Object.entries(invState.items || {})) {
        if (Number(item.wac || 0) < 0) {
          issues.push(`متوسط التكلفة WAC سالب للصنف ${code}.`);
        }
        for (const [branchId, bal] of Object.entries(item.balancesByBranch || {})) {
          if (Number(bal.qty || 0) < 0) {
            issues.push(`كمية سالبة في الصنف ${code} بالفرع ${branchId}: ${bal.qty}.`);
          }
        }
      }
    }

    const reportPayload = {
      organization_id: cleanOrg,
      auditedAt: new Date().toISOString(),
      ok: issues.length === 0,
      issuesCount: issues.length,
      warningsCount: warnings.length,
      issues,
      warnings,
      ledgerEntriesCount,
      trialBalanceSummary,
      balanceSheetSummary,
      inventorySummary
    };

    const checksum = computeChecksum(JSON.stringify(reportPayload));
    const finalReport = { ...reportPayload, checksum };

    try {
      global.localStorage?.setItem(getAuditKey(cleanOrg), JSON.stringify(finalReport));
      if (global.GC_DEEP_MEMORY && typeof global.GC_DEEP_MEMORY.recordObservation === 'function') {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: cleanOrg,
          category: 'system_integrity',
          title: `فحص نزاهة النظام (${cleanOrg}): ${finalReport.ok ? 'سليم' : 'يحتاج مراجعة'}`,
          summary: `قيود=${ledgerEntriesCount} | ميزان متوازن=${trialBalanceSummary.balanced} | أصناف=${inventorySummary.itemsCount} | بصمة=${checksum}`,
          tags: ['integrity', 'audit', `org:${cleanOrg}`],
          metadata: finalReport
        });
      }
    } catch (_) {
      // استمرار العمل حتى لو تعذر التخزين أو الذاكرة
    }

    return finalReport;
  }

  /**
   * تصدير لقطة كاملة للمنشأة مع بصمة تحقق لمنع التلف
   */
  function exportSystemSnapshot(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const glState = global.GC_GENERAL_LEDGER?.loadLedgerState
      ? global.GC_GENERAL_LEDGER.loadLedgerState(cleanOrg)
      : null;
    const invState = global.GC_INVENTORY_WAC?.loadInventoryState
      ? global.GC_INVENTORY_WAC.loadInventoryState(cleanOrg)
      : null;

    const coreData = {
      organization_id: cleanOrg,
      exportedAt: new Date().toISOString(),
      ledger: glState,
      inventory: invState
    };

    const checksum = computeChecksum(JSON.stringify(coreData));
    return {
      ok: true,
      checksum,
      snapshot: coreData
    };
  }

  /**
   * استيراد لقطة محفوظة بعد التحقق من بصمة النزاهة وتطابق المنشأة
   */
  function importSystemSnapshot(snapshotPackage = {}, options = {}) {
    const snap = snapshotPackage?.snapshot || snapshotPackage;
    const expectedChecksum = snapshotPackage?.checksum;

    if (!snap || typeof snap !== 'object') {
      return { ok: false, error: 'بيانات اللقطة غير صالحة.' };
    }

    const cleanOrg = normalizeOrgId(options.organization_id || snap.organization_id || 'default-org');
    if (expectedChecksum) {
      const actualChecksum = computeChecksum(JSON.stringify(snap));
      if (actualChecksum !== String(expectedChecksum).trim()) {
        return {
          ok: false,
          error: 'فشل التحقق من بصمة النزاهة (Checksum mismatch): البيانات قد تكون تالفة أو معدّلة.'
        };
      }
    }

    if (snap.ledger && global.localStorage && global.GC_GENERAL_LEDGER?.getStorageKey) {
      const glKey = global.GC_GENERAL_LEDGER.getStorageKey
        ? global.GC_GENERAL_LEDGER.getStorageKey(cleanOrg)
        : `gc_general_ledger_v1__${cleanOrg}`;
      global.localStorage.setItem(
        glKey,
        JSON.stringify({ ...snap.ledger, organization_id: cleanOrg })
      );
    }

    if (snap.inventory && global.localStorage) {
      const invKey = `gc_inventory_wac_v1__${cleanOrg}`;
      global.localStorage.setItem(
        invKey,
        JSON.stringify({ ...snap.inventory, organization_id: cleanOrg })
      );
    }

    const postAudit = runIntegrityAudit(cleanOrg);
    return {
      ok: postAudit.ok,
      organization_id: cleanOrg,
      audit: postAudit
    };
  }

  global.GC_INTEGRITY_SYNC = {
    AUDIT_PREFIX,
    normalizeOrgId,
    computeChecksum,
    runIntegrityAudit,
    exportSystemSnapshot,
    importSystemSnapshot
  };
})(window);
