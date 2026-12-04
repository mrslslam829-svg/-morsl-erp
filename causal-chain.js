(function (global) {
  'use strict';

  function getState() {
    let baseState = {};
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        baseState = global.GC_INFRA_SCALING.getUnifiedState() || {};
      } catch (_) {}
    } else if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        baseState = global.GC_ERP_CORE.getState() || {};
      } catch (_) {}
    }

    if (!baseState.deepMemory || typeof baseState.deepMemory !== 'object') {
      baseState.deepMemory = { decisions: [], observations: [] };
    }
    if (!Array.isArray(baseState.deepMemory.decisions)) baseState.deepMemory.decisions = [];
    if (!Array.isArray(baseState.deepMemory.observations)) baseState.deepMemory.observations = [];

    return baseState;
  }

  function getOrgId(orgId = null) {
    if (orgId) return String(orgId).trim();
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function') {
      return global.GC_INFRA_SCALING.normalizeTenantContext().organization_id;
    }
    return getState().meta?.organizationId || 'default-org';
  }

  function byOrg(arr, orgId) {
    return (Array.isArray(arr) ? arr : []).filter(
      (item) => item && String(item.organization_id || 'default-org') === String(orgId)
    );
  }

  function linkCauseAndEffect(cause = {}, effect = {}, orgId = null) {
    const activeOrg = getOrgId(orgId);
    const mem = global.GC_DEEP_MEMORY;
    if (!mem || typeof mem.rememberDecision !== 'function') {
      return { ok: false, message: 'طبقة الذاكرة العميقة غير متاحة.' };
    }

    const causeSummary = String(cause.summary || cause.event || cause.id || 'سبب غير محدد').trim();
    const effectSummary = String(effect.summary || effect.decision || effect.id || 'نتيجة غير محددة').trim();

    const res = mem.rememberDecision({
      organization_id: activeOrg,
      topic: 'causal_link',
      entityType: String(effect.entityType || cause.entityType || 'chain').trim(),
      entityId: String(effect.entityId || cause.entityId || '').trim(),
      decision: effectSummary,
      rationale: `السبب: ${causeSummary} => النتيجة: ${effectSummary}`,
      beforeSnapshot: cause,
      afterSnapshot: effect
    });

    if (res && res.ok && res.memory) {
      const st = getState();
      if (!st.deepMemory.decisions.some((d) => d && d.id === res.memory.id)) {
        st.deepMemory.decisions.unshift(res.memory);
      }
    }

    return res;
  }

  function traceCausalChain(queryRef = '', orgId = null) {
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const q = String(queryRef || '').trim().toLowerCase();

    const matchText = (val) => (!q ? true : String(val || '').toLowerCase().includes(q));

    const sales = byOrg(st.sales, activeOrg).filter(
      (s) => matchText(s.id) || matchText(s.idempotencyKey) || matchText(s.sku) || matchText(s.customer)
    );
    const purchases = byOrg(st.purchases, activeOrg).filter(
      (p) => matchText(p.id) || matchText(p.idempotencyKey) || matchText(p.sku) || matchText(p.supplier)
    );
    const returns = byOrg(st.returns, activeOrg).filter(
      (r) => matchText(r.id) || matchText(r.idempotencyKey) || matchText(r.ref) || matchText(r.sku) || matchText(r.partyName)
    );
    const journals = byOrg(st.journals, activeOrg).filter(
      (j) => matchText(j.id) || matchText(j.idempotencyKey) || matchText(j.description) || matchText(j.debitAcc) || matchText(j.creditAcc)
    );
    const approvals = byOrg(st.approvals, activeOrg).filter(
      (a) => matchText(a.id) || matchText(a.refId) || matchText(a.title) || matchText(a.module)
    );

    let decisions = byOrg(st.deepMemory?.decisions, activeOrg).filter(
      (d) => matchText(d.id) || matchText(d.entityId) || matchText(d.decision) || matchText(d.rationale) || matchText(d.topic)
    );
    let observations = byOrg(st.deepMemory?.observations, activeOrg).filter(
      (o) => matchText(o.id) || matchText(o.entityId) || matchText(o.summary) || matchText(o.category)
    );

    if (decisions.length === 0 && observations.length === 0 && global.GC_DEEP_MEMORY && typeof global.GC_DEEP_MEMORY.buildEntityMemory === 'function' && q) {
      try {
        const em = global.GC_DEEP_MEMORY.buildEntityMemory('sku', queryRef, activeOrg);
        if (em && em.ok) {
          decisions = (em.recentDecisions || []).filter(
            (d) => matchText(d.id) || matchText(d.entityId) || matchText(d.decision) || matchText(d.rationale)
          );
          observations = (em.recentObservations || []).filter(
            (o) => matchText(o.id) || matchText(o.entityId) || matchText(o.summary) || matchText(o.category)
          );
        }
      } catch (_) {}
    }

    const timeline = [
      ...sales.map((x) => ({ layer: 'sales', ref: x.id || x.idempotencyKey, time: x.createdAt || x.date || '', summary: `بيع ${x.sku || ''} (${x.qty || 0})` })),
      ...purchases.map((x) => ({ layer: 'purchases', ref: x.id || x.idempotencyKey, time: x.createdAt || x.date || '', summary: `شراء ${x.sku || ''} (${x.qty || 0})` })),
      ...returns.map((x) => ({ layer: 'returns', ref: x.id || x.idempotencyKey, time: x.createdAt || x.date || '', summary: `مرتجع ${x.ref || x.id || ''} (${x.qty || 0})` })),
      ...journals.map((x) => ({ layer: 'journals', ref: x.id || x.idempotencyKey, time: x.createdAt || x.date || '', summary: `قيد ${x.debitAcc} -> ${x.creditAcc} (${x.amount || 0})` })),
      ...approvals.map((x) => ({ layer: 'approvals', ref: x.id, time: x.createdAt || '', summary: `اعتماد ${x.title} [${x.status}]` })),
      ...observations.map((x) => ({ layer: 'memory.observations', ref: x.id, time: x.createdAt || '', summary: `ملاحظة: ${x.summary}` })),
      ...decisions.map((x) => ({ layer: 'memory.decisions', ref: x.id, time: x.createdAt || '', summary: `قرار: ${x.decision} (${x.rationale})` }))
    ];

    return {
      ok: true,
      organization_id: activeOrg,
      query: queryRef,
      totalLinks: timeline.length,
      timeline
    };
  }

  function getMemoryDepthSummary(orgId = null) {
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const decisions = byOrg(st.deepMemory?.decisions, activeOrg);
    const observations = byOrg(st.deepMemory?.observations, activeOrg);
    const items = byOrg(st.items, activeOrg);

    return {
      ok: true,
      organization_id: activeOrg,
      decisionsCount: decisions.length,
      observationsCount: observations.length,
      trackedItemsCount: items.length
    };
  }

  global.GC_CAUSAL_CHAIN = {
    linkCauseAndEffect,
    traceCausalChain,
    getMemoryDepthSummary
  };
})(window);
