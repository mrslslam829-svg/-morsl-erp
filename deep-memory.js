(function (global) {
  'use strict';

  const MEMORY_LIMIT_PER_BUCKET = 250;

  function round2(n) {
    return Number(Number(n || 0).toFixed(2));
  }

  function getState() {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        return global.GC_INFRA_SCALING.getUnifiedState() || {};
      } catch (_) {}
    }
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        return global.GC_ERP_CORE.getState() || {};
      } catch (_) {}
    }
    return {};
  }

  function saveState(st) {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.syncUnifiedState === 'function') {
      global.GC_INFRA_SCALING.syncUnifiedState(st);
    } else if (global.GC_CORE && typeof global.GC_CORE.saveDb === 'function') {
      try { global.GC_CORE.saveDb(); } catch (_) {}
    }
  }

  function getContext(input = {}) {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext(input);
    }
    const st = getState();
    return {
      organization_id: String(input.organization_id || st.meta?.organizationId || 'default-org').trim(),
      branch_id: String(input.branch_id || 'الفرع الرئيسي').trim(),
      actor: String(input.actor || 'مرسل').trim()
    };
  }

  function ensureMemoryStore(st) {
    if (!st.deepMemory || typeof st.deepMemory !== 'object') {
      st.deepMemory = {
        decisions: [],
        observations: []
      };
    }
    if (!Array.isArray(st.deepMemory.decisions)) st.deepMemory.decisions = [];
    if (!Array.isArray(st.deepMemory.observations)) st.deepMemory.observations = [];
    return st.deepMemory;
  }

  function rememberDecision(entry = {}) {
    const st = getState();
    const ctx = getContext(entry);
    const mem = ensureMemoryStore(st);

    const record = {
      id: `MEM-DEC-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`,
      organization_id: ctx.organization_id,
      branch_id: ctx.branch_id,
      actor: ctx.actor,
      topic: String(entry.topic || 'general').trim(),
      entityType: String(entry.entityType || 'system').trim(),
      entityId: String(entry.entityId || '').trim(),
      decision: String(entry.decision || '').trim(),
      rationale: String(entry.rationale || '').trim(),
      beforeSnapshot: entry.beforeSnapshot ?? null,
      afterSnapshot: entry.afterSnapshot ?? null,
      createdAt: new Date().toISOString()
    };

    mem.decisions.unshift(record);
    if (mem.decisions.length > MEMORY_LIMIT_PER_BUCKET) {
      mem.decisions.length = MEMORY_LIMIT_PER_BUCKET;
    }

    saveState(st);
    return { ok: true, memory: record };
  }

  function rememberObservation(obs = {}) {
    const st = getState();
    const ctx = getContext(obs);
    const mem = ensureMemoryStore(st);

    const record = {
      id: `MEM-OBS-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`,
      organization_id: ctx.organization_id,
      branch_id: ctx.branch_id,
      category: String(obs.category || 'pattern').trim(),
      severity: String(obs.severity || 'info').trim(),
      entityType: String(obs.entityType || 'general').trim(),
      entityId: String(obs.entityId || '').trim(),
      summary: String(obs.summary || '').trim(),
      metrics: obs.metrics && typeof obs.metrics === 'object' ? obs.metrics : {},
      createdAt: new Date().toISOString()
    };

    mem.observations.unshift(record);
    if (mem.observations.length > MEMORY_LIMIT_PER_BUCKET) {
      mem.observations.length = MEMORY_LIMIT_PER_BUCKET;
    }

    saveState(st);
    return { ok: true, observation: record };
  }

  function buildEntityMemory(entityType = 'sku', entityId = '', orgId = null) {
    const st = getState();
    const ctx = getContext({ organization_id: orgId });
    const activeOrg = ctx.organization_id;
    const type = String(entityType || 'sku').trim().toLowerCase();
    const id = String(entityId || '').trim();

    const byOrg = (arr) => (Array.isArray(arr) ? arr : []).filter(
      (x) => x && String(x.organization_id || 'default-org') === activeOrg
    );

    const sales = byOrg(st.sales);
    const purchases = byOrg(st.purchases);
    const returns = byOrg(st.returns);
    const mem = ensureMemoryStore(st);

    const relatedDecisions = mem.decisions.filter(
      (d) => String(d.organization_id || 'default-org') === activeOrg &&
        (!id || String(d.entityId) === id) &&
        (!type || String(d.entityType).toLowerCase() === type)
    );

    const relatedObservations = mem.observations.filter(
      (o) => String(o.organization_id || 'default-org') === activeOrg &&
        (!id || String(o.entityId) === id) &&
        (!type || String(o.entityType).toLowerCase() === type)
    );

    if (type === 'sku') {
      const item = (Array.isArray(st.items) ? st.items : []).find(
        (i) => i && String(i.sku) === id && (!i.organization_id || String(i.organization_id) === activeOrg)
      );
      const skuSales = sales.filter((s) => String(s.sku) === id);
      const skuPurchases = purchases.filter((p) => String(p.sku) === id);
      const skuReturns = returns.filter((r) => String(r.sku) === id);

      const soldQty = round2(skuSales.reduce((acc, s) => acc + Number(s.qty || 0), 0));
      const purchasedQty = round2(skuPurchases.reduce((acc, p) => acc + Number(p.qty || 0), 0));
      const returnedQty = round2(skuReturns.reduce((acc, r) => acc + Number(r.qty || 0), 0));

      return {
        ok: true,
        organization_id: activeOrg,
        entityType: 'sku',
        entityId: id,
        currentItem: item || null,
        stats: {
          purchasedQty,
          soldQty,
          returnedQty,
          purchasesCount: skuPurchases.length,
          salesCount: skuSales.length,
          returnsCount: skuReturns.length
        },
        decisionsCount: relatedDecisions.length,
        observationsCount: relatedObservations.length,
        recentDecisions: relatedDecisions.slice(0, 10),
        recentObservations: relatedObservations.slice(0, 10)
      };
    }

    const partySales = sales.filter((s) => String(s.customer || '') === id);
    const partyPurchases = purchases.filter((p) => String(p.supplier || '') === id);
    const partyReturns = returns.filter((r) => String(r.partyName || '') === id);

    return {
      ok: true,
      organization_id: activeOrg,
      entityType: type,
      entityId: id,
      stats: {
        salesCount: partySales.length,
        salesTotal: round2(partySales.reduce((a, b) => a + Number(b.grossBase ?? b.total ?? 0), 0)),
        purchasesCount: partyPurchases.length,
        purchasesTotal: round2(partyPurchases.reduce((a, b) => a + Number(b.grossBase ?? b.total ?? 0), 0)),
        returnsCount: partyReturns.length,
        returnsTotal: round2(partyReturns.reduce((a, b) => a + Number(b.amount || 0), 0))
      },
      decisionsCount: relatedDecisions.length,
      observationsCount: relatedObservations.length,
      recentDecisions: relatedDecisions.slice(0, 10),
      recentObservations: relatedObservations.slice(0, 10)
    };
  }

  function scanOperationalPatterns(orgId = null) {
    const st = getState();
    const ctx = getContext({ organization_id: orgId });
    const activeOrg = ctx.organization_id;
    const patterns = [];

    const returns = (Array.isArray(st.returns) ? st.returns : []).filter(
      (r) => r && String(r.organization_id || 'default-org') === activeOrg
    );
    if (returns.length >= 3) {
      const totalRet = round2(returns.reduce((a, b) => a + Number(b.amount || 0), 0));
      patterns.push({
        code: 'HIGH_RETURN_FREQUENCY',
        severity: 'warning',
        summary: `تم رصد ${returns.length} عمليات مرتجع بإجمالي ${totalRet} داخل المنشأة.`,
        count: returns.length,
        totalAmount: totalRet
      });
    }

    const queue = (Array.isArray(st.syncQueue) ? st.syncQueue : []).filter(
      (q) => q && String(q.organization_id || 'default-org') === activeOrg
    );
    const conflicts = queue.filter((q) => q.status === 'conflict');
    const pending = queue.filter((q) => q.status === 'pending');

    if (conflicts.length > 0) {
      patterns.push({
        code: 'SYNC_CONFLICTS_PRESENT',
        severity: 'error',
        summary: `توجد ${conflicts.length} مهمة متعارضة في طابور المزامنة تحتاج تسوية صريحة.`,
        count: conflicts.length
      });
    }

    if (pending.length >= 10) {
      patterns.push({
        code: 'LARGE_PENDING_SYNC_QUEUE',
        severity: 'warning',
        summary: `تراكم ${pending.length} مهمة بانتظار المزامنة في الطابور.`,
        count: pending.length
      });
    }

    return {
      ok: true,
      organization_id: activeOrg,
      scannedAt: new Date().toISOString(),
      patternsCount: patterns.length,
      patterns
    };
  }

  function recallContext(entityType = 'sku', entityId = '', orgId = null) {
    const memory = buildEntityMemory(entityType, entityId, orgId);
    const patterns = scanOperationalPatterns(orgId);

    return {
      ok: true,
      recalledAt: new Date().toISOString(),
      memory,
      patterns: patterns.patterns
    };
  }

  global.GC_DEEP_MEMORY = {
    rememberDecision,
    rememberObservation,
    buildEntityMemory,
    scanOperationalPatterns,
    recallContext
  };
})(window);
