(function (global) {
  'use strict';

  function round2(n) {
    return Number(Number(n || 0).toFixed(2));
  }

  function getState() {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        return global.GC_INFRA_SCALING.getUnifiedState() || {};
      } catch (_) {}
    }
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        return global.GC_ERP_CORE.getState() || {};
      } catch (_) {}
    }
    return {};
  }

  function getOrgId(overrideOrg = null) {
    if (overrideOrg) return String(overrideOrg).trim();
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext().organization_id;
    }
    return getState().meta?.organizationId || 'default-org';
  }

  function isPeriodClosed(dateStr, orgId) {
    const st = getState();
    const period = String(dateStr || new Date().toISOString().slice(0, 10)).slice(0, 7);
    const closed = Array.isArray(st.closedPeriods) ? st.closedPeriods : [];
    return closed.some(
      (p) => p && String(p.organization_id || 'default-org') === String(orgId) && String(p.period) === period
    );
  }

  function validateJournalEntry(entry = {}, orgId = null) {
    const activeOrg = getOrgId(orgId);
    const errors = [];

    const debitAcc = String(entry.debitAcc || '').trim();
    const creditAcc = String(entry.creditAcc || '').trim();
    const amount = Number(entry.amount || 0);
    const fxRate = Number(entry.fxRate ?? 1);
    const dateStr = String(entry.date || new Date().toISOString().slice(0, 10)).slice(0, 10);

    if (!debitAcc || !creditAcc) {
      errors.push('يجب تحديد حساب المدين وحساب الدائن.');
    } else if (debitAcc === creditAcc) {
      errors.push('لا يجوز أن يتطابق حساب المدين مع حساب الدائن في نفس القيد.');
    }

    if (!(amount > 0) || !Number.isFinite(amount)) {
      errors.push('مبلغ القيد يجب أن يكون رقماً موجباً أكبر من صفر.');
    }

    if (!(fxRate > 0) || !Number.isFinite(fxRate)) {
      errors.push('معامل سعر الصرف يجب أن يكون أكبر من صفر.');
    }

    if (isPeriodClosed(dateStr, activeOrg)) {
      errors.push(`الفترة المالية (${dateStr.slice(0, 7)}) مقفلة ولا تقبل الترحيل.`);
    }

    return {
      ok: errors.length === 0,
      organization_id: activeOrg,
      errors
    };
  }

  function auditLedgerIntegrity(orgId = null) {
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const journals = (Array.isArray(st.journals) ? st.journals : []).filter(
      (j) => j && String(j.organization_id || 'default-org') === activeOrg
    );

    const seenKeys = new Set();
    const issues = [];
    let totalDebits = 0;
    let totalCredits = 0;

    for (const j of journals) {
      const check = validateJournalEntry(j, activeOrg);
      if (!check.ok) {
        issues.push({ id: j.id, reasons: check.errors });
      }

      if (j.idempotencyKey) {
        const key = String(j.idempotencyKey);
        if (seenKeys.has(key)) {
          issues.push({ id: j.id, reasons: [`تكرار مفتاح عدم التكرار: ${key}`] });
        } else {
          seenKeys.add(key);
        }
      }

      const amt = Number(j.amount || 0);
      if (Number.isFinite(amt) && amt > 0) {
        totalDebits = round2(totalDebits + amt);
        totalCredits = round2(totalCredits + amt);
      }
    }

    return {
      ok: issues.length === 0,
      organization_id: activeOrg,
      entriesChecked: journals.length,
      totalDebits,
      totalCredits,
      isBalanced: round2(totalDebits - totalCredits) === 0,
      issues
    };
  }

  function calculateFxVariance(foreignAmount = 0, bookingFxRate = 1, settlementFxRate = 1) {
    const amt = Number(foreignAmount || 0);
    const rBook = Number(bookingFxRate || 1);
    const rSettle = Number(settlementFxRate || 1);

    const bookedBase = round2(amt * rBook);
    const settledBase = round2(amt * rSettle);
    const diff = round2(settledBase - bookedBase);

    let classification = 'neutral';
    let accountCode = null;
    if (diff > 0) {
      classification = 'fx_gain';
      accountCode = '4090';
    } else if (diff < 0) {
      classification = 'fx_loss';
      accountCode = '5090';
    }

    return {
      ok: true,
      bookedBase,
      settledBase,
      varianceAmount: round2(Math.abs(diff)),
      signedVariance: diff,
      classification,
      suggestedAccountCode: accountCode
    };
  }

  function runFinancialIntegrityCheck(orgId = null) {
    const activeOrg = getOrgId(orgId);
    const ledger = auditLedgerIntegrity(activeOrg);
    const coaAudit = global.GC_COA_AUDIT && typeof global.GC_COA_AUDIT.runFullCoaAudit === 'function'
      ? global.GC_COA_AUDIT.runFullCoaAudit(activeOrg)
      : { ok: true, warnings: [] };

    return {
      ok: Boolean(ledger.ok) && Boolean(coaAudit.ok),
      checkedAt: new Date().toISOString(),
      organization_id: activeOrg,
      ledger,
      coaAudit
    };
  }

  global.GC_LEDGER_INTEGRITY = {
    isPeriodClosed,
    validateJournalEntry,
    auditLedgerIntegrity,
    calculateFxVariance,
    runFinancialIntegrityCheck
  };
})(window);
