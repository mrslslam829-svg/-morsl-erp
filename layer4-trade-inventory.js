(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER4_TRADE_INV_V1';

  const resolveOrg = (orgId) => {
    return orgId
      || global.GC_ERP?.getTenantContext?.()?.organization_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.org_id
      || 'default-org';
  };

  const resolveBranch = (branchId) => {
    return branchId
      || global.GC_ERP?.getTenantContext?.()?.branch_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.branch_id
      || 'الفرع الرئيسي';
  };

  const resolveWarehouse = (warehouseId) => {
    return warehouseId
      || global.GC_LAYER1_TENANCY?.getContext?.()?.warehouse_id
      || 'WH-MAIN';
  };

  const createKey = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `inv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  };

  const defaultItems = () => ([
    {
      sku: 'ITM-01',
      name: 'باقة خدمات رقمية',
      price: 150,
      qty: 25,
      avgCost: 90,
      avg_cost: 90,
      organization_id: 'default-org',
      warehouse_id: 'WH-MAIN'
    },
    {
      sku: 'ITM-02',
      name: 'منتج مكتبي أساسي',
      price: 80,
      qty: 40,
      avgCost: 50,
      avg_cost: 50,
      organization_id: 'default-org',
      warehouse_id: 'WH-MAIN'
    }
  ]);

  const defaultState = () => ({
    items: defaultItems(),
    sales: [],
    purchases: [],
    returns: []
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        items: Array.isArray(parsed?.items) && parsed.items.length ? parsed.items : defaultItems(),
        sales: Array.isArray(parsed?.sales) ? parsed.sales : [],
        purchases: Array.isArray(parsed?.purchases) ? parsed.purchases : [],
        returns: Array.isArray(parsed?.returns) ? parsed.returns : []
      };
    } catch (_) {
      return defaultState();
    }
  };

  const saveState = (state) => {
    try {
      global.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
    return state;
  };

  const syncItemToDb = (item) => {
    if (typeof db === 'undefined' || !db || !Array.isArray(db.items)) return;
    const idx = db.items.findIndex((x) => String(x.sku).toLowerCase() === String(item.sku).toLowerCase());
    const mapped = {
      sku: item.sku,
      name: item.name,
      price: Number(item.price || 0),
      qty: Number(item.qty || 0),
      avgCost: Number(item.avgCost ?? item.avg_cost ?? 0),
      avg_cost: Number(item.avgCost ?? item.avg_cost ?? 0),
      organization_id: item.organization_id || 'default-org',
      warehouse_id: item.warehouse_id || 'WH-MAIN'
    };
    if (idx === -1) db.items.push(mapped);
    else db.items[idx] = { ...db.items[idx], ...mapped };
    if (typeof saveDb === 'function') {
      try { saveDb(); } catch (_) {}
    }
  };

  const listItems = (organization_id) => {
    const orgId = resolveOrg(organization_id);
    const state = loadState();
    const dbItems = typeof db !== 'undefined' && Array.isArray(db?.items) ? db.items : [];
    const source = dbItems.length ? dbItems : state.items;

    return source
      .filter((it) => {
        if (!it || typeof it !== 'object') return false;
        const rowOrg = it.organization_id || it.org_id || null;
        if (!rowOrg) return orgId === 'default-org';
        return String(rowOrg) === String(orgId);
      })
      .map((it) => {
        const wac = Number(it.avgCost ?? it.avg_cost ?? 0);
        return {
          ...it,
          qty: Number(it.qty || 0),
          price: Number(it.price || 0),
          avgCost: wac,
          avg_cost: wac
        };
      });
  };

  const upsertItem = ({ sku, name, price = 0, qty = 0, avgCost = 0, organization_id, warehouse_id }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('inv.manage', 'إضافة أو تحديث صنف مخزني');
      if (!access.ok) return access;
    }

    const cleanSku = String(sku || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanSku || !cleanName) return { ok: false, message: 'رمز الصنف واسمه مطلوبان.' };

    const orgId = resolveOrg(organization_id);
    const whId = resolveWarehouse(warehouse_id);
    const state = loadState();
    const idx = state.items.findIndex((it) => String(it.sku).toLowerCase() === cleanSku.toLowerCase());
    const wac = Number(avgCost || 0);

    const record = {
      sku: cleanSku,
      name: cleanName,
      price: Number(price || 0),
      qty: Number(qty || 0),
      avgCost: wac,
      avg_cost: wac,
      organization_id: orgId,
      warehouse_id: whId
    };

    if (idx === -1) state.items.push(record);
    else state.items[idx] = { ...state.items[idx], ...record };

    saveState(state);
    syncItemToDb(record);

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('inventory_item_upserted', `حفظ الصنف (${cleanName} — ${cleanSku}) برصيد ${record.qty}`, orgId);
    }

    return { ok: true, item: record };
  };

  const postLedgerIfAvailable = (params) => {
    if (global.GC_LAYER3_GL_COA?.postEntry) {
      return global.GC_LAYER3_GL_COA.postEntry(params);
    }
    return { ok: true, skipped: true };
  };

  const recordSale = ({
    customer = 'عميل نقدي',
    sku,
    qty = 1,
    unitPrice,
    currency = 'SAR',
    fxRate = 1,
    taxPct = 15,
    date = '',
    organization_id,
    branch_id,
    warehouse_id
  }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('sales.create', 'ترحيل فاتورة مبيعات');
      if (!access.ok) return access;
    }

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const whId = resolveWarehouse(warehouse_id);
    const txDate = date || new Date().toISOString().slice(0, 10);

    if (global.GC_ERP?.accounting?.isPeriodOpen && !global.GC_ERP.accounting.isPeriodOpen(txDate, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة للمنشأة (${orgId}).` };
    }

    const q = Number(qty || 0);
    const rate = Number(fxRate) > 0 ? Number(fxRate) : 1;
    const taxRate = Math.max(0, Number(taxPct || 0));
    const currentItems = listItems(orgId);
    const item = currentItems.find((x) => String(x.sku).toLowerCase() === String(sku || '').toLowerCase());

    if (!item || q <= 0) return { ok: false, message: 'صنف أو كمية غير صالحة.' };
    if (Number(item.qty || 0) < q) return { ok: false, message: `الرصيد المتاح (${item.qty}) أقل من الكمية المطلوبة (${q}).` };

    const price = unitPrice !== undefined && unitPrice !== null && unitPrice !== '' ? Number(unitPrice) : Number(item.price || 0);
    if (price < 0) return { ok: false, message: 'سعر الوحدة غير صالح.' };

    const netForeign = Number((q * price).toFixed(2));
    const taxForeign = Number((netForeign * (taxRate / 100)).toFixed(2));
    const grossForeign = Number((netForeign + taxForeign).toFixed(2));
    const netBase = Number((netForeign * rate).toFixed(2));
    const taxBase = Number((taxForeign * rate).toFixed(2));
    const grossBase = Number((grossForeign * rate).toFixed(2));

    const updatedItem = {
      ...item,
      qty: Number((Number(item.qty || 0) - q).toFixed(2)),
      organization_id: orgId,
      warehouse_id: whId
    };

    const state = loadState();
    const sIdx = state.items.findIndex((x) => String(x.sku).toLowerCase() === String(item.sku).toLowerCase());
    if (sIdx === -1) state.items.push(updatedItem);
    else state.items[sIdx] = updatedItem;

    const idempotencyKey = createKey();
    const saleRecord = {
      id: state.sales.length + 1,
      idempotencyKey,
      organization_id: orgId,
      branch_id: branchId,
      warehouse_id: whId,
      branch: branchId,
      customer,
      sku: item.sku,
      itemName: item.name,
      qty: q,
      currency,
      fxRate: rate,
      taxPct: taxRate,
      netForeign,
      taxForeign,
      netBase,
      taxBase,
      grossBase,
      total: grossBase,
      date: txDate,
      actor: global.GC_ERP?.getTenantContext?.()?.actor || 'system'
    };

    state.sales.push(saleRecord);
    saveState(state);
    syncItemToDb(updatedItem);

    if (typeof db !== 'undefined' && db && Array.isArray(db.sales)) {
      db.sales.push({ ...saleRecord, id: db.sales.length + 1, user: saleRecord.actor, syncStatus: global.GC_ERP?.sync?.isOnline?.() ? 'synced' : 'pending' });
      if (typeof saveDb === 'function') {
        try { saveDb(); } catch (_) {}
      }
    }

    postLedgerIfAvailable({
      desc: `مبيعات (${currency}) — ${customer} (${item.name})`,
      debitAcc: '1010',
      creditAcc: '4010',
      amount: netBase,
      currency,
      fxRate: rate,
      date: txDate,
      organization_id: orgId,
      branch_id: branchId
    });

    if (taxBase > 0) {
      postLedgerIfAvailable({
        desc: `ضريبة مبيعات ${taxRate}% — ${customer}`,
        debitAcc: '1010',
        creditAcc: '2150',
        amount: taxBase,
        currency,
        fxRate: rate,
        date: txDate,
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'sale',
        refId: saleRecord.id,
        summary: `[${orgId}] فاتورة مبيعات ${customer} (${grossBase.toFixed(2)} SAR)`,
        payload: { ...saleRecord, idempotencyKey },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    return { ok: true, sale: saleRecord, item: updatedItem };
  };

  const recordPurchase = ({
    supplier = 'مورد عام',
    sku,
    qty = 1,
    unitCost = 0,
    currency = 'SAR',
    fxRate = 1,
    taxPct = 15,
    date = '',
    organization_id,
    branch_id,
    warehouse_id
  }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('purch.create', 'ترحيل فاتورة مشتريات');
      if (!access.ok) return access;
    }

    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const whId = resolveWarehouse(warehouse_id);
    const txDate = date || new Date().toISOString().slice(0, 10);

    if (global.GC_ERP?.accounting?.isPeriodOpen && !global.GC_ERP.accounting.isPeriodOpen(txDate, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة للمنشأة (${orgId}).` };
    }

    const q = Number(qty || 0);
    const cost = Number(unitCost || 0);
    const rate = Number(fxRate) > 0 ? Number(fxRate) : 1;
    const taxRate = Math.max(0, Number(taxPct || 0));
    const currentItems = listItems(orgId);
    const item = currentItems.find((x) => String(x.sku).toLowerCase() === String(sku || '').toLowerCase());

    if (!item || q <= 0 || cost < 0) return { ok: false, message: 'صنف أو كمية أو تكلفة غير صالحة.' };

    const netForeign = Number((q * cost).toFixed(2));
    const taxForeign = Number((netForeign * (taxRate / 100)).toFixed(2));
    const grossForeign = Number((netForeign + taxForeign).toFixed(2));
    const netBase = Number((netForeign * rate).toFixed(2));
    const taxBase = Number((taxForeign * rate).toFixed(2));
    const grossBase = Number((grossForeign * rate).toFixed(2));

    const oldQty = Math.max(0, Number(item.qty || 0));
    const oldAvg = Number(item.avgCost ?? item.avg_cost ?? 0);
    const newQty = Number((oldQty + q).toFixed(2));
    const newAvg = newQty > 0
      ? Number((((oldQty * oldAvg) + netBase) / newQty).toFixed(4))
      : Number((cost * rate).toFixed(4));

    const updatedItem = {
      ...item,
      qty: newQty,
      avgCost: newAvg,
      avg_cost: newAvg,
      organization_id: orgId,
      warehouse_id: whId
    };

    const state = loadState();
    const sIdx = state.items.findIndex((x) => String(x.sku).toLowerCase() === String(item.sku).toLowerCase());
    if (sIdx === -1) state.items.push(updatedItem);
    else state.items[sIdx] = updatedItem;

    const idempotencyKey = createKey();
    const purchRecord = {
      id: state.purchases.length + 1,
      idempotencyKey,
      organization_id: orgId,
      branch_id: branchId,
      warehouse_id: whId,
      branch: branchId,
      supplier,
      sku: item.sku,
      itemName: item.name,
      qty: q,
      currency,
      fxRate: rate,
      taxPct: taxRate,
      netForeign,
      taxForeign,
      netBase,
      taxBase,
      grossBase,
      total: grossBase,
      date: txDate,
      actor: global.GC_ERP?.getTenantContext?.()?.actor || 'system'
    };

    state.purchases.push(purchRecord);
    saveState(state);
    syncItemToDb(updatedItem);

    if (typeof db !== 'undefined' && db && Array.isArray(db.purchases)) {
      db.purchases.push({ ...purchRecord, id: db.purchases.length + 1, user: purchRecord.actor, syncStatus: global.GC_ERP?.sync?.isOnline?.() ? 'synced' : 'pending' });
      if (typeof saveDb === 'function') {
        try { saveDb(); } catch (_) {}
      }
    }

    postLedgerIfAvailable({
      desc: `مشتريات (${currency}) — ${supplier} (${item.name})`,
      debitAcc: '5010',
      creditAcc: '2010',
      amount: netBase,
      currency,
      fxRate: rate,
      date: txDate,
      organization_id: orgId,
      branch_id: branchId
    });

    if (taxBase > 0) {
      postLedgerIfAvailable({
        desc: `ضريبة مشتريات ${taxRate}% — ${supplier}`,
        debitAcc: '2150',
        creditAcc: '2010',
        amount: taxBase,
        currency,
        fxRate: rate,
        date: txDate,
        organization_id: orgId,
        branch_id: branchId
      });
    }

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'purchase',
        refId: purchRecord.id,
        summary: `[${orgId}] فاتورة مشتريات ${supplier} (${grossBase.toFixed(2)} SAR)`,
        payload: { ...purchRecord, idempotencyKey },
        organization_id: orgId,
        branch_id: branchId
      });
    }

    return { ok: true, purchase: purchRecord, item: updatedItem };
  };

  const recordReturn = ({
    type = 'مرتجع مبيعات',
    sku,
    qty = 0,
    amount = 0,
    partyName = '-',
    ref = '-',
    date = '',
    organization_id,
    branch_id,
    warehouse_id
  }) => {
    const orgId = resolveOrg(organization_id);
    const branchId = resolveBranch(branch_id);
    const whId = resolveWarehouse(warehouse_id);

    if (global.GC_ERP?.accounting?.recordReturnNote) {
      const noteRes = global.GC_ERP.accounting.recordReturnNote({
        type,
        ref,
        partyName,
        amount,
        date,
        orgId,
        branchId
      });
      if (!noteRes.ok) return noteRes;
    }

    const q = Number(qty || 0);
    if (sku && q > 0) {
      const currentItems = listItems(orgId);
      const item = currentItems.find((x) => String(x.sku).toLowerCase() === String(sku).toLowerCase());
      if (item) {
        const delta = String(type).includes('مشتريات') ? -q : q;
        const nextQty = Math.max(0, Number((Number(item.qty || 0) + delta).toFixed(2)));
        const updatedItem = { ...item, qty: nextQty, organization_id: orgId, warehouse_id: whId };
        const state = loadState();
        const idx = state.items.findIndex((x) => String(x.sku).toLowerCase() === String(item.sku).toLowerCase());
        if (idx === -1) state.items.push(updatedItem);
        else state.items[idx] = updatedItem;
        saveState(state);
        syncItemToDb(updatedItem);
      }
    }

    return { ok: true, organization_id: orgId, branch_id: branchId, type, amount: Number(amount || 0) };
  };

  const api = {
    loadState,
    saveState,
    listItems,
    upsertItem,
    recordSale,
    recordPurchase,
    recordReturn
  };

  global.GC_LAYER4_TRADE_INV = api;
  global.Layer4TradeInventory = api;
})(window);
