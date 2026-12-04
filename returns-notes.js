/**
 * اسم الملف: returns-notes.js
 * المسار: /storage/emulated/0/morsl_erp/returns-notes.js
 * الوصف: وحدة المرتجعات والإشعارات الدائنة والمدينة (Credit / Debit Notes)
 */

function gcRetUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function gcAssertRetClient(supabase) {
  if (!supabase || typeof supabase.from !== 'function' || typeof supabase.rpc !== 'function') {
    throw new Error('عميل Supabase غير مهيأ أو غير متصل');
  }
}

function gcRetLocalStore() {
  if (typeof window === 'undefined') return null;
  const gc = (window.GC_ERP = window.GC_ERP || {});
  gc.db = gc.db || {};
  gc.db.invoices = gc.db.invoices || [];
  gc.db.items = gc.db.items || [];
  gc.db.salesReturns = gc.db.salesReturns || [];
  gc.db.purchaseReturns = gc.db.purchaseReturns || [];
  return gc;
}

/**
 * ترحيل مرتجع مبيعات / إشعار دائن (Credit Note) مرتبط بفاتورة المبيعات الأصلية
 */
async function postSalesReturn(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const originalInvoiceId = Number(input.originalInvoiceId);
  const returnQty = Number(input.returnQty);

  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }
  if (!Number.isInteger(originalInvoiceId) || originalInvoiceId <= 0) {
    throw new Error('رقم فاتورة المبيعات الأصلية غير صالح');
  }
  if (!Number.isFinite(returnQty) || returnQty <= 0) {
    throw new Error('كمية المرتجع يجب أن تكون أكبر من صفر');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcRetUuid(),
    p_organization_id: organizationId,
    p_original_invoice_id: originalInvoiceId,
    p_return_qty: returnQty,
    p_reason: String(input.reason || 'مرتجع مبيعات').trim(),
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcRetLocalStore();
    const orig = (gc.db.invoices || []).find(
      (inv) => Number(inv.id) === originalInvoiceId && inv.type !== 'purchase'
    );
    if (!orig) {
      throw new Error(`فاتورة المبيعات الأصلية #${originalInvoiceId} غير موجودة محلياً`);
    }
    const returnedSoFar = (gc.db.salesReturns || [])
      .filter((r) => Number(r.original_invoice_id) === originalInvoiceId)
      .reduce((sum, r) => sum + Number(r.return_qty || 0), 0);
    const origQty = Number(orig.qty || 1);
    if (returnedSoFar + returnQty > origQty) {
      throw new Error(
        `كمية المرتجع (${returnQty}) تتجاوز الكمية المتاحة في الفاتورة الأصلية #${originalInvoiceId}`
      );
    }

    const origGross = Number(orig.grossBase ?? orig.total ?? 0);
    const origTax = Number(orig.taxBase ?? orig.vatAmount ?? 0);
    const origTaxPct = Number(orig.taxPct ?? orig.vatPct ?? 0);
    const unitNet = (origGross - origTax) / Math.max(1, origQty);
    const netBase = Number((returnQty * unitNet).toFixed(2));
    const taxBase = Number((netBase * (origTaxPct / 100)).toFixed(2));
    const grossBase = Number((netBase + taxBase).toFixed(2));

    const item = (gc.db.items || []).find(
      (it) => it.sku === orig.sku || it.name === orig.itemName || it.name === orig.sku
    );
    if (item) {
      const cur = Number((item.qty ?? item.qtyOnHand) || 0);
      item.qty = Number((cur + returnQty).toFixed(2));
      item.qtyOnHand = item.qty;
    }

    const retRec = {
      id: (gc.db.salesReturns.length || 0) + 1,
      idempotency_key: rpcParams.p_idempotency_key,
      organization_id: organizationId,
      original_invoice_id: originalInvoiceId,
      item_sku: orig.sku || orig.itemName || '',
      return_qty: returnQty,
      net_base: netBase,
      tax_base: taxBase,
      gross_base: grossBase,
      reason: rpcParams.p_reason,
      created_at: new Date().toISOString()
    };
    gc.db.salesReturns.unshift(retRec);

    if (typeof gc.postBalancedJournal === 'function' && grossBase > 0) {
      const lines = [
        { account: 'المبيعات', debit: netBase, credit: 0, party: orig.party || orig.customer || '', note: rpcParams.p_reason },
        { account: 'الصندوق', debit: 0, credit: grossBase, party: orig.party || orig.customer || '', note: rpcParams.p_reason }
      ];
      if (taxBase > 0) {
        lines.splice(1, 0, {
          account: 'ضريبة القيمة المضافة',
          debit: taxBase,
          credit: 0,
          party: orig.party || orig.customer || '',
          note: 'عكس ضريبة مرتجع مبيعات'
        });
      }
      gc.postBalancedJournal({
        description: `إشعار دائن / مرتجع مبيعات #${retRec.id} للفاتورة #${originalInvoiceId}`,
        branch: orig.branch || 'الفرع الرئيسي',
        lines
      });
    }
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return { status: 'created', return_id: retRec.id, gross_base: grossBase };
  }

  const { data, error } = await supabase.rpc('post_sales_return_credit_note', rpcParams);
  if (error) {
    throw new Error('تعذر ترحيل مرتجع المبيعات: ' + error.message);
  }

  return data;
}

/**
 * ترحيل مرتجع مشتريات / إشعار مدين (Debit Note) مرتبط بفاتورة المشتريات الأصلية
 */
async function postPurchaseReturn(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const originalInvoiceId = Number(input.originalInvoiceId);
  const returnQty = Number(input.returnQty);

  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }
  if (!Number.isInteger(originalInvoiceId) || originalInvoiceId <= 0) {
    throw new Error('رقم فاتورة المشتريات الأصلية غير صالح');
  }
  if (!Number.isFinite(returnQty) || returnQty <= 0) {
    throw new Error('كمية المرتجع يجب أن تكون أكبر من صفر');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcRetUuid(),
    p_organization_id: organizationId,
    p_original_invoice_id: originalInvoiceId,
    p_return_qty: returnQty,
    p_reason: String(input.reason || 'مرتجع مشتريات').trim(),
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcRetLocalStore();
    const orig = (gc.db.invoices || []).find(
      (inv) => Number(inv.id) === originalInvoiceId && inv.type === 'purchase'
    );
    if (!orig) {
      throw new Error(`فاتورة المشتريات الأصلية #${originalInvoiceId} غير موجودة محلياً`);
    }
    const returnedSoFar = (gc.db.purchaseReturns || [])
      .filter((r) => Number(r.original_invoice_id) === originalInvoiceId)
      .reduce((sum, r) => sum + Number(r.return_qty || 0), 0);
    const origQty = Number(orig.qty || 1);
    if (returnedSoFar + returnQty > origQty) {
      throw new Error(
        `كمية المرتجع (${returnQty}) تتجاوز الكمية المتاحة في الفاتورة الأصلية #${originalInvoiceId}`
      );
    }

    const origGross = Number(orig.grossBase ?? orig.total ?? 0);
    const origTax = Number(orig.taxBase ?? orig.vatAmount ?? 0);
    const origTaxPct = Number(orig.taxPct ?? orig.vatPct ?? 0);
    const unitNet = (origGross - origTax) / Math.max(1, origQty);
    const netBase = Number((returnQty * unitNet).toFixed(2));
    const taxBase = Number((netBase * (origTaxPct / 100)).toFixed(2));
    const grossBase = Number((netBase + taxBase).toFixed(2));

    const item = (gc.db.items || []).find(
      (it) => it.sku === orig.sku || it.name === orig.itemName || it.name === orig.sku
    );
    if (item) {
      const cur = Number((item.qty ?? item.qtyOnHand) || 0);
      if (cur < returnQty) {
        throw new Error('الرصيد المخزني الحالي غير كافٍ لإتمام المرتجع');
      }
      item.qty = Number((cur - returnQty).toFixed(2));
      item.qtyOnHand = item.qty;
    }

    const retRec = {
      id: (gc.db.purchaseReturns.length || 0) + 1,
      idempotency_key: rpcParams.p_idempotency_key,
      organization_id: organizationId,
      original_invoice_id: originalInvoiceId,
      item_sku: orig.sku || orig.itemName || '',
      return_qty: returnQty,
      net_base: netBase,
      tax_base: taxBase,
      gross_base: grossBase,
      reason: rpcParams.p_reason,
      created_at: new Date().toISOString()
    };
    gc.db.purchaseReturns.unshift(retRec);

    if (typeof gc.postBalancedJournal === 'function' && grossBase > 0) {
      const lines = [
        { account: 'الصندوق', debit: grossBase, credit: 0, party: orig.party || orig.supplier || '', note: rpcParams.p_reason },
        { account: 'المخزون', debit: 0, credit: netBase, party: orig.party || orig.supplier || '', note: rpcParams.p_reason }
      ];
      if (taxBase > 0) {
        lines.push({
          account: 'ضريبة القيمة المضافة',
          debit: 0,
          credit: taxBase,
          party: orig.party || orig.supplier || '',
          note: 'عكس ضريبة مرتجع مشتريات'
        });
      }
      gc.postBalancedJournal({
        description: `إشعار مدين / مرتجع مشتريات #${retRec.id} للفاتورة #${originalInvoiceId}`,
        branch: orig.branch || 'الفرع الرئيسي',
        lines
      });
    }
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return { status: 'created', return_id: retRec.id, gross_base: grossBase };
  }

  const { data, error } = await supabase.rpc('post_purchase_return_debit_note', rpcParams);
  if (error) {
    throw new Error('تعذر ترحيل مرتجع المشتريات: ' + error.message);
  }

  return data;
}

/**
 * جلب سجل مرتجعات المبيعات والمشتريات للشركة
 */
async function listReturnsHistory(supabase, organizationId) {
  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }

  if (!supabase || typeof supabase.from !== 'function') {
    const gc = gcRetLocalStore();
    return {
      salesReturns: gc.db.salesReturns || [],
      purchaseReturns: gc.db.purchaseReturns || []
    };
  }

  const salesRes = await supabase
    .from('sales_returns')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false });

  if (salesRes.error) {
    throw new Error('تعذر جلب مرتجعات المبيعات: ' + salesRes.error.message);
  }

  const purchaseRes = await supabase
    .from('purchase_returns')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false });

  if (purchaseRes.error) {
    throw new Error('تعذر جلب مرتجعات المشتريات: ' + purchaseRes.error.message);
  }

  return {
    salesReturns: salesRes.data || [],
    purchaseReturns: purchaseRes.data || []
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    gcRetUuid,
    postSalesReturn,
    postPurchaseReturn,
    listReturnsHistory
  };
}

if (typeof window !== 'undefined') {
  window.GC_RETURNS_NOTES = {
    gcRetUuid,
    postSalesReturn,
    postPurchaseReturn,
    listReturnsHistory
  };
}
