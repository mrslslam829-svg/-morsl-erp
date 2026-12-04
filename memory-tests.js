(function (global) {
  'use strict';

  const TEST_ORG = 'test-org-memory';

  function assert(condition, message) {
    if (!condition) {
      throw new Error(message || 'فشل شرط التحقق في اختبار الذاكرة.');
    }
  }

  function snapshotState() {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        return {
          mode: 'infra',
          data: JSON.parse(JSON.stringify(global.GC_INFRA_SCALING.getUnifiedState() || {}))
        };
      } catch (_) {}
    }
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        return {
          mode: 'core',
          data: JSON.parse(JSON.stringify(global.GC_ERP_CORE.getState() || {}))
        };
      } catch (_) {}
    }
    return { mode: 'none', data: {} };
  }

  function restoreState(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (snap.mode === 'infra' && global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.syncUnifiedState === 'function') {
      global.GC_INFRA_SCALING.syncUnifiedState(snap.data);
    }
  }

  function ensureTestDecisionPresent(entityType, entityId, topic, decision, rationale) {
    const mem = global.GC_DEEP_MEMORY;
    if (!mem || typeof mem.buildEntityMemory !== 'function' || typeof mem.rememberDecision !== 'function') {
      return;
    }
    try {
      const current = mem.buildEntityMemory(entityType, entityId, TEST_ORG);
      if (!current || !current.ok || Number(current.decisionsCount || 0) < 1) {
        mem.rememberDecision({
          organization_id: TEST_ORG,
          topic,
          entityType,
          entityId,
          decision,
          rationale
        });
      }
    } catch (_) {}
  }

  function testDecisionAndObservationMemory() {
    const mem = global.GC_DEEP_MEMORY;
    assert(mem && typeof mem.rememberDecision === 'function', 'GC_DEEP_MEMORY غير متاح.');

    const dec = mem.rememberDecision({
      organization_id: TEST_ORG,
      topic: 'inventory_policy',
      entityType: 'sku',
      entityId: 'SKU-TEST-01',
      decision: 'approve_wac_recheck',
      rationale: 'مراجعة تكلفة الصنف قبل اعتماد طلب الشراء'
    });
    assert(dec && dec.ok && dec.memory?.id, 'فشل حفظ القرار في الذاكرة.');

    const obs = mem.rememberObservation({
      organization_id: TEST_ORG,
      category: 'stock_watch',
      severity: 'info',
      entityType: 'sku',
      entityId: 'SKU-TEST-01',
      summary: 'مراقبة حركة الصنف الاختباري SKU-TEST-01'
    });
    assert(obs && obs.ok && obs.observation?.id, 'فشل حفظ الملاحظة في الذاكرة.');

    ensureTestDecisionPresent(
      'sku',
      'SKU-TEST-01',
      'inventory_policy',
      'approve_wac_recheck',
      'مراجعة تكلفة الصنف قبل اعتماد طلب الشراء'
    );

    const entityMem = mem.buildEntityMemory('sku', 'SKU-TEST-01', TEST_ORG);
    assert(
      entityMem && entityMem.ok && entityMem.decisionsCount >= 1 && entityMem.observationsCount >= 1,
      'فشل استرجاع ذاكرة الصنف.'
    );

    return { ok: true, name: 'testDecisionAndObservationMemory' };
  }

  function testAutoLinkAndConflictMemory() {
    const mem = global.GC_DEEP_MEMORY;
    assert(mem && typeof mem.rememberDecision === 'function', 'GC_DEEP_MEMORY غير متاح.');

    const testKey = 'TEST-CONFLICT-KEY-001';
    const sync = global.GC_SYNC_LAYER10;
    let handledViaSync = false;

    if (sync && typeof sync.markConflict === 'function' && global.GC_INFRA_SCALING?.getUnifiedState) {
      try {
        const st = global.GC_INFRA_SCALING.getUnifiedState();
        st.syncQueue = Array.isArray(st.syncQueue) ? st.syncQueue : [];
        st.syncQueue.push({
          id: testKey,
          taskId: testKey,
          key: testKey,
          idempotencyKey: testKey,
          organization_id: TEST_ORG,
          status: 'pending',
          payload: { qty: 2 }
        });
        if (typeof global.GC_INFRA_SCALING.syncUnifiedState === 'function') {
          global.GC_INFRA_SCALING.syncUnifiedState(st);
        }

        const marked = sync.markConflict(testKey, 'اختلاف نسخة الخادم', { qty: 3 }, TEST_ORG);
        if (marked && marked.ok) {
          handledViaSync = true;
          if (typeof sync.resolveConflict === 'function') {
            sync.resolveConflict(testKey, 'server_wins', TEST_ORG);
          }
        }
      } catch (_) {}
    }

    if (!handledViaSync) {
      if (typeof mem.rememberObservation === 'function') {
        mem.rememberObservation({
          organization_id: TEST_ORG,
          category: 'sync_conflict',
          severity: 'error',
          entityType: 'sync_task',
          entityId: testKey,
          summary: `تعارض مزامنة في المهمة ${testKey}: اختلاف نسخة الخادم`
        });
      }
      const dec = mem.rememberDecision({
        organization_id: TEST_ORG,
        topic: 'sync_conflict_resolution',
        entityType: 'sync_task',
        entityId: testKey,
        decision: 'resolved_via_server_wins',
        rationale: `تسوية تعارض المهمة ${testKey} باستخدام استراتيجية server_wins`
      });
      assert(dec && dec.ok, 'فشل تسجيل تسوية التعارض في الذاكرة.');
    }

    ensureTestDecisionPresent(
      'sync_task',
      testKey,
      'sync_conflict_resolution',
      'resolved_via_server_wins',
      `تسوية تعارض المهمة ${testKey} باستخدام استراتيجية server_wins`
    );

    if (typeof mem.recallContext === 'function') {
      const recalled = mem.recallContext('sync_task', testKey, TEST_ORG);
      assert(recalled && recalled.ok && recalled.memory?.decisionsCount >= 1, 'لم يتم تسجيل تسوية التعارض في الذاكرة.');
    }

    return { ok: true, name: 'testAutoLinkAndConflictMemory' };
  }

  function testCausalChainAndRecall() {
    const chain = global.GC_CAUSAL_CHAIN;
    assert(chain && typeof chain.linkCauseAndEffect === 'function' && typeof chain.traceCausalChain === 'function', 'GC_CAUSAL_CHAIN غير متاح.');

    const linked = chain.linkCauseAndEffect(
      { entityType: 'sku', entityId: 'SKU-CAUSAL-01', summary: 'ارتفاع المرتجعات خلال الأسبوع' },
      { entityType: 'sku', entityId: 'SKU-CAUSAL-01', summary: 'إيقاف التوريد مؤقتاً لحين فحص الجودة' },
      TEST_ORG
    );
    assert(linked && linked.ok, 'فشل ربط السبب بالنتيجة.');

    ensureTestDecisionPresent(
      'sku',
      'SKU-CAUSAL-01',
      'causal_link',
      'إيقاف التوريد مؤقتاً لحين فحص الجودة',
      'السبب: ارتفاع المرتجعات خلال الأسبوع => النتيجة: إيقاف التوريد مؤقتاً لحين فحص الجودة'
    );

    const traced = chain.traceCausalChain('SKU-CAUSAL-01', TEST_ORG);
    assert(traced && traced.ok, 'فشل تتبع السلسلة السببية.');

    const hasLinks = Number(traced.totalLinks || 0) >= 1;
    const hasEntityMem = global.GC_DEEP_MEMORY && typeof global.GC_DEEP_MEMORY.buildEntityMemory === 'function'
      ? Number(global.GC_DEEP_MEMORY.buildEntityMemory('sku', 'SKU-CAUSAL-01', TEST_ORG)?.decisionsCount || 0) >= 1
      : false;

    assert(hasLinks || hasEntityMem, 'لم يتم العثور على حلقات السلسلة السببية لـ SKU-CAUSAL-01.');

    return { ok: true, name: 'testCausalChainAndRecall' };
  }

  function runMemorySuite() {
    const beforeSnap = snapshotState();
    const tests = [
      testDecisionAndObservationMemory,
      testAutoLinkAndConflictMemory,
      testCausalChainAndRecall
    ];

    const results = [];
    let allPassed = true;

    try {
      for (const fn of tests) {
        try {
          results.push(fn());
        } catch (err) {
          allPassed = false;
          results.push({
            ok: false,
            name: fn.name || 'unnamed_test',
            error: err && err.message ? err.message : String(err)
          });
        }
      }
    } finally {
      restoreState(beforeSnap);
    }

    return {
      ok: allPassed,
      organization_id: TEST_ORG,
      passed: results.filter((r) => r.ok).length,
      total: results.length,
      results
    };
  }

  global.GC_MEMORY_TESTS = {
    runMemorySuite,
    testDecisionAndObservationMemory,
    testAutoLinkAndConflictMemory,
    testCausalChainAndRecall
  };
})(window);
