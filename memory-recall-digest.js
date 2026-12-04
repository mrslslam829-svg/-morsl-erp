(function (global) {
  'use strict';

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

  function scoreMatch(text, queryTokens) {
    const hay = String(text || '').toLowerCase();
    if (!hay || !queryTokens.length) return 0;
    let score = 0;
    for (const token of queryTokens) {
      if (hay.includes(token)) score += 1;
    }
    return score;
  }

  function findSimilarPrecedents(query = {}, orgId = null, limit = 8) {
    const activeOrg = getOrgId(orgId);
    const st = getState();
    const safeLimit = Math.max(1, Math.min(Number(limit || 8), 30));

    const terms = [
      query.entityId,
      query.entityType,
      query.topic,
      query.keyword
    ]
      .filter(Boolean)
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean);

    const decisions = byOrg(st.deepMemory?.decisions, activeOrg).map((d) => {
      const text = `${d.entityId || ''} ${d.entityType || ''} ${d.topic || ''} ${d.decision || ''} ${d.rationale || ''}`;
      return {
        kind: 'decision',
        id: d.id,
        score: scoreMatch(text, terms),
        createdAt: d.createdAt,
        title: d.decision || d.topic || d.id,
        rationale: d.rationale || '',
        entityId: d.entityId || ''
      };
    });

    const observations = byOrg(st.deepMemory?.observations, activeOrg).map((o) => {
      const text = `${o.entityId || ''} ${o.entityType || ''} ${o.category || ''} ${o.summary || ''}`;
      return {
        kind: 'observation',
        id: o.id,
        score: scoreMatch(text, terms),
        createdAt: o.createdAt,
        severity: o.severity || 'info',
        title: o.summary || o.category || o.id,
        entityId: o.entityId || ''
      };
    });

    const combined = [...decisions, ...observations]
      .filter((item) => (terms.length === 0 ? true : item.score > 0))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      })
      .slice(0, safeLimit);

    return {
      ok: true,
      organization_id: activeOrg,
      matchedCount: combined.length,
      precedents: combined
    };
  }

  function buildOrgMemoryDigest(orgId = null) {
    const activeOrg = getOrgId(orgId);
    const st = getState();

    const decisions = byOrg(st.deepMemory?.decisions, activeOrg);
    const observations = byOrg(st.deepMemory?.observations, activeOrg);

    const patternsScan = global.GC_DEEP_MEMORY && typeof global.GC_DEEP_MEMORY.scanOperationalPatterns === 'function'
      ? global.GC_DEEP_MEMORY.scanOperationalPatterns(activeOrg)
      : { patterns: [] };

    return {
      ok: true,
      organization_id: activeOrg,
      generatedAt: new Date().toISOString(),
      totals: {
        decisions: decisions.length,
        observations: observations.length,
        activePatterns: (patternsScan.patterns || []).length
      },
      latestDecisions: decisions.slice(0, 5),
      latestObservations: observations.slice(0, 5),
      activePatterns: patternsScan.patterns || []
    };
  }

  function getMemoryReadiness() {
    const layers = {
      deepMemory: Boolean(global.GC_DEEP_MEMORY),
      memoryAutolink: Boolean(global.GC_MEMORY_AUTOLINK),
      causalChain: Boolean(global.GC_CAUSAL_CHAIN),
      memoryTests: Boolean(global.GC_MEMORY_TESTS),
      memoryRecallDigest: Boolean(global.GC_MEMORY_RECALL_DIGEST)
    };
    const total = Object.keys(layers).length;
    const ready = Object.values(layers).filter(Boolean).length;

    return {
      ok: ready === total,
      ready,
      total,
      layers
    };
  }

  global.GC_MEMORY_RECALL_DIGEST = {
    findSimilarPrecedents,
    buildOrgMemoryDigest,
    getMemoryReadiness
  };
})(window);
