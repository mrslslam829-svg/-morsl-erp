(function (global) {
  'use strict';

  const MFG_BOM_STORAGE_PREFIX = 'gc_mfg_bom_v1__';
  const FALLBACK_ORG_ID = '3d0bb72c-eb88-4987-8683-dc63d452a26c';

  function getConfiguredOrgId() {
    if (global.MORSL_ERP_ORG_ID && String(global.MORSL_ERP_ORG_ID).trim()) {
      return String(global.MORSL_ERP_ORG_ID).trim();
    }

    const cfg =
      global.MorslSupabaseConfig ||
      global.SUPABASE_CONFIG ||
      global.GC_SUPABASE_CONFIG ||
      global.MORS_SUPABASE_CONFIG ||
      {};

    if (cfg.organizationId && String(cfg.organizationId).trim()) {
      return String(cfg.organizationId).trim();
    }
    if (cfg.defaultOrgId && String(cfg.defaultOrgId).trim()) {
      return String(cfg.defaultOrgId).trim();
    }
    return FALLBACK_ORG_ID;
  }

  function normalizeOrgId(orgId) {
    const configuredOrg = getConfiguredOrgId();
    const raw = String(orgId || '').trim();
    const candidate = (!raw || raw === 'default-org') && configuredOrg ? configuredOrg : raw;

    if (global.GC_INFRA_SCALING?.normalizeTenantContext) {
      const normalized =
        global.GC_INFRA_SCALING.normalizeTenantContext({ organization_id: candidate }).organization_id ||
        '';
      if (normalized && normalized !== 'default-org') {
        return normalized;
      }
      if (configuredOrg) {
        return configuredOrg;
      }
      return normalized || FALLBACK_ORG_ID;
    }

    return candidate || configuredOrg || FALLBACK_ORG_ID;
  }

  function getStorageKey(orgId) {
    return `${MFG_BOM_STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      boms: {}, // bomId -> bom definition
      workOrders: {}, // workOrderId -> work order record
      updatedAt: null
    };
  }

  function loadState(orgId = null) {
    const cleanOrg = normalizeOrgId(orgId);
    const fallback = createEmptyState(cleanOrg);
    try {
      const raw = global.localStorage?.getItem(getStorageKey(cleanOrg));
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        boms: parsed.boms && typeof parsed.boms === 'object' ? parsed.boms : {},
        workOrders:
          parsed.workOrders && typeof parsed.workOrders === 'object' ? parsed.workOrders : {},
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
      boms: state.boms || {},
      workOrders: state.workOrders || {},
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetManufacturingState(orgId = null) {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function logAuditAndMemory(orgId, action, reference, summary, details = {}, branchId = 'main-branch') {
    const cleanOrg = normalizeOrgId(orgId);
    try {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(cleanOrg, {
          action,
          resource: 'manufacturing_bom',
          reference,
          branch_id: branchId,
          status: 'success',
          details
        });
      }
      if (global.GC_DEEP_MEMORY?.recordObservation) {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: cleanOrg,
          category: 'manufacturing_bom',
          title: `${action}: ${reference}`,
          summary,
          tags: ['manufacturing', 'bom', 'work_order', action],
          metadata: details
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  function getItemWacFallback(orgId, itemCode, fallbackCost = 0) {
    const cleanOrg = normalizeOrgId(orgId);
    const advItem = global.GC_ADVANCED_INVENTORY_TRADE?.loadState
      ? global.GC_ADVANCED_INVENTORY_TRADE.loadState(cleanOrg)?.items?.[itemCode]
      : null;
    if (advItem && Number(advItem.wacBase || 0) > 0) {
      return roundMoney(advItem.wacBase);
    }

    const invItem = global.GC_INVENTORY_WAC?.loadInventoryState
      ? global.GC_INVENTORY_WAC.loadInventoryState(cleanOrg)?.items?.[itemCode]
      : null;
    if (invItem && Number(invItem.wac || 0) > 0) {
      return roundMoney(invItem.wac);
    }

    return roundMoney(fallbackCost || 0);
  }

  // ===========================================================================
  // 1. قوائم المواد (Bill of Materials - BOM)
  // ===========================================================================
  function upsertBom(orgId = null, bomInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const finishedGoodCode = String(bomInput.finishedGoodCode || '').trim();
    if (!finishedGoodCode) {
      return { ok: false, error: 'رمز المنتج تام الصنع (finishedGoodCode) مطلوب.' };
    }

    const bomId = String(bomInput.bomId || `BOM-${finishedGoodCode}`).trim();
    const components = (Array.isArray(bomInput.components) ? bomInput.components : []).map((c) => ({
      itemCode: String(c.itemCode || '').trim(),
      name: String(c.name || c.itemCode || 'مادة خام').trim(),
      qtyPerUnit: Number(c.qtyPerUnit ?? c.qty ?? 1),
      estimatedUnitCost: roundMoney(c.estimatedUnitCost ?? c.unitCost ?? 0)
    }));

    const laborAndOverheadPerUnit = roundMoney(
      bomInput.laborAndOverheadPerUnit ?? bomInput.overheadPerUnit ?? 0
    );

    const record = {
      bomId,
      finishedGoodCode,
      finishedGoodName: String(bomInput.finishedGoodName || finishedGoodCode).trim(),
      outputQtyPerBatch: Number(bomInput.outputQtyPerBatch || 1),
      components,
      laborAndOverheadPerUnit,
      updatedAt: new Date().toISOString()
    };

    state.boms[bomId] = record;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'mfg:upsert_bom',
      bomId,
      `حفظ قائمة المواد (${bomId}) للمنتج (${record.finishedGoodName})`,
      record
    );

    return { ok: true, organization_id: cleanOrg, bom: record };
  }

  function calculateBomUnitCost(orgId = null, bomId = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const bom = state.boms[String(bomId || '').trim()];
    if (!bom) {
      return { ok: false, error: `قائمة المواد غير موجودة: ${bomId}` };
    }

    let materialsCostPerUnit = 0;
    const details = [];

    for (const comp of bom.components || []) {
      const unitCost = getItemWacFallback(cleanOrg, comp.itemCode, comp.estimatedUnitCost);
      const lineCost = roundMoney(Number(comp.qtyPerUnit || 0) * unitCost);
      materialsCostPerUnit = roundMoney(materialsCostPerUnit + lineCost);
      details.push({
        itemCode: comp.itemCode,
        qtyPerUnit: comp.qtyPerUnit,
        unitCost,
        lineCost
      });
    }

    const overheadPerUnit = roundMoney(bom.laborAndOverheadPerUnit || 0);
    const estimatedUnitCost = roundMoney(materialsCostPerUnit + overheadPerUnit);

    return {
      ok: true,
      organization_id: cleanOrg,
      bomId: bom.bomId,
      finishedGoodCode: bom.finishedGoodCode,
      materialsCostPerUnit,
      overheadPerUnit,
      estimatedUnitCost,
      details
    };
  }

  // ===========================================================================
  // 2. أوامر الإنتاج والتنفيذ والإتمام (Work Orders)
  // ===========================================================================
  function createWorkOrder(orgId = null, woInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const bomId = String(woInput.bomId || '').trim();
    const bom = state.boms[bomId];
    if (!bom) {
      return { ok: false, error: `قائمة المواد غير موجودة: ${bomId}` };
    }

    const plannedQty = Math.max(1, Number(woInput.plannedQty ?? woInput.qty ?? 1));
    const costCalc = calculateBomUnitCost(cleanOrg, bomId);
    const estimatedTotalCost = roundMoney(
      (costCalc.ok ? costCalc.estimatedUnitCost : 0) * plannedQty
    );

    const workOrderId =
      String(woInput.workOrderId || '').trim() ||
      `WO-${Date.now().toString().slice(-6)}-${Math.random()
        .toString(36)
        .slice(2, 5)
        .toUpperCase()}`;

    const wo = {
      workOrderId,
      organization_id: cleanOrg,
      branch_id: String(woInput.branch_id || 'main-branch').trim(),
      bomId: bom.bomId,
      finishedGoodCode: bom.finishedGoodCode,
      finishedGoodName: bom.finishedGoodName,
      plannedQty,
      completedQty: 0,
      status: 'draft', // 'draft' | 'in_progress' | 'completed'
      estimatedTotalCost,
      actualTotalCost: 0,
      costVariance: 0,
      completionJournalEntryId: null,
      createdAt: new Date().toISOString()
    };

    state.workOrders[workOrderId] = wo;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'mfg:create_wo',
      workOrderId,
      `إنشاء أمر إنتاج (${workOrderId}) للمنتج (${wo.finishedGoodName}) بكمية ${plannedQty}`,
      wo,
      wo.branch_id
    );

    return { ok: true, organization_id: cleanOrg, workOrder: wo };
  }

  function startWorkOrder(orgId = null, workOrderId = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const wo = state.workOrders[String(workOrderId || '').trim()];
    if (!wo) return { ok: false, error: `أمر الإنتاج غير موجود: ${workOrderId}` };
    if (wo.status === 'completed') {
      return { ok: false, error: `أمر الإنتاج (${wo.workOrderId}) مكتمل بالفعل.` };
    }

    const bom = state.boms[wo.bomId];
    let materialsConsumedCost = 0;

    for (const comp of bom?.components || []) {
      const qtyToIssue = roundMoney(Number(comp.qtyPerUnit || 0) * Number(wo.plannedQty || 0));
      const unitCost = getItemWacFallback(cleanOrg, comp.itemCode, comp.estimatedUnitCost);
      materialsConsumedCost = roundMoney(materialsConsumedCost + qtyToIssue * unitCost);

      if (global.GC_INVENTORY_WAC?.recordStockMovement) {
        global.GC_INVENTORY_WAC.recordStockMovement({
          organization_id: cleanOrg,
          branch_id: wo.branch_id,
          itemCode: comp.itemCode,
          itemName: comp.name,
          movementType: 'production_issue',
          qty: -Math.abs(qtyToIssue),
          unitCost,
          reference: wo.workOrderId
        });
      }
    }

    wo.status = 'in_progress';
    wo.startedAt = new Date().toISOString();
    wo.materialsConsumedCost = materialsConsumedCost;
    state.workOrders[wo.workOrderId] = wo;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'mfg:start_wo',
      wo.workOrderId,
      `بدء تنفيذ أمر الإنتاج (${wo.workOrderId}) وصرف المواد الخام`,
      wo,
      wo.branch_id
    );

    return { ok: true, organization_id: cleanOrg, workOrder: wo };
  }

  function completeWorkOrder(orgId = null, workOrderId = '', opts = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const wo = state.workOrders[String(workOrderId || '').trim()];
    if (!wo) return { ok: false, error: `أمر الإنتاج غير موجود: ${workOrderId}` };
    if (wo.status === 'completed') {
      return { ok: false, error: `أمر الإنتاج (${wo.workOrderId}) مكتمل مسبقاً.` };
    }

    const bom = state.boms[wo.bomId] || { components: [], laborAndOverheadPerUnit: 0 };
    const completedQty = Math.max(1, Number(opts.completedQty ?? wo.plannedQty ?? 1));

    let actualMaterialsCost = 0;
    for (const comp of bom.components || []) {
      const qtyUsed = roundMoney(Number(comp.qtyPerUnit || 0) * completedQty);
      const unitCost = getItemWacFallback(cleanOrg, comp.itemCode, comp.estimatedUnitCost);
      actualMaterialsCost = roundMoney(actualMaterialsCost + qtyUsed * unitCost);
    }

    const actualOverhead =
      typeof opts.actualOverhead === 'number'
        ? roundMoney(opts.actualOverhead)
        : roundMoney(Number(bom.laborAndOverheadPerUnit || 0) * completedQty);

    const actualTotalCost = roundMoney(actualMaterialsCost + actualOverhead);
    const actualUnitCost = roundMoney(actualTotalCost / completedQty);
    const costVariance = roundMoney(actualTotalCost - Number(wo.estimatedTotalCost || 0));

    if (global.GC_INVENTORY_WAC?.recordStockMovement) {
      global.GC_INVENTORY_WAC.recordStockMovement({
        organization_id: cleanOrg,
        branch_id: wo.branch_id,
        itemCode: wo.finishedGoodCode,
        itemName: wo.finishedGoodName,
        movementType: 'production_receipt',
        qty: completedQty,
        unitCost: actualUnitCost,
        reference: wo.workOrderId
      });
    }

    let journalEntryId = null;
    if (actualTotalCost > 0 && global.GC_GENERAL_LEDGER?.postJournalEntry) {
      const fgAccount = String(opts.finishedGoodsAccount || '1031').trim();
      const wipOrRawAccount = String(opts.rawMaterialsAccount || '1032').trim();
      const overheadAccount = String(opts.overheadAccount || '5120').trim();

      const glLines = [{ accountCode: fgAccount, debit: actualTotalCost, credit: 0, memo: `إنتاج تام ${wo.workOrderId}` }];
      if (actualMaterialsCost > 0) {
        glLines.push({
          accountCode: wipOrRawAccount,
          debit: 0,
          credit: actualMaterialsCost,
          memo: `مواد خام مصروفة للأمر ${wo.workOrderId}`
        });
      }
      if (actualOverhead > 0) {
        glLines.push({
          accountCode: overheadAccount,
          debit: 0,
          credit: actualOverhead,
          memo: `أجور وتكاليف تشغيل للأمر ${wo.workOrderId}`
        });
      }

      const posting = global.GC_GENERAL_LEDGER.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: wo.branch_id,
        reference: `MFG-DONE-${wo.workOrderId}`,
        eventType: 'work_order_completion',
        idempotencyKey: opts.idempotencyKey || `idem-mfg-${cleanOrg}-${wo.workOrderId}`,
        memo: `إتمام أمر الإنتاج (${wo.workOrderId}) للمنتج (${wo.finishedGoodName})`,
        lines: glLines
      });

      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
      journalEntryId = posting?.entry?.id || null;
    }

    wo.status = 'completed';
    wo.completedQty = completedQty;
    wo.actualMaterialsCost = actualMaterialsCost;
    wo.actualOverhead = actualOverhead;
    wo.actualTotalCost = actualTotalCost;
    wo.actualUnitCost = actualUnitCost;
    wo.costVariance = costVariance;
    wo.completionJournalEntryId = journalEntryId;
    wo.completedAt = new Date().toISOString();

    state.workOrders[wo.workOrderId] = wo;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'mfg:complete_wo',
      wo.workOrderId,
      `إتمام أمر الإنتاج (${wo.workOrderId}) بتكلفة فعلية ${actualTotalCost} وانحراف ${costVariance}`,
      wo,
      wo.branch_id
    );

    return { ok: true, organization_id: cleanOrg, workOrder: wo };
  }

  function getSnapshot(orgId = null) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const wos = Object.values(state.workOrders || {});
    const completedCount = wos.filter((w) => w.status === 'completed').length;

    return {
      organization_id: cleanOrg,
      bomsCount: Object.keys(state.boms || {}).length,
      workOrdersCount: wos.length,
      completedWorkOrdersCount: completedCount,
      updatedAt: state.updatedAt
    };
  }

  function bindToUI(targetSelectorOrEl = null, orgId = null) {
    const snap = getSnapshot(orgId);
    if (targetSelectorOrEl && typeof document !== 'undefined') {
      const el =
        typeof targetSelectorOrEl === 'string'
          ? document.querySelector(targetSelectorOrEl)
          : targetSelectorOrEl;
      if (el) {
        el.dataset.gcMfgBomSnap = JSON.stringify(snap);
      }
    }
    if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      global.dispatchEvent(new CustomEvent('gc:mfg_bom_updated', { detail: snap }));
    }
    return snap;
  }

  global.GC_MANUFACTURING_BOM_ENGINE = {
    MFG_BOM_STORAGE_PREFIX,
    normalizeOrgId,
    loadState,
    resetManufacturingState,
    upsertBom,
    calculateBomUnitCost,
    createWorkOrder,
    startWorkOrder,
    completeWorkOrder,
    getSnapshot,
    bindToUI
  };
})(window);
