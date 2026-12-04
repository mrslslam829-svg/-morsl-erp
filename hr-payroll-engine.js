(function (global) {
  'use strict';

  const HR_STORAGE_PREFIX = 'gc_hr_payroll_v1__';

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
    return `${HR_STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      employees: {}, // empId -> employee profile + loanBalance + monthlyLoanDeduction
      records: [], // leave | overtime | absence | loan
      payrollRuns: {}, // periodKey ('YYYY-MM') -> payroll run object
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
        employees:
          parsed.employees && typeof parsed.employees === 'object' ? parsed.employees : {},
        records: Array.isArray(parsed.records) ? parsed.records : [],
        payrollRuns:
          parsed.payrollRuns && typeof parsed.payrollRuns === 'object' ? parsed.payrollRuns : {},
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
      employees: state.employees || {},
      records: Array.isArray(state.records) ? state.records : [],
      payrollRuns: state.payrollRuns || {},
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetHrPayrollState(orgId = 'default-org') {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function logAuditAndMemory(orgId, action, reference, summary, details = {}, branchId = 'main-branch') {
    try {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action,
          resource: 'hr_payroll',
          reference,
          branch_id: branchId,
          status: 'success',
          details
        });
      }
      if (global.GC_DEEP_MEMORY?.recordObservation) {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: orgId,
          category: 'hr_payroll',
          title: `${action}: ${reference}`,
          summary,
          tags: ['hr', 'payroll', action],
          metadata: details
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  // ===========================================================================
  // 1. إدارة الموظفين والسلف
  // ===========================================================================
  function upsertEmployee(orgId = 'default-org', empInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const empId = String(empInput.empId || empInput.id || '').trim();
    if (!empId) {
      return { ok: false, error: 'معرّف الموظف (empId) مطلوب.' };
    }

    const existing = state.employees[empId] || {};
    const emp = {
      empId,
      name: String(empInput.name || existing.name || empId).trim(),
      roleTitle: String(empInput.roleTitle || existing.roleTitle || 'موظف').trim(),
      branch_id: String(empInput.branch_id || existing.branch_id || 'main-branch').trim(),
      baseSalary: roundMoney(empInput.baseSalary ?? existing.baseSalary ?? 0),
      allowances: roundMoney(empInput.allowances ?? existing.allowances ?? 0),
      loanBalance: roundMoney(empInput.loanBalance ?? existing.loanBalance ?? 0),
      monthlyLoanDeduction: roundMoney(
        empInput.monthlyLoanDeduction ?? existing.monthlyLoanDeduction ?? 0
      ),
      active: empInput.active !== false
    };

    state.employees[empId] = emp;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'hr:upsert_employee',
      empId,
      `حفظ بيانات الموظف (${emp.name}) براتب أساسي ${emp.baseSalary}`,
      emp,
      emp.branch_id
    );

    return { ok: true, organization_id: cleanOrg, employee: emp };
  }

  function issueEmployeeLoan(orgId = 'default-org', loanInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const empId = String(loanInput.empId || '').trim();
    const emp = state.employees[empId];
    if (!emp) {
      return { ok: false, error: `الموظف غير موجود: ${empId}` };
    }

    const amount = roundMoney(loanInput.amount || 0);
    if (amount <= 0) {
      return { ok: false, error: 'مبلغ السلفة يجب أن يكون أكبر من صفر.' };
    }

    const periodKey = String(
      loanInput.periodKey || new Date().toISOString().slice(0, 7)
    ).trim();
    const installment = roundMoney(
      loanInput.monthlyDeduction ?? (emp.monthlyLoanDeduction || Math.min(amount, roundMoney(amount / 3)))
    );

    const cashAccount = String(loanInput.cashAccount || '1011').trim();
    const loanReceivableAcc = String(loanInput.loanAccount || '1022').trim();
    const ref = String(loanInput.reference || `LOAN-${empId}-${Date.now().toString().slice(-5)}`).trim();

    if (global.GC_GENERAL_LEDGER?.postJournalEntry) {
      const posting = global.GC_GENERAL_LEDGER.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: emp.branch_id,
        reference: ref,
        eventType: 'employee_loan',
        idempotencyKey: loanInput.idempotencyKey || `idem-loan-${cleanOrg}-${ref}`,
        memo: `صرف سلفة للموظف ${emp.name} (${empId})`,
        lines: [
          { accountCode: loanReceivableAcc, debit: amount, credit: 0, memo: `سلفة موظف ${emp.name}` },
          { accountCode: cashAccount, debit: 0, credit: amount, memo: 'صرف السلفة نقداً/بنكياً' }
        ]
      });
      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
    }

    emp.loanBalance = roundMoney(emp.loanBalance + amount);
    emp.monthlyLoanDeduction = installment;
    state.employees[empId] = emp;

    const rec = {
      id: `HRR-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      type: 'loan',
      empId,
      periodKey,
      amount,
      installment,
      reference: ref,
      createdAt: new Date().toISOString()
    };
    state.records.push(rec);
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'hr:loan_issued',
      ref,
      `صرف سلفة ${amount} للموظف ${emp.name} (رصيد السلفة: ${emp.loanBalance})`,
      rec,
      emp.branch_id
    );

    return { ok: true, organization_id: cleanOrg, employee: emp, record: rec };
  }

  // ===========================================================================
  // 2. الإجازات والعمل الإضافي والغياب
  // ===========================================================================
  function recordLeave(orgId = 'default-org', leaveInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const empId = String(leaveInput.empId || '').trim();
    const emp = state.employees[empId];
    if (!emp) return { ok: false, error: `الموظف غير موجود: ${empId}` };

    const days = Number(leaveInput.days || 1);
    const paid = leaveInput.paid !== false;
    const periodKey = String(leaveInput.periodKey || new Date().toISOString().slice(0, 7)).trim();

    const rec = {
      id: `HRR-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      type: 'leave',
      empId,
      periodKey,
      days,
      paid,
      reason: String(leaveInput.reason || 'إجازة').trim(),
      createdAt: new Date().toISOString()
    };
    state.records.push(rec);
    saveState(cleanOrg, state);
    return { ok: true, organization_id: cleanOrg, record: rec };
  }

  function recordOvertime(orgId = 'default-org', otInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const empId = String(otInput.empId || '').trim();
    const emp = state.employees[empId];
    if (!emp) return { ok: false, error: `الموظف غير موجود: ${empId}` };

    const hours = Number(otInput.hours || 0);
    const multiplier = Number(otInput.multiplier || 1.5);
    const periodKey = String(otInput.periodKey || new Date().toISOString().slice(0, 7)).trim();

    // احتساب أجر الساعة على أساس 30 يوماً × 8 ساعات = 240 ساعة شهرياً
    const hourlyRate = emp.baseSalary / 240;
    const amount = roundMoney(hours * hourlyRate * multiplier);

    const rec = {
      id: `HRR-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      type: 'overtime',
      empId,
      periodKey,
      hours,
      multiplier,
      amount,
      createdAt: new Date().toISOString()
    };
    state.records.push(rec);
    saveState(cleanOrg, state);
    return { ok: true, organization_id: cleanOrg, record: rec };
  }

  function recordAbsence(orgId = 'default-org', absInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const empId = String(absInput.empId || '').trim();
    const emp = state.employees[empId];
    if (!emp) return { ok: false, error: `الموظف غير موجود: ${empId}` };

    const days = Number(absInput.days || 1);
    const periodKey = String(absInput.periodKey || new Date().toISOString().slice(0, 7)).trim();
    const dailyRate = emp.baseSalary / 30;
    const deductionAmount = roundMoney(days * dailyRate);

    const rec = {
      id: `HRR-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      type: 'absence',
      empId,
      periodKey,
      days,
      deductionAmount,
      reason: String(absInput.reason || 'غياب').trim(),
      createdAt: new Date().toISOString()
    };
    state.records.push(rec);
    saveState(cleanOrg, state);
    return { ok: true, organization_id: cleanOrg, record: rec };
  }

  // ===========================================================================
  // 3. مسير الرواتب الآلي وترحيل الاستحقاق والصرف
  // ===========================================================================
  function generatePayrollRun(orgId = 'default-org', periodKey = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const period = String(periodKey || new Date().toISOString().slice(0, 7)).trim();

    if (!/^\d{4}-\d{2}$/.test(period)) {
      return { ok: false, error: 'صيغة الشهر يجب أن تكون YYYY-MM مثل 2026-12.' };
    }

    const activeEmployees = Object.values(state.employees || {}).filter((e) => e && e.active !== false);
    const payslips = [];

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNetPayable = 0;

    for (const emp of activeEmployees) {
      const empRecords = (state.records || []).filter(
        (r) => r.empId === emp.empId && r.periodKey === period
      );

      const overtimeAmount = roundMoney(
        empRecords
          .filter((r) => r.type === 'overtime')
          .reduce((s, r) => s + Number(r.amount || 0), 0)
      );

      const unpaidLeaveDays = empRecords
        .filter((r) => r.type === 'leave' && r.paid === false)
        .reduce((s, r) => s + Number(r.days || 0), 0);
      const unpaidLeaveDeduction = roundMoney(unpaidLeaveDays * (emp.baseSalary / 30));

      const absenceDeduction = roundMoney(
        empRecords
          .filter((r) => r.type === 'absence')
          .reduce((s, r) => s + Number(r.deductionAmount || 0), 0)
      );

      const loanDeduction = roundMoney(
        Math.min(Number(emp.loanBalance || 0), Number(emp.monthlyLoanDeduction || 0))
      );

      const grossSalary = roundMoney(emp.baseSalary + emp.allowances + overtimeAmount);
      const deductions = roundMoney(unpaidLeaveDeduction + absenceDeduction + loanDeduction);
      const netSalary = roundMoney(Math.max(0, grossSalary - deductions));

      totalGross = roundMoney(totalGross + grossSalary);
      totalDeductions = roundMoney(totalDeductions + deductions);
      totalNetPayable = roundMoney(totalNetPayable + netSalary);

      payslips.push({
        empId: emp.empId,
        name: emp.name,
        baseSalary: emp.baseSalary,
        allowances: emp.allowances,
        overtimeAmount,
        unpaidLeaveDeduction,
        absenceDeduction,
        loanDeduction,
        grossSalary,
        deductions,
        netSalary
      });
    }

    const existingRun = state.payrollRuns[period];
    const run = {
      periodKey: period,
      organization_id: cleanOrg,
      status: existingRun?.disbursed ? 'disbursed' : 'generated',
      disbursed: Boolean(existingRun?.disbursed),
      disbursementEntryId: existingRun?.disbursementEntryId || null,
      totalGross,
      totalDeductions,
      totalNetPayable,
      payslips,
      generatedAt: new Date().toISOString()
    };

    state.payrollRuns[period] = run;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'payroll:generated',
      period,
      `توليد مسير رواتب ${period} بإجمالي مستحق ${totalNetPayable} لـ ${payslips.length} موظف`,
      { periodKey: period, totalGross, totalDeductions, totalNetPayable }
    );

    return { ok: true, organization_id: cleanOrg, payrollRun: run };
  }

  function disbursePayrollRun(orgId = 'default-org', periodKey = '', cashAccount = '1011') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const period = String(periodKey || new Date().toISOString().slice(0, 7)).trim();

    let run = state.payrollRuns[period];
    if (!run) {
      const gen = generatePayrollRun(cleanOrg, period);
      if (!gen.ok) return gen;
      run = gen.payrollRun;
    }

    if (run.disbursed) {
      return { ok: false, error: `تم صرف مسير رواتب الشهر (${period}) مسبقاً.` };
    }

    if (run.totalNetPayable <= 0) {
      return { ok: false, error: 'صافي الرواتب المستحقة للصرف يساوي صفر.' };
    }

    const ref = `PAYROLL-${period}`;
    const gl = global.GC_GENERAL_LEDGER;
    let posting = { ok: true, entry: null };

    if (gl?.postJournalEntry) {
      // قيد صرف الرواتب من الحساب 5110 (رواتب وأجور) مقابل الصندوق/البنك
      posting = gl.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: 'main-branch',
        reference: ref,
        eventType: 'payroll_disbursement',
        idempotencyKey: `idem-payroll-${cleanOrg}-${period}`,
        memo: `صرف رواتب شهر ${period}`,
        lines: [
          { accountCode: '5110', debit: run.totalNetPayable, credit: 0, memo: `رواتب وأجور شهر ${period}` },
          { accountCode: String(cashAccount || '1011').trim(), debit: 0, credit: run.totalNetPayable, memo: `صرف رواتب شهر ${period}` }
        ]
      });
      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
    }

    // خصم أقساط السلف المستقطعة من أرصدة الموظفين
    for (const slip of run.payslips || []) {
      const emp = state.employees[slip.empId];
      if (emp && slip.loanDeduction > 0) {
        emp.loanBalance = roundMoney(Math.max(0, Number(emp.loanBalance || 0) - slip.loanDeduction));
        state.employees[slip.empId] = emp;
      }
    }

    run.disbursed = true;
    run.status = 'disbursed';
    run.disbursedAt = new Date().toISOString();
    run.disbursementEntryId = posting?.entry?.id || null;
    state.payrollRuns[period] = run;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'payroll:disbursed',
      ref,
      `صرف مسير رواتب ${period} بقيمة ${run.totalNetPayable} وترحيل القيد المحاسبي`,
      { periodKey: period, totalNetPayable: run.totalNetPayable, entryId: run.disbursementEntryId }
    );

    return { ok: true, organization_id: cleanOrg, payrollRun: run, posting };
  }

  global.GC_HR_PAYROLL_ENGINE = {
    HR_STORAGE_PREFIX,
    normalizeOrgId,
    loadState,
    resetHrPayrollState,
    upsertEmployee,
    issueEmployeeLoan,
    recordLeave,
    recordOvertime,
    recordAbsence,
    generatePayrollRun,
    disbursePayrollRun
  };
})(window);
