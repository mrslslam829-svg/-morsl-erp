(function (global) {
  'use strict';

  const ADV_INV_STORAGE_PREFIX = 'gc_adv_inv_trade_v1__';

  const PURCHASE_FLOW_PARENTS = Object.freeze({
    purchase_requisition: [],
    purchase_order: ['purchase_requisition'],
    goods_receipt: ['purchase_order'],
    supplier_invoice: ['goods_receipt', 'purchase_order'],
    purchase_return: ['supplier_invoice', 'goods_receipt']
  });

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
    return `${ADV_INV_STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      items: {}, // itemCode -> { itemCode, name, baseUom, uomFactors, batches, serials, priceLists, wacBase }
      customers: {}, // customerId -> { customerId, name, priceListId, currency, creditLimit, currentBalance }
      procurementDocs: {}, // docId -> document record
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
        items: parsed.items && typeof parsed.items === 'object' ? parsed.items : {},
        customers:
          parsed.customers && typeof parsed.customers === 'object' ? parsed.customers : {},
        procurementDocs:
          parsed.procurementDocs && typeof parsed.procurementDocs === 'object'
            ? parsed.procurementDocs
            : {},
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
      items: state.items || {},
      customers: state.customers || {},
      procurementDocs: state.procurementDocs || {},
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetAdvancedInventoryState(orgId = 'default-org') {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function logAuditAndMemory(orgId, action, reference, summary, details = {}, branchId = 'main-branch') {
    try {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action,
          resource: 'advanced_inventory_trade',
          reference,
          branch_id: branchId,
          status: 'success',
          details
        });
      }
      if (global.GC_DEEP_MEMORY?.recordObservation) {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: orgId,
          category: 'advanced_inventory_trade',
          title: `${action}: ${reference}`,
          summary,
          tags: ['inventory', 'procurement', 'pricing', action],
          metadata: details
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  // ===========================================================================
  // 1. تعدد وحدات القياس (Multi-UOM) وتعريف الأصناف والدفعات والأسعار
  // ===========================================================================
  function upsertCatalogItem(orgId = 'default-org', itemInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const itemCode = String(itemInput.itemCode || '').trim();
    if (!itemCode) {
      return { ok: false, error: 'رمز الصنف (itemCode) مطلوب.' };
    }

    const existing = state.items[itemCode] || {
      itemCode,
      name: itemCode,
      baseUom: 'piece',
      uomFactors: { piece: 1, dozen: 12, carton: 24 },
      batches: {}, // batchNo -> { batchNo, expiryDate, qtyBase, receivedAt }
      serials: {}, // serialNo -> { serialNo, batchNo, status: 'available'|'sold'|'returned', updatedAt }
      priceLists: {
        retail: { currency: 'SAR', unitPrice: 10 },
        half_wholesale: { currency: 'SAR', unitPrice: 8.5 },
        wholesale: { currency: 'SAR', unitPrice: 7.5 }
      },
      wacBase: 0
    };

    const baseUom = String(itemInput.baseUom || existing.baseUom || 'piece').trim();
    const uomFactors = {
      ...(existing.uomFactors || {}),
      [baseUom]: 1,
      ...(itemInput.uomFactors && typeof itemInput.uomFactors === 'object'
        ? itemInput.uomFactors
        : {})
    };
    uomFactors[baseUom] = 1;

    const priceLists = {
      ...(existing.priceLists || {}),
      ...(itemInput.priceLists && typeof itemInput.priceLists === 'object'
        ? itemInput.priceLists
        : {})
    };

    const nextItem = {
      ...existing,
      name: String(itemInput.name || existing.name || itemCode).trim(),
      baseUom,
      uomFactors,
      priceLists,
      wacBase: roundMoney(itemInput.wacBase ?? existing.wacBase ?? 0)
    };

    state.items[itemCode] = nextItem;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'inv:upsert_item',
      itemCode,
      `حفظ الصنف (${nextItem.name}) بوحدة أساس (${baseUom}) وقوائم أسعار متعددة`,
      nextItem
    );

    return { ok: true, organization_id: cleanOrg, item: nextItem };
  }

  function convertUomQuantity(orgId = 'default-org', itemCode = '', qty = 0, fromUom = '', toUom = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const item = state.items[String(itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير موجود في الكتالوج المتقدم: ${itemCode}` };
    }

    const factors = item.uomFactors || { [item.baseUom]: 1 };
    const f = String(fromUom || item.baseUom).trim();
    const t = String(toUom || item.baseUom).trim();

    const fromFactor = Number(factors[f] || 0);
    const toFactor = Number(factors[t] || 0);
    if (!fromFactor || !toFactor) {
      return { ok: false, error: `معامل التحويل غير معرف للوحدتين (${f} -> ${t}).` };
    }

    const amount = Number(qty || 0);
    const baseQty = amount * fromFactor;
    const convertedQty = baseQty / toFactor;

    return {
      ok: true,
      itemCode: item.itemCode,
      fromUom: f,
      toUom: t,
      inputQty: amount,
      baseQty,
      convertedQty
    };
  }

  function getItemUnitPrice(orgId = 'default-org', itemCode = '', priceListId = 'retail', uom = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const item = state.items[String(itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير موجود: ${itemCode}` };
    }

    const listKey = String(priceListId || 'retail').trim();
    const listEntry =
      item.priceLists?.[listKey] ||
      item.priceLists?.retail ||
      Object.values(item.priceLists || {})[0] || { currency: 'SAR', unitPrice: 0 };

    const targetUom = String(uom || item.baseUom).trim();
    const factor = Number(item.uomFactors?.[targetUom] || 1);
    const priceInTargetUom = roundMoney(Number(listEntry.unitPrice || 0) * factor);

    return {
      ok: true,
      itemCode: item.itemCode,
      priceListId: listKey,
      currency: listEntry.currency || 'SAR',
      uom: targetUom,
      unitPrice: priceInTargetUom
    };
  }

  // ===========================================================================
  // 2. تتبع الدفعات وتواريخ الصلاحية والأرقام التسلسلية
  // ===========================================================================
  function isBatchExpired(expiryDateStr, referenceDateStr = null) {
    if (!expiryDateStr) return false;
    const exp = new Date(expiryDateStr);
    const ref = referenceDateStr ? new Date(referenceDateStr) : new Date();
    if (Number.isNaN(exp.getTime()) || Number.isNaN(ref.getTime())) return false;
    return exp.getTime() < ref.getTime();
  }

  function getExpiryAlerts(orgId = 'default-org', daysThreshold = 30) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const now = new Date();
    const thresholdMs = Number(daysThreshold || 30) * 24 * 60 * 60 * 1000;
    const alerts = [];

    for (const item of Object.values(state.items || {})) {
      for (const batch of Object.values(item.batches || {})) {
        if (!batch.expiryDate) continue;
        const expTime = new Date(batch.expiryDate).getTime();
        if (Number.isNaN(expTime)) continue;

        const diff = expTime - now.getTime();
        if (diff < 0) {
          alerts.push({
            itemCode: item.itemCode,
            itemName: item.name,
            batchNo: batch.batchNo,
            expiryDate: batch.expiryDate,
            qtyBase: batch.qtyBase,
            status: 'expired'
          });
        } else if (diff <= thresholdMs) {
          alerts.push({
            itemCode: item.itemCode,
            itemName: item.name,
            batchNo: batch.batchNo,
            expiryDate: batch.expiryDate,
            qtyBase: batch.qtyBase,
            daysRemaining: Math.ceil(diff / (24 * 60 * 60 * 1000)),
            status: 'expiring_soon'
          });
        }
      }
    }

    return { ok: true, organization_id: cleanOrg, alertsCount: alerts.length, alerts };
  }

  function registerBatchAndSerials(state, itemCode, opts = {}) {
    const item = state.items[itemCode];
    if (!item) return { ok: false, error: `الصنف غير موجود: ${itemCode}` };

    const addBaseQty = Number(opts.qtyBase || 0);
    if (opts.batchNo) {
      const bNo = String(opts.batchNo).trim();
      const prevBatch = item.batches[bNo] || {
        batchNo: bNo,
        expiryDate: opts.expiryDate || null,
        qtyBase: 0,
        receivedAt: new Date().toISOString()
      };
      if (opts.expiryDate) prevBatch.expiryDate = opts.expiryDate;
      prevBatch.qtyBase = roundMoney(Number(prevBatch.qtyBase || 0) + addBaseQty);
      item.batches[bNo] = prevBatch;
    }

    if (Array.isArray(opts.serials)) {
      for (const sn of opts.serials) {
        const cleanSn = String(sn || '').trim();
        if (!cleanSn) continue;
        item.serials[cleanSn] = {
          serialNo: cleanSn,
          batchNo: opts.batchNo ? String(opts.batchNo).trim() : null,
          status: opts.serialStatus || 'available',
          updatedAt: new Date().toISOString()
        };
      }
    }

    state.items[itemCode] = item;
    return { ok: true, item };
  }

  function validateOutgoingStock(orgId = 'default-org', lineInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const item = state.items[String(lineInput.itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير معرف في الكتالوج: ${lineInput.itemCode}` };
    }

    if (lineInput.batchNo) {
      const batch = item.batches?.[String(lineInput.batchNo).trim()];
      if (!batch) {
        return { ok: false, error: `الدفعة (${lineInput.batchNo}) غير مسجلة للصنف ${item.itemCode}.` };
      }
      if (isBatchExpired(batch.expiryDate, lineInput.date)) {
        return {
          ok: false,
          blocked: true,
          error: `منع الصرف/البيع: الدفعة (${batch.batchNo}) للصنف (${item.itemCode}) منتهية الصلاحية (${batch.expiryDate}).`
        };
      }
    }

    if (Array.isArray(lineInput.serials)) {
      for (const sn of lineInput.serials) {
        const sObj = item.serials?.[String(sn).trim()];
        if (!sObj || sObj.status !== 'available') {
          return {
            ok: false,
            error: `الرقم التسلسلي (${sn}) غير متاح للبيع/الصرف.`
          };
        }
      }
    }

    return { ok: true };
  }

  // ===========================================================================
  // 3. حدود ائتمان العملاء وتنبيهات تجاوز سقف الدين
  // ===========================================================================
  function upsertCustomerCreditProfile(orgId = 'default-org', custInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const customerId = String(custInput.customerId || '').trim();
    if (!customerId) return { ok: false, error: 'معرّف العميل مطلوب.' };

    const prev = state.customers[customerId] || {};
    const profile = {
      customerId,
      name: String(custInput.name || prev.name || customerId).trim(),
      priceListId: String(custInput.priceListId || prev.priceListId || 'retail').trim(),
      currency: String(custInput.currency || prev.currency || 'SAR').trim(),
      creditLimit: roundMoney(custInput.creditLimit ?? prev.creditLimit ?? 0),
      currentBalance: roundMoney(custInput.currentBalance ?? prev.currentBalance ?? 0)
    };

    state.customers[customerId] = profile;
    saveState(cleanOrg, state);
    return { ok: true, organization_id: cleanOrg, customer: profile };
  }

  function checkCustomerCreditLimit(orgId = 'default-org', customerId = '', additionalDebt = 0) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const cust = state.customers[String(customerId || '').trim()];
    if (!cust) {
      return { ok: true, hasCreditProfile: false, exceeded: false };
    }

    const projectedBalance = roundMoney(Number(cust.currentBalance || 0) + Number(additionalDebt || 0));
    const limit = roundMoney(cust.creditLimit || 0);
    const exceeded = limit > 0 && projectedBalance > limit;

    return {
      ok: true,
      hasCreditProfile: true,
      customerId: cust.customerId,
      customerName: cust.name,
      currentBalance: roundMoney(cust.currentBalance || 0),
      additionalDebt: roundMoney(additionalDebt || 0),
      projectedBalance,
      creditLimit: limit,
      exceeded,
      excessAmount: exceeded ? roundMoney(projectedBalance - limit) : 0,
      alertMessage: exceeded
        ? `تنبيه تجاوز الحد الائتماني للعميل (${cust.name}): الرصيد المتوقع (${projectedBalance}) يتجاوز السقف (${limit}) بمقدار (${roundMoney(
            projectedBalance - limit
          )}).`
        : null
    };
  }

  // ===========================================================================
  // 4. دورة المشتريات الكاملة (طلب -> أمر -> استلام -> فاتورة مورد -> مرتجع)
  // ===========================================================================
  function createProcurementDocument(orgId = 'default-org', docInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const docType = String(docInput.docType || '').trim();

    if (!Object.prototype.hasOwnProperty.call(PURCHASE_FLOW_PARENTS, docType)) {
      return { ok: false, error: `نوع مستند المشتريات غير صالح: ${docType}` };
    }

    const parentDocId = docInput.parentDocId ? String(docInput.parentDocId).trim() : null;
    const allowedParents = PURCHASE_FLOW_PARENTS[docType] || [];
    let parentDoc = null;

    if (parentDocId) {
      parentDoc = state.procurementDocs[parentDocId];
      if (!parentDoc) {
        return { ok: false, error: `مستند المشتريات الأب غير موجود: ${parentDocId}` };
      }
      if (allowedParents.length > 0 && !allowedParents.includes(parentDoc.docType)) {
        return {
          ok: false,
          error: `تسلسل مشتريات غير مسموح: لا يمكن إنشاء (${docType}) من (${parentDoc.docType}).`
        };
      }
    } else if (allowedParents.length > 0 && docInput.strictFlow !== false) {
      return {
        ok: false,
        error: `المستند (${docType}) يتطلب مستنداً سابقاً ضمن دورة المشتريات (${allowedParents.join(' أو ')}).`
      };
    }

    const rawLines = Array.isArray(docInput.lines) ? docInput.lines : [];
    const branchId = String(docInput.branch_id || parentDoc?.branch_id || 'main-branch').trim();
    const normalizedLines = [];
    let subtotal = 0;

    for (const l of rawLines) {
      const itemCode = String(l.itemCode || '').trim();
      const uom = String(l.uom || state.items[itemCode]?.baseUom || 'piece').trim();
      const qty = Number(l.qty || 1);
      const unitPrice = roundMoney(l.unitPrice ?? l.price ?? 0);
      const lineTotal = roundMoney(l.lineTotal ?? qty * unitPrice);
      subtotal = roundMoney(subtotal + lineTotal);

      const conv = state.items[itemCode]
        ? convertUomQuantity(cleanOrg, itemCode, qty, uom, state.items[itemCode].baseUom)
        : { ok: true, baseQty: qty };
      const baseQty = conv.ok ? conv.baseQty : qty;

      if (docType === 'purchase_return') {
        const outCheck = validateOutgoingStock(cleanOrg, {
          itemCode,
          batchNo: l.batchNo,
          serials: l.serials,
          date: docInput.date
        });
        if (!outCheck.ok) {
          return outCheck;
        }
      }

      normalizedLines.push({
        itemCode,
        name: String(l.name || state.items[itemCode]?.name || itemCode).trim(),
        uom,
        qty,
        baseQty,
        unitPrice,
        lineTotal,
        batchNo: l.batchNo || null,
        expiryDate: l.expiryDate || null,
        serials: Array.isArray(l.serials) ? l.serials : []
      });
    }

    const vatRate = typeof docInput.vatRate === 'number' ? docInput.vatRate : 0.15;
    const vatAmount =
      typeof docInput.vatAmount === 'number'
        ? roundMoney(docInput.vatAmount)
        : roundMoney(subtotal * vatRate);
    const grandTotal = roundMoney(subtotal + vatAmount);

    const docId =
      String(docInput.docId || '').trim() ||
      `POFLOW-${Date.now().toString().slice(-6)}-${Math.random()
        .toString(36)
        .slice(2, 5)
        .toUpperCase()}`;

    // أثر مخزني عند إذن الاستلام أو مرتجع المشتريات
    if (docType === 'goods_receipt' || docType === 'purchase_return') {
      const isReturn = docType === 'purchase_return';
      for (const nl of normalizedLines) {
        if (!state.items[nl.itemCode]) {
          upsertCatalogItem(cleanOrg, { itemCode: nl.itemCode, name: nl.name, baseUom: nl.uom });
          state.items = loadState(cleanOrg).items;
        }

        const signedBaseQty = isReturn ? -Math.abs(nl.baseQty) : Math.abs(nl.baseQty);
        const itemObj = state.items[nl.itemCode];
        const prevWac = Number(itemObj.wacBase || 0);
        const unitCostInBase = nl.baseQty > 0 ? roundMoney(nl.lineTotal / nl.baseQty) : prevWac;

        if (!isReturn && nl.baseQty > 0) {
          itemObj.wacBase = prevWac > 0 ? roundMoney((prevWac + unitCostInBase) / 2) : unitCostInBase;
        }
        state.items[nl.itemCode] = itemObj;

        registerBatchAndSerials(state, nl.itemCode, {
          qtyBase: signedBaseQty,
          batchNo: nl.batchNo,
          expiryDate: nl.expiryDate,
          serials: nl.serials,
          serialStatus: isReturn ? 'returned' : 'available'
        });

        if (global.GC_INVENTORY_WAC?.recordStockMovement) {
          global.GC_INVENTORY_WAC.recordStockMovement({
            organization_id: cleanOrg,
            branch_id: branchId,
            itemCode: nl.itemCode,
            itemName: nl.name,
            movementType: isReturn ? 'purchase_return' : 'purchase_receipt',
            qty: signedBaseQty,
            unitCost: unitCostInBase,
            reference: docId
          });
        }
      }
    }

    // أثر محاسبي عند فاتورة المورد أو مرتجع المشتريات
    let journalEntryId = null;
    if ((docType === 'supplier_invoice' || docType === 'purchase_return') && grandTotal > 0) {
      const gl = global.GC_GENERAL_LEDGER;
      if (gl?.postJournalEntry) {
        const isReturn = docType === 'purchase_return';
        const invOrExpAcc = String(docInput.inventoryAccount || '1031').trim();
        const vatAcc = String(docInput.inputVatAccount || '1041').trim();
        const apAcc = String(docInput.payableAccount || '2111').trim();

        const glLines = !isReturn
          ? [
              ...(subtotal > 0
                ? [{ accountCode: invOrExpAcc, debit: subtotal, credit: 0, memo: `مشتريات ${docId}` }]
                : []),
              ...(vatAmount > 0
                ? [{ accountCode: vatAcc, debit: vatAmount, credit: 0, memo: 'ضريبة مدخلات' }]
                : []),
              { accountCode: apAcc, debit: 0, credit: grandTotal, memo: `مستحق مورد ${docId}` }
            ]
          : [
              { accountCode: apAcc, debit: grandTotal, credit: 0, memo: `تخفيض مستحق مورد ${docId}` },
              ...(subtotal > 0
                ? [{ accountCode: invOrExpAcc, debit: 0, credit: subtotal, memo: `مرتجع مشتريات ${docId}` }]
                : []),
              ...(vatAmount > 0
                ? [{ accountCode: vatAcc, debit: 0, credit: vatAmount, memo: 'عكس ضريبة مدخلات' }]
                : [])
            ];

        const posting = gl.postJournalEntry({
          organization_id: cleanOrg,
          branch_id: branchId,
          reference: docId,
          eventType: `proc_${docType}`,
          date: docInput.date,
          idempotencyKey: docInput.idempotencyKey || `idem-proc-${cleanOrg}-${docId}`,
          memo: docInput.memo || `مستند مشتريات (${docType}) رقم ${docId}`,
          lines: glLines
        });

        if (posting && posting.ok === false) {
          return { ok: false, error: posting.error, posting };
        }
        journalEntryId = posting?.entry?.id || null;
      }
    }

    const docRecord = {
      docId,
      organization_id: cleanOrg,
      branch_id: branchId,
      docType,
      parentDocId: parentDoc ? parentDoc.docId : null,
      childDocIds: [],
      supplierName: String(docInput.supplierName || parentDoc?.supplierName || 'مورد').trim(),
      lines: normalizedLines,
      subtotal,
      vatAmount,
      grandTotal,
      journalEntryId,
      createdAt: new Date().toISOString()
    };

    state.procurementDocs[docId] = docRecord;
    if (parentDoc) {
      parentDoc.childDocIds = Array.isArray(parentDoc.childDocIds) ? parentDoc.childDocIds : [];
      parentDoc.childDocIds.push(docId);
      state.procurementDocs[parentDoc.docId] = parentDoc;
    }

    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      `proc:${docType}`,
      docId,
      `إنشاء مستند مشتريات (${docType}) رقم ${docId} بإجمالي ${grandTotal}`,
      { docId, docType, parentDocId, grandTotal },
      branchId
    );

    return { ok: true, organization_id: cleanOrg, document: docRecord };
  }

  function getSnapshot(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const expiry = getExpiryAlerts(cleanOrg, 30);
    return {
      organization_id: cleanOrg,
      itemsCount: Object.keys(state.items || {}).length,
      customersCount: Object.keys(state.customers || {}).length,
      procurementDocsCount: Object.keys(state.procurementDocs || {}).length,
      expiryAlertsCount: expiry.alertsCount,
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
        el.dataset.gcAdvInventorySnap = JSON.stringify(snap);
      }
    }
    if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      global.dispatchEvent(new CustomEvent('gc:adv_inventory_updated', { detail: snap }));
    }
    return snap;
  }

  global.GC_ADVANCED_INVENTORY_TRADE = {
    ADV_INV_STORAGE_PREFIX,
    PURCHASE_FLOW_PARENTS,
    normalizeOrgId,
    loadState,
    resetAdvancedInventoryState,
    upsertCatalogItem,
    convertUomQuantity,
    getItemUnitPrice,
    isBatchExpired,
    getExpiryAlerts,
    validateOutgoingStock,
    upsertCustomerCreditProfile,
    checkCustomerCreditLimit,
    createProcurementDocument,
    getSnapshot,
    bindToUI
  };
})(window);
