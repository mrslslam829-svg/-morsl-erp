/**
 * اسم الملف: parties-vouchers.js
 * المسار: /storage/emulated/0/morsl_erp/parties-vouchers.js
 * الوصف: وحدة إدارة الأطراف (عملاء/موردون)، سندات القبض والصرف، وكشف الحساب
 */

function gcMakeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function gcAssertClient(supabase) {
  if (!supabase || typeof supabase.from !== 'function' || typeof supabase.rpc !== 'function') {
    throw new Error('عميل Supabase غير مهيأ أو غير متصل');
  }
}

function gcLocalFallbackStore() {
  if (typeof window === 'undefined') return null;
  const gc = (window.GC_ERP = window.GC_ERP || {});
  gc.db = gc.db || {};
  gc.db.parties = gc.db.parties || [];
  gc.db.vouchers = gc.db.vouchers || [];
  return gc;
}

/**
 * إضافة عميل أو مورد جديد (customer | supplier | both)
 */
async function createParty(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const partyType = String(input.partyType || 'customer').trim();
  const code = String(input.code || '').trim();
  const name = String(input.name || '').trim();

  if (!organizationId) {
    throw new Error('معرّف الشركة (organizationId) مطلوب');
  }
  if (!['customer', 'supplier', 'both'].includes(partyType)) {
    throw new Error('نوع الطرف يجب أن يكون customer أو supplier أو both');
  }
  if (!code || !name) {
    throw new Error('كود الطرف واسمه مطلوبان');
  }

  const openingBalance = Number(input.openingBalance);
  const cleanOpening = Number.isFinite(openingBalance) ? Number(openingBalance.toFixed(2)) : 0;

  const creditLimit = Number(input.creditLimit);
  const cleanCreditLimit = Number.isFinite(creditLimit) && creditLimit > 0
    ? Number(creditLimit.toFixed(2))
    : 0;

  const payload = {
    organization_id: organizationId,
    party_type: partyType,
    code: code,
    name: name,
    phone: String(input.phone || '').trim(),
    email: String(input.email || '').trim().toLowerCase(),
    tax_number: String(input.taxNumber || '').trim(),
    credit_limit: cleanCreditLimit,
    opening_balance: cleanOpening,
    current_balance: cleanOpening
  };

  if (!supabase || typeof supabase.from !== 'function') {
    const gc = gcLocalFallbackStore();
    const record = Object.assign({ id: gcMakeUuid(), created_at: new Date().toISOString() }, payload);
    gc.db.parties.unshift(record);
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return record;
  }

  const { data, error } = await supabase
    .from('parties')
    .insert(payload)
    .select()
    .single();

  if (error) {
    throw new Error('تعذر إضافة الطرف: ' + error.message);
  }

  return data;
}

/**
 * جلب قائمة العملاء أو الموردين أو جميع الأطراف للشركة
 */
async function listParties(supabase, organizationId, partyType = null) {
  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }

  if (!supabase || typeof supabase.from !== 'function') {
    const gc = gcLocalFallbackStore();
    const list = (gc.db.parties || []).filter((p) => p.organization_id === organizationId || !p.organization_id);
    if (partyType && ['customer', 'supplier', 'both'].includes(partyType)) {
      return list.filter((p) => p.party_type === partyType);
    }
    return list;
  }

  let query = supabase
    .from('parties')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false });

  if (partyType && ['customer', 'supplier', 'both'].includes(partyType)) {
    query = query.eq('party_type', partyType);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error('تعذر جلب قائمة الأطراف: ' + error.message);
  }

  return data || [];
}

/**
 * ترحيل سند قبض أو صرف (receipt | payment) مع قيد محاسبي مزدوج ومنع التكرار
 */
async function postVoucher(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const voucherType = String(input.voucherType || '').trim();
  const amount = Number(input.amount);
  const fxRate = input.fxRate === undefined ? 1 : Number(input.fxRate);

  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }
  if (!['receipt', 'payment'].includes(voucherType)) {
    throw new Error('نوع السند يجب أن يكون receipt (قبض) أو payment (صرف)');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('مبلغ السند يجب أن يكون أكبر من صفر');
  }
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    throw new Error('سعر الصرف يجب أن يكون أكبر من صفر');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcMakeUuid(),
    p_organization_id: organizationId,
    p_voucher_type: voucherType,
    p_party_id: input.partyId || null,
    p_amount: amount,
    p_branch: String(input.branch || 'الفرع الرئيسي').trim(),
    p_cash_account: String(input.cashAccount || '1010').trim(),
    p_counter_account: input.counterAccount ? String(input.counterAccount).trim() : null,
    p_currency: String(input.currency || 'SAR').trim(),
    p_fx_rate: fxRate,
    p_notes: String(input.notes || '').trim(),
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcLocalFallbackStore();
    const existing = (gc.db.vouchers || []).find((v) => v.idempotency_key === rpcParams.p_idempotency_key);
    if (existing) {
      return { status: 'idempotent_replay', voucher_id: existing.id };
    }
    const baseAmount = Number((amount * fxRate).toFixed(2));
    const voucherRec = {
      id: (gc.db.vouchers.length || 0) + 1,
      idempotency_key: rpcParams.p_idempotency_key,
      organization_id: organizationId,
      voucher_type: voucherType,
      party_id: rpcParams.p_party_id,
      branch: rpcParams.p_branch,
      amount,
      currency: rpcParams.p_currency,
      fx_rate: fxRate,
      notes: rpcParams.p_notes,
      created_at: new Date().toISOString()
    };
    gc.db.vouchers.push(voucherRec);
    const party = (gc.db.parties || []).find((p) => p.id === rpcParams.p_party_id);
    if (party) {
      party.current_balance = Number(
        (
          Number(party.current_balance || 0) +
          (voucherType === 'receipt' ? -baseAmount : baseAmount)
        ).toFixed(2)
      );
    }
    if (typeof gc.postBalancedJournal === 'function') {
      const isReceipt = voucherType === 'receipt';
      gc.postBalancedJournal({
        description: rpcParams.p_notes || (isReceipt ? 'سند قبض' : 'سند صرف'),
        branch: rpcParams.p_branch,
        currency: rpcParams.p_currency,
        fxRate,
        lines: isReceipt
          ? [
              { account: 'الصندوق', debit: baseAmount, credit: 0, party: party ? party.name : '' },
              { account: 'العملاء', debit: 0, credit: baseAmount, party: party ? party.name : '' }
            ]
          : [
              { account: 'الموردون', debit: baseAmount, credit: 0, party: party ? party.name : '' },
              { account: 'الصندوق', debit: 0, credit: baseAmount, party: party ? party.name : '' }
            ]
      });
    }
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return { status: 'created', voucher_id: voucherRec.id, base_amount: baseAmount };
  }

  const { data, error } = await supabase.rpc('post_voucher_atomic', rpcParams);
  if (error) {
    throw new Error('تعذر ترحيل السند: ' + error.message);
  }

  return data;
}

/**
 * استخراج كشف حساب تفصيلي لعميل أو مورد
 */
async function getPartyStatement(supabase, organizationId, partyId) {
  if (!organizationId || !partyId) {
    throw new Error('معرّف الشركة ومعرّف الطرف مطلوبان');
  }

  if (!supabase || typeof supabase.from !== 'function') {
    const gc = gcLocalFallbackStore();
    const party = (gc.db.parties || []).find((p) => p.id === partyId);
    if (!party) throw new Error('الطرف غير موجود محلياً');
    const vouchers = (gc.db.vouchers || []).filter((v) => v.party_id === partyId);
    const openingBalance = Number(party.opening_balance || 0);
    let runningBalance = openingBalance;
    const rows = vouchers.map((v) => {
      const baseVal = Number((Number(v.amount || 0) * Number(v.fx_rate || 1)).toFixed(2));
      runningBalance = Number(
        (runningBalance + (v.voucher_type === 'receipt' ? -baseVal : baseVal)).toFixed(2)
      );
      return {
        id: v.id,
        date: v.created_at,
        type: v.voucher_type,
        branch: v.branch,
        amount: Number(v.amount || 0),
        currency: v.currency,
        fxRate: Number(v.fx_rate || 1),
        baseAmount: baseVal,
        notes: v.notes || '',
        runningBalance
      };
    });
    return {
      party,
      openingBalance,
      currentBalance: Number(party.current_balance || runningBalance),
      movementsCount: rows.length,
      movements: rows
    };
  }

  const { data: party, error: partyError } = await supabase
    .from('parties')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', partyId)
    .single();

  if (partyError) {
    throw new Error('تعذر جلب بيانات الطرف: ' + partyError.message);
  }

  const { data: vouchers, error: voucherError } = await supabase
    .from('vouchers')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('party_id', partyId)
    .order('created_at', { ascending: true });

  if (voucherError) {
    throw new Error('تعذر جلب حركات السندات: ' + voucherError.message);
  }

  const openingBalance = Number(party.opening_balance || 0);
  const currentBalance = Number(party.current_balance || 0);

  let runningBalance = openingBalance;
  const rows = (vouchers || []).map((v) => {
    const baseVal = Number((Number(v.amount || 0) * Number(v.fx_rate || 1)).toFixed(2));
    if (v.voucher_type === 'receipt') {
      runningBalance = Number((runningBalance - baseVal).toFixed(2));
    } else if (v.voucher_type === 'payment') {
      runningBalance = Number((runningBalance + baseVal).toFixed(2));
    }
    return {
      id: v.id,
      date: v.created_at,
      type: v.voucher_type,
      branch: v.branch,
      amount: Number(v.amount || 0),
      currency: v.currency,
      fxRate: Number(v.fx_rate || 1),
      baseAmount: baseVal,
      notes: v.notes || '',
      runningBalance: runningBalance
    };
  });

  return {
    party: party,
    openingBalance: openingBalance,
    currentBalance: currentBalance,
    movementsCount: rows.length,
    movements: rows
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    gcMakeUuid,
    createParty,
    listParties,
    postVoucher,
    getPartyStatement
  };
}

if (typeof window !== 'undefined') {
  window.GC_PARTIES_VOUCHERS = {
    gcMakeUuid,
    createParty,
    listParties,
    postVoucher,
    getPartyStatement
  };
}
