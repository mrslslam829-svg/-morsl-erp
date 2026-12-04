/**
 * اسم الملف: gl-engine.js
 * المسار: /storage/emulated/0/morsl_erp/gl-engine.js
 * الوصف: وحدة شجرة الحسابات والقيود اليدوية والتلقائية وميزان المراجعة (GL Engine)
 */

const CHART_OF_ACCOUNTS = [
  // الأصول (Assets)
  { code: '1010', nameAr: 'الصندوق والبنك', nameEn: 'Cash & Bank', type: 'asset', normalBalance: 'debit' },
  { code: '1120', nameAr: 'ذمم العملاء (المدينون)', nameEn: 'Accounts Receivable', type: 'asset', normalBalance: 'debit' },
  { code: '1200', nameAr: 'المخزون السلعي', nameEn: 'Inventory', type: 'asset', normalBalance: 'debit' },

  // الخصوم (Liabilities)
  { code: '2010', nameAr: 'ذمم الموردين (الدائنون)', nameEn: 'Accounts Payable', type: 'liability', normalBalance: 'credit' },
  { code: '2150', nameAr: 'ضريبة القيمة المضافة', nameEn: 'VAT Payable / Input', type: 'liability', normalBalance: 'credit' },

  // حقوق الملكية (Equity)
  { code: '3010', nameAr: 'رأس المال والأرباح المبقاة', nameEn: 'Capital & Retained Earnings', type: 'equity', normalBalance: 'credit' },

  // الإيرادات (Revenue)
  { code: '4010', nameAr: 'إيرادات المبيعات', nameEn: 'Sales Revenue', type: 'revenue', normalBalance: 'credit' },

  // المصروفات (Expenses)
  { code: '5010', nameAr: 'تكلفة البضاعة المباعة / الفائض والعجز', nameEn: 'COGS & Stock Variance', type: 'expense', normalBalance: 'debit' },
  { code: '5110', nameAr: 'مصروف الرواتب والأجور', nameEn: 'Salaries & Wages', type: 'expense', normalBalance: 'debit' },
  { code: '5120', nameAr: 'مصروف الإيجار', nameEn: 'Rent Expense', type: 'expense', normalBalance: 'debit' },
  { code: '5130', nameAr: 'مصروف الكهرباء والخدمات', nameEn: 'Utilities Expense', type: 'expense', normalBalance: 'debit' },
  { code: '5190', nameAr: 'مصروفات تشغيلية متنوعة', nameEn: 'General Operating Expense', type: 'expense', normalBalance: 'debit' }
];

function gcGlUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function gcAssertGlClient(supabase) {
  if (!supabase || typeof supabase.from !== 'function' || typeof supabase.rpc !== 'function') {
    throw new Error('عميل Supabase غير مهيأ أو غير متصل');
  }
}

function gcGlLocalStore() {
  if (typeof window === 'undefined') return null;
  const gc = (window.GC_ERP = window.GC_ERP || {});
  gc.db = gc.db || {};
  gc.db.journals = gc.db.journals || [];
  return gc;
}

function getAccountInfo(code) {
  const clean = String(code || '').trim();
  return CHART_OF_ACCOUNTS.find(function (acc) {
    return acc.code === clean;
  }) || null;
}

/**
 * ترحيل قيد يومي يدوي (مثل الرواتب، الإيجار، الكهرباء) عبر الدالة الذرية في قاعدة البيانات
 */
async function postManualJournal(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const debitAccount = String(input.debitAccount || '').trim();
  const creditAccount = String(input.creditAccount || '').trim();
  const amount = Number(input.amount);
  const fxRate = input.fxRate === undefined ? 1 : Number(input.fxRate);
  const description = String(input.description || '').trim();

  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }
  if (!debitAccount || !creditAccount) {
    throw new Error('حساب المدين وحساب الدائن مطلوبان');
  }
  if (debitAccount === creditAccount) {
    throw new Error('لا يمكن أن يكون حساب المدين مطابقًا لحساب الدائن');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('مبلغ القيد يجب أن يكون أكبر من صفر');
  }
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    throw new Error('سعر الصرف يجب أن يكون أكبر من صفر');
  }
  if (!description) {
    throw new Error('بيان القيد اليومي مطلوب');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcGlUuid(),
    p_organization_id: organizationId,
    p_debit_account: debitAccount,
    p_credit_account: creditAccount,
    p_amount: amount,
    p_description: description,
    p_branch: String(input.branch || 'الفرع الرئيسي').trim(),
    p_currency: String(input.currency || 'SAR').trim(),
    p_fx_rate: fxRate,
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcGlLocalStore();
    const baseAmt = Number((amount * fxRate).toFixed(2));
    const drInfo = getAccountInfo(debitAccount);
    const crInfo = getAccountInfo(creditAccount);
    if (gc && typeof gc.postBalancedJournal === 'function') {
      const j = gc.postBalancedJournal({
        description,
        branch: rpcParams.p_branch,
        currency: rpcParams.p_currency,
        fxRate,
        lines: [
          { account: drInfo ? drInfo.nameAr : debitAccount, debit: baseAmt, credit: 0, note: description },
          { account: crInfo ? crInfo.nameAr : creditAccount, debit: 0, credit: baseAmt, note: description }
        ]
      });
      if (typeof gc.saveDb === 'function') gc.saveDb();
      return { status: 'created', entry_id: j.journalNo, amount: baseAmt };
    }
    const localEntry = {
      id: (gc.db.journals.length || 0) + 1,
      idempotency_key: rpcParams.p_idempotency_key,
      organization_id: organizationId,
      branch: rpcParams.p_branch,
      description,
      debit_account: debitAccount,
      credit_account: creditAccount,
      amount: baseAmt,
      currency: rpcParams.p_currency,
      fx_rate: fxRate,
      created_at: new Date().toISOString()
    };
    gc.db.journals.unshift(localEntry);
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return { status: 'created', entry_id: localEntry.id, amount: baseAmt };
  }

  const { data, error } = await supabase.rpc('post_manual_journal_entry', rpcParams);
  if (error) {
    throw new Error('تعذر ترحيل القيد اليومي: ' + error.message);
  }

  return data;
}

/**
 * جلب القيود اليومية للشركة واحتساب أرصدة الحسابات (ميزان مراجعة)
 */
async function getJournalAndTrialBalance(supabase, organizationId) {
  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }

  let entries = [];
  if (!supabase || typeof supabase.from !== 'function') {
    const gc = gcGlLocalStore();
    entries = (gc.db.journals || []).map((j) => {
      if (j.debit_account && j.credit_account) return j;
      const lines = j.lines || [];
      const drLine = lines.find((l) => Number(l.debit || 0) > 0) || {};
      const crLine = lines.find((l) => Number(l.credit || 0) > 0) || {};
      const drAcc = CHART_OF_ACCOUNTS.find((a) => a.nameAr === drLine.account || a.code === drLine.accountCode);
      const crAcc = CHART_OF_ACCOUNTS.find((a) => a.nameAr === crLine.account || a.code === crLine.accountCode);
      return {
        id: j.id || j.journalNo,
        branch: j.branch || 'الفرع الرئيسي',
        description: j.description || '',
        debit_account: drAcc ? drAcc.code : drLine.accountCode || drLine.account || '',
        credit_account: crAcc ? crAcc.code : crLine.accountCode || crLine.account || '',
        amount: Number(j.totalDebit || drLine.debit || 0),
        currency: j.currency || 'SAR',
        fx_rate: Number(j.fxRate || 1),
        created_at: j.createdAt || new Date().toISOString()
      };
    });
  } else {
    const { data, error } = await supabase
      .from('journal_entries')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error('تعذر جلب القيود اليومية: ' + error.message);
    }
    entries = data || [];
  }

  const totalsByAccount = {};

  CHART_OF_ACCOUNTS.forEach(function (acc) {
    totalsByAccount[acc.code] = {
      code: acc.code,
      nameAr: acc.nameAr,
      nameEn: acc.nameEn,
      type: acc.type,
      normalBalance: acc.normalBalance,
      debit: 0,
      credit: 0,
      balance: 0
    };
  });

  entries.forEach(function (entry) {
    const amt = Number((Number(entry.amount || 0) * Number(entry.fx_rate || 1)).toFixed(2));
    const drCode = String(entry.debit_account || '').trim();
    const crCode = String(entry.credit_account || '').trim();

    if (totalsByAccount[drCode]) {
      totalsByAccount[drCode].debit = Number((totalsByAccount[drCode].debit + amt).toFixed(2));
    }
    if (totalsByAccount[crCode]) {
      totalsByAccount[crCode].credit = Number((totalsByAccount[crCode].credit + amt).toFixed(2));
    }
  });

  let totalDebit = 0;
  let totalCredit = 0;

  const trialBalance = Object.keys(totalsByAccount).map(function (code) {
    const row = totalsByAccount[code];
    row.balance =
      row.normalBalance === 'credit'
        ? Number((row.credit - row.debit).toFixed(2))
        : Number((row.debit - row.credit).toFixed(2));
    totalDebit = Number((totalDebit + row.debit).toFixed(2));
    totalCredit = Number((totalCredit + row.credit).toFixed(2));
    return row;
  });

  return {
    entries,
    trialBalance,
    totalDebit,
    totalCredit,
    balanced: Math.abs(totalDebit - totalCredit) <= 0.01
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CHART_OF_ACCOUNTS,
    getAccountInfo,
    postManualJournal,
    getJournalAndTrialBalance
  };
}

if (typeof window !== 'undefined') {
  window.GC_GL_ENGINE = {
    CHART_OF_ACCOUNTS,
    getAccountInfo,
    postManualJournal,
    getJournalAndTrialBalance
  };
}
