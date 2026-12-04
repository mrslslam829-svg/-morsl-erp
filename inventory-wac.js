(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'gc_inventory_wac_v1__';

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
    return `${STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(value) {
    const num = Number(value || 0);
    return Math.round((num + Number.EPSILON) * 100) / 100;
  }

  function roundQty(value) {
    const num = Number(value || 0);
    return Math.round((num + Number.EPSILON) * 10000) / 10000;
  }

  function roundUnitCost(value) {
    const num = Number(value || 0);
    return Math.round((num + Number.EPSILON) * 1000000) / 1000000;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      items: {},
      movements: [],
      updatedAt: null
    };
  }

  function loadInventoryState(orgId) {
    const cleanOrg = normalizeOrgId(orgId);
    const fallback = createEmptyState(cleanOrg);
    try {
      const raw = global.localStorage?.getItem(getStorageKey(cleanOrg));
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        items: parsed.items && typeof parsed.items === 'object' ? parsed.items : {},
        movements: Array.isArray(parsed.movements) ? parsed.movements : [],
        updatedAt: parsed.updatedAt || null
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveInventoryState(orgId, state) {
    const cleanOrg = normalizeOrgId(orgId);
    const payload = {
      organization_id: cleanOrg,
      items: state.items || {},
      movements: Array.isArray(state.movements) ? state.movements : [],
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر الوصول للتخزين المحلي
    }
    return payload;
  }

  function resetInventory(orgId) {
    const cleanOrg = normalizeOrgId(orgId);
    const fresh = createEmptyState(cleanOrg);
    saveInventoryState(cleanOrg, fresh);
    return fresh;
  }

  function normalizeUoms(rawUoms, baseUnit = 'piece') {
    const map = {
      [String(baseUnit || 'piece').trim() || 'piece']: 1
    };
    if (Array.isArray(rawUoms)) {
      for (const u of rawUoms) {
        if (!u || !u.unit) continue;
        const unitName = String(u.unit).trim();
        const factor = Number(u.factorToBase ?? u.factor ?? 1);
        if (unitName && Number.isFinite(factor) && factor > 0) {
          map[unitName] = roundQty(factor);
        }
      }
    } else if (rawUoms && typeof rawUoms === 'object') {
      for (const [unitName, factor] of Object.entries(rawUoms)) {
        const f = Number(factor);
        if (String(unitName).trim() && Number.isFinite(f) && f > 0) {
          map[String(unitName).trim()] = roundQty(f);
        }
      }
    }
    return map;
  }

  function ensureItem(state, itemInput = {}) {
    const itemCode = String(itemInput.itemCode || itemInput.sku || itemInput.code || '').trim();
    if (!itemCode) return null;

    if (!state.items[itemCode]) {
      const baseUnit = String(itemInput.baseUnit || 'piece').trim() || 'piece';
      state.items[itemCode] = {
        itemCode,
        name: String(itemInput.name || itemInput.itemName || itemCode).trim(),
        baseUnit,
        uoms: normalizeUoms(itemInput.uoms, baseUnit),
        wac: roundUnitCost(itemInput.initialWac || 0),
        // balancesByBranch[branchId] = { qty: number, batches: [{ batchId, expiryDate, qty }] }
        balancesByBranch: {}
      };
    } else {
      const item = state.items[itemCode];
      if (itemInput.name) item.name = String(itemInput.name).trim();
      if (itemInput.uoms) {
        item.uoms = {
          ...item.uoms,
          ...normalizeUoms(itemInput.uoms, item.baseUnit)
        };
      }
    }

    return state.items[itemCode];
  }

  function ensureBranchBalance(item, branchId) {
    const bId = String(branchId || 'main-branch').trim() || 'main-branch';
    if (!item.balancesByBranch[bId]) {
      item.balancesByBranch[bId] = {
        qty: 0,
        batches: []
      };
    }
    return item.balancesByBranch[bId];
  }

  function resolveFactorToBase(item, unit) {
    const u = String(unit || item.baseUnit || 'piece').trim() || item.baseUnit;
    if (u === item.baseUnit) return 1;
    if (item.uoms && item.uoms[u] && item.uoms[u] > 0) {
      return Number(item.uoms[u]);
    }
    return null;
  }

  function getTotalBaseQty(item) {
    let total = 0;
    for (const branch of Object.values(item.balancesByBranch || {})) {
      total = roundQty(total + Number(branch.qty || 0));
    }
    return total;
  }

  function addBatchStock(branchBal, baseQty, batchId, expiryDate) {
    const cleanBatchId = String(batchId || 'DEFAULT-BATCH').trim() || 'DEFAULT-BATCH';
    const cleanExpiry = expiryDate ? String(expiryDate).trim() : null;
    const existing = branchBal.batches.find(
      (b) => b.batchId === cleanBatchId && (b.expiryDate || null) === cleanExpiry
    );
    if (existing) {
      existing.qty = roundQty(Number(existing.qty || 0) + baseQty);
    } else {
      branchBal.batches.push({
        batchId: cleanBatchId,
        expiryDate: cleanExpiry,
        qty: roundQty(baseQty)
      });
    }
    // ترتيب الدفعات حسب الأقدم صلاحية أولاً (FEFO) عندما يتوفر تاريخ صلاحية
    branchBal.batches.sort((a, b) => {
      if (!a.expiryDate && !b.expiryDate) return 0;
      if (!a.expiryDate) return 1;
      if (!b.expiryDate) return -1;
      return a.expiryDate.localeCompare(b.expiryDate);
    });
  }

  function consumeBatchStock(branchBal, baseQty, preferredBatchId = null) {
    let remaining = roundQty(baseQty);
    const consumed = [];

    if (preferredBatchId) {
      const target = branchBal.batches.find((b) => b.batchId === String(preferredBatchId).trim());
      if (!target || Number(target.qty || 0) < remaining) {
        return { ok: false, error: `الكمية غير كافية في الدفعة المحددة: ${preferredBatchId}` };
      }
      target.qty = roundQty(Number(target.qty || 0) - remaining);
      consumed.push({
        batchId: target.batchId,
        expiryDate: target.expiryDate || null,
        qty: remaining
      });
      branchBal.batches = branchBal.batches.filter((b) => roundQty(b.qty) > 0);
      return { ok: true, consumed };
    }

    const totalBatchesQty = branchBal.batches.reduce((sum, b) => roundQty(sum + Number(b.qty || 0)), 0);
    if (roundQty(totalBatchesQty) < remaining) {
      return { ok: false, error: 'رصيد الدفعات/الصلاحية غير كافٍ لإتمام الصرف.' };
    }

    for (const batch of branchBal.batches) {
      if (remaining <= 0) break;
      const avail = roundQty(Number(batch.qty || 0));
      if (avail <= 0) continue;
      const take = Math.min(avail, remaining);
      batch.qty = roundQty(avail - take);
      remaining = roundQty(remaining - take);
      consumed.push({
        batchId: batch.batchId,
        expiryDate: batch.expiryDate || null,
        qty: roundQty(take)
      });
    }

    branchBal.batches = branchBal.batches.filter((b) => roundQty(b.qty) > 0);
    return { ok: true, consumed };
  }

  function linkInventoryMovementToMemory(orgId, movement) {
    const links = {
      recordedObservation: false,
      recordedDecision: false,
      causalLinked: false
    };

    try {
      const ref = movement.reference || movement.id;
      const summaryText =
        `حركة مخزون (${movement.type}): صنف=${movement.itemCode} | كمية أساسية=${movement.baseQty} ` +
        `| WAC: ${movement.prevWac} -> ${movement.newWac} | تكلفة=${roundMoney(movement.totalCost).toFixed(2)} ` +
        `| فرع=${movement.branch_id}`;

      const dm = global.GC_DEEP_MEMORY;
      if (dm) {
        if (typeof dm.recordObservation === 'function') {
          dm.recordObservation({
            organization_id: orgId,
            category: 'inventory_wac',
            title: `حركة مخزون: ${movement.itemCode} (${ref})`,
            summary: summaryText,
            tags: [
              'inventory',
              'wac',
              movement.type,
              `item:${movement.itemCode}`,
              `branch:${movement.branch_id}`,
              ...(movement.batchId ? [`batch:${movement.batchId}`] : [])
            ],
            metadata: {
              movementId: movement.id,
              reference: ref,
              type: movement.type,
              itemCode: movement.itemCode,
              branch_id: movement.branch_id,
              targetBranchId: movement.targetBranchId || null,
              baseQty: movement.baseQty,
              prevWac: movement.prevWac,
              newWac: movement.newWac,
              totalCost: movement.totalCost,
              expiryDate: movement.expiryDate || null
            }
          });
          links.recordedObservation = true;
        }

        if (typeof dm.recordDecision === 'function') {
          dm.recordDecision({
            organization_id: orgId,
            decisionType: `inventory_${movement.type}`,
            title: `قرار مخزني (${movement.type}): ${movement.itemCode}`,
            rationale: `تحديث متوسط التكلفة المرجح من ${movement.prevWac} إلى ${movement.newWac} بالكمية ${movement.baseQty}`,
            impact: summaryText,
            reference: ref,
            metadata: {
              movementId: movement.id,
              reference: ref,
              itemCode: movement.itemCode,
              prevWac: movement.prevWac,
              newWac: movement.newWac
            }
          });
          links.recordedDecision = true;
        }
      }

      const cc = global.GC_CAUSAL_CHAIN;
      if (cc) {
        if (typeof cc.recordLink === 'function') {
          cc.recordLink({
            organization_id: orgId,
            cause: `inventory:${movement.type}:${movement.itemCode}:${ref}`,
            effect: `wac:${movement.newWac}:qty:${movement.afterBranchQty}`,
            reason: summaryText,
            metadata: { movementId: movement.id, itemCode: movement.itemCode, newWac: movement.newWac }
          });
          links.causalLinked = true;
        } else if (typeof cc.recordCausalLink === 'function') {
          cc.recordCausalLink({
            organization_id: orgId,
            cause: `${movement.type}:${movement.itemCode}`,
            effect: `wac=${movement.newWac}`,
            context: summaryText
          });
          links.causalLinked = true;
        }
      }

      if (!links.causalLinked && global.GC_MEMORY_AUTOLINK && typeof global.GC_MEMORY_AUTOLINK.autoLinkEntity === 'function') {
        global.GC_MEMORY_AUTOLINK.autoLinkEntity({
          organization_id: orgId,
          entityType: 'inventory_movement',
          entityId: movement.id,
          reference: ref,
          relatedCodes: ['1031', '5010', '5030', movement.itemCode]
        });
        links.causalLinked = true;
      }
    } catch (_) {
      // عدم إيقاف حركة المخزون إذا لم تتوفر طبقة الذاكرة
    }

    return links;
  }

  function getLedger() {
    return global.GC_GENERAL_LEDGER || null;
  }

  function postToLedgerIfAvailable(orgId, journalPayload) {
    const gl = getLedger();
    if (!gl || typeof gl.postJournalEntry !== 'function') {
      return { ok: true, skippedLedger: true, entry: null };
    }
    return gl.postJournalEntry({
      organization_id: orgId,
      ...journalPayload
    });
  }

  /**
   * 1. شراء وتحديث متوسط التكلفة المرجح (WAC) مع دعم مصاريف الشحن والجمارك (Landed Costs)
   * يدعم تعدد وحدات القياس (unit / factorToBase) وتواريخ الصلاحية (batchId / expiryDate)
   */
  function recordPurchaseReceipt(payload = {}, meta = {}) {
    const orgId = normalizeOrgId(meta.organization_id || payload.organization_id || 'default-org');
    const state = loadInventoryState(orgId);

    const item = ensureItem(state, payload);
    if (!item) {
      return { ok: false, error: 'يجب تحديد رمز الصنف (itemCode).' };
    }

    const qty = Number(payload.qty || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: 'الكمية المشتراة يجب أن تكون أكبر من صفر.' };
    }

    const unit = String(payload.unit || item.baseUnit).trim() || item.baseUnit;
    const factor = resolveFactorToBase(item, unit);
    if (!factor) {
      return { ok: false, error: `وحدة القياس (${unit}) غير معرّفة للصنف ${item.itemCode}.` };
    }

    const baseQty = roundQty(qty * factor);
    const netAmount = roundMoney(payload.netAmount ?? payload.amount ?? 0);
    const vatAmount = roundMoney(payload.vatAmount ?? 0);
    const landedCostAmount = roundMoney(payload.landedCostAmount ?? payload.shippingAndCustoms ?? 0);
    const totalInventoryCost = roundMoney(netAmount + landedCostAmount);

    if (totalInventoryCost <= 0) {
      return { ok: false, error: 'تكلفة الشراء يجب أن تكون أكبر من صفر.' };
    }

    const branchId = String(payload.branch_id || meta.branch_id || 'main-branch').trim() || 'main-branch';
    const costCenterId = String(payload.cost_center_id || meta.cost_center_id || 'general-cc').trim() || 'general-cc';
    const batchId = payload.batchId || `BATCH-${Date.now().toString().slice(-6)}`;
    const expiryDate = payload.expiryDate || null;
    const reference = String(payload.reference || meta.reference || `PUR-${Date.now()}`).trim();

    const prevTotalQty = getTotalBaseQty(item);
    const prevWac = item.wac;
    const prevTotalValue = roundMoney(prevTotalQty * prevWac);
    const nextTotalQty = roundQty(prevTotalQty + baseQty);
    const nextTotalValue = roundMoney(prevTotalValue + totalInventoryCost);
    const newWac = nextTotalQty > 0 ? roundUnitCost(nextTotalValue / nextTotalQty) : 0;

    const branchBal = ensureBranchBalance(item, branchId);
    branchBal.qty = roundQty(Number(branchBal.qty || 0) + baseQty);
    addBatchStock(branchBal, baseQty, batchId, expiryDate);
    item.wac = newWac;

    // ترحيل القيد المحاسبي عبر general-ledger.js
    const isCash = Boolean(payload.isCash);
    const inventoryAccount = payload.inventoryAccount || '1031';
    const settlementAccount = isCash
      ? payload.cashAccount || '1011'
      : payload.vendorAccount || '2111';
    const landedAccount = payload.landedCostAccount || '5020';

    const lines = [];
    if (netAmount > 0) {
      lines.push({
        accountCode: inventoryAccount,
        debit: netAmount,
        credit: 0,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `مشتريات الصنف ${item.itemCode} (${qty} ${unit})`
      });
    }
    if (landedCostAmount > 0) {
      lines.push({
        accountCode: inventoryAccount,
        debit: landedCostAmount,
        credit: 0,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `رسملة مصاريف شحن وجمارك على الصنف ${item.itemCode}`
      });
    }
    if (vatAmount > 0) {
      lines.push({
        accountCode: '1041',
        debit: vatAmount,
        credit: 0,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: 'ضريبة القيمة المضافة للمدخلات'
      });
    }

    const totalPayable = roundMoney(netAmount + vatAmount);
    if (totalPayable > 0) {
      lines.push({
        accountCode: settlementAccount,
        debit: 0,
        credit: totalPayable,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: 'استحقاق/سداد فاتورة المشتريات'
      });
    }
    if (landedCostAmount > 0) {
      lines.push({
        accountCode: landedAccount,
        debit: 0,
        credit: landedCostAmount,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: 'توزيع مصاريف الشحن والجمارك (Landed Cost)'
      });
    }

    const ledgerPosting = postToLedgerIfAvailable(orgId, {
      reference,
      eventType: 'purchase_receipt_wac',
      branch_id: branchId,
      cost_center_id: costCenterId,
      date: payload.date || meta.date,
      idempotencyKey: payload.idempotencyKey || meta.idempotencyKey || '',
      memo: payload.memo || `شراء ورسملة تكلفة ${item.itemCode}`,
      lines
    });

    if (ledgerPosting && ledgerPosting.ok === false) {
      return { ok: false, error: `فشل الترحيل المحاسبي: ${ledgerPosting.error}`, ledgerPosting };
    }

    const movement = {
      id: `MOV-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      reference,
      type: 'purchase_receipt',
      date: payload.date || new Date().toISOString(),
      organization_id: orgId,
      branch_id: branchId,
      cost_center_id: costCenterId,
      itemCode: item.itemCode,
      unit,
      enteredQty: qty,
      factorToBase: factor,
      baseQty,
      batchId,
      expiryDate,
      prevWac,
      newWac,
      totalCost: totalInventoryCost,
      afterBranchQty: branchBal.qty,
      afterTotalQty: getTotalBaseQty(item),
      journalEntryId: ledgerPosting?.entry?.id || null
    };

    state.movements.push(movement);
    saveInventoryState(orgId, state);
    const memoryLinks = linkInventoryMovementToMemory(orgId, movement);

    return {
      ok: true,
      organization_id: orgId,
      item: { ...item, totalQty: getTotalBaseQty(item) },
      movement,
      ledgerPosting,
      memoryLinks
    };
  }

  /**
   * 2. صرف مبيعات وتوليد قيد الإيرادات والضريبة + قيد تكلفة البضاعة المباعة (5010 مدين / 1031 دائن)
   */
  function recordSaleIssue(payload = {}, meta = {}) {
    const orgId = normalizeOrgId(meta.organization_id || payload.organization_id || 'default-org');
    const state = loadInventoryState(orgId);

    const item = state.items[String(payload.itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير موجود في المخزون: ${payload.itemCode}` };
    }

    const qty = Number(payload.qty || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: 'كمية البيع يجب أن تكون أكبر من صفر.' };
    }

    const unit = String(payload.unit || item.baseUnit).trim() || item.baseUnit;
    const factor = resolveFactorToBase(item, unit);
    if (!factor) {
      return { ok: false, error: `وحدة القياس (${unit}) غير معرّفة للصنف ${item.itemCode}.` };
    }

    const baseQty = roundQty(qty * factor);
    const branchId = String(payload.branch_id || meta.branch_id || 'main-branch').trim() || 'main-branch';
    const costCenterId = String(payload.cost_center_id || meta.cost_center_id || 'general-cc').trim() || 'general-cc';
    const branchBal = ensureBranchBalance(item, branchId);

    if (roundQty(branchBal.qty) < baseQty) {
      return {
        ok: false,
        error: `الرصيد المتاح في الفرع (${branchBal.qty}) أقل من الكمية المطلوبة (${baseQty}) للصنف ${item.itemCode}.`
      };
    }

    const batchCheck = consumeBatchStock(branchBal, baseQty, payload.batchId || null);
    if (!batchCheck.ok) {
      return { ok: false, error: batchCheck.error };
    }

    branchBal.qty = roundQty(Number(branchBal.qty || 0) - baseQty);
    const prevWac = item.wac;
    const cogsAmount = roundMoney(baseQty * prevWac);
    const netAmount = roundMoney(payload.netAmount ?? 0);
    const vatAmount = roundMoney(payload.vatAmount ?? 0);
    const reference = String(payload.reference || meta.reference || `SALE-${Date.now()}`).trim();

    const isCash = Boolean(payload.isCash);
    const paymentAccount = isCash ? payload.cashAccount || '1011' : '1021';
    const revenueAccount = payload.revenueAccount || '4011';
    const inventoryAccount = payload.inventoryAccount || '1031';
    const cogsAccount = payload.cogsAccount || '5010';

    const lines = [];
    if (netAmount + vatAmount > 0) {
      lines.push({
        accountCode: paymentAccount,
        debit: roundMoney(netAmount + vatAmount),
        credit: 0,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `فاتورة مبيعات الصنف ${item.itemCode}`
      });
      if (netAmount > 0) {
        lines.push({
          accountCode: revenueAccount,
          debit: 0,
          credit: netAmount,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: 'إيراد المبيعات'
        });
      }
      if (vatAmount > 0) {
        lines.push({
          accountCode: '2151',
          debit: 0,
          credit: vatAmount,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: 'ضريبة القيمة المضافة للمخرجات'
        });
      }
    }

    if (cogsAmount > 0) {
      lines.push({
        accountCode: cogsAccount,
        debit: cogsAmount,
        credit: 0,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `تكلفة البضاعة المباعة (WAC: ${prevWac}) للصنف ${item.itemCode}`
      });
      lines.push({
        accountCode: inventoryAccount,
        debit: 0,
        credit: cogsAmount,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `خصم مخزون الصنف ${item.itemCode}`
      });
    }

    const ledgerPosting = postToLedgerIfAvailable(orgId, {
      reference,
      eventType: 'sale_issue_cogs',
      branch_id: branchId,
      cost_center_id: costCenterId,
      date: payload.date || meta.date,
      idempotencyKey: payload.idempotencyKey || meta.idempotencyKey || '',
      memo: payload.memo || `بيع واحتساب COGS للصنف ${item.itemCode}`,
      lines
    });

    if (ledgerPosting && ledgerPosting.ok === false) {
      return { ok: false, error: `فشل الترحيل المحاسبي: ${ledgerPosting.error}`, ledgerPosting };
    }

    const movement = {
      id: `MOV-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      reference,
      type: 'sale_issue',
      date: payload.date || new Date().toISOString(),
      organization_id: orgId,
      branch_id: branchId,
      cost_center_id: costCenterId,
      itemCode: item.itemCode,
      unit,
      enteredQty: qty,
      factorToBase: factor,
      baseQty,
      consumedBatches: batchCheck.consumed,
      prevWac,
      newWac: item.wac,
      totalCost: cogsAmount,
      afterBranchQty: branchBal.qty,
      afterTotalQty: getTotalBaseQty(item),
      journalEntryId: ledgerPosting?.entry?.id || null
    };

    state.movements.push(movement);
    saveInventoryState(orgId, state);
    const memoryLinks = linkInventoryMovementToMemory(orgId, movement);

    return {
      ok: true,
      organization_id: orgId,
      cogsAmount,
      item: { ...item, totalQty: getTotalBaseQty(item) },
      movement,
      ledgerPosting,
      memoryLinks
    };
  }

  /**
   * عكس التكلفة عند مرتجع المبيعات (1031 مدين / 5010 دائن) مع إعادة المخزون وتحديث WAC
   */
  function recordSalesReturn(payload = {}, meta = {}) {
    const orgId = normalizeOrgId(meta.organization_id || payload.organization_id || 'default-org');
    const state = loadInventoryState(orgId);

    const item = state.items[String(payload.itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير موجود: ${payload.itemCode}` };
    }

    const qty = Number(payload.qty || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: 'كمية المرتجع يجب أن تكون أكبر من صفر.' };
    }

    const unit = String(payload.unit || item.baseUnit).trim() || item.baseUnit;
    const factor = resolveFactorToBase(item, unit);
    if (!factor) {
      return { ok: false, error: `وحدة القياس (${unit}) غير معرّفة للصنف ${item.itemCode}.` };
    }

    const baseQty = roundQty(qty * factor);
    const branchId = String(payload.branch_id || meta.branch_id || 'main-branch').trim() || 'main-branch';
    const costCenterId = String(payload.cost_center_id || meta.cost_center_id || 'general-cc').trim() || 'general-cc';
    const branchBal = ensureBranchBalance(item, branchId);

    const prevTotalQty = getTotalBaseQty(item);
    const prevWac = item.wac;
    const returnUnitCost =
      typeof payload.returnUnitCost === 'number' && Number.isFinite(payload.returnUnitCost) && payload.returnUnitCost > 0
        ? roundUnitCost(payload.returnUnitCost)
        : prevWac;
    const reversalCogsAmount = roundMoney(baseQty * returnUnitCost);

    const nextTotalQty = roundQty(prevTotalQty + baseQty);
    const nextTotalValue = roundMoney(prevTotalQty * prevWac + reversalCogsAmount);
    const newWac = nextTotalQty > 0 ? roundUnitCost(nextTotalValue / nextTotalQty) : prevWac;

    branchBal.qty = roundQty(Number(branchBal.qty || 0) + baseQty);
    addBatchStock(branchBal, baseQty, payload.batchId || 'RETURN-BATCH', payload.expiryDate || null);
    item.wac = newWac;

    const returnNetAmount = roundMoney(payload.netAmount ?? 0);
    const returnVatAmount = roundMoney(payload.vatAmount ?? 0);
    const isCash = Boolean(payload.isCash);
    const settlementAccount = isCash ? payload.cashAccount || '1011' : '1021';
    const returnsAccount = payload.returnsAccount || '4020';
    const inventoryAccount = payload.inventoryAccount || '1031';
    const cogsAccount = payload.cogsAccount || '5010';
    const reference = String(payload.reference || meta.reference || `SRET-${Date.now()}`).trim();

    const lines = [];
    if (reversalCogsAmount > 0) {
      lines.push({
        accountCode: inventoryAccount,
        debit: reversalCogsAmount,
        credit: 0,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `إعادة مخزون مرتجع مبيعات الصنف ${item.itemCode}`
      });
      lines.push({
        accountCode: cogsAccount,
        debit: 0,
        credit: reversalCogsAmount,
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: `عكس تكلفة البضاعة المباعة للمرتجع ${item.itemCode}`
      });
    }

    if (returnNetAmount + returnVatAmount > 0) {
      if (returnNetAmount > 0) {
        lines.push({
          accountCode: returnsAccount,
          debit: returnNetAmount,
          credit: 0,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: 'مردودات ومسموحات المبيعات'
        });
      }
      if (returnVatAmount > 0) {
        lines.push({
          accountCode: '2151',
          debit: returnVatAmount,
          credit: 0,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: 'عكس ضريبة المخرجات على المرتجع'
        });
      }
      lines.push({
        accountCode: settlementAccount,
        debit: 0,
        credit: roundMoney(returnNetAmount + returnVatAmount),
        itemCode: item.itemCode,
        branch_id: branchId,
        cost_center_id: costCenterId,
        memo: 'تسوية ذمم/نقدية مرتجع المبيعات'
      });
    }

    const ledgerPosting = postToLedgerIfAvailable(orgId, {
      reference,
      eventType: 'sales_return_reversal',
      branch_id: branchId,
      cost_center_id: costCenterId,
      date: payload.date || meta.date,
      idempotencyKey: payload.idempotencyKey || meta.idempotencyKey || '',
      memo: payload.memo || `مرتجع مبيعات وعكس تكلفة ${item.itemCode}`,
      lines
    });

    if (ledgerPosting && ledgerPosting.ok === false) {
      return { ok: false, error: `فشل الترحيل المحاسبي: ${ledgerPosting.error}`, ledgerPosting };
    }

    const movement = {
      id: `MOV-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      reference,
      type: 'sales_return',
      date: payload.date || new Date().toISOString(),
      organization_id: orgId,
      branch_id: branchId,
      cost_center_id: costCenterId,
      itemCode: item.itemCode,
      unit,
      enteredQty: qty,
      factorToBase: factor,
      baseQty,
      prevWac,
      newWac,
      totalCost: reversalCogsAmount,
      afterBranchQty: branchBal.qty,
      afterTotalQty: getTotalBaseQty(item),
      journalEntryId: ledgerPosting?.entry?.id || null
    };

    state.movements.push(movement);
    saveInventoryState(orgId, state);
    const memoryLinks = linkInventoryMovementToMemory(orgId, movement);

    return {
      ok: true,
      organization_id: orgId,
      reversalCogsAmount,
      item: { ...item, totalQty: getTotalBaseQty(item) },
      movement,
      ledgerPosting,
      memoryLinks
    };
  }

  /**
   * 3. التحويل المخزني بين الفروع مع الحفاظ على WAC وتاريخ الصلاحية
   */
  function transferBetweenBranches(payload = {}, meta = {}) {
    const orgId = normalizeOrgId(meta.organization_id || payload.organization_id || 'default-org');
    const state = loadInventoryState(orgId);

    const item = state.items[String(payload.itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير موجود: ${payload.itemCode}` };
    }

    const fromBranchId = String(payload.fromBranchId || payload.branch_id || '').trim();
    const toBranchId = String(payload.toBranchId || payload.targetBranchId || '').trim();
    if (!fromBranchId || !toBranchId || fromBranchId === toBranchId) {
      return { ok: false, error: 'يجب تحديد فرع مصدر وفرع مستهدف مختلفين للتحويل المخزني.' };
    }

    const qty = Number(payload.qty || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: 'كمية التحويل يجب أن تكون أكبر من صفر.' };
    }

    const unit = String(payload.unit || item.baseUnit).trim() || item.baseUnit;
    const factor = resolveFactorToBase(item, unit);
    if (!factor) {
      return { ok: false, error: `وحدة القياس (${unit}) غير معرّفة للصنف ${item.itemCode}.` };
    }

    const baseQty = roundQty(qty * factor);
    const fromBal = ensureBranchBalance(item, fromBranchId);
    if (roundQty(fromBal.qty) < baseQty) {
      return {
        ok: false,
        error: `الرصيد في الفرع المصدر (${fromBranchId}: ${fromBal.qty}) غير كافٍ للتحويل (${baseQty}).`
      };
    }

    const batchCheck = consumeBatchStock(fromBal, baseQty, payload.batchId || null);
    if (!batchCheck.ok) {
      return { ok: false, error: batchCheck.error };
    }

    fromBal.qty = roundQty(Number(fromBal.qty || 0) - baseQty);
    const toBal = ensureBranchBalance(item, toBranchId);
    toBal.qty = roundQty(Number(toBal.qty || 0) + baseQty);

    for (const cBatch of batchCheck.consumed) {
      addBatchStock(toBal, cBatch.qty, cBatch.batchId, cBatch.expiryDate);
    }

    const transferCost = roundMoney(baseQty * item.wac);
    const reference = String(payload.reference || meta.reference || `TRF-${Date.now()}`).trim();

    const movement = {
      id: `MOV-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      reference,
      type: 'branch_transfer',
      date: payload.date || new Date().toISOString(),
      organization_id: orgId,
      branch_id: fromBranchId,
      targetBranchId: toBranchId,
      cost_center_id: String(payload.cost_center_id || meta.cost_center_id || 'general-cc').trim(),
      itemCode: item.itemCode,
      unit,
      enteredQty: qty,
      factorToBase: factor,
      baseQty,
      consumedBatches: batchCheck.consumed,
      prevWac: item.wac,
      newWac: item.wac,
      totalCost: transferCost,
      fromBranchQty: fromBal.qty,
      toBranchQty: toBal.qty,
      afterBranchQty: toBal.qty,
      afterTotalQty: getTotalBaseQty(item),
      journalEntryId: null
    };

    state.movements.push(movement);
    saveInventoryState(orgId, state);
    const memoryLinks = linkInventoryMovementToMemory(orgId, movement);

    return {
      ok: true,
      organization_id: orgId,
      fromBranchId,
      toBranchId,
      transferCost,
      item: { ...item, totalQty: getTotalBaseQty(item) },
      movement,
      memoryLinks
    };
  }

  /**
   * 3. تسويات الجرد (العجز والزيادة إلى حساب 5030 مع المخزون 1031)
   */
  function recordStockAdjustment(payload = {}, meta = {}) {
    const orgId = normalizeOrgId(meta.organization_id || payload.organization_id || 'default-org');
    const state = loadInventoryState(orgId);

    const item = state.items[String(payload.itemCode || '').trim()];
    if (!item) {
      return { ok: false, error: `الصنف غير موجود: ${payload.itemCode}` };
    }

    const branchId = String(payload.branch_id || meta.branch_id || 'main-branch').trim() || 'main-branch';
    const costCenterId = String(payload.cost_center_id || meta.cost_center_id || 'general-cc').trim() || 'general-cc';
    const unit = String(payload.unit || item.baseUnit).trim() || item.baseUnit;
    const factor = resolveFactorToBase(item, unit);
    if (!factor) {
      return { ok: false, error: `وحدة القياس (${unit}) غير معرّفة للصنف ${item.itemCode}.` };
    }

    const branchBal = ensureBranchBalance(item, branchId);
    const currentBranchQty = roundQty(Number(branchBal.qty || 0));

    let deltaBaseQty = 0;
    if (typeof payload.countedQty === 'number' && Number.isFinite(payload.countedQty)) {
      const countedBase = roundQty(payload.countedQty * factor);
      if (countedBase < 0) {
        return { ok: false, error: 'الكمية المجرودة لا يمكن أن تكون سالبة.' };
      }
      deltaBaseQty = roundQty(countedBase - currentBranchQty);
    } else if (typeof payload.deltaQty === 'number' && Number.isFinite(payload.deltaQty)) {
      deltaBaseQty = roundQty(payload.deltaQty * factor);
    } else {
      return { ok: false, error: 'يجب تحديد countedQty أو deltaQty لتسوية الجرد.' };
    }

    if (Math.abs(deltaBaseQty) < 0.0001) {
      return { ok: true, noAdjustment: true, deltaBaseQty: 0, message: 'لا يوجد فرق جرد للتسوية.' };
    }

    const prevWac = item.wac;
    const prevTotalQty = getTotalBaseQty(item);
    const adjustmentAccount = payload.adjustmentAccount || '5030';
    const inventoryAccount = payload.inventoryAccount || '1031';
    const reference = String(payload.reference || meta.reference || `ADJ-${Date.now()}`).trim();

    let adjustmentValue = 0;
    let adjustmentType = 'stock_adjustment';
    const lines = [];

    if (deltaBaseQty < 0) {
      // عجز أو تلف مخزون -> مدين 5030، دائن 1031
      const shortageQty = roundQty(Math.abs(deltaBaseQty));
      if (currentBranchQty < shortageQty) {
        return { ok: false, error: 'كمية العجز أكبر من الرصيد المتاح في الفرع.' };
      }
      const batchCheck = consumeBatchStock(branchBal, shortageQty, payload.batchId || null);
      if (!batchCheck.ok) {
        return { ok: false, error: batchCheck.error };
      }
      branchBal.qty = roundQty(currentBranchQty - shortageQty);
      adjustmentValue = roundMoney(shortageQty * prevWac);
      adjustmentType = 'stock_shortage';

      if (adjustmentValue > 0) {
        lines.push({
          accountCode: adjustmentAccount,
          debit: adjustmentValue,
          credit: 0,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: `تسوية عجز/تلف مخزون للصنف ${item.itemCode}`
        });
        lines.push({
          accountCode: inventoryAccount,
          debit: 0,
          credit: adjustmentValue,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: `خصم عجز/تلف المخزون للصنف ${item.itemCode}`
        });
      }
    } else {
      // زيادة مخزون -> مدين 1031، دائن 5030 مع إعادة حساب WAC
      const excessQty = roundQty(deltaBaseQty);
      adjustmentValue = roundMoney(excessQty * prevWac);
      adjustmentType = 'stock_excess';

      branchBal.qty = roundQty(currentBranchQty + excessQty);
      addBatchStock(branchBal, excessQty, payload.batchId || 'ADJ-EXCESS-BATCH', payload.expiryDate || null);

      const nextTotalQty = roundQty(prevTotalQty + excessQty);
      const nextTotalValue = roundMoney(prevTotalQty * prevWac + adjustmentValue);
      item.wac = nextTotalQty > 0 ? roundUnitCost(nextTotalValue / nextTotalQty) : prevWac;

      if (adjustmentValue > 0) {
        lines.push({
          accountCode: inventoryAccount,
          debit: adjustmentValue,
          credit: 0,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: `إضافة فائض/زيادة جرد للصنف ${item.itemCode}`
        });
        lines.push({
          accountCode: adjustmentAccount,
          debit: 0,
          credit: adjustmentValue,
          itemCode: item.itemCode,
          branch_id: branchId,
          cost_center_id: costCenterId,
          memo: `تسوية زيادة جرد على الحساب 5030 للصنف ${item.itemCode}`
        });
      }
    }

    const ledgerPosting =
      lines.length >= 2
        ? postToLedgerIfAvailable(orgId, {
            reference,
            eventType: adjustmentType,
            branch_id: branchId,
            cost_center_id: costCenterId,
            date: payload.date || meta.date,
            idempotencyKey: payload.idempotencyKey || meta.idempotencyKey || '',
            memo: payload.memo || `تسوية جرد (${adjustmentType}) للصنف ${item.itemCode}`,
            lines
          })
        : { ok: true, skippedLedger: true, entry: null };

    if (ledgerPosting && ledgerPosting.ok === false) {
      return { ok: false, error: `فشل الترحيل المحاسبي للتسوية: ${ledgerPosting.error}`, ledgerPosting };
    }

    const movement = {
      id: `MOV-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      reference,
      type: adjustmentType,
      date: payload.date || new Date().toISOString(),
      organization_id: orgId,
      branch_id: branchId,
      cost_center_id: costCenterId,
      itemCode: item.itemCode,
      unit,
      enteredQty: roundQty(deltaBaseQty / factor),
      factorToBase: factor,
      baseQty: deltaBaseQty,
      prevWac,
      newWac: item.wac,
      totalCost: adjustmentValue,
      afterBranchQty: branchBal.qty,
      afterTotalQty: getTotalBaseQty(item),
      journalEntryId: ledgerPosting?.entry?.id || null
    };

    state.movements.push(movement);
    saveInventoryState(orgId, state);
    const memoryLinks = linkInventoryMovementToMemory(orgId, movement);

    return {
      ok: true,
      organization_id: orgId,
      adjustmentType,
      deltaBaseQty,
      adjustmentValue,
      item: { ...item, totalQty: getTotalBaseQty(item) },
      movement,
      ledgerPosting,
      memoryLinks
    };
  }

  function getItemSnapshot(itemCode, orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadInventoryState(cleanOrg);
    const item = state.items[String(itemCode || '').trim()] || null;
    if (!item) return null;
    return {
      ...item,
      totalQty: getTotalBaseQty(item),
      totalInventoryValue: roundMoney(getTotalBaseQty(item) * item.wac)
    };
  }

  function getStockValuationReport(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadInventoryState(cleanOrg);
    const items = Object.values(state.items).map((item) => {
      const totalQty = getTotalBaseQty(item);
      const totalValue = roundMoney(totalQty * item.wac);
      return {
        itemCode: item.itemCode,
        name: item.name,
        baseUnit: item.baseUnit,
        uoms: item.uoms,
        wac: item.wac,
        totalQty,
        totalValue,
        balancesByBranch: item.balancesByBranch
      };
    });

    const grandTotalValue = roundMoney(items.reduce((sum, i) => sum + i.totalValue, 0));

    return {
      ok: true,
      organization_id: cleanOrg,
      items,
      grandTotalValue,
      movementsCount: state.movements.length
    };
  }

  global.GC_INVENTORY_WAC = {
    STORAGE_PREFIX,
    normalizeOrgId,
    loadInventoryState,
    resetInventory,
    recordPurchaseReceipt,
    recordSaleIssue,
    recordSalesReturn,
    transferBetweenBranches,
    recordStockAdjustment,
    getItemSnapshot,
    getStockValuationReport
  };
})(window);
