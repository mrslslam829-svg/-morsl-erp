/**
 * اسم الملف: inventory-purchases.js
 * المسار: /storage/emulated/0/morsl_erp/inventory-purchases.js
 * الوصف: وحدة دورة المشتريات والمخزون الكاملة
 * استلام مشتريات + متوسط التكلفة المرجح (WAC) + تحويل مخزني + تسويات جرد
 */

function gcInvUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function gcAssertInvClient(supabase) {
  if (!supabase || typeof supabase.from !== 'function' || typeof supabase.rpc !== 'function') {
    throw new Error('عميل Supabase غير مهيأ أو غير متصل');
  }
}

function gcInvLocalStore() {
  if (typeof window === 'undefined') return null;
  const gc = (window.GC_ERP = window.GC_ERP || {});
  gc.db = gc.db || {};
  gc.db.items = gc.db.items || [];
  gc.db.invoices = gc.db.invoices || [];
  gc.db.stockTransfers = gc.db.stockTransfers || [];
  gc.db.stockAdjustments = gc.db.stockAdjustments || [];
  return gc;
}

/**
 * استلام فاتورة مشتريات وتحديث المخزون ومتوسط التكلفة المرجح (WAC) تلقائيًا
 */
async function postPurchaseWac(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const itemSku = String(input.itemSku || '').trim();
  const qty = Number(input.qty);
  const unitCost = Number(input.unitCost);
  const fxRate = input.fxRate === undefined ? 1 : Number(input.fxRate);
  const taxPct = input.taxPct === undefined ? 15 : Number(input.taxPct);

  if (!organizationId || !itemSku) {
    throw new Error('معرّف الشركة وكود الصنف (SKU) مطلوبان');
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('الكمية المشتراة يجب أن تكون أكبر من صفر');
  }
  if (!Number.isFinite(unitCost) || unitCost < 0) {
    throw new Error('تكلفة الوحدة لا يمكن أن تكون سالبة');
  }
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    throw new Error('سعر الصرف يجب أن يكون أكبر من صفر');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcInvUuid(),
    p_organization_id: organizationId,
    p_branch: String(input.branch || 'الفرع الرئيسي').trim(),
    p_supplier: String(input.supplier || 'مورد عام').trim(),
    p_item_sku: itemSku,
    p_qty: qty,
    p_unit_cost: unitCost,
    p_currency: String(input.currency || 'SAR').trim(),
    p_fx_rate: fxRate,
    p_tax_pct: Math.max(0, taxPct),
    p_party_id: input.partyId || null,
    p_is_credit: Boolean(input.isCredit),
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcInvLocalStore();
    let item = (gc.db.items || []).find(
      (x) => String(x.sku || '').toLowerCase() === itemSku.toLowerCase() || String(x.name || '').toLowerCase() === itemSku.toLowerCase()
    );
    if (!item) {
      item = {
        id: 'ITM-' + Date.now(),
        sku: itemSku,
        name: input.itemName || itemSku,
        qty: 0,
        qtyOnHand: 0,
        avg_cost: 0,
        avgCost: 0,
        price: Number(input.salePrice || unitCost * 1.25 || 0),
        organization_id: organizationId
      };
      gc.db.items.push(item);
    }

    const netForeign = Number((qty * unitCost).toFixed(2));
    const taxForeign = Number((netForeign * (Math.max(0, taxPct) / 100)).toFixed(2));
    const netBase = Number((netForeign * fxRate).toFixed(2));
    const taxBase = Number((taxForeign * fxRate).toFixed(2));
    const grossBase = Number((netBase + taxBase).toFixed(2));

    const oldQty = Math.max(0, Number(item.qty ?? item.qtyOnHand ?? 0));
    const oldAvg = Number(item.avg_cost ?? item.avgCost ?? 0);
    const newQty = Number((oldQty + qty).toFixed(2));
    const newAvg = newQty > 0 ? Number((((oldQty * oldAvg) + netBase) / newQty).toFixed(4)) : Number((unitCost * fxRate).toFixed(4));

    item.qty = newQty;
    item.qtyOnHand = newQty;
    item.avg_cost = newAvg;
    item.avgCost = newAvg;

    if (typeof gc.postBalancedJournal === 'function') {
      const creditAcc = input.isCredit ? 'الموردون' : 'الصندوق';
      const lines = [
        { account: 'المخزون', debit: netBase, credit: 0, party: rpcParams.p_supplier, note: `مشتريات ${item.name}` },
        { account: creditAcc, debit: 0, credit: grossBase, party: rpcParams.p_supplier, note: `فاتورة مشتريات ${item.name}` }
      ];
      if (taxBase > 0) {
        lines.splice(1, 0, { account: 'ضريبة القيمة المضافة', debit: taxBase, credit: 0, party: rpcParams.p_supplier, note: 'ضريبة مشتريات' });
      }
      gc.postBalancedJournal({
        description: `مشتريات ${item.name} (${qty}) من ${rpcParams.p_supplier}`,
        branch: rpcParams.p_branch,
        currency: rpcParams.p_currency,
        fxRate,
        lines
      });
    }
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return {
      status: 'created',
      new_qty: newQty,
      new_avg_cost: newAvg,
      gross_base: grossBase
    };
  }

  const { data, error } = await supabase.rpc('post_purchase_invoice_wac_atomic', rpcParams);
  if (error) {
    throw new Error('تعذر ترحيل فاتورة المشتريات وتحديث WAC: ' + error.message);
  }

  return data;
}

/**
 * تنفيذ تحويل مخزني بين فرعين
 */
async function postStockTransfer(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const itemSku = String(input.itemSku || '').trim();
  const fromBranch = String(input.fromBranch || '').trim();
  const toBranch = String(input.toBranch || '').trim();
  const qty = Number(input.qty);

  if (!organizationId || !itemSku || !fromBranch || !toBranch) {
    throw new Error('معرّف الشركة، الصنف، فرع الإرسال، وفرع الاستلام مطلوبة');
  }
  if (fromBranch === toBranch) {
    throw new Error('يجب أن يختلف فرع الإرسال عن فرع الاستلام');
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('كمية التحويل يجب أن تكون أكبر من صفر');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcInvUuid(),
    p_organization_id: organizationId,
    p_item_sku: itemSku,
    p_from_branch: fromBranch,
    p_to_branch: toBranch,
    p_qty: qty,
    p_notes: String(input.notes || '').trim(),
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcInvLocalStore();
    const item = (gc.db.items || []).find(
      (x) => String(x.sku || '').toLowerCase() === itemSku.toLowerCase() || String(x.name || '').toLowerCase() === itemSku.toLowerCase()
    );
    const curQty = Number((item && (item.qty ?? item.qtyOnHand)) || 0);
    if (!item || curQty < qty) {
      throw new Error('الكمية المطلوب تحويلها غير متاحة أو غير صالحة');
    }
    const cost = Number((item.avg_cost ?? item.avgCost ?? item.price) || 0);
    const val = Number((qty * cost).toFixed(2));
    const rec = {
      id: (gc.db.stockTransfers.length || 0) + 1,
      idempotency_key: rpcParams.p_idempotency_key,
      organization_id: organizationId,
      item_sku: item.sku || itemSku,
      from_branch: fromBranch,
      to_branch: toBranch,
      qty,
      unit_cost: cost,
      value: val,
      notes: rpcParams.p_notes,
      created_at: new Date().toISOString()
    };
    gc.db.stockTransfers.unshift(rec);
    if (typeof gc.addAuditLog === 'function') {
      gc.addAuditLog('STOCK_TRANSFER', 'stock_transfers', String(rec.id), null, rec);
    }
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return { status: 'created', transfer_id: rec.id, value: val };
  }

  const { data, error } = await supabase.rpc('post_stock_transfer_atomic', rpcParams);
  if (error) {
    throw new Error('تعذر تنفيذ التحويل المخزني: ' + error.message);
  }

  return data;
}

/**
 * ترحيل تسوية جرد (عجز أو زيادة) مع قيد محاسبي تلقائي
 */
async function postStockAdjustment(supabase, input = {}) {
  const organizationId = String(input.organizationId || '').trim();
  const itemSku = String(input.itemSku || '').trim();
  const countedQty = Number(input.countedQty);

  if (!organizationId || !itemSku) {
    throw new Error('معرّف الشركة وكود الصنف (SKU) مطلوبان');
  }
  if (!Number.isFinite(countedQty) || countedQty < 0) {
    throw new Error('الكمية المجرودة يجب أن تكون صفراً أو أكبر');
  }

  const rpcParams = {
    p_idempotency_key: input.idempotencyKey || gcInvUuid(),
    p_organization_id: organizationId,
    p_item_sku: itemSku,
    p_counted_qty: countedQty,
    p_branch: String(input.branch || 'الفرع الرئيسي').trim(),
    p_reason: String(input.reason || 'تسوية جرد دوري').trim(),
    p_actor: String(input.actor || 'system').trim()
  };

  if (!supabase || typeof supabase.rpc !== 'function') {
    const gc = gcInvLocalStore();
    const item = (gc.db.items || []).find(
      (x) => String(x.sku || '').toLowerCase() === itemSku.toLowerCase() || String(x.name || '').toLowerCase() === itemSku.toLowerCase()
    );
    if (!item) {
      throw new Error(`الصنف غير موجود: ${itemSku}`);
    }
    const sysQty = Number((item.qty ?? item.qtyOnHand) || 0);
    const varQty = Number((countedQty - sysQty).toFixed(2));
    const cost = Number((item.avg_cost ?? item.avgCost ?? item.price) || 0);
    const varVal = Number((Math.abs(varQty) * cost).toFixed(2));

    item.qty = countedQty;
    item.qtyOnHand = countedQty;

    const adjRec = {
      id: (gc.db.stockAdjustments.length || 0) + 1,
      idempotency_key: rpcParams.p_idempotency_key,
      organization_id: organizationId,
      item_sku: item.sku || itemSku,
      branch: rpcParams.p_branch,
      system_qty: sysQty,
      counted_qty: countedQty,
      variance_qty: varQty,
      unit_cost: cost,
      variance_value: varVal,
      reason: rpcParams.p_reason,
      created_at: new Date().toISOString()
    };
    gc.db.stockAdjustments.unshift(adjRec);

    if (varVal > 0 && typeof gc.postBalancedJournal === 'function') {
      if (varQty > 0) {
        gc.postBalancedJournal({
          description: `تسوية زيادة جرد #${adjRec.id} للصنف ${item.name}`,
          branch: rpcParams.p_branch,
          lines: [
            { account: 'المخزون', debit: varVal, credit: 0, note: rpcParams.p_reason },
            { account: 'تكلفة البضاعة المباعة', debit: 0, credit: varVal, note: rpcParams.p_reason }
          ]
        });
      } else if (varQty < 0) {
        gc.postBalancedJournal({
          description: `تسوية عجز جرد #${adjRec.id} للصنف ${item.name}`,
          branch: rpcParams.p_branch,
          lines: [
            { account: 'تكلفة البضاعة المباعة', debit: varVal, credit: 0, note: rpcParams.p_reason },
            { account: 'المخزون', debit: 0, credit: varVal, note: rpcParams.p_reason }
          ]
        });
      }
    }
    if (typeof gc.saveDb === 'function') gc.saveDb();
    return {
      status: 'created',
      adjustment_id: adjRec.id,
      variance_qty: varQty,
      variance_value: varVal
    };
  }

  const { data, error } = await supabase.rpc('post_stock_adjustment_atomic', rpcParams);
  if (error) {
    throw new Error('تعذر ترحيل تسوية الجرد: ' + error.message);
  }

  return data;
}

/**
 * جلب أصناف المخزون مع الرصيد ومتوسط التكلفة المرجح (WAC)
 */
async function listInventoryWithWac(supabase, organizationId) {
  if (!organizationId) {
    throw new Error('معرّف الشركة مطلوب');
  }

  if (!supabase || typeof supabase.from !== 'function') {
    const gc = gcInvLocalStore();
    return (gc.db.items || []).map((item) => {
      const qty = Number((item.qty ?? item.qtyOnHand) || 0);
      const avgCost = Number((item.avg_cost ?? item.avgCost) || 0);
      return Object.assign({}, item, {
        qty,
        avg_cost: avgCost,
        stockValuation: Number((qty * avgCost).toFixed(2))
      });
    });
  }

  const { data, error } = await supabase
    .from('items')
    .select('*')
    .eq('organization_id', organizationId)
    .order('name', { ascending: true });

  if (error) {
    throw new Error('تعذر جلب بيانات المخزون: ' + error.message);
  }

  return (data || []).map(function (item) {
    const qty = Number(item.qty || 0);
    const avgCost = Number(item.avg_cost || 0);
    return Object.assign({}, item, {
      stockValuation: Number((qty * avgCost).toFixed(2))
    });
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    gcInvUuid,
    postPurchaseWac,
    postStockTransfer,
    postStockAdjustment,
    listInventoryWithWac
  };
}

if (typeof window !== 'undefined') {
  window.GC_INVENTORY_PURCHASES = {
    gcInvUuid,
    postPurchaseWac,
    postStockTransfer,
    postStockAdjustment,
    listInventoryWithWac
  };
}
