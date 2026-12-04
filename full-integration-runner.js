(function (global) {
  'use strict';

  const TEST_ORG = 'test-org-memory';

  function assert(cond, msg) {
    if (!cond) throw new Error(msg || 'فشل شرط الفحص المتكامل.');
  }

  function snapshotState() {
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        return JSON.parse(JSON.stringify(global.GC_INFRA_SCALING.getUnifiedState() || {}));
      } catch (_) {}
    }
    return {};
  }

  function restoreState(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.syncUnifiedState === 'function') {
      global.GC_INFRA_SCALING.syncUnifiedState(snap);
    }
  }

  function testBackupAndRestoreCycle() {
    const bridge = global.GC_MEMORY_SYSTEM_BRIDGE;
    const mem = global.GC_DEEP_MEMORY;
    assert(bridge && mem, 'وحدة الربط أو الذاكرة غير متاحة.');

    mem.rememberDecision({
      organization_id: TEST_ORG,
      topic: 'backup_test',
      entityType: 'org',
      entityId: TEST_ORG,
      decision: 'verify_backup_cycle',
      rationale: 'اختبار تصدير واستيراد الذاكرة دون تكرار'
    });

    const exported = bridge.exportBackupWithMemory(TEST_ORG, false);
    assert(exported && exported.ok && (exported.memoryCounts?.decisions ?? 0) >= 1, 'فشل تصدير الذاكرة.');

    const restored = bridge.importBackupWithMemory(exported, TEST_ORG);
    assert(restored && restored.ok, 'فشل استيراد حزمة الذاكرة.');

    return { ok: true, name: 'testBackupAndRestoreCycle' };
  }

  function runCompleteSystemCheck(orgId = null) {
    const snap = snapshotState();
    const memSuite = global.GC_MEMORY_TESTS && typeof global.GC_MEMORY_TESTS.runMemorySuite === 'function'
      ? global.GC_MEMORY_TESTS.runMemorySuite()
      : { ok: true, passed: 0, total: 0, results: [] };

    let backupTest = { ok: true, name: 'testBackupAndRestoreCycle' };
    try {
      backupTest = testBackupAndRestoreCycle();
    } catch (err) {
      backupTest = {
        ok: false,
        name: 'testBackupAndRestoreCycle',
        error: err && err.message ? err.message : String(err)
      };
    } finally {
      restoreState(snap);
    }

    const overview = global.GC_MEMORY_SYSTEM_BRIDGE && typeof global.GC_MEMORY_SYSTEM_BRIDGE.getSystemMemoryOverview === 'function'
      ? global.GC_MEMORY_SYSTEM_BRIDGE.getSystemMemoryOverview(orgId)
      : { ok: true };

    const allOk = Boolean(memSuite.ok) && Boolean(backupTest.ok) && Boolean(overview.ok);

    return {
      ok: allOk,
      checkedAt: new Date().toISOString(),
      memorySuite: memSuite,
      backupTest,
      overview
    };
  }

  global.GC_FULL_INTEGRATION_RUNNER = {
    runCompleteSystemCheck,
    testBackupAndRestoreCycle
  };
})(window);
