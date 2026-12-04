(function (global) {
  'use strict';

  const FA_BANK_STORAGE_PREFIX = 'gc_fa_banking_v1__';

  const VALID_CHECK_STATUSES = Object.freeze([
    'issued',
    'received',
    'cleared',
    'bounced',
    'void'
  ]);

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

  function getStorageKey(orgId) {
    return `${FA_BANK_STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      assets: {}, // assetId -> asset record
      depreciationRuns: [], // { runId, periodKey, totalDepreciation, journalEntryId, createdAt }
      checks: {}, // checkId -> check record
      bankReconciliations: [], // { recId, bankAccountCode, periodKey, statementBalance, bookBalance, differences, adjustedBankBalance, variance, createdAt }
      updatedAt: null
    };
  }

  function loadState(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const fallback = createEmptyState(cleanOrg);
    try {
      const raw = global.localStorage?.getItem(getStorageKey(cleanOrg));
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        assets: parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {},
        depreciationRuns: Array.isArray(parsed.depreciationRuns) ? parsed.depreciationRuns : [],
        checks: parsed.checks && typeof parsed.checks === 'object' ? parsed.checks : {},
        bankReconciliations: Array.isArray(parsed.bankReconciliations)
          ? parsed.bankReconciliations
          : [],
        updatedAt: parsed.updatedAt || null
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveState(orgId, state) {
    const cleanOrg = normalizeOrgId(orgId);
    const payload = {
      organization_id: cleanOrg,
      assets: state.assets || {},
      depreciationRuns: Array.isArray(state.depreciationRuns) ? state.depreciationRuns : [],
      checks: state.checks || {},
      bankReconciliations: Array.isArray(state.bankReconciliations)
        ? state.bankReconciliations
        : [],
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetFixedAssetsBankingState(orgId = 'default-org') {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function logAuditAndMemory(orgId, action, reference, summary, details = {}, branchId = 'main-branch') {
    try {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action,
          resource: 'fixed_assets_banking',
          reference,
          branch_id: branchId,
          status: 'success',
          details
        });
      }
      if (global.GC_DEEP_MEMORY?.recordObservation) {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: orgId,
          category: 'fixed_assets_banking',
          title: `${action}: ${reference}`,
          summary,
          tags: ['fixed_assets', 'depreciation', 'banking', 'checks', action],
          metadata: details
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  // ===========================================================================
  // 1. الأصول الثابتة والإهلاك (Fixed Assets & Depreciation)
  // ===========================================================================
  function registerFixedAsset(orgId = 'default-org', assetInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const assetId = String(assetInput.assetId || assetInput.id || '').trim();
    if (!assetId) {
      return { ok: false, error: 'معرّف الأصل (assetId) مطلوب.' };
    }

    const cost = roundMoney(assetInput.cost ?? assetInput.initialCost ?? 0);
    const salvageValue = roundMoney(assetInput.salvageValue ?? 0);
    const usefulLifeMonths = Math.max(1, Number(assetInput.usefulLifeMonths || 60));
    const method =
      assetInput.method === 'declining_balance' ? 'declining_balance' : 'straight_line';
    const branchId = String(assetInput.branch_id || 'main-branch').trim();

    const assetAccount = String(assetInput.assetAccount || '1201').trim();
    const accumDepAccount = String(assetInput.accumDepAccount || '1209').trim();
    const depExpenseAccount = String(assetInput.depExpenseAccount || '5120').trim();
    const fundingAccount = String(assetInput.fundingAccount || '1012').trim();

    let journalEntryId = null;
    if (cost > 0 && assetInput.postAcquisitionEntry !== false && global.GC_GENERAL_LEDGER?.postJournalEntry) {
      const ref = String(assetInput.reference || `FA-ACQ-${assetId}`).trim();
      const posting = global.GC_GENERAL_LEDGER.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: branchId,
        reference: ref,
        eventType: 'fixed_asset_acquisition',
        idempotencyKey: assetInput.idempotencyKey || `idem-fa-${cleanOrg}-${assetId}`,
        memo: `شراء أصل ثابت: ${assetInput.name || assetId}`,
        lines: [
          { accountCode: assetAccount, debit: cost, credit: 0, memo: `أصل ثابت ${assetId}` },
          { accountCode: fundingAccount, debit: 0, credit: cost, memo: `سداد شراء أصل ${assetId}` }
        ]
      });
      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
      journalEntryId = posting?.entry?.id || null;
    }

    const existing = state.assets[assetId] || {};
    const record = {
      assetId,
      name: String(assetInput.name || existing.name || assetId).trim(),
      branch_id: branchId,
      cost,
      salvageValue,
      usefulLifeMonths,
      method,
      accumulatedDepreciation: roundMoney(
        assetInput.accumulatedDepreciation ?? existing.accumulatedDepreciation ?? 0
      ),
      assetAccount,
      accumDepAccount,
      depExpenseAccount,
      acquisitionJournalEntryId: journalEntryId || existing.acquisitionJournalEntryId || null,
      createdAt: existing.createdAt || new Date().toISOString()
    };

    state.assets[assetId] = record;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'fa:register_asset',
      assetId,
      `تسجيل أصل ثابت (${record.name}) بتكلفة ${cost} وعمر ${usefulLifeMonths} شهر`,
      record,
      branchId
    );

    return { ok: true, organization_id: cleanOrg, asset: record };
  }

  function calculateMonthlyDepreciation(asset) {
    const cost = Number(asset.cost || 0);
    const salvage = Number(asset.salvageValue || 0);
    const accum = Number(asset.accumulatedDepreciation || 0);
    const lifeMonths = Math.max(1, Number(asset.usefulLifeMonths || 60));

    const remainingDepreciable = roundMoney(Math.max(0, cost - salvage - accum));
    if (remainingDepreciable <= 0) return 0;

    if (asset.method === 'declining_balance') {
      // معدل رصيد متناقص سنوي 2 / العمر بالسنوات، مقسوماً على 12 شهراً
      const annualRate = Math.min(0.6, (2 / lifeMonths) * 12);
      const bookValue = Math.max(salvage, cost - accum);
      const monthly = roundMoney((bookValue * annualRate) / 12);
      return roundMoney(Math.min(monthly, remainingDepreciable));
    }

    const monthlyStraight = roundMoney((cost - salvage) / lifeMonths);
    return roundMoney(Math.min(monthlyStraight, remainingDepreciable));
  }

  function runDepreciationPeriod(orgId = 'default-org', periodKey = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const period = String(periodKey || new Date().toISOString().slice(0, 7)).trim();

    if (!/^\d{4}-\d{2}$/.test(period)) {
      return { ok: false, error: 'صيغة الفترة يجب أن تكون YYYY-MM مثل 2026-12.' };
    }

    const alreadyRan = state.depreciationRuns.some((r) => r.periodKey === period);
    if (alreadyRan) {
      return { ok: false, error: `تم تشغيل إهلاك الفترة (${period}) مسبقاً.` };
    }

    const schedule = [];
    let totalDepreciation = 0;
    const glLines = [];

    for (const asset of Object.values(state.assets || {})) {
      if (!asset) continue;
      const depAmount = calculateMonthlyDepreciation(asset);
      if (depAmount <= 0) continue;

      totalDepreciation = roundMoney(totalDepreciation + depAmount);
      asset.accumulatedDepreciation = roundMoney(
        Number(asset.accumulatedDepreciation || 0) + depAmount
      );
      state.assets[asset.assetId] = asset;

      schedule.push({
        assetId: asset.assetId,
        name: asset.name,
        depAmount,
        accumulatedDepreciation: asset.accumulatedDepreciation,
        netBookValue: roundMoney(asset.cost - asset.accumulatedDepreciation)
      });

      glLines.push({
        accountCode: asset.depExpenseAccount || '5120',
        debit: depAmount,
        credit: 0,
        branch_id: asset.branch_id || 'main-branch',
        memo: `إهلاك ${asset.name} (${period})`
      });
      glLines.push({
        accountCode: asset.accumDepAccount || '1209',
        debit: 0,
        credit: depAmount,
        branch_id: asset.branch_id || 'main-branch',
        memo: `مجمع إهلاك ${asset.name} (${period})`
      });
    }

    if (totalDepreciation <= 0) {
      return { ok: false, error: 'لا توجد أصول قابلة للإهلاك في هذه الفترة.' };
    }

    let journalEntryId = null;
    if (global.GC_GENERAL_LEDGER?.postJournalEntry) {
      const ref = `DEP-${period}`;
      const posting = global.GC_GENERAL_LEDGER.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: 'main-branch',
        reference: ref,
        eventType: 'fixed_asset_depreciation',
        idempotencyKey: `idem-dep-${cleanOrg}-${period}`,
        memo: `قيد إهلاك الأصول الثابتة لشهر ${period}`,
        lines: glLines
      });
      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
      journalEntryId = posting?.entry?.id || null;
    }

    const runRecord = {
      runId: `DEP-${Date.now().toString().slice(-6)}`,
      periodKey: period,
      totalDepreciation,
      schedule,
      journalEntryId,
      createdAt: new Date().toISOString()
    };

    state.depreciationRuns.push(runRecord);
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'fa:depreciation_run',
      period,
      `ترحيل إهلاك الأصول الثابتة للفترة ${period} بإجمالي ${totalDepreciation}`,
      runRecord
    );

    return { ok: true, organization_id: cleanOrg, depreciationRun: runRecord };
  }

  // ===========================================================================
  // 2. إدارة الشيكات الواردة والصادرة (Checks Management)
  // ===========================================================================
  function issueOrReceiveCheck(orgId = 'default-org', checkInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const checkId = String(checkInput.checkId || checkInput.checkNumber || '').trim();
    if (!checkId) return { ok: false, error: 'رقم/معرّف الشيك مطلوب.' };

    const direction = checkInput.direction === 'received' ? 'received' : 'issued';
    const amount = roundMoney(checkInput.amount || 0);
    if (amount <= 0) return { ok: false, error: 'قيمة الشيك يجب أن تكون أكبر من صفر.' };

    const initialStatus = direction === 'received' ? 'received' : 'issued';
    const record = {
      checkId,
      direction,
      partyName: String(checkInput.partyName || '').trim(),
      bankAccountCode: String(checkInput.bankAccountCode || '1012').trim(),
      counterAccountCode: String(
        checkInput.counterAccountCode || (direction === 'received' ? '1021' : '2111')
      ).trim(),
      amount,
      dueDate: checkInput.dueDate || null,
      status: initialStatus,
      clearanceJournalEntryId: null,
      createdAt: new Date().toISOString()
    };

    state.checks[checkId] = record;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      `check:${direction}`,
      checkId,
      `تسجيل شيك (${direction === 'received' ? 'وارد' : 'صادر'}) رقم ${checkId} بقيمة ${amount}`,
      record
    );

    return { ok: true, organization_id: cleanOrg, check: record };
  }

  function updateCheckStatus(orgId = 'default-org', checkId = '', newStatus = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const id = String(checkId || '').trim();
    const status = String(newStatus || '').trim();

    if (!VALID_CHECK_STATUSES.includes(status)) {
      return { ok: false, error: `حالة الشيك غير صالحة: ${status}` };
    }

    const chk = state.checks[id];
    if (!chk) {
      return { ok: false, error: `الشيك غير موجود: ${id}` };
    }

    let journalEntryId = chk.clearanceJournalEntryId;
    if (status === 'cleared' && !chk.clearanceJournalEntryId && global.GC_GENERAL_LEDGER?.postJournalEntry) {
      const ref = `CHK-CLR-${id}`;
      const isReceived = chk.direction === 'received';
      const lines = isReceived
        ? [
            { accountCode: chk.bankAccountCode, debit: chk.amount, credit: 0, memo: `تحصيل شيك وارد ${id}` },
            { accountCode: chk.counterAccountCode, debit: 0, credit: chk.amount, memo: `تسوية ذمة شيك ${id}` }
          ]
        : [
            { accountCode: chk.counterAccountCode, debit: chk.amount, credit: 0, memo: `تسوية التزام شيك صادر ${id}` },
            { accountCode: chk.bankAccountCode, debit: 0, credit: chk.amount, memo: `صرف شيك ${id} من البنك` }
          ];

      const posting = global.GC_GENERAL_LEDGER.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: 'main-branch',
        reference: ref,
        eventType: 'check_cleared',
        idempotencyKey: `idem-chk-${cleanOrg}-${id}`,
        memo: `تحصيل/صرف الشيك رقم ${id}`,
        lines
      });

      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
      journalEntryId = posting?.entry?.id || null;
    }

    chk.status = status;
    chk.clearanceJournalEntryId = journalEntryId;
    chk.updatedAt = new Date().toISOString();
    state.checks[id] = chk;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      `check:status:${status}`,
      id,
      `تحديث حالة الشيك رقم ${id} إلى (${status})`,
      chk
    );

    return { ok: true, organization_id: cleanOrg, check: chk };
  }

  // ===========================================================================
  // 3. التسوية البنكية (Bank Reconciliation)
  // ===========================================================================
  function reconcileBankStatement(orgId = 'default-org', recInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const bankAccountCode = String(recInput.bankAccountCode || '1012').trim();
    const periodKey = String(recInput.periodKey || new Date().toISOString().slice(0, 7)).trim();
    const statementBalance = roundMoney(recInput.statementBalance || 0);

    const depositsInTransit = roundMoney(recInput.depositsInTransit || 0);
    const outstandingChecks = roundMoney(recInput.outstandingChecks || 0);
    const bankCharges = roundMoney(recInput.bankCharges || 0);
    const bankInterest = roundMoney(recInput.bankInterest || 0);

    let bookBalance = 0;
    if (global.GC_REPORTS_ENGINE?.getDetailedTrialBalance) {
      const tb = global.GC_REPORTS_ENGINE.getDetailedTrialBalance(cleanOrg);
      const row = (tb.rows || []).find((r) => String(r.accountCode) === bankAccountCode);
      bookBalance = roundMoney(row?.endingBalance || 0);
    }

    const adjustedBankBalance = roundMoney(
      statementBalance + depositsInTransit - outstandingChecks
    );
    const adjustedBookBalance = roundMoney(bookBalance + bankInterest - bankCharges);
    const variance = roundMoney(adjustedBankBalance - adjustedBookBalance);

    const recRecord = {
      recId: `BREC-${Date.now().toString().slice(-6)}`,
      bankAccountCode,
      periodKey,
      statementBalance,
      depositsInTransit,
      outstandingChecks,
      adjustedBankBalance,
      bookBalance,
      bankCharges,
      bankInterest,
      adjustedBookBalance,
      variance,
      reconciled: Math.abs(variance) < 0.01,
      createdAt: new Date().toISOString()
    };

    state.bankReconciliations.push(recRecord);
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'bank:reconciliation',
      recRecord.recId,
      `تسوية بنكية للحساب (${bankAccountCode}) للفترة ${periodKey} — الفارق: ${variance}`,
      recRecord
    );

    return { ok: true, organization_id: cleanOrg, reconciliation: recRecord };
  }

  function getSnapshot(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const assetsList = Object.values(state.assets || {});
    const totalAssetsCost = roundMoney(
      assetsList.reduce((s, a) => s + Number(a.cost || 0), 0)
    );
    const totalAccumDep = roundMoney(
      assetsList.reduce((s, a) => s + Number(a.accumulatedDepreciation || 0), 0)
    );

    return {
      organization_id: cleanOrg,
      assetsCount: assetsList.length,
      totalAssetsCost,
      totalAccumDep,
      netBookValue: roundMoney(totalAssetsCost - totalAccumDep),
      checksCount: Object.keys(state.checks || {}).length,
      reconciliationsCount: (state.bankReconciliations || []).length,
      updatedAt: state.updatedAt
    };
  }

  function bindToUI(targetSelectorOrEl = null, orgId = 'default-org') {
    const snap = getSnapshot(orgId);
    if (targetSelectorOrEl && typeof document !== 'undefined') {
      const el =
        typeof targetSelectorOrEl === 'string'
          ? document.querySelector(targetSelectorOrEl)
          : targetSelectorOrEl;
      if (el) {
        el.dataset.gcFaBankingSnap = JSON.stringify(snap);
      }
    }
    if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      global.dispatchEvent(new CustomEvent('gc:fa_banking_updated', { detail: snap }));
    }
    return snap;
  }

  global.GC_FIXED_ASSETS_BANKING_ENGINE = {
    FA_BANK_STORAGE_PREFIX,
    VALID_CHECK_STATUSES,
    normalizeOrgId,
    loadState,
    resetFixedAssetsBankingState,
    registerFixedAsset,
    calculateMonthlyDepreciation,
    runDepreciationPeriod,
    issueOrReceiveCheck,
    updateCheckStatus,
    reconcileBankStatement,
    getSnapshot,
    bindToUI
  };
})(window);
