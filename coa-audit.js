(function (global) {
  'use strict';

  const REQUIRED_CODES = ['1010', '1200', '2010', '2150', '4010', '5010'];

  function round2(n) {
    return Number(Number(n || 0).toFixed(2));
  }

  function getStateRef() {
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

  function getOrgId() {
    if (global.GC_ERP && typeof global.GC_ERP.getTenantContext === 'function') {
      return global.GC_ERP.getTenantContext().organization_id || 'default-org';
    }
    return getStateRef().meta?.organizationId || 'default-org';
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

  function validateChartOfAccounts(orgId = getOrgId()) {
    const st = getStateRef();
    const rawAccounts = Array.isArray(st.accounts) ? st.accounts : [];
    const scoped = rawAccounts.some((a) => a && (a.organization_id || a.org_id))
      ? byOrg(rawAccounts, orgId)
      : rawAccounts;

    const seen = new Set();
    const duplicates = [];
    const invalid = [];

    for (const acc of scoped) {
      const code = String(acc?.code || '').trim();
      const name = String(acc?.name || '').trim();
      const type = String(acc?.type || '').trim();
      if (!code || !name || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(type)) {
        invalid.push({ code, name, type });
        continue;
      }
      if (seen.has(code)) {
        duplicates.push(code);
      } else {
        seen.add(code);
      }
    }

    const missingRequired = REQUIRED_CODES.filter((c) => !seen.has(c));

    return {
      ok: duplicates.length === 0 && invalid.length === 0 && missingRequired.length === 0,
      organization_id: orgId,
      totalAccounts: scoped.length,
      missingRequired,
      duplicates,
      invalid
    };
  }

  function auditJournalBalance(orgId = getOrgId()) {
    const st = getStateRef();
    const journals = byOrg(st.journals, orgId);
    const issues = [];
    let totalAmount = 0;

    for (const j of journals) {
      const amt = Number(j?.amount || 0);
      const dAcc = String(j?.debitAcc || '').trim();
      const cAcc = String(j?.creditAcc || '').trim();

      if (!dAcc || !cAcc || dAcc === cAcc) {
        issues.push({ id: j?.id, reason: 'حساب المدين والدائن غير صالح أو متطابق' });
        continue;
      }
      if (!(amt > 0)) {
        issues.push({ id: j?.id, reason: 'مبلغ القيد يجب أن يكون أكبر من صفر' });
        continue;
      }
      totalAmount = round2(totalAmount + amt);
    }

    return {
      ok: issues.length === 0,
      organization_id: orgId,
      entriesCount: journals.length,
      totalAmount,
      issues
    };
  }

  function reconcileInventoryWithLedger(orgId = getOrgId()) {
    const st = getStateRef();
    const allItems = Array.isArray(st.items) ? st.items : [];
    const items = allItems.some((i) => i && (i.organization_id || i.org_id))
      ? byOrg(allItems, orgId)
      : allItems;

    const stockWacValue = round2(
      items.reduce((sum, it) => sum + (Number(it.qty || 0) * Number(it.avgCost ?? it.avg_cost ?? 0)), 0)
    );

    const stmt1200 = global.GC_REPORTS?.getAccountStatement
      ? global.GC_REPORTS.getAccountStatement('1200', orgId)
      : { closingBalance: 0 };

    const ledger1200Balance = round2(stmt1200.closingBalance || 0);
    const variance = round2(stockWacValue - ledger1200Balance);

    return {
      ok: Math.abs(variance) <= 0.05,
      organization_id: orgId,
      stockWacValue,
      ledger1200Balance,
      variance
    };
  }

  function runFullCoaAudit(orgId = getOrgId()) {
    const coa = validateChartOfAccounts(orgId);
    const journals = auditJournalBalance(orgId);
    const inventory = reconcileInventoryWithLedger(orgId);

    const warnings = [];
    if (!coa.ok) warnings.push('يوجد نقص أو تكرار أو خلل في شجرة الحسابات.');
    if (!journals.ok) warnings.push(`يوجد ${journals.issues.length} قيد بحاجة لمراجعة.`);
    if (!inventory.ok) warnings.push(`يوجد فرق بين قيمة المخزون (WAC) وحساب 1200 قدره ${inventory.variance}.`);

    return {
      ok: coa.ok && journals.ok && inventory.ok,
      auditedAt: new Date().toISOString(),
      organization_id: orgId,
      coa,
      journals,
      inventory,
      warnings
    };
  }

  global.GC_COA_AUDIT = {
    validateChartOfAccounts,
    auditJournalBalance,
    reconcileInventoryWithLedger,
    runFullCoaAudit
  };
})(window);
